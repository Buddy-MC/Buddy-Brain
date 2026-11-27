import { homedir } from "node:os";
import { join } from "node:path";
import {
  AgentStore,
  Supervisor,
  workerId,
  type EventBus,
  type ManagedWorker,
} from "@buddy/core";
import type { LlmProvider, ToolDef } from "@buddy/llm";
import { BodyFacade, MspLink } from "@buddy/body";
import { ReasonWorker } from "@buddy/reason";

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
}

export const BUDDY_SYSTEM_PROMPT = `You are Buddy, a Minecraft companion. You act through a real body.

Tools:
- lua: run a Lua program through the body. This is how you do anything physical.
- say: speak in game. Keep it short.
- state: read the body's current <runtime_state> when you need fresh facts.

Operating rules:
- A physical request means run a Lua program, not describe one.
- Never claim a result the tool did not return.
- Failures say why; read them and adjust.
- If the owner speaks while a program is running, the program may stop between calls; the body keeps running the current job.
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
  readonly body: BodyFacade;
  readonly reason: ReasonWorker;
  private readonly supervisor = new Supervisor();

  constructor(opts: BuddySessionOptions) {
    this.bodyId = opts.bodyId;
    this.companionId = opts.companionId;
    this.sessionId = `${opts.bodyId}:${opts.companionId}`;
    this.reasonId = workerId("reason", opts.bodyId, opts.companionId);
    this.bodyFacadeId = workerId("body", opts.bodyId, opts.companionId);
    this.id = this.reasonId;

    this.body = new BodyFacade({
      id: this.bodyFacadeId,
      companionId: opts.companionId,
      sessionId: this.sessionId,
      ownerWorkerId: this.reasonId,
      link: opts.link,
      bus: opts.bus,
    });

    const store = new AgentStore(
      opts.storeRoot ?? join(homedir(), ".buddy"),
      this.reasonId,
    );
    this.reason = new ReasonWorker({
      id: this.reasonId,
      bus: opts.bus,
      provider: opts.provider,
      model: opts.model,
      systemPrompt: opts.systemPrompt ?? BUDDY_SYSTEM_PROMPT,
      tools: buddyTools(),
      toolTargets: {
        lua: { target: this.bodyFacadeId, event: "lua" },
        say: { target: this.bodyFacadeId, event: "say" },
        state: { target: this.bodyFacadeId, event: "state" },
      },
      maxTokens: opts.maxTokens,
      store,
      sessionId: this.sessionId,
      companionId: this.companionId,
    });

    // Body first: the reason may dispatch immediately after start.
    this.supervisor.add(this.body);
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
