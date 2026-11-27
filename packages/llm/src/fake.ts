import {
  LlmError,
  type LlmProvider,
  type LlmRequest,
  type LlmStreamEvent,
} from "./types.ts";

export interface FakeToolCall {
  id?: string;
  name: string;
  arguments?: Record<string, unknown> | string;
}

export interface FakeStep {
  text?: string;
  thinking?: string;
  toolCalls?: FakeToolCall[];
  stopReason?: string;
}

/** Deterministic provider for tests; records every request. */
export class FakeProvider implements LlmProvider {
  readonly id = "fake";
  readonly requests: LlmRequest[] = [];
  private readonly steps: FakeStep[];
  private index = 0;
  private seq = 0;

  constructor(steps: FakeStep[] = [{ text: "ok" }]) {
    this.steps = steps;
  }

  async *stream(
    req: LlmRequest,
    signal: AbortSignal,
  ): AsyncIterable<LlmStreamEvent> {
    this.requests.push(req);
    if (signal.aborted) throw new LlmError("aborted", "aborted");

    const fallback: FakeStep = { text: "ok" };
    const step =
      this.steps.length === 0
        ? fallback
        : this.steps[Math.min(this.index, this.steps.length - 1)];
    this.index += 1;

    const text = step.text ?? "";
    for (let i = 0; i < text.length; i += 4) {
      if (signal.aborted) throw new LlmError("aborted", "aborted");
      yield { type: "text_delta", text: text.slice(i, i + 4) };
    }

    const thinking = step.thinking ?? "";
    for (let i = 0; i < thinking.length; i += 4) {
      if (signal.aborted) throw new LlmError("aborted", "aborted");
      yield { type: "thinking_delta", text: thinking.slice(i, i + 4) };
    }

    const calls = step.toolCalls ?? [];
    for (const call of calls) {
      const args =
        typeof call.arguments === "string"
          ? call.arguments
          : JSON.stringify(call.arguments ?? {});
      yield {
        type: "tool_call",
        id: call.id ?? `call_${++this.seq}`,
        name: call.name,
        arguments: args,
      };
    }

    yield {
      type: "done",
      stopReason:
        step.stopReason ?? (calls.length > 0 ? "tool_calls" : "stop"),
    };
  }
}
