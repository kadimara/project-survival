import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  loadDisplay,
  loadGame,
  SAVE_KEY,
  saveDisplay,
  saveGame,
} from './persistence';
import { makeEnemy } from '../entities/entities';
import {
  createTestEnemy,
  createTestGameState,
  createTestRefs,
} from '../test/fixtures';
import {
  FLOOR_DEFS,
  ITEM_DEFS,
  OBSTACLE_DEFS,
  TILE,
  WORM_COUNT,
} from '../constants';
import type { FloorType, ItemType, ObstacleType } from '../types/types';
import { OASIS } from '../worldgen/worldgen';
import { paintOasis } from './state';

vi.mock('../render/ground-atlas', () => ({
  buildGroundAtlas: vi.fn(),
  buildWorldMapAtlas: vi.fn(),
  patchGroundAtlasTile: vi.fn(),
  patchWorldMapAtlasTile: vi.fn(),
}));

let store: Map<string, string>;
beforeEach(() => {
  store = new Map();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
  });
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.unstubAllGlobals());

describe('loadGame', () => {
  it('restores every obstacle, floor, item and enemy type', () => {
    const state = createTestGameState({ seed: 7, tick: 42 });
    Object.keys(OBSTACLE_DEFS).forEach((type, x) =>
      state.obstacles.set(x + ',1', type as ObstacleType),
    );
    Object.keys(FLOOR_DEFS).forEach((type, x) =>
      state.floor.set(x + ',2', type as FloorType),
    );
    Object.keys(ITEM_DEFS).forEach((type, x) =>
      state.items.set(x + ',3', { x, y: 3, type: type as ItemType }),
    );
    state.smelters.set('4,4', { x: 4, y: 4, item: 'ore', readyAt: 50 });
    state.campfireJobs.set('5,5', { x: 5, y: 5, item: 'wood', readyAt: 60 });
    state.enemies = [
      createTestEnemy(8, 8, { carrying: 'berry', hp: 2, nextStealAt: 99 }),
      createTestEnemy(9, 9, { type: 'boulderGuardian', home: { x: 9, y: 8 } }),
    ];
    Object.assign(state.player, {
      hp: 33,
      heldLeft: 'sword',
      heldRight: 'soil',
    });
    saveGame(state);

    const loaded = loadGame(createTestRefs())!;

    for (const key of [
      'seed',
      'tick',
      'obstacles',
      'floor',
      'items',
      'smelters',
      'campfireJobs',
    ] as const)
      expect(loaded[key]).toEqual(state[key]);
    expect(loaded.player).toMatchObject({
      hp: 33,
      heldLeft: 'sword',
      heldRight: 'soil',
    });
    expect(loaded.enemies).toMatchObject([
      { type: 'jerboa', tileX: 8, hp: 2, carrying: 'berry', nextStealAt: 99 },
      { type: 'boulderGuardian', tileX: 9, home: { x: 9, y: 8 } },
    ]);
  });

  it('keeps the water where it was, also for saves from before it was saved', () => {
    const state = createTestGameState({ seed: 7 });
    paintOasis(state.map, 7, 20);
    saveGame(state);
    expect(loadGame(createTestRefs())!.map).toEqual(state.map);
    expect(state.map.flat()).toContain(OASIS);

    const old = JSON.parse(store.get(SAVE_KEY)!);
    delete old.water;
    store.set(SAVE_KEY, JSON.stringify(old));
    expect(loadGame(createTestRefs())!.map).toEqual(state.map);
  });

  it('keeps a thumper pounding', () => {
    const state = createTestGameState();
    state.items.set('3,4', { x: 3, y: 4, type: 'thumper', pounding: true });
    state.items.set('5,4', { x: 5, y: 4, type: 'thumper' });
    saveGame(state);
    expect(loadGame(createTestRefs())!.items).toEqual(state.items);
  });

  it('keeps what a sandworm ate, and adds worms only to saves from before there were several', () => {
    const state = createTestGameState();
    const worm = makeEnemy('sandworm', 40, 40);
    worm.worm!.eaten.push('sword');
    state.enemies = [worm];
    saveGame(state);
    const [loaded, ...others] = loadGame(createTestRefs())!.enemies;
    expect(others).toEqual([]);
    expect(loaded.worm!.eaten).toEqual(worm.worm!.eaten);

    state.enemies = []; // beaten
    saveGame(state);
    expect(loadGame(createTestRefs())!.enemies).toEqual([]);

    const { hasWorms, ...old } = JSON.parse(store.get(SAVE_KEY)!);
    expect(hasWorms).toBe(true);
    store.set(SAVE_KEY, JSON.stringify(old));
    expect(loadGame(createTestRefs())!.enemies).toMatchObject(
      Array(WORM_COUNT).fill({ type: 'sandworm' }),
    );
  });

  it('turns the cockroaches of an older save into jerboas', () => {
    const state = createTestGameState();
    state.enemies = [createTestEnemy(8, 8)];
    saveGame(state);
    const old = store.get(SAVE_KEY)!.replace('"jerboa"', '"cockroach"');
    expect(old).toContain('"cockroach"');
    store.set(SAVE_KEY, old);
    expect(loadGame(createTestRefs())!.enemies[0].type).toBe('jerboa');
  });

  it('puts a player saved mid-step squarely on their tile', () => {
    const state = createTestGameState();
    state.player.px -= 10;
    saveGame(state);

    const { player } = loadGame(createTestRefs())!;

    expect(player.px).toBe(player.tileX * TILE);
  });

  it.each([
    ['broken JSON', '{'],
    ['the wrong shape', 'null'],
    ['a different map size', JSON.stringify({ seed: 1, tilesGrid: btoa('x') })],
  ])('returns null for %s and keeps a copy of it', (_name, raw) => {
    store.set(SAVE_KEY, raw);

    expect(loadGame(createTestRefs())).toBeNull();
    expect(store.get(SAVE_KEY + '-unreadable')).toBe(raw);
  });

  it('returns null when the browser blocks storage', () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('denied');
      },
    });

    expect(loadGame(createTestRefs())).toBeNull();
  });
});

describe('display settings', () => {
  it('remembers the choice, and falls back to the defaults', () => {
    const defaults = { pixelArt: true, lighting: true, night: false };
    expect(loadDisplay()).toEqual(defaults);

    const chosen = { pixelArt: false, lighting: false, night: true };
    saveDisplay(chosen);
    expect(loadDisplay()).toEqual(chosen);

    store.set('project-survival-display', '{broken');
    expect(loadDisplay()).toEqual(defaults);
  });
});
