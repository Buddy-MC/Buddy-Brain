import { useEffect, useState, type ReactNode } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getSettings, saveSettings } from "../api.ts";
import type { RuntimeSettings, RuntimeSettingsPatch } from "../types.ts";
import type { Theme } from "../theme.ts";

type Tab = "general" | "model" | "runtime";

interface Props {
  onClose: () => void;
  onOnboarding: () => void;
  theme: Theme;
  onTheme: (theme: Theme) => void;
  reducedMotion: boolean;
  onReducedMotion: (value: boolean) => void;
}

interface Form {
  model: string;
  compact: string;
  keep: string;
  maxTool: string;
  planAhead: string;
}

const EMPTY_FORM: Form = {
  model: "",
  compact: "",
  keep: "",
  maxTool: "",
  planAhead: "",
};

export function SettingsPage({
  onClose,
  onOnboarding,
  theme,
  onTheme,
  reducedMotion,
  onReducedMotion,
}: Props) {
  const [tab, setTab] = useState<Tab>("general");
  const [settings, setSettings] = useState<RuntimeSettings | null>(null);
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  const [loading, setLoading] = useState(true);
  const [offline, setOffline] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [openingMod, setOpeningMod] = useState(false);
  const [modFolder, setModFolder] = useState("");
  const [modError, setModError] = useState("");

  useEffect(() => {
    const onKey = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError("");
    void getSettings()
      .then((next) => {
        if (cancelled) return;
        setSettings(next);
        setOffline(false);
        setForm(formOf(next));
      })
      .catch((err) => {
        if (cancelled) return;
        setOffline(true);
        setError(errorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  async function save() {
    if (saving) return;
    const patch: RuntimeSettingsPatch = {};
    const model = form.model.trim();
    if (!model) {
      setError("模型名不能为空");
      return;
    }
    patch.model = model;
    const numbers: Array<[
      keyof Form,
      Exclude<keyof RuntimeSettingsPatch, "model">,
      number,
      number,
    ]> = [
      ["compact", "compact_at_tokens", 1_000, 10_000_000],
      ["keep", "keep_recent_messages", 0, 1_000],
      ["maxTool", "max_tool_result_chars", 0, 1_000_000],
      ["planAhead", "plan_ahead_ms", 0, 600_000],
    ];
    for (const [key, apiKey, min, max] of numbers) {
      const n = Number(form[key]);
      if (!Number.isInteger(n) || n < min || n > max) {
        setError(`${labelOf(key)} 必须是 ${min}–${max} 的整数`);
        return;
      }
      patch[apiKey] = n;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const next = await saveSettings(patch);
      setSettings(next);
      setForm(formOf(next));
      setNotice(next.apply_note || "已保存");
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  }

  async function openModFolder() {
    if (openingMod) return;
    setOpeningMod(true);
    setModError("");
    try {
      const path = await invoke<string>("open_mod_folder");
      setModFolder(path);
    } catch (err) {
      setModError(errorMessage(err));
    } finally {
      setOpeningMod(false);
    }
  }

  function retry() {
    setLoading(true);
    setError("");
    void getSettings()
      .then((next) => {
        setSettings(next);
        setOffline(false);
        setForm(formOf(next));
      })
      .catch((err) => {
        setOffline(true);
        setError(errorMessage(err));
      })
      .finally(() => setLoading(false));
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
        className="settings-modal panel"
        role="dialog"
        aria-modal="true"
        aria-label="设置"
      >
        <header className="settings-head">
          <div>
            <div className="settings-kicker">BUDDY // CONTROL</div>
            <h2>设置</h2>
          </div>
          <button className="btn btn-secondary" onClick={onClose}>
            关闭
          </button>
        </header>

        <div className="settings-body">
          <nav className="settings-nav" aria-label="设置分类">
            <TabButton active={tab === "general"} onClick={() => setTab("general")}>
              General
            </TabButton>
            <TabButton active={tab === "model"} onClick={() => setTab("model")}>
              Model
            </TabButton>
            <TabButton active={tab === "runtime"} onClick={() => setTab("runtime")}>
              Runtime
            </TabButton>
          </nav>

          <div className="settings-content">
            {tab === "general" ? (
              <>
                <section className="settings-section">
                  <h3>外观</h3>
                  <p className="settings-copy">只影响这台电脑上的控制台。</p>
                  <div className="settings-field">
                    <div>
                      <div className="settings-label">主题</div>
                      <div className="settings-help">深色适合夜间游戏，亮色更像纸质控制台。</div>
                    </div>
                    <div className="settings-segmented">
                      <button
                        className={theme === "dark" ? "active" : ""}
                        onClick={() => onTheme("dark")}
                      >
                        深色
                      </button>
                      <button
                        className={theme === "light" ? "active" : ""}
                        onClick={() => onTheme("light")}
                      >
                        亮色
                      </button>
                    </div>
                  </div>
                  <div className="settings-field">
                    <div>
                      <div className="settings-label">减少动画</div>
                      <div className="settings-help">关闭扫描线、脉冲和过渡动画。</div>
                    </div>
                    <button
                      className={`settings-toggle${reducedMotion ? " on" : ""}`}
                      aria-pressed={reducedMotion}
                      onClick={() => onReducedMotion(!reducedMotion)}
                    >
                      <span />
                      {reducedMotion ? "开" : "关"}
                    </button>
                  </div>
                </section>

                <section className="settings-section">
                  <h3>新手指引</h3>
                  <p className="settings-copy">
                    重新查看 Brain/Hands、模组安装、模型配置和进入世界的说明。
                  </p>
                  <div className="settings-actions">
                    <button className="btn btn-secondary" onClick={onOnboarding}>
                      重新查看新手指引
                    </button>
                  </div>
                </section>

                <section className="settings-section">
                  <h3>模组与安装</h3>
                  <p className="settings-copy">
                    buddy-neoforge-1.21.1-0.1.0.jar 随安装包附带，但不会自动改你的 Minecraft 实例。
                  </p>
                  <div className="settings-field">
                    <div>
                      <div className="settings-label">打开模组文件夹</div>
                      <div className="settings-help">
                        把 buddy-neoforge-1.21.1-0.1.0.jar 复制到对应 NeoForge 实例的 mods 文件夹。
                      </div>
                    </div>
                    <button
                      className="btn btn-secondary"
                      onClick={() => void openModFolder()}
                      disabled={openingMod}
                    >
                      {openingMod ? "打开中…" : "打开"}
                    </button>
                  </div>
                  {modFolder ? (
                    <div className="settings-readonly settings-readonly-wide">
                      <Readonly label="当前路径" value={modFolder} />
                    </div>
                  ) : null}
                  {modError ? <div className="settings-error">{modError}</div> : null}
                </section>
              </>
            ) : null}

            {tab === "model" ? (
              <>
                {offline ? (
                  <div className="settings-offline">
                    <b>runtime 未连接</b>
                    <span>{error || "先启动 Brain，再读取模型设置。"}</span>
                    <button className="btn btn-secondary btn-mini" onClick={retry}>
                      重试
                    </button>
                  </div>
                ) : null}

                <section className="settings-section">
                  <h3>Provider</h3>
                  <p className="settings-copy">
                    这些是进程级配置；改动需要重启 Brain。
                  </p>
                  <div className="settings-readonly">
                    <Readonly label="Provider" value={settings?.provider.kind ?? "—"} />
                    <Readonly label="Base URL" value={settings?.provider.base_url ?? "—"} />
                    <Readonly
                      label="API Key"
                      value={
                        settings
                          ? settings.provider.api_key_configured
                            ? "已配置"
                            : "未配置"
                          : "—"
                      }
                    />
                    <Readonly
                      label="状态"
                      value={settings?.provider.ready ? "ready" : "not ready"}
                    />
                  </div>
                </section>

                <section className="settings-section">
                  <h3>模型与上下文</h3>
                  <p className="settings-copy">
                    保存后新建的 session 使用新值；当前 session 保持自己的快照。
                  </p>
                  <div className="settings-form">
                    <Field label="模型">
                      <input
                        value={form.model}
                        onChange={(e) => setForm({ ...form, model: e.target.value })}
                        placeholder="deepseek-flash"
                        maxLength={128}
                      />
                    </Field>
                    <Field label="压缩阈值 tokens">
                      <input
                        type="number"
                        min={1_000}
                        max={10_000_000}
                        step={1_000}
                        value={form.compact}
                        onChange={(e) => setForm({ ...form, compact: e.target.value })}
                      />
                    </Field>
                    <Field label="保留最近消息">
                      <input
                        type="number"
                        min={0}
                        max={1_000}
                        value={form.keep}
                        onChange={(e) => setForm({ ...form, keep: e.target.value })}
                      />
                    </Field>
                    <Field label="工具结果字符上限">
                      <input
                        type="number"
                        min={0}
                        max={1_000_000}
                        step={500}
                        value={form.maxTool}
                        onChange={(e) => setForm({ ...form, maxTool: e.target.value })}
                      />
                    </Field>
                    <Field label="长任务规划延迟 ms">
                      <input
                        type="number"
                        min={0}
                        max={600_000}
                        step={1_000}
                        value={form.planAhead}
                        onChange={(e) => setForm({ ...form, planAhead: e.target.value })}
                      />
                    </Field>
                  </div>
                  <div className="settings-actions">
                    <button
                      className="btn btn-primary"
                      onClick={() => void save()}
                      disabled={saving || offline || loading}
                    >
                      {saving ? "保存中…" : "保存模型设置"}
                    </button>
                    {notice ? <span className="settings-ok">{notice}</span> : null}
                    {error && !offline ? <span className="settings-error">{error}</span> : null}
                  </div>
                </section>
              </>
            ) : null}

            {tab === "runtime" ? (
              <section className="settings-section">
                <h3>Runtime</h3>
                <p className="settings-copy">
                  只读诊断。endpoint、端口和路径在启动时固定，改动需要重启 Brain。
                </p>
                {offline ? (
                  <div className="settings-offline">
                    <b>runtime 未连接</b>
                    <span>{error || "启动 Brain 后可读取运行参数。"}</span>
                    <button className="btn btn-secondary btn-mini" onClick={retry}>
                      重试
                    </button>
                  </div>
                ) : null}
                <div className="settings-readonly settings-readonly-wide">
                  <Readonly label="MSP endpoint" value={settings?.runtime.endpoint ?? "—"} />
                  <Readonly label="HTTP / SSE" value={settings ? `:${settings.runtime.port}` : "—"} />
                  <Readonly label="body id" value={settings?.runtime.body_id ?? "—"} />
                  <Readonly label="fake body" value={settings?.runtime.fake_body ? "yes" : "no"} />
                  <Readonly label="store root" value={settings?.runtime.store_root ?? "—"} />
                  <Readonly label="nodes dir" value={settings?.runtime.nodes_dir ?? "—"} />
                  <Readonly label="config" value={settings?.runtime.config_path ?? "—"} />
                </div>
              </section>
            ) : null}
          </div>
        </div>

        <footer className="settings-foot">
          <span>GENERAL 立即生效 · MODEL 新 session 生效</span>
          <span className="mono">v0.1.0</span>
        </footer>
      </section>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button className={`settings-tab${active ? " active" : ""}`} onClick={onClick}>
      {children}
    </button>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="settings-control">
      <span>{label}</span>
      {children}
    </label>
  );
}

function Readonly({ label, value }: { label: string; value: string }) {
  return (
    <div className="settings-readonly-row">
      <span>{label}</span>
      <b title={value}>{value}</b>
    </div>
  );
}

function formOf(s: RuntimeSettings): Form {
  return {
    model: s.provider.model,
    compact: String(s.runtime.compact_at_tokens),
    keep: String(s.runtime.keep_recent_messages),
    maxTool: String(s.runtime.max_tool_result_chars),
    planAhead: String(s.runtime.plan_ahead_ms),
  };
}

function labelOf(key: keyof Form): string {
  switch (key) {
    case "compact":
      return "压缩阈值";
    case "keep":
      return "保留最近消息";
    case "maxTool":
      return "工具结果字符上限";
    case "planAhead":
      return "长任务规划延迟";
    default:
      return key;
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
