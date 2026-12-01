import { useState, type CSSProperties } from "react";
import type { AppState } from "../types.ts";
import { AgentPanel } from "./AgentPanel.tsx";

interface Props {
  state: AppState;
  busy: Set<string>;
  onSelect: (sessionId: string) => void;
  onConnect: (companion: string) => void;
  onRefresh: () => void;
}

const statusText: Record<string, string> = {
  idle: "空闲",
  thinking: "思考中",
  tool: "执行中",
  offline: "离线",
};

export function Roster({ state, busy, onSelect, onConnect, onRefresh }: Props) {
  const [agentNames, setAgentNames] = useState<string[]>([]);

  return (
    <aside className="roster panel">
      <div className="panel-head">
        <span>同伴名册</span>
        <span className="panel-count">{agentNames.length} buddies · {state.order.length} sessions</span>
      </div>

      <div className="roster-scroll">
        <AgentPanel onRefresh={onRefresh} onAgents={setAgentNames} />

        <div className="roster-list">
        {state.order.map((sid) => {
          const chat = state.sessions[sid];
          if (!chat) return null;
          const active = state.active === sid;
          const current = chat.tasks.find(
            (t) => t.state === "running" || t.state === "started" || t.state === "stalled",
          );
          return (
            <button
              key={sid}
              className={`roster-row${active ? " active" : ""}`}
              onClick={() => onSelect(sid)}
            >
              <Avatar name={chat.name} id={chat.companionId} />
              <span className="roster-main">
                <span className="roster-name">
                  {chat.name}
                  {chat.unread > 0 ? (
                    <span className="unread">{chat.unread}</span>
                  ) : null}
                </span>
                <span className="roster-sub">
                  <span className={`dot dot-${chat.status}`} />
                  {statusText[chat.status] ?? chat.status}
                  {current ? ` · ${current.task_id}` : ""}
                </span>
              </span>
            </button>
          );
        })}

        {state.order.length === 0 ? (
          <div className="roster-empty">
            {state.connection === "open"
              ? agentNames.length > 0
                ? "没有在线 session。在 BUDDIES 里选一个进入世界。"
                : "还没有 Buddy。先在 BUDDIES 里创建一个。"
              : "等待 runtime 启动…"}
          </div>
        ) : null}
        </div>
      </div>

      <div className="roster-foot">
        <span>SESSION</span>
        <b>{state.health?.body_id ?? "—"}</b>
      </div>
    </aside>
  );
}

function Avatar({
  name,
  id,
  dim = false,
}: {
  name: string;
  id: string;
  dim?: boolean;
}) {
  const hue = [...id].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);
  return (
    <span
      className={`avatar${dim ? " dim" : ""}`}
      style={{ "--avatar-hue": `${hue}` } as CSSProperties}
      aria-hidden="true"
    >
      {name.slice(0, 2).toUpperCase()}
    </span>
  );
}
