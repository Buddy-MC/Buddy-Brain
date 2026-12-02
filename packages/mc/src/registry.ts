import { BuddySession, type BuddySessionOptions } from "./session.ts";

export type EnsureSessionOptions = Omit<BuddySessionOptions, "companionId"> & {
  companionId: string;
};

/**
 * companionUuid → session. Idempotent ensure; the MspLink is shared by the
 * caller. This is a routing/lifecycle table, not a bus worker.
 */
export class SessionRegistry {
  private readonly sessions = new Map<string, BuddySession>();
  private interceptOwnerInput?: (companionId: string, text: string) => string | null;

  setOwnerInputFilter(filter: ((companionId: string, text: string) => string | null) | undefined): void {
    this.interceptOwnerInput = filter;
  }

  async ensure(
    opts: EnsureSessionOptions,
    signal: AbortSignal,
  ): Promise<BuddySession> {
    const key = this.key(opts.bodyId, opts.companionId);
    const existing = this.sessions.get(key);
    if (existing) return existing;

    const session = new BuddySession({
      ...opts,
      interceptOwnerInput: opts.interceptOwnerInput ?? this.interceptOwnerInput,
    });
    this.sessions.set(key, session);
    try {
      await session.start(signal);
      return session;
    } catch (err) {
      this.sessions.delete(key);
      await session.stop().catch(() => undefined);
      throw err;
    }
  }

  get(bodyId: string, companionId: string): BuddySession | undefined {
    return this.sessions.get(this.key(bodyId, companionId));
  }

  list(): BuddySession[] {
    return [...this.sessions.values()];
  }

  async stop(bodyId: string, companionId: string): Promise<void> {
    const key = this.key(bodyId, companionId);
    const session = this.sessions.get(key);
    if (!session) return;
    this.sessions.delete(key);
    await session.stop();
  }

  async stopAll(): Promise<void> {
    const list = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of list) {
      await session.stop().catch(() => undefined);
    }
  }

  private key(bodyId: string, companionId: string): string {
    return `${bodyId}:${companionId}`;
  }
}
