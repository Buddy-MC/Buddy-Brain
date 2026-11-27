import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "@buddy/core";
import { MspLink } from "@buddy/body";
import { SessionRegistry } from "@buddy/mc";
import { FakeBuddy } from "../../../packages/testing/src/index.ts";
import type { RuntimeConfig } from "../src/config.ts";
import { createProvider } from "../src/provider.ts";
import { Runtime } from "../src/server.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitFor<T>(
  fn: () => Promise<T | undefined>,
  what: string,
  timeoutMs = 5000,
): Promise<T> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const v = await fn();
    if (v !== undefined) return v;
    await delay(30);
  }
  throw new Error(`timeout waiting for ${what}`);
}

test("runtime: health, buddy roster, session input, history, kill", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "buddy-runtime-"));
  const fake = new FakeBuddy({
    nodesDir: dir,
    autoCompleteMs: 20,
    heartbeatMs: 50,
  });
  const ep = await fake.start();
  const link = new MspLink({
    nodesDir: dir,
    endpoint: { host: ep.host, port: ep.port },
  });
  await link.start();
  await link.waitForBuddy(5000);

  const config: RuntimeConfig = {
    endpoint: `${ep.host}:${ep.port}`,
    nodesDir: dir,
    storeRoot: join(dir, "store"),
    bodyId: "test-body",
    port: 0,
    model: "demo",
    baseURL: "",
    apiKey: "",
    compactAtTokens: 800_000,
    keepRecentMessages: 8,
    maxToolResultChars: 4_000,
    fakeBody: true,
    fakeProvider: true,
    configPath: join(dir, "config.json"),
  };
  const setup = createProvider(config);
  const bus = new EventBus();
  const registry = new SessionRegistry();
  const runtime = new Runtime({
    config,
    link,
    bus,
    registry,
    provider: setup.provider,
    providerKind: setup.kind,
    model: setup.model,
    fakeBody: true,
  });
  const { url } = await runtime.start();

  t.after(async () => {
    await runtime.stop();
    link.stop();
    fake.stop();
    bus.close();
    rmSync(dir, { recursive: true, force: true });
  });

  const health = await (await fetch(`${url}/api/health`)).json();
  assert.equal(health.connected, true);
  assert.equal(health.provider_ready, true);

  const roster = (await (await fetch(`${url}/api/buddies`)).json()) as {
    buddies: Array<{ companion: string; name: string }>;
  };
  assert.ok(roster.buddies.some((b) => b.name === "Alex"));

  const created = (await (
    await fetch(`${url}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companion: "Alex" }),
    })
  ).json()) as { session_id: string };
  assert.match(created.session_id, /^test-body:/);

  const sid = encodeURIComponent(created.session_id);
  const input = await fetch(`${url}/api/sessions/${sid}/input`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "dig a block" }),
  });
  assert.equal(input.status, 200);

  const history = await waitFor(async () => {
    const res = (await (
      await fetch(`${url}/api/sessions/${sid}/history`)
    ).json()) as {
      messages: Array<{ role: string; text: string }>;
    };
    return res.messages.length >= 2 ? res.messages : undefined;
  }, "owner + buddy history");
  assert.equal(history[0].role, "owner");
  assert.equal(history[0].text, "dig a block");
  assert.equal(history[1].role, "buddy");
  assert.ok(history[1].text.length > 0);

  const usageFile = join(config.storeRoot, "logs", "usage.jsonl");
  const usageText = await waitFor(async () => {
    try {
      const text = await readFile(usageFile, "utf8");
      return text.includes('"input_tokens"') ? text : undefined;
    } catch {
      return undefined;
    }
  }, "usage log");
  assert.match(usageText, /"session_id"/);
  assert.match(usageText, /"input_tokens"/);

  const eventFile = join(config.storeRoot, "logs", "events.jsonl");
  const eventText = await waitFor(async () => {
    try {
      const text = await readFile(eventFile, "utf8");
      return text.includes('"iface.input"') && text.includes('"ui.task"')
        ? text
        : undefined;
    } catch {
      return undefined;
    }
  }, "event log");
  assert.match(eventText, /"iface\.input"/);
  assert.match(eventText, /"ui\.task"/);

  const before = (await (
    await fetch(`${url}/api/sessions`)
  ).json()) as {
    sessions: Array<{ usage: { total_tokens: number } }>;
  };
  assert.ok(before.sessions[0].usage.total_tokens > 0);

  const killed = await fetch(`${url}/api/kill`, { method: "POST" });
  assert.equal(killed.status, 200);
  const sessions = (await (
    await fetch(`${url}/api/sessions`)
  ).json()) as { sessions: unknown[] };
  assert.equal(sessions.sessions.length, 0);

  // Re-opening the same Buddy must not inherit the previous runtime counters.
  const again = (await (
    await fetch(`${url}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ companion: "Alex" }),
    })
  ).json()) as { session_id: string; usage: { total_tokens: number } };
  assert.equal(again.session_id, created.session_id);
  assert.equal(again.usage.total_tokens, 0);
});
