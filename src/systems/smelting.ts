// Furnace-based smelting: any item can be dumped onto an empty furnace
// obstacle (gated by openForItem in state/state.ts), tracked in
// state.smelters rather than state.items so an in-progress job and the
// furnace obstacle itself can coexist without conflicting with the normal
// item layer (see systems/cooking.ts for the campfire's near-identical
// counterpart). While a job is running the player can pick the original item
// straight back up (see doPickup in player-actions.ts), canceling it. Once
// its timer fires: SMELTS_TO_INGOT items (ore, and a sword melted back
// down) become an ingot, a survivor (currently just ingot) reappears
// unchanged, and anything else melts away with nothing left.
import type { GameState, ItemType } from '../types/types';
import { ITEM_MELT_TICKS, ORE_SMELT_TICKS } from '../constants';

export type FurnaceOutcome = 'smelting' | 'survived' | 'destroyed';

// items not listed here melt away with nothing left
const FURNACE_SURVIVORS: ReadonlySet<ItemType> = new Set(['ingot']);
// items that resolve into a fresh ingot once their timer fires — the
// ore -> ingot -> sword lineage is reversible via the furnace
const SMELTS_TO_INGOT: ReadonlySet<ItemType> = new Set(['ore', 'sword']);

export function outcomeFor(item: ItemType): FurnaceOutcome {
  if (SMELTS_TO_INGOT.has(item)) return 'smelting';
  return FURNACE_SURVIVORS.has(item) ? 'survived' : 'destroyed';
}

export function dumpInFurnace(
  state: GameState,
  x: number,
  y: number,
  item: ItemType,
): FurnaceOutcome {
  const ticks = SMELTS_TO_INGOT.has(item) ? ORE_SMELT_TICKS : ITEM_MELT_TICKS;
  state.smelters.set(x + ',' + y, {
    x,
    y,
    item,
    readyAt: state.tick + ticks,
  });
  return outcomeFor(item);
}

// per-tick: any job past its timer resolves and is removed — a
// SMELTS_TO_INGOT item becomes an ingot, a survivor reappears as itself,
// anything else just vanishes.
export function updateSmelters(state: GameState): void {
  for (const [key, job] of state.smelters) {
    if (state.tick < job.readyAt) continue;
    const outcome = outcomeFor(job.item);
    if (outcome !== 'destroyed') {
      const type = SMELTS_TO_INGOT.has(job.item) ? 'ingot' : job.item;
      state.items.set(key, { x: job.x, y: job.y, type });
    }
    state.smelters.delete(key);
  }
}
