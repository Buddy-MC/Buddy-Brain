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

async function waitTrue(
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

test("reason: one LLM call, text-only response", async (t) => {
  const bus = new EventBus();
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [{ type: "worker.input", target: "reason.test" }],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const provider = new FakeProvider([{ text: "hello" }]);
  const reason = new ReasonWorker({
    id: "reason.test",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: [],
    toolTargets: {},
  });
  const ac = new AbortController();
  await reason.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await reason.stop();
    bus.close();
  });

  bus.send(
    createEvent("worker.input", "ui.test", { text: "hi", input_mode: "append" }),
    ["reason.test"],
  );

  const response = await takeWhere(
    ui,
    (e) => e.type === "reason.response",
    "reason.response",
  );
  assert.deepEqual((response.payload as { content: string[] }).content, [
    "hello",
  ]);
  assert.equal(provider.requests.length, 1);
  await takeWhere(ui, (e) => e.type === "reason.end", "reason.end");
});

test("reason: abort cancels a call that an earlier input already parked", async (t) => {
  const bus = new EventBus();
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [
      { type: "worker.input", target: "reason.test" },
      { type: "worker.abort", target: "reason.test" },
    ],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const bodyMailbox = bus.attach("body.test", allowAllIdentity("body.test"));
  const received: Event[] = [];
  void (async () => {
    while (true) {
      const evt = await bodyMailbox.next();
      if (!evt) return;
      received.push(evt);
    }
  })();

  const provider = new FakeProvider([
    {
      text: "ok",
      toolCalls: [{ id: "r1", name: "lua", arguments: { code: "x" } }],
    },
    { text: "second" },
  ]);
  const reason = new ReasonWorker({
    id: "reason.test",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: [
      {
        name: "lua",
        description: "run",
        parameters: { type: "object", properties: {} },
      },
    ],
    toolTargets: { lua: { target: "body.test", event: "lua" } },
  });
  const ac = new AbortController();
  await reason.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await reason.stop();
    bus.close();
  });

  bus.send(
    createEvent("worker.input", "ui.test", { text: "go", input_mode: "append" }),
    ["reason.test"],
  );
  await waitTrue(
    () => received.some((e) => e.type === "lua" && e.requestId === "r1"),
    "lua dispatched",
  );

  bus.send(
    createEvent("worker.input", "ui.test", {
      text: "what are you doing?",
      input_mode: "append",
    }),
    ["reason.test"],
  );
  await waitTrue(() => provider.requests.length === 2, "parking round");

  // r1 is now parked, not pending. Stop must still cancel it.
  bus.send(createEvent("worker.abort", "ui.test", {}), ["reason.test"]);
  await waitTrue(
    () =>
      received.some(
        (e) => e.type === "request.cancel" && e.requestId === "r1",
      ),
    "request.cancel for parked r1",
  );
});

test("reason: tool_call is tracked, not awaited; append parks; late result wakes", async (t) => {
  const bus = new EventBus();
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [{ type: "worker.input", target: "reason.test" }],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const bodyMailbox = bus.attach("body.test", allowAllIdentity("body.test"));
  const received: Event[] = [];
  let pending: Event | undefined;
  void (async () => {
    while (true) {
      const evt = await bodyMailbox.next();
      if (!evt) return;
      received.push(evt);
      if (evt.type === "lua") pending = evt;
    }
  })();

  const provider = new FakeProvider([
    {
      text: "ok",
      toolCalls: [{ id: "r1", name: "lua", arguments: { code: "x" } }],
    },
    { text: "second" },
    { text: "done" },
  ]);
  const reason = new ReasonWorker({
    id: "reason.test",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: [
      {
        name: "lua",
        description: "run",
        parameters: { type: "object", properties: {} },
      },
    ],
    toolTargets: { lua: { target: "body.test", event: "lua" } },
  });
  const ac = new AbortController();
  await reason.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await reason.stop();
    bus.close();
  });

  bus.send(
    createEvent("worker.input", "ui.test", { text: "go", input_mode: "append" }),
    ["reason.test"],
  );

  await waitTrue(() => pending !== undefined, "body received lua");
  assert.equal(pending?.requestId, "r1");
  assert.deepEqual(pending?.payload, { code: "x" });

  // The first round is over without waiting for the tool.
  await waitTrue(() => provider.requests.length === 1, "first LLM call");
  await takeWhere(ui, (e) => e.type === "reason.end", "first reason.end");
  await delay(20);
  assert.equal(provider.requests.length, 1);

  // Append starts a new round and parks r1 (it must not cancel the body).
  bus.send(
    createEvent("worker.input", "ui.test", {
      text: "also smelt",
      input_mode: "append",
    }),
    ["reason.test"],
  );
  await waitTrue(() => provider.requests.length === 2, "second LLM call");
  await takeWhere(
    ui,
    (e) => e.type === "reason.end",
    "second reason.end",
  );
  assert.equal(
    received.some((e) => e.type === "request.cancel"),
    false,
    "append must not cancel the body task",
  );

  // The parked result arrives late; it is a user message, not a second tool_result.
  const first = pending as Event;
  bus.send(
    createEvent(
      "request.completed",
      "body.test",
      { result: { success: true } },
      { requestId: first.requestId, traceId: first.traceId },
    ),
    ["reason.test"],
  );

  await waitTrue(() => provider.requests.length === 3, "late-result round");
  const final = await takeWhere(
    ui,
    (e) =>
      e.type === "reason.response" &&
      (e.payload as { content?: string[] }).content?.includes("done") === true,
    "final response",
  );
  assert.deepEqual((final.payload as { content: string[] }).content, ["done"]);
});
