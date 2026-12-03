import { userMessage, type LlmProvider } from "@buddy/llm";
import { gatherDaydreamSnapshot } from "./perception.ts";
import type {
  DaydreamIdea,
  DaydreamOptions,
  DaydreamResult,
  DaydreamUsage,
} from "./types.ts";

const PROMPT = `You are Buddy's idle mind. You cannot act, move, use items, open containers, or call tools.
Look only at the supplied facts: body, inventory, nearby, plan, memory and recent context.

At this stage, only propose SMALL, CONCRETE, IMMEDIATE chores in these buckets:
- mine some ore or stone
- chop some wood
- gather a few blocks or resources
- unload / store carried items in a nearby chest
- craft a few useful items
- make or repair simple tools
- restock food or a basic consumable

Do NOT propose:
- social, persona, roleplay, or "spend time with owner" ideas
- exploration, long travel, landmarks, or new bases
- large builds, blueprints, farms, redstone, or multi-step projects
- tidying, reorganizing, decorating, or vague "improve the camp"
- anything that needs more than about 10 minutes or many trips

Every idea must cite concrete evidence from the snapshot: an item and count, a missing tool,
a full inventory, a nearby chest or tree/ore cluster, or a current plan item. Do not repeat work
already in the plan. Prefer the smallest useful next action. If nothing is worth doing, return an empty list.
Return at most 2 ideas.

Return JSON only:
{"ideas":[{"kind":"mine|wood|gather|unload|craft|tool|food|restock","title":"...","why":"...","evidence":["..."],"sketch":"...","risk":"safe|ask","autonomy":"off|suggest","priority":0,"personaFit":0,"dedupeKey":"...","estimatedMs":0}]}`;

export class DaydreamWorker {
  private readonly provider: LlmProvider;
  private readonly model: string;
  private readonly sources: DaydreamOptions["sources"];
  private readonly idleMs: number;
  private readonly cooldownMs: number;
  private readonly maxPerDay: number;
  private readonly maxIdeas: number;
  private readonly maxTokens: number;
  private readonly maxSnapshotChars: number;
  private readonly now: () => number;
  private enabled: boolean;
  private busy = false;
  private lastDreamAt = 0;
  private lastOwnerInputAt = 0;
  private dayKey = "";
  private dreamsToday = 0;

  constructor(opts: DaydreamOptions) {
    this.provider = opts.provider;
    this.model = opts.model;
    this.sources = opts.sources;
    this.idleMs = opts.idleMs ?? 10 * 60 * 1000;
    this.cooldownMs = opts.cooldownMs ?? 10 * 60 * 1000;
    this.maxPerDay = opts.maxPerDay ?? 20;
    this.maxIdeas = opts.maxIdeas ?? 2;
    this.maxTokens = opts.maxTokens ?? 1200;
    this.maxSnapshotChars = opts.maxSnapshotChars ?? 12_000;
    this.now = opts.now ?? Date.now;
    this.enabled = opts.enabled ?? true;
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  isBusy(): boolean {
    return this.busy;
  }

  noteOwnerInput(at = this.now()): void {
    this.lastOwnerInputAt = at;
  }

  canDream(at = this.now()): boolean {
    if (!this.enabled || this.busy) return false;
    this.rollDay(at);
    if (this.dreamsToday >= this.maxPerDay) return false;
    if (this.lastOwnerInputAt > 0 && at - this.lastOwnerInputAt < this.idleMs) {
      return false;
    }
    return at - this.lastDreamAt >= this.cooldownMs;
  }

  /** Manual run: enabled and not busy are still enforced, but idle/cooldown are not. */
  async dreamNow(at = this.now()): Promise<DaydreamResult> {
    if (!this.enabled) return { ok: false, ideas: [], error: "disabled" };
    if (this.busy) return { ok: false, ideas: [], error: "busy" };
    return this.dreamUnchecked(at);
  }

  async dream(at = this.now()): Promise<DaydreamResult> {
    if (!this.canDream(at)) {
      return { ok: false, ideas: [], error: "not_idle" };
    }
    return this.dreamUnchecked(at);
  }

  private async dreamUnchecked(at: number): Promise<DaydreamResult> {
    this.busy = true;
    try {
      const snapshot = await gatherDaydreamSnapshot(this.sources, at);
      const raw = JSON.stringify(snapshot);
      const body = raw.length > this.maxSnapshotChars
        ? raw.slice(0, this.maxSnapshotChars) + "\n…[snapshot truncated]"
        : raw;
      const controller = new AbortController();
      let text = "";
      let usage: DaydreamUsage | undefined;
      try {
        for await (const event of this.provider.stream(
          {
            model: this.model,
            system: PROMPT,
            messages: [userMessage(body)],
            maxTokens: this.maxTokens,
            temperature: 0.7,
          },
          controller.signal,
        )) {
          if (event.type === "text_delta") text += event.text;
          if (event.type === "usage") {
            usage = {
              input: event.input,
              output: event.output,
              cacheRead: event.cacheRead,
              cacheWrite: event.cacheWrite,
            };
          }
          if (event.type === "error") throw event.error;
        }
      } catch (err) {
        return { ok: false, ideas: [], error: errorMessage(err) };
      }

      const ideas = parseIdeas(text, at, this.maxIdeas);
      if (ideas.length === 0) {
        // 调 prompt/上下文时最有用的一行:模型到底是回了空列表,还是回了不能解析的东西。
        console.warn(`[daydream] no ideas parsed; raw=${text.slice(0, 600)}`);
      }
      this.lastDreamAt = at;
      this.dreamsToday += 1;
      return { ok: true, ideas, usage };
    } finally {
      this.busy = false;
    }
  }

  private rollDay(at: number): void {
    const key = new Date(at).toISOString().slice(0, 10);
    if (key !== this.dayKey) {
      this.dayKey = key;
      this.dreamsToday = 0;
    }
  }
}

export function parseIdeas(text: string, at = Date.now(), max = 3): DaydreamIdea[] {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text.slice(start, end + 1));
  } catch {
    return [];
  }
  const raw = parsed as { ideas?: unknown };
  if (!Array.isArray(raw.ideas)) return [];

  const out: DaydreamIdea[] = [];
  const seen = new Set<string>();
  for (const item of raw.ideas) {
    if (out.length >= max) break;
    if (!item || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const evidence = Array.isArray(r.evidence)
      ? r.evidence.map(String).map((s) => s.trim()).filter(Boolean)
      : [];
    if (evidence.length === 0) continue;
    const risk = r.risk === "ask" || r.risk === "never" ? r.risk : "safe";
    if (risk === "never") continue;
    const title = typeof r.title === "string" ? r.title.trim() : "";
    const why = typeof r.why === "string" ? r.why.trim() : "";
    if (!title || !why) continue;
    const dedupeKey = typeof r.dedupeKey === "string" && r.dedupeKey.trim()
      ? r.dedupeKey.trim()
      : `${String(r.kind ?? "idea")}:${title.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    out.push({
      id: `dream-${at}-${out.length}`,
      kind: typeof r.kind === "string" && r.kind ? r.kind : "persona",
      title,
      why,
      evidence,
      sketch: typeof r.sketch === "string" ? r.sketch : "",
      risk,
      autonomy: r.autonomy === "off" || r.autonomy === "auto" ? r.autonomy : "suggest",
      priority: clamp(r.priority, 0, 100, 50),
      personaFit: clamp(r.personaFit, 0, 100, 50),
      estimatedMs: typeof r.estimatedMs === "number" ? r.estimatedMs : undefined,
      dedupeKey,
      createdAt: at,
    });
  }
  return out;
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(min, Math.min(max, value))
    : fallback;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
