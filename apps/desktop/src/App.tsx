import { useCallback, useEffect, useReducer, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  abortSession,
  eventsUrl,
  getBuddies,
  getHealth,
  getHistory,
  getSessions,
  killAll,
  openSession,
  readBody,
  sendInput,
} from "./api.ts";
import { initialState, reducer } from "./state.ts";
import {
  applyTheme,
  initialTheme,
  persistTheme,
  toggleTheme,
  type Theme,
} from "./theme.ts";
import {
  applyReducedMotion,
  initialReducedMotion,
  persistReducedMotion,
} from "./motion.ts";
import type { WireEvent } from "./types.ts";
import { TopBar } from "./components/TopBar.tsx";
import { Roster } from "./components/Roster.tsx";
import { ChatPage } from "./components/ChatPage.tsx";
import { SidePanel } from "./components/SidePanel.tsx";
import { Dock } from "./components/Dock.tsx";
import { SettingsPage } from "./components/SettingsPage.tsx";
import { TeamPage } from "./components/TeamPage.tsx";
import { DaydreamPage } from "./components/DaydreamPage.tsx";
import { Onboarding } from "./components/Onboarding.tsx";

export function App() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [busy, setBusy] = useState<Set<string>>(new Set());
  const [reading, setReading] = useState(false);
  const [sseNonce, setSseNonce] = useState(0);
  const [theme, setTheme] = useState<Theme>(initialTheme);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [teamOpen, setTeamOpen] = useState(false);
  const [daydreamOpen, setDaydreamOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(initialReducedMotion);

  const chooseTheme = useCallback((next: Theme) => {
    applyTheme(next);
    persistTheme(next);
    setTheme(next);
  }, []);

  const switchTheme = useCallback(() => {
    chooseTheme(toggleTheme(theme));
  }, [chooseTheme, theme]);

  const chooseReducedMotion = useCallback((value: boolean) => {
    applyReducedMotion(value);
    persistReducedMotion(value);
    setReducedMotion(value);
  }, []);

  useEffect(() => {
    applyReducedMotion(reducedMotion);
  }, [reducedMotion]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let done = localStorage.getItem("buddy.onboarding.done") === "true";
      try {
        done = await invoke<boolean>("onboarding_state");
      } catch {
        // Browser preview / older build: localStorage is the fallback.
      }
      if (!cancelled && !done) setOnboardingOpen(true);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  async function finishOnboarding() {
    setOnboardingOpen(false);
    localStorage.setItem("buddy.onboarding.done", "true");
    try {
      await invoke("mark_onboarding", { done: true });
    } catch {
      // The browser preview has no Tauri command; localStorage still works.
    }
  }

  const refresh = useCallback(async (quiet = false): Promise<string[] | undefined> => {
    try {
      const [health, buddies, sessions] = await Promise.all([
        getHealth(),
        getBuddies(),
        getSessions(),
      ]);
      dispatch({ type: "health", health });
      dispatch({ type: "buddies", buddies });
      dispatch({ type: "sessions", sessions });
      dispatch({ type: "connection", value: "open" });
      return sessions.map((s) => s.session_id);
    } catch (err) {
      dispatch({ type: "connection", value: "closed" });
      if (!quiet) {
        dispatch({
          type: "toast",
          text: `runtime 未连接：${errorMessage(err)}`,
          kind: "error",
        });
      }
      return undefined;
    }
  }, []);

  const syncHistory = useCallback(async (sessionIds: string[]) => {
    await Promise.all(
      sessionIds.map(async (sid) => {
        try {
          const messages = await getHistory(sid);
          if (messages.length > 0) {
            dispatch({ type: "history", sessionId: sid, messages, force: true });
          }
        } catch {
          // A session may have been stopped between refresh and history.
        }
      }),
    );
  }, []);

  const refreshAll = useCallback(async () => {
    const ids = await refresh();
    if (ids && ids.length > 0) await syncHistory(ids);
  }, [refresh, syncHistory]);

  useEffect(() => {
    void refreshAll();
    const timer = setInterval(() => void refresh(true), 5000);
    return () => clearInterval(timer);
  }, [refresh, refreshAll]);

  useEffect(() => {
    const es = new EventSource(eventsUrl);
    es.onopen = () => {
      dispatch({ type: "connection", value: "open" });
      // Catch up after a runtime restart / SSE reconnect.
      void refreshAll();
    };
    es.onerror = () => dispatch({ type: "connection", value: "closed" });
    es.onmessage = (e) => {
      try {
        const evt = JSON.parse(e.data) as WireEvent;
        dispatch({ type: "event", evt });
        if (evt.type === "runtime.ready") void refreshAll();
      } catch {
        // A malformed frame must not kill the stream.
      }
    };
    return () => es.close();
  }, [sseNonce, refreshAll]);

  useEffect(() => {
    if (!state.toast) return;
    const id = state.toast.id;
    const timer = setTimeout(
      () => dispatch({ type: "clear-toast", id }),
      4500,
    );
    return () => clearTimeout(timer);
  }, [state.toast]);

  // EventSource normally reconnects itself, but WebView2 can get stuck after
  // the runtime process is replaced. Recreate it while the stream is closed.
  useEffect(() => {
    if (state.connection !== "closed") return;
    const timer = setTimeout(() => setSseNonce((n) => n + 1), 3000);
    return () => clearTimeout(timer);
  }, [state.connection, sseNonce]);

  const active = state.active ? state.sessions[state.active] : undefined;

  useEffect(() => {
    if (!state.active && state.order.length > 0) {
      dispatch({ type: "select", sessionId: state.order[0] });
    }
  }, [state.active, state.order]);

  useEffect(() => {
    const sid = state.active;
    const chat = sid ? state.sessions[sid] : undefined;
    if (!sid || !chat || chat.messages.length > 0) return;
    let cancelled = false;
    void getHistory(sid)
      .then((messages) => {
        if (!cancelled) {
          dispatch({ type: "history", sessionId: sid, messages });
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [state.active, active?.messages.length]);

  async function connect(companion: string) {
    setBusy((prev) => new Set(prev).add(companion));
    try {
      const session = await openSession(companion);
      await refresh(true);
      dispatch({ type: "select", sessionId: session.session_id });
    } catch (err) {
      dispatch({
        type: "toast",
        text: `连接失败：${errorMessage(err)}`,
        kind: "error",
      });
    } finally {
      setBusy((prev) => {
        const next = new Set(prev);
        next.delete(companion);
        return next;
      });
    }
  }

  async function send(
    text: string,
    mode: "append" | "interrupt" | "schedule",
  ) {
    if (!active) return;
    try {
      await sendInput(active.sessionId, text, mode);
      dispatch({ type: "input", sessionId: active.sessionId, text });
    } catch (err) {
      dispatch({
        type: "toast",
        text: `发送失败：${errorMessage(err)}`,
        kind: "error",
      });
    }
  }

  async function abort() {
    if (!active) return;
    try {
      await abortSession(active.sessionId);
    } catch (err) {
      dispatch({
        type: "toast",
        text: `停止失败：${errorMessage(err)}`,
        kind: "error",
      });
    }
  }

  async function readState() {
    if (!active) return;
    setReading(true);
    try {
      const text = await readBody(active.sessionId);
      dispatch({ type: "body", sessionId: active.sessionId, text });
    } catch (err) {
      dispatch({
        type: "toast",
        text: `读取身体失败：${errorMessage(err)}`,
        kind: "error",
      });
    } finally {
      setReading(false);
    }
  }

  async function kill() {
    if (!window.confirm("停止全部 session，并取消所有身体任务？")) return;
    try {
      await killAll();
      dispatch({ type: "reset-sessions" });
      await refresh(true);
      dispatch({ type: "toast", text: "已停止全部 session" });
    } catch (err) {
      dispatch({
        type: "toast",
        text: `停止失败：${errorMessage(err)}`,
        kind: "error",
      });
    }
  }

  return (
    <div className="app-shell">
      <TopBar
        state={state}
        active={active}
        busy={busy.size > 0}
        theme={theme}
        onToggleTheme={switchTheme}
        onTeam={() => setTeamOpen(true)}
        onSettings={() => setSettingsOpen(true)}
        onRefresh={() => {
          setSseNonce((n) => n + 1);
          void refreshAll();
        }}
        onKill={() => void kill()}
      />

      <div className="workspace">
        <Roster
          state={state}
          busy={busy}
          onSelect={(sessionId) => dispatch({ type: "select", sessionId })}
          onConnect={(companion) => void connect(companion)}
          onRefresh={() => void refreshAll()}
        />
        <ChatPage
          chat={active}
          onSend={(text, mode) => void send(text, mode)}
          onAbort={() => void abort()}
        />
        <SidePanel
          chat={active}
          health={state.health}
          reading={reading}
          onReadBody={() => void readState()}
          onDaydream={() => setDaydreamOpen(true)}
        />
      </div>

      <Dock chat={active} globalEvents={state.globalEvents} />

      {teamOpen ? <TeamPage onClose={() => setTeamOpen(false)} /> : null}

      {daydreamOpen ? (
        <DaydreamPage
          sessionId={active?.sessionId}
          name={active?.name}
          onClose={() => setDaydreamOpen(false)}
        />
      ) : null}

      {onboardingOpen ? (
        <Onboarding
          onClose={() => void finishOnboarding()}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      ) : null}

      {settingsOpen ? (
        <SettingsPage
          onClose={() => setSettingsOpen(false)}
          onOnboarding={() => {
            setSettingsOpen(false);
            setOnboardingOpen(true);
          }}
          theme={theme}
          onTheme={chooseTheme}
          reducedMotion={reducedMotion}
          onReducedMotion={chooseReducedMotion}
        />
      ) : null}

      {state.toast ? (
        <div className={`toast toast-${state.toast.kind}`} role="status">
          {state.toast.text}
        </div>
      ) : null}
    </div>
  );
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
