import { randomUUID } from "node:crypto";
import { MSPNode, type Endpoint, type ToolContext } from "@buddy/msp";

export type FakeTaskState =
  | "queued"
  | "running"
  | "done"
  | "failed"
  | "cancelled"
  | "stalled";

export interface FakeCompanion {
  companion: string;
  name: string;
}

export interface FakeTask {
  task_id: string;
  companion: string;
  name: string;
  tool: string;
  args: Record<string, unknown>;
  state: FakeTaskState;
  createdAt: number;
  startedAt?: number;
  updatedAt: number;
  lastStateAt?: number;
  result?: unknown;
  error?: string;
  cancelRequested?: boolean;
  stallNotified?: boolean;
}

export interface FakeTaskSnapshot {
  task_id: string;
  companion: string;
  name: string;
  tool: string;
  state: string;
  elapsed_ms: number;
  result?: unknown;
  error?: string;
}

export interface FakeBuddyOptions {
  nodesDir: string;
  /** MSP node id (default "buddy"); use buddy-a/buddy-b for multi-node tests. */
  nodeId?: string;
  host?: string;
  port?: number;
  claimToken?: string;
  syncWaitMs?: number;
  heartbeatMs?: number;
  stallAfterMs?: number;
  /**
   * How long a fake `lua` task runs before completing.
   * `null` keeps it running until `completeTask()` / `failTask()` is called.
   */
  autoCompleteMs?: number | null;
  companions?: FakeCompanion[];
  guideText?: string;
  stateText?: string;
}

const DEFAULT_COMPANIONS: FakeCompanion[] = [
  { companion: "00000000-0000-4000-8000-000000000001", name: "Alex" },
  { companion: "00000000-0000-4000-8000-000000000002", name: "Steve" },
];

const DEFAULT_GUIDE =
  "<persona>You are a fake Buddy used by the test harness.</persona>\n" +
  "<api>buddy.status.self() · buddy.move.walk() · buddy.work.dig()</api>";

const DEFAULT_STATE = (name: string) =>
  `<runtime_state><self name="${name}" hp="20" pos="-44,113,-34" /></runtime_state>`;

const LUA_SCHEMA = {
  type: "object",
  properties: { code: { type: "string", description: "The program." } },
  required: ["code"],
  additionalProperties: false,
} as const;

const SKILL_SCHEMA = {
  type: "object",
  properties: {
    skill: { type: "string" },
    file: { type: "string" },
    page: { type: "integer", minimum: 1, maximum: 99 },
  },
  required: ["skill"],
  additionalProperties: false,
} as const;

const TODO_SCHEMA = {
  type: "object",
  properties: {
    items: { type: "array", items: { type: "string" }, minItems: 1 },
  },
  required: ["items"],
  additionalProperties: false,
} as const;

const MEMORY_SCHEMA = {
  type: "object",
  properties: {
    command: { type: "string", enum: ["remember", "recall", "forget"] },
    name: { type: "string" },
    description: { type: "string" },
    type: { type: "string", enum: ["owner", "world", "lesson"] },
    content: { type: "string" },
    page: { type: "integer", minimum: 1, maximum: 99 },
  },
  required: ["command"],
  additionalProperties: false,
} as const;

const BODY_TOOLS = [
  {
    name: "lua",
    description: "Run a Lua program through the fake body.",
    inputSchema: LUA_SCHEMA,
  },
  { name: "skill", description: "Read a fake skill.", inputSchema: SKILL_SCHEMA },
  { name: "todo", description: "Write a fake plan.", inputSchema: TODO_SCHEMA },
  {
    name: "memory",
    description: "Fake memory notes.",
    inputSchema: MEMORY_SCHEMA,
  },
];

const object = (
  properties: Record<string, unknown> = {},
  required: string[] = [],
) => ({ type: "object", properties, required, additionalProperties: false });

const companionSchema = object(
  { companion: { type: "string", description: "Buddy id or name." } },
  ["companion"],
);

const isTerminal = (s: FakeTaskState): boolean =>
  s === "done" || s === "failed" || s === "cancelled";

/**
 * A fake Buddy MSP node. It implements the 15 control tools, the body tool
 * catalog, all `buddy.*` signals, and a per-companion FIFO task queue.
 *
 * It is intentionally close to the real mod's wire contract, but it does not
 * run Minecraft. Tests can drive tasks manually with `completeTask()` /
 * `failTask()` when `autoCompleteMs: null`.
 */
export class FakeBuddy {
  readonly node: MSPNode;
  private readonly nodesDir: string;
  private readonly claimToken: string;
  private readonly syncWaitMs: number;
  private readonly heartbeatMs: number;
  private readonly stallAfterMs: number;
  private readonly autoCompleteMs: number | null;
  private readonly guideText: string;
  private readonly stateTextFor: (name: string) => string;

  private readonly companions = new Map<string, FakeCompanion>();
  private readonly claims = new Map<string, string>(); // companion -> peerId
  private readonly tasks = new Map<string, FakeTask>();
  private readonly waiters = new Map<string, Set<() => void>>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private heartbeatTimer?: NodeJS.Timeout;
  private nodeTimer?: NodeJS.Timeout;
  private seq = 0;
  private inboxSeq = 0;
  private consentSeq = 0;
  private started = false;
  private endpoint?: Endpoint;

  constructor(opts: FakeBuddyOptions) {
    this.nodesDir = opts.nodesDir;
    this.claimToken = opts.claimToken ?? "";
    this.syncWaitMs = opts.syncWaitMs ?? 4000;
    this.heartbeatMs = opts.heartbeatMs ?? 2000;
    this.stallAfterMs = opts.stallAfterMs ?? 60_000;
    this.autoCompleteMs = opts.autoCompleteMs === undefined ? 40 : opts.autoCompleteMs;
    this.guideText = opts.guideText ?? DEFAULT_GUIDE;
    this.stateTextFor = opts.stateText
      ? () => opts.stateText as string
      : DEFAULT_STATE;

    for (const c of opts.companions ?? DEFAULT_COMPANIONS) {
      this.companions.set(c.companion, { ...c });
    }

    this.node = new MSPNode(opts.nodeId ?? "buddy", {
      nodesDir: this.nodesDir,
      host: opts.host ?? "127.0.0.1",
      port: opts.port ?? 0,
      connectPolicy: "eager",
    });
    this.node.protocol.onPeerDisconnected = (peerId) => {
      this.releaseAll(peerId);
    };
    this.registerTools();
  }

  async start(): Promise<Endpoint> {
    if (this.started) throw new Error("FakeBuddy.start() can only be called once");
    this.started = true;
    this.endpoint = await this.node.start();
    this.heartbeatTimer = setInterval(() => this.beatTasks(), this.heartbeatMs);
    this.heartbeatTimer.unref();
    this.nodeTimer = setInterval(() => this.publishNode(), 5000);
    this.nodeTimer.unref();
    for (const c of this.companions.values()) this.publishSeat(c, "online");
    return this.endpoint;
  }

  stop(): void {
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.nodeTimer) clearInterval(this.nodeTimer);
    this.heartbeatTimer = undefined;
    this.nodeTimer = undefined;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.node.stop();
    this.started = false;
  }

  // ── test controls ──────────────────────────────────────────────────────

  /** Manually complete a held task (use with `autoCompleteMs: null`). */
  completeTask(taskId: string, result?: unknown): FakeTaskSnapshot {
    const task = this.requireTask(taskId);
    this.finish(task, "done", result ?? { success: true, message: "fake lua ok" });
    return this.snapshot(task);
  }

  /** Manually fail a held task. */
  failTask(taskId: string, error: string, result?: unknown): FakeTaskSnapshot {
    const task = this.requireTask(taskId);
    this.finish(task, "failed", result ?? { success: false, message: error }, error);
    return this.snapshot(task);
  }

  getTask(taskId: string): FakeTaskSnapshot {
    return this.snapshot(this.requireTask(taskId));
  }

  getEndpoint(): Endpoint {
    if (!this.endpoint) throw new Error("FakeBuddy is not started");
    return this.endpoint;
  }

  listCompanions(): FakeCompanion[] {
    return [...this.companions.values()].map((c) => ({ ...c }));
  }

  emitEvent(
    companion: string,
    text: string,
    type = "owner_chat",
    urgent = false,
    id?: string,
  ): void {
    const c = this.resolve(companion);
    this.node.publish("buddy.event", {
      companion: c.companion,
      name: c.name,
      type,
      text,
      urgent,
      ts: Date.now(),
      id: id ?? randomUUID(),
    });
  }

  emitInbox(companion: string, text: string): void {
    const c = this.resolve(companion);
    this.node.publish("buddy.inbox", {
      companion: c.companion,
      name: c.name,
      text,
      batch_id: ++this.inboxSeq,
    });
  }

  emitConsent(companion: string, doing: string, remembers: string[] = []): number {
    const c = this.resolve(companion);
    const id = ++this.consentSeq;
    this.node.publish("buddy.consent", {
      id,
      companion: c.companion,
      companion_name: c.name,
      doing,
      remembers,
    });
    return id;
  }

  emitSeat(companion: string, state: "online" | "offline"): void {
    this.publishSeat(this.resolve(companion), state);
  }

  // ── tools ──────────────────────────────────────────────────────────────

  private registerTools(): void {
    const n = this.node;

    n.tool("buddy_list", "List live buddies and who has claimed them.", () => ({
      buddies: [...this.companions.values()].map((c) => {
        const by = this.claims.get(c.companion);
        return by
          ? { companion: c.companion, name: c.name, claimed_by: by }
          : { companion: c.companion, name: c.name };
      }),
    }), object());

    n.tool(
      "buddy_claim",
      "Claim a buddy for this connection.",
      (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        if (this.claimToken && args.token !== this.claimToken) {
          throw new Error("claim token does not match");
        }
        const owner = this.claims.get(c.companion);
        if (owner && owner !== ctx.peerId) {
          throw new Error(`buddy already claimed by ${owner}`);
        }
        this.claims.set(c.companion, ctx.peerId);
        return { ok: true, companion: c.companion, name: c.name };
      },
      object(
        {
          companion: { type: "string" },
          token: { type: "string" },
        },
        ["companion"],
      ),
    );

    n.tool(
      "buddy_release",
      "Release a buddy claimed by this connection.",
      (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        const owner = this.claims.get(c.companion);
        if (owner && owner !== ctx.peerId) {
          throw new Error("buddy is claimed by another connection");
        }
        this.claims.delete(c.companion);
        return { ok: true };
      },
      companionSchema,
    );

    n.tool("buddy_tools", "List the body tools a buddy can run.", () => ({
      tools: BODY_TOOLS,
    }), object());

    n.tool(
      "buddy_guide",
      "Read the body/tool/API guide for a buddy.",
      (args) => {
        this.resolve(String(args.companion ?? ""));
        return { text: this.guideText };
      },
      companionSchema,
    );

    n.tool(
      "buddy_state",
      "Read a buddy's current runtime state.",
      (args) => {
        const c = this.resolve(String(args.companion ?? ""));
        return { text: this.stateTextFor(c.name) };
      },
      companionSchema,
    );

    n.tool(
      "buddy_say",
      "Make a buddy speak in game. Requires a claim.",
      (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        this.requireClaim(ctx, c.companion);
        return { ok: true };
      },
      object(
        {
          companion: { type: "string" },
          text: { type: "string" },
        },
        ["companion", "text"],
      ),
    );

    n.tool(
      "buddy_create",
      "Summon a new buddy by name.",
      (args) => {
        const name = String(args.name ?? "");
        if (!/^[A-Za-z0-9_]{3,16}$/.test(name)) {
          throw new Error("name must be 3-16 letters, digits or underscore");
        }
        if ([...this.companions.values()].some((c) => c.name === name)) {
          throw new Error(`buddy name already exists: ${name}`);
        }
        const c = { companion: randomUUID(), name };
        this.companions.set(c.companion, c);
        setTimeout(() => {
          if (this.companions.has(c.companion)) this.publishSeat(c, "online");
        }, 10).unref();
        return { ok: true };
      },
      object({ name: { type: "string" } }, ["name"]),
    );

    n.tool(
      "buddy_delete",
      "Dismiss a buddy permanently. Requires a claim.",
      (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        this.requireClaim(ctx, c.companion);
        this.companions.delete(c.companion);
        this.claims.delete(c.companion);
        this.publishSeat(c, "offline");
        return { ok: true };
      },
      companionSchema,
    );

    n.tool(
      "buddy_call",
      "Run a quick body tool and wait up to sync_wait_ms.",
      async (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        this.requireClaim(ctx, c.companion);
        const tool = String(args.tool ?? "");
        if (!tool) throw new Error("missing argument: tool");
        const task = this.submit(c, tool, asObject(args.args));
        const asked = num(args.timeout_ms, this.syncWaitMs);
        const wait = Math.min(Math.max(asked, 100), this.syncWaitMs);
        await this.waitFor(task.task_id, wait);
        return this.snapshot(task);
      },
      object(
        {
          companion: { type: "string" },
          tool: { type: "string" },
          args: { type: "object" },
          timeout_ms: { type: "integer" },
        },
        ["companion", "tool"],
      ),
    );

    n.tool(
      "buddy_do",
      "Submit a body tool asynchronously; returns a task id.",
      (args, ctx) => {
        const c = this.resolve(String(args.companion ?? ""));
        this.requireClaim(ctx, c.companion);
        const tool = String(args.tool ?? "");
        if (!tool) throw new Error("missing argument: tool");
        const task = this.submit(c, tool, asObject(args.args));
        return { task_id: task.task_id, companion: c.companion, state: "queued" };
      },
      object(
        {
          companion: { type: "string" },
          tool: { type: "string" },
          args: { type: "object" },
        },
        ["companion", "tool"],
      ),
    );

    n.tool(
      "buddy_task",
      "Read one task's state and result.",
      (args) => this.snapshot(this.requireTask(String(args.task_id ?? ""))),
      object({ task_id: { type: "string" } }, ["task_id"]),
    );

    n.tool(
      "buddy_tasks",
      "List recent tasks, optionally for one buddy.",
      (args) => {
        const companion = args.companion
          ? this.resolve(String(args.companion)).companion
          : undefined;
        const limit = Math.max(1, Math.min(200, num(args.limit, 20)));
        const list = [...this.tasks.values()]
          .filter((t) => !companion || t.companion === companion)
          .sort((a, b) => b.createdAt - a.createdAt)
          .slice(0, limit)
          .map((t) => this.snapshot(t));
        return { tasks: list };
      },
      object({
        companion: { type: "string" },
        limit: { type: "integer" },
      }),
    );

    n.tool(
      "buddy_wait",
      "Wait for a task to finish, or return its running state.",
      async (args) => {
        const task = this.requireTask(String(args.task_id ?? ""));
        const wait = Math.min(
          120_000,
          Math.max(100, num(args.timeout_ms, 4000)),
        );
        await this.waitFor(task.task_id, wait);
        return this.snapshot(task);
      },
      object(
        {
          task_id: { type: "string" },
          timeout_ms: { type: "integer" },
        },
        ["task_id"],
      ),
    );

    n.tool(
      "buddy_cancel",
      "Cancel a queued or running task.",
      (args) => {
        const task = this.requireTask(String(args.task_id ?? ""));
        this.cancel(task);
        return this.snapshot(task);
      },
      object({ task_id: { type: "string" } }, ["task_id"]),
    );
  }

  // ── tasks ──────────────────────────────────────────────────────────────

  private submit(c: FakeCompanion, tool: string, args: Record<string, unknown>): FakeTask {
    const now = Date.now();
    const task: FakeTask = {
      task_id: `t-${++this.seq}`,
      companion: c.companion,
      name: c.name,
      tool,
      args,
      state: "queued",
      createdAt: now,
      updatedAt: now,
    };
    this.tasks.set(task.task_id, task);
    setTimeout(() => this.run(task), 0);
    return task;
  }

  private run(task: FakeTask): void {
    if (task.cancelRequested || isTerminal(task.state)) return;
    const now = Date.now();
    task.state = "running";
    task.startedAt = now;
    task.updatedAt = now;
    task.lastStateAt = 0;
    this.publish("buddy.task", {
      ...this.taskJson(task, "started"),
      state: "started",
    });

    const finish = (state: "done" | "failed", result: unknown, error?: string) =>
      this.finish(task, state, result, error);

    switch (task.tool) {
      case "say":
        finish("done", { ok: true });
        return;
      case "state":
        finish("done", { text: this.stateTextFor(task.name) });
        return;
      case "skill":
        finish("done", { text: "fake skill content" });
        return;
      case "todo":
        finish("done", { ok: true });
        return;
      case "memory":
        finish("done", { success: true, message: "fake memory ok" });
        return;
      case "lua": {
        const code = String(task.args.code ?? "");
        if (code.includes("fail")) {
          finish(
            "failed",
            { success: false, message: "fake lua failed" },
            "fake lua failed",
          );
          return;
        }
        if (this.autoCompleteMs === null) return; // held for tests
        const timer = setTimeout(
          () => finish("done", { success: true, message: "fake lua ok", code }),
          this.autoCompleteMs,
        );
        timer.unref();
        this.timers.set(task.task_id, timer);
        return;
      }
      default:
        finish("done", { ok: true, tool: task.tool });
    }
  }

  private finish(
    task: FakeTask,
    state: "done" | "failed",
    result: unknown,
    error?: string,
  ): void {
    if (isTerminal(task.state)) return;
    const timer = this.timers.get(task.task_id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(task.task_id);
    }
    task.state = state;
    task.result = result;
    task.error = error;
    task.updatedAt = Date.now();
    this.publish("buddy.task.result", this.taskJson(task, state));
    this.notify(task.task_id);
  }

  private cancel(task: FakeTask): void {
    if (isTerminal(task.state)) return;
    const timer = this.timers.get(task.task_id);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(task.task_id);
    }
    task.cancelRequested = true;
    task.state = "cancelled";
    task.updatedAt = Date.now();
    task.error = "cancelled by the external brain";
    this.publish("buddy.task.result", this.taskJson(task, "cancelled"));
    this.notify(task.task_id);
  }

  private beatTasks(): void {
    const now = Date.now();
    for (const task of this.tasks.values()) {
      if (task.state !== "running" && task.state !== "stalled") continue;
      const started = task.startedAt ?? task.createdAt;
      const elapsed = now - started;
      this.publish("buddy.task.progress", {
        task_id: task.task_id,
        companion: task.companion,
        name: task.name,
        tool: task.tool,
        elapsed_ms: elapsed,
        heartbeat: true,
      });

      if (
        this.stallAfterMs > 0 &&
        elapsed > this.stallAfterMs &&
        !task.stallNotified &&
        task.state === "running"
      ) {
        task.stallNotified = true;
        task.state = "stalled";
        this.publish("buddy.task.result", this.taskJson(task, "stalled"));
      }

      if (now - (task.lastStateAt ?? 0) > 5000) {
        task.lastStateAt = now;
        this.publish("buddy.task.progress", {
          task_id: task.task_id,
          companion: task.companion,
          name: task.name,
          tool: task.tool,
          elapsed_ms: elapsed,
          state_text: truncate(this.stateTextFor(task.name), 2048),
        });
      }
    }
  }

  private waitFor(taskId: string, timeoutMs: number): Promise<void> {
    const task = this.requireTask(taskId);
    if (isTerminal(task.state)) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.waiters.get(taskId)?.delete(done);
        resolve();
      };
      const set = this.waiters.get(taskId) ?? new Set<() => void>();
      set.add(done);
      this.waiters.set(taskId, set);
      const timer = setTimeout(done, Math.max(0, timeoutMs));
      timer.unref();
    });
  }

  private notify(taskId: string): void {
    const set = this.waiters.get(taskId);
    if (!set) return;
    for (const fn of [...set]) fn();
    this.waiters.delete(taskId);
  }

  private requireTask(taskId: string): FakeTask {
    if (!taskId) throw new Error("missing argument: task_id");
    const task = this.tasks.get(taskId);
    if (!task) throw new Error(`unknown task: ${taskId}`);
    return task;
  }

  private snapshot(task: FakeTask): FakeTaskSnapshot {
    return this.taskJson(task, task.state) as unknown as FakeTaskSnapshot;
  }

  private taskJson(task: FakeTask, state: string): Record<string, unknown> {
    const elapsed =
      state === "running" || state === "stalled"
        ? Date.now() - (task.startedAt ?? task.createdAt)
        : task.updatedAt - task.createdAt;
    const out: Record<string, unknown> = {
      task_id: task.task_id,
      companion: task.companion,
      name: task.name,
      tool: task.tool,
      state,
      elapsed_ms: elapsed,
    };
    if (task.result !== undefined) out.result = task.result;
    if (task.error !== undefined) out.error = task.error;
    return out;
  }

  // ── claims / seats / signals ────────────────────────────────────────────

  private requireClaim(ctx: ToolContext, companion: string): void {
    const owner = this.claims.get(companion);
    if (owner !== ctx.peerId) {
      throw new Error("buddy is not claimed by this connection; call buddy_claim first");
    }
  }

  private releaseAll(peerId: string): void {
    const released = new Set<string>();
    for (const [companion, owner] of [...this.claims]) {
      if (owner !== peerId) continue;
      released.add(companion);
      this.claims.delete(companion);
    }
    for (const task of [...this.tasks.values()]) {
      if (released.has(task.companion) && !isTerminal(task.state)) {
        // The real mod cancels tasks when a claim is released (cancel_on_release).
        this.cancel(task);
      }
    }
  }

  private publishSeat(c: FakeCompanion, state: "online" | "offline"): void {
    this.publish("buddy.seat", {
      companion: c.companion,
      name: c.name,
      state,
    });
  }

  private publishNode(): void {
    this.publish("buddy.node", {
      peers: this.node.connections(),
      claims: [...this.claims.entries()].map(([companion, by]) => ({
        companion,
        name: this.companions.get(companion)?.name ?? "",
        by,
      })),
      running_tasks: [...this.tasks.values()].filter(
        (t) => t.state === "running" || t.state === "stalled",
      ).length,
      main_thread_ms: 0,
      seat_ok: this.companions.size > 0,
    });
  }

  private publish(path: string, payload: Record<string, unknown>): void {
    this.node.publish(path, payload);
  }

  private resolve(word: string): FakeCompanion {
    const w = word.trim();
    if (!w) throw new Error("companion is required");
    const byId = this.companions.get(w);
    if (byId) return byId;
    let found: FakeCompanion | undefined;
    for (const c of this.companions.values()) {
      if (c.name === w || c.name.toLowerCase() === w.toLowerCase()) {
        if (found) throw new Error(`ambiguous buddy name: ${w}`);
        found = c;
      }
    }
    if (!found) throw new Error(`no such buddy: ${w}`);
    return found;
  }
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function num(v: unknown, def: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : def;
}

function truncate(s: string, max: number): string {
  return s.length <= max ? s : `${s.slice(0, max)}…`;
}
