import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createTestEnemy,
  createTestGameState,
  createTestHudRefs,
} from '../test/fixtures';
import {
  ENEMY_DEFS,
  PLAYER_MAX_HP,
  WORM_CALM_TICKS,
  WORM_CHARGE,
  WORM_FORGET_TICKS,
  WORM_MOUTH,
  WORM_TREASURE,
} from '../constants';
import type { Enemy, GameState } from '../types/types';
import { makeEnemy } from '../entities/entities';
import {
  enemyAtClick,
  isEnemyAt,
  isUnderSand,
  setObstacle,
  startWormAttack,
  tileToHit,
  walkable,
} from '../state/state';
import { killEnemy } from './combat';
import { isOpenSand, updateWorm } from './worm';

vi.mock('../render/ground-atlas', () => ({
  buildGroundAtlas: vi.fn(),
  buildWorldMapAtlas: vi.fn(),
  patchGroundAtlasTile: vi.fn(),
  patchWorldMapAtlasTile: vi.fn(),
}));

const X = 150,
  Y = 150;
const hud = createTestHudRefs();
let state: GameState;
let worm: Enemy;

function tick(times = 1): void {
  for (let i = 0; i < times; i++) {
    state.tick++;
    updateWorm(state, hud, worm, state.tick * 250, (x, y) =>
      walkable(state, x, y),
    );
  }
}

function putPlayer(x: number, y: number): void {
  Object.assign(state.player, { tileX: x, tileY: y });
}

beforeEach(() => {
  state = createTestGameState();
  putPlayer(X, Y);
  worm = makeEnemy('sandworm', X + 8, Y);
  worm.worm!.deafUntil = 0;
  state.enemies.push(worm);
});
afterEach(() => vi.restoreAllMocks());

describe('hearing', () => {
  it('ignores a player who stands still', () => {
    tick(5);
    expect(worm.worm!.heard).toBeNull();
  });

  it('hears a footstep nearby, attacks, and forgets it after a silence', () => {
    tick();
    putPlayer(X, Y + 1);
    tick();
    expect(worm.worm!.heard).toEqual({ x: X, y: Y + 1 });
    expect(worm.worm!.attack).toMatchObject({ charge: -1, y: Y + 1 });
    putPlayer(X + 30, Y); // far off
    tick(WORM_FORGET_TICKS + 20);
    expect(worm.worm!.heard).toBeNull();
    expect(worm.worm!.attack).toBeNull();
  });

  it('leaves the player alone at the start of a world, and after losing them', () => {
    worm.worm!.deafUntil = WORM_CALM_TICKS;
    tick();
    putPlayer(X, Y + 1);
    tick();
    expect(worm.worm!.heard).toBeNull();

    state.obstacles.set(`${X},${Y + 2}`, 'tree'); // no attack in between
    state.tick = WORM_CALM_TICKS;
    Object.assign(worm, { tileX: X + 8, tileY: Y });
    putPlayer(X, Y);
    tick();
    expect(worm.worm!.heard).not.toBeNull();
    putPlayer(X - 60, Y);
    tick(WORM_FORGET_TICKS + 20);
    expect(worm.worm!.deafUntil).toBeGreaterThan(state.tick + 400);
  });

  it('does not hear steps far away', () => {
    tick();
    putPlayer(X - 30, Y);
    tick();
    expect(worm.worm!.heard).toBeNull();
  });
});

describe('isOpenSand', () => {
  it('is safe near boulders and plants, not near a stone on its own', () => {
    expect(isOpenSand(state, X, Y)).toBe(true);
    state.obstacles.set(`${X + 2},${Y}`, 'stone');
    state.obstacles.set(`${X},${Y + 1}`, 'wood');
    expect(isOpenSand(state, X, Y)).toBe(true);
    state.obstacles.set(`${X + 2},${Y + 1}`, 'stone'); // now a boulder
    expect(isOpenSand(state, X, Y)).toBe(false);
    expect(isOpenSand(state, X - 1, Y)).toBe(true);
    state.obstacles.set(`${X - 2},${Y - 2}`, 'campfire');
    expect(isOpenSand(state, X - 1, Y)).toBe(false);
  });

  it('never comes up next to a player in a safe place', () => {
    state.obstacles.set(`${X},${Y + 2}`, 'tree');
    for (let i = 0; i < 100; i++) {
      putPlayer(X + (i % 2), Y);
      tick();
      expect(worm.worm!.attack).toBeNull();
    }
  });
});

describe.each([1, -1] as const)('charge (%i)', (charge) => {
  const total = WORM_CHARGE.warn + WORM_CHARGE.run;
  beforeEach(() => {
    worm.tileX = X - charge * 8;
    startWormAttack(state, worm, charge, 0);
  });

  it('hits a player in its way once, throws them aside and moves on', () => {
    tick(WORM_CHARGE.warn + 3);
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
    tick(total - WORM_CHARGE.warn - 3);
    expect(state.player.hp).toBe(PLAYER_MAX_HP - ENEMY_DEFS.sandworm.atkDamage);
    expect((state.player.tileX - X) * charge).toBeGreaterThan(2);
    expect(state.player.tileY - Y).toBeGreaterThan(2);
    expect((worm.tileX - X) * charge).toBeGreaterThan(5);
    expect(worm.worm!.attack).toBeNull();
  });

  it('misses a player who steps aside', () => {
    putPlayer(X, Y + 2);
    tick(total);
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
  });

  it('can only be clicked while it is out of the sand', () => {
    tick(WORM_CHARGE.warn);
    expect(isUnderSand(state, worm)).toBe(true);
    tick(4);
    expect(enemyAtClick(state, worm.tileX - charge * 3, Y - 2)).toBe(worm);
    expect(enemyAtClick(state, worm.tileX + charge * 4, Y)).toBeUndefined();
    // its back can be hit too, as far as it reaches
    const hit = (behind: number) =>
      (worm.tileX -
        tileToHit(worm, { x: worm.tileX - charge * behind, y: Y + 3 }).x) *
      charge;
    expect([-2, 0, 4, 9].map((b) => hit(b) + 0)).toEqual([0, 0, 4, 6]);
    tick(total - WORM_CHARGE.warn - 5);
    expect(isUnderSand(state, worm)).toBe(true);
  });
});

it('does not charge through a boulder', () => {
  setObstacle(state, X - 6, Y, 'tree');
  tick();
  putPlayer(X, Y + 1);
  tick(3);
  expect(worm.worm!.attack?.charge).not.toBe(-1);
});

describe('mouth', () => {
  beforeEach(() => {
    worm.tileX = X + 5;
    startWormAttack(state, worm, 0, 0);
  });

  it('can only be clicked while it is open, and blocks nobody', () => {
    expect(isUnderSand(state, worm)).toBe(true);
    expect(enemyAtClick(state, X + 5, Y)).toBeUndefined();
    tick(WORM_MOUTH.open);
    expect(isUnderSand(state, worm)).toBe(false);
    expect(enemyAtClick(state, X + 7, Y)).toBe(worm);
    expect(enemyAtClick(state, X + 8, Y)).toBeUndefined();
    expect(isEnemyAt(state, X + 5, Y)).toBe(false);
  });

  it('leaves the new world alone when the hit is deadly', () => {
    state.player.hp = 10;
    tick(WORM_MOUTH.open + WORM_MOUTH.pull);
    expect(state.enemies).not.toContain(worm);
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
    expect(state.player.moving).toBe(false);
  });

  it('pulls a player who stands still into it, once', () => {
    tick(WORM_MOUTH.open + WORM_MOUTH.pull);
    expect(state.player.hp).toBe(PLAYER_MAX_HP - ENEMY_DEFS.sandworm.atkDamage);
  });

  it('lets a player who runs get away', () => {
    for (let i = 0; i < WORM_MOUTH.open + WORM_MOUTH.pull; i++) {
      if (state.tick + 1 >= state.player.nextMoveAt)
        putPlayer(state.player.tileX - 1, Y);
      tick();
    }
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
    expect(X + 5 - state.player.tileX).toBeGreaterThan(WORM_MOUTH.reach);
  });

  it('continues the path of a player it pulls back', () => {
    state.player.path = [{ x: X - 1, y: Y }];
    state.player.nextMoveAt = Infinity; // never gets to move
    tick(WORM_MOUTH.open + 4);
    expect(state.player.tileX).toBe(X + 1);
    expect(state.player.path).toEqual([
      { x: X, y: Y },
      { x: X - 1, y: Y },
    ]);
  });

  it('eats loose things and jerboas, but no boulders or what lies on a bush', () => {
    putPlayer(X - 30, Y);
    const lie = (x: number, y: number) =>
      state.items.set(`${x},${y}`, { x, y, type: 'berry' });
    lie(X + 5, Y + 3);
    lie(X + 5, Y - 5);
    setObstacle(state, X + 5, Y - 5, 'berryBush');
    setObstacle(state, X + 8, Y, 'wood');
    setObstacle(state, X + 9, Y + 3, 'stone');
    setObstacle(state, X + 10, Y + 3, 'stone');
    const jerboa = createTestEnemy(X + 5, Y - 3, { carrying: 'meat' });
    state.enemies.push(jerboa);
    tick(WORM_MOUTH.open + WORM_MOUTH.pull);
    expect(worm.worm!.eaten.slice(WORM_TREASURE.length).sort()).toEqual([
      'berry',
      'meat',
      'wood',
    ]);
    expect(state.enemies).toEqual([worm]);
    expect([...state.items.keys()]).toEqual([`${X + 5},${Y - 5}`]);
    expect(state.obstacles.get(`${X + 9},${Y + 3}`)).toBe('stone');
  });

  it('shuts early on a stone', () => {
    putPlayer(X - 30, Y);
    const { endsAt } = worm.worm!.attack!;
    setObstacle(state, X + 5, Y + 2, 'stone');
    tick(WORM_MOUTH.open);
    expect(worm.worm!.attack!.endsAt).toBeLessThan(endsAt);
  });
});

it('gives back everything it ate, and its treasure, when it dies', () => {
  worm.worm!.eaten.push('wood', 'sword');
  killEnemy(state, hud, worm);
  const types = [...state.items.values()].map((i) => i.type).sort();
  expect(types).toEqual([...WORM_TREASURE, 'sword'].sort());
  expect([...state.obstacles.values()]).toEqual(['wood']);
});
