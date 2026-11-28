import type {
  AppState,
  BuddyInfo,
  ChatMessage,
  ChatState,
  Health,
  LogLine,
  PlanItem,
  SessionInfo,
  TaskView,
  Usage,
  WireEvent,
} from "./types.ts";

export type Action =
  | { type: "health"; health: Health }
  | { type: "buddies"; buddies: BuddyInfo[] }
  | { type: "sessions"; sessions: SessionInfo[] }
  | { type: "connection"; value: AppState["connection"] }
  | { type: "select"; sessionId: string }
  | { type: "event"; evt: WireEvent }
  | { type: "input"; sessionId: string; text: string }
  | {
      type: "history";
      sessionId: string;
      messages: ChatMessage[];
      force?: boolean;
    }
  | { type: "body"; sessionId: string; text: string }
  | { type: "toast"; text: string; kind?: "info" | "error" }
  | { type: "clear-toast"; id: string }
  | { type: "reset-sessions" };

export const initialState: AppState = {
  buddies: [],
  sessions: {},
  order: [],
  connection: "connecting",
  reasonToSession: {},
  globalEvents: [],
};

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case "health":
      return {
        ...state,
        health: action.health,
        connection:
          state.connection === "closed" ? "closed" : state.connection,
      };
    case "buddies":
      return { ...state, buddies: action.buddies };
    case "sessions":
      return mergeSessions(state, action.sessions);
    case "connection":
      return { ...state, connection: action.value };
    case "select":
      return selectSession(state, action.sessionId);
    case "event":
      return applyEvent(state, action.evt);
    case "input": {
      const chat = state.sessions[action.sessionId];
      if (!chat) return state;
      const next = {
        ...chat,
        messages: [
          ...chat.messages,
          message("owner", action.text),
        ],
        unread: 0,
      };
      return putChat(state, next);
    }
    case "history": {
      const chat = state.sessions[action.sessionId];
      if (!chat || action.messages.length === 0) return state;
      if (!action.force && chat.messages.length > 0) return state;
      return putChat(state, {
        ...chat,
        messages: action.messages,
        unread: action.force ? 0 : chat.unread,
      });
    }
    case "body": {
      const chat = state.sessions[action.sessionId];
      if (!chat) return state;
      return putChat(state, { ...chat, bodyText: action.text });
    }
    case "toast":
      return {
        ...state,
        toast: {
          id: `${Date.now()}-${Math.random()}`,
          text: action.text,
          kind: action.kind ?? "info",
        },
      };
    case "clear-toast":
      return state.toast?.id === action.id ? { ...state, toast: undefined } : state;
    case "reset-sessions":
      return {
        ...state,
        sessions: {},
        order: [],
        active: undefined,
        reasonToSession: {},
      };
    default:
      return state;
  }
}

function mergeSessions(state: AppState, infos: SessionInfo[]): AppState {
  const sessions: Record<string, ChatState> = {};
  const order: string[] = [];
  const reasonToSession: Record<string, string> = {};
  for (const info of infos) {
    const prev = state.sessions[info.session_id];
    const chat: ChatState = prev
      ? {
          ...prev,
          name: info.name || prev.name,
          companionId: info.companion_id,
          // The runtime map is authoritative: a new session legitimately
          // starts at zero, so do not max() against stale local counters.
          usage: info.usage,
          plan: info.plan ? parsePlan(info.plan) : prev.plan,
          memory:
            info.memory_index !== undefined
              ? parseMemory(info.memory_index)
              : prev.memory,
          experience:
            info.experience_index !== undefined
              ? parseExperience(info.experience_index)
              : prev.experience,
        }
      : newChat(
          info.session_id,
          info.companion_id,
          info.name || shortId(info.companion_id),
          info.usage,
          info.plan ?? [],
          info.memory_index ?? "",
          info.experience_index ?? "",
        );
    sessions[info.session_id] = chat;
    order.push(info.session_id);
    reasonToSession[info.reason_id] = info.session_id;
  }
  const active =
    state.active && sessions[state.active] ? state.active : order[0];
  return { ...state, sessions, order, reasonToSession, active };
}

function selectSession(state: AppState, sessionId: string): AppState {
  const chat = state.sessions[sessionId];
  if (!chat) return state;
  return {
    ...state,
    active: sessionId,
    sessions: {
      ...state.sessions,
      [sessionId]: { ...chat, unread: 0 },
    },
  };
}

function applyEvent(state: AppState, evt: WireEvent): AppState {
  if (evt.type === "runtime.ready") {
    return { ...state, health: evt.payload as unknown as Health };
  }

  const payload = evt.payload ?? {};
  const fromPayload =
    typeof payload.session_id === "string" ? payload.session_id : undefined;
  const sessionId = fromPayload ?? state.reasonToSession[evt.source];
  if (!sessionId) return withGlobalEvent(state, evt);

  const next = ensureChat(state, sessionId, payload);
  const chat = next.sessions[sessionId];
  if (!chat) return state;

  const unread = (delta: number) =>
    sessionId === next.active ? 0 : Math.max(0, chat.unread + delta);

  switch (evt.type) {
    case "reason.start": {
      return putChat(next, {
        ...chat,
        status: "thinking",
        streaming: "",
        thinking: "",
        responseSeen: false,
        unread: 0,
      });
    }
    case "reason.text_delta": {
      const text = str(payload.text);
      if (!text) return next;
      return putChat(next, {
        ...chat,
        status: "thinking",
        streaming: chat.streaming + text,
      });
    }
    case "reason.thinking_delta": {
      const text = str(payload.text);
      if (!text) return next;
      return putChat(next, {
        ...chat,
        status: "thinking",
        thinking: chat.thinking + text,
      });
    }
    case "reason.response": {
      const text = contentText(payload.content);
      const messages =
        text.length > 0
          ? [...chat.messages, message("buddy", text, false)]
          : chat.messages;
      return putChat(next, {
        ...chat,
        messages,
        streaming: "",
        responseSeen: true,
        status: payload.stop_reason === "tool_calls" ? "tool" : "idle",
        unread: unread(text ? 1 : 0),
      });
    }
    case "reason.end": {
      const messages =
        !chat.responseSeen && chat.streaming.trim()
          ? [...chat.messages, message("buddy", chat.streaming, false)]
          : chat.messages;
      return putChat(next, {
        ...chat,
        messages,
        streaming: "",
        thinking: "",
        responseSeen: false,
        status: payload.stop_reason === "tool_calls" ? "tool" : "idle",
      });
    }
    case "reason.interrupted": {
      return putChat(next, {
        ...chat,
        streaming: "",
        thinking: "",
        responseSeen: false,
        status: "idle",
        messages: [
          ...chat.messages,
          message(
            "system",
            `推理被打断（${str(payload.reason) || "unknown"}）`,
            true,
          ),
        ],
        events: log(chat.events, "reason", "interrupted"),
      });
    }
    case "reason.usage": {
      return putChat(next, {
        ...chat,
        usage: addUsage(chat.usage, payload),
      });
    }
    case "ui.task": {
      const task = taskFrom(payload);
      if (!task) return next;
      const existed = chat.tasks.some((t) => t.task_id === task.task_id);
      const tasks = upsertTask(chat.tasks, task);
      const terminal =
        task.state === "done" ||
        task.state === "failed" ||
        task.state === "cancelled" ||
        task.state === "lost";
      const started =
        !existed &&
        task.path === "buddy.task" &&
        (task.state === "started" || task.state === "running");
      const status: ChatState["status"] =
        terminal && chat.status === "tool" ? "idle" : "tool";
      const messages = started
        ? [
            ...chat.messages,
            message("tool", `${task.tool ?? "tool"} · ${task.task_id} 开始执行`),
          ]
        : chat.messages;
      return putChat(next, {
        ...chat,
        tasks,
        messages,
        status,
        unread: unread(terminal ? 1 : 0),
        events: log(
          chat.events,
          "task",
          `${task.task_id} ${task.tool ?? ""} ${task.state}${
            task.error ? ` · ${task.error}` : ""
          }`,
        ),
      });
    }
    case "ui.plan": {
      return putChat(next, {
        ...chat,
        plan: parsePlan(payload.items),
      });
    }
    case "ui.memory": {
      return putChat(next, {
        ...chat,
        memory: parseMemory(str(payload.index)),
      });
    }
    case "ui.experience": {
      return putChat(next, {
        ...chat,
        experience: parseExperience(str(payload.index)),
      });
    }
    case "ui.event": {
      const kind = str(payload.kind) || str(payload.type);
      const shown =
        kind === "owner_query" || kind === "owner_stop"
          ? displayChatText(str(payload.text))
          : "";
      const messages = shown
        ? [...chat.messages, message("owner", shown, false)]
        : chat.messages;
      return putChat(next, {
        ...chat,
        messages,
        events: log(
          chat.events,
          "game",
          [kind, displayChatText(str(payload.text))].filter(Boolean).join(": "),
        ),
      });
    }
    case "ui.consent": {
      const doing = str(payload.doing);
      return putChat(next, {
        ...chat,
        messages: [
          ...chat.messages,
          message(
            "system",
            `游戏内征询：${doing || "Buddy 请求确认"} · 请在游戏内回答`,
            false,
          ),
        ],
        events: log(chat.events, "consent", doing || "consent"),
      });
    }
    case "body.connected": {
      return putChat(next, {
        ...chat,
        status: "idle",
        messages: [...chat.messages, message("system", "身体已重新连接", false)],
        events: log(chat.events, "body", "connected"),
      });
    }
    case "body.disconnected": {
      return putChat(next, {
        ...chat,
        status: "offline",
        messages: [...chat.messages, message("system", "身体断线，正在自动重连", true)],
        events: log(chat.events, "body", "disconnected"),
      });
    }
    case "body.error": {
      const error = str(payload.error) || "body error";
      return {
        ...putChat(next, {
          ...chat,
          events: log(chat.events, "body", error),
        }),
        toast: {
          id: `${Date.now()}-${Math.random()}`,
          text: error,
          kind: "error",
        },
      };
    }
    case "system.error": {
      const error = str(payload.error) || "runtime error";
      return putChat(next, {
        ...chat,
        events: log(chat.events, "error", error),
        status: "idle",
      });
    }
    case "worker.gone":
      return putChat(next, { ...chat, status: "offline" });
    default:
      return withGlobalEvent(next, evt);
  }
}

function ensureChat(
  state: AppState,
  sessionId: string,
  payload: Record<string, unknown>,
): AppState {
  if (state.sessions[sessionId]) return state;
  const companionId =
    str(payload.companion_id) ||
    sessionId.slice(sessionId.indexOf(":") + 1);
  const buddy = state.buddies.find((b) => b.companion === companionId);
  const name =
    str(payload.name) || buddy?.name || shortId(companionId) || "Buddy";
  const chat = newChat(sessionId, companionId, name, zeroUsage(), [], "", "");
  return {
    ...state,
    sessions: { ...state.sessions, [sessionId]: chat },
    order: state.order.includes(sessionId)
      ? state.order
      : [...state.order, sessionId],
    active: state.active ?? sessionId,
  };
}

function putChat(state: AppState, chat: ChatState): AppState {
  return {
    ...state,
    sessions: { ...state.sessions, [chat.sessionId]: chat },
  };
}

function withGlobalEvent(state: AppState, evt: WireEvent): AppState {
  if (
    !evt.type.startsWith("ui.") &&
    !evt.type.startsWith("body.") &&
    !evt.type.startsWith("system.")
  ) {
    return state;
  }
  const text = `${evt.type}${
    evt.source ? ` · ${evt.source}` : ""
  } ${safeJson(evt.payload).slice(0, 160)}`;
  return {
    ...state,
    globalEvents: log(state.globalEvents, evt.type, text),
  };
}

function newChat(
  sessionId: string,
  companionId: string,
  name: string,
  usage: Usage,
  plan: string[],
  memoryIndex: string,
  experienceIndex: string,
): ChatState {
  return {
    sessionId,
    companionId,
    name,
    status: "idle",
    messages: [],
    streaming: "",
    thinking: "",
    responseSeen: false,
    tasks: [],
    plan: parsePlan(plan),
    memory: parseMemory(memoryIndex),
    experience: parseExperience(experienceIndex),
    events: [],
    usage: { ...usage },
    bodyText: "",
    unread: 0,
  };
}

function message(
  role: ChatMessage["role"],
  text: string,
  error = false,
): ChatMessage {
  return {
    id: `${Date.now()}-${Math.random()}`,
    role,
    text,
    at: Date.now(),
    ...(error ? { error: true } : {}),
  };
}

function log(events: LogLine[], kind: string, text: string): LogLine[] {
  const line: LogLine = {
    id: `${Date.now()}-${Math.random()}`,
    at: Date.now(),
    kind,
    text,
  };
  return [...events.slice(-249), line];
}

function taskFrom(payload: Record<string, unknown>): TaskView | undefined {
  const taskId = str(payload.task_id);
  if (!taskId) return undefined;
  return {
    task_id: taskId,
    ...(str(payload.tool) ? { tool: str(payload.tool) } : {}),
    state: str(payload.state) || "running",
    ...(str(payload.path) ? { path: str(payload.path) } : {}),
    ...(typeof payload.elapsed_ms === "number"
      ? { elapsed_ms: payload.elapsed_ms }
      : {}),
    ...(str(payload.error) ? { error: str(payload.error) } : {}),
    ...(str(payload.state_text) ? { state_text: str(payload.state_text) } : {}),
    updatedAt: Date.now(),
  };
}

function upsertTask(tasks: TaskView[], task: TaskView): TaskView[] {
  const idx = tasks.findIndex((t) => t.task_id === task.task_id);
  if (idx < 0) return [...tasks.slice(-49), task];
  const next = [...tasks];
  next[idx] = { ...next[idx], ...task };
  return next;
}

function parsePlan(items: unknown): PlanItem[] {
  if (!Array.isArray(items)) return [];
  return items.map((raw) => {
    const text = String(raw);
    const m = /^\[([ >xX-])\]\s*(.*)$/.exec(text);
    if (!m) return { text, status: "todo" };
    const mark = m[1];
    return {
      text: m[2],
      status:
        mark === "x" || mark === "X"
          ? "done"
          : mark === "-"
            ? "skipped"
            : mark === ">"
              ? "doing"
              : "todo",
    };
  });
}

function parseTaggedLines(index: string, tag: string): string[] {
  if (!index.trim()) return [];
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const self = `<${tag}/>`;
  return index
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(
      (line) => Boolean(line) && line !== open && line !== close && line !== self,
    )
    .slice(0, 60);
}

function parseMemory(index: string): string[] {
  return parseTaggedLines(index, "memory");
}

function parseExperience(index: string): string[] {
  return parseTaggedLines(index, "experience");
}

function contentText(value: unknown): string {
  if (Array.isArray(value)) return value.map((v) => String(v)).join("");
  return typeof value === "string" ? value : "";
}

function addUsage(usage: Usage, payload: Record<string, unknown>): Usage {
  return {
    input_tokens: usage.input_tokens + numberOr(payload.input_tokens),
    output_tokens: usage.output_tokens + numberOr(payload.output_tokens),
    total_tokens:
      usage.total_tokens +
      (numberOr(payload.total_tokens) ||
        numberOr(payload.input_tokens) + numberOr(payload.output_tokens)),
    cache_read_tokens:
      (usage.cache_read_tokens ?? 0) + numberOr(payload.cache_read_tokens),
    cache_write_tokens:
      (usage.cache_write_tokens ?? 0) + numberOr(payload.cache_write_tokens),
  };
}

function zeroUsage(): Usage {
  return {
    input_tokens: 0,
    output_tokens: 0,
    total_tokens: 0,
    cache_read_tokens: 0,
    cache_write_tokens: 0,
  };
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Owner chat arrives wrapped as <query …>…</query> (or <event …>): show the words. */
function displayChatText(raw: string): string {
  const wrapped = raw.match(
    /<(?:query|event)\b[^>]*>([\s\S]*?)<\/(?:query|event)>/,
  );
  return (wrapped ? wrapped[1] : raw).trim();
}

function numberOr(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function shortId(id: string): string {
  return id ? id.slice(0, 8) : "";
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return "";
  }
}
