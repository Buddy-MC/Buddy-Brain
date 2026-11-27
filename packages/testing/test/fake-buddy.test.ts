import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MSPNode } from "@buddy/msp";
import { FakeBuddy } from "../src/index.ts";

async function waitFor(
  fn: () => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("FakeBuddy: tools, claim ownership, and a held lua task", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-fake-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: null,
    heartbeatMs: 25,
  });
  await fake.start();

  const brain = new MSPNode("buddy-brain", {
    nodesDir: dir,
    connectPolicy: "lazy",
  });
  await brain.start();

  t.after(() => {
    brain.stop();
    fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await waitFor(
    () => brain.connections().includes("buddy"),
    5000,
    "brain connected to fake buddy",
  );

  const list = await brain.call("buddy", "buddy_list", {}, 5000);
  assert.equal(list.is_error, false);
  const buddies = (list.unwrap() as { buddies: unknown[] }).buddies;
  assert.equal(buddies.length, 2);

  const claim = await brain.call("buddy", "buddy_claim", { companion: "Alex" }, 5000);
  assert.equal(claim.is_error, false);

  const say = await brain.call(
    "buddy",
    "buddy_say",
    { companion: "Alex", text: "hello from the test" },
    5000,
  );
  assert.equal(say.is_error, false);

  const denied = await brain.call(
    "buddy",
    "buddy_say",
    { companion: "Steve", text: "should be rejected" },
    5000,
  );
  assert.equal(denied.is_error, true);

  const submit = await brain.call(
    "buddy",
    "buddy_do",
    { companion: "Alex", tool: "lua", args: { code: "buddy.status.self()" } },
    5000,
  );
  assert.equal(submit.is_error, false);
  const { task_id } = submit.unwrap() as { task_id: string };
  assert.match(task_id, /^t-\d+$/);

  await waitFor(
    () => fake.getTask(task_id).state === "running",
    2000,
    "task running",
  );
  fake.completeTask(task_id, { success: true, message: "done" });
  await waitFor(
    () => fake.getTask(task_id).state === "done",
    2000,
    "task done",
  );

  const task = await brain.call("buddy", "buddy_task", { task_id }, 5000);
  assert.equal(task.is_error, false);
  assert.equal((task.unwrap() as { state: string }).state, "done");
});
