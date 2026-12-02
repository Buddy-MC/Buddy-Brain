import assert from "node:assert/strict";
import test from "node:test";
import { parseBuddyState } from "../src/index.ts";

test("parses the bounded runtime state fields", () => {
  const parsed = parseBuddyState(`<runtime_state>
    <now day="9" t="14:29"/>
    <current_task id="t1" tool="buddy.move.walk" state="running">walking to the mine</current_task>
    <inventory>carrying=minecraft:bread x3, minecraft:iron_ingot x12
empty slots=7 of 36
holding (already counted above)=main minecraft:iron_pickaxe, off minecraft:shield</inventory>
    <worn>netherite_backpack</worn>
    <nearby>zombie@1 at 4 blocks</nearby>
  </runtime_state>`);
  assert.equal(parsed.world.time, "day 9 14:29");
  assert.equal(parsed.self.emptySlots, 7);
  assert.equal(parsed.self.inventory?.["minecraft:bread"], 3);
  assert.equal(parsed.self.inventory?.["minecraft:iron_ingot"], 12);
  assert.equal(parsed.self.held, "minecraft:iron_pickaxe");
  assert.equal(parsed.self.offhand, "minecraft:shield");
  assert.equal(parsed.self.currentTask, "walking to the mine");
  assert.deepEqual(parsed.world.danger, ["hostile nearby"]);
});

test("missing fields stay undefined", () => {
  const parsed = parseBuddyState("<runtime_state></runtime_state>");
  assert.equal(parsed.self.emptySlots, undefined);
  assert.equal(parsed.self.inventory, undefined);
  assert.equal(parsed.world.time, undefined);
});
