import type { AppState, ChatState } from "../types.ts";
import type { Theme } from "../theme.ts";

interface Props {
  state: AppState;
  active?: ChatState;
  busy: boolean;
  theme: Theme;
  onToggleTheme: () => void;
  onRefresh: () => void;
  onKill: () => void;
}

export function TopBar({
  state,
  active,
  busy,
  theme,
  onToggleTheme,
  onRefresh,
  onKill,
}: Props) {
  const connection =
    state.connection === "open"
      ? state.health?.connected
        ? "body-online"
        : "runtime-online"
      : state.connection;
  const cacheHit =
    active && active.usage.input_tokens > 0
      ? (active.usage.cache_read_tokens / active.usage.input_tokens) * 100
      : undefined;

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
        <span
          className={`token-readout${cacheHit !== undefined && cacheHit >= 50 ? " cache-good" : ""}`}
          title="DeepSeek prefix cache hit rate = cache_read / input"
        >
          <span>CACHE</span>
          <b>{cacheHit === undefined ? "—" : `${cacheHit.toFixed(1)}%`}</b>
        </span>
        <button
          className="btn btn-secondary theme-toggle"
          onClick={onToggleTheme}
          aria-label={theme === "dark" ? "切换到亮色界面" : "切换到深色界面"}
          title={theme === "dark" ? "切换到亮色界面" : "切换到深色界面"}
        >
          <ThemeIcon theme={theme} />
          {theme === "dark" ? "亮色" : "深色"}
        </button>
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

function ThemeIcon({ theme }: { theme: Theme }) {
  return (
    <svg
      className="theme-icon"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
      shapeRendering="crispEdges"
    >
      {theme === "dark" ? (
        // Sun: eight rays around a square core — a daylight block.
        <path
          fill="currentColor"
          d="M6 1h4v2H6zM6 13h4v2H6zM1 6h2v4H1zM13 6h2v4h-2zM3 3h2v2H3zM11 3h2v2h-2zM3 11h2v2H3zM11 11h2v2h-2zM5 5h6v6H5z"
        />
      ) : (
        // Moon: a blocky crescent for the night setting.
        <path
          fill="currentColor"
          d="M9 1h4v2h2v3h1v4h-1v3h-2v2H9v-2h2v-1h1V9h1V7h-1V5h-1V3H9z"
        />
      )}
    </svg>
  );
}
