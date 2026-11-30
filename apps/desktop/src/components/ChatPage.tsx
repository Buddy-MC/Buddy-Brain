import { useEffect, useRef, useState } from "react";
import type { ChatState } from "../types.ts";

interface Props {
  chat?: ChatState;
  onSend: (text: string, mode: "append" | "interrupt" | "schedule") => void;
  onAbort: () => void;
}

const statusLabel: Record<string, string> = {
  idle: "空闲",
  thinking: "思考中",
  tool: "身体执行中",
  offline: "身体离线",
};

export function ChatPage({ chat, onSend, onAbort }: Props) {
  const [draft, setDraft] = useState("");
  const [mode, setMode] = useState<"append" | "interrupt" | "schedule">("append");
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setDraft("");
  }, [chat?.sessionId]);

  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chat?.messages.length, chat?.streaming, chat?.thinking]);

  if (!chat) {
    return (
      <main className="chat panel chat-empty">
        <div className="empty-grid" aria-hidden="true" />
        <div className="empty-card">
          <div className="empty-title">选择一个同伴</div>
          <p>
            左侧名册里点「连接」建立 session。每个 Buddy 有独立的 reason worker、
            transcript 和任务表。
          </p>
          <p className="muted">
            连接不会打断游戏；MSP 断线后 runtime 会自动重连并重新 claim。
          </p>
        </div>
      </main>
    );
  }

  const busy = chat.status === "thinking" || chat.status === "tool";

  return (
    <main className="chat panel">
      <div className="chat-head">
        <div>
          <div className="chat-title">{chat.name}</div>
          <div className="chat-sub">
            {chat.companionId}
            <span className="mono"> · {chat.sessionId}</span>
          </div>
        </div>
        <span className={`badge badge-status status-${chat.status}`}>
          <span className={`dot dot-${chat.status}`} />
          {statusLabel[chat.status] ?? chat.status}
        </span>
      </div>

      <div className="chat-scroll" ref={scroller}>
        {chat.messages.length === 0 && !chat.streaming ? (
          <div className="chat-hint">
            <p>说点什么，或者让它去挖方块。</p>
            <p className="muted">
              示例：挖 3 个方块 · 读取你的状态 · 把工作台挪到门口
            </p>
          </div>
        ) : null}

        {chat.thinking ? (
          <details className="thinking" open={chat.status === "thinking"}>
            <summary>
              THINKING <span>{chat.thinking.length} chars</span>
            </summary>
            <pre>{chat.thinking}</pre>
          </details>
        ) : null}

        {chat.messages.map((m) => (
          <div key={m.id} className={`msg msg-${m.role}${m.error ? " msg-error" : ""}`}>
            <span className="msg-prefix">
              {m.role === "owner"
                ? "OWNER"
                : m.role === "buddy"
                  ? "BUDDY"
                  : m.role === "tool"
                    ? "TOOL"
                    : "SYS"}
            </span>
            <div className="msg-body">
              <div className="msg-text">{m.text}</div>
              <div className="msg-time">{formatTime(m.at)}</div>
            </div>
          </div>
        ))}

        {chat.streaming ? (
          <div className="msg msg-buddy msg-streaming">
            <span className="msg-prefix">BUDDY</span>
            <div className="msg-body">
              <div className="msg-text">
                {chat.streaming}
                <span className="cursor">▌</span>
              </div>
            </div>
          </div>
        ) : null}
      </div>

      <div className="composer">
        <div className="composer-row">
          <textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={3}
            placeholder="输入指令… Enter 发送 / Shift+Enter 换行"
            spellCheck={false}
          />
          <div className="composer-side">
            <label className="select-wrap">
              <span>模式</span>
              <select
                value={mode}
                onChange={(e) =>
                  setMode(e.target.value as "append" | "interrupt" | "schedule")
                }
              >
                <option value="append">append</option>
                <option value="interrupt">interrupt</option>
                <option value="schedule">schedule</option>
              </select>
            </label>
            <button
              className="btn btn-primary"
              disabled={!draft.trim()}
              onClick={submit}
            >
              发送
            </button>
            <button
              className="btn btn-danger"
              disabled={!busy}
              onClick={onAbort}
              title="取消本轮 LLM 并取消在飞任务"
            >
              停止
            </button>
          </div>
        </div>
        <div className="composer-foot">
          <span>
            append：任务继续跑，新输入补充；interrupt：打断本轮推理；schedule：空闲才开新一轮
          </span>
          <span className="mono">
            {chat.usage.input_tokens} in / {chat.usage.output_tokens} out
          </span>
        </div>
      </div>
    </main>
  );

  function submit() {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    onSend(text, mode);
  }
}

function formatTime(ts: number): string {
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}
