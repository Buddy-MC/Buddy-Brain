import {
  LlmError,
  messageText,
  toolCalls,
  type LlmProvider,
  type LlmRequest,
  type LlmStreamEvent,
  type Message,
  type ThinkingBlock,
} from "./types.ts";

export interface OpenAICompatOptions {
  baseURL?: string;
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  maxTokens?: number;
}

interface WireToolCall {
  id?: string;
  name: string;
  arguments: string;
}

/**
 * OpenAI-compatible /chat/completions streaming adapter.
 * Defaults to DeepSeek's official endpoint and `deepseek-flash`.
 */
export class OpenAICompatProvider implements LlmProvider {
  readonly id: string;
  private readonly baseURL: string;
  private readonly apiKey: string;
  private readonly model: string;
  private readonly fetchImpl: typeof fetch;
  private readonly maxTokens: number;

  constructor(opts: OpenAICompatOptions = {}) {
    this.id = "openai-compatible";
    this.baseURL = (opts.baseURL ?? "https://api.deepseek.com").replace(
      /\/+$/,
      "",
    );
    this.apiKey = opts.apiKey ?? "";
    this.model = opts.model ?? "deepseek-flash";
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.maxTokens = opts.maxTokens ?? 8192;
  }

  async *stream(
    req: LlmRequest,
    signal: AbortSignal,
  ): AsyncIterable<LlmStreamEvent> {
    if (!this.apiKey || this.apiKey.startsWith("${")) {
      throw new LlmError(
        "authentication",
        "missing API key (set DEEPSEEK_API_KEY or ~/.buddy/config.json)",
      );
    }
    if (signal.aborted) throw new LlmError("aborted", "aborted");

    const url = this.baseURL.endsWith("/chat/completions")
      ? this.baseURL
      : `${this.baseURL}/chat/completions`;
    const body = {
      model: req.model || this.model,
      messages: toWireMessages(req),
      stream: true,
      max_tokens: req.maxTokens ?? this.maxTokens,
      ...(req.temperature !== undefined
        ? { temperature: req.temperature }
        : {}),
      ...(req.effort ? { reasoning_effort: req.effort } : {}),
      ...(req.tools?.length
        ? {
            tools: req.tools.map((t) => ({
              type: "function",
              function: {
                name: t.name,
                description: t.description,
                parameters: t.parameters,
              },
            })),
            tool_choice: "auto",
          }
        : {}),
    };

    let res: Response;
    try {
      res = await this.fetchImpl(url, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${this.apiKey}`,
        },
        body: JSON.stringify(body),
        signal,
      });
    } catch (err) {
      if (signal.aborted || isAbort(err)) {
        throw new LlmError("aborted", "aborted");
      }
      throw new LlmError("network", errorMessage(err));
    }

    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw classifyHttpError(res.status, text);
    }
    if (!res.body) throw new LlmError("provider", "response has no body");

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const calls = new Map<number, WireToolCall>();
    let finishReason = "";
    let usage:
      | {
          input: number;
          output: number;
          cacheRead?: number;
        }
      | undefined;

    const handleData = (data: string, out: LlmStreamEvent[]): void => {
      if (!data || data === "[DONE]") return;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(data) as Record<string, unknown>;
      } catch {
        return;
      }
      const choices = json.choices;
      const choice = Array.isArray(choices)
        ? (choices[0] as Record<string, unknown> | undefined)
        : undefined;
      const delta = choice?.delta as Record<string, unknown> | undefined;
      if (delta) {
        if (typeof delta.content === "string" && delta.content) {
          out.push({ type: "text_delta", text: delta.content });
        }
        if (
          typeof delta.reasoning_content === "string" &&
          delta.reasoning_content
        ) {
          out.push({
            type: "thinking_delta",
            text: delta.reasoning_content,
          });
        }
        const tcs = delta.tool_calls;
        if (Array.isArray(tcs)) {
          for (const raw of tcs) {
            if (!raw || typeof raw !== "object") continue;
            const tc = raw as Record<string, unknown>;
            const index = typeof tc.index === "number" ? tc.index : 0;
            const fn = tc.function as Record<string, unknown> | undefined;
            const cur = calls.get(index) ?? {
              id: typeof tc.id === "string" ? tc.id : undefined,
              name: "",
              arguments: "",
            };
            if (typeof tc.id === "string" && tc.id) cur.id = tc.id;
            if (typeof fn?.name === "string") cur.name += fn.name;
            if (typeof fn?.arguments === "string") {
              cur.arguments += fn.arguments;
            }
            calls.set(index, cur);
          }
        }
      }
      if (typeof choice?.finish_reason === "string") {
        finishReason = choice.finish_reason;
      }
      if (json.usage && typeof json.usage === "object") {
        const u = json.usage as Record<string, unknown>;
        const details = u.prompt_tokens_details as
          | Record<string, unknown>
          | undefined;
        const cacheRead =
          numberOr(details?.cached_tokens, 0) ||
          numberOr(u.prompt_cache_hit_tokens, 0);
        const cacheMiss = numberOr(u.prompt_cache_miss_tokens, 0);
        usage = {
          input: numberOr(u.prompt_tokens, 0),
          output: numberOr(u.completion_tokens, 0),
          ...(cacheRead > 0 ? { cacheRead } : {}),
          ...(cacheMiss > 0 ? { cacheMiss } : {}),
        };
      }
    };

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, nl).replace(/\r$/, "");
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith("data:")) continue;
          const out: LlmStreamEvent[] = [];
          handleData(line.slice(5).trim(), out);
          for (const evt of out) yield evt;
        }
      }
      if (buffer.trim()) {
        const line = buffer.trim();
        if (line.startsWith("data:")) {
          const out: LlmStreamEvent[] = [];
          handleData(line.slice(5).trim(), out);
          for (const evt of out) yield evt;
        }
      }
    } catch (err) {
      if (signal.aborted || isAbort(err)) {
        throw new LlmError("aborted", "aborted");
      }
      throw new LlmError("network", errorMessage(err));
    }

    for (const [index, call] of [...calls.entries()].sort(
      (a, b) => a[0] - b[0],
    )) {
      yield {
        type: "tool_call",
        id: call.id ?? `call_${index}`,
        name: call.name,
        arguments: call.arguments || "{}",
      };
    }
    if (usage) yield { type: "usage", ...usage };
    yield {
      type: "done",
      stopReason:
        finishReason || (calls.size > 0 ? "tool_calls" : "stop"),
    };
  }
}

function toWireMessages(req: LlmRequest): unknown[] {
  const out: unknown[] = [];
  if (req.system) out.push({ role: "system", content: req.system });
  for (const msg of req.messages) {
    out.push(toWireMessage(msg));
  }
  return out;
}

function toWireMessage(msg: Message): unknown {
  if (msg.role === "tool") {
    return {
      role: "tool",
      tool_call_id: msg.toolCallId,
      content: messageText(msg) || "(no output)",
    };
  }
  if (msg.role === "assistant") {
    const calls = toolCalls(msg);
    const text = messageText(msg);
    const reasoning = thinkingText(msg);
    return {
      role: "assistant",
      content: text || (calls.length > 0 ? null : ""),
      // DeepSeek thinking mode requires the original reasoning_content to be
      // echoed back, especially for assistant messages that contain tool
      // calls; dropping it produces a 400 on the next turn.
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(calls.length > 0
        ? {
            tool_calls: calls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: tc.arguments || "{}" },
            })),
          }
        : {}),
    };
  }
  return { role: msg.role, content: messageText(msg) };
}

function classifyHttpError(status: number, text: string): LlmError {
  const lower = text.toLowerCase();
  if (status === 401 || status === 403) {
    return new LlmError("authentication", `authentication failed (${status})`, status);
  }
  if (status === 429) {
    return new LlmError("rate_limit", `rate limited (${status})`, status);
  }
  if (
    status === 400 &&
    (lower.includes("context") ||
      lower.includes("maximum context") ||
      lower.includes("too many tokens"))
  ) {
    return new LlmError("context_length", text || "context too long", status);
  }
  if (status >= 500) {
    return new LlmError("provider", text || `provider error (${status})`, status);
  }
  return new LlmError("bad_request", text || `bad request (${status})`, status);
}

function thinkingText(msg: Message): string {
  return msg.content
    .filter((b): b is ThinkingBlock => b.type === "thinking")
    .map((b) => b.text)
    .join("");
}

function numberOr(v: unknown, def: number): number {
  return typeof v === "number" && Number.isFinite(v) ? v : def;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function isAbort(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}
