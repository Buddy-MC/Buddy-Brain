import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { shortId, worldDirName } from "@buddy/core";
import type { ToolDef } from "@buddy/llm";

type NoteType = "owner" | "world";
type Severity = "normal" | "safety";

interface Note {
  name: string;
  description: string;
  type: NoteType;
  content?: string;
  day: number;
}

interface MemoryFile {
  notes: Note[];
}

interface ExperienceEntry {
  name: string;
  trigger: string[];
  lesson: string;
  procedure?: string[];
  evidence?: string;
  confidence?: number;
  severity?: Severity;
  lastVerified?: string;
}

interface ExperienceFile {
  entries: ExperienceEntry[];
}

interface TodoFile {
  items: string[];
}

export interface LibraryOptions {
  root: string;
  agentId: string;
  /** World-scoped facts and plan live under the Agent's worlds/<key>/ dir. */
  worldKey?: string;
  /** Global skills dir; default <root>/skills. */
  skillsRoot?: string;
  onPlan?: (items: string[]) => void;
  onMemory?: (index: string) => void;
  onExperience?: (index: string) => void;
}

const NOTE_TYPES: NoteType[] = ["owner", "world"];
const SEVERITIES: Severity[] = ["normal", "safety"];
const MARK = /^\[([ >xX-])\]\s*(.+)$/;
const EXPERIENCE_INDEX_LIMIT = 20;

/**
 * Runtime-owned memory / experience / skills / todo. This is a self-extension:
 * the reason worker calls these tools locally, without a separate worker identity.
 *
 * M4.1: facts (memory) and methods (experience) are separate stores:
 * - memory.json: owner/world facts only;
 * - experience.json: reusable lessons/checklists, retrieved by trigger;
 * - legacy `type: "lesson"` notes migrate into experience the first time they load.
 */
export class Library {
  readonly dir: string;
  readonly worldDir?: string;
  readonly skillsRoot: string;
  readonly agentSkillsRoot: string;
  readonly personaFile: string;
  private readonly memoryFile: string;
  private readonly worldMemoryFile?: string;
  private readonly experienceFile: string;
  private readonly todoFile: string;
  private notes = new Map<string, Note>();
  private experiences = new Map<string, ExperienceEntry>();
  private persona = "";
  private items: string[] = [];
  onPlan?: (items: string[]) => void;
  onMemory?: (index: string) => void;
  onExperience?: (index: string) => void;

  constructor(opts: LibraryOptions) {
    this.dir = join(opts.root, "agents", shortId(opts.agentId));
    this.worldDir = opts.worldKey?.trim()
      ? join(this.dir, "worlds", worldDirName(opts.worldKey.trim()))
      : undefined;
    this.skillsRoot = opts.skillsRoot ?? join(opts.root, "skills");
    this.agentSkillsRoot = join(this.dir, "skills");
    this.personaFile = join(this.dir, "persona.md");
    this.memoryFile = join(this.dir, "memory.json");
    this.worldMemoryFile = this.worldDir
      ? join(this.worldDir, "memory.json")
      : undefined;
    this.experienceFile = join(this.dir, "experience.json");
    this.todoFile = this.worldDir
      ? join(this.worldDir, "todo.json")
      : join(this.dir, "todo.json");
    this.onPlan = opts.onPlan;
    this.onMemory = opts.onMemory;
    this.onExperience = opts.onExperience;
    mkdirSync(this.dir, { recursive: true });
    if (this.worldDir) mkdirSync(this.worldDir, { recursive: true });
    mkdirSync(this.skillsRoot, { recursive: true });
    mkdirSync(this.agentSkillsRoot, { recursive: true });
    this.load();
    // Push the initial snapshots so a reconnecting UI sees persisted state even
    // before the first memory/experience/todo tool call.
    this.onPlan?.(this.plan());
    this.onMemory?.(this.memoryIndex());
    this.onExperience?.(this.experienceIndex());
  }

  // ── tools ──────────────────────────────────────────────────────────────

  tools(): ToolDef[] {
    return [
      {
        name: "memory",
        description:
          "Keep FACTS that outlive this session (owner/world): where things are, preferences, confirmed facts. " +
          "command remember|recall|forget. Methods/lessons belong in the experience tool.",
        parameters: {
          type: "object",
          properties: {
            command: {
              type: "string",
              enum: ["remember", "recall", "forget"],
            },
            name: { type: "string" },
            description: { type: "string" },
            type: { type: "string", enum: NOTE_TYPES },
            content: { type: "string" },
            page: { type: "integer", minimum: 1, maximum: 99 },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
      {
        name: "experience",
        description:
          "Keep METHODS / lessons / checklists from past work (how to do something, what to check first, " +
          "failure lessons). command remember|recall|list|forget. Facts stay in memory.",
        parameters: {
          type: "object",
          properties: {
            command: {
              type: "string",
              enum: ["remember", "recall", "list", "forget"],
            },
            name: { type: "string" },
            trigger: {
              type: "array",
              items: { type: "string" },
              description: "Words/situations this lesson applies to (build, travel, furnace, ...).",
            },
            lesson: { type: "string" },
            procedure: { type: "array", items: { type: "string" } },
            evidence: { type: "string" },
            confidence: { type: "number", minimum: 0, maximum: 1 },
            severity: { type: "string", enum: SEVERITIES },
            query: { type: "string" },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
      {
        name: "skill",
        description: "Read a skill: reference knowledge on one topic.",
        parameters: {
          type: "object",
          properties: {
            skill: { type: "string" },
            file: { type: "string" },
            page: { type: "integer", minimum: 1, maximum: 99 },
          },
          required: ["skill"],
          additionalProperties: false,
        },
      },
      {
        name: "todo",
        description:
          "Write your plan for multi-phase work; each call replaces the plan.",
        parameters: {
          type: "object",
          properties: {
            items: {
              type: "array",
              items: { type: "string" },
              minItems: 1,
            },
          },
          required: ["items"],
          additionalProperties: false,
        },
      },
    ];
  }

  localTools(): Record<
    string,
    (args: Record<string, unknown>) => Promise<unknown> | unknown
  > {
    return {
      memory: (args) => this.memoryTool(args),
      experience: (args) => this.experienceTool(args),
      skill: (args) => this.skillTool(args),
      todo: (args) => this.todoTool(args),
    };
  }

  memoryIndex(): string {
    if (this.notes.size === 0) return "";
    const lines = [...this.notes.values()]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((n) => `- ${n.name} (${n.type}): ${n.description}`);
    return `<memory>\n${lines.join("\n")}\n</memory>`;
  }

  experienceIndex(): string {
    if (this.experiences.size === 0) return "";
    const entries = [...this.experiences.values()].sort((a, b) => {
      const sa = a.severity === "safety" ? 0 : 1;
      const sb = b.severity === "safety" ? 0 : 1;
      return sa - sb || a.name.localeCompare(b.name);
    });
    const lines = entries.slice(0, EXPERIENCE_INDEX_LIMIT).map((e) => {
      const safety = e.severity === "safety" ? " [safety]" : "";
      const triggers = e.trigger.length ? ` (${e.trigger.join(", ")})` : "";
      return `- ${e.name}${safety}${triggers}: ${clip(e.lesson, 100)}`;
    });
    const more =
      entries.length > EXPERIENCE_INDEX_LIMIT
        ? `\n…and ${entries.length - EXPERIENCE_INDEX_LIMIT} more; use experience recall`
        : "";
    return `<experience>\n${lines.join("\n")}${more}\n</experience>`;
  }

  /** A per-agent persona (M5 minimal): a markdown block injected ahead of the rest. */
  personaBlock(): string {
    const text = this.persona.trim();
    if (!text) return "";
    return `<persona>\n${text}\n</persona>`;
  }

  skillsIndex(): string {
    const entries = this.scanSkills();
    if (entries.length === 0) return "";
    return `<available_skills>\n${entries
      .map((e) => `- ${e.name}: ${e.description}`)
      .join("\n")}\n</available_skills>`;
  }

  plan(): string[] {
    return [...this.items];
  }

  // ── memory ─────────────────────────────────────────────────────────────

  private memoryTool(args: Record<string, unknown>): unknown {
    const command = String(args.command ?? "");
    if (command === "remember") {
      const description = String(args.description ?? "").trim();
      if (!description) throw new Error("description is required");
      const name =
        String(args.name ?? "").trim() || this.nextNoteName();
      if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
        throw new Error("name must be kebab-case");
      }
      const rawType = String(args.type ?? "world");
      if (rawType === "lesson") {
        throw new Error(
          "lessons/methods go in the experience tool, not memory; memory keeps facts (owner/world)",
        );
      }
      const type = (NOTE_TYPES.includes(rawType as NoteType)
        ? rawType
        : "world") as NoteType;
      const content =
        typeof args.content === "string" ? args.content : undefined;
      this.notes.set(name, { name, description, type, content, day: 1 });
      this.saveMemory();
      this.onMemory?.(this.memoryIndex());
      return {
        success: true,
        message: `remembered ${name}; you keep ${this.notes.size} notes`,
      };
    }

    if (command === "recall") {
      const name = String(args.name ?? "").trim();
      if (!name) {
        const index = this.memoryIndex();
        return {
          success: true,
          message: index || "(you have no notes)",
        };
      }
      const note = this.notes.get(name);
      if (!note) {
        return {
          success: false,
          message: `no note named ${name}; notes: ${[
            ...this.notes.keys(),
          ].join(", ")}`,
        };
      }
      return {
        success: true,
        message: `${note.name} (${note.type}) — ${note.description}` +
          (note.content ? `\n${note.content}` : ""),
      };
    }

    if (command === "forget") {
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("name is required for forget");
      if (!this.notes.delete(name)) throw new Error(`no note named ${name}`);
      this.saveMemory();
      this.onMemory?.(this.memoryIndex());
      return { success: true, message: `forgot ${name}` };
    }

    throw new Error("command must be remember, recall or forget");
  }

  private nextNoteName(): string {
    for (let i = 1; ; i++) {
      const name = `note-${i}`;
      if (!this.notes.has(name)) return name;
    }
  }

  private saveMemory(): void {
    const all = [...this.notes.values()];
    if (!this.worldMemoryFile) {
      writeFileSync(this.memoryFile, JSON.stringify({ notes: all }, null, 2), "utf8");
      return;
    }
    const root = all.filter((note) => note.type !== "world");
    const world = all.filter((note) => note.type === "world");
    writeFileSync(this.memoryFile, JSON.stringify({ notes: root }, null, 2), "utf8");
    writeFileSync(this.worldMemoryFile, JSON.stringify({ notes: world }, null, 2), "utf8");
  }

  // ── experience ─────────────────────────────────────────────────────────

  private experienceTool(args: Record<string, unknown>): unknown {
    const command = String(args.command ?? "");
    if (command === "remember") {
      const lesson = String(args.lesson ?? "").trim();
      if (!lesson) throw new Error("lesson is required");
      const name =
        String(args.name ?? "").trim() || this.nextExperienceName();
      if (!/^[a-z0-9][a-z0-9-]*$/i.test(name)) {
        throw new Error("name must be kebab-case");
      }
      const trigger = stringList(args.trigger);
      const procedure = stringList(args.procedure);
      const confidence =
        typeof args.confidence === "number" && Number.isFinite(args.confidence)
          ? Math.max(0, Math.min(1, args.confidence))
          : 0.8;
      const rawSeverity = String(args.severity ?? "normal");
      const severity = (SEVERITIES.includes(rawSeverity as Severity)
        ? rawSeverity
        : "normal") as Severity;
      const entry: ExperienceEntry = {
        name,
        trigger,
        lesson,
        procedure: procedure.length ? procedure : undefined,
        evidence:
          typeof args.evidence === "string" ? args.evidence : undefined,
        confidence,
        severity,
        lastVerified: String(new Date().toISOString().slice(0, 10)),
      };
      this.experiences.set(name, entry);
      this.saveExperience();
      this.onExperience?.(this.experienceIndex());
      return {
        success: true,
        message: `remembered experience ${name}; you keep ${this.experiences.size} lessons`,
      };
    }

    if (command === "recall") {
      const name = String(args.name ?? "").trim();
      const query = String(args.query ?? "").trim();
      if (!name && !query) {
        return { success: true, message: this.experienceIndex() || "(no experience)" };
      }
      const needle = (name || query).toLowerCase();
      const matches = [...this.experiences.values()]
        .filter((e) => {
          if (name && e.name.toLowerCase() === needle) return true;
          return (
            e.name.toLowerCase().includes(needle) ||
            e.lesson.toLowerCase().includes(needle) ||
            e.trigger.some((t) => t.toLowerCase().includes(needle))
          );
        })
        .sort((a, b) => (a.severity === "safety" ? -1 : 0) - (b.severity === "safety" ? -1 : 0))
        .slice(0, 3);
      if (matches.length === 0) {
        return {
          success: false,
          message: `no experience matching ${name || query}; use experience list`,
        };
      }
      return {
        success: true,
        message: matches.map(formatExperience).join("\n\n"),
      };
    }

    if (command === "list") {
      return { success: true, message: this.experienceIndex() || "(no experience)" };
    }

    if (command === "forget") {
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("name is required for forget");
      if (!this.experiences.delete(name)) {
        throw new Error(`no experience named ${name}`);
      }
      this.saveExperience();
      this.onExperience?.(this.experienceIndex());
      return { success: true, message: `forgot experience ${name}` };
    }

    throw new Error("command must be remember, recall, list or forget");
  }

  private nextExperienceName(): string {
    for (let i = 1; ; i++) {
      const name = `lesson-${i}`;
      if (!this.experiences.has(name)) return name;
    }
  }

  private saveExperience(): void {
    const data: ExperienceFile = { entries: [...this.experiences.values()] };
    writeFileSync(
      this.experienceFile,
      JSON.stringify(data, null, 2),
      "utf8",
    );
  }

  // ── load / migration ───────────────────────────────────────────────────

  private load(): void {
    const rootNotes = new Map<string, Note>();
    const worldNotes = new Map<string, Note>();
    try {
      const raw = readFileSync(this.memoryFile, "utf8");
      const data = JSON.parse(raw) as MemoryFile;
      for (const note of data.notes ?? []) {
        if (note && typeof note.name === "string") {
          rootNotes.set(note.name, note as Note);
        }
      }
    } catch {
      // missing/corrupt memory starts empty; the next remember rewrites it
    }
    if (this.worldMemoryFile) {
      try {
        const raw = readFileSync(this.worldMemoryFile, "utf8");
        const data = JSON.parse(raw) as MemoryFile;
        for (const note of data.notes ?? []) {
          if (note && typeof note.name === "string") {
            worldNotes.set(note.name, note as Note);
          }
        }
      } catch {
        // first visit to this world
      }
    }
    let memoryChanged = false;
    if (this.worldMemoryFile) {
      // Legacy roots mixed world facts into memory.json. Adopt them into the
      // world on first load, so they stop leaking across worlds.
      for (const [name, note] of rootNotes) {
        if (note.type !== "world") continue;
        worldNotes.set(name, note);
        rootNotes.delete(name);
        memoryChanged = true;
      }
    }
    this.notes = new Map([...rootNotes, ...worldNotes]);
    try {
      const raw = readFileSync(this.experienceFile, "utf8");
      const data = JSON.parse(raw) as ExperienceFile;
      for (const entry of data.entries ?? []) {
        if (entry && typeof entry.name === "string") {
          this.experiences.set(entry.name, normalizeExperience(entry));
        }
      }
    } catch {
      // no experience yet
    }
    try {
      this.persona = readFileSync(this.personaFile, "utf8");
    } catch {
      this.persona = "";
    }
    try {
      const raw = readFileSync(this.todoFile, "utf8");
      const data = JSON.parse(raw) as TodoFile;
      if (Array.isArray(data.items)) this.items = data.items;
    } catch {
      // no plan yet
    }
    if (this.migrateLessons()) {
      memoryChanged = true;
      this.saveExperience();
    }
    if (memoryChanged) this.saveMemory();
  }

  /** M4.1: `type: "lesson"` notes are experience, not facts. Idempotent. */
  private migrateLessons(): boolean {
    let changed = false;
    for (const note of [...this.notes.values()]) {
      if ((note as { type?: string }).type !== "lesson") continue;
      const existing = this.experiences.get(note.name);
      if (existing) {
        if (!existing.evidence && note.content) {
          existing.evidence = note.content;
        }
      } else {
        this.experiences.set(note.name, {
          name: note.name,
          trigger: triggersFor(note.name),
          lesson: note.description,
          evidence: note.content,
          confidence: 0.7,
          severity: severityOf(note.name, note.description, note.content),
          lastVerified: String(note.day ?? 1),
        });
      }
      this.notes.delete(note.name);
      changed = true;
    }
    return changed;
  }

  // ── skills ─────────────────────────────────────────────────────────────

  private skillTool(args: Record<string, unknown>): unknown {
    const name = String(args.skill ?? "").trim();
    if (!name) throw new Error("skill is required");
    const file = String(args.file ?? "").trim();
    const path = this.findSkill(name, file);
    if (!path) {
      return {
        success: false,
        message: `no skill named ${name}; available: ${this.scanSkills()
          .map((s) => s.name)
          .join(", ")}`,
      };
    }
    const text = readFileSync(path, "utf8");
    return { success: true, message: text };
  }

  private findSkill(name: string, file: string): string | undefined {
    if (file) {
      for (const base of [this.agentSkillsRoot, this.skillsRoot]) {
        const candidate = resolve(base, name, file);
        const rel = relative(base, candidate);
        if (rel.startsWith("..")) continue;
        if (existsSync(candidate)) return candidate;
      }
      return undefined;
    }
    for (const base of [this.agentSkillsRoot, this.skillsRoot]) {
      const candidate = resolve(base, `${name}.md`);
      if (existsSync(candidate)) return candidate;
      const dirCandidate = resolve(base, name, "SKILL.md");
      if (existsSync(dirCandidate)) return dirCandidate;
    }
    return undefined;
  }

  private scanSkills(): Array<{ name: string; description: string }> {
    const found = new Map<string, string>();
    for (const base of [this.skillsRoot, this.agentSkillsRoot]) {
      if (!existsSync(base)) continue;
      for (const entry of readdirSync(base, { withFileTypes: true })) {
        let path: string | undefined;
        if (entry.isFile() && entry.name.endsWith(".md")) {
          path = join(base, entry.name);
        } else if (
          entry.isDirectory() &&
          existsSync(join(base, entry.name, "SKILL.md"))
        ) {
          path = join(base, entry.name, "SKILL.md");
        }
        if (!path) continue;
        const text = readFileSync(path, "utf8");
        const meta = parseFrontmatter(text);
        const name = meta.name || basename(entry.name, ".md");
        found.set(name, meta.description || "");
      }
    }
    return [...found.entries()].map(([name, description]) => ({
      name,
      description,
    }));
  }

  // ── todo ───────────────────────────────────────────────────────────────

  private todoTool(args: Record<string, unknown>): unknown {
    const raw = args.items;
    if (!Array.isArray(raw) || raw.length === 0) {
      throw new Error("items must be a non-empty array");
    }
    const items = raw.map((v) => String(v));
    let inProgress = 0;
    let remaining = 0;
    for (const item of items) {
      const m = MARK.exec(item.trim());
      if (!m) {
        throw new Error(
          `plan item "${item}" must start with [ ] [>] [x] or [-]`,
        );
      }
      if (!m[2].trim()) throw new Error(`plan item "${item}" has no content`);
      const mark = m[1];
      if (mark === ">") inProgress += 1;
      if (mark === " " || mark === ">") remaining += 1;
    }
    if (remaining > 0 && inProgress !== 1) {
      throw new Error(
        "while work remains, exactly one item must be [>] in progress",
      );
    }
    this.items = items;
    writeFileSync(
      this.todoFile,
      JSON.stringify({ items } as TodoFile, null, 2),
      "utf8",
    );
    this.onPlan?.(this.plan());
    return { success: true, message: `plan updated (${items.length} items)` };
  }
}

function stringList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((v) => String(v).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/[,，]/)
      .map((v) => v.trim())
      .filter(Boolean);
  }
  return [];
}

function normalizeExperience(entry: ExperienceEntry): ExperienceEntry {
  return {
    name: entry.name,
    trigger: Array.isArray(entry.trigger) ? entry.trigger : triggersFor(entry.name),
    lesson: entry.lesson ?? "",
    procedure: Array.isArray(entry.procedure) ? entry.procedure : undefined,
    evidence: entry.evidence,
    confidence:
      typeof entry.confidence === "number" ? entry.confidence : 0.7,
    severity: entry.severity === "safety" ? "safety" : "normal",
    lastVerified: entry.lastVerified,
  };
}

function formatExperience(entry: ExperienceEntry): string {
  const head = `${entry.name}${entry.severity === "safety" ? " [safety]" : ""}` +
    ` (${entry.trigger.join(", ") || "no triggers"})`;
  const lines = [head, entry.lesson];
  if (entry.procedure?.length) {
    lines.push("Procedure:", ...entry.procedure.map((p) => `- ${p}`));
  }
  if (entry.evidence) lines.push(`Evidence: ${entry.evidence}`);
  if (entry.confidence !== undefined) {
    lines.push(`Confidence: ${entry.confidence}`);
  }
  return lines.join("\n");
}

function triggersFor(name: string): string[] {
  return name
    .split(/[-_\s]+/)
    .map((v) => v.trim().toLowerCase())
    .filter((v) => v.length > 2);
}

function severityOf(
  name: string,
  description: string,
  content?: string,
): Severity {
  const text = `${name} ${description} ${content ?? ""}`;
  return /hard|strong|never|don't|do not|danger|safety|attack|shot|dead|躲|危险|不许|绝不|禁止|强约束/i.test(
    text,
  )
    ? "safety"
    : "normal";
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

function parseFrontmatter(text: string): {
  name?: string;
  description?: string;
} {
  if (!text.startsWith("---")) return {};
  const end = text.indexOf("\n---", 3);
  if (end < 0) return {};
  const head = text.slice(3, end);
  const out: { name?: string; description?: string } = {};
  for (const line of head.split(/\r?\n/)) {
    const m = /^([a-zA-Z_]+):\s*(.*)$/.exec(line.trim());
    if (!m) continue;
    const value = m[2].replace(/^["']|["']$/g, "").trim();
    if (m[1] === "name") out.name = value;
    if (m[1] === "description") out.description = value;
  }
  return out;
}
