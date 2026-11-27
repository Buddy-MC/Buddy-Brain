import {
  createEvent,
  eventMatchesPattern,
  publishBroadcastAllowed,
  publishSendAllowed,
  type Event,
  type EventPattern,
  type PublishPattern,
} from "./event.ts";

export interface Identity {
  id: string;
  /** Empty means deny all; use [{type:"*",target:"*"}] for allow-all. */
  publishAllow: PublishPattern[];
  /** Empty means receive no broadcasts; directed sends still arrive. */
  subscribeAllow: EventPattern[];
}

export function allowAllIdentity(id: string): Identity {
  return {
    id,
    publishAllow: [{ type: "*", target: "*" }],
    subscribeAllow: [{ type: "*" }],
  };
}

export class Mailbox<T> {
  private queue: T[] = [];
  private waiters: Array<(v: T | null) => void> = [];
  private closed = false;

  push(v: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter(v);
    else this.queue.push(v);
  }

  next(): Promise<T | null> {
    if (this.queue.length > 0) return Promise.resolve(this.queue.shift() as T);
    if (this.closed) return Promise.resolve(null);
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  /** Non-blocking take, for tests that want to assert "no event arrived". */
  take(): T | undefined {
    return this.queue.shift();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) waiter(null);
  }

  get isClosed(): boolean {
    return this.closed;
  }
}

interface Endpoint {
  mailbox: Mailbox<Event>;
  identity: Identity;
}

/**
 * In-process event bus.
 *
 * - directed send: only the target mailbox; PublishAllow is checked, SubscribeAllow is not.
 * - broadcast: every attached worker whose SubscribeAllow matches; PublishAllow must
 *   permit an unrestricted target.
 * - offline/denied directed requests get a synthetic request.failed/rejected reply,
 *   so a caller's tracker cannot hang on a silent drop.
 */
export class EventBus {
  private readonly endpoints = new Map<string, Endpoint>();

  attach(id: string, identity?: Identity): Mailbox<Event> {
    const existing = this.endpoints.get(id);
    if (existing) {
      if (identity) existing.identity = identity;
      return existing.mailbox;
    }
    const mailbox = new Mailbox<Event>();
    this.endpoints.set(id, {
      mailbox,
      identity: identity ?? allowAllIdentity(id),
    });
    return mailbox;
  }

  setIdentity(id: string, identity: Identity): void {
    const ep = this.endpoints.get(id);
    if (!ep) throw new Error(`bus: unknown worker ${id}`);
    ep.identity = identity;
  }

  detach(id: string): void {
    const ep = this.endpoints.get(id);
    if (!ep) return;
    ep.mailbox.close();
    this.endpoints.delete(id);
  }

  send(evt: Event, targets: string[]): void {
    if (targets.length === 0) return;
    const single = targets.length === 1 ? targets[0] : undefined;
    for (const target of targets) {
      const ep = this.endpoints.get(target);
      if (!ep) {
        this.undelivered(evt, target, "request.failed", {
          error: `target is not online: ${target}`,
        });
        continue;
      }
      if (!this.sendAllowed(evt.source, evt.type, target)) {
        this.undelivered(evt, target, "request.rejected", {
          reason: `publish denied: ${evt.source} may not send ${String(evt.type)} to ${target}`,
        });
        continue;
      }
      const copy = cloneEvent(evt);
      if (single) copy.target = target;
      ep.mailbox.push(copy);
    }
  }

  broadcast(evt: Event): void {
    if (!this.broadcastAllowed(evt.source, evt.type)) return;
    for (const [id, ep] of this.endpoints) {
      if (!ep.identity.subscribeAllow.some((p) => eventMatchesPattern(evt, p))) {
        continue;
      }
      const copy = cloneEvent(evt);
      // Broadcasts are undirected; a stale target from the producer is irrelevant.
      delete copy.target;
      ep.mailbox.push(copy);
      void id;
    }
  }

  close(): void {
    for (const id of [...this.endpoints.keys()]) this.detach(id);
  }

  has(id: string): boolean {
    return this.endpoints.has(id);
  }

  list(): string[] {
    return [...this.endpoints.keys()];
  }

  private sendAllowed(source: string, type: Event["type"], target: string): boolean {
    const ep = this.endpoints.get(source);
    if (!ep) return true; // external/test sender with no identity
    return ep.identity.publishAllow.some((p) =>
      publishSendAllowed(p, type, target),
    );
  }

  private broadcastAllowed(source: string, type: Event["type"]): boolean {
    const ep = this.endpoints.get(source);
    if (!ep) return true;
    return ep.identity.publishAllow.some((p) =>
      publishBroadcastAllowed(p, type),
    );
  }

  private undelivered(
    evt: Event,
    target: string,
    type: "request.failed" | "request.rejected",
    payload: Record<string, unknown>,
  ): void {
    if (!evt.requestId) return;
    const sourceEp = this.endpoints.get(evt.source);
    if (!sourceEp) return;
    const reply = createEvent(type, target, payload, {
      requestId: evt.requestId,
      traceId: evt.traceId,
    });
    reply.target = evt.source;
    sourceEp.mailbox.push(reply);
  }
}

function cloneEvent(evt: Event): Event {
  try {
    return structuredClone(evt);
  } catch {
    return {
      ...evt,
      payload: JSON.parse(JSON.stringify(evt.payload ?? null)),
    };
  }
}
