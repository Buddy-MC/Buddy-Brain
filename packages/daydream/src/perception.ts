import type { DaydreamSnapshot, DaydreamSources } from "./types.ts";

/**
 * Assemble the bounded, read-only snapshot a daydream may see.
 *
 * The sources are deliberately separate from the body facade: the scheduler
 * decides what is cheap and safe to read, and never routes this through lua or
 * the action queue.
 */
export async function gatherDaydreamSnapshot(
  sources: DaydreamSources,
  at = sources.now?.() ?? Date.now(),
): Promise<DaydreamSnapshot> {
  const [self, owner, world, memory, experience, todo, persona, recent] =
    await Promise.all([
      sources.self(),
      sources.owner(),
      sources.world(),
      sources.memory(),
      sources.experience(),
      sources.todo(),
      sources.persona(),
      sources.recent(),
    ]);

  return {
    self,
    owner,
    world,
    memory: memory.slice(0, 20),
    experience: experience.slice(0, 20),
    todo: todo.slice(0, 20),
    persona,
    recent: recent.slice(0, 20),
    at,
  };
}
