import { useCallback, useEffect, useState } from "react";
import { acceptDaydream, getDaydreams, rejectDaydream, runDaydream, setDaydreamEnabled } from "../api.ts";
import type { DaydreamIdea, DaydreamStatus } from "../types.ts";

interface Props {
  sessionId?: string;
  name?: string;
  onClose: () => void;
}

export function DaydreamPage({ sessionId, name, onClose }: Props) {
  const [entries, setEntries] = useState<DaydreamStatus[]>([]);
  const [ideas, setIdeas] = useState<DaydreamIdea[]>([]);
  const [running, setRunning] = useState(false);
  const [accepting, setAccepting] = useState("");
  const [rejecting, setRejecting] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    const onKey = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const load = useCallback(async (quiet = false) => {
    try {
      const next = await getDaydreams();
      setEntries(next);
      if (!quiet) setError("");
    } catch (err) {
      if (!quiet) setError(errorMessage(err));
    }
  }, []);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const current = entries.find((e) => e.session_id === sessionId);
  // "现在想一个" 只反映这一下按钮的结果;自动做梦/上次手动留下的想法在 pending 里。
  const shown: DaydreamIdea[] = ideas.length > 0 ? ideas : current?.pending ? [current.pending] : [];

  async function toggle() {
    if (!sessionId || !current) return;
    try {
      await setDaydreamEnabled(sessionId, !current.enabled);
      setNotice(current.enabled ? "白日梦已关闭" : "白日梦已开启");
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  async function accept(ideaId: string) {
    if (!sessionId || accepting) return;
    setAccepting(ideaId);
    setError("");
    setNotice("");
    try {
      await acceptDaydream(sessionId, ideaId);
      setIdeas((current) => current.filter((idea) => idea.id !== ideaId));
      setNotice("已交给主脑，它会结合当前状态决定怎么做");
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setAccepting("");
    }
  }

  async function discard(ideaId: string) {
    if (!sessionId || rejecting) return;
    setRejecting(ideaId);
    setError("");
    try {
      await rejectDaydream(sessionId, ideaId);
      setIdeas((current) => current.filter((idea) => idea.id !== ideaId));
      setNotice("已丢弃这条想法");
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRejecting("");
    }
  }

  async function run() {
    if (!sessionId || running) return;
    setRunning(true);
    setError("");
    setNotice("");
    try {
      const result = await runDaydream(sessionId);
      if (!result.ok) setError(result.error ?? "这次没有做梦");
      else setIdeas(result.ideas);
      await load(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="settings-backdrop" role="presentation" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <section className="settings-modal team-modal panel" role="dialog" aria-modal="true" aria-label="白日梦">
        <header className="settings-head">
          <div>
            <div className="settings-kicker">BUDDY // DAYDREAMS</div>
            <h2>白日梦</h2>
            <p className="settings-sub">空闲时主动想一想；批准后交给主脑执行，或者丢弃。</p>
          </div>
          <button className="btn btn-secondary" onClick={onClose}>关闭</button>
        </header>

        <div style={{ padding: "0 22px 22px", display: "grid", gap: 14 }}>
          <div className="panel" style={{ padding: 16 }}>
            <div className="settings-sub" style={{ marginBottom: 10 }}>
              AGENTS · {entries.map((e) => e.name).join("  ·  ") || "—"}
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", gap: 12, alignItems: "center", flexWrap: "wrap" }}>
              <div>
                <b>{name ?? sessionId ?? "未选择 Buddy"}</b>
                <div className="settings-sub">
                  {current ? `${current.enabled ? "已开启" : "已关闭"} · ${current.can_dream ? "可以做梦" : "现在不做梦"}` : "没有可用 session"}
                </div>
              </div>
              <div style={{ display: "flex", gap: 8 }}>
                <button className="btn btn-secondary" disabled={!current} onClick={() => void toggle()}>
                  {current?.enabled ? "关闭" : "开启"}
                </button>
                <button className="btn btn-secondary" disabled={!current || running} onClick={() => void run()}>
                  {running ? "想着…" : "现在想一个"}
                </button>
              </div>
            </div>
            {error ? <p className="settings-error">{error}</p> : null}
            {notice ? <p className="settings-sub">{notice}</p> : null}
          </div>

          {shown.length === 0 ? (
            <div className="dock-empty">还没有想法。开启后，空闲时它会自己冒出来。</div>
          ) : (
            <div style={{ display: "grid", gap: 10 }}>
              {shown.map((idea) => (
                <article key={idea.id} className="panel" style={{ padding: 14 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", gap: 10 }}>
                    <b>{idea.title}</b>
                    <span className={`tag tag-${idea.risk === "safe" ? "done" : "running"}`}>{idea.risk}</span>
                  </div>
                  <p style={{ margin: "6px 0" }}>{idea.why}</p>
                  <div className="settings-sub">证据：{idea.evidence.join("；")}</div>
                  <div className="settings-sub">草图：{idea.sketch || "—"}</div>
                  <div className="settings-sub">优先级 {idea.priority} · 人设契合 {idea.personaFit}</div>
                  <div style={{ marginTop: 10, display: "flex", gap: 8 }}>
                    <button className="btn btn-secondary" disabled={!!accepting || !!rejecting} onClick={() => void accept(idea.id)}>
                      {accepting === idea.id ? "交给主脑…" : "交给主脑"}
                    </button>
                    <button className="btn btn-danger" disabled={!!accepting || !!rejecting} onClick={() => void discard(idea.id)}>
                      {rejecting === idea.id ? "丢弃中…" : "丢弃"}
                    </button>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
