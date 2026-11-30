import {
  createEvent,
  replyText,
  type Event,
  type EventBus,
  type Identity,
  type Mailbox,
  type ManagedWorker,
} from "@buddy/core";
import type { Signal } from "@buddy/msp";
import type { MspLink } from "./msp-link.ts";

export interface BodyFacadeOptions {
  id: string;
  companionId: string;
  /** UI routing key; bodyId:companionId. */
  sessionId?: string;
  /** The reason worker that owns this companion. */
  ownerWorkerId: string;
  link: MspLink;
  bus: EventBus;
  timeoutMs?: number;
}

interface PendingTask {
  callerId: string;
  requestId: string;
  traceId?: string;
}

interface OrphanSignal {
  sig: Signal;
  at: number;
}

/**
 * Per-Buddy MSP facade. Owns the claim and the task_id ↔ caller/RequestId map.
 * It does not reason; it replies with request.* events exactly as the reason
 * tracker expects.
 */
export class BodyFacade implements ManagedWorker {
  readonly id: string;
  readonly companionId: string;
  readonly sessionId?: string;
  readonly ownerWorkerId: string;
  private readonly link: MspLink;
  private readonly bus: EventBus;
  private readonly timeoutMs: number;
  private readonly identity: Identity;

  private mailbox?: Mailbox<Event>;
  private unsubCompanion?: () => void;
  private unsubReconnect?: () => void;
  private unsubDisconnect?: () => void;
  private stopped = false;
  private claimed = false;
  /** Head-bubble mirror of the reason's live text: thinking stream, then the reply. */
  private thinkingText = "";
  private replyText = "";
  private lastSentBubble = "";
  private lastBubbleAt = 0;
  private bubbleTimer: NodeJS.Timeout | null = null;
  private pendingBubble = "";
  private thinking = false;
  /** Final visible response of this turn, spoken as a fallback if the model did not say it. */
  private finalText = "";
  private lastSpokenThisTurn = "";
  private autoSayTimer: NodeJS.Timeout | null = null;

  private readonly tasks = new Map<string, PendingTask>();
  private readonly byRequest = new Map<string, string>();
  private readonly orphan = new Map<string, OrphanSignal[]>();

  constructor(opts: BodyFacadeOptions) {
    this.id = opts.id;
    this.companionId = opts.companionId;
    this.sessionId = opts.sessionId;
    this.ownerWorkerId = opts.ownerWorkerId;
    this.link = opts.link;
    this.bus = opts.bus;
    this.timeoutMs = opts.timeoutMs ?? 10_000;
    this.identity = {
      id: this.id,
      publishAllow: [
        { type: "request.*", target: "*" },
        { type: "ui.*", target: "*" },
        { type: "body.*", target: "*" },
        { type: "worker.ready", target: "*" },
        { type: "worker.gone", target: "*" },
      ],
      subscribeAllow: [
        { type: "worker.gone" },
        { type: "worker.ready" },
        { type: "reason.*" },
      ],
    };
  }

  async start(signal: AbortSignal): Promise<void> {
    this.mailbox = this.bus.attach(this.id, this.identity);
    this.unsubDisconnect = this.link.onDisconnect(() => this.onLinkDisconnect());
    this.unsubReconnect = this.link.onReconnect(() => this.onLinkReconnect());
    this.unsubCompanion = this.link.addCompanionHandler(
      this.companionId,
      (sig) => this.onSignal(sig),
    );
    try {
      await this.claim();
    } catch (err) {
      this.unsubDisconnect?.();
      this.unsubReconnect?.();
      this.unsubCompanion?.();
      this.unsubDisconnect = undefined;
      this.unsubReconnect = undefined;
      this.unsubCompanion = undefined;
      throw err;
    }
    void this.watch(signal);
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.clearBubbleTimer();
    this.clearAutoSay();
    // Best effort: leave no stale head bubble behind when this session goes away.
    void this.link
      .call("buddy_bubble", { companion: this.companionId, text: "" }, 1_000)
      .catch(() => undefined);
    void this.link
      .call("buddy_think", { companion: this.companionId, thinking: false }, 1_000)
      .catch(() => undefined);
    this.stopped = true;
    this.unsubCompanion?.();
    this.unsubCompanion = undefined;
    this.unsubReconnect?.();
    this.unsubReconnect = undefined;
    this.unsubDisconnect?.();
    this.unsubDisconnect = undefined;
    this.mailbox?.close();
    this.mailbox = undefined;
    if (this.claimed) {
      this.claimed = false;
      try {
        await this.link.call(
          "buddy_release",
          { companion: this.companionId },
          3_000,
        );
      } catch {
        // disconnect releases the claim too
      }
    }
    this.bus.detach(this.id);
  }

  async snapshot(): Promise<unknown> {
    return {
      ownerWorkerId: this.ownerWorkerId,
      claimed: this.claimed,
      tasks: [...this.tasks.entries()].map(([taskId, t]) => ({ taskId, ...t })),
    };
  }

  async restore(): Promise<void> {
    // MSP tasks do not survive a reconnect. Pending results were already
    // failed by the disconnect callback; nothing to resurrect here.
  }

  private async claim(): Promise<void> {
    await this.link.call(
      "buddy_claim",
      { companion: this.companionId },
      this.timeoutMs,
    );
    this.claimed = true;
    // Force the mod to read the current body generation. After a death or a
    // world re-entry the seat generation advances; without this, the first
    // lua call can be rejected as STALE_GENERATION (body gen 1 vs 0).
    try {
      await this.link.call(
        "buddy_state",
        { companion: this.companionId },
        8_000,
      );
    } catch {
      // A not-yet-ready body is retried by the first state/lua call.
    }
  }

  private async reclaim(): Promise<boolean> {
    let last: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        await this.claim();
        return true;
      } catch (err) {
        last = err;
        await delay(150 * (attempt + 1));
      }
    }
    this.bus.broadcast(
      createEvent("body.error", this.id, {
        ...this.routing(),
        error: `re-claim failed: ${errorText(last)}`,
      }),
    );
    return false;
  }

  private onLinkDisconnect(): void {
    if (this.stopped) return;
    this.claimed = false;
    this.failAllTasks("body disconnected");
    this.bus.broadcast(
      createEvent("body.disconnected", this.id, this.routing()),
    );
  }

  private async onLinkReconnect(): Promise<void> {
    if (this.stopped) return;
    if (!(await this.reclaim())) return;
    this.bus.broadcast(
      createEvent("body.connected", this.id, this.routing()),
    );
  }

  /** MSP cancels tasks when the claim drops; the reason must not wait forever. */
  private failAllTasks(error: string): void {
    const tasks = [...this.tasks.entries()];
    this.tasks.clear();
    this.byRequest.clear();
    this.orphan.clear();
    for (const [taskId, task] of tasks) {
      this.replyFailedRaw(task.callerId, task.requestId, task.traceId, error);
      this.bus.broadcast(
        createEvent(
          "ui.task",
          this.id,
          {
            ...this.routing(),
            path: "runtime",
            task_id: taskId,
            state: "lost",
            error,
          },
          { transient: true },
        ),
      );
    }
  }

  private routing(): Record<string, unknown> {
    return {
      ...(this.sessionId ? { session_id: this.sessionId } : {}),
      companion_id: this.companionId,
    };
  }

  private async watch(signal: AbortSignal): Promise<void> {
    while (!this.stopped && !signal.aborted) {
      const evt = await this.mailbox?.next();
      if (!evt) break;
      try {
        await this.process(evt);
      } catch (err) {
        this.replyFailed(evt, errorText(err));
      }
    }
  }

  private async process(evt: Event): Promise<void> {
    switch (evt.type) {
      case "lua":
      case "guide":
      case "say":
      case "state":
        await this.handleTool(evt);
        return;
      case "request.cancel":
        await this.handleCancel(evt);
        return;
      case "worker.gone":
        if (evt.source === this.ownerWorkerId) await this.stop();
        return;
      case "reason.start":
        if (this.mine(evt)) this.beginBubbleTurn();
        return;
      case "reason.thinking_delta":
        if (this.mine(evt)) this.onReasonDelta(evt, true);
        return;
      case "reason.text_delta":
        if (this.mine(evt)) this.onReasonDelta(evt, false);
        return;
      case "reason.response":
        if (this.mine(evt)) this.onReasonReply(evt);
        return;
      case "reason.end":
        if (this.mine(evt)) this.endBubbleTurn();
        return;
      default:
        return;
    }
  }

  // ── head bubble mirror ────────────────────────────────────────────────

  /** Bus broadcasts carry every session; act only on ours. */
  private mine(evt: Event): boolean {
    if (!this.sessionId) return true;
    const p = evt.payload as Record<string, unknown> | undefined;
    return p?.session_id === this.sessionId;
  }

  private beginBubbleTurn(): void {
    this.thinkingText = "";
    this.replyText = "";
    this.pendingBubble = "";
    this.finalText = "";
    this.lastSpokenThisTurn = "";
    this.clearAutoSay();
    this.clearBubbleTimer();
    this.setThinking(true);
    // Force the clear through even if the previous bubble was already empty.
    this.lastSentBubble = "\u0000";
    this.sendBubbleText("");
  }

  private onReasonDelta(evt: Event, thinking: boolean): void {
    const p = evt.payload as Record<string, unknown> | undefined;
    const text = typeof p?.text === "string" ? p.text : "";
    if (!text) return;
    if (thinking) {
      this.thinkingText += text;
      // Reasoning fills the bubble until the visible reply starts; then the reply replaces it.
      if (!this.replyText) this.queueBubble(this.thinkingText);
    } else {
      this.replyText += text;
      this.queueBubble(this.replyText);
    }
  }

  private onReasonReply(evt: Event): void {
    const p = evt.payload as Record<string, unknown> | undefined;
    const content = p?.content;
    const text = Array.isArray(content)
      ? content.map((v) => String(v)).join("")
      : typeof content === "string"
        ? content
        : "";
    if (!text) return;
    this.replyText = text;
    this.finalText = text.trim();
    this.queueBubble(text, true);
    // 不依赖 reason.end 一定到达：最终回复本身到了就先排一次 say。
    // endBubbleTurn 再调一次会清掉旧 timer，lastSpokenThisTurn 负责去重。
    this.scheduleFinalSay();
  }

  private endBubbleTurn(): void {
    this.setThinking(false);
    this.flushBubble();
    this.scheduleFinalSay();
  }

  /**
   * The owner reads the game chat, not just the console/HUD. If the model did
   * not already say the final response this turn, say it now. Progress lines
   * already sent with `say` stay; this only adds the final answer when missing.
   */
  private scheduleFinalSay(): void {
    this.clearAutoSay();
    if (!this.finalText) return;
    this.autoSayTimer = setTimeout(() => {
      this.autoSayTimer = null;
      if (this.stopped) return;
      const final = this.finalText;
      if (!final) return;
      if (normalizeSpoken(final) === normalizeSpoken(this.lastSpokenThisTurn)) return;
      this.lastSpokenThisTurn = final;
      void this.link
        .call("buddy_say", { companion: this.companionId, text: final }, this.timeoutMs)
        .catch(() => undefined);
    }, 250);
    this.autoSayTimer.unref?.();
  }

  private clearAutoSay(): void {
    if (!this.autoSayTimer) return;
    clearTimeout(this.autoSayTimer);
    this.autoSayTimer = null;
  }

  /** Stream at most four updates a second; the final text goes through immediately. */
  private queueBubble(text: string, immediate = false): void {
    this.pendingBubble = text;
    if (immediate) {
      this.flushBubble();
      return;
    }
    const now = Date.now();
    if (now - this.lastBubbleAt >= 250) {
      this.flushBubble();
      return;
    }
    if (!this.bubbleTimer) {
      this.bubbleTimer = setTimeout(() => {
        this.bubbleTimer = null;
        this.flushBubble();
      }, 250 - (now - this.lastBubbleAt));
      this.bubbleTimer.unref();
    }
  }

  private flushBubble(): void {
    if (this.stopped) return;
    const text = this.pendingBubble;
    if (text === this.lastSentBubble) return;
    this.lastSentBubble = text;
    this.lastBubbleAt = Date.now();
    void this.link
      .call("buddy_bubble", { companion: this.companionId, text }, 5_000)
      .catch(() => undefined);
  }

  private sendBubbleText(text: string): void {
    this.pendingBubble = text;
    this.flushBubble();
  }

  private setThinking(on: boolean): void {
    if (this.thinking === on) return;
    this.thinking = on;
    void this.link
      .call("buddy_think", { companion: this.companionId, thinking: on }, 5_000)
      .catch(() => undefined);
  }

  private clearBubbleTimer(): void {
    if (!this.bubbleTimer) return;
    clearTimeout(this.bubbleTimer);
    this.bubbleTimer = null;
  }

  private async handleTool(evt: Event): Promise<void> {
    if (evt.source !== this.ownerWorkerId) {
      this.replyRejected(evt, "not this body's owner");
      return;
    }
    const payload = asObject(evt.payload);

    if (evt.type === "lua") {
      const code = payload.code;
      if (typeof code !== "string" || !code) {
        this.replyRejected(evt, "lua requires a string code");
        return;
      }
      await this.submitLua(evt, code);
      return;
    }

    try {
      if (evt.type === "say") {
        const text = typeof payload.text === "string" ? payload.text : "";
        const result = await this.link.call(
          "buddy_say",
          { companion: this.companionId, text },
          this.timeoutMs,
        );
        const ok = !!result && typeof result === "object" && (result as { ok?: boolean }).ok === true;
        if (ok && text.trim()) this.lastSpokenThisTurn = text.trim();
        this.replyCompleted(evt, result);
        return;
      }
      if (evt.type === "guide") {
        const result = await this.link.call(
          "buddy_guide",
          { companion: this.companionId },
          15_000,
        );
        this.replyCompleted(evt, result);
        return;
      }
      // `state` is an MSP control tool (buddy_state), not a body tool.
      // Reading it also refreshes the mod's body generation after a respawn /
      // world re-entry.
      const result = await this.link.call(
        "buddy_state",
        { companion: this.companionId },
        8_000,
      );
      this.replyCompleted(evt, result);
    } catch (err) {
      this.replyFailed(evt, errorText(err));
    }
  }

  private async submitLua(evt: Event, code: string): Promise<void> {
    let taskId: string;
    try {
      const result = asObject(
        await this.link.call(
          "buddy_do",
          {
            companion: this.companionId,
            tool: "lua",
            args: { code },
          },
          this.timeoutMs,
        ),
      );
      if (typeof result.task_id !== "string") {
        this.replyFailed(evt, "buddy_do returned no task_id");
        return;
      }
      taskId = result.task_id;
    } catch (err) {
      this.replyFailed(evt, errorText(err));
      return;
    }

    this.tasks.set(taskId, {
      callerId: evt.source,
      requestId: evt.requestId ?? "",
      traceId: evt.traceId,
    });
    if (evt.requestId) this.byRequest.set(evt.requestId, taskId);

    const buffered = this.orphan.get(taskId);
    if (buffered) {
      this.orphan.delete(taskId);
      for (const o of buffered) this.onSignal(o.sig);
    }
  }

  private async handleCancel(evt: Event): Promise<void> {
    const requestId = evt.requestId;
    if (!requestId) return;
    const taskId = this.byRequest.get(requestId);
    if (!taskId) return;
    try {
      await this.link.call(
        "buddy_cancel",
        { task_id: taskId },
        this.timeoutMs,
      );
    } catch (err) {
      this.replyFailed(evt, errorText(err));
    }
    // The task.result signal is the single terminal reply; keep the map.
  }

  private onSignal(sig: Signal): void {
    const path = sig.path ?? "";
    if (
      path !== "buddy.task" &&
      path !== "buddy.task.progress" &&
      path !== "buddy.task.result"
    ) {
      return;
    }
    const payload = sig.payload ?? {};
    if (payload.companion !== this.companionId) return;
    const taskId = payload.task_id;
    if (typeof taskId !== "string") return;

    const task = this.tasks.get(taskId);
    if (!task) {
      if (path === "buddy.task.result") {
        const list = this.orphan.get(taskId) ?? [];
        list.push({ sig, at: Date.now() });
        this.orphan.set(taskId, list);
        setTimeout(() => this.orphan.delete(taskId), 5_000).unref();
      }
      this.broadcastUi(path, payload);
      return;
    }

    this.broadcastUi(path, payload);

    if (path === "buddy.task.progress") {
      this.bus.send(
        createEvent("request.progressed", this.id, payload, {
          requestId: task.requestId,
          traceId: task.traceId,
          transient: true,
        }),
        [task.callerId],
      );
      return;
    }

    if (path !== "buddy.task.result") return;

    const state = String(payload.state ?? "");
    if (state === "stalled") {
      this.bus.send(
        createEvent("request.progressed", this.id, payload, {
          requestId: task.requestId,
          traceId: task.traceId,
          transient: true,
        }),
        [task.callerId],
      );
      return;
    }

    this.tasks.delete(taskId);
    if (task.requestId) this.byRequest.delete(task.requestId);

    if (state === "done") {
      this.replyCompletedRaw(
        task.callerId,
        task.requestId,
        task.traceId,
        payload.result ?? {},
      );
    } else if (state === "cancelled") {
      this.replyFailedRaw(
        task.callerId,
        task.requestId,
        task.traceId,
        "cancelled",
        payload.result,
      );
    } else {
      this.replyFailedRaw(
        task.callerId,
        task.requestId,
        task.traceId,
        typeof payload.error === "string" ? payload.error : "task failed",
        payload.result,
      );
    }
  }

  private broadcastUi(path: string, payload: Record<string, unknown>): void {
    this.bus.broadcast(
      createEvent(
        "ui.task",
        this.id,
        {
          ...(this.sessionId ? { session_id: this.sessionId } : {}),
          companion_id: this.companionId,
          path,
          ...payload,
        },
        { transient: true },
      ),
    );
  }

  private replyCompleted(evt: Event, result: unknown): void {
    this.replyCompletedRaw(evt.source, evt.requestId, evt.traceId, result);
  }

  private replyCompletedRaw(
    target: string,
    requestId: string | undefined,
    traceId: string | undefined,
    result: unknown,
  ): void {
    const payload = isPlainObject(result) ? result : { result: result ?? null };
    this.bus.send(
      createEvent("request.completed", this.id, payload, {
        requestId,
        traceId,
      }),
      [target],
    );
  }

  private replyFailed(evt: Event, error: string): void {
    this.replyFailedRaw(evt.source, evt.requestId, evt.traceId, error);
  }

  private replyFailedRaw(
    target: string,
    requestId: string | undefined,
    traceId: string | undefined,
    error: string,
    result?: unknown,
  ): void {
    this.bus.send(
      createEvent(
        "request.failed",
        this.id,
        result === undefined ? { error } : { error, result },
        { requestId, traceId },
      ),
      [target],
    );
  }

  private replyRejected(evt: Event, reason: string): void {
    this.bus.send(
      createEvent(
        "request.rejected",
        this.id,
        { reason },
        { requestId: evt.requestId, traceId: evt.traceId },
      ),
      [evt.source],
    );
  }
}

function normalizeSpoken(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function asObject(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref?.();
  });
}
