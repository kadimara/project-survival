// Entity factories (enemies) and the generic actor-movement primitives
// shared by the player and enemies. Placement uses state/state.ts's
// occupancy queries; nothing in state/ imports back from here (spawnEnemies
// is injected into state's createGameState/regenerateWorld as a callback
// instead) so there's no import cycle between the two.
import type {
  Actor,
  Dir,
  Enemy,
  EnemyType,
  GameState,
  Point,
} from '../types/types';
import {
  ENEMY_DEFS,
  ENEMY_SPAWN_MIN_DIST,
  GUARDIAN_INHABIT_CHANCE,
  GUARDIAN_MAX_PER_CLUSTER,
  GUARDIAN_MIN_CLUSTER_SIZE,
  GUARDIAN_PLACEMENT_SALT,
  GUARDIAN_SMALL_INHABIT_CHANCE,
  GUARDIAN_TILES_PER_GUARDIAN,
  MAP_H,
  MAP_W,
  MIN_STRUCTURE_SIZE,
  JERBOA_COUNT,
  SPAWN_X,
  SPAWN_Y,
  TICK_MS,
  TILE,
  WORM_CALM_TICKS,
  WORM_COUNT,
  WORM_SPAWN_DISTANCE,
  WORM_TREASURE,
} from '../constants';
import {
  itemAt,
  obstacleAt,
  randomOpenTile,
  setObstacle,
  walkable,
} from '../state/state';
import {
  type Cell,
  mulberry32,
  planGuardianClusters,
  shuffleGuardianCandidates,
} from '../worldgen/worldgen';

export function makeEnemy(
  type: EnemyType,
  x: number,
  y: number,
  home: Point | null = null,
): Enemy {
  const def = ENEMY_DEFS[type];
  return {
    kind: 'enemy',
    type,
    tileX: x,
    tileY: y,
    px: x * TILE,
    py: y * TILE,
    dir: 'down',
    moving: false,
    moveStart: 0,
    moveDur: TICK_MS,
    fromX: x,
    fromY: y,
    toX: x,
    toY: y,
    path: [],
    hp: def.maxHp,
    maxHp: def.maxHp,
    state: 'wander',
    target: null,
    home,
    carrying: null,
    worm:
      type === 'sandworm'
        ? {
            feet: null,
            heard: null,
            heardAt: 0,
            attacked: false,
            deafUntil: WORM_CALM_TICKS,
            round: 0,
            goal: null,
            attack: null,
            eaten: [...WORM_TREASURE],
            trail: [],
            sankAt: null,
            path: [],
          }
        : null,
    nextStealAt: 0,
    wakesAt: -1, // never woke up
    nextWanderAt:
      performance.now() +
      def.wanderMinMs +
      Math.random() * (def.wanderMaxMs - def.wanderMinMs),
    nextRepathAt: 0,
    nextAttackAt: 0,
    aggroUntil: 0,
    flashUntil: 0,
  };
}

// a sandworm anywhere on the map, but far away from (x,y)
export function makeSandworm(x: number, y: number, rng: () => number): Enemy {
  let wx = 0,
    wy = 0;
  for (let tries = 0; tries < 30; tries++) {
    wx = Math.floor(rng() * MAP_W);
    wy = Math.floor(rng() * MAP_H);
    if (Math.hypot(wx - x, wy - y) >= WORM_SPAWN_DISTANCE) break;
  }
  return makeEnemy('sandworm', wx, wy);
}

// `structures` is buildWorldLayers' already-computed list of connected
// boulder-cluster structures (see findRegions in worldgen.ts), threaded
// through createGameState/regenerateWorld's spawnEnemies callback so this
// doesn't have to re-run a second full-map flood fill.
export function spawnEnemies(state: GameState, structures: Cell[][]): void {
  state.enemies.length = 0;
  for (let i = 0; i < JERBOA_COUNT; i++) {
    let spot: Point | null = null;
    for (let tries = 0; tries < 30; tries++) {
      const s = randomOpenTile(state);
      if (!s) break;
      if (Math.hypot(s.x - SPAWN_X, s.y - SPAWN_Y) >= ENEMY_SPAWN_MIN_DIST) {
        spot = s;
        break;
      }
    }
    if (spot) state.enemies.push(makeEnemy('jerboa', spot.x, spot.y));
  }
  for (let i = 0; i < WORM_COUNT; i++)
    state.enemies.push(makeSandworm(SPAWN_X, SPAWN_Y, state.rng));

  // boulder guardians: a salted RNG stream, independent of both the terrain
  // noise's own seed usage and gameplay's state.rng, matching every other
  // world-gen placement pass (see OASIS_PLACEMENT_SALT et al. in
  // constants.ts) rather than the jerboa loop's live state.rng above.
  const guardianRng = mulberry32(state.seed ^ GUARDIAN_PLACEMENT_SALT);
  const plan = (from: Cell[][], minSize: number, chance: number) =>
    planGuardianClusters(
      guardianRng,
      from,
      minSize,
      chance,
      GUARDIAN_TILES_PER_GUARDIAN,
      GUARDIAN_MAX_PER_CLUSTER,
    );
  const small = structures.filter((s) => s.length < MIN_STRUCTURE_SIZE);
  const plans = [
    ...plan(small, GUARDIAN_MIN_CLUSTER_SIZE, GUARDIAN_SMALL_INHABIT_CHANCE),
    ...plan(structures, MIN_STRUCTURE_SIZE, GUARDIAN_INHABIT_CHANCE),
  ];
  for (const { structure, count } of plans) {
    const candidates = shuffleGuardianCandidates(guardianRng, structure);
    let placed = 0;
    for (const spot of candidates) {
      if (placed >= count) break;
      const { x, y } = spot;
      // takes the place of a rock at the edge, so the boulder keeps its shape
      const exposed =
        walkable(state, x, y - 1) ||
        walkable(state, x, y + 1) ||
        walkable(state, x - 1, y) ||
        walkable(state, x + 1, y);
      if (
        !exposed ||
        Math.hypot(x - SPAWN_X, y - SPAWN_Y) < ENEMY_SPAWN_MIN_DIST ||
        obstacleAt(state, x, y) !== 'stone' ||
        itemAt(state, x, y)
      )
        continue;
      setObstacle(state, x, y, null);
      state.enemies.push(makeEnemy('boulderGuardian', spot.x, spot.y, spot));
      placed++;
    }
  }
}

// ---- generic actor movement primitives (shared by player/enemy) ----
export function dirBetween(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
): Dir {
  if (toX > fromX) return 'right';
  if (toX < fromX) return 'left';
  if (toY > fromY) return 'down';
  return 'up';
}

export function startStep(
  actor: Actor,
  nx: number,
  ny: number,
  dir: Dir,
): void {
  actor.dir = dir;
  actor.fromX = actor.tileX;
  actor.fromY = actor.tileY;
  actor.toX = nx;
  actor.toY = ny;
  actor.tileX = nx;
  actor.tileY = ny;
  actor.moving = true;
  actor.moveStart = performance.now();
}

export function updateActorAnimation(actor: Actor, now: number): void {
  if (!actor.moving) return;
  const t = Math.min(1, (now - actor.moveStart) / actor.moveDur);
  actor.px = (actor.fromX + (actor.toX - actor.fromX) * t) * TILE;
  actor.py = (actor.fromY + (actor.toY - actor.fromY) * t) * TILE;
  if (t >= 1) {
    actor.moving = false;
    actor.px = actor.toX * TILE;
    actor.py = actor.toY * TILE;
  }
}
