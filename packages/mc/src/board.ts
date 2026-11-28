import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export type WorkStatus =
  | "open"
  | "claimed"
  | "assigned"
  | "doing"
  | "blocked"
  | "done"
  | "failed"
  | "cancelled";

export type WorkAllocation = "open" | "assigned" | "bid";
export type WorkVisibility = "team" | "leader" | "private";

export interface SiteBox {
  dimension?: string;
  min?: [number, number, number];
  max?: [number, number, number];
}

export interface WorkItem {
  id: string;
  title: string;
  description: string;
  status: WorkStatus;
  allocation: WorkAllocation;
  assignee: string | null;
  created_by: string | null;
  deps: string[];
  artifacts: string[];
  execution_ids: string[];
  site?: SiteBox;
  visibility: WorkVisibility;
  note?: string;
  lease_until: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface AreaClaim {
  id: string;
  work_id?: string;
  dimension: string;
  min: [number, number, number];
  max: [number, number, number];
  holder: string;
  purpose: string;
  lease_until: number;
  version: number;
  created_at: number;
  updated_at: number;
}

interface BoardFile {
  version: number;
  next_work: number;
  next_claim: number;
  works: WorkItem[];
  claims: AreaClaim[];
}

export interface WorkBoardOptions {
  file: string;
  now?: () => number;
  /** A claimed/assigned work item is released after this long without an update. */
  leaseMs?: number;
  /** How many active work items one agent may hold at once. */
  wipLimit?: number;
}

export interface PostWorkInput {
  title: string;
  description?: string;
  allocation?: WorkAllocation;
  assignee?: string | null;
  deps?: string[];
  artifacts?: string[];
  site?: SiteBox;
  visibility?: WorkVisibility;
  note?: string;
}

const ACTIVE: WorkStatus[] = ["claimed", "assigned", "doing", "blocked"];
const TERMINAL: WorkStatus[] = ["done", "failed", "cancelled"];

/**
 * Cross-agent work board. This is coordination state, not a body task:
 * one work item may spawn many `buddy.task` executions. The Minecraft world
 * remains the authority; the board records intent, ownership and hand-off.
 *
 * Single writer: the runtime owns one instance and every mutation is saved
 * atomically (tmp + rename). Reads expire stale leases first.
 */
export class WorkBoard {
  readonly file: string;
  private readonly now: () => number;
  private readonly leaseMs: number;
  private readonly wipLimit: number;
  private state: BoardFile;

  constructor(opts: WorkBoardOptions) {
    this.file = opts.file;
    this.now = opts.now ?? Date.now;
    this.leaseMs = opts.leaseMs ?? 30 * 60 * 1000;
    this.wipLimit = opts.wipLimit ?? 2;
    this.state = this.load();
  }

  /** A compact snapshot for the model; stale leases are released first. */
  snapshot(viewer: string | null, isLeader: boolean, limit = 40): WorkItem[] {
    this.expire();
    return this.state.works
      .filter((w) => this.visible(w, viewer, isLeader))
      .sort((a, b) => b.updated_at - a.updated_at)
      .slice(0, Math.max(1, limit));
  }

  get(id: string, viewer: string | null, isLeader: boolean): WorkItem {
    this.expire();
    const work = this.find(id);
    if (!this.visible(work, viewer, isLeader)) {
      throw new Error(`work ${id} is not visible to you`);
    }
    return clone(work);
  }

  post(input: PostWorkInput, actor: string, isLeader: boolean): WorkItem {
    this.expire();
    if (!isLeader && !(input.visibility === "team" && input.allocation === "open")) {
      throw new Error("only the leader may post private or assigned work");
    }
    const title = input.title.trim();
    if (!title) throw new Error("title is required");
    if (title.length > 300) throw new Error("title is too long");
    const description = (input.description ?? "").trim().slice(0, 4000);
    const allocation = input.allocation ?? "open";
    const visibility = input.visibility ?? "team";
    const now = this.now();
    const id = `w-${this.state.next_work++}`;
    const assignee = allocation === "assigned" ? input.assignee ?? null : null;
    if (allocation === "assigned" && !assignee) {
      throw new Error("an assigned work item needs an assignee");
    }
    if (assignee) this.checkWip(assignee);
    const work: WorkItem = {
      id,
      title,
      description,
      status: assignee ? "assigned" : "open",
      allocation,
      assignee,
      created_by: actor,
      deps: [...(input.deps ?? [])],
      artifacts: [...(input.artifacts ?? [])],
      execution_ids: [],
      site: input.site ? clone(input.site) : undefined,
      visibility,
      note: input.note,
      lease_until: assignee ? now + this.leaseMs : 0,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    this.state.works.push(work);
    this.save();
    return clone(work);
  }

  assign(id: string, to: string, actor: string, isLeader: boolean): WorkItem {
    if (!isLeader) throw new Error("only the leader may assign work");
    this.expire();
    const work = this.find(id);
    if (TERMINAL.includes(work.status)) throw new Error(`work ${id} is already ${work.status}`);
    this.checkWip(to, id);
    work.assignee = to;
    work.status = "assigned";
    work.allocation = "assigned";
    work.lease_until = this.now() + this.leaseMs;
    this.touch(work);
    this.save();
    return clone(work);
  }

  claim(id: string, actor: string): WorkItem {
    this.expire();
    const work = this.find(id);
    if (work.allocation === "assigned") throw new Error(`work ${id} is assigned, not claimable`);
    if (work.status !== "open") throw new Error(`work ${id} is ${work.status}, not open`);
    this.checkDeps(work);
    this.checkWip(actor, id);
    work.assignee = actor;
    work.status = "claimed";
    work.lease_until = this.now() + this.leaseMs;
    this.touch(work);
    this.save();
    return clone(work);
  }

  start(id: string, actor: string, isLeader: boolean): WorkItem {
    this.expire();
    const work = this.find(id);
    this.requireHolder(work, actor, isLeader);
    if (work.status !== "claimed" && work.status !== "assigned" && work.status !== "blocked") {
      throw new Error(`work ${id} cannot start from ${work.status}`);
    }
    this.checkDeps(work);
    work.status = "doing";
    work.lease_until = this.now() + this.leaseMs;
    this.touch(work);
    this.save();
    return clone(work);
  }

  update(
    id: string,
    actor: string,
    isLeader: boolean,
    patch: {
      title?: string;
      description?: string;
      status?: WorkStatus;
      note?: string;
      artifact?: string | string[];
      execution_id?: string | string[];
      version?: number;
    },
  ): WorkItem {
    this.expire();
    const work = this.find(id);
    if (patch.version !== undefined && patch.version !== work.version) {
      throw new Error(`work ${id} changed (version ${work.version}, you have ${patch.version}); reread it`);
    }
    if (patch.status === "done" || patch.status === "failed" || patch.status === "cancelled") {
      return this.finish(id, actor, isLeader, patch.status, patch.artifact);
    }
    this.requireHolder(work, actor, isLeader);
    if (patch.title !== undefined) {
      const title = patch.title.trim();
      if (!title) throw new Error("title cannot be empty");
      work.title = title.slice(0, 300);
    }
    if (patch.description !== undefined) {
      work.description = patch.description.trim().slice(0, 4000);
    }
    if (patch.status) {
      if (!ACTIVE.includes(patch.status)) {
        throw new Error(`use complete/fail/release for terminal states`);
      }
      work.status = patch.status;
    }
    if (patch.note !== undefined) work.note = patch.note.slice(0, 2000);
    if (patch.artifact) work.artifacts.push(...asStrings(patch.artifact));
    if (patch.execution_id) work.execution_ids.push(...asStrings(patch.execution_id));
    work.lease_until = this.now() + this.leaseMs;
    this.touch(work);
    this.save();
    return clone(work);
  }

  block(id: string, actor: string, isLeader: boolean, reason: string): WorkItem {
    return this.update(id, actor, isLeader, {
      status: "blocked",
      note: reason.slice(0, 2000),
    });
  }

  complete(
    id: string,
    actor: string,
    isLeader: boolean,
    artifacts?: string | string[],
  ): WorkItem {
    return this.finish(id, actor, isLeader, "done", artifacts);
  }

  fail(id: string, actor: string, isLeader: boolean, reason?: string): WorkItem {
    return this.finish(id, actor, isLeader, "failed", undefined, reason);
  }

  release(id: string, actor: string, isLeader: boolean): WorkItem {
    this.expire();
    const work = this.find(id);
    this.requireHolder(work, actor, isLeader);
    if (TERMINAL.includes(work.status)) throw new Error(`work ${id} is already ${work.status}`);
    work.assignee = null;
    work.status = "open";
    work.lease_until = 0;
    this.touch(work);
    this.save();
    return clone(work);
  }

  claimArea(
    actor: string,
    area: {
      dimension?: string;
      min: [number, number, number];
      max: [number, number, number];
      purpose: string;
      work_id?: string;
    },
    /** A leader's team claim does not block a member's sub-claim inside it. */
    allowHolder?: string,
  ): AreaClaim {
    this.expire();
    const a = min3(area.min);
    const b = min3(area.max);
    const min: [number, number, number] = [
      Math.min(a[0], b[0]),
      Math.min(a[1], b[1]),
      Math.min(a[2], b[2]),
    ];
    const max: [number, number, number] = [
      Math.max(a[0], b[0]),
      Math.max(a[1], b[1]),
      Math.max(a[2], b[2]),
    ];
    const dimension = area.dimension ?? "minecraft:overworld";
    for (const other of this.state.claims) {
      if (other.dimension !== dimension) continue;
      if (allowHolder && other.holder === allowHolder) continue;
      if (overlaps(min, max, other.min, other.max)) {
        throw new Error(`area overlaps ${other.id} held by ${other.holder} (${other.purpose})`);
      }
    }
    const now = this.now();
    const claim: AreaClaim = {
      id: `a-${this.state.next_claim++}`,
      work_id: area.work_id,
      dimension,
      min,
      max,
      holder: actor,
      purpose: area.purpose.slice(0, 300) || "work",
      lease_until: now + this.leaseMs,
      version: 1,
      created_at: now,
      updated_at: now,
    };
    this.state.claims.push(claim);
    this.save();
    return clone(claim);
  }

  renewArea(id: string, actor: string, isLeader: boolean): AreaClaim {
    this.expire();
    const claim = this.state.claims.find((c) => c.id === id);
    if (!claim) throw new Error(`no area claim ${id}`);
    if (claim.holder !== actor && !isLeader) throw new Error(`area ${id} is held by ${claim.holder}`);
    claim.lease_until = this.now() + this.leaseMs;
    claim.version += 1;
    claim.updated_at = this.now();
    this.save();
    return clone(claim);
  }

  releaseArea(id: string, actor: string, isLeader: boolean): AreaClaim {
    this.expire();
    const index = this.state.claims.findIndex((c) => c.id === id);
    if (index < 0) throw new Error(`no area claim ${id}`);
    const claim = this.state.claims[index];
    if (claim.holder !== actor && !isLeader) throw new Error(`area ${id} is held by ${claim.holder}`);
    this.state.claims.splice(index, 1);
    this.save();
    return clone(claim);
  }

  claims(viewer: string | null, isLeader: boolean): AreaClaim[] {
    this.expire();
    // Area claims are team-visible: a member must know which ground is already
    // held before digging. They are advisory; the world remains the authority.
    void viewer;
    void isLeader;
    return this.state.claims.map(clone);
  }

  // ── internals ─────────────────────────────────────────────────────────

  private load(): BoardFile {
    try {
      if (!existsSync(this.file)) return empty();
      const raw = JSON.parse(readFileSync(this.file, "utf8")) as Partial<BoardFile>;
      return {
        version: 1,
        next_work: Number(raw.next_work ?? 1),
        next_claim: Number(raw.next_claim ?? 1),
        works: Array.isArray(raw.works) ? raw.works : [],
        claims: Array.isArray(raw.claims) ? raw.claims : [],
      };
    } catch {
      return empty();
    }
  }

  private save(): void {
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(this.state, null, 2)}\n`, "utf8");
    renameSync(tmp, this.file);
  }

  private find(id: string): WorkItem {
    const work = this.state.works.find((w) => w.id === id);
    if (!work) throw new Error(`no work item ${id}`);
    return work;
  }

  private visible(work: WorkItem, viewer: string | null, isLeader: boolean): boolean {
    if (viewer === null || isLeader) return true;
    if (work.visibility === "team") return true;
    return work.assignee === viewer || work.created_by === viewer;
  }

  private touch(work: WorkItem): void {
    work.version += 1;
    work.updated_at = this.now();
  }

  private finish(
    id: string,
    actor: string,
    isLeader: boolean,
    status: "done" | "failed" | "cancelled",
    artifacts?: string | string[],
    reason?: string,
  ): WorkItem {
    this.expire();
    const work = this.find(id);
    this.requireHolder(work, actor, isLeader);
    if (TERMINAL.includes(work.status)) throw new Error(`work ${id} is already ${work.status}`);
    if (artifacts) work.artifacts.push(...asStrings(artifacts));
    if (reason) work.note = reason.slice(0, 2000);
    work.status = status;
    work.lease_until = 0;
    this.touch(work);
    this.save();
    return clone(work);
  }

  private requireHolder(work: WorkItem, actor: string, isLeader: boolean): void {
    if (!isLeader && work.assignee !== actor) {
      throw new Error(`work ${work.id} is held by ${work.assignee ?? "nobody"}; you are not it`);
    }
  }

  private checkWip(agent: string, exceptId?: string): void {
    const active = this.state.works.filter(
      (w) => w.assignee === agent && ACTIVE.includes(w.status) && w.id !== exceptId,
    ).length;
    if (active >= this.wipLimit) {
      throw new Error(`${agent} already holds ${active} active work items (limit ${this.wipLimit})`);
    }
  }

  private checkDeps(work: WorkItem): void {
    for (const dep of work.deps) {
      const other = this.state.works.find((w) => w.id === dep);
      if (!other) throw new Error(`dependency ${dep} does not exist`);
      if (other.status !== "done") throw new Error(`dependency ${dep} is ${other.status}, not done`);
    }
  }

  private expire(): void {
    const now = this.now();
    let changed = false;
    for (const work of this.state.works) {
      if (ACTIVE.includes(work.status) && work.lease_until > 0 && work.lease_until < now) {
        work.status = "open";
        work.assignee = null;
        work.lease_until = 0;
        work.note = `lease expired at ${new Date(now).toISOString()}`;
        work.version += 1;
        work.updated_at = now;
        changed = true;
      }
    }
    const before = this.state.claims.length;
    this.state.claims = this.state.claims.filter((c) => c.lease_until === 0 || c.lease_until >= now);
    if (this.state.claims.length !== before) changed = true;
    if (changed) this.save();
  }
}

function empty(): BoardFile {
  return { version: 1, next_work: 1, next_claim: 1, works: [], claims: [] };
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function asStrings(v: string | string[]): string[] {
  return (Array.isArray(v) ? v : [v]).map((s) => String(s).slice(0, 500)).filter(Boolean);
}

function min3(v: unknown): [number, number, number] {
  if (!Array.isArray(v) || v.length !== 3) throw new Error("min/max must be [x,y,z]");
  const out = v.map(Number);
  if (out.some((n) => !Number.isFinite(n))) throw new Error("min/max must be finite numbers");
  return [out[0], out[1], out[2]];
}

function overlaps(
  aMin: [number, number, number],
  aMax: [number, number, number],
  bMin: [number, number, number],
  bMax: [number, number, number],
): boolean {
  return (
    aMin[0] <= bMax[0] &&
    aMax[0] >= bMin[0] &&
    aMin[1] <= bMax[1] &&
    aMax[1] >= bMin[1] &&
    aMin[2] <= bMax[2] &&
    aMax[2] >= bMin[2]
  );
}
