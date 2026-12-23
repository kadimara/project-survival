// Covers spawnEnemies' boulder-guardian orchestration (cluster eligibility,
// home selection, wiring the salted RNG stream through to placed Enemy
// instances). The size-vs-count formula itself is unit-tested directly in
// worldgen/worldgen.test.ts (planGuardianClusters) — this file only covers
// what's unique to spawnEnemies' own orchestration.
import { describe, expect, it, vi } from 'vitest';
import { createTestGameState } from '../test/fixtures';
import {
  GUARDIAN_MIN_CLUSTER_SIZE,
  SPAWN_X,
  SPAWN_Y,
  WORM_COUNT,
  WORM_SPAWN_DISTANCE,
} from '../constants';
import { mulberry32, type Cell } from '../worldgen/worldgen';
import { spawnEnemies } from './entities';

vi.mock('../render/ground-atlas', () => ({
  buildGroundAtlas: vi.fn(),
  buildWorldMapAtlas: vi.fn(),
  patchGroundAtlasTile: vi.fn(),
  patchWorldMapAtlasTile: vi.fn(),
}));

function buildBlock(ox: number, oy: number, w: number, h: number): Cell[] {
  const cells: Cell[] = [];
  for (let dy = 0; dy < h; dy++)
    for (let dx = 0; dx < w; dx++) cells.push({ x: ox + dx, y: oy + dy });
  return cells;
}

// far off-map, so isPlayerAt never collides with any real structure/border
// tile below — keeps this file's structure placement free to ignore where
// the player happens to spawn
function farAwayPlayerState(structures: Cell[][]) {
  const state = createTestGameState();
  for (const { x, y } of structures.flat())
    state.obstacles.set(x + ',' + y, 'stone');
  state.player.tileX = -9999;
  state.player.tileY = -9999;
  return state;
}

describe('spawnEnemies: boulder guardians', () => {
  it('never spawns a guardian for a structure below GUARDIAN_MIN_CLUSTER_SIZE, regardless of seed', () => {
    const structure = buildBlock(10, 10, GUARDIAN_MIN_CLUSTER_SIZE - 1, 1);
    for (const seed of [1, 2, 3, 4, 5]) {
      const state = farAwayPlayerState([structure]);
      state.seed = seed;
      spawnEnemies(state, [structure]);
      expect(state.enemies.some((e) => e.type === 'boulderGuardian')).toBe(
        false,
      );
    }
  });

  it('puts each guardian in the place of its own rock, at the edge of a boulder', () => {
    // many independent, well-separated eligible structures make it
    // effectively certain (well under 1e-6 failure chance) that at least
    // one gets inhabited, without needing to control the inhabit-chance
    // roll directly
    const structures: Cell[][] = [];
    for (let col = 0; col < 8; col++)
      for (let row = 0; row < 5; row++)
        structures.push(buildBlock(10 + col * 10, 10 + row * 10, 6, 5));

    const state = farAwayPlayerState(structures);
    spawnEnemies(state, structures);

    const stones = new Set<string>();
    for (const s of structures) for (const c of s) stones.add(c.x + ',' + c.y);

    const guardians = state.enemies.filter((e) => e.type === 'boulderGuardian');
    expect(guardians.length).toBeGreaterThan(0);

    const homeKeys = new Set<string>();
    for (const g of guardians) {
      expect(g.home).not.toBeNull();
      const key = g.home!.x + ',' + g.home!.y;
      expect(stones.has(key)).toBe(true); // was a rock...
      expect(state.obstacles.has(key)).toBe(false); // ...and gave way
      const { x, y } = g.home!;
      const open = [
        [x, y - 1],
        [x, y + 1],
        [x - 1, y],
        [x + 1, y],
      ].some(([nx, ny]) => !stones.has(nx + ',' + ny));
      expect(open).toBe(true); // can get out
      expect(homeKeys.has(key)).toBe(false); // no two guardians share a tile
      homeKeys.add(key);
      // a guardian spawns exactly on its own home tile
      expect(g.tileX).toBe(g.home!.x);
      expect(g.tileY).toBe(g.home!.y);
    }
  });

  it('puts at most one guardian in a small boulder, and only in some', () => {
    const small: Cell[][] = [];
    for (let col = 0; col < 10; col++)
      for (let row = 0; row < 10; row++)
        small.push(buildBlock(10 + col * 10, 10 + row * 10, 3, 3));
    const state = farAwayPlayerState(small);
    spawnEnemies(state, small);
    const homes = state.enemies.flatMap((e) => (e.home ? [e.home] : []));
    const boulders = new Set(
      homes.map(({ x, y }) => Math.floor(x / 10) + ',' + Math.floor(y / 10)),
    );
    expect(boulders.size).toBe(homes.length);
    expect(homes.length).toBeGreaterThan(0);
    expect(homes.length).toBeLessThan(small.length);
  });

  it('never puts a guardian close to where the player starts', () => {
    const around = [buildBlock(SPAWN_X - 3, SPAWN_Y - 3, 7, 7)];
    for (let seed = 1; seed <= 20; seed++) {
      const state = farAwayPlayerState(around);
      state.seed = seed;
      spawnEnemies(state, around);
      expect(state.enemies.some((e) => e.home)).toBe(false);
    }
  });

  it('is deterministic for the same seed and structures', () => {
    const structures: Cell[][] = [];
    for (let col = 0; col < 8; col++)
      for (let row = 0; row < 5; row++)
        structures.push(buildBlock(10 + col * 10, 10 + row * 10, 6, 5));

    const a = farAwayPlayerState(structures);
    a.seed = 42;
    spawnEnemies(a, structures);

    const b = farAwayPlayerState(structures);
    b.seed = 42;
    spawnEnemies(b, structures);

    const summarize = (state: typeof a) =>
      state.enemies
        .map((e) => ({ type: e.type, x: e.tileX, y: e.tileY, home: e.home }))
        .sort((x, y) => x.x - y.x || x.y - y.y);

    expect(summarize(a)).toEqual(summarize(b));
  });
});

it('spawns the sandworms on the map, far away from the start', () => {
  for (let seed = 1; seed <= 20; seed++) {
    const state = createTestGameState();
    state.rng = mulberry32(seed);
    spawnEnemies(state, []);
    const worms = state.enemies.filter((e) => e.worm);
    expect(worms).toHaveLength(WORM_COUNT);
    for (const { tileX, tileY } of worms) {
      expect(state.map[tileY]?.[tileX]).toBeDefined();
      expect(
        Math.hypot(tileX - SPAWN_X, tileY - SPAWN_Y),
      ).toBeGreaterThanOrEqual(WORM_SPAWN_DISTANCE);
    }
  }
});
