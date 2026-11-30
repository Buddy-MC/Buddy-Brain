import { useCallback, useEffect, useState } from "react";
import { getAgentDetail } from "../api.ts";
import type { AgentDetail, AgentIdentity, AgentWorld } from "../types.ts";

interface Props {
  agent: AgentIdentity;
  world: AgentWorld | null;
  busy: string;
  onClose: () => void;
  onEnter: (agent: AgentIdentity) => Promise<void>;
  onExit: (agent: AgentIdentity) => Promise<void>;
}

export function BuddyDetail({
  agent,
  world,
  busy,
  onClose,
  onEnter,
  onExit,
}: Props) {
  const [detail, setDetail] = useState<AgentDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setDetail(await getAgentDetail(agent.id));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [agent.id]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onKey = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function act(fn: (agent: AgentIdentity) => Promise<void>) {
    await fn(agent);
    await load();
  }

  const session = detail?.session ?? null;
  const busyThis = busy.endsWith(agent.id);
  const canEnter = Boolean(world) && !busy && !session;
  const canExit = Boolean(world) && !busy && Boolean(session);

  return (
    <div
      className="settings-backdrop"
      role="presentation"
      onMouseDown={(evt) => {
        if (evt.target === evt.currentTarget) onClose();
      }}
    >
      <section
        className="buddy-detail panel"
        role="dialog"
        aria-modal="true"
        aria-label={`${agent.displayName} 详情`}
      >
        <header className="buddy-detail-head">
          <div>
            <div className="settings-kicker">BUDDY // PROFILE</div>
            <h2>{agent.displayName}</h2>
            <div className="buddy-detail-id mono">{agent.id}</div>
          </div>
          <div className="buddy-detail-head-actions">
            <span className={`buddy-state${session ? " online" : ""}`}>
              <span className="dot" />
              {session ? "在线" : "离线"}
            </span>
            <button className="btn btn-secondary" onClick={onClose}>
              关闭
            </button>
          </div>
        </header>

        <div className="buddy-detail-body">
          {loading ? <div className="buddy-detail-empty">读取中…</div> : null}
          {error ? <div className="settings-error">{error}</div> : null}
          {!loading && !error && detail ? (
            <>
              <div className="buddy-actions">
                <button
                  className="btn btn-primary"
                  disabled={!canEnter}
                  onClick={() => void act(onEnter)}
                >
                  {busyThis ? "…" : session ? "已进入" : "进入世界"}
                </button>
                <button
                  className="btn btn-secondary"
                  disabled={!canExit}
                  onClick={() => void act(onExit)}
                >
                  {busyThis ? "…" : "退出世界"}
                </button>
                {!world ? (
                  <span className="buddy-action-note">当前 Hand 没有连接世界</span>
                ) : null}
              </div>

              <div className="buddy-detail-grid">
                <section className="buddy-detail-section">
                  <h3>身份</h3>
                  <div className="buddy-kv">
                    <span>显示名</span>
                    <b>{detail.agent.displayName}</b>
                  </div>
                  <div className="buddy-kv">
                    <span>Created</span>
                    <b>{formatTime(detail.agent.createdAt)}</b>
                  </div>
                  <div className="buddy-kv">
                    <span>Worlds</span>
                    <b>{detail.bindings.length}</b>
                  </div>
                </section>

                <section className="buddy-detail-section">
                  <h3>Session</h3>
                  {session ? (
                    <>
                      <div className="buddy-kv">
                        <span>Session</span>
                        <b className="mono">{session.session_id}</b>
                      </div>
                      <div className="buddy-kv">
                        <span>Reason</span>
                        <b className="mono">{session.reason_id}</b>
                      </div>
                      <div className="buddy-kv">
                        <span>World</span>
                        <b className="mono" title={session.world_key ?? ""}>
                          {session.world_key ?? "—"}
                        </b>
                      </div>
                      <div className="buddy-kv">
                        <span>Tokens</span>
                        <b>{session.usage.total_tokens}</b>
                      </div>
                      <div className="buddy-kv">
                        <span>Plan</span>
                        <b>{session.plan?.length ?? 0} items</b>
                      </div>
                    </>
                  ) : (
                    <div className="buddy-detail-empty">
                      还没有 session。进入世界后才会建立。
                    </div>
                  )}
                </section>
              </div>

              <section className="buddy-detail-section">
                <h3>World bindings</h3>
                {detail.bindings.length === 0 ? (
                  <div className="buddy-detail-empty">还没有绑定任何世界。</div>
                ) : (
                  <div className="buddy-bindings">
                    {detail.bindings.map((binding) => (
                      <div className="buddy-binding" key={`${binding.agentId}:${binding.worldKey}`}>
                        <div className="buddy-binding-main">
                          <b>{binding.displayName || binding.worldKey}</b>
                          <span className="mono">{binding.worldKey}</span>
                        </div>
                        <div className="buddy-binding-meta">
                          <span>{binding.kind || "unknown"}</span>
                          <span className="mono">{binding.bodyUuid}</span>
                          <span>{binding.lastSeen ? formatTime(binding.lastSeen) : "—"}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              <section className="buddy-detail-section">
                <h3>Persona</h3>
                {detail.persona.trim() ? (
                  <pre className="buddy-persona">{detail.persona}</pre>
                ) : (
                  <div className="buddy-detail-empty">还没有 persona.md。</div>
                )}
              </section>

              <section className="buddy-detail-section">
                <h3>Memory / experience</h3>
                <div className="buddy-memory-grid">
                  <div>
                    <div className="buddy-mini-head">MEMORY</div>
                    <pre className="buddy-persona">
                      {session?.memory_index?.trim() || "当前 session 没有 memory index。"}
                    </pre>
                  </div>
                  <div>
                    <div className="buddy-mini-head">EXPERIENCE</div>
                    <pre className="buddy-persona">
                      {session?.experience_index?.trim() || "当前 session 没有 experience index。"}
                    </pre>
                  </div>
                </div>
              </section>
            </>
          ) : null}
        </div>

        <footer className="settings-foot">
          <span>BUDDIES 详情 · 生命周期操作会刷新 session</span>
          <span className="mono">{agent.id}</span>
        </footer>
      </section>
    </div>
  );
}

function formatTime(value: number): string {
  return new Date(value).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
