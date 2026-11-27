import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { FakeProvider } from "@buddy/llm";
import { MspLink } from "@buddy/body";
import { FakeBuddy } from "../../testing/src/index.ts";
import { BuddySession, InboxWorker } from "../src/index.ts";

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

test("InboxWorker: owner query, urgent, stop, dedupe, UI events", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-inbox-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 50,
  });
  await fake.start();
  const link = new MspLink({ nodesDir: dir });
  await link.start();
  await link.waitForBuddy(5000);

  const companion = fake.listCompanions()[0].companion;
  const bus = new EventBus();
  const reason = bus.attach("reason.test", {
    id: "reason.test",
    publishAllow: [],
    subscribeAllow: [],
  });
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [],
    subscribeAllow: [{ type: "ui.*" }, { type: "body.*" }],
  });
  const inbox = new InboxWorker({
    id: "inbox.test",
    sessionId: `local:${companion}`,
    companionId: companion,
    reasonId: "reason.test",
    link,
    bus,
  });
  await inbox.start();
  t.after(async () => {
    await inbox.stop();
    link.stop();
    fake.stop();
    bus.close();
    rmSync(dir, { recursive: true, force: true });
  });

  fake.emitEvent(companion, "<query>go mine</query>", "owner_chat");
  const query = await takeWhere(
    reason,
    (e) => e.type === "worker.input",
    "owner query input",
  );
  assert.equal((query.payload as { input_mode: string }).input_mode, "append");
  assert.equal(
    (query.payload as { session_id: string }).session_id,
    `local:${companion}`,
  );
  const uiEvent = await takeWhere(ui, (e) => e.type === "ui.event", "ui.event");
  assert.equal((uiEvent.payload as { kind: string }).kind, "owner_query");

  fake.emitEvent(companion, "hurt", "hurt", true);
  const urgent = await takeWhere(
    reason,
    (e) =>
      e.type === "worker.input" &&
      (e.payload as { text?: string }).text === "hurt",
    "urgent input",
  );
  assert.equal((urgent.payload as { input_mode: string }).input_mode, "interrupt");

  fake.emitEvent(companion, "<query>stop</query>", "owner_chat");
  await takeWhere(reason, (e) => e.type === "worker.abort", "worker.abort");

  // Duplicate event id is delivered once.
  fake.emitEvent(companion, "<query>dedupe</query>", "owner_chat", false, "evt-1");
  await takeWhere(
    reason,
    (e) =>
      e.type === "worker.input" &&
      (e.payload as { text?: string }).text?.includes("dedupe") === true,
    "dedupe first",
  );
  fake.emitEvent(companion, "<query>dedupe</query>", "owner_chat", false, "evt-1");
  await delay(80);
  assert.equal(
    reason
      .take()
      ?.payload as unknown,
    undefined,
    "duplicate event id should not be delivered",
  );

  // buddy.event vs buddy.inbox with the same text is delivered once.
  fake.emitEvent(companion, "same text", "owner_chat");
  await takeWhere(
    reason,
    (e) =>
      e.type === "worker.input" &&
      (e.payload as { text?: string }).text === "same text",
    "event text",
  );
  fake.emitInbox(companion, "same text");
  await delay(80);
  assert.equal(reason.take(), undefined, "duplicate inbox text should be skipped");
});

test("BuddySession: game inbox drives the reason worker", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-inbox-session-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 50,
  });
  await fake.start();
  const link = new MspLink({ nodesDir: dir });
  await link.start();
  await link.waitForBuddy(5000);

  const companion = fake.listCompanions()[0].companion;
  const bus = new EventBus();
  const provider = new FakeProvider([{ text: "ok" }]);
  const session = new BuddySession({
    bodyId: "local",
    companionId: companion,
    link,
    bus,
    provider,
    model: "fake",
    storeRoot: dir,
  });
  const ac = new AbortController();
  await session.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await session.stop();
    link.stop();
    fake.stop();
    bus.close();
    rmSync(dir, { recursive: true, force: true });
  });

  fake.emitEvent(companion, "<query>go mine</query>", "owner_chat");
  const end = Date.now() + 3000;
  while (provider.requests.length === 0 && Date.now() < end) await delay(10);
  assert.equal(provider.requests.length, 1);
  const userText = provider.requests[0].messages
    .filter((m) => m.role === "user")
    .flatMap((m) => m.content)
    .map((b) => ("text" in b ? b.text : ""))
    .join("\n");
  assert.match(userText, /go mine/);
});
