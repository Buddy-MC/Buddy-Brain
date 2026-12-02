import assert from "node:assert/strict";
import test from "node:test";
import { FakeProvider } from "@buddy/llm";
import {
  DaydreamWorker,
  gatherDaydreamSnapshot,
  parseIdeas,
  type DaydreamSources,
} from "../src/index.ts";

function sources(at = 0): DaydreamSources {
  return {
    now: () => at,
    self: () => ({
      pos: [10, 64, 20],
      hp: 20,
      food: 16,
      held: "minecraft:iron_pickaxe",
      durability: "23/250",
      inventory: { "minecraft:bread": 3 },
      emptySlots: 7,
    }),
    owner: () => ({ online: true, activity: "mining", lastWords: "铁矿在哪" }),
    world: () => ({ time: "day", weather: "clear", danger: [] }),
    memory: () => ["home at 10,64,20"],
    experience: () => ["iron is under the hill"],
    todo: () => [],
    persona: () => "a farmer who likes cooking",
    recent: () => ["furnace finished 3 iron"],
  };
}

test("gathers a bounded snapshot", async () => {
  const snapshot = await gatherDaydreamSnapshot(sources(123));
  assert.equal(snapshot.at, 123);
  assert.equal(snapshot.self.durability, "23/250");
  assert.deepEqual(snapshot.memory, ["home at 10,64,20"]);
});

test("does not dream while the owner is active", async () => {
  let now = 1_000;
  const worker = new DaydreamWorker({
    provider: new FakeProvider([{ text: '{"ideas":[]}' }]),
    model: "fake",
    sources: sources(),
    idleMs: 100,
    cooldownMs: 100,
    now: () => now,
  });
  worker.noteOwnerInput(now);
  assert.equal(worker.canDream(), false);
  now += 101;
  assert.equal(worker.canDream(), true);
});

test("parses only evidenced, non-never ideas", () => {
  const ideas = parseIdeas(
    JSON.stringify({
      ideas: [
        {
          kind: "gather",
          title: "收番茄",
          why: "番茄熟了",
          evidence: ["番茄成熟"],
          risk: "safe",
          dedupeKey: "gather:tomato",
        },
        { title: "没有证据", why: "猜的", evidence: [] },
        {
          title: "打怪",
          why: "危险",
          evidence: ["附近有僵尸"],
          risk: "never",
        },
      ],
    }),
    42,
  );
  assert.equal(ideas.length, 1);
  assert.equal(ideas[0].title, "收番茄");
  assert.equal(ideas[0].createdAt, 42);
});

test("dream returns ideas and records the cooldown", async () => {
  let now = 10_000;
  const provider = new FakeProvider([
    {
      text: JSON.stringify({
        ideas: [
          {
            kind: "tool",
            title: "换一把镐",
            why: "铁镐快坏了",
            evidence: ["铁镐 23/250"],
            risk: "safe",
            dedupeKey: "tool:pickaxe",
          },
        ],
      }),
    },
  ]);
  const worker = new DaydreamWorker({
    provider,
    model: "fake",
    sources: sources(),
    idleMs: 100,
    cooldownMs: 500,
    now: () => now,
  });
  worker.noteOwnerInput(now);
  now += 101;
  const result = await worker.dream();
  assert.equal(result.ok, true);
  assert.equal(result.ideas.length, 1);
  assert.equal(worker.canDream(), false);
  assert.equal(provider.requests.length, 1);
});
