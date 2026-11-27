import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { homedir } from "node:os";
import { join } from "node:path";
import {
  EventBus,
  createEvent,
  newId,
  type Event,
  type Mailbox,
} from "@buddy/core";
import { OpenAICompatProvider } from "@buddy/llm";
import { MspLink } from "@buddy/body";
import { BuddySession } from "@buddy/mc";
import { parseEndpoint } from "./doctor.ts";

export interface ChatOptions {
  companion?: string;
  endpoint?: string;
  nodesDir?: string;
  model?: string;
  apiKey?: string;
  baseURL?: string;
  storeRoot?: string;
  timeoutMs?: number;
}

interface BuddyInfo {
  companion: string;
  name: string;
  claimed_by?: string;
}

export async function runChat(opts: ChatOptions = {}): Promise<void> {
  const nodesDir = opts.nodesDir ?? join(homedir(), ".msp", "nodes");
  const endpoint = opts.endpoint ?? "127.0.0.1:8766";
  const timeoutMs = opts.timeoutMs ?? 10_000;

  const link = new MspLink({
    nodesDir,
    endpoint: parseEndpoint(endpoint),
  });
  await link.start();
  try {
    await link.waitForBuddy(timeoutMs);
  } catch (err) {
    link.stop();
    throw err;
  }

  let buddies: BuddyInfo[];
  try {
    const res = (await link.call("buddy_list")) as { buddies?: BuddyInfo[] };
    buddies = res.buddies ?? [];
  } catch (err) {
    link.stop();
    throw err;
  }
  const target = chooseCompanion(buddies, opts.companion);
  if (!target) {
    link.stop();
    throw new Error(
      "no buddies online; summon one in game, or run `buddy doctor` first",
    );
  }

  const model = opts.model ?? process.env.DEEPSEEK_MODEL ?? "deepseek-flash";
  const apiKey = opts.apiKey ?? process.env.DEEPSEEK_API_KEY ?? "";
  if (!apiKey) {
    link.stop();
    throw new Error(
      "DEEPSEEK_API_KEY is not set; export it or pass --api-key",
    );
  }
  const provider = new OpenAICompatProvider({
    apiKey,
    baseURL:
      opts.baseURL ??
      process.env.DEEPSEEK_BASE_URL ??
      "https://api.deepseek.com",
    model,
  });

  const bus = new EventBus();
  const session = new BuddySession({
    bodyId: "local",
    companionId: target.companion,
    link,
    bus,
    provider,
    model,
    storeRoot: opts.storeRoot,
  });

  const iface = bus.attach("iface", {
    id: "iface",
    publishAllow: [
      { type: "worker.input", target: session.reasonId },
      { type: "worker.abort", target: session.reasonId },
    ],
    subscribeAllow: [{ type: "reason.*" }, { type: "ui.*" }],
  });

  const ac = new AbortController();
  let closed = false;
  void printEvents(iface, () => closed);

  try {
    await session.start(ac.signal);
  } catch (err) {
    closed = true;
    bus.close();
    link.stop();
    throw err;
  }

  stdout.write(
    `Buddy chat · ${target.name} (${target.companion.slice(0, 8)})\n` +
      `model ${model} · /help for commands\n`,
  );

  const rl = createInterface({ input: stdin, output: stdout });
  try {
    while (true) {
      const line = (await rl.question("> ")).trim();
      if (!line) continue;
      if (line === "/quit" || line === "/exit") break;
      if (line === "/help") {
        stdout.write(
          "/stop   abort the current reasoning round and cancel the body task\n" +
            "/state  read the body's runtime state\n" +
            "/quit   leave\n",
        );
        continue;
      }
      if (line === "/stop") {
        bus.send(
          createEvent("worker.abort", "iface", {}, { traceId: newId() }),
          [session.reasonId],
        );
        continue;
      }
      if (line === "/state") {
        try {
          const state = (await link.call("buddy_state", {
            companion: target.companion,
          })) as { text?: string | null };
          stdout.write(`${state.text ?? "(no state)"}\n`);
        } catch (err) {
          stdout.write(`state error: ${errorMessage(err)}\n`);
        }
        continue;
      }
      bus.send(
        createEvent(
          "worker.input",
          "iface",
          { text: line, input_mode: "append" },
          { traceId: newId() },
        ),
        [session.reasonId],
      );
    }
  } finally {
    rl.close();
    closed = true;
    ac.abort();
    await session.stop().catch(() => undefined);
    bus.close();
    link.stop();
    stdout.write("\nbye\n");
  }
}

function chooseCompanion(
  buddies: BuddyInfo[],
  requested?: string,
): BuddyInfo | undefined {
  if (!requested) return buddies[0];
  const byId = buddies.find((b) => b.companion === requested);
  if (byId) return byId;
  const byName = buddies.filter(
    (b) => b.name.toLowerCase() === requested.toLowerCase(),
  );
  return byName.length === 1 ? byName[0] : undefined;
}

async function printEvents(
  mailbox: Mailbox<Event>,
  isClosed: () => boolean,
): Promise<void> {
  let printed = false;
  while (!isClosed()) {
    const evt = await mailbox.next();
    if (!evt) return;
    switch (evt.type) {
      case "reason.text_delta": {
        const text = (evt.payload as { text?: string }).text ?? "";
        if (text) {
          stdout.write(text);
          printed = true;
        }
        break;
      }
      case "reason.response": {
        const content =
          (evt.payload as { content?: string[] }).content ?? [];
        if (!printed && content.length > 0) stdout.write(content.join(""));
        stdout.write("\n");
        printed = false;
        break;
      }
      case "reason.end":
        if (printed) stdout.write("\n");
        printed = false;
        break;
      case "reason.interrupted":
        stdout.write(
          `\n[interrupted: ${
            (evt.payload as { reason?: string }).reason ?? "unknown"
          }]\n`,
        );
        printed = false;
        break;
      case "reason.usage": {
        const p = evt.payload as {
          input_tokens?: number;
          output_tokens?: number;
          model?: string;
        };
        stdout.write(
          `\n[tokens ${p.input_tokens ?? "?"} in / ${p.output_tokens ?? "?"} out · ${p.model ?? "?"}]\n`,
        );
        break;
      }
      case "ui.task":
        printTask(evt.payload as Record<string, unknown>);
        break;
      default:
        break;
    }
  }
}

function printTask(p: Record<string, unknown>): void {
  const path = String(p.path ?? "");
  const state = String(p.state ?? "");
  const id = String(p.task_id ?? "?");
  const tool = String(p.tool ?? "?");
  if (path === "buddy.task" && state === "started") {
    stdout.write(`\n[task ${id}] ${tool} started\n`);
    return;
  }
  if (path === "buddy.task.result") {
    const elapsed = Number(p.elapsed_ms ?? 0);
    const err = typeof p.error === "string" ? `: ${p.error}` : "";
    stdout.write(`\n[task ${id}] ${tool} ${state} (${elapsed}ms)${err}\n`);
    return;
  }
  if (path === "buddy.task.progress" && typeof p.state_text === "string") {
    stdout.write(`\n[task ${id}] ${String(p.state_text).slice(0, 200)}\n`);
  }
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
