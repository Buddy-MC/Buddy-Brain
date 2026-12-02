import assert from "node:assert/strict";
import test from "node:test";
import { SidekickController, SidekickLoop, type SidekickObservation } from "../src/index.ts";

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

test("loop observes, decides and dispatches exactly one action", async () => {
  const calls: string[] = [];
  const c = new SidekickController({ enabled: true });
  const loop = new SidekickLoop({
    controller: c,
    observe: () => obs({ owner: { id: "p", online: true, distance: 10 } }),
    execute: {
      follow: (a) => { calls.push(`follow:${a.owner}`); },
      walk: () => { calls.push("walk"); },
      pickup: (a) => { calls.push(`pickup:${a.target}`); },
      handoff: () => { calls.push("handoff"); },
      guard: () => { calls.push("guard"); },
      say: () => { calls.push("say"); },
      wait: () => { calls.push("wait"); },
      stop: () => { calls.push("stop"); },
    },
  });
  const action = await loop.tick();
  assert.equal(action?.type, "follow");
  assert.deepEqual(calls, ["follow:p"]);
});

test("loop reports observation errors and stays alive", async () => {
  const errors: unknown[] = [];
  const c = new SidekickController({ enabled: true });
  const loop = new SidekickLoop({
    controller: c,
    observe: () => { throw new Error("no body"); },
    execute: {
      follow: () => {}, walk: () => {}, pickup: () => {}, handoff: () => {},
      guard: () => {}, say: () => {}, wait: () => {}, stop: () => {},
    },
    onError: (error) => errors.push(error),
  });
  assert.equal(await loop.tick(), null);
  assert.equal(errors.length, 1);
});

test("loop stops when the controller emits stop", async () => {
  let stopped = false;
  const c = new SidekickController({ enabled: true });
  c.disable();
  const loop = new SidekickLoop({
    controller: c,
    observe: () => obs(),
    execute: {
      follow: () => {}, walk: () => {}, pickup: () => {}, handoff: () => {},
      guard: () => {}, say: () => {}, wait: () => {},
      stop: () => { stopped = true; },
    },
  });
  const action = await loop.tick();
  assert.equal(action?.type, "stop");
  assert.equal(stopped, true);
  assert.equal(await loop.tick(), null);
});
