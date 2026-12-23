import { expect, it, vi } from 'vitest';
import { enemyAtClick, regenerateWorld, walkable } from './state';
import { createTestEnemy, createTestGameState } from '../test/fixtures';
import { bfsToAdjacent } from '../systems/pathfinding';
import { startStep } from '../entities/entities';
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

it('hits a moving enemy on the tile it leaves and the one it goes to', () => {
  const enemy = createTestEnemy(5, 5);
  const state = createTestGameState({ enemies: [enemy] });
  startStep(enemy, 6, 5, 'right');
  expect(enemyAtClick(state, 5, 5)).toBe(enemy);
  expect(enemyAtClick(state, 6, 5)).toBe(enemy);
  expect(enemyAtClick(state, 7, 5)).toBeUndefined();

  // an enemy that is really on the tile wins from one leaving it
  const next = createTestEnemy(5, 5);
  state.enemies.push(next);
  expect(enemyAtClick(state, 5, 5)).toBe(next);

  state.enemies.pop();
  enemy.moving = false; // step finished
  expect(enemyAtClick(state, 5, 5)).toBeUndefined();
  enemy.hp = 0;
  expect(enemyAtClick(state, 6, 5)).toBeUndefined();
});
