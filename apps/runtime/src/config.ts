import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

export interface RuntimeConfig {
  endpoint: string;
  nodesDir: string;
  storeRoot: string;
  bodyId: string;
  port: number;
  model: string;
  baseURL: string;
  apiKey: string;
  compactAtTokens: number;
  keepRecentMessages: number;
  maxToolResultChars: number;
  planAheadMs: number;
  /** This runtime's MSP node id (unique per runtime on a shared nodes dir). */
  mspNodeId: string;
  /** The body endpoint's MSP node id (mod config `node_id`). */
  mspPeerId: string;
  fakeBody: boolean;
  fakeProvider: boolean;
  configPath: string;
}

interface FileConfig {
  runtime?: {
    endpoint?: string;
    nodesDir?: string;
    storeRoot?: string;
    bodyId?: string;
    port?: number;
    compactAtTokens?: number;
    keepRecentMessages?: number;
    maxToolResultChars?: number;
    planAheadMs?: number;
    mspNodeId?: string;
    mspPeerId?: string;
  };
  provider?: {
    apiKey?: string;
    baseURL?: string;
    model?: string;
  };
}

/** The subset a settings page may change without restarting the process. */
export interface RuntimeSettingsPatch {
  model?: string;
  compactAtTokens?: number;
  keepRecentMessages?: number;
  maxToolResultChars?: number;
  planAheadMs?: number;
}

/**
 * Merge a settings patch into the existing config file.
 *
 * Read the raw JSON first so unknown / future sections survive a save. The
 * write is atomic and keeps the existing 0600 intent where the OS supports it.
 */
export async function saveRuntimeSettings(
  configPath: string,
  patch: RuntimeSettingsPatch,
): Promise<void> {
  let raw: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(await readFile(configPath, "utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      raw = parsed as Record<string, unknown>;
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`cannot read ${configPath}: ${messageOf(err)}`);
    }
  }
  const section = (key: "provider" | "runtime"): Record<string, unknown> => {
    const current = raw[key];
    return current && typeof current === "object" && !Array.isArray(current)
      ? { ...(current as Record<string, unknown>) }
      : {};
  };
  if (patch.model !== undefined) {
    raw.provider = { ...section("provider"), model: patch.model };
  }
  const runtimePatch: Record<string, unknown> = {};
  if (patch.compactAtTokens !== undefined) {
    runtimePatch.compactAtTokens = patch.compactAtTokens;
  }
  if (patch.keepRecentMessages !== undefined) {
    runtimePatch.keepRecentMessages = patch.keepRecentMessages;
  }
  if (patch.maxToolResultChars !== undefined) {
    runtimePatch.maxToolResultChars = patch.maxToolResultChars;
  }
  if (patch.planAheadMs !== undefined) {
    runtimePatch.planAheadMs = patch.planAheadMs;
  }
  if (Object.keys(runtimePatch).length > 0) {
    raw.runtime = { ...section("runtime"), ...runtimePatch };
  }
  await mkdir(dirname(configPath), { recursive: true });
  const tmp = `${configPath}.tmp-${process.pid}-${Date.now()}`;
  await writeFile(tmp, `${JSON.stringify(raw, null, 2)}\n`, "utf8");
  try {
    await chmod(tmp, 0o600);
  } catch {
    // Windows ACLs do not expose POSIX modes.
  }
  await rename(tmp, configPath);
}

const DEFAULT_ENDPOINT = "127.0.0.1:8766";
const DEFAULT_PORT = 8790;
const DEFAULT_MODEL = "deepseek-flash";
const DEFAULT_BASE_URL = "https://api.deepseek.com";

export async function loadConfig(argv: string[]): Promise<RuntimeConfig> {
  const configPath =
    process.env.BUDDY_CONFIG ??
    join(homedir(), ".buddy", "config.json");
  let file: FileConfig = {};
  try {
    file = JSON.parse(await readFile(configPath, "utf8")) as FileConfig;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw new Error(`cannot read ${configPath}: ${messageOf(err)}`);
    }
  }

  const args = parseArgs(argv);
  const runtime = file.runtime ?? {};
  const provider = file.provider ?? {};

  const endpoint =
    args.endpoint ??
    process.env.BUDDY_ENDPOINT ??
    expand(runtime.endpoint) ??
    DEFAULT_ENDPOINT;
  const port = int(
    args.port ?? process.env.BUDDY_PORT ?? runtime.port,
    DEFAULT_PORT,
  );
  const nodesDir =
    args.nodesDir ??
    process.env.BUDDY_NODES_DIR ??
    expand(runtime.nodesDir) ??
    join(homedir(), ".msp", "nodes");
  const storeRoot =
    args.storeRoot ??
    process.env.BUDDY_STORE_ROOT ??
    expand(runtime.storeRoot) ??
    join(homedir(), ".buddy");
  const bodyId =
    args.bodyId ??
    process.env.BUDDY_BODY_ID ??
    expand(runtime.bodyId) ??
    "local";
  const model =
    args.model ??
    process.env.DEEPSEEK_MODEL ??
    expand(provider.model) ??
    DEFAULT_MODEL;
  const baseURL =
    args.baseURL ??
    process.env.DEEPSEEK_BASE_URL ??
    expand(provider.baseURL) ??
    DEFAULT_BASE_URL;
  const apiKey =
    process.env.DEEPSEEK_API_KEY ??
    expand(provider.apiKey) ??
    "";
  const compactAtTokens = int(
    args.compactAtTokens ??
      process.env.BUDDY_COMPACT_AT_TOKENS ??
      runtime.compactAtTokens,
    800_000,
  );
  const keepRecentMessages = int(
    args.keepRecentMessages ??
      process.env.BUDDY_KEEP_RECENT_MESSAGES ??
      runtime.keepRecentMessages,
    8,
  );
  const maxToolResultChars = int(
    args.maxToolResultChars ??
      process.env.BUDDY_MAX_TOOL_RESULT_CHARS ??
      runtime.maxToolResultChars,
    4_000,
  );
  const planAheadMs = int(
    args.planAheadMs ??
      process.env.BUDDY_PLAN_AHEAD_MS ??
      runtime.planAheadMs,
    0,
  );

  const mspNodeId =
    args.mspNodeId ??
    process.env.BUDDY_MSP_NODE_ID ??
    expand(runtime.mspNodeId) ??
    "buddy-brain";
  const mspPeerId =
    args.mspPeerId ??
    process.env.BUDDY_MSP_PEER_ID ??
    expand(runtime.mspPeerId) ??
    "buddy";
  assertNodeId("mspNodeId", mspNodeId);
  assertNodeId("mspPeerId", mspPeerId);

  parseEndpoint(endpoint);

  return {
    endpoint,
    nodesDir,
    storeRoot,
    bodyId,
    port,
    model,
    baseURL,
    apiKey,
    compactAtTokens,
    keepRecentMessages,
    maxToolResultChars,
    planAheadMs,
    mspNodeId,
    mspPeerId,
    fakeBody:
      args.fakeBody || truthy(process.env.BUDDY_FAKE_BODY),
    fakeProvider:
      args.fakeProvider || truthy(process.env.BUDDY_FAKE_PROVIDER),
    configPath,
  };
}

function assertNodeId(name: string, value: string): void {
  if (!/^[a-z0-9_-]+$/.test(value)) {
    throw new Error(
      `${name} must match [a-z0-9_-]+ (got '${value}'); use suffixes like buddy-a`,
    );
  }
}

export function parseEndpoint(value: string): { host: string; port: number } {
  const idx = value.lastIndexOf(":");
  if (idx <= 0) throw new Error(`endpoint must be host:port, got '${value}'`);
  const host = value.slice(0, idx).replace(/^\[|\]$/g, "");
  const port = Number(value.slice(idx + 1));
  if (!host || !Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`endpoint must be host:port, got '${value}'`);
  }
  return { host, port };
}

interface Args {
  endpoint?: string;
  port?: number;
  nodesDir?: string;
  storeRoot?: string;
  bodyId?: string;
  model?: string;
  baseURL?: string;
  compactAtTokens?: number;
  keepRecentMessages?: number;
  maxToolResultChars?: number;
  planAheadMs?: number;
  mspNodeId?: string;
  mspPeerId?: string;
  fakeBody: boolean;
  fakeProvider: boolean;
}

function parseArgs(argv: string[]): Args {
  const out: Args = { fakeBody: false, fakeProvider: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
        throw new Error(`${arg} needs a value`);
      }
      i += 1;
      return next;
    };
    switch (arg) {
      case "--endpoint":
        out.endpoint = value();
        break;
      case "--port":
        out.port = int(value(), DEFAULT_PORT);
        break;
      case "--nodes-dir":
        out.nodesDir = value();
        break;
      case "--store-root":
        out.storeRoot = value();
        break;
      case "--body-id":
        out.bodyId = value();
        break;
      case "--model":
        out.model = value();
        break;
      case "--base-url":
        out.baseURL = value();
        break;
      case "--compact-at-tokens":
        out.compactAtTokens = int(value(), 800_000);
        break;
      case "--keep-recent":
        out.keepRecentMessages = int(value(), 8);
        break;
      case "--max-tool-result-chars":
        out.maxToolResultChars = int(value(), 4_000);
        break;
      case "--plan-ahead-ms":
        out.planAheadMs = int(value(), 0);
        break;
      case "--msp-node-id":
        out.mspNodeId = value();
        break;
      case "--msp-peer-id":
        out.mspPeerId = value();
        break;
      case "--fake-body":
        out.fakeBody = true;
        break;
      case "--fake-provider":
        out.fakeProvider = true;
        break;
      case "--help":
      case "-h":
        break;
      default:
        throw new Error(`unknown argument: ${arg}`);
    }
  }
  return out;
}

function expand(value: string | undefined): string | undefined {
  if (value === undefined) return undefined;
  return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, name: string) => {
    return process.env[name] ?? "";
  });
}

function int(value: unknown, fallback: number): number {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim()
        ? Number(value)
        : Number.NaN;
  return Number.isInteger(n) ? n : fallback;
}

function truthy(value: string | undefined): boolean {
  return value === "1" || value === "true" || value === "yes";
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
