import { useCallback, useEffect, useMemo, useState } from "react";
import { getWork, postWork, saveTeam } from "../api.ts";
import type {
  AgentCard,
  TeamMode,
  TeamPolicy,
  TeamSnapshot,
  WorkItem,
} from "../types.ts";

interface Props {
  onClose: () => void;
}

interface TeamForm {
  mode: TeamMode;
  leader: string;
  members: string;
  allowCross: boolean;
  wakeBudget: string;
}

const EMPTY_FORM: TeamForm = {
  mode: "leader",
  leader: "",
  members: "",
  allowCross: false,
  wakeBudget: "12",
};

const MODE_LABEL: Record<TeamMode, string> = {
  leader: "Leader 指挥",
  peer: "Peer 对等",
  hybrid: "Hybrid 混合",
};

export function TeamPage({ onClose }: Props) {
  const [snapshot, setSnapshot] = useState<TeamSnapshot | null>(null);
  const [form, setForm] = useState<TeamForm>(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [workTitle, setWorkTitle] = useState("");
  const [workBody, setWorkBody] = useState("");
  const [workAssignee, setWorkAssignee] = useState("");

  useEffect(() => {
    const onKey = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const apply = useCallback((next: TeamSnapshot) => {
    setSnapshot(next);
    setForm(formOf(next.team));
    setWorkAssignee((current) =>
      current && next.agents.some((a) => a.name === current) ? current : "",
    );
  }, []);

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true);
    if (!quiet) setError("");
    try {
      apply(await getWork());
    } catch (err) {
      if (!quiet) setError(errorMessage(err));
    } finally {
      if (!quiet) setLoading(false);
    }
  }, [apply]);

  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(true), 5_000);
    return () => clearInterval(timer);
  }, [load]);

  const agents = snapshot?.agents ?? [];
  const works = useMemo(
    () => [...(snapshot?.works ?? [])].sort((a, b) => b.updated_at - a.updated_at),
    [snapshot?.works],
  );
  const memberNames = useMemo(
    () => splitMembers(form.members),
    [form.members],
  );

  function setMember(name: string, on: boolean) {
    const next = new Set(memberNames);
    if (on) next.add(name);
    else next.delete(name);
    setForm((current) => ({ ...current, members: [...next].join(", ") }));
  }

  async function save() {
    if (saving) return;
    const leader = form.leader.trim();
    if (!leader) {
      setError("先选一个 Leader");
      return;
    }
    const wake = Number(form.wakeBudget);
    if (!Number.isInteger(wake) || wake < 0 || wake > 9999) {
      setError("唤醒预算必须是 0–9999 的整数");
      return;
    }
    const members = [...new Set([leader, ...memberNames])];
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const result = await saveTeam({
        mode: form.mode,
        leader,
        members,
        allow_member_to_member: form.allowCross,
        wake_budget_per_hour: wake,
      });
      setSnapshot((current) =>
        current ? { ...current, team: result.team } : current,
      );
      setForm(formOf(result.team));
      setNotice("队伍设置已保存");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function addWork() {
    if (posting) return;
    const title = workTitle.trim();
    if (!title) {
      setError("工作标题不能为空");
      return;
    }
    setPosting(true);
    setError("");
    setNotice("");
    try {
      await postWork({
        title,
        description: workBody.trim() || undefined,
        to: workAssignee || undefined,
      });
      setWorkTitle("");
      setWorkBody("");
      setWorkAssignee("");
      apply(await getWork());
      setNotice("工作已发布");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setPosting(false);
    }
  }

  return (
    <div
      className="settings-backdrop"
      role="presentation"
      onMouseDown={(evt) => {
        if (evt.target === evt.currentTarget) onClose();
      }}
    >
      <section
        className="settings-modal team-modal panel"
        role="dialog"
        aria-modal="true"
        aria-label="队伍与工作板"
      >
        <header className="settings-head">
          <div>
            <div className="settings-kicker">BUDDY // TEAM</div>
            <h2>队伍 / 工作板</h2>
          </div>
          <button className="btn btn-secondary" onClick={onClose}>
            关闭
          </button>
        </header>

        {error ? <div className="team-banner team-error">{error}</div> : null}
        {notice ? <div className="team-banner team-ok">{notice}</div> : null}

        <div className="team-body">
          <section className="team-pane">
            <div className="team-pane-head">
              <div>
                <h3>队伍</h3>
                <p className="settings-copy">
                  配置模式、Leader 与成员；保存后立刻作用于当前 runtime。
                </p>
              </div>
              <button
                className="btn btn-secondary btn-mini"
                onClick={() => void load()}
                disabled={loading}
              >
                {loading ? "读取…" : "刷新"}
              </button>
            </div>

            <div className="team-form">
              <label className="settings-control">
                <span>模式</span>
                <select
                  value={form.mode}
                  onChange={(e) =>
                    setForm({ ...form, mode: e.target.value as TeamMode })
                  }
                >
                  {(Object.keys(MODE_LABEL) as TeamMode[]).map((mode) => (
                    <option key={mode} value={mode}>
                      {MODE_LABEL[mode]}
                    </option>
                  ))}
                </select>
              </label>

              <label className="settings-control">
                <span>Leader</span>
                {agents.length > 0 ? (
                  <select
                    value={form.leader}
                    onChange={(e) => setForm({ ...form, leader: e.target.value })}
                  >
                    <option value="">选择 Leader</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.name}>
                        {agent.name}
                        {agent.online ? "" : "（离线）"}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    value={form.leader}
                    onChange={(e) => setForm({ ...form, leader: e.target.value })}
                    placeholder="输入 Agent 名"
                  />
                )}
              </label>

              <label className="settings-control team-wide">
                <span>成员</span>
                <input
                  value={form.members}
                  onChange={(e) => setForm({ ...form, members: e.target.value })}
                  placeholder="用逗号分隔；Leader 会自动加入"
                />
              </label>

              {agents.length > 0 ? (
                <div className="team-agents team-wide">
                  {agents.map((agent) => (
                    <MemberChip
                      key={agent.id}
                      agent={agent}
                      selected={memberNames.includes(agent.name)}
                      leader={agent.name === form.leader}
                      onToggle={(on) => setMember(agent.name, on)}
                    />
                  ))}
                </div>
              ) : (
                <p className="team-hint team-wide">
                  还没有已注册的 Agent；可以直接输入名字，或先连接 Buddy 后再刷新。
                </p>
              )}

              <label className="settings-control">
                <span>每小时唤醒预算</span>
                <input
                  value={form.wakeBudget}
                  onChange={(e) =>
                    setForm({ ...form, wakeBudget: e.target.value })
                  }
                  inputMode="numeric"
                />
              </label>

              <label className="team-toggle-row">
                <input
                  type="checkbox"
                  checked={form.allowCross}
                  onChange={(e) =>
                    setForm({ ...form, allowCross: e.target.checked })
                  }
                />
                <span>允许成员之间直接联系</span>
              </label>
            </div>

            <div className="settings-actions">
              <button className="btn" onClick={() => void save()} disabled={saving}>
                {saving ? "保存中…" : "保存队伍"}
              </button>
              <span className="team-hint">
                当前：{snapshot ? teamSummary(snapshot.team) : "读取中"}
              </span>
            </div>

            <div className="team-roster">
              {agents.length === 0 ? (
                <div className="muted small">没有在线 Agent 卡片。</div>
              ) : (
                agents.map((agent) => (
                  <div className="team-agent-row" key={agent.id}>
                    <span className={`dot dot-${agent.online ? "idle" : "offline"}`} />
                    <b>{agent.name}</b>
                    <span className="muted">{agent.role || "member"}</span>
                    {agent.is_leader ? <span className="tag tag-doing">LEADER</span> : null}
                    {agent.busy ? <span className="tag tag-tool">BUSY</span> : null}
                    <span className="team-agent-work">
                      {agent.current_work || agent.current_body_task || "空闲"}
                    </span>
                  </div>
                ))
              )}
            </div>
          </section>

          <section className="team-pane team-work-pane">
            <div className="team-pane-head">
              <div>
                <h3>工作板</h3>
                <p className="settings-copy">
                  Owner 发布工作；Agent 通过 work 工具认领和更新。这里显示当前快照。
                </p>
              </div>
              <span className="team-count">{works.length}</span>
            </div>
            <div className="team-scope" title={snapshot?.world_key ?? undefined}>
              世界：{snapshot?.world_key ? shortWorld(snapshot.world_key) : "未绑定"}
            </div>

            <div className="team-work-form">
              <input
                value={workTitle}
                onChange={(e) => setWorkTitle(e.target.value)}
                placeholder="新工作标题"
              />
              <textarea
                value={workBody}
                onChange={(e) => setWorkBody(e.target.value)}
                placeholder="说明、验收条件、坐标……（可选）"
                rows={3}
              />
              <div className="team-work-actions">
                {agents.length > 0 ? (
                  <select
                    value={workAssignee}
                    onChange={(e) => setWorkAssignee(e.target.value)}
                  >
                    <option value="">不指定 / 开放认领</option>
                    {agents.map((agent) => (
                      <option key={agent.id} value={agent.name}>
                        {agent.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <button
                  className="btn"
                  onClick={() => void addWork()}
                  disabled={posting}
                >
                  {posting ? "发布中…" : "发布工作"}
                </button>
              </div>
            </div>

            <div className="team-work-list">
              {works.length === 0 ? (
                <div className="muted small">还没有工作。</div>
              ) : (
                works.map((work) => (
                  <WorkRow
                    key={work.id}
                    work={work}
                    agentName={agentName(agents, work.assignee)}
                  />
                ))
              )}
            </div>
          </section>
        </div>

        <footer className="settings-foot">
          <span>OWNER CONTROL · TEAM / WORK</span>
          <span>{snapshot ? `${agents.length} agents · ${works.length} works` : "—"}</span>
        </footer>
      </section>
    </div>
  );
}

function MemberChip({
  agent,
  selected,
  leader,
  onToggle,
}: {
  agent: AgentCard;
  selected: boolean;
  leader: boolean;
  onToggle: (on: boolean) => void;
}) {
  return (
    <button
      type="button"
      className={`team-chip${selected ? " selected" : ""}${leader ? " leader" : ""}`}
      onClick={() => onToggle(!selected)}
      title={leader ? "当前 Leader" : agent.online ? "在线" : "离线"}
    >
      <span className={`dot dot-${agent.online ? "idle" : "offline"}`} />
      {agent.name}
    </button>
  );
}

function WorkRow({ work, agentName }: { work: WorkItem; agentName: string }) {
  return (
    <article className="team-work-row">
      <div className="team-work-head">
        <span className={`team-work-status status-${work.status}`}>{work.status}</span>
        <b>{work.title}</b>
        <span className="team-work-id mono">{work.id}</span>
      </div>
      {work.description ? (
        <p className="team-work-desc">{work.description}</p>
      ) : null}
      <div className="team-work-meta">
        <span>{work.allocation === "open" ? "开放认领" : work.allocation}</span>
        <span>指派：{work.assignee ? agentName : "—"}</span>
        <span>{formatTime(work.updated_at)}</span>
        {work.note ? <span className="team-work-note">{work.note}</span> : null}
      </div>
    </article>
  );
}

function formOf(team: TeamPolicy): TeamForm {
  return {
    mode: team.mode ?? "leader",
    leader: team.leader ?? "",
    members: (team.members ?? []).join(", "),
    allowCross: team.allow_member_to_member === true,
    wakeBudget: String(team.wake_budget_per_hour ?? 12),
  };
}

function splitMembers(value: string): string[] {
  return [...new Set(
    value
      .split(/[,，\n]/)
      .map((part) => part.trim())
      .filter(Boolean),
  )];
}

function teamSummary(team: TeamPolicy): string {
  return `${MODE_LABEL[team.mode] ?? team.mode} · ${team.leader || "无 Leader"} · ${team.members?.length ?? 0} 人`;
}

function agentName(agents: AgentCard[], id: string | null): string {
  if (!id) return "—";
  return agents.find((agent) => agent.id === id)?.name ?? id;
}

function shortWorld(worldKey: string): string {
  if (worldKey.length <= 30) return worldKey;
  return `${worldKey.slice(0, 18)}…${worldKey.slice(-8)}`;
}

function formatTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(
    d.getDate(),
  ).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(
    d.getMinutes(),
  ).padStart(2, "0")}`;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
