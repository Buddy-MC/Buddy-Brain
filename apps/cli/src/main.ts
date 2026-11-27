#!/usr/bin/env node
import { formatDoctorResult, runDoctor, type DoctorOptions } from "./doctor.ts";
import { runChat, type ChatOptions } from "./chat.ts";

const argv = process.argv.slice(2);
const command = argv[0];

function usage(): string {
  return `buddy — Minecraft agent runtime

Usage:
  buddy doctor [options]
  buddy chat [options]

Options for doctor:
  --endpoint <host:port>   Buddy MSP endpoint (default 127.0.0.1:8766)
  --nodes-dir <path>       MSP discovery directory (default ~/.msp/nodes)
  --timeout <ms>           Connect/call timeout (default 10000)
  --json                   Print the result as JSON
  --no-claim               Don't claim the first buddy
  --no-say                 Don't speak after claiming

Options for chat:
  --companion <name|uuid>  Buddy to drive (default: first online)
  --endpoint <host:port>   Buddy MSP endpoint (default 127.0.0.1:8766)
  --nodes-dir <path>       MSP discovery directory (default ~/.msp/nodes)
  --model <id>             Model (default deepseek-flash)
  --api-key <key>          DeepSeek API key (default $DEEPSEEK_API_KEY)
  --base-url <url>         Provider base URL (default https://api.deepseek.com)
  --store-root <path>      Agent store root (default ~/.buddy)
  --timeout <ms>           Connect timeout (default 10000)

Examples:
  node apps/cli/src/main.ts doctor
  node apps/cli/src/main.ts doctor --endpoint 127.0.0.1:8766 --json
  node apps/cli/src/main.ts chat --companion Alex
`;
}

function parseDoctorArgs(args: string[]): { opts: DoctorOptions; json: boolean } {
  const opts: DoctorOptions = {};
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    switch (a) {
      case "--endpoint":
        opts.endpoint = args[++i];
        break;
      case "--nodes-dir":
        opts.nodesDir = args[++i];
        break;
      case "--timeout":
        opts.timeoutMs = Number(args[++i]);
        break;
      case "--json":
        json = true;
        break;
      case "--no-claim":
        opts.claim = false;
        break;
      case "--no-say":
        opts.say = false;
        break;
      case "-h":
      case "--help":
        process.stdout.write(usage());
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${a}`);
    }
  }
  if (opts.timeoutMs !== undefined && !Number.isFinite(opts.timeoutMs)) {
    throw new Error("--timeout must be a number");
  }
  return { opts, json };
}

function parseChatArgs(args: string[]): ChatOptions {
  const opts: ChatOptions = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    switch (a) {
      case "--companion":
        opts.companion = args[++i];
        break;
      case "--endpoint":
        opts.endpoint = args[++i];
        break;
      case "--nodes-dir":
        opts.nodesDir = args[++i];
        break;
      case "--model":
        opts.model = args[++i];
        break;
      case "--api-key":
        opts.apiKey = args[++i];
        break;
      case "--base-url":
        opts.baseURL = args[++i];
        break;
      case "--store-root":
        opts.storeRoot = args[++i];
        break;
      case "--timeout":
        opts.timeoutMs = Number(args[++i]);
        break;
      case "-h":
      case "--help":
        process.stdout.write(usage());
        process.exit(0);
        break;
      default:
        throw new Error(`unknown argument: ${a}`);
    }
  }
  if (opts.timeoutMs !== undefined && !Number.isFinite(opts.timeoutMs)) {
    throw new Error("--timeout must be a number");
  }
  return opts;
}

if (command === "doctor") {
  try {
    const { opts, json } = parseDoctorArgs(argv.slice(1));
    const result = await runDoctor(opts);
    if (json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(`${formatDoctorResult(result)}\n`);
    }
  } catch (err) {
    process.stderr.write(
      `buddy doctor: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  }
} else if (command === "chat") {
  try {
    const opts = parseChatArgs(argv.slice(1));
    await runChat(opts);
  } catch (err) {
    process.stderr.write(
      `buddy chat: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exitCode = 1;
  }
} else if (command === "help" || command === "--help" || command === "-h") {
  process.stdout.write(usage());
} else if (command === "version" || command === "--version") {
  process.stdout.write("buddy 0.0.0 (M0)\n");
} else if (command === undefined) {
  process.stdout.write(usage());
} else {
  process.stderr.write(`unknown command: ${command}\n\n${usage()}`);
  process.exitCode = 1;
}
