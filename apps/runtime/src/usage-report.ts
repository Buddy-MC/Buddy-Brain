import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

interface UsageRecord {
  ts?: number;
  session_id?: string;
  companion_id?: string;
  reason_id?: string;
  model?: string;
  phase?: string;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cache_read_tokens?: number;
  cache_write_tokens?: number;
  stop_reason?: string;
  duration_ms?: number;
  transcript_messages?: number;
  transcript_chars?: number;
  system_chars?: number;
  tool_calls?: string[];
}

interface Group {
  rounds: number;
  input: number;
  output: number;
  total: number;
  cacheRead: number;
  maxInput: number;
  tools: Map<string, number>;
  stops: Map<string, number>;
}

const args = process.argv.slice(2);
const json = args.includes("--json");
const only = valueOf("--session");
const positional: string[] = [];
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--session") {
    i += 1;
    continue;
  }
  if (!args[i].startsWith("--")) positional.push(args[i]);
}
const file =
  positional[0] ?? join(homedir(), ".buddy", "logs", "usage.jsonl");

const rows = await load(file);
const filtered = only
  ? rows.filter((r) => String(r.session_id ?? "").includes(only))
  : rows;

if (json) {
  process.stdout.write(
    `${JSON.stringify(
      {
        file,
        rounds: filtered.length,
        total: summarize(filtered),
        by_session: groupBy(filtered, (r) => String(r.session_id ?? "unknown")),
        by_tool: tools(filtered),
        top_input: topByInput(filtered, 20),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}

if (filtered.length === 0) {
  process.stdout.write(`no usage records in ${file}\n`);
  process.exit(0);
}

const total = summarize(filtered);
const sessions = groupBy(filtered, (r) => String(r.session_id ?? "unknown"));
const toolsMap = tools(filtered);

process.stdout.write(`usage log: ${file}\n`);
process.stdout.write(
  `rounds ${filtered.length} · input ${total.input} · output ${total.output} · total ${total.total} · cache-read ${total.cacheRead} · cache-hit ${rate(total.cacheRead, total.input)}\n\n`,
);

process.stdout.write("BY SESSION\n");
for (const [sid, g] of [...sessions.entries()].sort((a, b) => b[1].input - a[1].input)) {
  process.stdout.write(
    `  ${short(sid)}  rounds ${pad(g.rounds, 4)}  in ${pad(g.input, 8)}  out ${pad(g.output, 7)}  avg-in ${pad(avg(g.input, g.rounds), 7)}  max-in ${pad(g.maxInput, 8)}  cache ${rate(g.cacheRead, g.input)}\n`,
  );
}

process.stdout.write("\nBY PHASE\n");
for (const [phase, g] of groupBy(filtered, (r) => String(r.phase ?? "round"))) {
  process.stdout.write(
    `  ${phase.padEnd(18)} rounds ${pad(g.rounds, 4)}  in ${pad(g.input, 8)}  out ${pad(g.output, 7)}\n`,
  );
}

process.stdout.write("\nBY TOOL (rounds containing the tool)\n");
for (const [name, n] of [...toolsMap.entries()].sort((a, b) => b[1] - a[1])) {
  process.stdout.write(`  ${name.padEnd(18)} ${n}\n`);
}

process.stdout.write("\nBY STOP REASON\n");
for (const [reason, n] of total.stops) {
  process.stdout.write(`  ${reason.padEnd(18)} ${n}\n`);
}

process.stdout.write("\nTOP INPUT ROUNDS\n");
for (const r of topByInput(filtered, 10)) {
  const at = r.ts ? new Date(r.ts).toISOString().slice(11, 19) : "--:--:--";
  process.stdout.write(
    `  ${at}  ${short(String(r.session_id ?? ""))}  in ${pad(r.input_tokens ?? 0, 8)}  out ${pad(r.output_tokens ?? 0, 6)}  cache ${rate(r.cache_read_tokens ?? 0, r.input_tokens ?? 0)}  msgs ${pad(r.transcript_messages ?? 0, 4)}  chars ${pad(r.transcript_chars ?? 0, 7)}  tools ${(r.tool_calls ?? []).join(",") || "-"}\n`,
  );
}

function summarize(list: UsageRecord[]): Group {
  const g: Group = {
    rounds: list.length,
    input: 0,
    output: 0,
    total: 0,
    cacheRead: 0,
    maxInput: 0,
    tools: new Map(),
    stops: new Map(),
  };
  for (const r of list) {
    const input = number(r.input_tokens);
    g.input += input;
    g.output += number(r.output_tokens);
    g.total += number(r.total_tokens) || input + number(r.output_tokens);
    g.cacheRead += number(r.cache_read_tokens);
    g.maxInput = Math.max(g.maxInput, input);
    for (const tool of r.tool_calls ?? []) {
      g.tools.set(tool, (g.tools.get(tool) ?? 0) + 1);
    }
    const stop = String(r.stop_reason ?? "unknown");
    g.stops.set(stop, (g.stops.get(stop) ?? 0) + 1);
  }
  return g;
}

function groupBy(
  list: UsageRecord[],
  key: (r: UsageRecord) => string,
): Map<string, Group> {
  const out = new Map<string, UsageRecord[]>();
  for (const r of list) {
    const k = key(r);
    const group = out.get(k) ?? [];
    group.push(r);
    out.set(k, group);
  }
  return new Map([...out.entries()].map(([k, rows]) => [k, summarize(rows)]));
}

function tools(list: UsageRecord[]): Map<string, number> {
  const out = new Map<string, number>();
  for (const r of list) {
    for (const tool of r.tool_calls ?? []) {
      out.set(tool, (out.get(tool) ?? 0) + 1);
    }
  }
  return out;
}

function topByInput(list: UsageRecord[], n: number): UsageRecord[] {
  return [...list]
    .sort((a, b) => number(b.input_tokens) - number(a.input_tokens))
    .slice(0, n);
}

async function load(path: string): Promise<UsageRecord[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw err;
  }
  const out: UsageRecord[] = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as UsageRecord);
    } catch {
      // Skip a torn line from an interrupted write.
    }
  }
  return out;
}

function valueOf(flag: string): string | undefined {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : undefined;
}

function number(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function avg(total: number, n: number): number {
  return n > 0 ? Math.round(total / n) : 0;
}

function rate(part: number, whole: number): string {
  return whole > 0 ? `${((part / whole) * 100).toFixed(1)}%` : "—";
}

function pad(n: number, width: number): string {
  return String(n).padStart(width);
}

function short(s: string): string {
  return s.length > 24 ? `${s.slice(0, 12)}…${s.slice(-8)}` : s;
}
