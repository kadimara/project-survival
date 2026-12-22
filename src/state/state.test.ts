import { expect, it, vi } from 'vitest';
import { regenerateWorld, walkable } from './state';
import { createTestGameState } from '../test/fixtures';
import { bfsToAdjacent } from '../systems/pathfinding';
import { SPAWN_X, SPAWN_Y, STARTER_SUPPLIES } from '../constants';

vi.mock('../render/ground-atlas', () => ({
  buildGroundAtlas: vi.fn(),
  buildWorldMapAtlas: vi.fn(),
  patchGroundAtlasTile: vi.fn(),
  patchWorldMapAtlasTile: vi.fn(),
}));

it('starts every world with reachable berries and camp supplies', () => {
  const state = createTestGameState();
  for (let seed = 1; seed <= 25; seed++) {
    regenerateWorld(state, seed, () => {});

    expect(state.obstacles.has(SPAWN_X + ',' + SPAWN_Y)).toBe(false);
    for (const [dx, dy, type] of STARTER_SUPPLIES)
      expect(state.obstacles.get(SPAWN_X + dx + ',' + (SPAWN_Y + dy))).toBe(
        type,
      );

    for (const key of state.berryBushes.keys())
      expect(state.items.get(key)?.type).toBe('berry');
    const reachable = [...state.berryBushes.values()].filter(
      ({ x, y }) =>
        bfsToAdjacent(SPAWN_X, SPAWN_Y, x, y, (tx, ty) =>
          walkable(state, tx, ty),
        ).length > 0,
    );
    expect(reachable.length).toBeGreaterThanOrEqual(3);
  }
});
