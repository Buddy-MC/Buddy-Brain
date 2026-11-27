import { randomUUID } from "node:crypto";

export type KnownEventType =
  | "worker.ready"
  | "worker.gone"
  | "worker.discover"
  | "worker.input"
  | "worker.abort"
  | "request.completed"
  | "request.failed"
  | "request.rejected"
  | "request.progressed"
  | "request.cancel"
  | "reason.start"
  | "reason.end"
  | "reason.response"
  | "reason.text_delta"
  | "reason.thinking_delta"
  | "reason.interrupted"
  | "reason.usage"
  | "message"
  | "request"
  | "context.compress"
  | "context.compressed"
  | "memory"
  | "skill"
  | "todo"
  | "timer.timeout"
  | "body.connected"
  | "body.disconnected"
  | "body.error"
  | "body.seat"
  | "body.node"
  | "body.event"
  | "body.inbox"
  | "ui.state"
  | "ui.task"
  | "ui.plan"
  | "ui.memory"
  | "ui.consent"
  | "ui.event"
  | "system.error";

/** Known types plus extension event types (worker-owned domains). */
export type EventType = KnownEventType | (string & {});

export interface Event<T = unknown> {
  id: string;
  type: EventType;
  source: string;
  target?: string;
  payload: T;
  requestId?: string;
  traceId?: string;
  timestamp: number;
  transient?: boolean;
}

export interface EventPattern {
  type: EventType;
  /** Empty / "*" means any source. */
  source?: string;
}

export interface PublishPattern {
  type: EventType;
  /** Empty / "*" means any target; a specific target also denies broadcast. */
  target?: string;
}

/** Subscription matching: "*", exact, or "Prefix.*" (also matches the prefix). */
export function patternMatches(pattern: string, type: string): boolean {
  if (!pattern) return false;
  if (pattern === "*") return true;
  if (pattern === type) return true;
  if (pattern.endsWith(".*")) {
    const prefix = pattern.slice(0, -2);
    return type === prefix || type.startsWith(`${prefix}.`);
  }
  return false;
}

export function eventMatchesPattern(evt: Event, p: EventPattern): boolean {
  if (!patternMatches(String(p.type), String(evt.type))) return false;
  return !p.source || p.source === "*" || p.source === evt.source;
}

export function publishSendAllowed(
  p: PublishPattern,
  type: EventType,
  target: string,
): boolean {
  if (!patternMatches(String(p.type), String(type))) return false;
  return !p.target || p.target === "*" || p.target === target;
}

export function publishBroadcastAllowed(
  p: PublishPattern,
  type: EventType,
): boolean {
  return (
    patternMatches(String(p.type), String(type)) &&
    (!p.target || p.target === "*")
  );
}

export function createEvent<T>(
  type: EventType,
  source: string,
  payload: T,
  opts: {
    target?: string;
    requestId?: string;
    traceId?: string;
    transient?: boolean;
  } = {},
): Event<T> {
  return {
    id: randomUUID(),
    type,
    source,
    payload,
    timestamp: Date.now(),
    ...(opts.target ? { target: opts.target } : {}),
    ...(opts.requestId ? { requestId: opts.requestId } : {}),
    ...(opts.traceId ? { traceId: opts.traceId } : {}),
    ...(opts.transient ? { transient: true } : {}),
  };
}

/**
 * The reply value convention:
 * - an object payload is the reply itself;
 * - otherwise the payload's "result" entry is the reply.
 */
export function replyValue(payload: unknown): unknown {
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const p = payload as Record<string, unknown>;
    if ("result" in p) return p.result;
    return p;
  }
  return payload;
}

export function replyText(payload: unknown): string {
  const v = replyValue(payload);
  if (typeof v === "string") return v;
  if (v === null || v === undefined) return "";
  if (typeof v === "object" && !Array.isArray(v)) {
    if (Object.keys(v as Record<string, unknown>).length === 0) return "";
  }
  try {
    return JSON.stringify(v);
  } catch {
    return "";
  }
}

export function errorText(evt: Event): string {
  const p = (evt.payload ?? {}) as Record<string, unknown>;
  if (evt.type === "request.failed") {
    return `Tool call failed: ${String(p.error ?? replyText(p))}`;
  }
  if (evt.type === "request.rejected") {
    return `Tool call rejected: ${String(p.reason ?? replyText(p))}`;
  }
  return replyText(p);
}
