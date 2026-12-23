// GameState lifecycle and terrain/entity-occupancy queries. Entity factories
// and generic actor-movement primitives live in entities/entities.ts instead —
// this module never imports them; `createGameState`/`regenerateWorld` take
// `spawnEnemies` as a callback parameter so the two files don't form an
// import cycle (entities/entities.ts imports randomOpenTile from here, one
// direction only).
import type {
  BerryBush,
  Cactus,
  CarryType,
  Enemy,
  FloorType,
  GameRefs,
  GameState,
  Hand,
  Item,
  ItemType,
  ObstacleType,
  Player,
  Point,
  Tree,
  WormAttack,
  WormState,
} from '../types/types';
import type { Cell } from '../worldgen/worldgen';
import {
  BERRY_BUSH_GROW_TICKS,
  BUSH_RING_MAX,
  BUSH_RING_MIN,
  BUSH_SPAWN_CHANCE,
  CACTUS_MAX_HP,
  CACTUS_PLACEMENT_SALT,
  CACTUS_SPAWN_CHANCE,
  CACTUS_SPAWN_SAFETY_R,
  ENEMY_LOSE_AGGRO_MS,
  FLOOR_DEFS,
  FOOTPRINT_MAX,
  GUARDIAN_WAKE_TICKS,
  INITIAL_SEED,
  MAP_H,
  MAP_W,
  MIN_STRUCTURE_SIZE,
  OASIS_DISTANCE_TILES,
  OASIS_PLACEMENT_SALT,
  OASIS_RADIUS,
  OBSTACLE_DEFS,
  ORE_SPAWN_CHANCE,
  PLAYER_MAX_HP,
  REED_RING_MAX,
  REED_RING_MIN,
  REED_SPAWN_CHANCE,
  RESOURCE_PLACEMENT_SALT,
  SPAWN_X,
  SPAWN_Y,
  STARTER_SUPPLIES,
  TICK_MS,
  TILE,
  TREE_MAX_HP,
  TREE_RING_MAX,
  TREE_RING_MIN,
  TREE_SPAWN_CHANCE,
  VEGETATION_PLACEMENT_SALT,
  WORM_CHARGE,
  WORM_HUNT_SPEED,
  WORM_MOUTH,
  WEAPON_DEFS,
} from '../constants';
import {
  buildCactusScatter,
  buildMap,
  buildOasisPatch,
  buildStones,
  buildVegetationRing,
  findRegions,
  interiorCells,
  mulberry32,
  OASIS,
} from '../worldgen/worldgen';
import {
  buildGroundAtlas,
  buildWorldMapAtlas,
  patchGroundAtlasTile,
  patchWorldMapAtlasTile,
} from '../render/ground-atlas';

export function terrainWalkable(
  state: GameState,
  x: number,
  y: number,
): boolean {
  if (x < 0 || y < 0 || y >= state.map.length || x >= state.map[0].length)
    return false;
  return true;
}

export function isSolid(state: GameState, x: number, y: number): boolean {
  const o = state.obstacles.get(x + ',' + y);
  return o !== undefined && OBSTACLE_DEFS[o].solid;
}

// a fresh, full-hp tree at (x,y) — used both by world-gen (buildWorldLayers
// below, via setObstacle) and by persistence.ts's decodeObstacleGrid.
// Defined here rather than in entities/entities.ts (which has the
// equivalent makeEnemy factory) so this module doesn't
// need to import entities.ts and reintroduce the import cycle the module
// layout deliberately avoids (entities.ts already imports one-way from
// this file). A tree never moves, so px/py are just a static snapshot of
// tileX/tileY * TILE, not kept in sync by anything.
export function makeTreeAt(x: number, y: number): Tree {
  return {
    kind: 'tree',
    tileX: x,
    tileY: y,
    px: x * TILE,
    py: y * TILE,
    hp: TREE_MAX_HP,
    maxHp: TREE_MAX_HP,
    flashUntil: 0,
  };
}

// a fresh, full-hp cactus at (x,y) — mirrors makeTreeAt above, used both by
// world-gen (buildWorldLayers below, via setObstacle) and by
// persistence.ts's decodeObstacleGrid. Never moves, so px/py are a static
// snapshot like a tree's.
export function makeCactusAt(x: number, y: number): Cactus {
  return {
    kind: 'cactus',
    tileX: x,
    tileY: y,
    px: x * TILE,
    py: y * TILE,
    hp: CACTUS_MAX_HP,
    maxHp: CACTUS_MAX_HP,
    flashUntil: 0,
  };
}

// a fresh berryBush at (x,y), its grow timer starting from `tick` — used by
// world-gen (buildWorldLayers below, tick 0), setObstacle (the current
// state.tick, so a player-placed bush starts its own wait right away), and
// persistence.ts's decodeObstacleGrid (the loaded tick). Never ready
// immediately: placing/loading a bush starts the same
// BERRY_BUSH_GROW_TICKS wait as any regrow (see doPickup in
// systems/player-actions.ts, which re-arms it the same way once harvested).
export function makeBerryBushAt(x: number, y: number, tick: number): BerryBush {
  return { x, y, readyAt: tick + BERRY_BUSH_GROW_TICKS };
}

export function setObstacle(
  state: GameState,
  x: number,
  y: number,
  type: ObstacleType | null,
): void {
  const key = x + ',' + y;
  if (type) {
    state.obstacles.set(key, type);
  } else {
    state.obstacles.delete(key);
  }
  if (type === 'furnace') state.furnaces.set(key, { x, y });
  else state.furnaces.delete(key);
  if (type === 'campfire') state.campfires.set(key, { x, y });
  else state.campfires.delete(key);
  if (type === 'tree') state.trees.set(key, makeTreeAt(x, y));
  else state.trees.delete(key);
  if (type === 'cactus') state.cacti.set(key, makeCactusAt(x, y));
  else state.cacti.delete(key);
  if (type === 'berryBush')
    state.berryBushes.set(key, makeBerryBushAt(x, y, state.tick));
  else state.berryBushes.delete(key);
  patchGroundAtlasTile(
    state.refs,
    state.map,
    state.floor,
    state.obstacles,
    x,
    y,
  );
  patchWorldMapAtlasTile(
    state.refs,
    state.map,
    state.floor,
    x,
    y,
    state.obstacles.get(key),
  );
}

export function floorAt(
  state: GameState,
  x: number,
  y: number,
): FloorType | undefined {
  return state.floor.get(x + ',' + y);
}

// mirrors setObstacle for the floor layer — floor never affects furnaces or
// solidity (see FLOOR_DEFS's comment in constants.ts), so this is just the
// map mutation plus the same atlas repatch.
export function setFloor(
  state: GameState,
  x: number,
  y: number,
  type: FloorType | null,
): void {
  const key = x + ',' + y;
  if (type) state.floor.set(key, type);
  else state.floor.delete(key);
  patchGroundAtlasTile(
    state.refs,
    state.map,
    state.floor,
    state.obstacles,
    x,
    y,
  );
  patchWorldMapAtlasTile(
    state.refs,
    state.map,
    state.floor,
    x,
    y,
    state.obstacles.get(key),
  );
}

// writes `type` as the occupant at (x,y), first clearing whichever existing
// occupant `type` is about to replace — needed because a combine result can
// land in a different layer than either its held or target inputs came
// from (e.g. dirt + poop -> soil: a floor result from a held-floor +
// target-item combine, see RECIPES in systems/combine.ts). An obstacle that
// allows an item on top of it (furnace) is only cleared when it's the
// obstacle layer itself being overwritten, so placing an item on top of it
// leaves the obstacle in place. Reuses setObstacle/setFloor for their
// respective layers so the ground atlas patch still happens either way.
export function setOccupant(
  state: GameState,
  x: number,
  y: number,
  type: CarryType | null,
): void {
  const key = x + ',' + y;
  const existingObstacle = state.obstacles.get(key);
  const obstacleBlocks =
    existingObstacle !== undefined &&
    !OBSTACLE_DEFS[existingObstacle].allowItem;

  if (obstacleBlocks) setObstacle(state, x, y, null);
  else state.items.delete(key);

  if (type === null) return;
  if (type in FLOOR_DEFS) setFloor(state, x, y, type as FloorType);
  else if (type in OBSTACLE_DEFS)
    setObstacle(state, x, y, type as ObstacleType);
  else state.items.set(key, { x, y, type: type as ItemType });
}

export function obstacleAt(
  state: GameState,
  x: number,
  y: number,
): ObstacleType | undefined {
  return state.obstacles.get(x + ',' + y);
}

export function itemAt(
  state: GameState,
  x: number,
  y: number,
): Item | undefined {
  return state.items.get(x + ',' + y);
}

// removes the loose item at (x,y). Taking a berry off its still-standing
// berryBush restarts the bush's grow timer, so the same bush keeps producing
// as long as it's kept picked — by the player or by a jerboa.
export function takeItem(state: GameState, x: number, y: number): void {
  const key = x + ',' + y;
  state.items.delete(key);
  const bush = state.berryBushes.get(key);
  if (bush) bush.readyAt = state.tick + BERRY_BUSH_GROW_TICKS;
}

// single occupancy check across both layers — replaces the repeated
// `!isSolid(...) && !itemAt(...)` pattern that used to appear at every call
// site that just needs to know "is anything here". For an obstacle that
// allows an item on top of it (furnace, campfire), an item sitting there
// takes priority over the obstacle itself, so combining/picking up targets
// the item rather than the furnace/campfire underneath.
export function occupantAt(
  state: GameState,
  x: number,
  y: number,
): ObstacleType | ItemType | null {
  const obstacle = obstacleAt(state, x, y);
  if (obstacle !== undefined && !OBSTACLE_DEFS[obstacle].allowItem)
    return obstacle;
  const item = itemAt(state, x, y)?.type;
  if (item !== undefined) return item;
  return obstacle ?? null;
}

// true when (x,y) is an obstacle that allows an item on top of it (furnace,
// campfire) and nothing is already sitting there — the direct-placement
// slot an item can drop into without going through the obstacle/combine
// check, since occupantAt reports a bare allowItem obstacle as occupied (so
// pickup/click routing still finds it). Also excludes a cell with an
// in-progress furnace or campfire job, which lives outside state.items and
// would otherwise get silently shadowed by a new drop.
export function openForItem(state: GameState, x: number, y: number): boolean {
  const key = x + ',' + y;
  const obstacle = obstacleAt(state, x, y);
  return (
    obstacle !== undefined &&
    OBSTACLE_DEFS[obstacle].allowItem &&
    !state.items.has(key) &&
    !state.smelters.has(key) &&
    !state.campfireJobs.has(key)
  );
}

export function isEnemyAt(state: GameState, x: number, y: number): boolean {
  return state.enemies.some(
    (e) => e.hp > 0 && !e.worm && e.tileX === x && e.tileY === y,
  );
}

// starts an attack and moves the worm to where it can be hit
export function startWormAttack(
  state: GameState,
  worm: Enemy,
  charge: WormAttack['charge'],
  now: number,
): void {
  const { open, pull, shut } = WORM_MOUTH;
  const { warn, run } = WORM_CHARGE;
  worm.worm!.attack = {
    x: worm.tileX,
    y: worm.tileY,
    startsAt: state.tick,
    endsAt: state.tick + (charge ? warn + run : open + pull + shut),
    charge,
    hit: false,
    began: now,
    feet: null,
    caught: [],
  };
  worm.worm!.goal = null;
  worm.worm!.sankAt = null;
  worm.worm!.attacked = true;
  worm.worm!.path = [];
  worm.moving = false;
  worm.px = worm.tileX * TILE;
  worm.py = worm.tileY * TILE;
}

// where the head of a charging worm is, in tiles, `t` ticks after it started.
// It swims on without a stop, slowing down until it comes up
export function chargeAt({ x, y, charge }: WormAttack, t: number): Point {
  const { warn, run, speed } = WORM_CHARGE;
  const under = Math.min(t, warn),
    out = Math.max(0, Math.min(run, t - warn));
  const slower = (WORM_HUNT_SPEED - speed) / warn;
  const gone =
    WORM_HUNT_SPEED * under - (slower * under ** 2) / 2 + speed * out;
  return { x: x + charge!.x * gone, y: y + charge!.y * gone };
}

// the tile a weapon has to reach: of a charging worm any part of its back will do
export function tileToHit(
  { kind, tileX: x, tileY: y, ...target }: Enemy | Tree | Cactus,
  from: Point,
): Point {
  const charge =
    kind === 'enemy' && 'worm' in target ? target.worm?.attack?.charge : null;
  if (!charge) return { x, y };
  const behind = (x - from.x) * charge.x + (y - from.y) * charge.y;
  const back = Math.max(0, Math.min(6, behind));
  return { x: x - charge.x * back, y: y - charge.y * back };
}

// a worm can only be seen and hit while it's out of the sand
export const isUnderSand = (
  state: GameState,
  { worm }: { worm?: WormState | null },
): boolean => {
  if (!worm) return false;
  const { attack } = worm;
  if (!attack) return true;
  if (attack.charge)
    return (
      state.tick <= attack.startsAt + WORM_CHARGE.warn ||
      state.tick >= attack.endsAt - 1
    );
  return state.tick < attack.startsAt + WORM_MOUTH.open;
};

// whether the tile at (x,y) shows a part of the worm
function isOnWorm(
  state: GameState,
  enemy: Enemy,
  x: number,
  y: number,
): boolean {
  if (isUnderSand(state, enemy)) return false;
  const attack = enemy.worm!.attack!;
  if (attack.charge) {
    const head = chargeAt(attack, state.tick - attack.startsAt);
    const { x: dx, y: dy } = attack.charge;
    const behind = (head.x - x) * dx + (head.y - y) * dy;
    // it stands 3 tiles tall, which on screen is up
    if (dx)
      return behind >= -1.5 && behind <= 6 && y <= head.y && y >= head.y - 3;
    return (
      Math.abs(x - head.x) <= 2 && behind >= (dy < 0 ? -3.5 : -1) && behind <= 6
    );
  }
  return Math.hypot(x - attack.x, y - attack.y) <= 2.6;
}

// while an enemy is mid-step it's drawn between two tiles, so a click on the
// one it's leaving counts too — a near miss would put down the held weapon
export function enemyAtClick(
  state: GameState,
  x: number,
  y: number,
): Enemy | undefined {
  const alive = state.enemies.filter((e) => e.hp > 0 && !e.worm);
  return (
    alive.find((e) => e.tileX === x && e.tileY === y) ??
    alive.find((e) => e.moving && e.fromX === x && e.fromY === y) ??
    state.enemies.find((e) => e.worm && isOnWorm(state, e, x, y))
  );
}

// a guardian asleep at home, which looks like a rock
export const isDormant = (enemy: Enemy): boolean =>
  enemy.state === 'wander' &&
  !enemy.moving &&
  enemy.tileX === enemy.home?.x &&
  enemy.tileY === enemy.home.y;

// makes an enemy go after the player; a sleeping guardian opens up first
export function startChase(state: GameState, enemy: Enemy, now: number): void {
  if (isDormant(enemy)) enemy.wakesAt = state.tick + GUARDIAN_WAKE_TICKS;
  enemy.target = state.player;
  enemy.state = 'chase';
  enemy.aggroUntil = now + ENEMY_LOSE_AGGRO_MS;
}

export function isPlayerAt(state: GameState, x: number, y: number): boolean {
  return state.player.tileX === x && state.player.tileY === y;
}

// left/right hand accessors — every read/write of a player's held item goes
// through these instead of branching on `hand` inline, so the two hands stay
// symmetric across player-actions.ts/render.ts/hud.ts/game.ts
export function getHeld(player: Player, hand: Hand): CarryType | null {
  return hand === 'left' ? player.heldLeft : player.heldRight;
}

// what the player attacks with: the weapon in the hand that clicked, or else
// the one in the other hand
export function attackWith(player: Player): CarryType | null {
  const { heldLeft: left, heldRight: right, attackHand } = player;
  const [own, other] = attackHand === 'right' ? [right, left] : [left, right];
  return [own, other].find((held) => held && held in WEAPON_DEFS) ?? own;
}

export function setHeld(
  player: Player,
  hand: Hand,
  value: CarryType | null,
): void {
  if (hand === 'left') player.heldLeft = value;
  else player.heldRight = value;
}

// sets attackTarget and attackHand together — every attackTarget assignment
// should go through this (or clearAttackTarget below) rather than touching
// attackTarget directly, so attackHand can't drift out of sync with it. The
// one deliberate exception is damagePlayer's retaliation in combat.ts,
// which isn't click-initiated and leaves attackHand as whatever it already
// was (see that call site's comment).
export function setAttackTarget(
  player: Player,
  target: Enemy | Tree | Cactus,
  hand: Hand,
): void {
  player.attackTarget = target;
  player.attackHand = hand;
}

export function clearAttackTarget(player: Player): void {
  player.attackTarget = null;
  player.attackHand = null;
}

function freeForPlayer(state: GameState, x: number, y: number): boolean {
  return (
    terrainWalkable(state, x, y) &&
    !isSolid(state, x, y) &&
    !isEnemyAt(state, x, y)
  );
}

export function walkable(state: GameState, x: number, y: number): boolean {
  return freeForPlayer(state, x, y) && !isPlayerAt(state, x, y);
}

export function randomOpenTile(state: GameState): Point | null {
  for (let tries = 0; tries < 300; tries++) {
    const x = 1 + Math.floor(state.rng() * (MAP_W - 2));
    const y = 1 + Math.floor(state.rng() * (MAP_H - 2));
    if (
      !occupantAt(state, x, y) &&
      !isEnemyAt(state, x, y) &&
      !isPlayerAt(state, x, y)
    )
      return { x, y };
  }
  return null;
}

// places an item at (tx,ty), falling back to a neighboring open tile if
// that exact spot is occupied — shared by world-gen food seeding, player
// drops, and combat.ts's death drops, so a carried/dropped item never has
// nowhere to go
export function placeItemNear(
  state: GameState,
  tx: number,
  ty: number,
  type: ItemType,
): boolean {
  // the origin tile is where the dropping actor itself is standing, so its
  // own occupancy there doesn't make it "taken" — only ring tiles need the
  // player occupancy check, otherwise dropping at (tx,ty) always fails (the
  // actor is always standing there) and pushes the item onto a ring tile
  const freeAt = (x: number, y: number, isOrigin: boolean) =>
    terrainWalkable(state, x, y) &&
    !occupantAt(state, x, y) &&
    !isEnemyAt(state, x, y) &&
    (isOrigin || !isPlayerAt(state, x, y));
  let dropX = tx,
    dropY = ty;
  if (!freeAt(dropX, dropY, true)) {
    const ring = [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [1, 1],
      [-1, 1],
      [1, -1],
      [-1, -1],
    ];
    let placed = false;
    for (const [dx, dy] of ring) {
      if (freeAt(tx + dx, ty + dy, false)) {
        dropX = tx + dx;
        dropY = ty + dy;
        placed = true;
        break;
      }
    }
    if (!placed) return false;
  }
  state.items.set(dropX + ',' + dropY, { x: dropX, y: dropY, type });
  return true;
}

// paints the one oasis patch into `map`'s background layer and returns the
// cells it touched — callers that also build state.obstacles
// (buildWorldLayers below) use the returned set to keep stone from
// generating underneath it; loadGame (persistence.ts) only uses this for
// saves from before the water itself was saved
export function paintOasis(
  map: number[][],
  seed: number,
  distance = OASIS_DISTANCE_TILES,
): Set<string> {
  const rng = mulberry32(seed ^ OASIS_PLACEMENT_SALT);
  const oasis = buildOasisPatch(
    rng,
    MAP_W,
    MAP_H,
    SPAWN_X,
    SPAWN_Y,
    distance,
    OASIS_RADIUS,
  );
  for (const key of oasis) {
    const [x, y] = key.split(',').map(Number);
    map[y][x] = OASIS;
  }
  return oasis;
}

// builds the noise-generated 'stone' layer via worldgen.ts's buildStones
// (left completely untouched), then enumerates the separated boulder-cluster
// "structures" that noise pass produces (findRegions, called directly on
// buildStones' own `stones` set — each connected clump of solid tiles is one
// structure) and, for every one at or above MIN_STRUCTURE_SIZE, rolls ore
// independently on each interior cell (worldgen.ts's interiorCells, so ore
// never lands on a structure's outer edge — it has to be dug into, not just
// walked up to) at ORE_SPAWN_CHANCE. Ore is an item placed on cells that
// stay 'stone' — same pattern the ground already uses for it elsewhere
// (doPickup checks state.items before the obstacle, so the item is grabbed
// on approach and the stone obstacle itself still needs a separate dig to
// clear). Resource items are returned separately since state.items isn't
// populated until after the atlas is built (see
// createGameState/regenerateWorld). Clusters below the threshold are left
// as plain undecorated stone — small rubble, not real scavenge sites.
// Because buildStones' spawn-safety carve always removes a 25-tile bubble
// from `stones` regardless of seed, the player never spawns inside a
// structure — it always starts in the open wasteland and has to go find one.
// Also paints the one oasis patch into `map` and carves it out of `stones`
// so the two features never fight for the same cells (see paintOasis above).
// Finally scatters vegetation in a ring around the oasis (buildVegetationRing)
// — bushes as 'berryBush' obstacles, trees as a dedicated 2-tall 'tree' obstacle
// (only the trunk cell collides or occupies state.obstacles; the canopy is a
// per-frame, y-sorted visual — see the tree pass in render.ts) — carved out
// of `stones` the same way the oasis itself is, so vegetation never tries to
// grow out of a boulder. A tree's trunk cell gets a 'dirt' floor tile
// underneath it (the floor layer, see FloorType in types.ts); a wild bush
// gets no floor at all, so after the one ripe berry it starts with it sits
// there inert until moved onto soil
// (see updateBerryBushes in systems/farming.ts) — soil never enters the
// world at world-gen time, only via the dirt + poop combine recipe (see
// RECIPES in systems/combine.ts). Picking up the obstacle only touches
// state.obstacles, so a tree's floor is left exposed automatically, no
// special-casing needed.
function buildWorldLayers(
  seed: number,
  map: number[][],
  tick: number,
): {
  floor: Map<string, FloorType>;
  obstacles: Map<string, ObstacleType>;
  trees: Map<string, Tree>;
  cacti: Map<string, Cactus>;
  berryBushes: Map<string, BerryBush>;
  resourceItems: Item[];
  structures: Cell[][];
} {
  const oasis = paintOasis(map, seed);
  const stones = buildStones(seed, MAP_W, MAP_H, SPAWN_X, SPAWN_Y);
  for (const key of oasis) stones.delete(key);
  const obstacles = new Map<string, ObstacleType>();
  for (const key of stones) obstacles.set(key, 'stone');

  // nothing may grow on the spawn point or the supplies next to it
  const start = new Set([SPAWN_X + ',' + SPAWN_Y]);
  for (const [dx, dy, type] of STARTER_SUPPLIES) {
    const key = SPAWN_X + dx + ',' + (SPAWN_Y + dy);
    start.add(key);
    obstacles.set(key, type);
  }

  const vegRng = mulberry32(seed ^ VEGETATION_PLACEMENT_SALT);
  const {
    bushes,
    trees: treeCells,
    reeds,
  } = buildVegetationRing(
    vegRng,
    oasis,
    MAP_W,
    MAP_H,
    { min: BUSH_RING_MIN, max: BUSH_RING_MAX, chance: BUSH_SPAWN_CHANCE },
    { min: TREE_RING_MIN, max: TREE_RING_MAX, chance: TREE_SPAWN_CHANCE },
    { min: REED_RING_MIN, max: REED_RING_MAX, chance: REED_SPAWN_CHANCE },
  );
  const floor = new Map<string, FloorType>();
  const trees = new Map<string, Tree>();
  const berryBushes = new Map<string, BerryBush>();
  const resourceItems: Item[] = [];
  for (const key of bushes) {
    if (stones.has(key) || start.has(key)) continue;
    obstacles.set(key, 'berryBush');
    const [x, y] = key.split(',').map(Number);
    berryBushes.set(key, makeBerryBushAt(x, y, tick));
    resourceItems.push({ x, y, type: 'berry' });
  }
  for (const key of treeCells) {
    if (stones.has(key) || bushes.has(key) || start.has(key)) continue;
    obstacles.set(key, 'tree');
    floor.set(key, 'dirt');
    const [x, y] = key.split(',').map(Number);
    trees.set(key, makeTreeAt(x, y));
  }
  // wild and pickable like berryBush above, no floor/HP of its own — see
  // OBSTACLE_DEFS.reed in constants.ts. Unlike bushes/trees, reed cells are
  // typically oasis (water) cells themselves (see REED_RING_MIN/MAX), so
  // this deliberately doesn't exclude `oasis` — patchGroundAtlasTile draws
  // its base tile from the real map value, so the water tint still shows
  // through underneath (see render/ground-atlas.ts)
  for (const key of reeds) {
    if (stones.has(key) || bushes.has(key) || treeCells.has(key)) continue;
    obstacles.set(key, 'reed');
  }

  // scattered across the whole map, not just the oasis ring — see
  // buildCactusScatter's comment in worldgen.ts
  const cactusRng = mulberry32(seed ^ CACTUS_PLACEMENT_SALT);
  const cactusExclude = new Set<string>([
    ...stones,
    ...oasis,
    ...bushes,
    ...treeCells,
    ...reeds,
  ]);
  const cactusCells = buildCactusScatter(
    cactusRng,
    MAP_W,
    MAP_H,
    cactusExclude,
    SPAWN_X,
    SPAWN_Y,
    CACTUS_SPAWN_SAFETY_R,
    CACTUS_SPAWN_CHANCE,
  );
  const cacti = new Map<string, Cactus>();
  for (const key of cactusCells) {
    obstacles.set(key, 'cactus');
    const [x, y] = key.split(',').map(Number);
    cacti.set(key, makeCactusAt(x, y));
  }

  const structures = findRegions(stones, MAP_W, MAP_H);
  const rng = mulberry32(seed ^ RESOURCE_PLACEMENT_SALT);

  for (const structure of structures) {
    if (structure.length < MIN_STRUCTURE_SIZE) continue;
    for (const cell of interiorCells(structure, stones)) {
      if (rng() < ORE_SPAWN_CHANCE)
        resourceItems.push({ x: cell.x, y: cell.y, type: 'ore' });
    }
  }

  return {
    floor,
    obstacles,
    trees,
    cacti,
    berryBushes,
    resourceItems,
    structures,
  };
}

// records one sand-trail mark at (x,y), the tile the player is stepping off
// of — called on every successful player step (see tryPlayerStep in
// systems/player-actions.ts), not the generic startStep primitive shared
// with enemies, since the trail is player-only. Bounded to FOOTPRINT_MAX so
// a long walk doesn't grow the array forever — the oldest mark is dropped
// first, same as it'd have faded out anyway.
export function leaveFootprint(state: GameState, x: number, y: number): void {
  state.footprints.push({ x, y, born: performance.now() });
  if (state.footprints.length > FOOTPRINT_MAX) state.footprints.shift();
}

export function spawnFloatingText(
  state: GameState,
  entity: { px: number; py: number },
  text: string,
  color: string,
): void {
  state.floatingTexts.push({
    worldX: entity.px + TILE / 2,
    worldY: entity.py,
    text,
    color,
    born: performance.now(),
  });
}

// rebuilds the whole world in place from a new seed — no reload needed,
// since navigating/rewriting the URL isn't available in this environment.
// Purely mutates state; callers are responsible for refreshing any HUD/DOM.
export function regenerateWorld(
  state: GameState,
  newSeed: number,
  spawnEnemies: (state: GameState, structures: Cell[][]) => void,
): void {
  state.seed = newSeed;
  state.rng = mulberry32(newSeed);

  state.map = buildMap(MAP_W, MAP_H);
  const {
    floor,
    obstacles,
    trees,
    cacti,
    berryBushes,
    resourceItems,
    structures,
  } = buildWorldLayers(newSeed, state.map, state.tick);
  state.floor = floor;
  state.obstacles = obstacles;
  state.trees = trees;
  state.cacti = cacti;
  state.berryBushes = berryBushes;
  buildGroundAtlas(state.refs, state.map, state.floor, state.obstacles);
  buildWorldMapAtlas(state.refs, state.map, state.floor, state.obstacles);
  state.items.clear();
  state.smelters.clear();
  state.furnaces.clear();
  state.campfireJobs.clear();
  state.campfires.clear();
  state.projectiles.length = 0;
  state.footprints.length = 0;
  for (const item of resourceItems)
    state.items.set(item.x + ',' + item.y, item);
  spawnEnemies(state, structures);
  resetPlayer(state);
}

// puts the player at the start, or next to `at`, with empty hands and full health
export function resetPlayer(
  state: GameState,
  at: Point = { x: SPAWN_X, y: SPAWN_Y },
): void {
  const { player } = state;
  // a campfire is solid, and something may have been built on the start tile
  let { x, y } = at;
  for (let r = 1; !freeForPlayer(state, x, y) && r < MAP_W; r++)
    for (let i = 0; i < 8 * r && !freeForPlayer(state, x, y); i++) {
      const angle = (i / (8 * r)) * Math.PI * 2;
      x = at.x + Math.round(r * Math.cos(angle));
      y = at.y + Math.round(r * Math.sin(angle));
    }
  player.heldLeft = null;
  player.heldRight = null;
  player.pendingAction = null;
  clearAttackTarget(player);
  player.path = [];
  player.moving = false;
  player.tileX = x;
  player.tileY = y;
  player.px = x * TILE;
  player.py = y * TILE;
  player.hp = player.maxHp;
  player.flashUntil = 0;
}

export function createGameState(
  refs: GameRefs,
  spawnEnemies: (state: GameState, structures: Cell[][]) => void,
): GameState {
  const seed = INITIAL_SEED;
  const rng = mulberry32(seed);
  const map = buildMap(MAP_W, MAP_H);
  const {
    floor,
    obstacles,
    trees,
    cacti,
    berryBushes,
    resourceItems,
    structures,
  } = buildWorldLayers(seed, map, 0);

  const state: GameState = {
    refs,
    tick: 0,
    seed,
    rng,
    map,
    floor,
    obstacles,
    items: new Map(),
    smelters: new Map(),
    furnaces: new Map(),
    campfireJobs: new Map(),
    campfires: new Map(),
    trees,
    cacti,
    berryBushes,
    enemies: [],
    player: {
      tileX: SPAWN_X,
      tileY: SPAWN_Y,
      px: SPAWN_X * TILE,
      py: SPAWN_Y * TILE,
      dir: 'down',
      moving: false,
      moveStart: 0,
      moveDur: TICK_MS,
      fromX: 0,
      fromY: 0,
      toX: 0,
      toY: 0,
      path: [],
      heldLeft: null,
      heldRight: null,
      pendingAction: null,
      pendingUseLeft: false,
      pendingUseRight: false,
      attackTarget: null,
      attackHand: null,
      nextAttackAt: 0,
      nextMoveAt: 0,
      hp: PLAYER_MAX_HP,
      maxHp: PLAYER_MAX_HP,
      flashUntil: 0,
    },
    floatingTexts: [],
    projectiles: [],
    footprints: [],
    zoomIndex: 0,
    VP_W: 0,
    VP_H: 0,
    mapOpen: false,
    hoveredTile: null,
  };

  buildGroundAtlas(refs, map, floor, obstacles);
  buildWorldMapAtlas(refs, map, floor, obstacles);
  for (const item of resourceItems)
    state.items.set(item.x + ',' + item.y, item);
  spawnEnemies(state, structures);

  return state;
}
