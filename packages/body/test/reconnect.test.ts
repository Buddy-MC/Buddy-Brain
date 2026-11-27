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
  timeoutMs = 5000,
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

test("MspLink: reconnect, re-claim, and fail tasks lost with the body", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-reconnect-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const firstFake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 50,
  });
  const firstEndpoint = await firstFake.start();
  const port = firstEndpoint.port;

  const link = new MspLink({
    nodesDir: dir,
    endpoint: { host: firstEndpoint.host, port },
    reconnectBaseMs: 50,
    reconnectMaxMs: 200,
  });
  await link.start();
  await link.waitForBuddy(5000);

  const bus = new EventBus();
  const reason = bus.attach("reason.test", {
    id: "reason.test",
    publishAllow: [{ type: "lua", target: "body.test" }],
    subscribeAllow: [],
  });
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [],
    subscribeAllow: [{ type: "body.*" }, { type: "request.*" }, { type: "ui.*" }],
  });

  const companion = firstFake.listCompanions()[0].companion;
  const body = new BodyFacade({
    id: "body.test",
    companionId: companion,
    sessionId: `body.test:${companion}`,
    ownerWorkerId: "reason.test",
    link,
    bus,
    timeoutMs: 3000,
  });
  await body.start(new AbortController().signal);

  let secondFake: FakeBuddy | undefined;
  t.after(async () => {
    await body.stop();
    link.stop();
    secondFake?.stop();
    bus.close();
  });

  // Hold a task, then lose the whole body.
  bus.send(
    createEvent("lua", "reason.test", { code: "buddy.status.self()" }, {
      requestId: "r1",
    }),
    ["body.test"],
  );
  await nextWhere(
    ui,
    (e) =>
      e.type === "ui.task" &&
      (e.payload as { path?: string }).path === "buddy.task",
    "task started",
  );

  const lost = nextWhere(
    reason,
    (e) => e.type === "request.failed" && e.requestId === "r1",
    "request.failed on disconnect",
  );
  firstFake.stop();
  const failed = await lost;
  assert.match(
    String((failed.payload as { error?: string }).error),
    /disconnect/i,
  );
  await nextWhere(ui, (e) => e.type === "body.disconnected", "body.disconnected");

  // The body comes back on the same port. The link rebuilds itself, the
  // facade re-claims, and the reason can drive it again.
  await delay(100);
  secondFake = new FakeBuddy({
    nodesDir: dir,
    port,
    autoCompleteMs: 30,
    heartbeatMs: 50,
  });
  await secondFake.start();
  await nextWhere(
    ui,
    (e) => e.type === "body.connected",
    "body.connected after reconnect",
    8000,
  );

  const list = (await link.call("buddy_list")) as {
    buddies: Array<{ companion: string; claimed_by?: string }>;
  };
  const mine = list.buddies.find((b) => b.companion === companion);
  assert.ok(mine, "companion is still in the roster");
  assert.equal(mine.claimed_by, "buddy-brain");

  bus.send(
    createEvent("lua", "reason.test", { code: "buddy.status.self()" }, {
      requestId: "r2",
    }),
    ["body.test"],
  );
  const done = await nextWhere(
    reason,
    (e) => e.type === "request.completed" && e.requestId === "r2",
    "request.completed after reconnect",
    8000,
  );
  assert.equal(
    (replyValue(done.payload) as { success?: boolean }).success,
    true,
  );

  // Snapshot only records the live task map; the lost task is gone.
  const snap = (await body.snapshot()) as { tasks: unknown[] };
  assert.equal(snap.tasks.length, 0);
});
