import { createHash, randomUUID } from "node:crypto";
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  stat,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { shortId } from "./id.ts";

/**
 * Persistent identity, not a live session.
 *
 * `agentId` lives in the Brain. The Minecraft entity UUID is only the body
 * key for one world (`bodyUuid`), because `playerdata/<uuid>.dat` is owned by
 * the world.
 */
export interface AgentRoot {
  v: 1;
  id: string;
  displayName: string;
  createdAt: number;
}

/** A per-agent, per-world binding. The body UUID must stay stable per world. */
export interface WorldBinding {
  v: 1;
  agentId: string;
  worldKey: string;
  bodyUuid: string;
  displayName?: string;
  kind?: string;
  lastSeen?: number;
}

/** What a Hand advertises before the Brain can plan against it. */
export interface WorldDescriptor {
  worldKey: string;
  displayName: string;
  kind: string;
  capabilities: string[];
  maxAgents?: number;
  accountModel?: "generated-body" | "existing-account";
  persistence?: "local-playerdata" | "server-playerdata" | "none";
}

/** Ephemeral; not written to disk. */
export interface AgentSession {
  sessionId: string;
  agentId: string;
  worldKey: string;
  bodyUuid: string;
  state: "entering" | "active" | "leaving" | "error";
  startedAt: number;
  endedAt?: number;
}

export function localWorldKey(worldId: string): string {
  const id = worldId.trim();
  if (!id) throw new Error("worldId is required");
  return `mc:${id}`;
}

/**
 * Server identity: host + port + optional backend/namespace. The display name
 * is deliberately not part of the key; renaming a server must not split its
 * world memory or playerdata.
 */
export function serverWorldKey(host: string, port: number, namespace = ""): string {
  const h = host.trim().toLowerCase();
  if (!h) throw new Error("host is required");
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`invalid port: ${port}`);
  }
  const ns = namespace.trim();
  const digest = createHash("sha256")
    .update(`${h}\0${port}\0${ns}`)
    .digest("hex")
    .slice(0, 16);
  return `srv:${digest}`;
}

function validRoot(root: AgentRoot | null): root is AgentRoot {
  return !!root && root.v === 1
    && typeof root.id === "string" && root.id.length > 0
    && typeof root.displayName === "string" && root.displayName.length > 0
    && typeof root.createdAt === "number";
}

export function worldDirName(worldKey: string): string {
  return Buffer.from(worldKey, "utf8").toString("base64url");
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw err;
  }
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}

async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  const tmp = `${path}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  await rename(tmp, path);
}

/**
 * Brain-owned agent identity and world bindings.
 *
 * Layout:
 *   <root>/agents/<shortId>/agent.json
 *   <root>/agents/<shortId>/worlds/<worldKey-b64>/binding.json
 */
export class AgentRegistry {
  readonly root: string;

  constructor(root: string) {
    this.root = root;
  }

  private agentDir(agentId: string): string {
    return join(this.root, "agents", shortId(agentId));
  }

  private agentPath(agentId: string): string {
    return join(this.agentDir(agentId), "identity.json");
  }

  private bindingPath(agentId: string, worldKey: string): string {
    return join(this.agentDir(agentId), "worlds", worldDirName(worldKey), "binding.json");
  }

  /**
   * Create a root identity. It does not spawn a body.
   *
   * Display names are unique (case-insensitive). The stable id is generated
   * independently (`ag_` + 12 hex), never derived from the name.
   */
  async createAgent(displayName: string, id?: string): Promise<AgentRoot> {
    const name = displayName.trim();
    const wantedId = id === undefined ? "" : id.trim();
    if (!name) throw new Error("displayName is required");

    const all = await this.listAgents();
    const sameName = all.find(
      (a) => a.displayName.toLocaleLowerCase() === name.toLocaleLowerCase(),
    );
    if (sameName && (!wantedId || sameName.id !== wantedId)) {
      throw new Error(`agent name already exists: ${name}`);
    }
    if (wantedId) {
      const existing = await this.getAgent(wantedId);
      if (existing) return existing;
    }

    let agentId = wantedId;
    if (!agentId) {
      for (let i = 0; i < 8; i += 1) {
        const candidate = `ag_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
        if (!(await this.getAgent(candidate))) {
          agentId = candidate;
          break;
        }
      }
    }
    if (!agentId) throw new Error("could not allocate an agent id");

    const root: AgentRoot = {
      v: 1,
      id: agentId,
      displayName: name,
      createdAt: Date.now(),
    };
    await writeJson(this.agentPath(agentId), root);
    return root;
  }

  async getAgent(agentId: string): Promise<AgentRoot | null> {
    const root = await readJson<AgentRoot>(this.agentPath(agentId));
    return validRoot(root) ? root : null;
  }

  async listAgents(): Promise<AgentRoot[]> {
    const dir = join(this.root, "agents");
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const out: AgentRoot[] = [];
    for (const short of names) {
      const root = await readJson<AgentRoot>(join(dir, short, "identity.json"));
      if (!validRoot(root)) continue;
      if (root) out.push(root);
    }
    return out.sort((a, b) => a.createdAt - b.createdAt);
  }

  async bindWorld(
    agentId: string,
    worldKey: string,
    bodyUuid: string,
    extra: Pick<WorldBinding, "displayName" | "kind" | "lastSeen"> = {},
  ): Promise<WorldBinding> {
    if (!worldKey.trim()) throw new Error("worldKey is required");
    if (!bodyUuid.trim()) throw new Error("bodyUuid is required");
    if (!(await this.getAgent(agentId))) {
      throw new Error(`no such agent: ${agentId}`);
    }
    const previous = await this.getWorldBinding(agentId, worldKey);
    const binding: WorldBinding = {
      v: 1,
      agentId,
      worldKey,
      bodyUuid,
      displayName: extra.displayName ?? previous?.displayName,
      kind: extra.kind ?? previous?.kind,
      lastSeen: extra.lastSeen ?? Date.now(),
    };
    await writeJson(this.bindingPath(agentId, worldKey), binding);
    return binding;
  }

  async getWorldBinding(agentId: string, worldKey: string): Promise<WorldBinding | null> {
    return readJson<WorldBinding>(this.bindingPath(agentId, worldKey));
  }

  /**
   * Bring the old body-keyed store under the Agent root.
   *
   * Before Agents existed the runtime keyed transcript/memory/experience by
   * the body UUID (`agents/<bodyShortId>/`). An Agent root uses its own id
   * (`agents/<agentShortId>/`). On the first binding, copy the old files over
   * so entering does not look like amnesia, and never overwrite anything the
   * Agent root already owns.
   */
  async adoptLegacyMemory(agentId: string, bodyUuid: string): Promise<string[]> {
    const from = this.agentDir(bodyUuid);
    const to = this.agentDir(agentId);
    if (from === to) return [];
    if (!(await exists(join(from, "transcript.jsonl")))
      && !(await exists(join(from, "memory.json")))
      && !(await exists(join(from, "experience.json")))
      && !(await exists(join(from, "persona.md")))
      && !(await exists(join(from, "skills")))) {
      return [];
    }
    await mkdir(to, { recursive: true });
    const copied: string[] = [];
    // Session-layer files (`state.jsonl`, in-flight tasks/events) are
    // deliberately not copied: an old parked tool call is not the new
    // session's work. Root/world memory and the conversation tail are.
    for (const file of [
      "persona.md",
      "memory.json",
      "experience.json",
      "todo.json",
      "transcript.jsonl",
    ]) {
      const target = join(to, file);
      if (await exists(target)) continue;
      try {
        await copyFile(join(from, file), target);
        copied.push(file);
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
      }
    }
    for (const dir of ["skills", "blueprints"]) {
      const target = join(to, dir);
      if (await exists(target)) continue;
      try {
        await cp(join(from, dir), target, { recursive: true, errorOnExist: true, force: false });
        copied.push(`${dir}/`);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "ENOENT" && code !== "EEXIST") throw err;
      }
    }
    return copied;
  }

  async listWorldBindings(agentId: string): Promise<WorldBinding[]> {
    const dir = join(this.agentDir(agentId), "worlds");
    let names: string[] = [];
    try {
      names = await readdir(dir);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const out: WorldBinding[] = [];
    for (const name of names) {
      const binding = await readJson<WorldBinding>(join(dir, name, "binding.json"));
      if (binding) out.push(binding);
    }
    return out.sort((a, b) => (b.lastSeen ?? 0) - (a.lastSeen ?? 0));
  }
}
