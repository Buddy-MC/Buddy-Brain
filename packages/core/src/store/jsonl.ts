import { appendFile, copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shortId } from "../id.ts";
import { worldDirName } from "../agent-registry.ts";

export class JsonlFile<T> {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async append(record: T): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(record)}\n`, "utf8");
  }

  async readAll(): Promise<T[]> {
    try {
      const text = await readFile(this.path, "utf8");
      const out: T[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as T);
        } catch {
          // Skip a torn line; the previous records are still usable.
        }
      }
      return out;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** Per-agent JSONL storage (M1). M2 may swap this for node:sqlite. */
export class AgentStore {
  readonly dir: string;
  readonly transcript: JsonlFile<unknown>;
  readonly events: JsonlFile<unknown>;
  readonly tasks: JsonlFile<unknown>;
  /** Last tracker/toolCallSeq snapshot, for restart recovery. */
  readonly state: JsonlFile<unknown>;
  private readonly rootDir: string;
  private readonly agentId: string;
  private readonly worldKey?: string;

  constructor(root: string, agentId: string, worldKey?: string) {
    const agentDir = join(root, "agents", shortId(agentId));
    this.rootDir = root;
    this.agentId = agentId;
    this.worldKey = worldKey?.trim() || undefined;
    this.dir = this.worldKey
      ? join(agentDir, "worlds", worldDirName(this.worldKey))
      : agentDir;
    this.transcript = new JsonlFile(join(this.dir, "transcript.jsonl"));
    this.events = new JsonlFile(join(this.dir, "events.jsonl"));
    this.tasks = new JsonlFile(join(this.dir, "tasks.jsonl"));
    this.state = new JsonlFile(join(this.dir, "state.jsonl"));
  }

  async ensure(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    if (!this.worldKey) return;
    // Before world-scoped stores existed, the only transcript was the Agent
    // root one. Import it once into the first world so the console history does
    // not look empty; later worlds start clean.
    const agentDir = join(this.rootDir, "agents", shortId(this.agentId));
    const marker = join(agentDir, ".world-conversation-imported");
    if (await exists(marker)) return;
    const legacy = join(agentDir, "transcript.jsonl");
    if ((await exists(legacy)) && !(await exists(this.transcript.path))) {
      await copyFile(legacy, this.transcript.path);
    }
    await writeFile(marker, `${new Date().toISOString()}\n`, "utf8");
  }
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
