import {
  RequestTracker,
  createEvent,
  errorText,
  newId,
  replyText,
  type AgentStore,
  type Event,
  type EventType,
  type Identity,
  type Mailbox,
  type ManagedWorker,
  type PreemptCause,
} from "@buddy/core";
import {
  LlmError,
  messageText,
  type ContentBlock,
  type LlmProvider,
  type LlmRequest,
  type Message,
  type ToolCallBlock,
  type ToolDef,
} from "@buddy/llm";

export interface ToolTarget {
  target: string;
  event: EventType;
}

export interface ReasonWorkerOptions {
  id: string;
  bus: import("@buddy/core").EventBus;
  provider: LlmProvider;
  model: string;
  systemPrompt: string;
  tools: ToolDef[];
  toolTargets: Record<string, ToolTarget>;
  /** Self-extensions: memory/skill/todo, context ops, etc. */
  localTools?: Record<
    string,
    (args: Record<string, unknown>) => Promise<unknown> | unknown
  >;
  /** Injected into the transcript when it changes (e.g. <memory> index). */
  preamble?: () => Promise<string> | string;
  /** Watchdog for a round whose tools never answer; 0 disables. */
  toolTimeoutMs?: number;
  /**
   * When a body action (a lua program) has run this long without finishing, open
   * one planning round: read state and write the todo plan, without repeating the
   * running call. 0 disables. Only lua triggers it; reads do not wait this long.
   */
  planAheadMs?: number;
  /** Compact when the previous prompt reached this many tokens; ~70% of context. */
  compactAtTokens?: number;
  /** Hard character cap (advanced/testing); 0 disables. */
  maxPromptChars?: number;
  /** Messages kept verbatim after compaction. */
  keepRecentMessages?: number;
  /** Cap each tool result written into the transcript; 0 disables. */
  maxToolResultChars?: number;
  maxTokens?: number;
  effort?: string;
  store?: AgentStore;
  identity?: Identity;
  /** UI routing key for this Buddy (bodyId:companionId). */
  sessionId?: string;
  /** Companion UUID, for UI/roster correlation. */
  companionId?: string;
}

interface ReasonState {
  transcript: Message[];
  tracker: ReturnType<RequestTracker["state"]>;
  toolCallSeq: number;
  model: string;
}

/**
 * niq's reason mechanism, in TypeScript.
 *
 * One event loop, one LLM call per round, a RequestTracker that parks instead
 * of cancelling, and a transcript with tool placeholders. It never awaits a
 * tool: the round ends after dispatch; results are later events.
 */
export class ReasonWorker implements ManagedWorker {
  readonly id: string;
  private readonly bus: import("@buddy/core").EventBus;
  private readonly provider: LlmProvider;
  private readonly model: string;
  private readonly systemPrompt: string;
  private readonly tools: ToolDef[];
  private readonly toolTargets: Record<string, ToolTarget>;
  private readonly localTools: Record<
    string,
    (args: Record<string, unknown>) => Promise<unknown> | unknown
  >;
  private readonly preamble?: () => Promise<string> | string;
  private readonly toolTimeoutMs: number;
  private readonly planAheadMs: number;
  private readonly compactAtTokens: number;
  private readonly maxPromptChars: number;
  private readonly keepRecentMessages: number;
  private readonly maxToolResultChars: number;
  private readonly maxTokens: number;
  private readonly effort?: string;
  private readonly store?: AgentStore;
  private readonly identity: Identity;
  private readonly sessionId?: string;
  private readonly companionId?: string;

  private mailbox?: Mailbox<Event>;
  private readonly tracker = new RequestTracker();
  private transcript: Message[] = [];
  private needReason = false;
  private isReasoning = false;
  private cancelReason: AbortController | null = null;
  private toolTimer: NodeJS.Timeout | null = null;
  private planTimer: NodeJS.Timeout | null = null;
  private planAheadSent = false;
  private planningRound = false;
  private interruptReason: PreemptCause | "" = "";
  private immediateReasoningCause: PreemptCause | "" = "";
  private currentTraceID = "";
  private lastPreamble = "";
  private lastPromptTokens = 0;
  private toolCallSeq = 0;
  private stopped = false;
  private started = false;
  private persistChain: Promise<void> = Promise.resolve();

  constructor(opts: ReasonWorkerOptions) {
    this.id = opts.id;
    this.bus = opts.bus;
    this.provider = opts.provider;
    this.model = opts.model;
    this.systemPrompt = opts.systemPrompt;
    this.tools = opts.tools;
    this.toolTargets = opts.toolTargets;
    this.localTools = opts.localTools ?? {};
    this.preamble = opts.preamble;
    this.toolTimeoutMs = opts.toolTimeoutMs ?? 0;
    this.planAheadMs = opts.planAheadMs ?? 0;
    this.compactAtTokens = opts.compactAtTokens ?? 800_000;
    this.maxPromptChars = opts.maxPromptChars ?? 0;
    this.keepRecentMessages = Math.max(2, opts.keepRecentMessages ?? 8);
    this.maxToolResultChars = opts.maxToolResultChars ?? 4_000;
    this.maxTokens = opts.maxTokens ?? 8192;
    this.effort = opts.effort;
    this.store = opts.store;
    this.identity = opts.identity ?? this.defaultIdentity();
    this.sessionId = opts.sessionId;
    this.companionId = opts.companionId;
  }

  async start(signal: AbortSignal): Promise<void> {
    if (this.started) throw new Error(`reason ${this.id}: already started`);
    this.started = true;
    this.mailbox = this.bus.attach(this.id, this.identity);
    await this.load();
    void this.watch(signal);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.clearToolTimer();
    this.clearPlanTimer();
    this.planAheadSent = false;
    this.planningRound = false;
    this.cancelReason?.abort();
    this.mailbox?.close();
    this.mailbox = undefined;
    await this.flushPersist();
    this.bus.detach(this.id);
  }

  async snapshot(): Promise<unknown> {
    const state: ReasonState = {
      transcript: this.transcript,
      tracker: this.tracker.state(),
      toolCallSeq: this.toolCallSeq,
      model: this.model,
    };
    return state;
  }

  async restore(state: unknown): Promise<void> {
    const s = state as Partial<ReasonState> | undefined;
    if (!s) return;
    if (Array.isArray(s.transcript)) {
      this.transcript = s.transcript.filter(isMessage);
    }
    this.tracker.restore(s.tracker);
    if (typeof s.toolCallSeq === "number") this.toolCallSeq = s.toolCallSeq;

    const parked = this.tracker.parkAll("restart");
    for (const req of parked) {
      this.setToolResult(req.callId, `[tool call parked: restart]`, true);
    }
    this.clearPlanTimer();
    this.planAheadSent = false;
    this.planningRound = false;
    this.lastPreamble = "";
    this.persist();
  }

  // ── event loop ─────────────────────────────────────────────────────────

  private clearToolTimer(): void {
    if (!this.toolTimer) return;
    clearTimeout(this.toolTimer);
    this.toolTimer = null;
  }

  private clearPlanTimer(): void {
    if (!this.planTimer) return;
    clearTimeout(this.planTimer);
    this.planTimer = null;
  }

  private async watch(signal: AbortSignal): Promise<void> {
    while (!this.stopped && !signal.aborted) {
      const evt = await this.mailbox?.next();
      if (!evt) break;
      try {
        this.process(evt);
      } catch (err) {
        this.broadcast("system.error", { error: errorMessage(err) });
      }
      this.tryReason(signal);
    }
  }

  private process(evt: Event): void {
    if (evt.traceId) this.currentTraceID = evt.traceId;
    switch (evt.type) {
      case "worker.input":
        this.handleInput(evt);
        return;
      case "request.completed":
      case "request.failed":
      case "request.rejected":
        this.handleToolResult(evt);
        return;
      case "request.progressed":
        return; // UI only by default
      case "worker.abort":
        this.handleAbort();
        return;
      case "agent.message":
        this.handleAgentMessage(evt);
        return;
      case "timer.timeout":
        this.appendUser("[system] tool call timeout");
        this.needReason = true;
        return;
      default:
        return;
    }
  }

  private handleInput(evt: Event): void {
    const payload = asObject(evt.payload);
    const text =
      typeof payload.text === "string" ? payload.text : replyText(payload);
    if (!text) return;
    this.appendUser(text);

    const mode = payload.input_mode;
    if (mode === "schedule") {
      if (!this.isReasoning && this.tracker.resolved()) this.needReason = true;
      return;
    }
    if (mode === "interrupt") {
      this.interruptReason = "input";
      this.cancelReason?.abort();
      this.immediateReasoningCause = "input";
      this.needReason = true;
      return;
    }
    this.immediateReasoningCause = "input";
    this.needReason = true;
  }

  /**
   * A peer agent message. It is appended as user context, but only wakes the
   * reason worker when the sender was allowed to ask for a wake (leader
   * assign/escalate); ordinary peer notes stay ambient until the next round.
   */
  private handleAgentMessage(evt: Event): void {
    const p = asObject(evt.payload);
    const text = typeof p.text === "string" ? p.text : "";
    if (!text) return;
    const from = typeof p.from_name === "string" ? p.from_name : String(p.from ?? "agent");
    const intent = typeof p.intent === "string" ? p.intent : "note";
    const refs = Array.isArray(p.refs) ? p.refs.map(String).join(", ") : "";
    const reply = typeof p.reply_to === "string" && p.reply_to ? ` reply_to=${p.reply_to}` : "";
    const head =
      `[agent message from ${from} (${intent})` +
      `${refs ? ` refs=${refs}` : ""}${reply}]`;
    this.appendUser(`${head}\n${text}`);
    if (p.wake === true) {
      this.immediateReasoningCause = "input";
      this.needReason = true;
    }
  }

  private handleToolResult(evt: Event): void {
    const normal = this.tracker.handleResponse(evt);
    if (normal) {
      this.setToolResult(
        normal.callId,
        resultText(evt),
        evt.type !== "request.completed",
      );
      if (this.tracker.resolved()) {
        this.clearToolTimer();
        this.clearPlanTimer();
        this.planAheadSent = false;
        this.needReason = true;
      }
      this.persist();
      return;
    }

    const late = this.tracker.resolveLate(evt);
    if (!late) return;
    const text = this.clipToolResult(resultText(evt));
    this.pushUser(
      `[Late result for tool call ${late.callId} (${late.name})]\n${text}`,
    );
    const quiet = late.parkCause === "abort" || late.parkCause === "restart";
    this.clearPlanTimer();
    this.planAheadSent = false;
    if (!quiet && this.tracker.resolved()) {
      // Even if a round is streaming right now, process the late result as
      // soon as this round ends; otherwise it can sit unread until the next
      // unrelated event.
      this.needReason = true;
    }
    this.persist();
  }

  private handleAbort(): void {
    this.interruptReason = "abort";
    this.clearToolTimer();
    this.clearPlanTimer();
    this.planAheadSent = false;
    this.planningRound = false;
    this.cancelReason?.abort();
    // Cancel every still-tracked call, including calls parked by an earlier
    // owner message. parkAll() only returns calls that were pending, so using
    // its return value here missed exactly the task the owner wanted stopped.
    const all = this.tracker.state();
    this.tracker.parkAll("abort");
    for (const req of all) {
      this.setToolResult(req.callId, `[tool call parked: abort]`, true);
      this.sendCancel(req.targetId, req.callId);
    }
    this.appendUser(
      `[system] reasoning was aborted. ${all.length} tool call(s) stopped.`,
    );
    this.needReason = false;
    if (!this.isReasoning) {
      this.broadcast("reason.end", {
        worker_id: this.id,
        stop_reason: "aborted",
      });
    }
    this.persist();
  }

  // ── scheduling ─────────────────────────────────────────────────────────

  private tryReason(signal: AbortSignal): void {
    if (this.stopped || !this.needReason || this.isReasoning) return;
    this.isReasoning = true;
    this.needReason = false;
    void this.reason(signal).catch((err) => {
      this.isReasoning = false;
      this.cancelReason = null;
      this.broadcast("system.error", { error: errorMessage(err) });
    });
  }

  /**
   * Keep the prompt bounded. Old turns are replaced by a compact model-written
   * summary; recent turns and any still-tracked tool calls stay verbatim.
   */
  private async compactIfNeeded(
    signal: AbortSignal,
    traceId: string,
  ): Promise<void> {
    if (this.compactAtTokens <= 0 && this.maxPromptChars <= 0) return;
    const before = transcriptChars(this.transcript);
    const estimatedTokens =
      this.lastPromptTokens > 0
        ? this.lastPromptTokens
        : Math.ceil(before / 2.5);
    const overTokens =
      this.compactAtTokens > 0 && estimatedTokens >= this.compactAtTokens;
    const overChars =
      this.maxPromptChars > 0 && before > this.maxPromptChars;
    if (!overTokens && !overChars) return;
    if (this.transcript.length <= this.keepRecentMessages + 1) return;

    let split = Math.max(0, this.transcript.length - this.keepRecentMessages);

    // Never summarize a call that the tracker may still answer.
    const active = new Set(this.tracker.state().map((r) => r.callId));
    let protectedStart = this.transcript.length;
    for (let i = 0; i < this.transcript.length; i += 1) {
      const msg = this.transcript[i];
      if (msg.toolCallId && active.has(msg.toolCallId)) {
        protectedStart = Math.min(protectedStart, i);
      }
      for (const block of msg.content) {
        if (
          block.type === "tool_call" &&
          active.has(block.id)
        ) {
          protectedStart = Math.min(protectedStart, i);
        }
      }
    }
    split = Math.min(split, protectedStart);

    // Do not cut between an assistant tool_call and its tool result.
    while (
      split > 0 &&
      (this.transcript[split]?.role === "tool" ||
        (this.transcript[split - 1]?.role === "assistant" &&
          this.transcript[split]?.role === "tool"))
    ) {
      split -= 1;
    }
    if (split <= 0) return;

    const old = this.transcript.slice(0, split);
    const recent = this.transcript.slice(split);
    const summary = await this.summarize(old, signal, traceId);
    if (!summary) return;

    const summaryText = `<conversation_summary>\n${summary}\n</conversation_summary>`;
    this.transcript = [
      { role: "user", content: [{ type: "text", text: summaryText }] },
      ...recent,
    ];
    this.lastPreamble = "";
    this.lastPromptTokens = 0;
    this.persist();

    const after = transcriptChars(this.transcript);
    this.broadcast(
      "context.compressed",
      {
        before_tokens: estimatedTokens,
        before_chars: before,
        after_chars: after,
        omitted_messages: old.length,
        kept_messages: recent.length,
        summary_chars: summary.length,
        trace_id: traceId,
      },
      false,
      traceId,
    );
  }

  private async summarize(
    messages: Message[],
    signal: AbortSignal,
    traceId: string,
  ): Promise<string> {
    const startedAt = Date.now();
    const req: LlmRequest = {
      model: this.model,
      system: COMPACTION_SYSTEM,
      messages: snapshotMessages(messages),
      tools: [],
      maxTokens: 900,
    };
    let text = "";
    let usage:
      | {
          input: number;
          output: number;
          cacheRead?: number;
          cacheWrite?: number;
          cacheMiss?: number;
        }
      | null = null;
    try {
      for await (const evt of this.provider.stream(req, signal)) {
        switch (evt.type) {
          case "text_delta":
            text += evt.text;
            break;
          case "usage":
            usage = {
              input: evt.input,
              output: evt.output,
              ...(evt.cacheRead === undefined ? {} : { cacheRead: evt.cacheRead }),
              ...(evt.cacheWrite === undefined
                ? {}
                : { cacheWrite: evt.cacheWrite }),
              ...(evt.cacheMiss === undefined
                ? {}
                : { cacheMiss: evt.cacheMiss }),
            };
            break;
          case "error":
            throw evt.error;
          default:
            break;
        }
      }
    } catch (err) {
      if (signal.aborted || isAbortError(err)) return "";
      this.broadcast("system.error", {
        error: `compaction failed: ${errorMessage(err)}`,
      });
      return "";
    }

    if (usage) {
      this.broadcast(
        "reason.usage",
        {
          model: this.model,
          phase: "compaction",
          input_tokens: usage.input,
          output_tokens: usage.output,
          total_tokens: usage.input + usage.output,
          ...(usage.cacheRead === undefined
            ? {}
            : { cache_read_tokens: usage.cacheRead }),
          ...(usage.cacheWrite === undefined
            ? {}
            : { cache_write_tokens: usage.cacheWrite }),
          ...(usage.cacheMiss === undefined
            ? {}
            : { cache_miss_tokens: usage.cacheMiss }),
          stop_reason: "stop",
          duration_ms: Date.now() - startedAt,
          transcript_messages: messages.length,
          transcript_chars: transcriptChars(messages),
          system_chars: COMPACTION_SYSTEM.length,
          tool_count: 0,
          tool_calls: [],
          trace_id: traceId,
        },
        false,
        traceId,
      );
    }
    return text.trim();
  }

  private async reason(signal: AbortSignal): Promise<void> {
    this.clearToolTimer();
    this.clearPlanTimer();
    this.planAheadSent = false;
    const planning = this.planningRound;
    this.planningRound = false;
    const cause = this.immediateReasoningCause || "superseded";
    this.immediateReasoningCause = "";
    const parked = this.tracker.parkAll(cause);
    const stopped = cause === "abort" || cause === "restart";
    for (const req of parked) {
      this.setToolResult(
        req.callId,
        stopped
          ? `[tool call parked: ${cause}]`
          : "[still running; result will arrive later]",
        stopped,
      );
    }

    const traceId = this.currentTraceID || newId();
    this.currentTraceID = traceId;

    const controller = new AbortController();
    this.cancelReason = controller;
    const combined = AbortSignal.any([signal, controller.signal]);

    await this.compactIfNeeded(combined, traceId);

    const preamble = await this.preamble?.();
    if (preamble && preamble !== this.lastPreamble) {
      this.pushUser(preamble);
      this.lastPreamble = preamble;
      this.persist();
    }

    const roundStartedAt = Date.now();
    const promptMessages = this.transcript.length;
    const promptChars = transcriptChars(this.transcript);
    const systemChars = this.systemPrompt.length;

    this.broadcast(
      "reason.start",
      {
        worker_id: this.id,
        transcript_messages: promptMessages,
        transcript_chars: promptChars,
        system_chars: systemChars,
        tool_count: this.tools.length,
      },
      false,
      traceId,
    );

    const req: LlmRequest = {
      model: this.model,
      system: this.systemPrompt,
      messages: snapshotMessages(this.transcript),
      tools: this.tools,
      maxTokens: this.maxTokens,
      ...(this.effort ? { effort: this.effort } : {}),
    };

    let text = "";
    let thinking = "";
    const calls: Array<{ id: string; name: string; args: string }> = [];
    let stopReason = "stop";
    let usage:
      | {
          input: number;
          output: number;
          cacheRead?: number;
          cacheWrite?: number;
          cacheMiss?: number;
        }
      | null = null;

    try {
      for await (const evt of this.provider.stream(req, combined)) {
        switch (evt.type) {
          case "text_delta":
            text += evt.text;
            this.broadcast(
              "reason.text_delta",
              { text: evt.text },
              true,
              traceId,
            );
            break;
          case "thinking_delta":
            thinking += evt.text;
            this.broadcast(
              "reason.thinking_delta",
              { text: evt.text },
              true,
              traceId,
            );
            break;
          case "tool_call":
            calls.push({ id: evt.id, name: evt.name, args: evt.arguments });
            break;
          case "done":
            stopReason = evt.stopReason;
            break;
          case "error":
            throw evt.error;
          case "usage":
            this.lastPromptTokens = evt.input;
            usage = {
              input: evt.input,
              output: evt.output,
              ...(evt.cacheRead === undefined ? {} : { cacheRead: evt.cacheRead }),
              ...(evt.cacheWrite === undefined
                ? {}
                : { cacheWrite: evt.cacheWrite }),
              ...(evt.cacheMiss === undefined
                ? {}
                : { cacheMiss: evt.cacheMiss }),
            };
            break;
        }
      }
    } catch (err) {
      const aborted =
        controller.signal.aborted ||
        signal.aborted ||
        (err instanceof LlmError && err.kind === "aborted") ||
        isAbortError(err);
      if (aborted) {
        if (text || thinking) {
          const blocks: ContentBlock[] = [];
          if (thinking) blocks.push({ type: "thinking", text: thinking });
          if (text) blocks.push({ type: "text", text });
          this.transcript.push({
            role: "assistant",
            content: blocks,
            stopReason: "interrupted",
          });
          this.persist();
        }
        this.broadcast(
          "reason.interrupted",
          {
            reason: this.interruptReason || "unknown",
            preserved_chars: text.length + thinking.length,
            preserved_text: text || thinking,
          },
          false,
          traceId,
        );
        this.broadcast(
          "reason.end",
          { worker_id: this.id, stop_reason: "interrupted" },
          false,
          traceId,
        );
        this.interruptReason = "";
        this.isReasoning = false;
        this.cancelReason = null;
        this.persist();
        this.tryReason(signal);
        return;
      }

      const message = `Error: ${errorMessage(err)}`;
      this.broadcast(
        "reason.response",
        { content: [message], stop_reason: "error" },
        false,
        traceId,
      );
      this.broadcast(
        "reason.end",
        { worker_id: this.id, stop_reason: "error" },
        false,
        traceId,
      );
      this.isReasoning = false;
      this.cancelReason = null;
      this.persist();
      this.tryReason(signal);
      return;
    }

    const content: ContentBlock[] = [];
    if (thinking) content.push({ type: "thinking", text: thinking });
    if (text) content.push({ type: "text", text });
    for (const call of calls) {
      const id = call.id || `call_${++this.toolCallSeq}`;
      call.id = id;
      content.push({
        type: "tool_call",
        id,
        name: call.name,
        arguments: call.args,
      });
    }
    if (content.length > 0) {
      this.transcript.push({
        role: "assistant",
        content,
        stopReason,
      });
      this.persist();
    }

    if (text) {
      this.broadcast(
        "reason.response",
        { content: [text], stop_reason: stopReason },
        false,
        traceId,
      );
    }
    if (usage) {
      this.broadcast(
        "reason.usage",
        {
          model: this.model,
          input_tokens: usage.input,
          output_tokens: usage.output,
          total_tokens: usage.input + usage.output,
          ...(usage.cacheRead === undefined
            ? {}
            : { cache_read_tokens: usage.cacheRead }),
          ...(usage.cacheWrite === undefined
            ? {}
            : { cache_write_tokens: usage.cacheWrite }),
          ...(usage.cacheMiss === undefined
            ? {}
            : { cache_miss_tokens: usage.cacheMiss }),
          stop_reason: stopReason,
          duration_ms: Date.now() - roundStartedAt,
          transcript_messages: promptMessages,
          transcript_chars: promptChars,
          system_chars: systemChars,
          tool_count: this.tools.length,
          tool_calls: calls.map((c) => c.name),
          trace_id: traceId,
        },
        false,
        traceId,
      );
    }
    this.broadcast(
      "reason.end",
      { worker_id: this.id, stop_reason: stopReason },
      false,
      traceId,
    );

    let dispatched = 0;
    let localDispatched = 0;
    for (const call of calls) {
      if (planning && call.name === "lua") {
        this.appendToolPlaceholder(call.id, call.name, "[blocked: planning turn]");
        this.setToolResult(
          call.id,
          "A body action is still running. This planning turn must not repeat it or queue another: "
            + "plan with todo/state and end the turn.",
          true,
        );
        continue;
      }
      const target = this.toolTargets[call.name];
      let args: Record<string, unknown> = {};
      try {
        const parsed = JSON.parse(call.args || "{}");
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          args = parsed as Record<string, unknown>;
        }
      } catch {
        // leave args empty; the target will reject if it needs something
      }

      const local = this.localTools[call.name];
      if (local) {
        this.appendToolPlaceholder(call.id, call.name, "[pending]");
        try {
          const result = await local(args);
          const text = localToolText(result);
          this.setToolResult(
            call.id,
            text,
            isObject(result) && result.success === false,
          );
        } catch (err) {
          this.setToolResult(call.id, errorMessage(err), true);
        }
        localDispatched += 1;
        continue;
      }

      if (!target) {
        this.appendToolPlaceholder(call.id, call.name, "[unknown tool]");
        this.setToolResult(
          call.id,
          `Unknown tool '${call.name}': tool not available - not dispatched.`,
          true,
        );
        continue;
      }

      this.appendToolPlaceholder(call.id, call.name, "[pending]");
      // add before send: a fast reply must find a tracked request.
      this.tracker.add(target.target, [{ id: call.id, name: call.name }]);
      this.bus.send(
        createEvent(target.event, this.id, args, {
          requestId: call.id,
          traceId,
        }),
        [target.target],
      );
      dispatched += 1;
    }
    this.persist();

    if (calls.length > 0 && dispatched === 0) {
      // Local tools resolved immediately; give the model a round to read them.
      if (localDispatched > 0) this.needReason = true;
    }
    if (dispatched > 0 && this.toolTimeoutMs > 0) {
      this.toolTimer = setTimeout(() => {
        this.toolTimer = null;
        if (this.stopped) return;
        this.appendUser("[system] tool call timeout");
        this.needReason = true;
        this.tryReason(signal);
      }, this.toolTimeoutMs);
      this.toolTimer.unref();
    }
    this.armPlanAhead(signal);
    this.isReasoning = false;
    this.cancelReason = null;
    this.tryReason(signal);
  }

  /**
   * A body program can run for minutes, and the reason worker is idle while it
   * does. After {@link planAheadMs} with a lua call still pending, open ONE
   * planning round: the model reads state and writes the next steps to the todo
   * plan, without repeating or queueing body actions. Only when the reason is
   * idle — an owner round has priority.
   */
  private armPlanAhead(signal: AbortSignal): void {
    if (this.planAheadMs <= 0 || this.planAheadSent || this.planTimer) return;
    const pending = this.tracker
      .state()
      .filter((req) => req.status === "pending");
    if (!pending.some((req) => req.name === "lua")) return;
    this.planTimer = setTimeout(() => {
      this.planTimer = null;
      if (this.stopped || this.tracker.resolved()) return;
      if (this.isReasoning) {
        this.armPlanAhead(signal);
        return;
      }
      const names = [
        ...new Set(
          this.tracker
            .state()
            .filter((req) => req.status === "pending")
            .map((req) => req.name),
        ),
      ].join(", ");
      this.planAheadSent = true;
      this.planningRound = true;
      this.appendUser(
        `[system] ${names} is still running in the body. This is a planning turn, not an owner message: ` +
          `do not repeat the pending call or queue another body action, and do not claim its result. ` +
          `Use state for fresh facts and todo to write the next steps you will take when it returns. ` +
          `End the turn after the plan.`,
      );
      this.needReason = true;
      this.tryReason(signal);
    }, this.planAheadMs);
    this.planTimer.unref();
  }

  // ── transcript helpers ─────────────────────────────────────────────────

  private appendUser(text: string): void {
    this.pushUser(text);
    this.persist();
  }

  private pushUser(text: string): void {
    this.transcript.push({
      role: "user",
      content: [{ type: "text", text }],
    });
  }

  private appendToolPlaceholder(
    callId: string,
    name: string,
    text: string,
  ): void {
    this.transcript.push({
      role: "tool",
      content: [{ type: "text", text }],
      toolCallId: callId,
      toolName: name,
    });
  }

  private setToolResult(callId: string, text: string, isError: boolean): void {
    const clipped = this.clipToolResult(text);
    for (let i = this.transcript.length - 1; i >= 0; i--) {
      const msg = this.transcript[i];
      if (msg.role === "tool" && msg.toolCallId === callId) {
        msg.content = [{ type: "text", text: clipped }];
        msg.isError = isError;
        return;
      }
    }
    // A late result may arrive after compaction/restore without its placeholder.
    this.appendToolPlaceholder(callId, "", clipped);
    const added = this.transcript[this.transcript.length - 1];
    added.isError = isError;
  }

  private clipToolResult(text: string): string {
    const max = this.maxToolResultChars;
    if (max <= 0 || text.length <= max) return text;
    return `${text.slice(0, max)}\n…[truncated ${text.length - max} chars]`;
  }

  private sendCancel(target: string, callId: string): void {
    this.bus.send(
      createEvent(
        "request.cancel",
        this.id,
        {},
        { requestId: callId, traceId: this.currentTraceID },
      ),
      [target],
    );
  }

  /**
   * UI routing metadata. `Event.source` remains the authoritative worker
   * identity; these fields let a multi-Buddy UI route without knowing the
   * reason-id → session mapping.
   */
  private meta(): Record<string, unknown> {
    return {
      ...(this.sessionId ? { session_id: this.sessionId } : {}),
      ...(this.companionId ? { companion_id: this.companionId } : {}),
    };
  }

  private broadcast(
    type: EventType,
    payload: Record<string, unknown>,
    transient = false,
    traceId?: string,
  ): void {
    this.bus.broadcast(
      createEvent(type, this.id, { ...this.meta(), ...payload }, {
        transient,
        traceId: traceId ?? this.currentTraceID,
      }),
    );
  }

  // ── persistence ────────────────────────────────────────────────────────

  private async load(): Promise<void> {
    if (!this.store) return;
    try {
      const rows = await this.store.transcript.readAll();
      this.transcript = rows.filter(isMessage);
    } catch {
      this.transcript = [];
    }
    try {
      const rows = await this.store.state.readAll();
      const last = rows.at(-1) as
        | {
            tracker?: unknown;
            toolCallSeq?: unknown;
          }
        | undefined;
      if (last) {
        this.tracker.restore(last.tracker as never);
        if (typeof last.toolCallSeq === "number") {
          this.toolCallSeq = last.toolCallSeq;
        }
      }
    } catch {
      // A corrupt/missing state file only costs the pending tracker entries.
    }
    const parked = this.tracker.parkAll("restart");
    for (const req of parked) {
      this.setToolResult(req.callId, `[tool call parked: restart]`, true);
    }
    this.lastPreamble = "";
    this.persist();
  }

  private persist(): void {
    if (!this.store) return;
    this.persistChain = this.persistChain
      .then(() => this.writeTranscript())
      .then(() => this.writeState())
      .catch(() => undefined);
  }

  private async writeTranscript(): Promise<void> {
    if (!this.store) return;
    await this.store.ensure();
    await this.store.transcript.clear();
    for (const msg of this.transcript) {
      await this.store.transcript.append(msg);
    }
  }

  private async writeState(): Promise<void> {
    if (!this.store) return;
    await this.store.ensure();
    await this.store.state.clear();
    await this.store.state.append({
      tracker: this.tracker.state(),
      toolCallSeq: this.toolCallSeq,
      model: this.model,
      updatedAt: Date.now(),
    });
  }

  private async flushPersist(): Promise<void> {
    this.persist();
    await this.persistChain;
  }

  // ── identity ───────────────────────────────────────────────────────────

  private defaultIdentity(): Identity {
    const toolGrants = Object.entries(this.toolTargets).map(
      ([name, target]) => ({
        type: name,
        target: target.target,
      }),
    );
    return {
      id: this.id,
      publishAllow: [
        { type: "request.*", target: "*" },
        { type: "reason.*", target: "*" },
        { type: "message", target: "*" },
        { type: "request", target: "*" },
        { type: "worker.input", target: "*" },
        { type: "worker.ready", target: "*" },
        { type: "request.cancel", target: "*" },
        { type: "context.*", target: "*" },
        ...toolGrants,
      ],
      subscribeAllow: [
        { type: "worker.input" },
        { type: "worker.abort" },
        { type: "agent.message" },
        { type: "request.*" },
        { type: "timer.timeout" },
        { type: "worker.ready" },
        { type: "worker.gone" },
      ],
    };
  }
}

const COMPACTION_SYSTEM = `You compress a Minecraft companion's chat history.
Return only a compact summary, no preamble and no tool calls. Preserve:
- the owner's identity, preferences, and explicit instructions;
- the current goal, unfinished task, and any tool call still running;
- world facts that matter (positions, inventory, blocks, stations, failures);
- decisions already made and lessons learned.
Drop raw tool logs, repeated chatter, and details that can be re-read with a
tool. Use short bullets, at most ~500 words.`;

function resultText(evt: Event): string {
  if (evt.type === "request.completed") return replyText(evt.payload);
  return errorText(evt);
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function localToolText(result: unknown): string {
  if (isObject(result) && typeof result.message === "string") {
    return result.message;
  }
  return replyText(result);
}

function snapshotMessages(messages: Message[]): Message[] {
  return messages.map((msg) => ({
    ...msg,
    content: msg.content.map((block) => ({ ...block })),
  }));
}

function transcriptChars(messages: Message[]): number {
  let chars = 0;
  for (const msg of messages) {
    for (const block of msg.content) {
      if (block.type === "text" || block.type === "thinking") {
        chars += block.text.length;
      } else if (block.type === "tool_call") {
        chars += block.name.length + block.arguments.length;
      }
    }
  }
  return chars;
}

function isMessage(v: unknown): v is Message {
  if (!v || typeof v !== "object") return false;
  const m = v as { role?: unknown; content?: unknown };
  return (
    typeof m.role === "string" &&
    Array.isArray(m.content)
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}
