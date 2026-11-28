import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FakeBuddy } from "../../testing/src/index.ts";
import { MspLink } from "../src/index.ts";

test("MspLink: learns a suffixed body node id from the peer prefix", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-msp-suffix-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    nodeId: "buddy-ab12",
    autoCompleteMs: null,
  });
  const endpoint = await fake.start();
  const link = new MspLink({
    nodesDir: dir,
    nodeId: "brain-test",
    peerId: "buddy",
    endpoint: { host: endpoint.host, port: endpoint.port },
    reconnectBaseMs: 50,
    reconnectMaxMs: 200,
  });
  t.after(() => {
    link.stop();
    fake.stop();
    rmSync(dir, { recursive: true, force: true });
  });

  await link.start();
  await link.waitForBuddy(5_000);
  assert.deepEqual(link.connections(), ["buddy-ab12"]);

  const listed = (await link.call("buddy_list", {}, 5_000)) as {
    buddies?: unknown[];
  };
  assert.ok(Array.isArray(listed.buddies));
  assert.ok((listed.buddies?.length ?? 0) > 0);
});
