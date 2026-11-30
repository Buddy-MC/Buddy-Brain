import type { AgentRegistry, AgentRoot, WorldBinding } from "@buddy/core";

/** The small part of MspLink this lifecycle needs; tests can stub it. */
export interface LifecycleLink {
  call(
    tool: string,
    args?: Record<string, unknown>,
    timeoutMs?: number,
  ): Promise<unknown>;
}

export interface HandWorld {
  connected: boolean;
  worldKey: string;
  displayName: string;
  kind: string;
  accountModel: "generated-body" | "existing-account" | "unknown";
  persistence: string;
  online: number;
  capabilities: string[];
}

export interface EnteredWorld {
  agent: AgentRoot;
  world: HandWorld;
  binding: WorldBinding;
  live: boolean;
}

export interface AgentLifecycleOptions {
  link: LifecycleLink;
  registry: AgentRegistry;
  /** How long to wait for a newly summoned body to appear in buddy_list. */
  spawnWaitMs?: number;
  pollMs?: number;
}

function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function num(v: unknown, fallback = 0): number {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function strings(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
}

function parseWorld(raw: unknown): HandWorld {
  const o = record(raw);
  const account = str(o.account_model);
  return {
    connected: o.connected === true,
    worldKey: str(o.world_key),
    displayName: str(o.display_name),
    kind: str(o.kind) || "unknown",
    accountModel: account === "generated-body" || account === "existing-account"
      ? account : "unknown",
    persistence: str(o.persistence),
    online: num(o.online),
    capabilities: strings(o.capabilities),
  };
}

interface LiveBody {
  companion: string;
  name: string;
}

function parseBuddies(raw: unknown): LiveBody[] {
  const list = record(raw).buddies;
  if (!Array.isArray(list)) return [];
  return list.map((item) => {
    const o = record(item);
    return { companion: str(o.companion), name: str(o.name) };
  }).filter((b) => b.companion && b.name);
}

/**
 * Brain-side Agent lifecycle for one Hand.
 *
 * The Hand advertises a world; the Brain creates/revives the body by name,
 * discovers its body UUID and stores the per-world binding. Exit logs the
 * body out; playerdata stays in the world.
 *
 * This intentionally uses the existing `buddy_create` / `buddy_list` /
 * `buddy_despawn` tools until the Hand protocol grows a dedicated
 * `agent.spawn(agentId, bodyUuid, ...)`.
 */
export class AgentLifecycle {
  private readonly link: LifecycleLink;
  private readonly registry: AgentRegistry;
  private readonly spawnWaitMs: number;
  private readonly pollMs: number;

  constructor(opts: AgentLifecycleOptions) {
    this.link = opts.link;
    this.registry = opts.registry;
    this.spawnWaitMs = opts.spawnWaitMs ?? 8_000;
    this.pollMs = opts.pollMs ?? 150;
  }

  async createAgent(displayName: string, id?: string): Promise<AgentRoot> {
    return this.registry.createAgent(displayName, id);
  }

  /**
   * Enter a world with an existing root Agent.
   *
   * @param worldKey expected key; when omitted, the Hand's advertised key is used
   */
  async enter(agentId: string, worldKey?: string): Promise<EnteredWorld> {
    const agent = await this.registry.getAgent(agentId);
    if (!agent) throw new Error(`no such agent: ${agentId}`);

    const world = parseWorld(await this.link.call("buddy_world", {}, 8_000));
    if (!world.connected || !world.worldKey) {
      throw new Error("Hand is not connected to a world");
    }
    if (worldKey && worldKey !== world.worldKey) {
      throw new Error(`world mismatch: expected ${worldKey}, Hand is in ${world.worldKey}`);
    }

    const existing = await this.registry.getWorldBinding(agent.id, world.worldKey);

    // Always ask the Hand to summon. This is idempotent on the mod; a Hand
    // with a stricter buddy_create (mineflayer) may reject an already-online
    // name, so treat that rejection as "use the body that is already there".
    let createdOk = false;
    let createError = "";
    try {
      const created = record(await this.link.call(
        "buddy_create",
        { name: agent.displayName },
        15_000,
      ));
      createdOk = created.ok === true;
      if (!createdOk) createError = `Hand refused to create ${agent.displayName}`;
    } catch (err) {
      createError = messageOf(err);
    }
    let body = createdOk ? await this.waitForName(agent.displayName) : null;
    if (!body) body = await this.findByName(agent.displayName);
    if (!body) {
      throw new Error(createError || `created ${agent.displayName}, but it did not appear in buddy_list`);
    }

    // Old runtimes kept one store per body UUID. Move that memory under the
    // Agent root before the session opens, so experience lands in
    // agents/<agentId> instead of agents/<bodyUuid>.
    await this.registry.adoptLegacyMemory(agent.id, body.companion);

    const claimed = record(await this.link.call(
      "buddy_claim",
      { companion: body.companion },
      8_000,
    ));
    if (claimed.ok !== true) {
      throw new Error(`Hand refused to claim ${body.companion}`);
    }

    if (existing && existing.bodyUuid !== body.companion) {
      throw new Error(
        `body UUID changed for ${agent.id} in ${world.worldKey}: ` +
        `${existing.bodyUuid} -> ${body.companion}`,
      );
    }

    const binding = existing ?? await this.registry.bindWorld(
      agent.id,
      world.worldKey,
      body.companion,
      {
        displayName: world.displayName,
        kind: world.kind,
        lastSeen: Date.now(),
      },
    );

    return { agent, world, binding, live: true };
  }

  /** Log the body out and keep its playerdata. Does not delete the binding. */
  async exit(agentId: string, worldKey: string): Promise<boolean> {
    const binding = await this.registry.getWorldBinding(agentId, worldKey);
    if (!binding) return false;
    let result: Record<string, unknown>;
    try {
      result = record(await this.link.call(
        "buddy_despawn",
        { companion: binding.bodyUuid },
        15_000,
      ));
    } catch (err) {
      const message = messageOf(err);
      if (!/not claimed/i.test(message)) {
        // No such live body: a dropped bot is already out of the world. Any
        // other failure is a real hand error.
        if (/not online|no such live|no such buddy/i.test(message)) return true;
        throw err;
      }
      // A body can reconnect and lose its claim while the Brain's session
      // survives (mineflayer reconnect, network blip). Re-claim it first.
      try {
        await this.link.call("buddy_claim", { companion: binding.bodyUuid }, 8_000);
      } catch (claimErr) {
        const claimMessage = messageOf(claimErr);
        if (/not online|no such live|no such buddy/i.test(claimMessage)) return true;
        throw claimErr;
      }
      result = record(await this.link.call(
        "buddy_despawn",
        { companion: binding.bodyUuid },
        15_000,
      ));
    }
    // Drop the claim immediately. The Hand also releases it when its roster
    // tick notices the logout, but a quick enter→exit→enter must not race that
    // tick and inherit a claim on a body that is no longer in the world.
    try {
      await this.link.call("buddy_release", { companion: binding.bodyUuid }, 5_000);
    } catch {
      // Already released by the roster tick, or the Hand is gone.
    }
    return result.ok === true;
  }

  /** Whether the bound body is currently live in this Hand's world. */
  async status(agentId: string, worldKey: string): Promise<{ binding: WorldBinding | null; live: boolean }> {
    const binding = await this.registry.getWorldBinding(agentId, worldKey);
    if (!binding) return { binding: null, live: false };
    const body = await this.findByName(
      (await this.registry.getAgent(agentId))?.displayName ?? "",
    );
    return { binding, live: body?.companion === binding.bodyUuid };
  }

  private async findByName(name: string): Promise<LiveBody | null> {
    if (!name) return null;
    const bodies = parseBuddies(await this.link.call("buddy_list", {}, 5_000));
    return bodies.find((b) => b.name === name) ?? null;
  }

  private async waitForName(name: string): Promise<LiveBody | null> {
    const end = Date.now() + this.spawnWaitMs;
    while (Date.now() < end) {
      const body = await this.findByName(name);
      if (body) return body;
      await new Promise((r) => setTimeout(r, this.pollMs));
    }
    return null;
  }
}
