import assert from "node:assert/strict";
import test from "node:test";
import { SidekickController, type SidekickObservation } from "../src/index.ts";

function obs(patch: Partial<SidekickObservation> = {}): SidekickObservation {
  return {
    owner: { id: "player@abc", online: true, distance: 2 },
    drops: [],
    threats: [],
    ...patch,
  };
}

test("off does nothing", () => {
  const c = new SidekickController();
  assert.deepEqual(c.next(obs()), { type: "stop" });
});

test("follows when the owner is beyond catch-up distance", () => {
  const c = new SidekickController({ enabled: true });
  assert.deepEqual(c.next(obs({ owner: { id: "p", online: true, distance: 10 } })), {
    type: "follow",
    owner: "p",
    distance: 3,
    seconds: 5,
  });
  assert.equal(c.getState(), "catching_up");
});

test("warns on low owner hp before collecting", () => {
  const c = new SidekickController({ enabled: true });
  assert.deepEqual(
    c.next(obs({ owner: { id: "p", online: true, distance: 2, lowHp: true } })),
    { type: "say", text: "你血量很低，先退一下。" },
  );
});

test("guards only when enabled and owner is attacked", () => {
  const c = new SidekickController({ enabled: true, guard: true });
  assert.deepEqual(
    c.next(obs({ owner: { id: "p", online: true, distance: 2, attackedBy: "zombie@1" } })),
    { type: "guard", target: "zombie@1" },
  );
});

test("handoff is preferred over pickups", () => {
  const c = new SidekickController({ enabled: true });
  assert.deepEqual(
    c.next(obs({ handoff: { item: "minecraft:iron_pickaxe" } })),
    { type: "handoff", item: "minecraft:iron_pickaxe", count: undefined },
  );
});

test("does not pick up owner-dropped items by default", () => {
  const c = new SidekickController({ enabled: true });
  const action = c.next(obs({
    drops: [
      { id: "item@1", item: "minecraft:dirt", distance: 2, ownerDropped: true },
      { id: "item@2", item: "minecraft:coal", distance: 3 },
    ],
  }));
  assert.deepEqual(action, { type: "pickup", target: "item@2" });
});

test("waits when owner is offline or too far", () => {
  const offline = new SidekickController({ enabled: true });
  assert.deepEqual(offline.next(obs({ owner: { id: "p", online: false, distance: 0 } })), {
    type: "wait",
    seconds: 2,
  });
  const far = new SidekickController({ enabled: true, maxDistance: 10 });
  assert.deepEqual(far.next(obs({ owner: { id: "p", online: true, distance: 11 } })), {
    type: "say",
    text: "太远了，我追不上。",
  });
});
