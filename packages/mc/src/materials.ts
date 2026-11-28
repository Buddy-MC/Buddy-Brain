export interface Recipe {
  /** How many items one craft makes. */
  out: number;
  /** Inputs consumed by one craft. */
  in: Record<string, number>;
  /** Furnace / stonecutter / crafting table; planning hint only. */
  station?: "crafting" | "furnace" | "stonecutter";
}

export interface MaterialTask {
  kind: "gather" | "craft" | "haul" | "build";
  title: string;
  items: Record<string, number>;
}

export interface MaterialPlan {
  /** Final blocks the blueprint places. */
  final: Record<string, number>;
  /** Intermediates that need a recipe step. */
  craft: Record<string, number>;
  /** Materials with no recipe in this table: gather or obtain directly. */
  raw: Record<string, number>;
  tasks: MaterialTask[];
  notes: string[];
}

const WOOD_SPECIES = [
  "oak",
  "spruce",
  "birch",
  "jungle",
  "acacia",
  "dark_oak",
  "mangrove",
  "cherry",
  "bamboo",
  "crimson",
  "warped",
];

function item(base: string): string {
  return `minecraft:${base}`;
}

function woodRecipe(base: string): Recipe | null {
  const species = WOOD_SPECIES.find((s) => base.startsWith(`${s}_`));
  if (!species) return null;
  const planks = item(`${species}_planks`);
  const log = item(species === "bamboo" ? "bamboo_block" : `${species}_log`);
  const suffix = base.slice(species.length + 1);
  if (suffix === "planks") {
    return { out: 4, in: { [log]: 1 }, station: "crafting" };
  }
  if (suffix === "stairs") return { out: 4, in: { [planks]: 6 }, station: "crafting" };
  if (suffix === "slab") return { out: 6, in: { [planks]: 3 }, station: "crafting" };
  if (suffix === "trapdoor") return { out: 2, in: { [planks]: 6 }, station: "crafting" };
  if (suffix === "fence") {
    return { out: 3, in: { [planks]: 4, [item("stick")]: 2 }, station: "crafting" };
  }
  if (suffix === "fence_gate") {
    return { out: 1, in: { [planks]: 4, [item("stick")]: 2 }, station: "crafting" };
  }
  if (suffix === "door") return { out: 3, in: { [planks]: 6 }, station: "crafting" };
  return null;
}

/** A deliberately small recipe table: the common prefab materials. */
export function recipeFor(state: string): Recipe | null {
  const base = state.split("[", 1)[0].replace(/^minecraft:/, "");
  const wood = woodRecipe(base);
  if (wood) return wood;

  switch (base) {
    case "stick":
      return { out: 4, in: { [item("oak_planks")]: 2 }, station: "crafting" };
    case "glass":
      return { out: 1, in: { [item("sand")]: 1 }, station: "furnace" };
    case "glass_pane":
      return { out: 16, in: { [item("glass")]: 6 }, station: "crafting" };
    case "stone_bricks":
      return { out: 4, in: { [item("stone")]: 4 }, station: "crafting" };
    case "stone_brick_stairs":
      return { out: 4, in: { [item("stone_bricks")]: 6 }, station: "crafting" };
    case "stone_brick_slab":
      return { out: 6, in: { [item("stone_bricks")]: 3 }, station: "crafting" };
    case "stone_brick_wall":
      return { out: 6, in: { [item("stone_bricks")]: 6 }, station: "crafting" };
    case "cobblestone_stairs":
      return { out: 4, in: { [item("cobblestone")]: 6 }, station: "crafting" };
    case "cobblestone_slab":
      return { out: 6, in: { [item("cobblestone")]: 3 }, station: "crafting" };
    case "bookshelf":
      return {
        out: 1,
        in: { [item("oak_planks")]: 6, [item("book")]: 3 },
        station: "crafting",
      };
    case "book":
      return { out: 1, in: { [item("paper")]: 3, [item("leather")]: 1 }, station: "crafting" };
    case "paper":
      return { out: 3, in: { [item("sugar_cane")]: 3 }, station: "crafting" };
    case "chest":
      return { out: 1, in: { [item("oak_planks")]: 8 }, station: "crafting" };
    case "barrel":
      return {
        out: 1,
        in: { [item("oak_planks")]: 6, [item("oak_slab")]: 6 },
        station: "crafting",
      };
    case "crafting_table":
      return { out: 1, in: { [item("oak_planks")]: 4 }, station: "crafting" };
    case "furnace":
      return { out: 1, in: { [item("cobblestone")]: 8 }, station: "crafting" };
    case "white_wool":
      return { out: 1, in: { [item("string")]: 4 }, station: "crafting" };
    case "red_wool":
      return { out: 1, in: { [item("white_wool")]: 1, [item("red_dye")]: 1 }, station: "crafting" };
    case "smooth_quartz_slab":
      return { out: 6, in: { [item("smooth_quartz")]: 3 }, station: "crafting" };
    case "smooth_quartz":
      return { out: 1, in: { [item("quartz_block")]: 1 }, station: "furnace" };
    case "quartz_block":
      return { out: 1, in: { [item("quartz")]: 4 }, station: "crafting" };
    default:
      return null;
  }
}

/**
 * Expand a final-block BOM into raw materials, crafting steps and work hints.
 * Quantities are rounded up; surplus is possible (stairs/slabs/panes).
 */
export function planMaterials(final: Record<string, number>): MaterialPlan {
  const demand: Record<string, number> = {};
  for (const [state, count] of Object.entries(final)) {
    const key = state.split("[", 1)[0];
    demand[key] = (demand[key] ?? 0) + count;
  }
  const raw: Record<string, number> = {};
  const craft: Record<string, number> = {};
  const notes: string[] = [];
  let guard = 0;

  while (Object.keys(demand).length > 0) {
    if (guard++ > 5000) {
      notes.push("recipe expansion stopped after 5000 steps; check for a cycle");
      break;
    }
    const [state, qty] = Object.entries(demand)[0];
    delete demand[state];
    if (qty <= 0) continue;
    const recipe = recipeFor(state);
    if (!recipe) {
      raw[state] = (raw[state] ?? 0) + qty;
      continue;
    }
    craft[state] = (craft[state] ?? 0) + qty;
    for (const [input, need] of Object.entries(recipe.in)) {
      const add = Math.ceil((qty * need) / recipe.out);
      demand[input] = (demand[input] ?? 0) + add;
    }
  }

  const tasks: MaterialTask[] = [
    {
      kind: "gather",
      title: "Gather raw materials",
      items: sortCounts(raw),
    },
    {
      kind: "craft",
      title: "Craft intermediates",
      items: sortCounts(craft),
    },
    {
      kind: "haul",
      title: "Haul everything to the site chest",
      items: sortCounts(final),
    },
    {
      kind: "build",
      title: "Place the prefab chunks",
      items: {},
    },
  ];
  notes.push("quantities are rounded up; stairs/slabs/panes can leave a small surplus");
  notes.push("wood species follow the final blocks; logs are assumed 1 log -> 4 planks");
  return { final: sortCounts(final), craft, raw: sortCounts(raw), tasks, notes };
}

function sortCounts(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(counts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])),
  );
}
