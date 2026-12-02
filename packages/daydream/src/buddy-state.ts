import type { OwnerSnapshot, SelfSnapshot, WorldSnapshot } from "./types.ts";

export interface ParsedBuddyState {
  self: SelfSnapshot;
  owner: OwnerSnapshot;
  world: WorldSnapshot;
}

/**
 * Parse the compact <runtime_state> text the body already sends to the model.
 *
 * This is a bounded snapshot, not a general XML parser: only the fields the
 * daydream prompt uses are read. Missing fields stay undefined.
 */
export function parseBuddyState(text: string): ParsedBuddyState {
  const now = /<now\s+day="([^"]*)"\s+t="([^"]*)"\s*\/>/.exec(text);
  const ownerLang = /<owner\s+language="([^"]*)"\s*\/>/.exec(text);
  const current = /<current_task\b[^>]*>([\s\S]*?)<\/current_task>/.exec(text);
  const inventory = /<inventory>([\s\S]*?)<\/inventory>/.exec(text);
  const nearby = /<nearby>([\s\S]*?)<\/nearby>/.exec(text);
  const worn = /<worn>([\s\S]*?)<\/worn>/.exec(text);

  const self: SelfSnapshot = {};
  if (current) self.currentTask = stripTags(current[1]).trim().slice(0, 600);
  if (worn) {
    self.effects = [stripTags(worn[1]).trim()].filter(Boolean);
  }

  if (inventory) {
    const inv = inventory[1];
    const empty = /empty slots=(\d+)\s+of\s+\d+/.exec(inv);
    if (empty) self.emptySlots = Number(empty[1]);
    const carrying = /carrying=([^\n<]*)/.exec(inv);
    if (carrying) {
      const counts: Record<string, number> = {};
      for (const part of carrying[1].split(",")) {
        const m = /^\s*([a-z0-9_.:/-]+)\s+x(\d+)\s*$/i.exec(part.trim());
        if (m) counts[m[1]] = (counts[m[1]] ?? 0) + Number(m[2]);
      }
      self.inventory = counts;
    }
    const holding = /holding[^=]*=main\s+([^,\n<]*)(?:,\s*off\s+([^\n<]*))?/.exec(inv);
    if (holding) {
      self.held = holding[1].trim();
      if (holding[2]) self.offhand = holding[2].trim();
    }
  }

  const owner: OwnerSnapshot = {
    online: true,
    activity: current ? "busy" : "idle",
  };
  if (ownerLang) owner.lastWords = undefined;

  const world: WorldSnapshot = {};
  if (now) world.time = `day ${now[1]} ${now[2]}`;
  if (nearby) {
    const notes = stripTags(nearby[1]).split("\n").map((s) => s.trim()).filter(Boolean).slice(0, 20);
    world.notes = notes;
    if (notes.some((note) => /zombie|skeleton|creeper|spider|enderman|hostile/i.test(note))) {
      world.danger = ["hostile nearby"];
    }
  }

  return { self, owner, world };
}

function stripTags(text: string): string {
  return text.replace(/<[^>]*>/g, " ");
}
