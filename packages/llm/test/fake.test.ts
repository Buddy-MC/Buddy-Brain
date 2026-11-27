import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  FakeProvider,
  userMessage,
  type LlmStreamEvent,
} from "../src/index.ts";

async function collect(
  stream: AsyncIterable<LlmStreamEvent>,
): Promise<LlmStreamEvent[]> {
  const out: LlmStreamEvent[] = [];
  for await (const evt of stream) out.push(evt);
  return out;
}

test("FakeProvider yields text, tool calls, and done; records requests", async () => {
  const provider = new FakeProvider([
    {
      text: "ok",
      thinking: "think",
      toolCalls: [{ id: "r1", name: "lua", arguments: { code: "x" } }],
    },
  ]);
  const events = await collect(
    provider.stream(
      { model: "fake", messages: [userMessage("hi")] },
      new AbortController().signal,
    ),
  );

  assert.equal(provider.requests.length, 1);
  const text = events
    .filter((e) => e.type === "text_delta")
    .map((e) => (e as { text: string }).text)
    .join("");
  assert.equal(text, "ok");
  const call = events.find((e) => e.type === "tool_call");
  assert.deepEqual(call, {
    type: "tool_call",
    id: "r1",
    name: "lua",
    arguments: '{"code":"x"}',
  });
  assert.equal(events.at(-1)?.type, "done");
});
