import { useCallback, useEffect, useState } from "react";
import {
  activateWorld,
  createAgentIdentity,
  enterAgentWorld,
  exitAgentWorld,
  getAgentIdentities,
  getAgentWorld,
  getWorlds,
} from "../api.ts";
import type { AgentIdentity, AgentWorld, WorldCandidate } from "../types.ts";
import { BuddyDetail } from "./BuddyDetail.tsx";

interface Props {
  onRefresh: () => void;
  onAgents?: (names: string[]) => void;
}

/**
 * Brain-owned Agent roots plus the current Hand world.
 *
 * Creating here does not spawn a body. "进入" creates/revives the body in the
 * current world and opens the session; "退出" logs it out and keeps playerdata.
 */
export function AgentPanel({ onRefresh, onAgents }: Props) {
  const [agents, setAgents] = useState<AgentIdentity[]>([]);
  const [world, setWorld] = useState<AgentWorld | null>(null);
  const [worlds, setWorlds] = useState<WorldCandidate[]>([]);
  const [activePeer, setActivePeer] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [detailAgent, setDetailAgent] = useState<AgentIdentity | null>(null);

  const refresh = useCallback(async () => {
    // The world endpoint fails whenever no Hand is attached; that must not
    // hide the Agent roots, which live in the Brain and are valid offline.
    const [worldResult, agentsResult, worldsResult] = await Promise.allSettled([
      getAgentWorld(),
      getAgentIdentities(),
      getWorlds(),
    ]);
    if (agentsResult.status === "fulfilled") {
      setAgents(agentsResult.value);
      onAgents?.(agentsResult.value.map((a) => a.displayName));
    }
    if (worldResult.status === "fulfilled") {
      setWorld(worldResult.value.connected ? worldResult.value : null);
    } else {
      setWorld(null);
    }
    if (worldsResult.status === "fulfilled") {
      setWorlds(worldsResult.value.worlds);
      setActivePeer(worldsResult.value.active_peer_id);
    } else {
      setWorlds([]);
      setActivePeer(null);
    }
  }, [onAgents]);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), 5_000);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    onAgents?.(agents.map((a) => a.displayName));
  }, [agents, onAgents]);

  async function create() {
    const name = draft.trim();
    if (!name || busy) return;
    setBusy("create");
    setNotice("");
    try {
      await createAgentIdentity(name);
      setDraft("");
      setNotice(`已创建 ${name}，身体还没生成`);
      await refresh();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function enter(agent: AgentIdentity) {
    if (!world || busy) return;
    setBusy(`enter:${agent.id}`);
    setNotice("");
    try {
      const entered = await enterAgentWorld(agent.id, world.world_key);
      setNotice(
        entered.session_error
          ? `身体已进入 ${world.display_name}，但 session 失败：${entered.session_error}`
          : `${agent.displayName} 已进入 ${world.display_name}`,
      );
      onRefresh();
      await refresh();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function connectWorld(nodeId: string) {
    if (busy) return;
    setBusy(`world:${nodeId}`);
    setNotice("");
    try {
      const result = await activateWorld(nodeId);
      setNotice(`已连接 ${result.world.display_name || result.peer_id}`);
      onRefresh();
      await refresh();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy("");
    }
  }

  async function exit(agent: AgentIdentity) {
    if (!world || busy) return;
    setBusy(`exit:${agent.id}`);
    setNotice("");
    try {
      await exitAgentWorld(agent.id, world.world_key);
      setNotice(`${agent.displayName} 已退出世界，存档保留`);
      onRefresh();
      await refresh();
    } catch (err) {
      setNotice(errorMessage(err));
    } finally {
      setBusy("");
    }
  }

  return (
    <>
    <section className="agent-panel">
      <section className="agent-section agent-section-buddies">
        <div className="agent-head">
          <span className="agent-heading">BUDDIES</span>
          <span className="agent-count">{agents.length}</span>
        </div>
        <div className="agent-hint">身份与人格 · 不属于任何世界</div>

        {agents.length === 0 ? (
          <div className="agent-empty">还没有 Buddy。创建只写身份，不生成身体。</div>
        ) : (
          <div className="agent-list">
            {agents.map((agent) => (
              <div className="agent-row" key={agent.id}>
                <button
                  className="agent-name agent-name-button"
                  title={`${agent.id} · 查看详情`}
                  onClick={() => setDetailAgent(agent)}
                >
                  {agent.displayName}
                </button>
                <span className="agent-actions">
                  <button
                    className="btn btn-mini btn-primary"
                    disabled={!world || busy !== ""}
                    onClick={() => void enter(agent)}
                  >
                    {busy === `enter:${agent.id}` ? "…" : "进入"}
                  </button>
                  <button
                    className="btn btn-mini btn-secondary"
                    disabled={!world || busy !== ""}
                    onClick={() => void exit(agent)}
                  >
                    {busy === `exit:${agent.id}` ? "…" : "退出"}
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        <div className="agent-create">
          <input
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void create();
            }}
            placeholder="新 Buddy 名字"
            maxLength={32}
          />
          <button
            className="btn btn-mini btn-secondary"
            disabled={!draft.trim() || busy !== ""}
            onClick={() => void create()}
          >
            {busy === "create" ? "…" : "创建"}
          </button>
        </div>
      </section>

      <section className="agent-section agent-section-worlds">
        <div className="agent-head">
          <span className="agent-heading">WORLDS</span>
          <span className="agent-count">{worlds.length || (world ? 1 : 0)}</span>
        </div>
        <div className="agent-hint">已发现的 Hand · 一次只连接一个</div>

        {world ? (
          <>
            <div className="agent-world-row" title={world.world_key}>
              <span className="dot dot-idle" />
              <span className="agent-world-name">{world.display_name}</span>
              <span className="agent-world-meta">
                {world.kind} · {world.online} online
              </span>
            </div>
            <div className="agent-world-key mono">
              {world.capabilities.length} caps · {world.persistence}
            </div>
          </>
        ) : (
          <div className="agent-empty">当前 Hand 没有连接世界。</div>
        )}

        {worlds.length > 0 ? (
          <div className="agent-world-list">
            <div className="agent-world-list-label">DISCOVERED</div>
            {worlds.map((candidate) => {
              const active = candidate.node_id === activePeer;
              const connecting = busy === `world:${candidate.node_id}`;
              return (
                <div className="agent-world-candidate" key={candidate.node_id}>
                  <span className={`dot dot-${active ? "idle" : "offline"}`} />
                  <span className="agent-world-candidate-name">
                    {candidate.node_id}
                  </span>
                  <span className="agent-world-candidate-endpoint mono">
                    {candidate.host}:{candidate.port}
                  </span>
                  <button
                    className="btn btn-mini btn-secondary"
                    disabled={active || busy !== ""}
                    onClick={() => void connectWorld(candidate.node_id)}
                  >
                    {connecting ? "…" : active ? "已连接" : "连接"}
                  </button>
                </div>
              );
            })}
          </div>
        ) : null}
      </section>

      {notice ? <div className="agent-notice">{notice}</div> : null}
    </section>
    {detailAgent ? (
      <BuddyDetail
        agent={detailAgent}
        world={world}
        busy={busy}
        onClose={() => setDetailAgent(null)}
        onEnter={enter}
        onExit={exit}
      />
    ) : null}
    </>
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
