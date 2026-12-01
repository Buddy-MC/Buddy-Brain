import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorldDiscovery } from "../src/world-discovery.ts";

function declaration(nodeId: string, port: number): string {
  return JSON.stringify({
    node_id: nodeId,
    endpoint: {
      transport_type: "tcp",
      address: { host: "127.0.0.1", port },
    },
    timestamp: Date.now() / 1000,
  });
}

test("WorldDiscovery lists Buddy peers without connecting to them", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-worlds-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "buddy-a.json"), declaration("buddy-a", 8766));
  writeFileSync(join(dir, "buddy-b.json"), declaration("buddy-b", 8767));
  writeFileSync(join(dir, "other.json"), declaration("not-a-hand", 9000));
  writeFileSync(join(dir, "brain.json"), declaration("buddy-brain-mf", 9100));

  const worlds = new WorldDiscovery(dir, "brain-test", "buddy");
  worlds.start();
  t.after(() => worlds.stop());

  assert.deepEqual(
    worlds.list().map((w) => [w.node_id, w.port]),
    [
      ["buddy-a", 8766],
      ["buddy-b", 8767],
    ],
  );

  writeFileSync(join(dir, "buddy-a.json"), declaration("buddy-a", 9766));
  const deadline = Date.now() + 2_500;
  while (Date.now() < deadline) {
    if (worlds.get("buddy-a")?.port === 9766) break;
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.equal(worlds.get("buddy-a")?.port, 9766);
  assert.equal(worlds.get("not-a-hand"), undefined);
});
