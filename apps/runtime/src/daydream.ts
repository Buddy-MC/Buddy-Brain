import {
  DaydreamWorker,
  parseBuddyState,
  type DaydreamResult,
  type DaydreamSources,
} from "@buddy/daydream";
import type { MspLink } from "@buddy/body";
import type { LlmProvider } from "@buddy/llm";
import type { BuddySession } from "@buddy/mc";

export interface DaydreamManagerOptions {
  link: MspLink;
  provider?: LlmProvider;
  model: string;
  sessions: () => BuddySession[];
}

interface Entry {
  worker: DaydreamWorker;
  session: BuddySession;
}

/**
 * Runtime adapter for DaydreamWorker.
 *
 * State is the same bounded <runtime_state> the reason already receives; no
 * lua, scan or body action is used. Memory/experience/todo/persona come from
 * the session's runtime-owned Library.
 */
export class DaydreamManager {
  private readonly link: MspLink;
  private readonly provider?: LlmProvider;
  private readonly model: string;
  private readonly sessions: () => BuddySession[];
  private readonly entries = new Map<string, Entry>();

  constructor(opts: DaydreamManagerOptions) {
    this.link = opts.link;
    this.provider = opts.provider;
    this.model = opts.model;
    this.sessions = opts.sessions;
  }

  list(): Array<{
    session_id: string;
    companion_id: string;
    enabled: boolean;
    can_dream: boolean;
    state: string;
  }> {
    return this.sessions().map((session) => {
      const entry = this.entry(session);
      return {
        session_id: session.sessionId,
        companion_id: session.companionId,
        enabled: entry?.worker.isEnabled() ?? false,
        can_dream: entry?.worker.canDream() ?? false,
        state: entry ? "ready" : "unavailable",
      };
    });
  }

  async run(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    return entry.worker.dream();
  }

  async runNow(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    return entry.worker.dream();
  }

  setEnabled(sessionId: string, enabled: boolean): boolean {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    const entry = session ? this.entry(session) : undefined;
    entry?.worker.setEnabled(enabled);
    return !!entry;
  }

  private entry(session: BuddySession): Entry | undefined {
    if (!this.provider) return undefined;
    const existing = this.entries.get(session.sessionId);
    if (existing) return existing;
    const worker = new DaydreamWorker({
      provider: this.provider,
      model: this.model,
      sources: this.sources(session),
      enabled: false,
      idleMs: 10 * 60 * 1000,
      cooldownMs: 10 * 60 * 1000,
      maxPerDay: 20,
    });
    const made = { worker, session };
    this.entries.set(session.sessionId, made);
    return made;
  }

  private sources(session: BuddySession): DaydreamSources {
    let cached: ReturnType<typeof parseBuddyState> | null = null;
    let cachedAt = 0;
    const readState = async () => {
      // One snapshot cycle asks for self/owner/world; share a very short read.
      if (cached && Date.now() - cachedAt < 750) return cached;
      try {
        const result = await this.link.call(
          "buddy_state",
          { companion: session.companionId },
          8_000,
        );
        const text =
          result && typeof result === "object" && "text" in result
            ? String((result as { text?: unknown }).text ?? "")
            : String(result ?? "");
        cached = parseBuddyState(text);
        cachedAt = Date.now();
        return cached;
      } catch {
        return null;
      }
    };

    return {
      self: async () => (await readState())?.self ?? {},
      owner: async () => (await readState())?.owner ?? { online: false },
      world: async () => (await readState())?.world ?? {},
      memory: () => lines(session.library.memoryIndex()),
      experience: () => lines(session.library.experienceIndex()),
      todo: () => session.library.plan(),
      persona: () => session.library.personaBlock(),
      recent: () => [],
    };
  }
}

function lines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.replace(/<[^>]*>/g, " ").trim())
    .filter(Boolean)
    .slice(0, 20);
}
