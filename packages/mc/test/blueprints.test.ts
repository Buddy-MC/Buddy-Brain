import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BlueprintLibrary } from "../src/blueprints.ts";

function writeDoc(
  root: string,
  id: string,
  name: string,
  size: [number, number, number],
  layers: number[][][],
): void {
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, "blueprint.json"),
    JSON.stringify({
      format: "buddy-blueprint/1",
      id,
      name,
      size,
      palette: ["minecraft:air", "minecraft:stone", "minecraft:oak_planks"],
      layers,
      materials: { "minecraft:stone": 1 },
      provenance: { file: `${id}.litematic`, format: "litematic", mc_version: 3955 },
      validation: { solid: 1, suspect_blocks: [], dropped: {} },
    }),
    "utf8",
  );
}

test("BlueprintLibrary: agent-private first, shared fallback", (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-blueprints-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateRoot = join(root, "agents", "arch", "blueprints");
  const sharedRoot = join(root, "blueprints");
  mkdirSync(privateRoot, { recursive: true });
  mkdirSync(sharedRoot, { recursive: true });

  writeDoc(privateRoot, "small", "Private Small", [3, 2, 3], [
    [[1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[2, 2, 2], [2, 0, 2], [2, 2, 2]],
  ]);
  writeDoc(sharedRoot, "small", "Shared Small", [3, 2, 3], [
    [[1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[2, 2, 2], [2, 0, 2], [2, 2, 2]],
  ]);
  writeDoc(sharedRoot, "global", "Global", [3, 2, 3], [
    [[1, 1, 1], [1, 0, 1], [1, 1, 1]],
    [[2, 2, 2], [2, 0, 2], [2, 2, 2]],
  ]);

  const lib = new BlueprintLibrary({ privateRoot, fallbackRoot: sharedRoot });
  const list = lib.list();
  assert.deepEqual(list.map((b) => b.id), ["global", "small"]);
  assert.equal(list.find((b) => b.id === "small")?.name, "Private Small");
  assert.equal(lib.info("small").size[0], 3);
  assert.equal(lib.info("small").chunks, 1);

  const built = lib.build("small", { x: 10, y: 20, z: 30 });
  assert.equal(built.chunk, 1);
  assert.match(built.lua, /buddy\.shape\.layer/);
  assert.match(built.lua, /x=10/);
  assert.match(built.lua, /minecraft:stone/);

  const plan = lib.plan("small");
  assert.equal(plan.id, "small");
  assert.ok(Object.keys(plan.raw).length > 0);
  const stock = lib.stockLua("small", [[1, 2, 3]]);
  assert.match(stock.lua, /buddy\.inv\.items/);
  assert.match(stock.lua, /buddy\.scan\.block/);
  assert.match(stock.lua, /x=1,y=2,z=3/);
});

test("BlueprintLibrary: large blueprints are chunked under the tool-result cap", (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-blueprint-chunks-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const privateRoot = join(root, "private");
  const layers: number[][][] = [];
  for (let y = 0; y < 12; y++) {
    const layer: number[][] = [];
    for (let z = 0; z < 12; z++) {
      layer.push(Array.from({ length: 24 }, (_, x) => (x + z + y) % 2 ? 1 : 2));
    }
    layers.push(layer);
  }
  writeDoc(privateRoot, "big", "Big", [24, 12, 12], layers);
  const lib = new BlueprintLibrary({ privateRoot });
  const info = lib.info("big");
  assert.ok(info.chunks > 1);
  const first = lib.build("big", { x: 0, y: 64, z: 0 }, 1);
  assert.ok(first.lua.length < 3000);
  const second = lib.build("big", { x: 0, y: 64, z: 0 }, 2);
  assert.equal(second.chunk, 2);
  assert.notEqual(second.from_y, first.from_y);
});
