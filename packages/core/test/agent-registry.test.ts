import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  AgentRegistry,
  localWorldKey,
  serverWorldKey,
} from "../src/agent-registry.ts";

test("agent root exists without a world binding", async () => {
  const dir = await mkdtemp(join(tmpdir(), "buddy-agent-registry-"));
  try {
    const registry = new AgentRegistry(dir);
    const agent = await registry.createAgent("大肥鱼");
    assert.equal(agent.displayName, "大肥鱼");
    assert.match(agent.id, /^ag_[0-9a-f]{12}$/);
    assert.notEqual(agent.id, "大肥鱼");
    assert.equal((await registry.listAgents()).length, 1);
    assert.deepEqual(await registry.listWorldBindings(agent.id), []);
    await assert.rejects(registry.createAgent("大肥鱼"), /already exists/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("body UUID is stable per agent and world, and worlds stay separate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "buddy-agent-registry-"));
  try {
    const registry = new AgentRegistry(dir);
    const agent = await registry.createAgent("大肥鱼");
    const local = localWorldKey("61e4dfb3-12d7-4095-97e2-2963b43c8521");
    const server = serverWorldKey("Play.Example.NET", 25565, "lobby");

    await registry.bindWorld(agent.id, local, "8f80dbbc-87cc-46d7-8726-8f28384c556b", {
      displayName: "BuddyWorld",
      kind: "neoforge",
    });
    await registry.bindWorld(agent.id, server, "11111111-2222-4333-8444-555555555555", {
      displayName: "Example",
      kind: "mineflayer",
    });

    assert.equal(
      (await registry.getWorldBinding(agent.id, local))?.bodyUuid,
      "8f80dbbc-87cc-46d7-8726-8f28384c556b",
    );
    assert.equal((await registry.listWorldBindings(agent.id)).length, 2);
    assert.notEqual(local, server);
    assert.equal(
      serverWorldKey("play.example.net", 25565, "lobby"),
      server,
      "server key normalizes host and ignores display names",
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("cannot bind a world to an agent that does not exist", async () => {
  const dir = await mkdtemp(join(tmpdir(), "buddy-agent-registry-"));
  try {
    const registry = new AgentRegistry(dir);
    await assert.rejects(
      registry.bindWorld("missing", localWorldKey("x"), "uuid"),
      /no such agent/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
