import {
  DaydreamWorker,
  parseBuddyState,
  type DaydreamIdea,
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
  /** Optional game-chat announcement. It must not execute; it only asks the owner. */
  notify?: (session: BuddySession, idea: DaydreamIdea) => void;
  nameFor?: (session: BuddySession) => string;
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
  private readonly notify?: (session: BuddySession, idea: DaydreamIdea) => void;
  private readonly nameFor?: (session: BuddySession) => string;
  private readonly entries = new Map<string, Entry>();
  private readonly lastIdeas = new Map<string, DaydreamIdea[]>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(opts: DaydreamManagerOptions) {
    this.link = opts.link;
    this.provider = opts.provider;
    this.model = opts.model;
    this.sessions = opts.sessions;
    this.notify = opts.notify;
    this.nameFor = opts.nameFor;
  }

  start(): void {
    if (this.timer || !this.provider) return;
    this.timer = setInterval(() => void this.tick(), 60_000);
    this.timer.unref?.();
  }

  stop(): void {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      for (const session of this.sessions()) {
        const entry = this.entry(session);
        if (!entry || !entry.worker.isEnabled() || !entry.worker.canDream()) continue;
        const result = await entry.worker.dream();
        if (result.ok) {
          this.lastIdeas.set(session.sessionId, result.ideas);
          this.announce(session, result.ideas);
        }
      }
    } finally {
      this.ticking = false;
    }
  }

  list(): Array<{
    session_id: string;
    companion_id: string;
    name: string;
    enabled: boolean;
    can_dream: boolean;
    state: string;
    score: number;
  }> {
    return this.sessions().map((session) => {
      const entry = this.entry(session);
      return {
        session_id: session.sessionId,
        companion_id: session.companionId,
        name: this.nameFor?.(session) ?? session.companionId,
        enabled: entry?.worker.isEnabled() ?? false,
        can_dream: entry?.worker.canDream() ?? false,
        state: entry ? "ready" : "unavailable",
        score: Math.max(0, ...(this.lastIdeas.get(session.sessionId) ?? []).map((idea) => idea.score)),
      };
    });
  }

  async run(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    const result = await entry.worker.dream();
    if (result.ok) {
      this.lastIdeas.set(sessionId, result.ideas);
      this.announce(entry.session, result.ideas);
    }
    return result;
  }

  async runNow(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    const result = await entry.worker.dream();
    if (result.ok) {
      this.lastIdeas.set(sessionId, result.ideas);
      this.announce(entry.session, result.ideas);
    }
    return result;
  }

  private announce(session: BuddySession, ideas: DaydreamIdea[]): void {
    if (!this.notify || ideas.length === 0) return;
    this.notify(session, ideas[0]);
  }

  accept(sessionId: string, ideaId: string): DaydreamIdea | undefined {
    return this.lastIdeas.get(sessionId)?.find((idea) => idea.id === ideaId);
  }

  reject(sessionId: string, ideaId: string): boolean {
    const ideas = this.lastIdeas.get(sessionId);
    if (!ideas) return false;
    const next = ideas.filter((idea) => idea.id !== ideaId);
    this.lastIdeas.set(sessionId, next);
    return next.length !== ideas.length;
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

export function daydreamPrompt(idea: DaydreamIdea): string {
  return [
    "主人批准了这条白日梦：",
    `标题：${idea.title}`,
    `为什么：${idea.why}`,
    `证据：${idea.evidence.join("；")}`,
    `草图：${idea.sketch || "无"}`,
    `风险：${idea.risk}`,
    "请结合当前计划、身体状态、权限和实际世界决定怎么做；不要把这条提议当成已完成的动作。",
  ].join("\n");
}
