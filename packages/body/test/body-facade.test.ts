import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  createEvent,
  replyValue,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { FakeBuddy } from "../../testing/src/index.ts";
import { BodyFacade, MspLink } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function nextWhere(
  mailbox: Mailbox<Event>,
  pred: (evt: Event) => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<Event> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    let evt: Event | undefined;
    while ((evt = mailbox.take())) {
      if (pred(evt)) return evt;
    }
    await delay(10);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("BodyFacade: lua task, progress, complete, cancel, owner check", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-body-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 25,
  });
  await fake.start();
  const link = new MspLink({ nodesDir: dir });
  await link.start();
  await link.waitForBuddy(5000);

  const bus = new EventBus();
  const reason = bus.attach("reason.test", {
    id: "reason.test",
    publishAllow: [
      { type: "lua", target: "body.test" },
      { type: "state", target: "body.test" },
      { type: "guide", target: "body.test" },
      { type: "say", target: "body.test" },
      { type: "request.cancel", target: "body.test" },
    ],
    subscribeAllow: [],
  });
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [],
    subscribeAllow: [{ type: "ui.*" }],
  });
  const other = bus.attach("other.test", {
    id: "other.test",
    publishAllow: [{ type: "lua", target: "body.test" }],
    subscribeAllow: [],
  });

  const companion = fake.listCompanions()[0].companion;
  const body = new BodyFacade({
    id: "body.test",
    companionId: companion,
    ownerWorkerId: "reason.test",
    link,
    bus,
    timeoutMs: 3000,
  });
  await body.start(new AbortController().signal);

  t.after(async () => {
    await body.stop();
    link.stop();
    fake.stop();
    bus.close();
    rmSync(dir, { recursive: true, force: true });
  });

  // state goes through the control tool buddy_state, not buddy_call.
  bus.send(
    createEvent("state", "reason.test", {}, { requestId: "rs" }),
    ["body.test"],
  );
  const state = await nextWhere(
    reason,
    (e) => e.type === "request.completed" && e.requestId === "rs",
    "request.completed(state)",
  );
  assert.match(
    String((replyValue(state.payload) as { text?: string }).text),
    /runtime_state/,
  );

  // guide goes through the control tool buddy_guide.
  bus.send(
    createEvent("guide", "reason.test", {}, { requestId: "rg" }),
    ["body.test"],
  );
  const guide = await nextWhere(
    reason,
    (e) => e.type === "request.completed" && e.requestId === "rg",
    "request.completed(guide)",
  );
  assert.match(
    String((replyValue(guide.payload) as { text?: string }).text),
    /<api>|buddy\./,
  );

  // say goes through the control tool buddy_say.
  bus.send(
    createEvent("say", "reason.test", { text: "hi" }, { requestId: "ry" }),
    ["body.test"],
  );
  const said = await nextWhere(
    reason,
    (e) => e.type === "request.completed" && e.requestId === "ry",
    "request.completed(say)",
  );
  assert.equal((replyValue(said.payload) as { ok?: boolean }).ok, true);

  // Start a held lua task.
  bus.send(
    createEvent("lua", "reason.test", { code: "buddy.status.self()" }, {
      requestId: "r1",
      traceId: "t1",
    }),
    ["body.test"],
  );
  const started = await nextWhere(
    ui,
    (e) =>
      e.type === "ui.task" &&
      (e.payload as { path?: string; state?: string }).path === "buddy.task" &&
      (e.payload as { state?: string }).state === "started",
    "buddy.task started",
  );
  const taskId = (started.payload as { task_id: string }).task_id;
  assert.match(taskId, /^t-\d+$/);

  // Heartbeat progress is forwarded to the caller and broadcast to UI.
  const progress = await nextWhere(
    reason,
    (e) => e.type === "request.progressed" && e.requestId === "r1",
    "request.progressed",
  );
  assert.equal((progress.payload as { task_id: string }).task_id, taskId);

  fake.completeTask(taskId, { success: true, message: "done" });
  const done = await nextWhere(
    reason,
    (e) => e.type === "request.completed" && e.requestId === "r1",
    "request.completed",
  );
  assert.equal((replyValue(done.payload) as { success: boolean }).success, true);
  assert.equal((done.payload as { message?: string }).message, "done");

  // Cancel a second held task.
  bus.send(
    createEvent("lua", "reason.test", { code: "buddy.status.self()" }, {
      requestId: "r2",
    }),
    ["body.test"],
  );
  const started2 = await nextWhere(
    ui,
    (e) =>
      e.type === "ui.task" &&
      (e.payload as { path?: string; state?: string }).path === "buddy.task" &&
      (e.payload as { state?: string }).state === "started",
    "second task started",
  );
  const taskId2 = (started2.payload as { task_id: string }).task_id;
  await delay(30);
  bus.send(
    createEvent("request.cancel", "reason.test", {}, { requestId: "r2" }),
    ["body.test"],
  );
  const failed = await nextWhere(
    reason,
    (e) => e.type === "request.failed" && e.requestId === "r2",
    "request.failed(cancelled)",
  );
  assert.match(
    String((failed.payload as { error?: string }).error),
    /cancel/i,
  );
  assert.equal(fake.getTask(taskId2).state, "cancelled");

  // A non-owner can't drive this body.
  bus.send(
    createEvent("lua", "other.test", { code: "buddy.status.self()" }, {
      requestId: "r3",
    }),
    ["body.test"],
  );
  const rejected = await nextWhere(
    other,
    (e) => e.type === "request.rejected" && e.requestId === "r3",
    "request.rejected",
  );
  assert.match(
    String((rejected.payload as { reason?: string }).reason),
    /owner/i,
  );
});
