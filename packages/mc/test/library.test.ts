import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Library } from "../src/index.ts";

test("Library: memory, skills, todo", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-library-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  mkdirSync(join(root, "skills"), { recursive: true });
  writeFileSync(
    join(root, "skills", "mining.md"),
    "---\nname: mining\ndescription: how to find iron\n---\nDig down at y=16.",
    "utf8",
  );

  const lib = new Library({ root, agentId: "reason.test" });
  const tools = lib.localTools();

  const remembered = (await tools.memory({
    command: "remember",
    name: "base",
    description: "base at 0,64,0",
    type: "world",
    content: "chest by the north wall",
  })) as { success: boolean; message: string };
  assert.equal(remembered.success, true);
  assert.match(lib.memoryIndex(), /base \(world\): base at 0,64,0/);

  const recall = (await tools.memory({
    command: "recall",
    name: "base",
  })) as { success: boolean; message: string };
  assert.match(recall.message, /chest by the north wall/);

  assert.match(lib.skillsIndex(), /mining: how to find iron/);
  const skill = (await tools.skill({ skill: "mining" })) as {
    success: boolean;
    message: string;
  };
  assert.match(skill.message, /Dig down at y=16/);

  const plan = (await tools.todo({
    items: ["[>] dig iron", "[ ] smelt it"],
  })) as { success: boolean };
  assert.equal(plan.success, true);
  assert.deepEqual(lib.plan(), ["[>] dig iron", "[ ] smelt it"]);
  assert.throws(
    () => tools.todo({ items: ["[ ] no progress"] }),
    /exactly one item must be \[>\]/,
  );

  await tools.memory({ command: "forget", name: "base" });
  assert.equal(lib.memoryIndex(), "");
});
