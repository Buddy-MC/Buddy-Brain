import type { ChatState, Health, PlanItem } from "../types.ts";

interface Props {
  chat?: ChatState;
  health?: Health;
  reading: boolean;
  onReadBody: () => void;
  onDaydream: () => void;
}

export function SidePanel({ chat, health, reading, onReadBody, onDaydream }: Props) {
  const cachePct =
    chat && chat.usage.input_tokens > 0
      ? (chat.usage.cache_read_tokens / chat.usage.input_tokens) * 100
      : undefined;

  if (!chat) {
    return (
      <aside className="side panel">
        <div className="panel-head">
          <span>身体</span>
        </div>
        <section className="side-block">
          <div className="side-title">
            白日梦
            <button className="btn btn-mini btn-secondary" onClick={onDaydream}>卡片</button>
          </div>
          <div className="side-empty">先选一个 session；每个 Agent 一个分数。</div>
        </section>
      </aside>
    );
  }

  return (
    <aside className="side panel">
      <div className="panel-head">
        <span>身体</span>
        <span className={`dot dot-${chat.status}`} />
      </div>

      <section className="side-block">
        <div className="kv">
          <span>COMPANION</span>
          <b className="mono">{chat.companionId}</b>
        </div>
        <div className="kv">
          <span>MSP</span>
          <b className="mono">{health?.endpoint ?? "—"}</b>
        </div>
        <div className="kv">
          <span>PROVIDER</span>
          <b>
            {health?.provider ?? "—"} / {health?.model ?? "—"}
          </b>
        </div>
      </section>

      <section className="side-block">
        <div className="side-title">
          状态
          <button
            className="btn btn-mini btn-secondary"
            onClick={onReadBody}
            disabled={reading}
          >
            {reading ? "读取…" : "刷新"}
          </button>
        </div>
        <pre className="body-state">
          {chat.bodyText || "还没读取。点「刷新」调用 buddy_state。"}
        </pre>
      </section>

      <section className="side-block">
        <div className="side-title">
          白日梦
          <button className="btn btn-mini btn-secondary" onClick={onDaydream}>卡片</button>
        </div>
        <div className="muted small">每个 Agent 一个分数；卡片里可批准或丢弃。</div>
      </section>

      <section className="side-block">
        <div className="side-title">Token</div>
        <div className="token-grid">
          <span>IN</span>
          <b>{chat.usage.input_tokens}</b>
          <span>OUT</span>
          <b>{chat.usage.output_tokens}</b>
          <span>TOTAL</span>
          <b>{chat.usage.total_tokens}</b>
          <span>CACHE HIT</span>
          <b>{cachePct === undefined ? "—" : `${cachePct.toFixed(1)}%`}</b>
          <span>CACHE READ</span>
          <b>{chat.usage.cache_read_tokens}</b>
        </div>
      </section>

      <section className="side-block">
        <div className="side-title">计划</div>
        {chat.plan.length === 0 ? (
          <div className="muted small">还没有 todo。</div>
        ) : (
          <ul className="plan">
            {chat.plan.map((item, i) => (
              <PlanRow key={`${i}-${item.text}`} item={item} />
            ))}
          </ul>
        )}
      </section>

      <section className="side-block">
        <div className="side-title">最近任务</div>
        {chat.tasks.length === 0 ? (
          <div className="muted small">没有任务。</div>
        ) : (
          <ul className="mini-tasks">
            {chat.tasks.slice(-5).reverse().map((t) => (
              <li key={t.task_id}>
                <span className={`tag tag-${t.state}`}>{t.state}</span>
                <span className="mono">{t.task_id}</span>
                <span className="muted">{t.tool ?? ""}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="side-block grow">
        <div className="side-title">记忆索引</div>
        {chat.memory.length === 0 ? (
          <div className="muted small">还没有记忆。</div>
        ) : (
          <ul className="memory">
            {chat.memory.map((line, i) => (
              <li key={`${i}-${line}`}>{line}</li>
            ))}
          </ul>
        )}
      </section>

      <section className="side-block grow">
        <div className="side-title">经验索引</div>
        {chat.experience.length === 0 ? (
          <div className="muted small">还没有经验。</div>
        ) : (
          <ul className="memory">
            {chat.experience.map((line, i) => (
              <li key={`${i}-${line}`}>{line}</li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}

function PlanRow({ item }: { item: PlanItem }) {
  const mark =
    item.status === "done"
      ? "x"
      : item.status === "doing"
        ? ">"
        : item.status === "skipped"
          ? "-"
          : " ";
  return (
    <li className={`plan-${item.status}`}>
      <span className="plan-mark">[{mark}]</span>
      <span>{item.text}</span>
    </li>
  );
}
