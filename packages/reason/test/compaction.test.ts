import { test } from "node:test";
import { strict as assert } from "node:assert";
import { EventBus, createEvent, type Event } from "@buddy/core";
import { FakeProvider, type Message } from "@buddy/llm";
import { ReasonWorker } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  pred: () => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return;
    await delay(5);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("reason: over-budget transcript is summarized before the round", async (t) => {
  const bus = new EventBus();
  const provider = new FakeProvider([
    { text: "SUMMARY" },
    { text: "answer" },
  ]);
  const reason = new ReasonWorker({
    id: "reason.compact",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: [],
    toolTargets: {},
    maxPromptChars: 500,
    keepRecentMessages: 2,
  });
  const ui = bus.attach("ui.compact", {
    id: "ui.compact",
    publishAllow: [
      { type: "worker.input", target: "reason.compact" },
    ],
    subscribeAllow: [{ type: "reason.*" }, { type: "context.*" }],
  });
  const seen: Event[] = [];
  void (async () => {
    while (true) {
      const evt = await ui.next();
      if (!evt) return;
      seen.push(evt);
    }
  })();

  await reason.start(new AbortController().signal);
  const transcript = Array.from({ length: 8 }, (_, i) => ({
    role: "user" as const,
    content: [{ type: "text" as const, text: `${i}:${"x".repeat(180)}` }],
  })) satisfies Message[];
  await reason.restore({
    transcript,
    tracker: [],
    toolCallSeq: 0,
    model: "fake",
  });

  bus.send(
    createEvent("worker.input", "ui.compact", {
      text: "?",
      input_mode: "append",
    }),
    ["reason.compact"],
  );

  await waitFor(() => provider.requests.length >= 2, "compaction + round");
  await waitFor(
    () => seen.some((e) => e.type === "context.compressed"),
    "context.compressed",
  );
  await waitFor(
    () => seen.some((e) => e.type === "reason.end"),
    "reason.end",
  );

  const compactReq = provider.requests[0];
  assert.equal(compactReq.tools?.length ?? 0, 0);
  // 8 restored + the new "?" = 9; keep the last 2 verbatim.
  assert.equal(compactReq.messages.length, 7);

  const roundReq = provider.requests[1];
  assert.equal(roundReq.messages.length, 3);
  const first = roundReq.messages[0].content
    .map((b) => ("text" in b ? b.text : ""))
    .join("");
  assert.match(first, /<conversation_summary>/);
  assert.match(first, /SUMMARY/);

  const snap = (await reason.snapshot()) as {
    transcript: Message[];
    tracker: unknown[];
  };
  // summary + 2 recent + the assistant answer
  assert.equal(snap.transcript.length, 4);
  assert.deepEqual(snap.tracker, []);

  await reason.stop();
  bus.close();
});
