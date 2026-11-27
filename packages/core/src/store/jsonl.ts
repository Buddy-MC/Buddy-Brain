import { appendFile, mkdir, readFile, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { shortId } from "../id.ts";

export class JsonlFile<T> {
  readonly path: string;

  constructor(path: string) {
    this.path = path;
  }

  async append(record: T): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true });
    await appendFile(this.path, `${JSON.stringify(record)}\n`, "utf8");
  }

  async readAll(): Promise<T[]> {
    try {
      const text = await readFile(this.path, "utf8");
      const out: T[] = [];
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          out.push(JSON.parse(line) as T);
        } catch {
          // Skip a torn line; the previous records are still usable.
        }
      }
      return out;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
  }

  async clear(): Promise<void> {
    await rm(this.path, { force: true });
  }
}

/** Per-agent JSONL storage (M1). M2 may swap this for node:sqlite. */
export class AgentStore {
  readonly dir: string;
  readonly transcript: JsonlFile<unknown>;
  readonly events: JsonlFile<unknown>;
  readonly tasks: JsonlFile<unknown>;
  /** Last tracker/toolCallSeq snapshot, for restart recovery. */
  readonly state: JsonlFile<unknown>;

  constructor(root: string, agentId: string) {
    this.dir = join(root, "agents", shortId(agentId));
    this.transcript = new JsonlFile(join(this.dir, "transcript.jsonl"));
    this.events = new JsonlFile(join(this.dir, "events.jsonl"));
    this.tasks = new JsonlFile(join(this.dir, "tasks.jsonl"));
    this.state = new JsonlFile(join(this.dir, "state.jsonl"));
  }

  async ensure(): Promise<void> {
    await mkdir(this.dir, { recursive: true });
  }
}
