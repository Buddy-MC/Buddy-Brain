import { test } from "node:test";
import { strict as assert } from "node:assert";
import {
  EventBus,
  Mailbox,
  allowAllIdentity,
  createEvent,
  type Event,
} from "../src/index.ts";

async function noEvent(mailbox: Mailbox<Event>, ms = 30): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
  const got = mailbox.take();
  assert.equal(got, undefined, `unexpected event: ${JSON.stringify(got)}`);
}

test("directed send reaches only the target", async () => {
  const bus = new EventBus();
  const a = bus.attach("a", allowAllIdentity("a"));
  const b = bus.attach("b", allowAllIdentity("b"));

  bus.send(createEvent("worker.input", "ui", { text: "hi" }), ["a"]);
  const evt = await a.next();
  assert.equal(evt?.type, "worker.input");
  await noEvent(b);

  bus.close();
});

test("broadcast follows SubscribeAllow, directed does not", async () => {
  const bus = new EventBus();
  const a = bus.attach("a", {
    id: "a",
    publishAllow: [],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const b = bus.attach("b", {
    id: "b",
    publishAllow: [],
    subscribeAllow: [],
  });

  bus.broadcast(createEvent("reason.response", "r", { content: ["ok"] }));
  const evt = await a.next();
  assert.equal(evt?.type, "reason.response");
  await noEvent(b);

  // Directed delivery ignores SubscribeAllow.
  bus.send(createEvent("request.completed", "r", { result: 1 }), ["b"]);
  const direct = await b.next();
  assert.equal(direct?.type, "request.completed");

  bus.close();
});

test("denied directed publish produces request.rejected with the original id", async () => {
  const bus = new EventBus();
  const sender = bus.attach("sender", {
    id: "sender",
    publishAllow: [],
    subscribeAllow: [],
  });
  bus.attach("target", allowAllIdentity("target"));

  bus.send(
    createEvent("lua", "sender", { code: "x" }, { requestId: "r1", traceId: "t1" }),
    ["target"],
  );
  const reply = await sender.next();
  assert.equal(reply?.type, "request.rejected");
  assert.equal(reply?.requestId, "r1");
  assert.equal(reply?.traceId, "t1");
  assert.equal(reply?.source, "target");
  assert.equal(reply?.target, "sender");

  bus.close();
});

test("offline target produces request.failed, never a silent drop", async () => {
  const bus = new EventBus();
  const sender = bus.attach("sender", allowAllIdentity("sender"));

  bus.send(
    createEvent("lua", "sender", { code: "x" }, { requestId: "r2" }),
    ["missing"],
  );
  const reply = await sender.next();
  assert.equal(reply?.type, "request.failed");
  assert.equal(reply?.requestId, "r2");
  assert.equal(reply?.source, "missing");

  bus.close();
});

test("a targeted publish grant does not permit broadcast", async () => {
  const bus = new EventBus();
  const sender = bus.attach("sender", {
    id: "sender",
    publishAllow: [{ type: "lua", target: "target" }],
    subscribeAllow: [],
  });
  const target = bus.attach("target", allowAllIdentity("target"));

  bus.broadcast(createEvent("lua", "sender", { code: "x" }));
  await noEvent(target);

  bus.close();
});
