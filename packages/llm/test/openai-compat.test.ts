import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  OpenAICompatProvider,
  userMessage,
  type LlmStreamEvent,
} from "../src/index.ts";

function sseResponse(chunks: unknown[]): Response {
  const text =
    chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") +
    "data: [DONE]\n\n";
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
  return new Response(body, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

async function collect(
  stream: AsyncIterable<LlmStreamEvent>,
): Promise<LlmStreamEvent[]> {
  const out: LlmStreamEvent[] = [];
  for await (const evt of stream) out.push(evt);
  return out;
}

test("OpenAI-compatible: aggregates text, tool_call deltas, usage, done", async () => {
  const fetchImpl = (async () =>
    sseResponse([
      { choices: [{ delta: { content: "He" } }] },
      { choices: [{ delta: { content: "llo" } }] },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: "call_1",
                  function: { name: "lua", arguments: '{"code":' },
                },
              ],
            },
          },
        ],
      },
      {
        choices: [
          {
            delta: {
              tool_calls: [
                { index: 0, function: { arguments: '"buddy.status.self()"}' } },
              ],
            },
          },
        ],
      },
      {
        choices: [{ finish_reason: "tool_calls" }],
        usage: { prompt_tokens: 10, completion_tokens: 5 },
      },
    ])) as unknown as typeof fetch;

  const provider = new OpenAICompatProvider({
    apiKey: "sk-test",
    baseURL: "http://example.test",
    fetchImpl,
  });
  const events = await collect(
    provider.stream(
      {
        model: "deepseek-chat",
        messages: [userMessage("hi")],
        tools: [
          {
            name: "lua",
            description: "run",
            parameters: { type: "object", properties: {} },
          },
        ],
      },
      new AbortController().signal,
    ),
  );

  const text = events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as { text: string }).text)
    .join("");
  assert.equal(text, "Hello");
  const call = events.find((e) => e.type === "tool_call");
  assert.deepEqual(call, {
    type: "tool_call",
    id: "call_1",
    name: "lua",
    arguments: '{"code":"buddy.status.self()"}',
  });
  const usage = events.find((e) => e.type === "usage");
  assert.deepEqual(usage, {
    type: "usage",
    input: 10,
    output: 5,
  });
  assert.deepEqual(events.at(-1), {
    type: "done",
    stopReason: "tool_calls",
  });
});

test("OpenAI-compatible: 429 becomes a rate_limit error", async () => {
  const fetchImpl = (async () =>
    new Response("rate limited", { status: 429 })) as unknown as typeof fetch;
  const provider = new OpenAICompatProvider({
    apiKey: "sk-test",
    fetchImpl,
  });
  await assert.rejects(
    async () => {
      for await (const _ of provider.stream(
        { model: "deepseek-chat", messages: [userMessage("hi")] },
        new AbortController().signal,
      )) {
        void _;
      }
    },
    (err: unknown) =>
      (err as { kind?: string }).kind === "rate_limit",
  );
});
