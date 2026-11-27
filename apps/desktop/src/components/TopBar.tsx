import type { AppState, ChatState } from "../types.ts";

interface Props {
  state: AppState;
  active?: ChatState;
  busy: boolean;
  onRefresh: () => void;
  onKill: () => void;
}

export function TopBar({ state, active, busy, onRefresh, onKill }: Props) {
  const connection =
    state.connection === "open"
      ? state.health?.connected
        ? "body-online"
        : "runtime-online"
      : state.connection;

  return (
    <header className="topbar">
      <div className="brand">
        <span className="brand-mark" aria-hidden="true">
          <i />
          <i />
          <i />
          <i />
        </span>
        <div>
          <div className="brand-name">BUDDY</div>
          <div className="brand-sub">同伴控制台</div>
        </div>
      </div>

      <div className="top-meta">
        <span className={`badge badge-${connection}`}>
          <span className="dot" />
          {connection === "body-online"
            ? "身体在线"
            : connection === "runtime-online"
              ? "运行时在线 · 等待身体"
              : connection === "connecting"
                ? "连接中"
                : "运行时离线"}
        </span>
        <span className="meta-item">
          MSP <b>{state.health?.endpoint ?? "—"}</b>
        </span>
        <span className="meta-item">
          模型 <b>{state.health?.model ?? "—"}</b>
        </span>
        {state.health?.fake_body ? (
          <span className="badge badge-demo">DEMO BODY</span>
        ) : null}
        {state.health?.provider === "demo" ? (
          <span className="badge badge-demo">DEMO LLM</span>
        ) : null}
      </div>

      <div className="top-actions">
        <span className="token-readout" title="当前 session 累计 token">
          <span>TOKENS</span>
          <b>{active ? active.usage.total_tokens : 0}</b>
        </span>
        <button className="btn btn-secondary" onClick={onRefresh} disabled={busy}>
          刷新
        </button>
        <button className="btn btn-danger" onClick={onKill}>
          全部停止
        </button>
      </div>
    </header>
  );
}
