import { test } from "node:test";
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  createEvent,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { FakeProvider } from "@buddy/llm";
import { ReasonWorker } from "@buddy/reason";
import { Library } from "../src/index.ts";

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

async function takeWhere(
  mailbox: Mailbox<Event>,
  pred: (evt: Event) => boolean,
  what: string,
  timeoutMs = 3000,
): Promise<Event> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const evt = mailbox.take();
    if (evt && pred(evt)) return evt;
    await delay(5);
  }
  throw new Error(`timeout waiting for: ${what}`);
}

test("ReasonWorker: memory is a local tool; index is injected on change", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "buddy-library-reason-"));
  const lib = new Library({ root, agentId: "reason.test" });
  const bus = new EventBus();
  const ui = bus.attach("ui.test", {
    id: "ui.test",
    publishAllow: [{ type: "worker.input", target: "reason.test" }],
    subscribeAllow: [{ type: "reason.*" }],
  });
  const provider = new FakeProvider([
    {
      toolCalls: [
        {
          id: "m1",
          name: "memory",
          arguments: {
            command: "remember",
            name: "base",
            description: "base at 0,64,0",
            type: "world",
          },
        },
      ],
    },
    { text: "done" },
  ]);
  const reason = new ReasonWorker({
    id: "reason.test",
    bus,
    provider,
    model: "fake",
    systemPrompt: "test",
    tools: lib.tools(),
    toolTargets: {},
    localTools: lib.localTools(),
    preamble: () => lib.memoryIndex(),
  });
  const ac = new AbortController();
  await reason.start(ac.signal);
  t.after(async () => {
    ac.abort();
    await reason.stop();
    bus.close();
    rmSync(root, { recursive: true, force: true });
  });

  bus.send(
    createEvent("worker.input", "ui.test", {
      text: "remember the base",
      input_mode: "append",
    }),
    ["reason.test"],
  );

  const end = Date.now() + 3000;
  while (provider.requests.length < 2 && Date.now() < end) await delay(10);
  assert.equal(provider.requests.length, 2);

  const second = provider.requests[1];
  const allText = second.messages
    .flatMap((m) => m.content)
    .map((b) => ("text" in b ? b.text : ""))
    .join("\n");
  assert.match(allText, /<memory>/);
  assert.match(allText, /base \(world\): base at 0,64,0/);
  assert.match(lib.memoryIndex(), /base/);

  await takeWhere(
    ui,
    (e) =>
      e.type === "reason.response" &&
      (e.payload as { content?: string[] }).content?.includes("done") === true,
    "done response",
  );
});
