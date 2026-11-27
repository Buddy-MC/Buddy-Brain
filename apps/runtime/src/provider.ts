import {
  LlmError,
  messageText,
  type LlmProvider,
  type LlmRequest,
  type LlmStreamEvent,
} from "@buddy/llm";
import { OpenAICompatProvider } from "@buddy/llm";
import type { RuntimeConfig } from "./config.ts";

export interface ProviderSetup {
  provider?: LlmProvider;
  model: string;
  kind: "deepseek" | "demo" | "missing";
}

export function createProvider(config: RuntimeConfig): ProviderSetup {
  if (config.fakeProvider) {
    return {
      provider: new DemoProvider(),
      model: "buddy-demo",
      kind: "demo",
    };
  }
  if (!config.apiKey) {
    return { model: config.model, kind: "missing" };
  }
  return {
    provider: new OpenAICompatProvider({
      apiKey: config.apiKey,
      baseURL: config.baseURL,
      model: config.model,
    }),
    model: config.model,
    kind: "deepseek",
  };
}

/**
 * Offline-only provider for the UI demo. It calls `lua` once for a physical
 * request, then reports the tool result; everything else is a short text echo.
 */
class DemoProvider implements LlmProvider {
  readonly id = "buddy-demo";

  async *stream(
    req: LlmRequest,
    signal: AbortSignal,
  ): AsyncIterable<LlmStreamEvent> {
    if (signal.aborted) throw new LlmError("aborted", "aborted");
    const last = req.messages[req.messages.length - 1];
    const lastText = last ? messageText(last) : "";
    const wantsWork = /挖|mine|dig|方块|block/i.test(lastText);

    let text: string;
    if (last?.role === "tool") {
      text = `演示任务完成。身体回报：${lastText.slice(0, 180)}`;
    } else if (wantsWork) {
      yield {
        type: "tool_call",
        id: `demo_${Date.now()}`,
        name: "lua",
        arguments: JSON.stringify({
          code: 'buddy.work.dig("stone", 1)',
        }),
      };
      yield { type: "done", stopReason: "tool_calls" };
      return;
    } else {
      text = lastText
        ? `我是 Buddy（演示模式）。收到：「${lastText.slice(0, 120)}」。连上真实 Minecraft 后，我会用身体去做。`
        : "我是 Buddy（演示模式）。";
    }

    for (let i = 0; i < text.length; i += 4) {
      if (signal.aborted) throw new LlmError("aborted", "aborted");
      yield { type: "text_delta", text: text.slice(i, i + 4) };
    }
    yield {
      type: "usage",
      input: Math.max(1, Math.ceil(lastText.length / 4)),
      output: Math.max(1, Math.ceil(text.length / 4)),
    };
    yield { type: "done", stopReason: "stop" };
  }
}
