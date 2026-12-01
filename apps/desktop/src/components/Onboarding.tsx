import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";

interface Props {
  onClose: () => void;
  onOpenSettings: () => void;
}

const STEPS = [
  {
    kicker: "01 / WELCOME",
    title: "Buddy 是 Brain + Hands",
    body: "Brain 负责想、记、规划；Hands 负责进入世界，看、点、走、做。你看到的是控制台，不是游戏客户端。",
  },
  {
    kicker: "02 / MOD",
    title: "把 Buddy 模组放进实例",
    body: "安装包自带模组，但不会自动改你的 Minecraft。打开文件夹，把 buddy-neoforge-1.21.1-0.1.0.jar 复制到对应 NeoForge 实例的 mods 目录。",
  },
  {
    kicker: "03 / MODEL",
    title: "配置模型",
    body: "Brain 需要一个模型提供商。API Key 在设置里配置；新手指引不会让你在这里输入密钥。",
  },
  {
    kicker: "04 / WORLD",
    title: "进入世界",
    body: "启动 Minecraft，进入世界，在 BUDDIES 里点「进入」。想直接看 Buddy 视角，默认按 M；Shift+M 回到自己。",
  },
];

export function Onboarding({ onClose, onOpenSettings }: Props) {
  const [step, setStep] = useState(0);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState("");

  const current = STEPS[step];
  const last = step === STEPS.length - 1;

  async function openModFolder() {
    if (opening) return;
    setOpening(true);
    setError("");
    try {
      await invoke<string>("open_mod_folder");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setOpening(false);
    }
  }

  return (
    <div className="settings-backdrop" role="presentation">
      <section
        className="onboarding-modal panel"
        role="dialog"
        aria-modal="true"
        aria-label="新手指引"
      >
        <header className="onboarding-head">
          <div>
            <div className="settings-kicker">{current.kicker}</div>
            <h2>{current.title}</h2>
          </div>
          <button className="btn btn-secondary btn-mini" onClick={onClose}>
            跳过
          </button>
        </header>

        <div className="onboarding-body">
          <p>{current.body}</p>

          {step === 0 ? (
            <div className="onboarding-diagram">
              <div><b>BRAIN</b><span>身份 · 记忆 · 计划 · 模型</span></div>
              <i>→</i>
              <div><b>HANDS</b><span>世界 · 身体 · GUI · 动作</span></div>
            </div>
          ) : null}

          {step === 1 ? (
            <div className="onboarding-action">
              <button
                className="btn btn-secondary"
                onClick={() => void openModFolder()}
                disabled={opening}
              >
                {opening ? "打开中…" : "打开模组文件夹"}
              </button>
              {error ? <span className="settings-error">{error}</span> : null}
            </div>
          ) : null}

          {step === 2 ? (
            <div className="onboarding-action">
              <button
                className="btn btn-secondary"
                onClick={() => {
                  onOpenSettings();
                  onClose();
                }}
              >
                去设置配置模型
              </button>
            </div>
          ) : null}
        </div>

        <footer className="onboarding-foot">
          <div className="onboarding-dots" aria-label={`第 ${step + 1} 步，共 ${STEPS.length} 步`}>
            {STEPS.map((_, i) => (
              <span key={i} className={i === step ? "active" : ""} />
            ))}
          </div>
          <div className="onboarding-actions">
            {step > 0 ? (
              <button className="btn btn-secondary" onClick={() => setStep(step - 1)}>
                上一步
              </button>
            ) : null}
            <button className="btn" onClick={() => (last ? onClose() : setStep(step + 1))}>
              {last ? "完成" : "下一步"}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
