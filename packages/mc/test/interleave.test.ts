import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  createEvent,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { FakeProvider } from "@buddy/llm";
import { MspLink } from "@buddy/body";
import { FakeBuddy } from "../../testing/src/index.ts";
import { BuddySession } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitSeen(
  seen: Event[],
  pred: (evt: Event) => boolean,
  what: string,
  timeoutMs = 4000,
): Promise<Event> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const found = seen.find(pred);
    if (found) return found;
    await delay(10);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

async function waitTrue(
  pred: () => boolean,
  what: string,
  timeoutMs = 4000,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (pred()) return;
    await delay(10);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("BuddySession: task keeps running while a new reason round starts; late result finishes", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-session-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 25,
  });
  await fake.start();
  const link = new MspLink({ nodesDir: dir });
  await link.start();
  await link.waitForBuddy(5000);

  const companion = fake.listCompanions()[0].companion;
  const bus = new EventBus();
  const provider = new FakeProvider([
    {
      text: "ok",
      toolCalls: [{ id: "r1", name: "lua", arguments: { code: "x" } }],
    },
    { text: "second" },
    { text: "done" },
  ]);

  const session = new BuddySession({
    bodyId: "local",
    companionId: companion,
    link,
    bus,
    provider,
    model: "fake",
    storeRoot: dir,
  });

  const ui: Mailbox<Event> = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [
      { type: "worker.input", target: session.reasonId },
      { type: "worker.abort", target: session.reasonId },
    ],
    subscribeAllow: [{ type: "reason.*" }, { type: "ui.*" }],
  });
  const seen: Event[] = [];
  void (async () => {
    while (true) {
      const evt = await ui.next();
      if (!evt) return;
      seen.push(evt);
    }
  })();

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

  bus.send(
    createEvent(
      "worker.input",
      "ui.test",
      { text: "go mine", input_mode: "append" },
      { traceId: "t1" },
    ),
    [session.reasonId],
  );

  const started = await waitSeen(
    seen,
    (e) =>
      e.type === "ui.task" &&
      (e.payload as { path?: string; state?: string }).path === "buddy.task" &&
      (e.payload as { state?: string }).state === "started",
    "task started",
  );
  const taskId = (started.payload as { task_id: string }).task_id;
  await waitTrue(
    () => fake.getTask(taskId).state === "running",
    "task running",
  );

  // The first round ends without waiting for the task.
  await waitSeen(
    seen,
    (e) =>
      e.type === "reason.response" &&
      (e.payload as { content?: string[] }).content?.includes("ok") === true,
    "first response",
  );
  await waitSeen(seen, (e) => e.type === "reason.end", "first reason.end");
  assert.equal(provider.requests.length, 1);

  // Append starts a second round and parks r1; the body task must keep running.
  bus.send(
    createEvent(
      "worker.input",
      "ui.test",
      { text: "also smelt", input_mode: "append" },
      { traceId: "t2" },
    ),
    [session.reasonId],
  );
  await waitTrue(() => provider.requests.length === 2, "second round");
  await waitTrue(
    () =>
      seen.filter((e) => e.type === "reason.end").length >= 2,
    "second reason.end",
  );
  assert.equal(
    fake.getTask(taskId).state,
    "running",
    "append must not cancel the body task",
  );

  // The parked result arrives after the second round; it wakes a third round.
  fake.completeTask(taskId, { success: true, message: "done" });
  await waitTrue(() => provider.requests.length === 3, "late-result round");
  const final = await waitSeen(
    seen,
    (e) =>
      e.type === "reason.response" &&
      (e.payload as { content?: string[] }).content?.includes("done") === true,
    "final response",
  );
  assert.deepEqual((final.payload as { content: string[] }).content, ["done"]);
});
