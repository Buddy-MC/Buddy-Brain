import { useState } from "react";
import type { ReactNode } from "react";
import type { ChatState, LogLine } from "../types.ts";

interface Props {
  chat?: ChatState;
  globalEvents: LogLine[];
}

export function Dock({ chat, globalEvents }: Props) {
  const [tab, setTab] = useState<"tasks" | "events" | "msp">("tasks");
  const tasks = chat?.tasks ?? [];
  const events = chat?.events ?? [];
  const msp = globalEvents;

  return (
    <footer className="dock panel">
      <div className="dock-tabs" role="tablist" aria-label="底部抽屉">
        <Tab active={tab === "tasks"} onClick={() => setTab("tasks")}>
          TASKS <span>{tasks.length}</span>
        </Tab>
        <Tab active={tab === "events"} onClick={() => setTab("events")}>
          EVENTS <span>{events.length}</span>
        </Tab>
        <Tab active={tab === "msp"} onClick={() => setTab("msp")}>
          MSP <span>{msp.length}</span>
        </Tab>
      </div>

      <div className="dock-body">
        {tab === "tasks" ? (
          tasks.length === 0 ? (
            <div className="dock-empty">没有任务。身体任务会在这里逐条出现。</div>
          ) : (
            <div className="task-table">
              {tasks
                .slice()
                .reverse()
                .map((t) => (
                  <div className="task-row" key={t.task_id}>
                    <span className={`tag tag-${t.state}`}>{t.state}</span>
                    <span className="mono task-id">{t.task_id}</span>
                    <span className="task-tool">{t.tool ?? "—"}</span>
                    <span className="task-elapsed">
                      {typeof t.elapsed_ms === "number"
                        ? `${(t.elapsed_ms / 1000).toFixed(1)}s`
                        : "—"}
                    </span>
                    <span className="task-note">
                      {t.error ?? t.state_text ?? t.path ?? ""}
                    </span>
                  </div>
                ))}
            </div>
          )
        ) : (
          <div className="log">
            {(tab === "events" ? events : msp).length === 0 ? (
              <div className="dock-empty">还没有事件。</div>
            ) : (
              (tab === "events" ? events : msp)
                .slice()
                .reverse()
                .map((l) => (
                  <div className="log-line" key={l.id}>
                    <span className="log-time">{formatTime(l.at)}</span>
                    <span className={`log-kind kind-${l.kind}`}>{l.kind}</span>
                    <span className="log-text">{l.text}</span>
                  </div>
                ))
            )}
          </div>
        )}
      </div>
    </footer>
  );
}

function Tab({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      role="tab"
      aria-selected={active}
      className={`dock-tab${active ? " active" : ""}`}
      onClick={onClick}
    >
      {children}
    </button>
  );
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}
