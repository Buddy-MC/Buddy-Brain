export interface SelfSnapshot {
  pos?: [number, number, number];
  dimension?: string;
  hp?: number;
  food?: number;
  held?: string;
  offhand?: string;
  durability?: string;
  inventory?: Record<string, number>;
  emptySlots?: number;
  currentTask?: string;
  effects?: string[];
}

export interface OwnerSnapshot {
  online: boolean;
  pos?: [number, number, number];
  dimension?: string;
  hp?: number;
  food?: number;
  held?: string;
  activity?: string;
  lastWords?: string;
}

export interface WorldSnapshot {
  time?: string;
  weather?: string;
  danger?: string[];
  notes?: string[];
}

export interface DaydreamSnapshot {
  self: SelfSnapshot;
  owner: OwnerSnapshot;
  world: WorldSnapshot;
  memory: string[];
  experience: string[];
  todo: string[];
  persona: string;
  recent: string[];
  at: number;
}

/** Read-only inputs. None of these may move, use, dig, or open a container. */
export interface DaydreamSources {
  self(): Promise<SelfSnapshot> | SelfSnapshot;
  owner(): Promise<OwnerSnapshot> | OwnerSnapshot;
  world(): Promise<WorldSnapshot> | WorldSnapshot;
  memory(): Promise<string[]> | string[];
  experience(): Promise<string[]> | string[];
  todo(): Promise<string[]> | string[];
  persona(): Promise<string> | string;
  recent(): Promise<string[]> | string[];
  now?(): number;
}

export interface DaydreamIdea {
  id: string;
  kind: string;
  title: string;
  why: string;
  evidence: string[];
  sketch: string;
  risk: "safe" | "ask" | "never";
  autonomy: "off" | "suggest" | "auto";
  priority: number;
  personaFit: number;
  score: number;
  estimatedMs?: number;
  dedupeKey: string;
  expiresAt?: number;
  createdAt: number;
}

export interface DaydreamUsage {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
}

export interface DaydreamResult {
  ok: boolean;
  ideas: DaydreamIdea[];
  error?: string;
  usage?: DaydreamUsage;
}

export interface DaydreamOptions {
  provider: import("@buddy/llm").LlmProvider;
  model: string;
  sources: DaydreamSources;
  idleMs?: number;
  cooldownMs?: number;
  maxPerDay?: number;
  maxIdeas?: number;
  maxTokens?: number;
  maxSnapshotChars?: number;
  enabled?: boolean;
  now?: () => number;
}
