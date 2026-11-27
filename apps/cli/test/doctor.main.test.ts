import { test } from "node:test";
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { FakeBuddy } from "@buddy/testing";

const execFileAsync = promisify(execFile);
const cliDir = fileURLToPath(new URL("../", import.meta.url));

test("CLI entry: doctor --json against FakeBuddy", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-doctor-main-"));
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

  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "src/main.ts",
      "doctor",
      "--nodes-dir",
      dir,
      "--timeout",
      "6000",
      "--json",
    ],
    { cwd: cliDir, timeout: 20_000 },
  );

  const start = stdout.indexOf("{");
  assert.ok(start >= 0, `expected JSON, got: ${stdout}`);
  const result = JSON.parse(stdout.slice(start)) as {
    connected: boolean;
    buddies: unknown[];
    claim?: unknown;
    tools?: Array<{ name?: string }>;
    say?: unknown;
  };
  assert.equal(result.connected, true);
  assert.equal(result.buddies.length, 2);
  assert.ok(result.claim);
  assert.ok(result.tools?.some((tool) => tool.name === "lua"));
  assert.deepEqual(result.say, { ok: true });
});
