import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { shortId } from "@buddy/core";
import type { ToolDef } from "@buddy/llm";

type NoteType = "owner" | "world" | "lesson";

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

interface TodoFile {
  items: string[];
}

export interface LibraryOptions {
  root: string;
  agentId: string;
  /** Global skills dir; default <root>/skills. */
  skillsRoot?: string;
  onPlan?: (items: string[]) => void;
  onMemory?: (index: string) => void;
}

const NOTE_TYPES: NoteType[] = ["owner", "world", "lesson"];
const MARK = /^\[([ >xX-])\]\s*(.+)$/;

/**
 * Runtime-owned memory / skills / todo. This is a self-extension: the reason
 * worker calls these tools locally, without a separate worker identity.
 */
export class Library {
  readonly dir: string;
  readonly skillsRoot: string;
  readonly agentSkillsRoot: string;
  private readonly memoryFile: string;
  private readonly todoFile: string;
  private notes = new Map<string, Note>();
  private items: string[] = [];
  onPlan?: (items: string[]) => void;
  onMemory?: (index: string) => void;

  constructor(opts: LibraryOptions) {
    this.dir = join(opts.root, "agents", shortId(opts.agentId));
    this.skillsRoot = opts.skillsRoot ?? join(opts.root, "skills");
    this.agentSkillsRoot = join(this.dir, "skills");
    this.memoryFile = join(this.dir, "memory.json");
    this.todoFile = join(this.dir, "todo.json");
    this.onPlan = opts.onPlan;
    this.onMemory = opts.onMemory;
    mkdirSync(this.dir, { recursive: true });
    mkdirSync(this.skillsRoot, { recursive: true });
    mkdirSync(this.agentSkillsRoot, { recursive: true });
    this.load();
    // Push the initial snapshot so a reconnecting UI sees persisted state even
    // before the first memory/todo tool call.
    this.onPlan?.(this.plan());
    this.onMemory?.(this.memoryIndex());
  }

  // ── tools ──────────────────────────────────────────────────────────────

  tools(): ToolDef[] {
    return [
      {
        name: "memory",
        description:
          "Keep notes that outlive this session. command remember|recall|forget.",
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
    const data: MemoryFile = { notes: [...this.notes.values()] };
    writeFileSync(this.memoryFile, JSON.stringify(data, null, 2), "utf8");
  }

  private load(): void {
    try {
      const raw = readFileSync(this.memoryFile, "utf8");
      const data = JSON.parse(raw) as MemoryFile;
      for (const note of data.notes ?? []) {
        if (note && typeof note.name === "string") {
          this.notes.set(note.name, note);
        }
      }
    } catch {
      // missing/corrupt memory starts empty; the next remember rewrites it
    }
    try {
      const raw = readFileSync(this.todoFile, "utf8");
      const data = JSON.parse(raw) as TodoFile;
      if (Array.isArray(data.items)) this.items = data.items;
    } catch {
      // no plan yet
    }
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
        if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
        const path = join(base, entry.name);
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
