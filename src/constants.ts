import type {
  CarryType,
  EnemyType,
  FloorType,
  ItemType,
  ObstacleType,
  ZoomLevel,
} from './types/types';

export const TILE = 16;
export const MAP_W = 300;
export const MAP_H = 300;
export const SPAWN_X = Math.floor(MAP_W / 2);
export const SPAWN_Y = Math.floor(MAP_H / 2);
export const INITIAL_SEED = 414988842;

// length of one simulation tick — OSRS-style: movement, attacks, and AI
// decisions all resolve on this cadence instead of continuously (see
// game.ts's frame/simulateTick split)
export const TICK_MS = 250;

// roughly how many tiles are visible at each zoom level (see pixelScale in
// render/camera.ts) — kept square (vpw === vph) so
// the on-screen canvas is always a square that can be fit to the viewport
export const ZOOM_LEVELS: ZoomLevel[] = [
  { vpw: 16, vph: 16 }, // zoomed in
  { vpw: 21, vph: 21 }, // default
  { vpw: 32, vph: 32 }, // zoomed out
  { vpw: 64, vph: 64 }, // far
];
export const DEFAULT_ZOOM_INDEX = 1;

// tap-vs-long-press on touch devices: hold past this long and the canvas
// touch handler fires a right-hand action instead of a left-hand one;
// moving past this many pixels before release cancels either action
export const TOUCH_LONG_PRESS_MS = 500;
export const TOUCH_MOVE_CANCEL_PX = 10;

export const WORLD_TILE = 4;

// ---- boulder-structure resources: buildStones' noise pass carves the
// wasteland into separated solid-stone "structures" (see worldgen.ts's
// CAVE_PRESET comment). Every structure at or above MIN_STRUCTURE_SIZE tiles
// gets ore rolled independently on each of its interior cells (worldgen.ts's
// interiorCells, so it never sits at the structure's edge) at ORE_SPAWN_CHANCE
// (see buildWorldLayers in state/state.ts); anything smaller stays plain
// undecorated stone. First-pass balance numbers. ----
export const MIN_STRUCTURE_SIZE = 15; // stone tiles; below this, no resources
export const ORE_SPAWN_CHANCE = 0.05; // per interior stone tile
// salts the resource-placement RNG so it's independent of both the terrain
// noise's own seed usage and gameplay's state.rng consumption order
export const RESOURCE_PLACEMENT_SALT = 0x9e3779b9;

// ---- oasis: a single small circular patch of background ground painted a
// different color, placed at a fixed distance from spawn in a random
// (seed-derived) direction — purely cosmetic, see OASIS in worldgen.ts and
// paintOasis in state/state.ts ----
// close enough that its near shore usually shows on screen from the start
export const OASIS_DISTANCE_TILES = 11;
export const OASIS_RADIUS = 4; // ~49-tile circular patch
export const OASIS_PLACEMENT_SALT = 0x1b873593; // distinct from RESOURCE_PLACEMENT_SALT

// ---- oasis vegetation: a fixed-distance ring band around the oasis's own
// (wobbly) cell set, same "fixed distance, not noise-driven" philosophy as
// the oasis itself — see buildVegetationRing in worldgen.ts. Bushes
// ('berryBush' obstacles, one ripe berry each, then inert until moved onto soil — see
// buildWorldLayers in state/state.ts) hug the water closely and densely;
// trees ('wood' obstacles, reusing the existing ObstacleType rather than
// adding a new one) sit further out and sparser. First-pass balance numbers,
// same spirit as ORE_SPAWN_CHANCE ----
export const VEGETATION_PLACEMENT_SALT = 0x2545f491; // distinct from the other placement salts
export const BUSH_RING_MIN = 1;
export const BUSH_RING_MAX = 2;
export const BUSH_SPAWN_CHANCE = 0.15;
export const TREE_RING_MIN = 2;
export const TREE_RING_MAX = 5;
export const TREE_SPAWN_CHANCE = 0.05;

// reeds (an OBSTACLE_DEFS entry, see below — wild and pickable like
// berryBush) grow right in the water itself rather than beside it: ring
// distance 0, i.e. actual oasis cells (min===max===0) — unlike bush/tree,
// which are never allowed onto an oasis cell at all (see the d>0 guards in
// buildVegetationRing). Further restricted to the shoreline only
// (isOasisEdgeCell in worldgen.ts excludes any water cell fully surrounded
// by more water), so reed fringes the pond's edge rather than scattering
// across its middle. Rolled in the same BFS pass so a cell already claimed
// by a bush or tree is never also claimed by reed (moot in practice since
// bush/tree can't land on ring 0 anyway). A noticeably higher chance than
// bush/tree since it's competing for space only against the shoreline's
// own (typically small) cell count.
export const REED_RING_MIN = 0;
export const REED_RING_MAX = 0;
export const REED_SPAWN_CHANCE = 0.35;

// ---- starter supplies: obstacles waiting next to the spawn point, as offsets
// from it. Enough for a campfire (wood on stone) and then a furnace (burn the
// second wood to coal, coal on the second stone). Kept inside buildStones'
// spawn-safety carve. ----
export const STARTER_SUPPLIES: [number, number, 'wood' | 'stone'][] = [
  [-2, -1, 'wood'],
  [-2, 1, 'wood'],
  [2, -1, 'stone'],
  [2, 1, 'stone'],
];

// ---- cactus fruit: unlike the oasis-ring bushes/trees above, cacti scatter
// across the *whole* desert (see buildCactusScatter in worldgen.ts) — food
// worth exploring for, not clustered around the one water source. Rolled
// independently per open tile (stone/oasis/vegetation-ring cells excluded,
// same as everything else that shares the map), same spirit as
// ORE_SPAWN_CHANCE. CACTUS_SPAWN_SAFETY_R keeps them off the player's
// immediate spawn point, same idea as buildStones' SPAWN_SAFETY_R. ----
export const CACTUS_PLACEMENT_SALT = 0x3c6ef372; // distinct from the other placement salts
export const CACTUS_SPAWN_CHANCE = 0.00075;
export const CACTUS_SPAWN_SAFETY_R = 5;

// ---- obstacle defs: the grid layer (solid, atlas-baked). pickable is
// checked by doPickup — every current obstacle is pickable, but the flag
// exists so a future non-pickable solid type (e.g. a boundary wall) has
// somewhere to say so. allowItem marks whether the item layer can also be
// occupied at the obstacle's cell (furnace does, so an item dumped in for
// smelting can sit on top of it; stone/ore don't) ----
export const OBSTACLE_DEFS: Record<
  ObstacleType,
  {
    solid: boolean;
    pickable: boolean;
    allowItem: boolean;
    colors: { primary: string; secondary: string };
  }
> = {
  stone: {
    solid: true,
    pickable: true,
    allowItem: false,
    colors: { primary: '#8a8478', secondary: '#5e594e' },
  },
  // built by combining two stone obstacles (see combine.ts) — not part of
  // procedural generation. allowItem lets any item be dumped straight onto
  // it (see systems/smelting.ts)
  // built by combining a placed stone obstacle with coal (see combine.ts,
  // coal itself is a campfire product — see systems/cooking.ts) — not part
  // of procedural generation. allowItem lets any item be dumped straight
  // onto it (see systems/smelting.ts)
  furnace: {
    solid: true,
    pickable: true,
    allowItem: true,
    colors: { primary: '#c65a2e', secondary: '#5a2c17' },
  },
  // the furnace's cooler sibling — built by combining a placed stone
  // obstacle with wood (see combine.ts). allowItem lets rawMeat/meat/wood
  // be dumped onto it for cooking (see systems/cooking.ts); not as hot as
  // the furnace, so its glow (drawCampfireGlow in rendering.ts) is dimmer/
  // smaller than drawFurnaceGlow's. Deliberately a duller, more ember-red
  // pair than furnace's brighter orange, so the two read apart at a glance.
  campfire: {
    solid: true,
    pickable: true,
    allowItem: true,
    colors: { primary: '#8a3a22', secondary: '#4a1f12' },
  },
  // a diggable obstacle like stone/soil, not yet consumed by any recipe —
  // seeded near spawn (see buildWorldLayers in state/state.ts) so it's
  // visible/testable ahead of the combine recipe that will use it (a
  // spear or similar, held alongside ingot)
  wood: {
    solid: true,
    pickable: true,
    allowItem: false,
    colors: { primary: '#a9773f', secondary: '#6b4c22' },
  },
  // scrub/bush vegetation scattered in a ring around the oasis (see
  // buildVegetationRing in worldgen.ts) — solid so it reads as a real
  // obstacle to walk around, pickable like every other obstacle. Wild, it
  // starts with one ripe berry and grows no more; picked up and
  // placed onto 'soil' (made via the dirt + poop recipe, see combine.ts)
  // it grows a berry item over time (see updateBerryBushes in
  // systems/farming.ts) — moved back off soil, it goes idle again.
  berryBush: {
    solid: true,
    pickable: true,
    allowItem: false,
    colors: { primary: '#5a7a3a', secondary: '#33471f' },
  },
  // a choppable desert cactus (see Cactus in types.ts, CACTUS_MAX_HP below,
  // destroyCactus in systems/combat.ts) — reuses berryBush's exact green
  // palette on purpose, so the body reads as the same scrub-plant material; the red
  // fruit it drops (ITEM_DEFS.cactusFruit below) is drawn on top of this
  // body as its own accent color rather than baked into these colors (see
  // drawCactusBody in render/rendering.ts). Not pickable, same as tree —
  // has to be destroyed in combat, not lifted straight off the ground.
  cactus: {
    solid: true,
    pickable: false,
    allowItem: false,
    colors: { primary: '#5a7a3a', secondary: '#33471f' },
  },
  // a 2-tall tree: this entry is only the trunk/base cell, the sole thing
  // that occupies state.obstacles and collides — the canopy is a per-frame,
  // y-sorted visual one tile north of it with no data-layer presence of its
  // own (see TREE_CANOPY_COLORS below and the tree pass in render.ts), so
  // that tile stays walkable. Trunk colors reuse wood's palette (it's
  // literally a trunk); scattered in the oasis vegetation ring alongside
  // berryBush (see buildVegetationRing in worldgen.ts), placed as its own
  // ObstacleType rather than reusing 'wood' — see buildWorldLayers in
  // state/state.ts. Not directly pickable — a tree has to be chopped down
  // via combat (see TREE_MAX_HP, fellTree in systems/combat.ts) first,
  // which swaps this cell for a plain 'wood' obstacle (pickable: true).
  tree: {
    solid: true,
    pickable: false,
    allowItem: false,
    colors: { primary: '#a9773f', secondary: '#6b4c22' },
  },
  // a reed clump growing right at the oasis's edge (see buildVegetationRing
  // in worldgen.ts and REED_RING_MIN/MAX above) — wild and pickable like
  // berryBush, no HP/combat needed to harvest it. Drawn as a stalk cluster
  // rather than the generic nested-square body (see drawReedIcon in
  // render/rendering.ts). Combines with a second reed into rope (see
  // RECIPES in systems/combine.ts).
  reed: {
    solid: true,
    pickable: true,
    allowItem: false,
    colors: { primary: '#8fae4a', secondary: '#4f6b24' },
  },
};

// hp a tree has before fellTree (systems/combat.ts) swaps it for a plain
// 'wood' obstacle — first-pass balance number, double ENEMY_MAX_HP so
// chopping one down takes noticeably more hits than fighting a basic enemy
export const TREE_MAX_HP = 20;

// hp a cactus has before destroyCactus (systems/combat.ts) clears it and
// drops a cactusFruit — a smaller plant than a tree, so noticeably less hp,
// but still more than a basic enemy (see ENEMY_MAX_HP above) so it isn't a
// one-hit freebie
export const CACTUS_MAX_HP = 12;

// canopy color pair for the 2-tall tree above — render-only, not part of
// OBSTACLE_DEFS since the canopy has no collision/pickup identity of its
// own (see the tree pass in render.ts). A fuller forest green, kept
// visually distinct from berryBush's scrub green.
export const TREE_CANOPY_COLORS = {
  primary: '#3f7a3a',
  secondary: '#234d20',
};

// ---- floor defs: the layer beneath obstacles (see FloorType in types.ts)
// — walkable ground material an obstacle or item can sit on top of. No
// `solid` field like OBSTACLE_DEFS: everything here is walkable by
// definition, so nothing ever needs to check it. 'dirt' is placed under the
// oasis's vegetation ring (see buildWorldLayers in state/state.ts); 'soil'
// never enters the world at world-gen time, only crafted via the dirt +
// poop combine recipe (see RECIPES in systems/combine.ts) — it's what
// makes a berryBush standing on it grow berries (see updateBerryBushes in
// systems/farming.ts) rather than an obstacle in its own right — it needs
// no solidity/occupant-combine semantics of its own, just to be checked as
// the floor under a bush ----
export const FLOOR_DEFS: Record<
  FloorType,
  { pickable: boolean; colors: { primary: string; secondary: string } }
> = {
  dirt: {
    pickable: true,
    colors: { primary: '#6b4a30', secondary: '#43301f' },
  },
  // shares ITEM_DEFS.poop's exact colors on purpose — soil is dirt dug
  // through with poop (see RECIPES in systems/combine.ts), so it reads as
  // visibly richer/darker than plain dirt
  soil: {
    pickable: true,
    colors: { primary: '#4a3323', secondary: '#2b1d13' },
  },
};

// ---- item defs: the ground layer (loose, drawn per-frame, walkable) ----
export const ITEM_DEFS: Record<
  ItemType,
  { colors: { primary: string; secondary: string } }
> = {
  // dropped by a killed enemy (see ENEMY_DEFS' dropItem below) — a raw pink-
  // red, deliberately weaker/duller than meat's cooked brown below so the
  // two read as "before/after" the campfire (see systems/cooking.ts).
  // Edible as-is for a smaller heal than the cooked version (see
  // FOOD_HEAL_AMOUNTS below) — cooking it into meat is an upgrade, not a
  // requirement.
  rawMeat: {
    colors: { primary: '#c96a6a', secondary: '#7a3535' },
  },
  // rawMeat cooked on a campfire (see systems/cooking.ts) — a warm cooked
  // brown, distinct from rawMeat's raw pink-red. Left too long on the
  // campfire, it burns down to coal instead (see COOKS_TO_MEAT/
  // BURNS_TO_COAL in systems/cooking.ts).
  meat: {
    colors: { primary: '#8a5a3a', secondary: '#4f3120' },
  },
  // a campfire byproduct — burnt meat or burnt wood (see BURNS_TO_COAL in
  // systems/cooking.ts) — and the furnace's fuel (see RECIPES in
  // systems/combine.ts). A near-black char color, unlike anything else in
  // ITEM_DEFS.
  coal: {
    colors: { primary: '#3a3a3a', secondary: '#1a1a1a' },
  },
  // ore and the ingot it smelts into share colors on purpose
  ore: {
    colors: { primary: '#57c2c9', secondary: '#2f6a6e' },
  },
  ingot: {
    colors: { primary: '#57c2c9', secondary: '#2f6a6e' },
  },
  // crafted from ingot + ingot (see systems/combine.ts) — see WEAPON_DEFS
  // below for how holding it changes the player's attack. Shares colors
  // with ore/ingot on purpose (same lineage: ore -> ingot -> sword); drawn
  // with its own blade-shaped icon rather than the generic item square (see
  // drawSwordIcon in rendering.ts)
  sword: {
    colors: { primary: '#57c2c9', secondary: '#2f6a6e' },
  },
  // crafted from wood + rope (see RECIPES in systems/combine.ts) — see
  // WEAPON_DEFS below for its ranged attack stats. Shares wood's colors
  // (see OBSTACLE_DEFS.wood above) rather than rope's, since the
  // shaft/limb is what reads visually, not the string
  bow: {
    colors: { primary: '#a9773f', secondary: '#6b4c22' },
  },
  // dropped by a destroyed cactus (see destroyCactus in systems/combat.ts) —
  // a vivid red, deliberately unlike anything else in ITEM_DEFS, so it reads
  // as food at a glance. Heals CACTUS_FRUIT_HEAL_AMOUNT on use (see
  // useHeldItem in systems/player-actions.ts).
  cactusFruit: {
    colors: { primary: '#c1392b', secondary: '#7a2318' },
  },
  // grown by a berryBush obstacle standing on soil (see updateBerryBushes
  // in systems/farming.ts) — a brighter, more saturated red than
  // cactusFruit so the two still read apart despite both being "red food."
  // Drawn as 4 dots at BERRY_DOT_OFFSETS rather than the generic item
  // square (see drawItemIcon in render/rendering.ts), lining up with the
  // same 4 spots the berryBush's own preview dots sit at.
  berry: {
    colors: { primary: '#e0333f', secondary: '#8a1620' },
  },
  // dropped when most of a food's healing is wasted on (nearly) full hp (see
  // POOP_WASTE_SHARE and useHeldItem in systems/player-actions.ts) — combine with a
  // held dirt floor tile to make more soil (see RECIPES in
  // systems/combine.ts). Deliberately close to dirt's brown but darker, so
  // the two still read apart.
  poop: {
    colors: { primary: '#4a3323', secondary: '#2b1d13' },
  },
  // crafted from reed + reed (see OBSTACLE_DEFS.reed above and RECIPES in
  // systems/combine.ts) — a braided tan/khaki, distinct from wood's more
  // orange-brown
  rope: {
    colors: { primary: '#d8c48a', secondary: '#a4854a' },
  },
  // crafted from reed + rope (see RECIPES in systems/combine.ts) — recipe
  // + item only for now, no fishing/catch mechanic yet. Reed's own green
  // as the pole (primary) paired with rope's tan as the line (secondary),
  // so it visually reads as "built from those two" rather than a fresh
  // unrelated palette. Drawn with its own pole-and-line icon rather than
  // the generic item square (see drawFishingRodIcon in rendering.ts).
  fishingRod: {
    colors: { primary: '#8fae4a', secondary: '#a4854a' },
  },
  // crafted from wood + ingot: pounds on the sand to call a sandworm
  thumper: {
    colors: { primary: '#a9773f', secondary: '#57c2c9' },
  },
};

// ---- soil farming: a berryBush obstacle standing on soil floor spawns a
// berry item on its own cell after BERRY_BUSH_GROW_TICKS (if the cell
// doesn't already have one, see systems/farming.ts); harvesting it restarts
// the timer, so it keeps producing renewably as long as it's kept picked.
// Measured in ticks, like everything else that gates on state.tick, rather
// than milliseconds ----
// the starter/staple food, so a bit faster than the furnace/campfire timers
// below (a mid-tier crafting resource shouldn't be the fast option)
export const BERRY_BUSH_GROW_TICKS = 30; // ~7.5s at the current TICK_MS

// ---- furnace: ore placed on a furnace tile becomes an ingot after
// ORE_SMELT_TICKS; any other item placed there melts away after
// ITEM_MELT_TICKS unless it survives (see FURNACE_SURVIVORS in
// systems/smelting.ts). The player can pick the original item back up any
// time before its timer fires, canceling the job. ----
export const ORE_SMELT_TICKS = 20; // ~5s at the current TICK_MS
export const ITEM_MELT_TICKS = 8; // ~2s at the current TICK_MS

// ---- campfire: the furnace's cooler sibling (see systems/cooking.ts).
// rawMeat placed on a campfire becomes meat after RAW_MEAT_COOK_TICKS;
// meat or wood left there burns down to coal after CAMPFIRE_BURN_TICKS;
// anything else placed there is destroyed after CAMPFIRE_DESTROY_TICKS
// with nothing left (no survivor case, unlike the furnace's ingot). All
// three are slower than the furnace's equivalents above — "not as hot" —
// first-pass balance numbers, easy to retune. Same pick-back-up-to-cancel
// convention as the furnace. ----
export const RAW_MEAT_COOK_TICKS = 12; // ~3s at the current TICK_MS
export const CAMPFIRE_BURN_TICKS = 16; // ~4s at the current TICK_MS
export const CAMPFIRE_DESTROY_TICKS = 10; // ~2.5s at the current TICK_MS

// looks up the full color pair for anything the player can carry, whichever
// def table (OBSTACLE_DEFS, FLOOR_DEFS, or ITEM_DEFS) it belongs to — used
// by render.ts to draw an in-progress campfire job, which (unlike a furnace
// job) can hold an obstacle (wood), not just an item
export function carryColors(kind: CarryType): {
  primary: string;
  secondary: string;
} {
  if (kind in OBSTACLE_DEFS) return OBSTACLE_DEFS[kind as ObstacleType].colors;
  if (kind in FLOOR_DEFS) return FLOOR_DEFS[kind as FloorType].colors;
  return ITEM_DEFS[kind as ItemType].colors;
}

// looks up just the primary color — most callers (floating text, etc.)
// only need this
export function carryColor(kind: CarryType): string {
  return carryColors(kind).primary;
}

// ---- player: fixed worker+soldier combined role — picks up/places
// obstacles and food, and attacks nearby enemies ----
export const PLAYER_COLOR = '#d99a3f';
export const PLAYER_EDGE = '#8f5f1f';
export const PLAYER_INSET = 2;
export const PLAYER_MAX_HP = 100;
// duration of the white on-hit flash overlay, shared by the player and
// enemies (see render.ts, combat.ts's damagePlayer, ai.ts's
// attemptEnemyAttack, and player-actions.ts's attemptPlayerAttack)
export const HIT_FLASH_MS = 140;
export const PLAYER_ATK_DAMAGE = 3;
// measured in whole ticks (state.tick), not ms — attack cooldowns are
// gated against state.tick (see attemptPlayerAttack in
// systems/player-actions.ts), not wall-clock time, so cadence stays exact
// regardless of frame timing/hitches instead of drifting like a
// performance.now() comparison would
export const PLAYER_ATK_COOLDOWN_TICKS = 4;
// ticks a step onto the oasis's water takes before the next step is
// allowed, vs. the normal 1 tick per step everywhere else — see
// Player.nextMoveAt (types.ts) and tryPlayerStep (systems/player-actions.ts).
// Twice the normal pace, so wading through the water takes twice as long in
// real time without changing the fixed-tick simulation rate itself.
export const PLAYER_WATER_MOVE_TICKS = 2;

// a weapon is "equipped" simply by being held (see attemptPlayerAttack in
// systems/player-actions.ts) — no separate equip slot, so wielding one
// means your one carry slot isn't free for hauling ore/meat/etc. Only
// item types listed here override the unarmed PLAYER_ATK_DAMAGE/COOLDOWN_TICKS
// above; anything else held attacks unarmed. `range` (optional, in tiles)
// turns the weapon into a ranged attack: game.ts's attack-chase loop uses
// weaponRange (below) + inRange (systems/pathfinding.ts) to attack from
// distance instead of closing to adjacency, and attemptPlayerAttack
// (systems/player-actions.ts) fires a delayed-hit projectile instead of
// applying damage instantly. Weapons without `range` default to melee's
// exact range of 1 (plain orthogonal adjacency, no line-of-sight check).
export const WEAPON_DEFS: Partial<
  Record<ItemType, { damage: number; cooldownTicks: number; range?: number }>
> = {
  sword: { damage: 6, cooldownTicks: 4 },
  bow: { damage: 4, cooldownTicks: 5, range: 6 },
};

// range (in tiles) the currently held item can attack from — see
// WEAPON_DEFS' range field above.
export function weaponRange(held: CarryType | null): number {
  const weapon = held ? WEAPON_DEFS[held as ItemType] : undefined;
  return weapon?.range ?? 1;
}
// ---- sand trail: the tile the player steps off of gets a dark overlay (see
// leaveFootprint in state/state.ts) that fades out over FOOTPRINT_FADE_MS
// (render.ts). Recorded on the tile being left, not the one being walked
// onto, so the mark never sits directly under the player. FOOTPRINT_MAX
// bounds the backing array so a long walk doesn't grow it forever — oldest
// marks are dropped first, same as they'd have faded out anyway. ----
export const FOOTPRINT_FADE_MS = 3000;
export const FOOTPRINT_MAX = 400;
export const FOOTPRINT_MAX_ALPHA = 0.18;
// same role as FOOTPRINT_MAX_ALPHA/FOOTPRINT_FADE_MS above, but for the
// pale wake mark a footprint on water renders as instead (see drawWake in
// rendering.ts). WAKE_MAX_ALPHA is higher than the sand darken since a
// light mark needs more opacity to read clearly against the water;
// WAKE_FADE_MS is shorter so the trailing stream reads as motion right
// behind the player rather than lingering.
export const WAKE_MAX_ALPHA = 0.35;
export const WAKE_FADE_MS = 700;

// hp spent per tile the player steps onto, however the step was triggered
// (keyboard, click-to-move, or auto-pathing toward an attack target)
export const PLAYER_MOVE_HP_COST = 0.5;
// hp spent per landed player attack (unarmed or with a weapon), same
// exertion-cost mechanic as PLAYER_MOVE_HP_COST
export const PLAYER_ATK_HP_COST = 1;
// standing still long enough gives 1 hp back every REGEN_TICKS, and much more
// often within the bright part of a campfire's light (in tiles)
export const PLAYER_REST_TICKS = 8;
export const PLAYER_REGEN_TICKS = 20;
export const PLAYER_FIRE_REGEN_TICKS = 4;
export const PLAYER_FIRE_REGEN_RADIUS = 5;
// hp restored by using (eating) a held rawMeat item — weaker than
// MEAT_HEAL_AMOUNT below, since cooking it on a campfire (see
// systems/cooking.ts) is the upgrade path, not a requirement
export const RAW_MEAT_HEAL_AMOUNT = 20;
// hp restored by using (eating) a held meat item, see useHeldItem in
// systems/player-actions.ts — the best healing option, same role energy
// used to fill
export const MEAT_HEAL_AMOUNT = 100;
// hp restored by using (eating) a held cactusFruit item, same mechanic as
// MEAT_HEAL_AMOUNT above (see useHeldItem in systems/player-actions.ts)
export const CACTUS_FRUIT_HEAL_AMOUNT = 50;
// hp restored by using (eating) a held berry item — deliberately weaker
// than MEAT_HEAL_AMOUNT/CACTUS_FRUIT_HEAL_AMOUNT, since berries are the
// reliable renewable staple (see systems/farming.ts) rather than the best
// healing option.
export const BERRY_HEAL_AMOUNT = 20;
// the player poops when at least this share of a food's healing is wasted
export const POOP_WASTE_SHARE = 0.8;

// food items that heal on use/eat, and by how much — shared by
// player-actions.ts's useHeldItem (the player eating) and systems/ai.ts (a
// jerboa sensing/stealing food, then eating it once it's fled far enough —
// see ENEMY_DEFS.jerboa's foodSenseRadius and resolveEat in ai.ts), so
// "what counts as food" stays in one place. Anything not listed here isn't
// food to either of them.
export const FOOD_HEAL_AMOUNTS: Partial<Record<ItemType, number>> = {
  rawMeat: RAW_MEAT_HEAL_AMOUNT,
  meat: MEAT_HEAL_AMOUNT,
  cactusFruit: CACTUS_FRUIT_HEAL_AMOUNT,
  berry: BERRY_HEAL_AMOUNT,
};

// ---- enemies: wander until they see you, then either chase-and-attack or
// flee, depending on the type (see ENEMY_DEFS.fleesOnSight below, which
// mirrors WEAPON_DEFS' per-variant-table shape); a few timing knobs stay
// flat/global since no type diverges on them yet — trivial to move into
// ENEMY_DEFS later if one needs to. ----
export const JERBOA_COUNT = 12; // first-pass balance number, easy to retune
// in ticks — see PLAYER_ATK_COOLDOWN_TICKS's comment on why this is
// gated against state.tick rather than wall-clock time
// how long a jerboa leaves food alone after stealing some, so one of them
// can't empty every bush around the player
export const STEAL_COOLDOWN_TICKS = 60_000 / TICK_MS;
export const ENEMY_LOSE_AGGRO_MS = 4000;
// 1 tick — throttles repathing only, so unlike the attack cooldowns above
// it's fine to stay wall-clock/ms rather than gated on state.tick
export const ENEMY_REPATH_MS = 250;
export const ENEMY_SPAWN_MIN_DIST = 10; // keep initial spawns away from the player's start

// per-type combat/behavior/appearance stats — makeEnemy (entities.ts) reads
// this instead of taking flat constants, and systems/ai.ts's updateEnemy
// reads it every tick, so a new enemy type is a data addition here rather
// than a rearchitecture. `leashRadius` is only consulted when the enemy has
// a non-null `home` (see ai.ts) — a jerboa never leashes (home is always
// null), so Infinity there is just "never applies", not a real distance.
// `fleesOnSight`/`fleeRadius`/`foodSenseRadius`/`hopHeight` are all "off" (0
// or false) for a type that doesn't use them, rather than omitted, so every
// entry has the same shape. First-pass balance numbers throughout, easy to
// retune.
// how long a sleeping guardian takes to open up before it can move or attack
export const GUARDIAN_WAKE_TICKS = 2;
// it bursts out with one jump at the player, at most this many tiles far
export const GUARDIAN_JUMP_TILES = 3;
export const GUARDIAN_JUMP_HEIGHT = 20; // px
// ---- the sandworm (systems/worm.ts); times in ticks, distances in tiles ----
export const WORM_COUNT = 4; // spread over the map, which they roam freely
export const WORM_SPAWN_DISTANCE = 80; // at least this far from the player
export const WORM_HEAR_RADIUS = 14;
export const WORM_HUNT_RADIUS = 22; // hears further once it's after someone
// without hearing a footstep it gives up after SEARCH ticks, or after FORGET ticks
// once it has attacked: standing still is no way out of the first attack
export const WORM_SEARCH_TICKS = 160;
export const WORM_FORGET_TICKS = 12;
export const WORM_CALM_TICKS = 1200; // deaf for the first 5 minutes of a world
export const WORM_REST_TICKS = 24; // after an attack
// once it hears someone it goes deeper: its trail is gone after SINK ticks, and
// it stays out of sight for at least HIDE ticks (the sinking included) before it attacks
export const WORM_SINK_TICKS = 3;
export const WORM_HIDE_TICKS = 8;
// chance per tick that it does so while it just roams, and that it comes back up
export const WORM_ROAM_SINK_CHANCE = 1 / 32;
export const WORM_CALL_SINK_DISTANCE = 16; // from the thumper that calls it
export const WORM_LOST_TICKS = 480; // after losing the player
// how close it swims up before each attack; the mouth then opens right under
// the player
export const WORM_ATTACK_DISTANCE = { charge: [10, 14], mouth: [4, 5] };
export const WORM_HUNT_SPEED = 2; // tiles per tick, under the sand
// `warn`: coming up, still out of sight. `dive`: how long before the end of its
// run the head goes back under. `speed` in tiles per tick
export const WORM_CHARGE = { warn: 2, run: 7, dive: 2, speed: 2 };
// opening, pulling (at `least` this long when a stone shuts it), closing
export const WORM_MOUTH = {
  open: 6, // three steps take the player out of it: half of this to react
  pull: 24,
  least: 8,
  shut: 2,
  reach: 8,
  every: 3, // ticks between two pulls of one tile, if the player keeps moving
  radius: 2,
};
// the worm is so thick that a weapon reaches it from further away
export const WORM_THICKNESS = 3;
export const WORM_TREASURE: ItemType[] = ['ingot', 'ingot', 'ingot'];

export const ENEMY_DEFS: Record<
  EnemyType,
  {
    maxHp: number;
    atkDamage: number;
    atkCooldownTicks: number;
    aggroRadius: number;
    wanderRadius: number;
    wanderMinMs: number;
    wanderMaxMs: number;
    leashRadius: number;
    // true if sighting the player triggers a flee instead of a chase+attack
    // (see updateEnemy in systems/ai.ts) — a fleeing type never reaches
    // attemptEnemyAttack, so its atkDamage/atkCooldownTicks above are inert.
    fleesOnSight: boolean;
    // how far (tiles, from the player) a flee runs before stopping — "not
    // very far", deliberately bigger than aggroRadius so it actually puts
    // distance between itself and its own detection range rather than
    // oscillating right at the boundary. Unused (0) for a type that never
    // flees.
    fleeRadius: number;
    // detection range (tiles) for loose food items on the ground while
    // wandering — see findNearestFoodItem in ai.ts. 0 = doesn't forage at
    // all.
    foodSenseRadius: number;
    // per-frame cosmetic hop-arc height in px, applied only at draw time
    // (see render.ts) — purely visual, no effect on movement speed/timing.
    // 0 = no hop, draws flat like every other enemy.
    hopHeight: number;
    dropItem: ItemType | null;
    colors: { primary: string; secondary: string };
    inset: number;
  }
> = {
  // a small skittish desert rodent (the mouse-kangaroo/jerboa Dune
  // references) that roams the *entire* map (home is always null, unlike
  // the guardian) searching for loose food, steals one when it finds it,
  // and never fights back — see updateEnemy in systems/ai.ts for the
  // flee/forage state machine. atkDamage/atkCooldownTicks are inert
  // (fleesOnSight is true, so it never reaches the attack branch) but kept
  // as explicit values rather than omitted, since every ENEMY_DEFS entry
  // shares the same shape.
  jerboa: {
    maxHp: 4,
    atkDamage: 0,
    atkCooldownTicks: 2,
    aggroRadius: 3,
    wanderRadius: 3,
    // snappier cadence than the guardian's — reads as more energetic, and
    // re-evaluates its wander target more often, which helps it actually
    // cover the whole map searching for food over time
    wanderMinMs: 700,
    wanderMaxMs: 1600,
    leashRadius: Infinity,
    fleesOnSight: true,
    fleeRadius: 7,
    // the largest of the three radii — it's meant to find food anywhere on
    // the map over repeated wander cycles, not just nearby
    foodSenseRadius: 12,
    hopHeight: 4,
    dropItem: 'rawMeat',
    // same sandstone as the guardian on purpose (the user asked for "the
    // same color") — a smaller inset (below) is what tells them apart
    // visually
    colors: { primary: '#9c8465', secondary: '#5e4b34' },
    inset: 5,
  },
  // lives in a specific boulder-cluster structure (see
  // planGuardianClusters in worldgen.ts and
  // spawnEnemies in entities/entities.ts). It sleeps on its home tile,
  // looking just like the rocks around it (see isDormant in state/state.ts),
  // until the player comes close or hits it. Then it opens up, jumps at them, chases, gives
  // up at leashRadius, and walks home (wanderRadius 0) to sleep again. Never
  // flees or forages — all four jerboa-specific fields are off.
  boulderGuardian: {
    maxHp: 5,
    atkDamage: 5, // about 3 bites in a fight without a weapon
    atkCooldownTicks: 2,
    aggroRadius: 3,
    wanderRadius: 0,
    wanderMinMs: 800,
    wanderMaxMs: 1800,
    leashRadius: 6,
    fleesOnSight: false,
    fleeRadius: 0,
    foodSenseRadius: 0,
    hopHeight: 0,
    dropItem: null, // made of stone
    colors: { primary: '#5f5853', secondary: '#2a1f24' },
    inset: 3,
  },
  // the boss: one per world. It has its own behavior in systems/worm.ts and
  // its own drawing in render/worm-art.ts, so most of this is unused
  sandworm: {
    maxHp: 40,
    atkDamage: 30,
    atkCooldownTicks: 0,
    aggroRadius: 0,
    wanderRadius: 0,
    wanderMinMs: 0,
    wanderMaxMs: 0,
    leashRadius: Infinity,
    fleesOnSight: false,
    fleeRadius: 0,
    foodSenseRadius: 0,
    hopHeight: 0,
    dropItem: null, // it drops what it has eaten
    colors: { primary: '#69422a', secondary: '#2a1f24' },
    inset: 0,
  },
};

// ---- boulder guardian placement: which boulder-cluster structures (see
// MIN_STRUCTURE_SIZE/findRegions above) get inhabited, and by how many
// guardians — see planGuardianClusters in worldgen.ts. First-pass balance
// numbers, same spirit as ORE_SPAWN_CHANCE. ----
export const GUARDIAN_PLACEMENT_SALT = 0x7f4a7c15; // distinct from the other placement salts
// exploring boulders for resources is meant to be a risk: most big ones (the
// ones that can hold ore) are inhabited, and some small ones. The tiniest
// never are, so there are always a few safe stones to pick up.
export const GUARDIAN_MIN_CLUSTER_SIZE = 4;
export const GUARDIAN_SMALL_INHABIT_CHANCE = 0.35; // below MIN_STRUCTURE_SIZE
export const GUARDIAN_INHABIT_CHANCE = 0.75; // from MIN_STRUCTURE_SIZE up
export const GUARDIAN_TILES_PER_GUARDIAN = 15; // cluster size per additional guardian, beyond the first
export const GUARDIAN_MAX_PER_CLUSTER = 4;

// ---- ranged weapon projectiles (see systems/combat.ts's fireProjectile/
// updateProjectiles): a shot's hit/damage is decided at fire time, but
// applied `travelTicks` later, based on distance. OSRS-style constant —
// tiles of travel distance per simulation tick, e.g. a 3-tile shot takes 1
// tick to land, a 6-tile shot takes 2. Purely a cosmetic delay before the
// existing damageEnemy resolution runs; not a simulated physics object that
// can be dodged or missed by the target moving out of the way. ----
export const PROJECTILE_TILES_PER_TICK = 3;
