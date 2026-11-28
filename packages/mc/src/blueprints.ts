import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { ToolDef } from "@buddy/llm";
import { planMaterials } from "./materials.ts";

export interface BlueprintInfo {
  id: string;
  name: string;
  size: [number, number, number];
  solid: number;
  palette: number;
  chunks: number;
  materials: Record<string, number>;
  source?: string;
  format?: string;
  mc_version?: number | string;
  suspects: string[];
  dropped: Record<string, number>;
}

export interface BuiltChunk {
  id: string;
  name: string;
  chunk: number;
  chunks: number;
  from_y: number;
  to_y: number;
  size: [number, number, number];
  lua: string;
}

interface BlueprintDoc {
  format: string;
  id: string;
  name: string;
  size: [number, number, number];
  palette: string[];
  layers: number[][][];
  materials: Record<string, number>;
  provenance?: {
    file?: string;
    format?: string;
    mc_version?: number | string;
  };
  validation?: {
    solid?: number;
    suspect_blocks?: string[];
    dropped?: Record<string, number>;
  };
}

interface ChunkPlan {
  fromY: number;
  toY: number;
  snippets: string[];
}

const MAX_LUA = 2500;
// No quote, backslash, space or dot: safe inside the Lua row strings.
const SAFE =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!#$%&()*+,-./:;<=>?@[]^_{|}~";

/**
 * Architect's private prefab library. Lookup is agent-first:
 *   <storeRoot>/agents/<shortId>/blueprints/<id>/blueprint.json
 * then the shared fallback:
 *   <storeRoot>/blueprints/<id>/blueprint.json
 *
 * The normalized JSON is palette + int layers; this class turns one layer
 * range into a Lua program using buddy.shape.layer. Chunks keep each tool
 * result under the reason worker's tool-result cap.
 */
export class BlueprintLibrary {
  private readonly privateRoot: string;
  private readonly fallbackRoot?: string;

  constructor(opts: { privateRoot: string; fallbackRoot?: string }) {
    this.privateRoot = opts.privateRoot;
    this.fallbackRoot = opts.fallbackRoot;
  }

  list(): BlueprintInfo[] {
    const found = new Map<string, BlueprintInfo>();
    for (const root of [this.privateRoot, this.fallbackRoot]) {
      if (!root || !existsSync(root)) continue;
      for (const entry of readdirSync(root, { withFileTypes: true })) {
        if (!entry.isDirectory() || found.has(entry.name)) continue;
        try {
          found.set(entry.name, this.info(entry.name));
        } catch {
          // A malformed package must not hide the rest of the library.
        }
      }
    }
    return [...found.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  info(id: string): BlueprintInfo {
    const doc = this.load(id);
    const chunks = this.planChunks(doc).length;
    return {
      id: doc.id,
      name: doc.name,
      size: doc.size,
      solid: doc.validation?.solid ?? countSolid(doc),
      palette: doc.palette.length,
      chunks,
      materials: doc.materials,
      source: doc.provenance?.file,
      format: doc.provenance?.format,
      mc_version: doc.provenance?.mc_version,
      suspects: doc.validation?.suspect_blocks ?? [],
      dropped: doc.validation?.dropped ?? {},
    };
  }

  plan(id: string): {
    id: string;
    name: string;
    chunks: number;
    raw: Record<string, number>;
    craft: Record<string, number>;
    suggested_work: string[];
    notes: string[];
  } {
    const doc = this.load(id);
    const chunks = this.planChunks(doc).length;
    const plan = planMaterials(doc.materials);
    const top = (items: Record<string, number>, n: number): string =>
      Object.entries(items)
        .slice(0, n)
        .map(([item, count]) => `${item.replace(/^minecraft:/, "")} ${count}`)
        .join(", ");
    return {
      id: doc.id,
      name: doc.name,
      chunks,
      raw: plan.raw,
      craft: plan.craft,
      suggested_work: [
        `gather: ${top(plan.raw, 8) || "nothing"}`,
        `craft: ${top(plan.craft, 8) || "nothing"}`,
        "haul: all final blocks to the site chest",
        `build: ${doc.id} chunks 1..${chunks}`,
      ],
      notes: plan.notes,
    };
  }

  /**
   * A Lua stock audit: inventory + the chest cells you pass. It compares the
   * final-block BOM and returns `short` (still missing) and `have`.
   */
  stockLua(
    id: string,
    chests: Array<[number, number, number]>,
  ): { id: string; lua: string; materials: number; chests: number } {
    const doc = this.load(id);
    const need = Object.entries(doc.materials)
      .map(([state, count]) => {
        const base = state.split("[", 1)[0].replace(/^minecraft:/, "");
        return `${base}=${count}`;
      })
      .join(";");
    const chestCells = chests
      .slice(0, 32)
      .map(([x, y, z]) => `{x=${Math.trunc(x)},y=${Math.trunc(y)},z=${Math.trunc(z)}}`)
      .join(",");
    const lua = [
      "do",
      `  local need = {}`,
      `  for item, n in string.gmatch(${JSON.stringify(need)}, "([^=;]+)=(%d+)") do`,
      `    need["minecraft:" .. item] = tonumber(n)`,
      `  end`,
      `  local have = {}`,
      `  local function add(item, count)`,
      `    if item and count then have[item] = (have[item] or 0) + count end`,
      `  end`,
      `  for _, s in ipairs(buddy.inv.items()) do add(s.item, s.count) end`,
      `  for _, p in ipairs({${chestCells}}) do`,
      `    local ok, b = pcall(buddy.scan.block, p)`,
      `    local storage = ok and b and b.details and b.details.storage`,
      `    if storage and storage.inventories then`,
      `      for _, inv in ipairs(storage.inventories) do`,
      `        for _, it in ipairs(inv.items or {}) do add(it.item, it.count) end`,
      `      end`,
      `    end`,
      `  end`,
      `  local short = {}`,
      `  for item, n in pairs(need) do`,
      `    local gap = n - (have[item] or 0)`,
      `    if gap > 0 then short[item] = gap end`,
      `  end`,
      `  return { short = short, have = have, need = need }`,
      "end",
    ].join("\n");
    return {
      id: doc.id,
      lua,
      materials: Object.keys(doc.materials).length,
      chests: chests.length,
    };
  }

  /** 1-based chunk. Each call returns a self-contained Lua program. */
  build(
    id: string,
    origin: { x: number; y: number; z: number },
    chunk = 1,
  ): BuiltChunk {
    const doc = this.load(id);
    const plans = this.planChunks(doc);
    const index = Math.trunc(chunk) - 1;
    if (index < 0 || index >= plans.length) {
      throw new Error(
        `blueprint ${id} has ${plans.length} chunk(s); chunk must be 1..${plans.length}`,
      );
    }
    const plan = plans[index];
    const ox = Math.trunc(origin.x);
    const oy = Math.trunc(origin.y);
    const oz = Math.trunc(origin.z);
    const lines = plan.snippets.map((snippet) =>
      snippet
        .replaceAll("__OX__", String(ox))
        .replaceAll("__OY__", String(oy))
        .replaceAll("__OZ__", String(oz)),
    );
    return {
      id: doc.id,
      name: doc.name,
      chunk: index + 1,
      chunks: plans.length,
      from_y: plan.fromY,
      to_y: plan.toY,
      size: doc.size,
      lua: lines.join("\n"),
    };
  }

  private load(id: string): BlueprintDoc {
    for (const root of [this.privateRoot, this.fallbackRoot]) {
      if (!root) continue;
      const file = join(root, id, "blueprint.json");
      if (!existsSync(file)) continue;
      const raw = JSON.parse(readFileSync(file, "utf8")) as BlueprintDoc;
      if (
        raw.format !== "buddy-blueprint/1" ||
        !Array.isArray(raw.palette) ||
        !Array.isArray(raw.layers) ||
        !Array.isArray(raw.size)
      ) {
        throw new Error(`blueprint ${id} is not a buddy-blueprint/1 package`);
      }
      return raw;
    }
    const known = this.list().map((b) => b.id);
    throw new Error(
      `no blueprint "${id}" in your library; known: ${known.join(", ") || "none"}`,
    );
  }

  private planChunks(doc: BlueprintDoc): ChunkPlan[] {
    const plans: ChunkPlan[] = [];
    let current: ChunkPlan | null = null;
    let currentChars = 0;

    doc.layers.forEach((layer, y) => {
      for (const piece of piecesForLayer(doc, layer, y)) {
        if (current && currentChars + piece.snippet.length > MAX_LUA) {
          plans.push(current);
          current = null;
          currentChars = 0;
        }
        if (!current) current = { fromY: y, toY: y, snippets: [] };
        current.snippets.push(piece.snippet);
        current.toY = y;
        currentChars += piece.snippet.length;
      }
    });
    if (current) plans.push(current);
    if (plans.length === 0) throw new Error(`blueprint ${doc.id} has no solid layers`);
    return plans;
  }
}

function countSolid(doc: BlueprintDoc): number {
  let n = 0;
  for (const layer of doc.layers) {
    for (const row of layer) for (const v of row) if (v !== 0) n += 1;
  }
  return n;
}

interface Piece {
  y: number;
  x0: number;
  z0: number;
  snippet: string;
}

function piecesForLayer(doc: BlueprintDoc, layer: number[][], y: number): Piece[] {
  const out: Piece[] = [];
  const emit = (z0: number, rows: number[][], x0: number): void => {
    const snippet = layerSnippet(doc, rows, y, x0, z0);
    if (!snippet) return;
    if (snippet.length <= MAX_LUA) {
      out.push({ y, x0, z0, snippet });
      return;
    }
    if (rows.length > 1) {
      const mid = Math.floor(rows.length / 2);
      emit(z0, rows.slice(0, mid), x0);
      emit(z0 + mid, rows.slice(mid), x0);
      return;
    }
    const width = rows[0]?.length ?? 0;
    if (width > 1) {
      const mid = Math.floor(width / 2);
      emit(z0, rows.map((row) => row.slice(0, mid)), x0);
      emit(z0, rows.map((row) => row.slice(mid)), x0 + mid);
      return;
    }
    throw new Error(
      `blueprint ${doc.id} has a single cell whose Lua is too large; give it a shorter blockstate`,
    );
  };
  emit(0, layer, 0);
  return out;
}

function layerSnippet(
  doc: BlueprintDoc,
  rowsIn: number[][],
  y: number,
  x0: number,
  z0: number,
): string {
  const used = new Set<number>();
  for (const row of rowsIn) for (const v of row) if (v !== 0) used.add(v);
  if (used.size === 0) return "";
  if (used.size > SAFE.length) {
    throw new Error(
      `blueprint ${doc.id} layer y=${y} uses ${used.size} states; the layer wire format supports ${SAFE.length}`,
    );
  }
  const chars = new Map<number, string>();
  let i = 0;
  for (const index of [...used].sort((a, b) => a - b)) {
    chars.set(index, SAFE[i++]);
  }
  const legend = [...chars.entries()]
    .map(([index, ch]) => `[${JSON.stringify(ch)}]=${JSON.stringify(doc.palette[index])}`)
    .join(",");
  const rows = rowsIn.map((row) =>
    row.map((v) => (v === 0 ? "." : chars.get(v) ?? "?")).join(""),
  );
  return [
    `do`,
    `  local legend = {${legend}}`,
    `  buddy.build.place(buddy.shape.layer({x=__OX__+${x0}, y=__OY__+${y}, z=__OZ__+${z0}}, {`,
    `    ${rows.map((r) => JSON.stringify(r)).join(", ")}`,
    `  }, legend))`,
    `end`,
  ].join("\n");
}

export function blueprintToolDef(): ToolDef {
  return {
    name: "blueprint",
    description:
      "Your prefab blueprint library. list -> ids/sizes; info(id) -> materials/chunks; " +
      "plan(id) -> raw materials + crafting steps + work hints; stock(id,chests?) -> a Lua audit " +
      "for inventory + the chest cells you pass; after it runs, write the short/have summary to your " +
      "warehouse-stock memory note (memory index is in your preamble). build(id,x,y,z,chunk?) -> a Lua program for one layer range. " +
      "Run generated Lua with the lua tool; for chunks > 1, call build again with the next chunk. " +
      "Origin is the min corner at ground level; front is +z.",
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "string",
          enum: ["list", "info", "plan", "stock", "build"],
        },
        id: { type: "string" },
        x: { type: "integer" },
        y: { type: "integer" },
        z: { type: "integer" },
        chunk: { type: "integer", minimum: 1 },
        chests: {
          type: "array",
          items: {
            type: "array",
            items: { type: "integer" },
            minItems: 3,
            maxItems: 3,
          },
          maxItems: 32,
        },
      },
      required: ["command"],
      additionalProperties: false,
    },
  };
}
