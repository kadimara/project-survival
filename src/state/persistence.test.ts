import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGame, SAVE_KEY, saveGame } from './persistence';
import { createTestGameState, createTestRefs } from '../test/fixtures';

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
  it('restores what saveGame wrote', () => {
    const state = createTestGameState();
    state.obstacles.set('3,4', 'furnace');
    state.items.set('5,6', { x: 5, y: 6, type: 'ore' });
    state.player.heldLeft = 'sword';
    saveGame(state);

    const loaded = loadGame(createTestRefs())!;

    expect(loaded.obstacles).toEqual(state.obstacles);
    expect(loaded.items).toEqual(state.items);
    expect(loaded.player.heldLeft).toBe('sword');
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
