import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus, allowAllIdentity, type Mailbox, type Event } from "@buddy/core";
import { WorkBoard } from "../src/board.ts";
import { Collaboration } from "../src/collab.ts";

function tempRoot(t: { after: (fn: () => void) => void }): string {
  const root = mkdtempSync(join(tmpdir(), "buddy-collab-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

function take(mailbox: Mailbox<Event>, type: string): Event | undefined {
  for (;;) {
    const evt = mailbox.take();
    if (!evt) return undefined;
    if (evt.type === type) return evt;
  }
}

test("WorkBoard: post, claim, version conflict, complete", (t) => {
  const root = tempRoot(t);
  let now = 1_000;
  const board = new WorkBoard({
    file: join(root, "shared", "board.json"),
    now: () => now,
    leaseMs: 100,
    wipLimit: 2,
  });

  const work = board.post(
    { title: "mine iron", allocation: "open", visibility: "team" },
    "leader",
    true,
  );
  assert.equal(work.id, "w-1");
  assert.equal(work.status, "open");

  const claimed = board.claim(work.id, "miner");
  assert.equal(claimed.status, "claimed");
  assert.equal(claimed.assignee, "miner");
  assert.equal(claimed.version, 2);

  const doing = board.start(work.id, "miner", false);
  assert.equal(doing.status, "doing");

  assert.throws(
    () => board.update(work.id, "miner", false, { note: "stale", version: 1 }),
    /changed/,
  );
  const done = board.complete(work.id, "miner", false, ["64 iron"]);
  assert.equal(done.status, "done");
  assert.deepEqual(done.artifacts, ["64 iron"]);

  const renamed = board.update(work.id, "leader", true, {
    title: "iron run",
    description: "goal only; method is the miner's",
  });
  assert.equal(renamed.title, "iron run");
  assert.match(renamed.description, /method is the miner/);

  // A claim cannot be stolen while the lease is live.
  const second = board.post({ title: "mine gold", allocation: "open" }, "leader", true);
  board.claim(second.id, "miner");
  assert.throws(
    () => board.claim(second.id, "other"),
    /not open/,
  );
  now += 1_000; // lease expires
  const reclaimed = board.claim(second.id, "other");
  assert.equal(reclaimed.assignee, "other");
});

test("Collaboration: work board is scoped by world", (t) => {
  const root = tempRoot(t);
  const bus = new EventBus();
  const collab = new Collaboration({
    bus,
    storeRoot: root,
    bodyId: "local",
    worldKey: "mc:first",
  });

  const first = collab.ownerPost({ title: "first world work" });
  assert.equal(collab.ownerSnapshot().world_key, "mc:first");
  assert.equal(collab.ownerSnapshot().works[0].id, first.id);

  collab.useWorld("mc:second");
  assert.equal(collab.ownerSnapshot().world_key, "mc:second");
  assert.deepEqual(collab.ownerSnapshot().works, []);

  collab.ownerPost({ title: "second world work" });
  collab.useWorld("mc:first");
  assert.equal(collab.ownerSnapshot().works[0].title, "first world work");
  assert.notEqual(collab.board.file, join(root, "shared", "board.json"));
  bus.close();
});

test("Collaboration: legacy global board does not leak into a world", (t) => {
  const root = tempRoot(t);
  const legacy = new WorkBoard({
    file: join(root, "shared", "board.json"),
  });
  legacy.post({ title: "legacy work" }, "owner", true);

  const collab = new Collaboration({
    bus: new EventBus(),
    storeRoot: root,
    bodyId: "local",
  });
  collab.useWorld("mc:first");
  assert.deepEqual(collab.ownerSnapshot().works, []);
  assert.equal(legacy.snapshot(null, true, 10)[0].title, "legacy work");
});

test("WorkBoard: leader assign, WIP limit, area claims", (t) => {
  const root = tempRoot(t);
  const board = new WorkBoard({
    file: join(root, "board.json"),
    leaseMs: 60_000,
    wipLimit: 1,
  });
  const a = board.post({ title: "a", allocation: "open" }, "leader", true);
  const b = board.post({ title: "b", allocation: "open" }, "leader", true);

  const assigned = board.assign(a.id, "miner", "leader", true);
  assert.equal(assigned.status, "assigned");
  assert.equal(assigned.assignee, "miner");

  // WIP limit 1: another claim is refused.
  assert.throws(() => board.claim(b.id, "miner"), /limit 1/);
  assert.throws(() => board.assign(b.id, "miner", "chief", false), /only the leader/);

  const area = board.claimArea("miner", {
    dimension: "minecraft:overworld",
    min: [0, 0, 0],
    max: [10, 10, 10],
    purpose: "shaft",
  });
  assert.equal(area.id, "a-1");
  assert.throws(
    () =>
      board.claimArea("other", {
        dimension: "minecraft:overworld",
        min: [5, 5, 5],
        max: [15, 15, 15],
        purpose: "tunnel",
      }),
    /overlaps/,
  );
  assert.equal(board.releaseArea(area.id, "miner", false).id, "a-1");
});

test("Collaboration: leader-mode mail, wake policy, and shared work tools", (t) => {
  const root = tempRoot(t);
  const bus = new EventBus();
  const collab = new Collaboration({ bus, storeRoot: root, bodyId: "local" });

  const aliceBus = bus.attach("reason.alice", allowAllIdentity("reason.alice"));
  const bobBus = bus.attach("reason.bob", allowAllIdentity("reason.bob"));
  const carolBus = bus.attach("reason.carol", allowAllIdentity("reason.carol"));

  collab.register({
    companionId: "alice",
    name: "Alice",
    reasonId: "reason.alice",
    sessionId: "local:alice",
  });
  collab.register({
    companionId: "bob",
    name: "Bob",
    reasonId: "reason.bob",
    sessionId: "local:bob",
  });
  collab.register({
    companionId: "carol",
    name: "Carol",
    reasonId: "reason.carol",
    sessionId: "local:carol",
  });
  collab.setTeam({
    mode: "leader",
    leader: "Alice",
    members: ["Alice", "Bob", "Carol"],
  });

  const receipt = collab.send("bob", "Alice", "found an iron vein", {
    intent: "report",
  });
  assert.equal(receipt.delivered, true);
  const report = take(aliceBus, "agent.message");
  assert.equal(report?.type, "agent.message");
  assert.equal((report?.payload as { from_name: string }).from_name, "Bob");

  // Members cannot DM each other in leader mode.
  assert.throws(() => collab.send("bob", "Carol", "psst"), /leader/);

  // Only the leader may wake, and only for assign/escalate.
  assert.throws(
    () => collab.send("bob", "Alice", "wake up", { intent: "ask", wake: true }),
    /only the leader/,
  );
  const assign = collab.send("alice", "Bob", "dig the east shaft", {
    intent: "assign",
    wake: true,
  });
  assert.equal(assign.wake, true);
  const wake = take(bobBus, "agent.message");
  assert.equal(wake?.type, "agent.message");
  assert.equal((wake?.payload as { wake: boolean }).wake, true);

  // Shared work tools act as the named agent.
  const aliceTools = collab.toolsFor({
    companionId: "alice",
    name: "Alice",
    reasonId: "reason.alice",
    sessionId: "local:alice",
  });
  const bobTools = collab.toolsFor({
    companionId: "bob",
    name: "Bob",
    reasonId: "reason.bob",
    sessionId: "local:bob",
  });
  const posted = aliceTools.local.work({
    command: "post",
    title: "support the east shaft",
    allocation: "assigned",
    to: "Bob",
  }) as { id: string };
  assert.ok(posted.id.startsWith("w-"));
  const started = bobTools.local.work({ command: "start", id: posted.id }) as {
    status: string;
  };
  assert.equal(started.status, "doing");
  const done = bobTools.local.work({
    command: "complete",
    id: posted.id,
    artifact: "shored with oak",
  }) as { status: string };
  assert.equal(done.status, "done");

  assert.match(collab.preambleFor("bob"), /team mode="leader"/);
  assert.match(collab.preambleFor("bob"), /report to Alice/);
  bus.close();
});
