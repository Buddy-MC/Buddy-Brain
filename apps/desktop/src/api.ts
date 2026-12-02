import type { AgentDetail, AgentIdentity, AgentWorld, BuddyInfo, ChatMessage, DaydreamResult, DaydreamStatus, EnteredAgentWorld, Health, RuntimeSettings, RuntimeSettingsPatch, SessionInfo, TeamPolicy, TeamSnapshot, WorkItem, WorldCandidate, WorldsSnapshot } from "./types.ts";

const BASE = (
  import.meta.env.VITE_API_BASE ?? "http://127.0.0.1:8790"
).replace(/\/$/, "");

export const eventsUrl = `${BASE}/api/events`;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {}),
    },
  });
  const text = await res.text();
  let body: unknown = undefined;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = text;
  }
  if (!res.ok) {
    const msg =
      body && typeof body === "object" && "error" in body
        ? String((body as { error: unknown }).error)
        : `${res.status} ${res.statusText}`;
    throw new Error(msg);
  }
  return body as T;
}

export function getHealth(): Promise<Health> {
  return request<Health>("/api/health");
}

export function getSettings(): Promise<RuntimeSettings> {
  return request<RuntimeSettings>("/api/settings");
}

export function saveSettings(
  patch: RuntimeSettingsPatch,
): Promise<RuntimeSettings & { applied: string[]; apply_note: string }> {
  return request<RuntimeSettings & { applied: string[]; apply_note: string }>(
    "/api/settings",
    { method: "PATCH", body: JSON.stringify(patch) },
  );
}

export async function getBuddies(): Promise<BuddyInfo[]> {
  const res = await request<{ buddies: BuddyInfo[] }>("/api/buddies");
  return res.buddies ?? [];
}

export async function getSessions(): Promise<SessionInfo[]> {
  const res = await request<{ sessions: SessionInfo[] }>("/api/sessions");
  return res.sessions ?? [];
}

export function openSession(companion: string): Promise<SessionInfo> {
  return request<SessionInfo>("/api/sessions", {
    method: "POST",
    body: JSON.stringify({ companion }),
  });
}

export function closeSession(sessionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}`,
    { method: "DELETE" },
  );
}

export function sendInput(
  sessionId: string,
  text: string,
  mode: "append" | "interrupt" | "schedule" = "append",
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/input`,
    {
      method: "POST",
      body: JSON.stringify({ text, mode }),
    },
  );
}

export function abortSession(sessionId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/abort`,
    { method: "POST", body: "{}" },
  );
}

export async function getHistory(sessionId: string): Promise<ChatMessage[]> {
  const res = await request<{ messages: ChatMessage[] }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/history`,
  );
  return res.messages ?? [];
}

export async function readBody(sessionId: string): Promise<string> {
  const res = await request<{ text: string }>(
    `/api/sessions/${encodeURIComponent(sessionId)}/state`,
  );
  return res.text ?? "";
}

export async function getAgentIdentities(): Promise<AgentIdentity[]> {
  const res = await request<{ agents: AgentIdentity[] }>("/api/agent-identities");
  return res.agents ?? [];
}

export function getAgentDetail(id: string): Promise<AgentDetail> {
  return request<AgentDetail>(`/api/agent-identities/${encodeURIComponent(id)}`);
}

export function createAgentIdentity(name: string): Promise<{ agent: AgentIdentity }> {
  return request<{ agent: AgentIdentity }>("/api/agent-identities", {
    method: "POST",
    body: JSON.stringify({ name }),
  });
}

export function getAgentWorld(): Promise<AgentWorld> {
  return request<AgentWorld>("/api/agent-world");
}

export function getWorlds(): Promise<WorldsSnapshot> {
  return request<WorldsSnapshot>("/api/worlds");
}

export function activateWorld(nodeId: string): Promise<{
  ok: boolean;
  peer_id: string;
  world: AgentWorld;
  worlds: WorldCandidate[];
}> {
  return request("/api/worlds/activate", {
    method: "POST",
    body: JSON.stringify({ node_id: nodeId }),
  });
}

export function enterAgentWorld(agent: string, worldKey?: string): Promise<EnteredAgentWorld> {
  return request<EnteredAgentWorld>("/api/agent-world/enter", {
    method: "POST",
    body: JSON.stringify({ agent, world_key: worldKey }),
  });
}

export function exitAgentWorld(agent: string, worldKey: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/agent-world/exit", {
    method: "POST",
    body: JSON.stringify({ agent, world_key: worldKey }),
  });
}

export function getTeam(): Promise<{ team: TeamPolicy }> {
  return request<{ team: TeamPolicy }>("/api/team");
}

export function saveTeam(team: TeamPolicy): Promise<{ team: TeamPolicy }> {
  return request<{ team: TeamPolicy }>("/api/team", {
    method: "POST",
    body: JSON.stringify({
      mode: team.mode,
      leader: team.leader,
      members: team.members,
      allow_member_to_member: team.allow_member_to_member === true,
      wake_budget_per_hour: team.wake_budget_per_hour,
    }),
  });
}

export function getWork(): Promise<TeamSnapshot> {
  return request<TeamSnapshot>("/api/work");
}

export function postWork(input: {
  title: string;
  description?: string;
  to?: string;
}): Promise<{ work: WorkItem }> {
  return request<{ work: WorkItem }>("/api/work", {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function killAll(): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/kill", {
    method: "POST",
    body: "{}",
  });
}


export async function getDaydreams(): Promise<DaydreamStatus[]> {
  const res = await request<{ daydreams: DaydreamStatus[] }>("/api/daydreams");
  return res.daydreams ?? [];
}

export function runDaydream(sessionId: string): Promise<DaydreamResult> {
  return request<DaydreamResult>("/api/daydreams/run", {
    method: "POST",
    body: JSON.stringify({ session: sessionId }),
  });
}

export function setDaydreamEnabled(sessionId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
  return request<{ ok: boolean; enabled: boolean }>("/api/daydreams/enabled", {
    method: "POST",
    body: JSON.stringify({ session: sessionId, enabled }),
  });
}

export function rejectDaydream(sessionId: string, ideaId: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>("/api/daydreams/reject", {
    method: "POST",
    body: JSON.stringify({ session: sessionId, idea: ideaId }),
  });
}

export function acceptDaydream(sessionId: string, ideaId: string): Promise<{ ok: boolean; text: string }> {
  return request<{ ok: boolean; text: string }>("/api/daydreams/accept", {
    method: "POST",
    body: JSON.stringify({ session: sessionId, idea: ideaId }),
  });
}
