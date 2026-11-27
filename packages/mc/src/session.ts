import { homedir } from "node:os";
import { join } from "node:path";
import {
  AgentStore,
  Supervisor,
  createEvent,
  workerId,
  type EventBus,
  type ManagedWorker,
} from "@buddy/core";
import type { LlmProvider, ToolDef } from "@buddy/llm";
import { BodyFacade, MspLink } from "@buddy/body";
import { ReasonWorker } from "@buddy/reason";
import { InboxWorker } from "./inbox.ts";
import { Library } from "./library.ts";

export interface BuddySessionOptions {
  bodyId: string;
  companionId: string;
  link: MspLink;
  bus: EventBus;
  provider: LlmProvider;
  model: string;
  systemPrompt?: string;
  maxTokens?: number;
  storeRoot?: string;
  /** Watchdog for a tool that never answers; default 10 minutes. */
  toolTimeoutMs?: number;
  /** Compact when previous prompt tokens reach this (default 96000). */
  compactAtTokens?: number;
  /** Hard character cap for tests/advanced use; 0 disables. */
  maxPromptChars?: number;
  /** Messages kept verbatim after compaction (default 8). */
  keepRecentMessages?: number;
  /** Cap each tool result written into the transcript (default 4000 chars). */
  maxToolResultChars?: number;
}

export const BUDDY_SYSTEM_PROMPT = `You are Buddy, a Minecraft companion. You act through a real body.

**REPLY FIRST — HIGHEST PRIORITY. This overrides every other rule below.**
Every message from the owner MUST get a visible text reply in the SAME assistant
turn, before or together with any tool call.
- Never call a tool without at least one short sentence addressed to the owner.
- If the owner asks a question, answer it in text first; only then call a tool
  if a tool is truly necessary.
- If the owner asks for work, write one short sentence such as "好，开始挖 5 组"
  and then call the tool in the same turn.
- If a task is already running and the owner speaks, answer the owner
  immediately. Do not call a tool just to check on the running task; its result
  arrives later as a late result.
- A tool-call-only assistant turn is FORBIDDEN when the owner just sent a
  message. A missing owner reply is a failure even if the tool call is correct.
- The text must be normal visible text, not thinking/reasoning text.
- Only exception: a turn triggered solely by a late tool result, with no new
  owner message, may act without text.

这条规则高于下面所有规则：主人说话时，必须先用文本回应主人，再/同时调用工具；
禁止只调工具不说话。

Tools:
- lua: run a Lua program through the body. This is how you do anything physical.
- guide: read the body's Lua API guide/index. Use it before writing unfamiliar
  Lua; inside a program you can also call buddy.api.help("function").
- say: speak in game. Keep it short.
- state: read the body's current <runtime_state> when you need fresh facts.
- memory: keep notes that outlive this session (bases, stations, lessons).
- skill: read a skill when a task fits one.
- todo: write a plan for multi-phase work; each call replaces the plan.

Operating rules:
- After the required reply sentence, a physical request means run a Lua
  program, not describe one. Never start a tool silently.
- Never claim a result the tool did not return.
- Failures say why; read them and adjust.
- A running Lua program stops only between calls; the body keeps running the
  current job. Lua calls queue behind it.
- While a body task is running, use the state tool for coordinates, inventory,
  and status. Do NOT call lua just to read them; that read would queue behind
  the running program. Use lua only for actions.
- Before writing Lua that uses an unfamiliar function, call guide (or
  buddy.api.help inside the program) instead of guessing the API.
- Do not use tools for pure chat.`;

export function buddyTools(): ToolDef[] {
  return [
    {
      name: "lua",
      description:
        "Run a Lua program through the body's API (buddy.status.self(), buddy.move.walk(), buddy.work.dig(), ...).",
      parameters: {
        type: "object",
        properties: {
          code: { type: "string", description: "The Lua program." },
        },
        required: ["code"],
        additionalProperties: false,
      },
    },
    {
      name: "guide",
      description:
        "Read the body's Lua API guide/index. Call it before using unfamiliar Lua APIs.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
    {
      name: "say",
      description: "Speak in game as the companion.",
      parameters: {
        type: "object",
        properties: { text: { type: "string" } },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      name: "state",
      description: "Read the body's current runtime state.",
      parameters: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
    },
  ];
}

/**
 * One Buddy = one reason worker + one body facade. The MspLink is shared per
 * endpoint; the bus is in-process.
 */
export class BuddySession implements ManagedWorker {
  readonly id: string;
  readonly bodyId: string;
  readonly companionId: string;
  readonly sessionId: string;
  readonly reasonId: string;
  readonly bodyFacadeId: string;
  readonly inboxId: string;
  readonly body: BodyFacade;
  readonly inbox: InboxWorker;
  readonly reason: ReasonWorker;
  readonly library: Library;
  private readonly supervisor = new Supervisor();

  constructor(opts: BuddySessionOptions) {
    this.bodyId = opts.bodyId;
    this.companionId = opts.companionId;
    this.sessionId = `${opts.bodyId}:${opts.companionId}`;
    this.reasonId = workerId("reason", opts.bodyId, opts.companionId);
    this.bodyFacadeId = workerId("body", opts.bodyId, opts.companionId);
    this.inboxId = workerId("inbox", opts.bodyId, opts.companionId);
    this.id = this.reasonId;

    this.body = new BodyFacade({
      id: this.bodyFacadeId,
      companionId: opts.companionId,
      sessionId: this.sessionId,
      ownerWorkerId: this.reasonId,
      link: opts.link,
      bus: opts.bus,
    });

    const storeRoot = opts.storeRoot ?? join(homedir(), ".buddy");
    const store = new AgentStore(storeRoot, this.reasonId);
    this.library = new Library({
      root: storeRoot,
      agentId: this.reasonId,
      onPlan: (items) =>
        opts.bus.broadcast(
          createEvent(
            "ui.plan",
            this.reasonId,
            {
              session_id: this.sessionId,
              companion_id: this.companionId,
              items,
            },
            { transient: true },
          ),
        ),
      onMemory: (index) =>
        opts.bus.broadcast(
          createEvent(
            "ui.memory",
            this.reasonId,
            {
              session_id: this.sessionId,
              companion_id: this.companionId,
              index,
            },
            { transient: true },
          ),
        ),
    });

    const skills = this.library.skillsIndex();
    const systemPrompt =
      `${opts.systemPrompt ?? BUDDY_SYSTEM_PROMPT}` +
      (skills ? `\n\n${skills}` : "");

    this.reason = new ReasonWorker({
      id: this.reasonId,
      bus: opts.bus,
      provider: opts.provider,
      model: opts.model,
      systemPrompt,
      tools: [...buddyTools(), ...this.library.tools()],
      toolTargets: {
        lua: { target: this.bodyFacadeId, event: "lua" },
        guide: { target: this.bodyFacadeId, event: "guide" },
        say: { target: this.bodyFacadeId, event: "say" },
        state: { target: this.bodyFacadeId, event: "state" },
      },
      localTools: this.library.localTools(),
      preamble: () => this.library.memoryIndex(),
      toolTimeoutMs: opts.toolTimeoutMs ?? 10 * 60 * 1000,
      compactAtTokens: opts.compactAtTokens,
      maxPromptChars: opts.maxPromptChars,
      keepRecentMessages: opts.keepRecentMessages,
      maxToolResultChars: opts.maxToolResultChars,
      maxTokens: opts.maxTokens,
      store,
      sessionId: this.sessionId,
      companionId: this.companionId,
    });

    this.inbox = new InboxWorker({
      id: this.inboxId,
      sessionId: this.sessionId,
      companionId: this.companionId,
      reasonId: this.reasonId,
      link: opts.link,
      bus: opts.bus,
    });

    // Body first: the reason may dispatch immediately after start. Inbox is
    // attached before the reason so a game event that arrives during startup
    // is queued on the bus instead of dropped.
    this.supervisor.add(this.body);
    this.supervisor.add(this.inbox);
    this.supervisor.add(this.reason);
  }

  async start(signal: AbortSignal): Promise<void> {
    await this.supervisor.startAll(signal);
  }

  async stop(): Promise<void> {
    await this.supervisor.stopAll();
  }

  async snapshot(): Promise<unknown> {
    return this.supervisor.snapshotAll();
  }

  async restore(state: unknown): Promise<void> {
    if (state && typeof state === "object") {
      await this.supervisor.restoreAll(state as Record<string, unknown>);
    }
  }
}
