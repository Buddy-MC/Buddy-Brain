import { join } from "node:path";
import { EventBus } from "@buddy/core";
import { MspLink } from "@buddy/body";
import { SessionRegistry } from "@buddy/mc";
import { loadConfig, parseEndpoint, type RuntimeConfig } from "./config.ts";
import { createProvider } from "./provider.ts";
import { Runtime } from "./server.ts";

const HELP = `Buddy runtime — one MSP body, many Buddy sessions

Usage: node apps/runtime/src/main.ts [options]

  --endpoint host:port   MSP endpoint of the Buddy client (default 127.0.0.1:8766)
  --port n               HTTP/SSE port for the UI (default 8790)
  --nodes-dir path       MSP discovery directory (default ~/.msp/nodes)
  --store-root path      transcript/state root (default ~/.buddy)
  --body-id id           logical body id (default local)
  --model name           LLM model (default deepseek-flash)
  --base-url url         OpenAI-compatible base URL (default https://api.deepseek.com)
  --compact-at-tokens n  compact context at this prompt size (default 800000)
  --keep-recent n        messages kept verbatim after compaction (default 8)
  --max-tool-result-chars n  cap tool results in transcript (default 4000)
  --fake-body            run a FakeBuddy instead of Minecraft (UI demo)
  --fake-provider        use the offline demo provider
  -h, --help             this help

Environment: DEEPSEEK_API_KEY, BUDDY_ENDPOINT, BUDDY_PORT,
BUDDY_NODES_DIR, BUDDY_STORE_ROOT, BUDDY_COMPACT_AT_TOKENS,
BUDDY_KEEP_RECENT_MESSAGES, BUDDY_MAX_TOOL_RESULT_CHARS,
BUDDY_FAKE_BODY, BUDDY_FAKE_PROVIDER.
Config file: ~/.buddy/config.json (provider/runtime sections).
`;

async function main(): Promise<void> {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    process.stdout.write(HELP);
    return;
  }

  watchParent();

  const config = await loadConfig(process.argv.slice(2));
  const bus = new EventBus();
  const registry = new SessionRegistry();
  const setup = createProvider(config);

  let fake: import("@buddy/testing").FakeBuddy | undefined;
  let endpoint = parseEndpoint(config.endpoint);
  if (config.fakeBody) {
    // Keep the fake `buddy` node out of the real client's discovery directory;
    // both nodes use the same id and would otherwise fight over the name.
    config.nodesDir = join(config.nodesDir, "demo");
    const { FakeBuddy } = await import("@buddy/testing");
    fake = new FakeBuddy({
      nodesDir: config.nodesDir,
      host: "127.0.0.1",
      port: 0,
      autoCompleteMs: 60,
      heartbeatMs: 500,
    });
    const ep = await fake.start();
    endpoint = { host: ep.host, port: ep.port };
    config.endpoint = `${ep.host}:${ep.port}`;
  }

  const link = new MspLink({
    nodesDir: config.nodesDir,
    endpoint,
    nodeId: config.mspNodeId,
    peerId: config.mspPeerId,
  });
  await link.start();

  const runtime = new Runtime({
    config,
    link,
    bus,
    registry,
    provider: setup.provider,
    providerKind: setup.kind,
    model: setup.model,
    fakeBody: config.fakeBody,
  });
  const { url } = await runtime.start();

  process.stdout.write(
    [
      "Buddy runtime",
      `  ui      ${url}  (SSE /api/events)`,
      `  body    ${config.endpoint}${config.fakeBody ? "  [fake]" : ""}`,
      `  model   ${setup.model}  [${setup.kind}]`,
      `  store   ${config.storeRoot}`,
      "",
    ].join("\n"),
  );

  if (!setup.provider) {
    process.stdout.write(
      "  note: DEEPSEEK_API_KEY is not set; sessions cannot start until it is.\n\n",
    );
  }

  if (config.fakeBody) {
    await link.waitForBuddy(5_000).catch(() => undefined);
  } else {
    await link.waitForBuddy(1_500).catch(() => {
      process.stdout.write(
        "  waiting for Minecraft/Buddy (auto-reconnect is on)\n\n",
      );
    });
  }

  await waitForShutdown(runtime, link, fake, bus, config);
}

async function waitForShutdown(
  runtime: Runtime,
  link: MspLink,
  fake: import("@buddy/testing").FakeBuddy | undefined,
  bus: EventBus,
  config: RuntimeConfig,
): Promise<void> {
  const shutdown = async (signal: string) => {
    process.stdout.write(`\n${signal}; stopping sessions...\n`);
    await runtime.stop().catch(() => undefined);
    fake?.stop();
    link.stop();
    bus.close();
    process.stdout.write(`stopped (${config.bodyId})\n`);
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  await new Promise<void>(() => {
    // The HTTP server keeps the process alive until a signal arrives.
  });
}

/**
 * The installed desktop app sets BUDDY_PARENT_PID. If that process disappears
 * without running normal cleanup (Task Manager, crash), exit instead of
 * becoming a ghost runtime holding 8790.
 */
function watchParent(): void {
  const raw = process.env.BUDDY_PARENT_PID;
  if (!raw) return;
  const parent = Number(raw);
  if (!Number.isInteger(parent) || parent <= 0) return;
  const timer = setInterval(() => {
    try {
      process.kill(parent, 0);
    } catch {
      process.stderr.write("[buddy-runtime] parent process is gone; exiting\n");
      process.exit(0);
    }
  }, 2_000);
  timer.unref?.();
}

main().catch((err) => {
  process.stderr.write(
    `buddy runtime failed: ${err instanceof Error ? err.stack ?? err.message : String(err)}\n`,
  );
  process.exit(1);
});
