import { homedir } from "node:os";
import { join } from "node:path";
import { MSPNode, type Signal } from "@buddy/msp";

export interface DoctorOptions {
  endpoint?: string;
  nodesDir?: string;
  timeoutMs?: number;
  /** Claim the first buddy (default true). */
  claim?: boolean;
  /** Speak a short line after claiming (default true). */
  say?: boolean;
}

export interface DoctorSignal {
  path: string | null;
  payload: Record<string, unknown>;
  timestamp: number;
}

export interface DoctorResult {
  endpoint: string;
  nodesDir: string;
  connected: boolean;
  peers: string[];
  buddies: unknown[];
  claim?: unknown;
  guide?: string;
  state?: string;
  tools?: unknown[];
  say?: unknown;
  signals: DoctorSignal[];
}

export async function runDoctor(opts: DoctorOptions = {}): Promise<DoctorResult> {
  const nodesDir = opts.nodesDir ?? join(homedir(), ".msp", "nodes");
  const endpoint = opts.endpoint ?? "127.0.0.1:8766";
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const node = new MSPNode("buddy-brain", { nodesDir, connectPolicy: "lazy" });
  const signals: DoctorSignal[] = [];
  node.on("buddy.**", (sig) => {
    signals.push({
      path: sig.path,
      payload: sig.payload,
      timestamp: sig.timestamp,
    });
  });

  await node.start();
  let claimed: string | undefined;

  const call = async (
    tool: string,
    args: Record<string, unknown> = {},
    timeout = timeoutMs,
  ): Promise<unknown> => {
    const r = await node.call("buddy", tool, args, timeout);
    if (r.is_error) {
      throw new Error(`${tool}: ${r.error ?? "unknown error"}`);
    }
    return r.unwrap();
  };

  try {
    const { host, port } = parseEndpoint(endpoint);
    // The real Buddy is eager and will dial us; the direct dial is a fallback
    // for when discovery is disabled or the presence file is stale.
    void node.protocol.dial({ host, port }).catch(() => undefined);

    await waitFor(
      () => node.connections().includes("buddy"),
      timeoutMs,
      `connect to buddy at ${endpoint} (is the client running with MSP enabled?)`,
    );

    const list = (await call("buddy_list")) as { buddies: unknown[] };
    const result: DoctorResult = {
      endpoint,
      nodesDir,
      connected: true,
      peers: node.connections(),
      buddies: list.buddies,
      signals,
    };

    if (list.buddies.length === 0) return result;

    const first = list.buddies[0] as { companion?: string };
    if (!first.companion) return result;

    if (opts.claim !== false) {
      result.claim = await call("buddy_claim", { companion: first.companion });
      claimed = first.companion;
    }

    const guide = (await call("buddy_guide", { companion: first.companion })) as {
      text?: string | null;
    };
    result.guide = guide.text ?? "";

    const state = (await call("buddy_state", { companion: first.companion })) as {
      text?: string | null;
    };
    result.state = state.text ?? "";

    const tools = (await call("buddy_tools")) as { tools?: unknown[] };
    result.tools = tools.tools ?? [];

    if (opts.say !== false && opts.claim !== false) {
      result.say = await call("buddy_say", {
        companion: first.companion,
        text: "Buddy doctor connected.",
      });
    }

    return result;
  } finally {
    if (claimed) {
      try {
        await node.call(
          "buddy",
          "buddy_release",
          { companion: claimed },
          3_000,
        );
      } catch {
        // Best effort; disconnect releases the claim too.
      }
    }
    node.stop();
  }
}

export function parseEndpoint(
  endpoint: string,
): { host: string; port: number } {
  const idx = endpoint.lastIndexOf(":");
  if (idx < 0) return { host: endpoint, port: 8766 };
  const host = endpoint.slice(0, idx) || "127.0.0.1";
  const port = Number(endpoint.slice(idx + 1));
  if (!Number.isFinite(port) || port <= 0) {
    throw new Error(`invalid endpoint: ${endpoint}`);
  }
  return { host, port };
}

export function formatDoctorResult(r: DoctorResult): string {
  const lines: string[] = [];
  lines.push("Buddy doctor");
  lines.push(`  nodes dir : ${r.nodesDir}`);
  lines.push(`  runtime   : ${r.endpoint}`);
  lines.push(`  peers     : ${r.peers.join(", ") || "(none)"}`);
  lines.push(`  buddies   : ${r.buddies.length}`);
  for (const b of r.buddies as Array<{
    companion?: string;
    name?: string;
    claimed_by?: string;
  }>) {
    lines.push(
      `    - ${b.name ?? "?"} (${b.companion ?? "?"})` +
        (b.claimed_by ? ` claimed_by=${b.claimed_by}` : ""),
    );
  }
  if (r.claim !== undefined) {
    lines.push(`  claim     : ${JSON.stringify(r.claim)}`);
  }
  if (r.tools) {
    const names = (r.tools as Array<{ name?: string }>)
      .map((t) => t.name)
      .filter(Boolean);
    lines.push(`  tools     : ${names.join(", ") || "(none)"}`);
  }
  if (r.state) {
    lines.push(`  state     : ${oneLine(r.state)}`);
  }
  if (r.guide) {
    lines.push(`  guide     : ${oneLine(r.guide)}`);
  }
  if (r.say !== undefined) {
    lines.push(`  say       : ${JSON.stringify(r.say)}`);
  }
  lines.push(`  signals   : ${r.signals.length}`);
  for (const s of r.signals.slice(-5)) {
    lines.push(`    ${s.path ?? "?"} ${oneLine(JSON.stringify(s.payload))}`);
  }
  return lines.join("\n");
}

function oneLine(s: string, max = 160): string {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}

async function waitFor(
  fn: () => boolean,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`timeout waiting for: ${what}`);
}

// Keep the type import local to the module; it is useful for consumers.
export type { Signal };
