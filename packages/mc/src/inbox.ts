import {
  createEvent,
  newId,
  type EventBus,
  type Identity,
  type ManagedWorker,
} from "@buddy/core";
import type { Signal } from "@buddy/msp";
import type { MspLink } from "@buddy/body";

export interface InboxWorkerOptions {
  id: string;
  sessionId: string;
  companionId: string;
  reasonId: string;
  link: MspLink;
  bus: EventBus;
  /** Text dedupe window for buddy.event vs buddy.inbox. Default 2000ms. */
  textDedupeMs?: number;
  /** Transform an owner query before it reaches the reason. */
  interceptOwnerInput?: (companionId: string, text: string) => string | null;
}

const STOP_INTENT =
  /\b(stop|cancel|abort|halt)\b|停止|停下|停下来|别做|不要做|回来/i;
const STALL_TEXT = /stalled|blocked|卡住|失败|无法|受阻/i;

/**
 * Turns MSP signals into reason inputs and UI events.
 * It does not reason and does not call MSP tools.
 */
export class InboxWorker implements ManagedWorker {
  readonly id: string;
  readonly sessionId: string;
  readonly companionId: string;
  readonly reasonId: string;
  private readonly link: MspLink;
  private readonly bus: EventBus;
  private readonly textDedupeMs: number;
  private readonly interceptOwnerInput?: (companionId: string, text: string) => string | null;
  private readonly identity: Identity;
  private unsub?: () => void;
  private stopped = false;

  private readonly seenIds = new Map<string, number>();
  private readonly seenText = new Map<string, number>();

  constructor(opts: InboxWorkerOptions) {
    this.id = opts.id;
    this.sessionId = opts.sessionId;
    this.companionId = opts.companionId;
    this.reasonId = opts.reasonId;
    this.link = opts.link;
    this.bus = opts.bus;
    this.textDedupeMs = opts.textDedupeMs ?? 2000;
    this.interceptOwnerInput = opts.interceptOwnerInput;
    this.identity = {
      id: this.id,
      publishAllow: [
        { type: "worker.input", target: this.reasonId },
        { type: "worker.abort", target: this.reasonId },
        { type: "ui.*", target: "*" },
        { type: "body.*", target: "*" },
      ],
      subscribeAllow: [],
    };
  }

  async start(): Promise<void> {
    if (this.unsub) throw new Error(`inbox ${this.id}: already started`);
    this.bus.attach(this.id, this.identity);
    this.unsub = this.link.addCompanionHandler(this.companionId, (sig) =>
      this.onSignal(sig),
    );
  }

  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    this.unsub?.();
    this.unsub = undefined;
    this.bus.detach(this.id);
  }

  async snapshot(): Promise<unknown> {
    return {
      seenIds: [...this.seenIds.entries()],
      seenText: [...this.seenText.entries()],
    };
  }

  async restore(state: unknown): Promise<void> {
    const s = state as
      | { seenIds?: Array<[string, number]>; seenText?: Array<[string, number]> }
      | undefined;
    if (!s) return;
    for (const [k, v] of s.seenIds ?? []) this.seenIds.set(k, v);
    for (const [k, v] of s.seenText ?? []) this.seenText.set(k, v);
  }

  private onSignal(sig: Signal): void {
    const payload = sig.payload ?? {};
    if (payload.companion !== this.companionId) return;
    switch (sig.path) {
      case "buddy.event":
        this.onEvent(payload);
        return;
      case "buddy.inbox":
        this.onInbox(payload);
        return;
      case "buddy.task.progress":
        this.onProgress(payload);
        return;
      case "buddy.consent":
      case "buddy.consent_cleared":
        this.broadcastUi("ui.consent", payload);
        return;
      case "buddy.seat":
        this.broadcastUi("body.seat", payload, false);
        return;
      case "buddy.node":
        this.broadcastUi("body.node", payload, true);
        return;
      case "buddy.error":
        this.broadcastUi("body.error", payload, false);
        return;
      default:
        return;
    }
  }

  private onEvent(payload: Record<string, unknown>): void {
    const id = typeof payload.id === "string" ? payload.id : "";
    if (id && this.seenId(id)) return;

    let text = typeof payload.text === "string" ? payload.text : "";
    if (!text) return;
    const urgent = payload.urgent === true;
    const type = typeof payload.type === "string" ? payload.type : "";
    const isQuery =
      text.includes("<query") ||
      type === "owner_chat" ||
      type === "query";

    if (isQuery) {
      const intercepted = this.interceptOwnerInput?.(this.companionId, text);
      if (intercepted) text = intercepted;
    }

    if (isQuery && STOP_INTENT.test(text)) {
      this.markText(text);
      this.sendAbort();
      this.broadcastUi("ui.event", {
        kind: "owner_stop",
        text,
        urgent,
        ts: payload.ts,
      });
      return;
    }

    if (isQuery || urgent) {
      this.markText(text);
      this.sendInput(text, urgent ? "interrupt" : "append", "game");
      this.broadcastUi("ui.event", {
        // An urgent owner message is still an owner message; only a non-owner
        // urgent event stays "urgent" (the UI shows it as a game event).
        kind: isQuery ? "owner_query" : "urgent",
        text,
        urgent,
        ts: payload.ts,
      });
      return;
    }

    // Ordinary world events are rendered in the inbox batch; don't feed each
    // one to the LLM separately. UI still sees them.
    this.broadcastUi("ui.event", {
      kind: type || "event",
      text,
      urgent,
      ts: payload.ts,
    });
  }

  private onInbox(payload: Record<string, unknown>): void {
    const text = typeof payload.text === "string" ? payload.text : "";
    if (!text) return;
    if (this.textSeen(text)) return;
    this.markText(text);
    this.sendInput(text, "append", "inbox");
    this.broadcastUi("ui.event", {
      kind: "inbox",
      text,
      batch_id: payload.batch_id,
    });
  }

  private onProgress(payload: Record<string, unknown>): void {
    const stateText =
      typeof payload.state_text === "string" ? payload.state_text : "";
    if (!stateText || !STALL_TEXT.test(stateText)) return;
    this.sendInput(
      `[task progress]\n${stateText.slice(0, 1000)}`,
      "append",
      "task",
    );
  }

  private sendInput(
    text: string,
    mode: "append" | "interrupt",
    source: string,
  ): void {
    this.bus.send(
      createEvent(
        "worker.input",
        this.id,
        {
          text,
          input_mode: mode,
          source,
          session_id: this.sessionId,
          companion_id: this.companionId,
        },
        { traceId: newId() },
      ),
      [this.reasonId],
    );
  }

  private sendAbort(): void {
    this.bus.send(
      createEvent(
        "worker.abort",
        this.id,
        {
          session_id: this.sessionId,
          companion_id: this.companionId,
        },
        { traceId: newId() },
      ),
      [this.reasonId],
    );
  }

  private broadcastUi(
    type: "ui.event" | "ui.consent" | "body.seat" | "body.node" | "body.error",
    payload: Record<string, unknown>,
    transient = true,
  ): void {
    this.bus.broadcast(
      createEvent(
        type,
        this.id,
        {
          session_id: this.sessionId,
          companion_id: this.companionId,
          ...payload,
        },
        { transient },
      ),
    );
  }

  private seenId(id: string): boolean {
    const now = Date.now();
    const prev = this.seenIds.get(id);
    if (prev && now - prev < 60_000) return true;
    this.seenIds.set(id, now);
    if (this.seenIds.size > 1000) {
      for (const [k, t] of this.seenIds) {
        if (now - t > 60_000) this.seenIds.delete(k);
      }
    }
    return false;
  }

  private textSeen(text: string): boolean {
    const key = hashText(text);
    const now = Date.now();
    const prev = this.seenText.get(key);
    return prev !== undefined && now - prev < this.textDedupeMs;
  }

  private markText(text: string): void {
    this.seenText.set(hashText(text), Date.now());
    if (this.seenText.size > 500) {
      const cutoff = Date.now() - this.textDedupeMs;
      for (const [k, t] of this.seenText) {
        if (t < cutoff) this.seenText.delete(k);
      }
    }
  }
}

function hashText(text: string): string {
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return `${text.length}:${h}`;
}
