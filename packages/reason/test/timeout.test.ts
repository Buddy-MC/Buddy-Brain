import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  EventBus,
  allowAllIdentity,
  createEvent,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { FakeProvider } from "@buddy/llm";
import { ReasonWorker } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function takeWhere(
  mailbox: Mailbox<Event>,
  pred: (evt: Event) => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<Event> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const evt = mailbox.take();
    if (evt && pred(evt)) return evt;
    await delay(5);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("reason: a tool that never answers is woken by the watchdog", async (t) => {
  const bus = new EventBus();
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [{ type: "worker.input", target: "reason.test" }],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const body = bus.attach("body.test", allowAllIdentity("body.test"));
  const provider = new FakeProvider([
    { toolCalls: [{ id: "r1", name: "lua", arguments: {} }] },
    { text: "after timeout" },
  ]);
  const reason = new ReasonWorker({
    id: "reason.test",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: [],
    toolTargets: { lua: { target: "body.test", event: "lua" } },
    toolTimeoutMs: 40,
  });
  const ac = new AbortController();
  await reason.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await reason.stop();
    bus.close();
  });

  bus.send(
    createEvent("worker.input", "ui.test", {
      text: "go",
      input_mode: "append",
    }),
    ["reason.test"],
  );

  await takeWhere(body, (e) => e.type === "lua", "lua dispatched");
  await takeWhere(
    ui,
    (e) =>
      e.type === "reason.response" &&
      (e.payload as { content?: string[] }).content?.includes(
        "after timeout",
      ) === true,
    "watchdog follow-up round",
  );
  assert.equal(provider.requests.length, 2);
});
