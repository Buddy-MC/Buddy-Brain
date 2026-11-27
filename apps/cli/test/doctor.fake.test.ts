import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBuddy } from "@buddy/testing";
import { runDoctor } from "../src/doctor.ts";

test("doctor: connects to FakeBuddy, claims, reads state/tools, says", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-doctor-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: 20,
    heartbeatMs: 50,
  });
  await fake.start();

  t.after(() => {
    fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  const result = await runDoctor({
    nodesDir: dir,
    timeoutMs: 5000,
  });

  assert.equal(result.connected, true);
  assert.ok(result.peers.includes("buddy"));
  assert.equal(result.buddies.length, 2);
  assert.ok(result.claim);
  assert.ok(
    (result.tools ?? []).some(
      (tool) => (tool as { name?: string }).name === "lua",
    ),
    "buddy_tools should include lua",
  );
  assert.match(result.state ?? "", /<runtime_state>/);
  assert.deepEqual(result.say, { ok: true });
});
