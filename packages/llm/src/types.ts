export type Role = "system" | "user" | "assistant" | "tool";

export interface TextBlock {
  type: "text";
  text: string;
}

export interface ThinkingBlock {
  type: "thinking";
  text: string;
}

export interface ToolCallBlock {
  type: "tool_call";
  id: string;
  name: string;
  /** JSON string. */
  arguments: string;
}

export type ContentBlock = TextBlock | ThinkingBlock | ToolCallBlock;

export interface Message {
  role: Role;
  content: ContentBlock[];
  /** For role=tool. */
  toolCallId?: string;
  toolName?: string;
  isError?: boolean;
  stopReason?: string;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface LlmRequest {
  model: string;
  system?: string;
  messages: Message[];
  tools?: ToolDef[];
  maxTokens?: number;
  effort?: string;
  temperature?: number;
}

export type LlmStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; arguments: string }
  | {
      type: "usage";
      input: number;
      output: number;
      cacheRead?: number;
      cacheWrite?: number;
      cacheMiss?: number;
    }
  | { type: "done"; stopReason: string }
  | { type: "error"; error: LlmError };

export type LlmErrorKind =
  | "authentication"
  | "rate_limit"
  | "context_length"
  | "bad_request"
  | "provider"
  | "timeout"
  | "aborted"
  | "network";

export class LlmError extends Error {
  readonly kind: LlmErrorKind;
  readonly status?: number;

  constructor(kind: LlmErrorKind, message: string, status?: number) {
    super(message);
    this.name = "LlmError";
    this.kind = kind;
    this.status = status;
  }
}

export interface LlmProvider {
  readonly id: string;
  stream(req: LlmRequest, signal: AbortSignal): AsyncIterable<LlmStreamEvent>;
}

export function messageText(msg: Message): string {
  return msg.content
    .filter((b): b is TextBlock => b.type === "text")
    .map((b) => b.text)
    .join("");
}

export function toolCalls(msg: Message): ToolCallBlock[] {
  return msg.content.filter((b): b is ToolCallBlock => b.type === "tool_call");
}

export function userMessage(text: string): Message {
  return { role: "user", content: [{ type: "text", text }] };
}

export function toolResultMessage(
  callId: string,
  name: string,
  text: string,
  isError = false,
): Message {
  return {
    role: "tool",
    content: [{ type: "text", text }],
    toolCallId: callId,
    toolName: name,
    isError,
  };
}
