import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentStore,
  EventBus,
  createEvent,
  type TrackedRequest,
} from "@buddy/core";
import { FakeProvider } from "@buddy/llm";
import { ReasonWorker } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor(
  pred: () => Promise<boolean> | boolean,
  what: string,
  timeoutMs = 3000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await pred()) return;
    await delay(5);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("reason: restart restores transcript and parks a pending tool", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-reason-recovery-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const bus = new EventBus();
  const store = new AgentStore(dir, "reason.restart");
  const provider = new FakeProvider([
    {
      toolCalls: [
        {
          id: "c1",
          name: "lua",
          arguments: { code: "buddy.status.self()" },
        },
      ],
    },
  ]);

  // A sink that accepts the dispatched tool but never answers: the request
  // stays pending until the "process" dies.
  bus.attach("body.test", {
    id: "body.test",
    publishAllow: [],
    subscribeAllow: [],
  });
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [{ type: "worker.input", target: "reason.restart" }],
    subscribeAllow: [],
  });

  const makeReason = () =>
    new ReasonWorker({
      id: "reason.restart",
      bus,
      provider,
      model: "fake",
      systemPrompt: "test",
      tools: [
        {
          name: "lua",
          description: "test",
          parameters: { type: "object", properties: {} },
        },
      ],
      toolTargets: { lua: { target: "body.test", event: "lua" } },
      store,
    });

  const first = makeReason();
  await first.start(new AbortController().signal);
  bus.send(
    createEvent("worker.input", "ui.test", {
      text: "dig a hole",
      input_mode: "append",
    }),
    ["reason.restart"],
  );
  await waitFor(async () => {
    const s = (await first.snapshot()) as { tracker: TrackedRequest[] };
    return s.tracker.length === 1 && s.tracker[0].status === "pending";
  }, "tracker pending");
  await first.stop();

  // New process, same store. The transcript and the tracker come back, and
  // the unresolved call is parked as a restart (never left pending forever).
  const second = makeReason();
  await second.start(new AbortController().signal);
  const snap = (await second.snapshot()) as {
    tracker: TrackedRequest[];
    transcript: Array<{
      role: string;
      toolCallId?: string;
      content: Array<{ type: string; text?: string }>;
    }>;
    toolCallSeq: number;
  };

  assert.equal(provider.requests.length, 1, "restart must not call the LLM");
  assert.equal(snap.tracker.length, 1);
  assert.equal(snap.tracker[0].callId, "c1");
  assert.equal(snap.tracker[0].status, "parked");
  assert.equal(snap.tracker[0].parkCause, "restart");
  assert.ok(snap.toolCallSeq >= 0);

  const placeholder = snap.transcript.find(
    (m) => m.role === "tool" && m.toolCallId === "c1",
  );
  assert.ok(placeholder, "tool placeholder survives restart");
  assert.match(placeholder.content[0]?.text ?? "", /parked: restart/);

  await second.stop();
  bus.close();
});
