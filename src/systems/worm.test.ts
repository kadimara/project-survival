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
  WORM_HIDE_TICKS,
  WORM_MOUTH,
  WORM_SEARCH_TICKS,
  WORM_TREASURE,
} from '../constants';
import type { Enemy, GameState } from '../types/types';
import { dirBetween, makeEnemy } from '../entities/entities';
import {
  chargeAt,
  enemyAtClick,
  isEnemyAt,
  isUnderSand,
  setObstacle,
  startWormAttack,
  tileToHit,
  walkable,
} from '../state/state';
import { killEnemy } from './combat';
import { OASIS } from '../worldgen/worldgen';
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
    let ticks = 0;
    while (!worm.worm!.attack && ticks++ < 100) {
      putPlayer(X + (ticks % 2), Y + 1);
      tick();
    }
    expect(worm.worm!.attack).not.toBeNull();
    putPlayer(X + 30, Y); // far off
    tick(WORM_CHARGE.warn + WORM_CHARGE.run + WORM_FORGET_TICKS);
    expect(worm.worm!.heard).toBeNull();
    expect(worm.worm!.attack).toBeNull();
  });

  it('leaves the player alone at the start of a world, and after losing them', () => {
    worm.worm!.deafUntil = WORM_CALM_TICKS;
    tick();
    putPlayer(X, Y + 1);
    tick();
    expect(worm.worm!.heard).toBeNull();

    // no room to attack
    state.map[Y + 2][X] = OASIS;
    state.map[Y - 2][X] = OASIS;
    state.tick = WORM_CALM_TICKS;
    Object.assign(worm, { tileX: X + 8, tileY: Y });
    putPlayer(X, Y);
    tick();
    expect(worm.worm!.heard).not.toBeNull();
    putPlayer(X - 60, Y);
    tick(WORM_FORGET_TICKS + 20);
    expect(worm.worm!.heard).not.toBeNull(); // it keeps looking for a while

    tick(WORM_SEARCH_TICKS + 20);
    expect(worm.worm!.deafUntil).toBeGreaterThan(state.tick + 400);
  });

  it('attacks whoever it heard, also when they stand still from then on', () => {
    tick();
    putPlayer(X, Y + 1);
    for (let i = 0; i < WORM_SEARCH_TICKS && !worm.worm!.attack; i++) tick();
    expect(worm.worm!.attack).not.toBeNull();
  });

  it('leaves the hunt to another worm that heard the player first', () => {
    const other = makeEnemy('sandworm', X - 8, Y);
    other.worm!.heard = { x: X, y: Y };
    state.enemies.push(other);
    tick();
    putPlayer(X + 1, Y);
    tick();
    expect(worm.worm!.heard).toBeNull();
    other.worm!.heard = null;
    putPlayer(X + 2, Y);
    tick();
    expect(worm.worm!.heard).not.toBeNull();
  });

  it('does not hear steps far away', () => {
    tick();
    putPlayer(X - 30, Y);
    tick();
    expect(worm.worm!.heard).toBeNull();
  });
});

it('swims in four directions only', () => {
  worm.worm!.goal = { x: X - 5, y: Y + 7 };
  for (let i = 0; i < 40; i++) {
    const { tileX, tileY } = worm;
    tick();
    expect(worm.tileX === tileX || worm.tileY === tileY).toBe(true);
  }
});

it('never turns straight back, also not to attack', () => {
  const back = { up: 'down', down: 'up', left: 'right', right: 'left' };
  let charges = 0;
  for (let i = 0; i < 4000; i++) {
    const { dir, tileX, tileY } = worm;
    const { attack } = worm.worm!;
    state.player.hp = PLAYER_MAX_HP;
    state.player.nextMoveAt = Infinity;
    putPlayer(X + Math.round(9 * Math.sin(i / 11)), Y + (i % 7));
    tick();
    const charge = !attack && worm.worm!.attack?.charge;
    expect(worm.dir).not.toBe(back[dir]);
    if (!attack && !worm.worm!.attack)
      expect(worm.tileX === tileX || worm.tileY === tileY).toBe(true);
    if (charge) charges++;
    // the mouth would end the test
    if (worm.worm!.round % 3 === 2) worm.worm!.round++;
  }
  expect(charges).toBeGreaterThan(5);
});

it('swims into its charge and on after it without a stop', () => {
  let charges = 0;
  for (let i = 0; i < 1500; i++) {
    const { attack } = worm.worm!;
    const head = () => {
      const a = worm.worm!.attack;
      return a?.charge
        ? chargeAt(a, state.tick - a.startsAt)
        : { x: worm.tileX, y: worm.tileY };
    };
    const from = head();
    state.player.hp = PLAYER_MAX_HP;
    putPlayer(X + (i % 2), Y);
    if (worm.worm!.round % 3 === 2) worm.worm!.round++;
    tick();
    if (!attack && worm.worm!.attack) {
      // starts right where its last move ended
      expect(head()).toEqual(from);
      charges++;
    } else if (i > 3) {
      const { x, y } = head();
      expect(Math.hypot(x - from.x, y - from.y)).toBeGreaterThan(0.9);
    }
  }
  expect(charges).toBeGreaterThan(5);
});

it('goes deeper once it hears someone, well before it attacks', () => {
  let attacks = 0,
    hidden = 0;
  for (let i = 0; i < 1500; i++) {
    const { attack } = worm.worm!;
    state.player.hp = PLAYER_MAX_HP;
    putPlayer(X + (i % 2), Y);
    if (worm.worm!.round % 3 === 2) worm.worm!.round++;
    tick();
    if (!attack && worm.worm!.attack) {
      expect(hidden).toBeGreaterThanOrEqual(WORM_HIDE_TICKS);
      attacks++;
    }
    hidden = worm.worm!.sankAt === null ? 0 : hidden + 1;
  }
  expect(attacks).toBeGreaterThan(5);
  putPlayer(X - 60, Y); // lost: it gives up
  for (let i = 0; i < 60 && worm.worm!.heard; i++) tick();
  expect(worm.worm!.heard).toBeNull();
});

it('also goes out of sight now and then while it just roams', () => {
  const w = worm.worm!;
  w.deafUntil = Infinity;
  const random = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  const roam = (chance: number, ticks: number) => {
    random.mockReturnValueOnce(chance);
    w.goal = { x: X + 60, y: Y };
    tick(ticks);
  };
  roam(0.5, 5);
  expect(w.sankAt).toBeNull();
  roam(0, WORM_HIDE_TICKS);
  expect(w.sankAt).not.toBeNull();
  roam(0, 1);
  expect(w.sankAt).toBeNull();
  expect(w.trail).toHaveLength(1);
  expect(w.attack).toBeNull();
});

it('attacks a player who never stops walking', () => {
  for (let i = 0; i < 140 && !worm.worm!.attack; i++) {
    putPlayer(X - i, Y);
    tick();
  }
  expect(worm.worm!.attack).not.toBeNull();
});

describe('where it can come up', () => {
  it('stays away from boulders, plants, camps, water and the edge', () => {
    expect(isOpenSand(state, X, Y)).toBe(true);
    // a stone or log on its own is no problem
    state.obstacles.set(`${X + 2},${Y}`, 'stone');
    state.obstacles.set(`${X},${Y + 1}`, 'wood');
    expect(isOpenSand(state, X, Y)).toBe(true);
    state.obstacles.set(`${X + 2},${Y + 1}`, 'stone'); // now a boulder
    expect(isOpenSand(state, X, Y)).toBe(false);
    expect(isOpenSand(state, X - 1, Y)).toBe(true);
    state.obstacles.set(`${X - 3},${Y - 2}`, 'campfire');
    expect(isOpenSand(state, X - 1, Y)).toBe(false);
    state.map[Y + 12][X] = OASIS;
    expect(isOpenSand(state, X, Y + 10)).toBe(false);
    expect(isOpenSand(state, 1, 50)).toBe(false);
  });

  it.each(['tree', 'water'])('never attacks a player next to a %s', (what) => {
    if (what === 'tree') state.obstacles.set(`${X},${Y + 2}`, 'tree');
    else state.map[Y + 2][X] = OASIS;
    for (let i = 0; i < 100; i++) {
      putPlayer(X + (i % 2), Y);
      tick();
      expect(worm.worm!.attack).toBeNull();
    }
  });

  it('swims around a wall, also when its goal is right behind it', () => {
    for (let y = Y - 6; y <= Y + 6; y++)
      for (const x of [X, X + 1]) state.obstacles.set(`${x},${y}`, 'stone');
    for (const goal of [X - 12, X - 2]) {
      Object.assign(worm, { tileX: X + 8, tileY: Y });
      worm.worm!.goal = { x: goal, y: Y };
      for (let i = 0; i < 80 && worm.worm!.goal?.x === goal; i++) {
        const { tileX, tileY } = worm;
        if (tileX === goal && tileY === Y) break;
        tick();
        expect(isOpenSand(state, worm.tileX, worm.tileY, 1)).toBe(true);
        expect(worm.tileX === tileX || worm.tileY === tileY).toBe(true);
      }
      expect(worm).toMatchObject({ tileX: goal, tileY: Y });
    }
  });

  it('gives up a goal it cannot reach, and moves on when it is built in', () => {
    state.obstacles.set(`${X - 5},${Y}`, 'tree');
    const goal = { x: X - 5, y: Y };
    worm.worm!.goal = goal;
    tick(40);
    expect(worm.worm!.goal).not.toEqual(goal);
    Object.assign(worm, { tileX: X - 5, tileY: Y });
    worm.worm!.goal = { x: X + 5, y: Y };
    tick(3);
    expect(worm.tileX).toBe(X - 2);
  });

  it('attacks from all four sides, and with its mouth', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 6000; i++) {
      state.player.hp = PLAYER_MAX_HP;
      state.player.nextMoveAt = Infinity;
      putPlayer(X + (i % 2), Y);
      tick();
      const { attack } = worm.worm!;
      // after the mouth it swims off, possibly too far to hear anything
      if (!attack && !worm.worm!.heard)
        Object.assign(worm, { tileX: X + 8, tileY: Y });
      if (attack)
        seen.add(
          attack.charge ? `${attack.charge.x},${attack.charge.y}` : 'mouth',
        );
      if (attack && !attack.charge) worm.worm!.attack = null; // before it kills
    }
    expect([...seen].sort()).toEqual(['-1,0', '0,-1', '0,1', '1,0', 'mouth']);
  });
});

describe.each([
  { x: 1, y: 0 },
  { x: -1, y: 0 },
  { x: 0, y: 1 },
  { x: 0, y: -1 },
])('charge $x,$y', (charge) => {
  const total = WORM_CHARGE.warn + WORM_CHARGE.run;
  // how far a tile is along the charge, seen from (X,Y)
  const along = (x: number, y: number) =>
    (x - X) * charge.x + (y - Y) * charge.y;
  const aside = { x: Math.abs(charge.y), y: Math.abs(charge.x) };
  beforeEach(() => {
    worm.tileX = X - charge.x * 11;
    worm.tileY = Y - charge.y * 11;
    worm.dir = dirBetween(0, 0, charge.x, charge.y);
    startWormAttack(state, worm, charge, 0);
  });

  it('hits a player in its way once, throws them aside and moves on', () => {
    const { player } = state;
    tick(WORM_CHARGE.warn + 2);
    expect(player.hp).toBe(PLAYER_MAX_HP);
    tick(total - WORM_CHARGE.warn - 2);
    expect(player.hp).toBe(PLAYER_MAX_HP - ENEMY_DEFS.sandworm.atkDamage);
    expect(along(player.tileX, player.tileY)).toBeGreaterThan(2);
    expect(
      (player.tileX - X) * aside.x + (player.tileY - Y) * aside.y,
    ).toBeGreaterThan(2);
    expect(along(worm.tileX, worm.tileY)).toBeGreaterThan(5);
    expect(worm.worm!.attack).toBeNull();
  });

  it('misses a player who steps aside', () => {
    putPlayer(X + aside.x * 2, Y + aside.y * 2);
    tick(total);
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
  });

  it('can only be clicked while it is out of the sand', () => {
    tick(WORM_CHARGE.warn);
    expect(isUnderSand(state, worm)).toBe(true);
    tick(4);
    const behind = (n: number) => ({
      x: worm.tileX - charge.x * n,
      y: worm.tileY - charge.y * n,
    });
    expect(enemyAtClick(state, behind(3).x, behind(3).y)).toBe(worm);
    expect(enemyAtClick(state, behind(-5).x, behind(-5).y)).toBeUndefined();
    // its back can be hit too, as far as it reaches
    const hit = (n: number) => {
      const { x, y } = tileToHit(worm, {
        x: behind(n).x + aside.x * 3,
        y: behind(n).y + aside.y * 3,
      });
      return along(worm.tileX, worm.tileY) - along(x, y);
    };
    expect([-2, 0, 4, 9].map(hit)).toEqual([0, 0, 4, 6]);
    tick(total - WORM_CHARGE.warn - 5);
    expect(isUnderSand(state, worm)).toBe(true);
  });
});

describe('mouth', () => {
  beforeEach(() => {
    worm.tileX = X + 5;
    startWormAttack(state, worm, null, 0);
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

  it('opens right under the player, who has just enough time to run out', () => {
    for (const late of [2, 5]) {
      state = createTestGameState();
      state.player.heldLeft = 'sword';
      putPlayer(X, Y);
      worm = makeEnemy('sandworm', X + 8, Y);
      worm.worm!.deafUntil = 0;
      worm.worm!.round = 2;
      state.enemies.push(worm);
      for (let i = 0; i < 100 && !worm.worm!.attack; i++) {
        putPlayer(X + (i % 2), Y);
        tick();
      }
      const { tileX, tileY } = state.player;
      expect(worm.worm!.attack).toMatchObject({ x: tileX, y: tileY });
      tick(late);
      for (let i = 1; i <= WORM_MOUTH.open - late; i++) {
        putPlayer(tileX + i, tileY);
        tick();
      }
      // a dead player is back at the start, with their sword left behind
      expect(state.player.heldLeft).toBe(late === 2 ? 'sword' : null);
    }
  });

  it('kills a player who stands still within a second, and then leaves them alone', () => {
    state.player.heldLeft = 'sword';
    tick(WORM_MOUTH.open);
    expect(state.player.heldLeft).toBe('sword');
    tick(4);
    expect(state.player.heldLeft).toBeNull();
    expect(state.player.hp).toBe(PLAYER_MAX_HP);
    expect(state.enemies).toContain(worm);
    tick(WORM_MOUTH.shut);
    expect(worm.worm!.attack).toBeNull();
    expect([...state.items.values()].map((i) => i.type)).toEqual(['sword']);
    for (let i = 0; i < 100; i++) {
      putPlayer(X + (i % 2), Y);
      tick();
      expect(worm.worm!.heard).toBeNull();
    }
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
    tick(WORM_MOUTH.open + 2);
    expect(state.player.tileX).toBe(X + 2);
    expect(state.player.path).toEqual([
      { x: X + 1, y: Y },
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

describe('thumper', () => {
  const put = (x: number, y: number) =>
    state.items.set(`${x},${y}`, { x, y, type: 'thumper', pounding: true });

  it('calls the nearest worm, which ignores the player and swallows it', () => {
    const other = makeEnemy('sandworm', X + 90, Y);
    state.enemies.push(other);
    worm.worm!.deafUntil = 1e9; // also a resting one comes
    put(X + 50, Y);
    let steps = 0;
    while (!other.worm!.attack && steps < 100) {
      putPlayer(X + 88 + (steps++ % 2), Y); // right next to it
      updateWorm(state, hud, worm, state.tick * 250, () => true);
      updateWorm(state, hud, other, state.tick++ * 250, () => true);
      expect(other.worm!.heard).toBeNull();
    }
    expect(steps).toBeLessThan(30);
    expect(other.worm!.attack).toMatchObject({ x: X + 50, y: Y, charge: null });
    expect(worm.worm!.attack).toBeNull();
    putPlayer(X, Y);
    for (let i = 0; i <= WORM_MOUTH.open + 1; i++)
      updateWorm(state, hud, other, state.tick++ * 250, () => true);
    expect(state.items.size).toBe(0);
    expect(other.worm!.eaten).toContain('thumper'); // back when it's killed
  });

  it('calls nothing while it lies there, or on ground where no worm fits', () => {
    state.items.set('190,150', { x: 190, y: 150, type: 'thumper' });
    put(X + 60, Y);
    state.obstacles.set(`${X + 61},${Y}`, 'campfire');
    worm.worm!.goal = { x: 100, y: 100 };
    tick();
    expect(worm.worm!.goal).toEqual({ x: 100, y: 100 });
  });
});
