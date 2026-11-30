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

test("Library: memory/experience split migrates lessons and retrieves by trigger", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-experience-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const agentId = "reason.m4-experience";
  const first = new Library({ root, agentId });
  writeFileSync(
    join(first.dir, "memory.json"),
    JSON.stringify({
      notes: [
        {
          name: "base",
          description: "base at 0,64,0",
          type: "world",
          content: "chest by the north wall",
          day: 1,
        },
        {
          name: "dont-dig-my-own-build",
          description: "Never dig through my own build",
          type: "lesson",
          content: "day 8: a walk tunnelled through the house",
          day: 1,
        },
      ],
    }),
    "utf8",
  );

  const lib = new Library({ root, agentId });
  assert.match(lib.memoryIndex(), /base \(world\): base at 0,64,0/);
  assert.doesNotMatch(lib.memoryIndex(), /dont-dig-my-own-build/);
  assert.match(lib.experienceIndex(), /dont-dig-my-own-build \[safety\]/);

  const tools = lib.localTools();
  const recalled = (await tools.experience({
    command: "recall",
    query: "build",
  })) as { success: boolean; message: string };
  assert.equal(recalled.success, true);
  assert.match(recalled.message, /Never dig through my own build/);

  const remembered = (await tools.experience({
    command: "remember",
    name: "large-build-checklist",
    trigger: ["build", "large_project"],
    lesson: "check tools/materials/space before starting",
    procedure: ["list materials", "check tools", "check food and light"],
    severity: "safety",
  })) as { success: boolean };
  assert.equal(remembered.success, true);
  assert.match(lib.experienceIndex(), /large-build-checklist \[safety\]/);

  const restarted = new Library({ root, agentId });
  assert.match(restarted.experienceIndex(), /large-build-checklist/);
  assert.doesNotMatch(restarted.memoryIndex(), /dont-dig-my-own-build/);
});

test("Library: world memory is isolated and legacy world notes migrate", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-world-memory-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const agentId = "reason.world-memory";
  const rootLib = new Library({ root, agentId });
  writeFileSync(
    join(rootLib.dir, "memory.json"),
    JSON.stringify({
      notes: [
        { name: "owner-pref", description: "likes spruce", type: "owner", day: 1 },
        { name: "old-world", description: "old base at 0,64,0", type: "world", day: 1 },
      ],
    }),
    "utf8",
  );

  const a = new Library({ root, agentId, worldKey: "srv:world-a" });
  const b = new Library({ root, agentId, worldKey: "srv:world-b" });
  assert.match(a.memoryIndex(), /old-world/);
  assert.doesNotMatch(b.memoryIndex(), /old-world/);
  assert.match(a.memoryIndex(), /owner-pref/);
  assert.match(b.memoryIndex(), /owner-pref/);

  const at = a.localTools();
  const bt = b.localTools();
  await at.memory({ command: "remember", name: "base-a", description: "A base", type: "world" });
  await bt.memory({ command: "remember", name: "base-b", description: "B base", type: "world" });
  await at.memory({ command: "remember", name: "shared-owner", description: "owner likes stone", type: "owner" });

  assert.match(a.memoryIndex(), /base-a/);
  assert.doesNotMatch(a.memoryIndex(), /base-b/);
  assert.match(b.memoryIndex(), /base-b/);
  assert.doesNotMatch(b.memoryIndex(), /base-a/);

  // A root owner fact written by another session is visible on the next load,
  // while B still does not see A's world facts.
  const b2 = new Library({ root, agentId, worldKey: "srv:world-b" });
  assert.match(b2.memoryIndex(), /shared-owner/);
  assert.match(b2.memoryIndex(), /base-b/);
  assert.doesNotMatch(b2.memoryIndex(), /base-a/);
  assert.notEqual(a.worldDir, b.worldDir);
});
