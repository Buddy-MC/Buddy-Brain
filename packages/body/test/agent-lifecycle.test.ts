import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRegistry } from "@buddy/core";
import { AgentLifecycle, type LifecycleLink } from "../src/agent-lifecycle.ts";

class FakeLink implements LifecycleLink {
  createCalls = 0;
  despawnCalls = 0;
  bodies: Array<{ companion: string; name: string }> = [];
  worldKey = "mc:test-world";

  async call(tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
    switch (tool) {
      case "buddy_world":
        return {
          connected: true,
          world_key: this.worldKey,
          display_name: "TestWorld",
          kind: "neoforge",
          account_model: "generated-body",
          persistence: "local-playerdata",
          online: this.bodies.length,
          capabilities: ["status", "move"],
        };
      case "buddy_list":
        return { buddies: [...this.bodies] };
      case "buddy_create": {
        this.createCalls++;
        const name = String(args.name);
        if (!this.bodies.some((b) => b.name === name)) {
          this.bodies.push({ companion: `uuid-${name}`, name });
        }
        return { ok: true };
      }
      case "buddy_claim":
        return { ok: true, companion: args.companion };
      case "buddy_despawn": {
        this.despawnCalls++;
        this.bodies = this.bodies.filter((b) => b.companion !== args.companion);
        return { ok: true };
      }
      default:
        throw new Error(`unexpected tool ${tool}`);
    }
  }
}

test("enter binds a body UUID; re-enter reuses it; exit only logs out", async () => {
  const dir = await mkdtemp(join(tmpdir(), "buddy-lifecycle-"));
  try {
    const registry = new AgentRegistry(dir);
    const link = new FakeLink();
    const lifecycle = new AgentLifecycle({ link, registry, pollMs: 5 });
    const agent = await lifecycle.createAgent("大肥鱼");

    const first = await lifecycle.enter(agent.id);
    assert.equal(first.world.worldKey, "mc:test-world");
    assert.equal(first.binding.bodyUuid, "uuid-大肥鱼");
    assert.equal(link.createCalls, 1);

    const second = await lifecycle.enter(agent.id);
    assert.equal(second.binding.bodyUuid, first.binding.bodyUuid);
    assert.equal(
      link.createCalls,
      2,
      "enter always calls buddy_create; it is idempotent for a live body",
    );

    assert.equal(await lifecycle.exit(agent.id, "mc:test-world"), true);
    assert.equal(link.despawnCalls, 1);
    assert.equal(link.bodies.length, 0);

    const third = await lifecycle.enter(agent.id);
    assert.equal(third.binding.bodyUuid, first.binding.bodyUuid, "re-enter keeps body UUID");
    assert.equal(link.createCalls, 3, "dormant body is summoned back by name");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("enter rejects the wrong world and keeps worlds separate", async () => {
  const dir = await mkdtemp(join(tmpdir(), "buddy-lifecycle-"));
  try {
    const registry = new AgentRegistry(dir);
    const link = new FakeLink();
    const lifecycle = new AgentLifecycle({ link, registry, pollMs: 5 });
    const agent = await lifecycle.createAgent("大肥鱼");

    await assert.rejects(lifecycle.enter(agent.id, "mc:other"), /world mismatch/);
    assert.equal(link.createCalls, 0);

    await lifecycle.enter(agent.id);
    link.worldKey = "mc:second-world";
    const second = await lifecycle.enter(agent.id);
    assert.equal(second.binding.bodyUuid, "uuid-大肥鱼");
    assert.equal((await registry.listWorldBindings(agent.id)).length, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
