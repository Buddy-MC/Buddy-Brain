import {
  DaydreamWorker,
  parseBuddyState,
  type DaydreamIdea,
  type DaydreamResult,
  type DaydreamSources,
} from "@buddy/daydream";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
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
  /**
   * The agent's visible team work (board items). Body state can be empty when
   * the companion is in an unloaded chunk; without this the dreamer has no
   * concrete evidence and legitimately returns no ideas.
   */
  workFor?: (session: BuddySession) => string[] | Promise<string[]>;
  /** JSON file for per-agent enabled state. */
  persistPath?: string;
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
  private readonly workFor?: (session: BuddySession) => string[] | Promise<string[]>;
  private readonly persistPath?: string;
  private readonly enabledByAgent = new Map<string, boolean>();
  private readonly entries = new Map<string, Entry>();
  private readonly lastIdeas = new Map<string, DaydreamIdea[]>();
  private readonly pending = new Map<string, DaydreamIdea>();
  private timer: NodeJS.Timeout | null = null;
  private ticking = false;

  constructor(opts: DaydreamManagerOptions) {
    this.link = opts.link;
    this.provider = opts.provider;
    this.model = opts.model;
    this.sessions = opts.sessions;
    this.notify = opts.notify;
    this.nameFor = opts.nameFor;
    this.workFor = opts.workFor;
    this.persistPath = opts.persistPath;
    this.loadEnabled();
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
          // 自动做梦也要落成 pending:否则只有游戏里一句话,Y 卡片和 UI 都看不到。
          if (result.ideas[0]) this.pending.set(session.sessionId, result.ideas[0]);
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
    pending: DaydreamIdea | null;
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
        pending: this.pending.get(session.sessionId) ?? null,
      };
    });
  }

  async run(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    const result = await entry.worker.dreamNow();
    if (result.ok) {
      this.lastIdeas.set(sessionId, result.ideas);
      if (result.ideas[0]) this.pending.set(sessionId, result.ideas[0]);
      this.announce(entry.session, result.ideas);
    }
    return result;
  }

  async runNow(sessionId: string): Promise<DaydreamResult> {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    if (!session) return { ok: false, ideas: [], error: "no such session" };
    const entry = this.entry(session);
    if (!entry) return { ok: false, ideas: [], error: "daydream unavailable" };
    const result = await entry.worker.dreamNow();
    if (result.ok) {
      this.lastIdeas.set(sessionId, result.ideas);
      if (result.ideas[0]) this.pending.set(sessionId, result.ideas[0]);
      this.announce(entry.session, result.ideas);
    }
    return result;
  }

  /** Called by InboxWorker before an owner query reaches the main reason. */
  intercept(companionId: string, text: string): string | null {
    const session = this.sessions().find((s) => s.companionId === companionId);
    if (!session) return null;
    const idea = this.pending.get(session.sessionId);
    if (!idea) return null;
    if (/^(好|可以|行|批准|去做|做吧|同意|ok|okay|yes|go|do it)/i.test(text.trim())) {
      this.pending.delete(session.sessionId);
      return daydreamPrompt(idea);
    }
    if (/^(不用|不要|算了|拒绝|no|cancel|stop)/i.test(text.trim())) {
      this.pending.delete(session.sessionId);
    }
    return null;
  }

  private announce(session: BuddySession, ideas: DaydreamIdea[]): void {
    if (!this.notify || ideas.length === 0) return;
    this.notify(session, ideas[0]);
  }

  accept(sessionId: string, ideaId: string): DaydreamIdea | undefined {
    const idea = this.lastIdeas.get(sessionId)?.find((entry) => entry.id === ideaId);
    if (idea) this.pending.delete(sessionId);
    return idea;
  }

  reject(sessionId: string, ideaId: string): boolean {
    const ideas = this.lastIdeas.get(sessionId);
    if (!ideas) return false;
    const next = ideas.filter((idea) => idea.id !== ideaId);
    this.lastIdeas.set(sessionId, next);
    if (this.pending.get(sessionId)?.id === ideaId) this.pending.delete(sessionId);
    return next.length !== ideas.length;
  }

  setEnabled(sessionId: string, enabled: boolean): boolean {
    const session = this.sessions().find((s) => s.sessionId === sessionId);
    const entry = session ? this.entry(session) : undefined;
    if (!session || !entry) return false;
    entry.worker.setEnabled(enabled);
    this.enabledByAgent.set(this.agentKey(session), enabled);
    this.saveEnabled();
    return true;
  }

  private agentKey(session: BuddySession): string {
    return session.agentId || session.companionId;
  }

  private loadEnabled(): void {
    if (!this.persistPath) return;
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, "utf8")) as {
        enabled?: Record<string, unknown>;
      };
      for (const [agent, value] of Object.entries(raw.enabled ?? {})) {
        if (typeof value === "boolean") this.enabledByAgent.set(agent, value);
      }
    } catch {
      // Missing or corrupt file: start disabled.
    }
  }

  private saveEnabled(): void {
    if (!this.persistPath) return;
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true });
      const tmp = `${this.persistPath}.tmp-${process.pid}`;
      const enabled = Object.fromEntries(this.enabledByAgent);
      writeFileSync(tmp, `${JSON.stringify({ enabled }, null, 2)}
`, "utf8");
      renameSync(tmp, this.persistPath);
    } catch {
      // Persistence must not take down the dreamer.
    }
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
      maxIdeas: 2,
      // 2 条带证据的中文想法很容易超过 1200 token;撞上限会截断 JSON,解析出来是 0 条。
      maxTokens: 2400,
    });
    worker.setEnabled(this.enabledByAgent.get(this.agentKey(session)) === true);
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
      todo: async () => {
        const plan = session.library.plan() ?? [];
        let work: string[] = [];
        try {
          work = (await this.workFor?.(session)) ?? [];
        } catch {
          work = [];
        }
        return [...plan, ...work];
      },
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
