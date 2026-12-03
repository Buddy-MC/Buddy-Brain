export interface WireEvent {
  id: string;
  type: string;
  source: string;
  target?: string;
  payload: Record<string, unknown>;
  requestId?: string;
  traceId?: string;
  timestamp: number;
  transient?: boolean;
}

export interface Health {
  ok: boolean;
  connected: boolean;
  endpoint: string;
  body_id: string;
  provider: string;
  model: string;
  provider_ready: boolean;
  fake_body: boolean;
  sessions: number;
}

export interface BuddyInfo {
  companion: string;
  name: string;
  claimed_by?: string;
  session_id?: string;
}

export interface Usage {
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cache_read_tokens: number;
  cache_write_tokens: number;
}

export interface SessionInfo {
  session_id: string;
  body_id: string;
  agent_id?: string;
  world_key?: string | null;
  companion_id: string;
  reason_id: string;
  name: string;
  usage: Usage;
  plan?: string[];
  memory_index?: string;
  experience_index?: string;
}

export type SessionStatus = "idle" | "thinking" | "tool" | "offline";

export interface ChatMessage {
  id: string;
  role: "owner" | "buddy" | "system" | "tool";
  text: string;
  at: number;
  error?: boolean;
}

export interface TaskView {
  task_id: string;
  tool?: string;
  state: string;
  path?: string;
  elapsed_ms?: number;
  error?: string;
  state_text?: string;
  updatedAt: number;
}

export interface PlanItem {
  text: string;
  status: "todo" | "doing" | "done" | "skipped";
}

export interface LogLine {
  id: string;
  at: number;
  kind: string;
  text: string;
}

export interface ChatState {
  sessionId: string;
  companionId: string;
  name: string;
  status: SessionStatus;
  messages: ChatMessage[];
  streaming: string;
  thinking: string;
  responseSeen: boolean;
  tasks: TaskView[];
  plan: PlanItem[];
  memory: string[];
  experience: string[];
  events: LogLine[];
  usage: Usage;
  bodyText: string;
  unread: number;
}

export interface AppState {
  health?: Health;
  buddies: BuddyInfo[];
  sessions: Record<string, ChatState>;
  order: string[];
  active?: string;
  connection: "connecting" | "open" | "closed";
  reasonToSession: Record<string, string>;
  globalEvents: LogLine[];
  toast?: { id: string; text: string; kind: "info" | "error" };
}

export interface RuntimeSettings {
  provider: {
    kind: string;
    model: string;
    base_url: string;
    api_key_configured: boolean;
    ready: boolean;
  };
  runtime: {
    endpoint: string;
    body_id: string;
    port: number;
    store_root: string;
    nodes_dir: string;
    config_path: string;
    compact_at_tokens: number;
    keep_recent_messages: number;
    max_tool_result_chars: number;
    plan_ahead_ms: number;
    fake_body: boolean;
  };
}

export interface RuntimeSettingsPatch {
  model?: string;
  compact_at_tokens?: number;
  keep_recent_messages?: number;
  max_tool_result_chars?: number;
  plan_ahead_ms?: number;
}

export interface AgentIdentity {
  v: 1;
  id: string;
  displayName: string;
  createdAt: number;
}

export interface AgentBinding {
  v: 1;
  agentId: string;
  worldKey: string;
  bodyUuid: string;
  displayName?: string;
  kind?: string;
  lastSeen?: number;
}

export interface AgentDetail {
  agent: AgentIdentity;
  bindings: AgentBinding[];
  session: SessionInfo | null;
  persona: string;
}

export type TeamMode = "leader" | "peer" | "hybrid";

export interface TeamPolicy {
  mode: TeamMode;
  leader: string;
  members: string[];
  allow_member_to_member?: boolean;
  wake_budget_per_hour?: number;
}

export interface AgentCard {
  id: string;
  short_id: string;
  name: string;
  role: string;
  intro: string;
  capabilities: string[];
  online: boolean;
  busy: boolean;
  is_leader: boolean;
  current_work: string | null;
  current_body_task: string | null;
  last_seen: number;
}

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
  visibility: "team" | "leader" | "private";
  note?: string;
  lease_until: number;
  version: number;
  created_at: number;
  updated_at: number;
}

export interface TeamSnapshot {
  team: TeamPolicy;
  world_key?: string | null;
  agents: AgentCard[];
  works: WorkItem[];
  claims: unknown[];
}

export interface AgentWorld {
  connected: boolean;
  world_key: string;
  display_name: string;
  kind: string;
  account_model: string;
  persistence: string;
  online: number;
  capabilities: string[];
}

export interface WorldCandidate {
  node_id: string;
  host: string;
  port: number;
  seen_at: number;
}

export interface WorldsSnapshot {
  worlds: WorldCandidate[];
  active_peer_id: string | null;
  active_world_key: string | null;
}

export interface EnteredAgentWorld {
  agent: AgentIdentity;
  world: {
    worldKey: string;
    displayName: string;
    kind: string;
    accountModel: string;
    persistence: string;
    online: number;
    capabilities: string[];
  };
  binding: {
    bodyUuid: string;
    worldKey: string;
    agentId: string;
  };
  live: boolean;
  session?: SessionInfo;
  session_error?: string;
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
  estimatedMs?: number;
  dedupeKey: string;
  createdAt: number;
}

export interface DaydreamStatus {
  session_id: string;
  companion_id: string;
  name: string;
  enabled: boolean;
  can_dream: boolean;
  state: string;
  /** 待批准的想法;运行时已经落库,页面要用它,而不是只看"现在想一个"这一次的返回。 */
  pending: DaydreamIdea | null;
}

export interface DaydreamResult {
  ok: boolean;
  ideas: DaydreamIdea[];
  error?: string;
  usage?: { input: number; output: number };
}
