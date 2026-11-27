import type { Event } from "./event.ts";

export type RequestStatus = "pending" | "parked";

export type PreemptCause =
  | "input"
  | "timeout"
  | "abort"
  | "restart"
  | "reminder"
  | "nodispatch"
  | "superseded";

export interface ToolCallRef {
  id: string;
  name: string;
}

export interface TrackedRequest {
  callId: string;
  name: string;
  targetId: string;
  status: RequestStatus;
  parkCause?: PreemptCause;
}

/**
 * Outgoing request lifecycle, ported from niq.
 *
 * Only two states exist: Pending and Parked. "Late result" is an event path
 * (ResolveLate), not a state.
 */
export class RequestTracker {
  private readonly pending = new Map<string, TrackedRequest>();

  add(targetId: string, calls: ToolCallRef[]): void {
    for (const call of calls) {
      if (!call.id) continue;
      this.pending.set(call.id, {
        callId: call.id,
        name: call.name,
        targetId,
        status: "pending",
      });
    }
  }

  /** Match a Pending call; returns undefined for Parked/unknown ids. */
  handleResponse(evt: Event): TrackedRequest | undefined {
    const callId = evt.requestId;
    if (!callId) return undefined;
    const req = this.pending.get(callId);
    if (!req || req.status !== "pending") return undefined;
    this.pending.delete(callId);
    return req;
  }

  /** Park every Pending call; already parked/resolved are untouched. */
  parkAll(cause: PreemptCause): TrackedRequest[] {
    const parked: TrackedRequest[] = [];
    for (const req of this.pending.values()) {
      if (req.status !== "pending") continue;
      req.status = "parked";
      req.parkCause = cause;
      parked.push({ ...req });
    }
    return parked;
  }

  /** Match a Parked call as a late result. */
  resolveLate(evt: Event): TrackedRequest | undefined {
    const callId = evt.requestId;
    if (!callId) return undefined;
    const req = this.pending.get(callId);
    if (!req || req.status !== "parked") return undefined;
    this.pending.delete(callId);
    return req;
  }

  /** No Pending call remains (parked does not block). */
  resolved(): boolean {
    for (const req of this.pending.values()) {
      if (req.status === "pending") return false;
    }
    return true;
  }

  get(callId: string): TrackedRequest | undefined {
    const req = this.pending.get(callId);
    return req ? { ...req } : undefined;
  }

  state(): TrackedRequest[] {
    return [...this.pending.values()].map((r) => ({ ...r }));
  }

  restore(state: TrackedRequest[] | undefined): void {
    this.pending.clear();
    if (!state) return;
    for (const req of state) {
      if (!req.callId) continue;
      if (req.status !== "pending" && req.status !== "parked") continue;
      this.pending.set(req.callId, { ...req });
    }
  }
}
