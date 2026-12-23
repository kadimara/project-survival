import type { CarryType } from '../types/types';
import { describe, expect, it, vi } from 'vitest';
import {
  createTestEnemy,
  createTestGameState,
  createTestHudRefs,
  createTestTree,
} from '../test/fixtures';
import {
  PLAYER_ATK_COOLDOWN_TICKS,
  PLAYER_ATK_DAMAGE,
  PLAYER_ATK_HP_COST,
  PLAYER_MAX_HP,
  PLAYER_FIRE_REGEN_RADIUS,
  PLAYER_FIRE_REGEN_TICKS,
  PLAYER_REGEN_TICKS,
  PLAYER_REST_TICKS,
} from '../constants';
import { walkable } from '../state/state';
import {
  attemptPlayerAttack,
  canPutDown,
  doPickup,
  doPlace,
  regenHealth,
  stepAlongPath,
  tryPlaceAt,
  tryPlayerStep,
  trySelectPickup,
  useHeldItem,
} from './player-actions';

// doPickup's setObstacle call patches the ground atlas, which paints to a
// real canvas context — see combat.test.ts for the same reasoning. Only
// the adjacent-pickup test below actually calls setObstacle.
vi.mock('../render/ground-atlas', () => ({
  buildGroundAtlas: vi.fn(),
  patchGroundAtlasTile: vi.fn(),
  buildWorldMapAtlas: vi.fn(),
  patchWorldMapAtlasTile: vi.fn(),
}));

describe('attemptPlayerAttack', () => {
  it('deals unarmed damage when nothing is held', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;

    attemptPlayerAttack(state, hud, 1000);

    expect(enemy.hp).toBe(enemy.maxHp - PLAYER_ATK_DAMAGE);
  });

  it('deals unarmed damage to a tree target instead of an enemy', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const tree = createTestTree(10, 10);
    state.trees.set('10,10', tree);
    state.player.attackTarget = tree;

    attemptPlayerAttack(state, hud, 1000);

    expect(tree.hp).toBe(tree.maxHp - PLAYER_ATK_DAMAGE);
  });

  it('deals the sword damage bonus and uses its own cooldown when a sword is held', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.attackHand = 'left';
    state.player.heldLeft = 'sword';

    attemptPlayerAttack(state, hud, 1000);

    expect(enemy.hp).toBe(enemy.maxHp - 6);
    // nextAttackAt tracks state.tick, not the `now` wall-clock arg — see
    // PLAYER_ATK_COOLDOWN_TICKS's comment in constants.ts
    expect(state.player.nextAttackAt).toBe(
      state.tick + PLAYER_ATK_COOLDOWN_TICKS,
    );
  });

  it('falls back to unarmed stats for a held item with no WEAPON_DEFS entry', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.heldLeft = 'ore';

    attemptPlayerAttack(state, hud, 1000);

    expect(enemy.hp).toBe(enemy.maxHp - PLAYER_ATK_DAMAGE);
  });

  it('respects the unarmed cooldown between hits', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;

    attemptPlayerAttack(state, hud, 1000);
    state.tick = PLAYER_ATK_COOLDOWN_TICKS - 1;
    attemptPlayerAttack(state, hud, 1000);

    expect(enemy.hp).toBe(enemy.maxHp - PLAYER_ATK_DAMAGE); // second hit was too soon
  });

  it('costs PLAYER_ATK_HP_COST hp on a landed attack', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    const hpBefore = state.player.hp;

    attemptPlayerAttack(state, hud, 1000);

    expect(state.player.hp).toBe(hpBefore - PLAYER_ATK_HP_COST);
  });

  it('does not spend hp when the attack is blocked by cooldown', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;

    attemptPlayerAttack(state, hud, 1000);
    const hpAfterFirstHit = state.player.hp;
    state.tick = PLAYER_ATK_COOLDOWN_TICKS - 1;
    attemptPlayerAttack(state, hud, 1000);

    expect(state.player.hp).toBe(hpAfterFirstHit);
  });

  it('fires a delayed-hit projectile instead of applying damage instantly when a ranged weapon is held', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.heldLeft = 'bow';

    attemptPlayerAttack(state, hud, 1000);

    expect(enemy.hp).toBe(enemy.maxHp); // no instant damage
    expect(state.projectiles).toHaveLength(1);
    expect(state.projectiles[0].target).toBe(enemy);
  });

  it('still spends attack hp immediately on a ranged shot, same as melee', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.heldLeft = 'bow';
    const hpBefore = state.player.hp;

    attemptPlayerAttack(state, hud, 1000);

    expect(state.player.hp).toBe(hpBefore - PLAYER_ATK_HP_COST);
  });

  it('uses the only weapon, whichever hand attacks', () => {
    for (const [attackHand, heldLeft, heldRight] of [
      ['left', null, 'bow'],
      ['left', 'stone', 'bow'],
      ['right', 'bow', 'meat'],
    ] as const) {
      const state = createTestGameState();
      const enemy = createTestEnemy(10, 10);
      Object.assign(state.player, {
        attackTarget: enemy,
        attackHand,
        heldLeft,
        heldRight,
      });
      attemptPlayerAttack(state, createTestHudRefs(), 1000);
      expect(state.projectiles).toHaveLength(1);
    }
  });

  it("uses the right hand's weapon when the attack was initiated with the right hand", () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.attackHand = 'right';
    state.player.heldLeft = 'sword';
    state.player.heldRight = 'bow';

    attemptPlayerAttack(state, hud, 1000);

    // bow fires a delayed projectile instead of dealing instant sword damage
    expect(enemy.hp).toBe(enemy.maxHp);
    expect(state.projectiles).toHaveLength(1);
    expect(state.projectiles[0].target).toBe(enemy);
    expect(state.player.nextAttackAt).toBe(state.tick + 5); // bow's cooldownTicks
  });
});

describe('tryPlayerStep', () => {
  it('leaves a footprint on the tile being left, not the one walked onto', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const { tileX, tileY } = state.player;
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    const moved = tryPlayerStep(
      state,
      hud,
      tileX + 1,
      tileY,
      'right',
      walkableFn,
    );

    expect(moved).toBe(true);
    expect(state.footprints).toHaveLength(1);
    expect(state.footprints[0]).toMatchObject({ x: tileX, y: tileY });
  });

  it('does not move or leave a footprint when the destination is blocked', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const { tileX, tileY } = state.player;
    state.obstacles.set(tileX + 1 + ',' + tileY, 'stone');
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    const moved = tryPlayerStep(
      state,
      hud,
      tileX + 1,
      tileY,
      'right',
      walkableFn,
    );

    expect(moved).toBe(false);
    expect(state.footprints).toHaveLength(0);
  });
});

describe('regenHealth', () => {
  const setup = () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const wait = (ticks: number) => {
      for (let i = 0; i < ticks; i++) {
        state.tick++;
        regenHealth(state, hud);
      }
    };
    return { state, player: state.player, wait };
  };

  it('heals only after a rest from walking and hitting, up to full hp', () => {
    const { state, player, wait } = setup();
    for (const last of ['nextMoveAt', 'nextAttackAt'] as const) {
      player.hp = 50;
      player[last] = state.tick;
      wait(PLAYER_REGEN_TICKS - 1);
      expect(player.hp).toBe(50);
      wait(1 + 2 * PLAYER_REGEN_TICKS);
      expect(player.hp).toBe(53);
    }
    player.hp = PLAYER_MAX_HP - 0.5;
    wait(PLAYER_REGEN_TICKS * 3);
    expect(player.hp).toBe(PLAYER_MAX_HP);
  });

  it('heals faster near a campfire, after the same rest', () => {
    const { state, player, wait } = setup();
    const x = player.tileX + PLAYER_FIRE_REGEN_RADIUS,
      y = player.tileY;
    state.campfires.set(`${x},${y}`, { x, y });
    player.hp = 50;
    wait(PLAYER_REST_TICKS - 1);
    expect(player.hp).toBe(50);
    wait(1 + 4 * PLAYER_FIRE_REGEN_TICKS);
    expect(player.hp).toBe(55);
    player.tileX--; // just too far away
    wait(PLAYER_FIRE_REGEN_TICKS);
    expect(player.hp).toBe(55);
  });
});

describe('stepAlongPath', () => {
  it('waits out the move cooldown, steps, and drops a blocked path', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const { player } = state;
    const x = player.tileX,
      y = player.tileY;
    player.path = [
      { x: x + 1, y },
      { x: x + 2, y },
    ];
    player.nextMoveAt = 1;

    stepAlongPath(state, hud, () => true);
    expect([player.tileX, player.path.length]).toEqual([x, 2]);

    state.tick = 1;
    stepAlongPath(state, hud, () => true);
    expect([player.tileX, player.path.length]).toEqual([x + 1, 1]);

    state.tick = 2;
    stepAlongPath(state, hud, () => false);
    expect([player.tileX, player.path.length]).toEqual([x + 1, 0]);
  });
});

describe('clicking an adjacent tile mid-walk', () => {
  it.each(['pickup', 'place'] as const)('%s ends the old walk', (type) => {
    const state = createTestGameState();
    const { player } = state;
    const x = player.tileX + 1,
      y = player.tileY;
    player.path = [{ x, y }];
    player.heldLeft = type === 'place' ? 'ore' : null;

    (type === 'pickup' ? trySelectPickup : tryPlaceAt)(
      state,
      x,
      y,
      () => true,
      'left',
    );

    expect(player.pendingAction?.type).toBe(type);
    expect(player.path).toEqual([]);
  });
});

describe('trySelectPickup', () => {
  it('clears an in-progress attackTarget when queueing a walk to a distant item', () => {
    const state = createTestGameState();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.obstacles.set('140,140', 'wood');
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    trySelectPickup(state, 140, 140, walkableFn, 'left');

    expect(state.player.attackTarget).toBeNull();
    expect(state.player.attackHand).toBeNull();
    expect(state.player.pendingAction).toEqual({
      type: 'pickup',
      x: 140,
      y: 140,
      hand: 'left',
    });
  });

  // resolution is deferred to a simulation tick (see game.ts's simulateTick)
  // even when already adjacent, so nothing is picked up synchronously here
  it('sets a pendingAction (not an immediate pickup) even when already adjacent', () => {
    const state = createTestGameState();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    const { tileX, tileY } = state.player;
    state.obstacles.set(tileX + 1 + ',' + tileY, 'wood');
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    trySelectPickup(state, tileX + 1, tileY, walkableFn, 'left');

    expect(state.player.attackTarget).toBeNull();
    expect(state.player.pendingAction).toEqual({
      type: 'pickup',
      x: tileX + 1,
      y: tileY,
      hand: 'left',
    });
    expect(state.player.heldLeft).toBeNull();
  });
});

describe('canPutDown', () => {
  it('puts things down on any free tile, but weapons and food only on the own tile or on what uses them', () => {
    const state = createTestGameState();
    const { tileX: x, tileY: y } = state.player;
    state.obstacles.set(`${x + 2},${y}`, 'furnace');
    state.obstacles.set(`${x + 3},${y}`, 'campfire');
    state.obstacles.set(`${x + 4},${y}`, 'stone');
    state.items.set(`${x + 5},${y}`, { x: x + 5, y, type: 'poop' });
    const spots = (held: CarryType) =>
      [0, 1, 2, 3, 4, 5].filter((dx) => canPutDown(state, held, x + dx, y));

    for (const held of ['bow', 'sword', 'meat', 'berry'] as const)
      expect(spots(held)).toEqual([0, 2, 3]);
    expect(spots('ore')).toEqual([0, 1, 2, 3]);
    expect(spots('wood')).toEqual([0, 1, 3, 4]); // burns, or makes a campfire
    expect(spots('stone')).toEqual([0, 1, 3]);
    expect(spots('dirt')).toEqual([0, 1, 5]); // makes soil
    state.floor.set(`${x + 1},${y}`, 'dirt');
    expect(spots('dirt')).toEqual([0, 5]);

    // the fire is busy, and something else lies where the player stands
    state.campfireJobs.set(`${x + 3},${y}`, {
      x: x + 3,
      y,
      item: 'meat',
      readyAt: 99,
    });
    state.items.set(`${x},${y}`, { x, y, type: 'berry' });
    expect(spots('bow')).toEqual([2]);
  });
});

describe('tryPlaceAt', () => {
  it('clears an in-progress attackTarget when queueing a walk to place a held item', () => {
    const state = createTestGameState();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.heldLeft = 'ore';
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    tryPlaceAt(state, 140, 140, walkableFn, 'left');

    expect(state.player.attackTarget).toBeNull();
    expect(state.player.pendingAction).toEqual({
      type: 'place',
      x: 140,
      y: 140,
      hand: 'left',
    });
  });

  // same deferred-resolution note as trySelectPickup above
  it('sets a pendingAction (not an immediate place) even when already adjacent', () => {
    const state = createTestGameState();
    const enemy = createTestEnemy(10, 10);
    state.player.attackTarget = enemy;
    state.player.heldLeft = 'ore';
    const { tileX, tileY } = state.player;
    const walkableFn = (x: number, y: number) => walkable(state, x, y);

    tryPlaceAt(state, tileX + 1, tileY, walkableFn, 'left');

    expect(state.player.attackTarget).toBeNull();
    expect(state.player.pendingAction).toEqual({
      type: 'place',
      x: tileX + 1,
      y: tileY,
      hand: 'left',
    });
    expect(state.player.heldLeft).toBe('ore');
  });
});

describe('doPickup', () => {
  it('picks up a floor tile when no obstacle is present, revealing bare ground', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.floor.set('5,5', 'dirt');

    doPickup(state, hud, 5, 5, 'left');

    expect(state.player.heldLeft).toBe('dirt');
    expect(state.floor.get('5,5')).toBeUndefined();
  });

  it('picking up an obstacle sitting on a floor tile leaves the floor intact', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.floor.set('5,5', 'dirt');
    state.obstacles.set('5,5', 'wood');

    doPickup(state, hud, 5, 5, 'left');

    expect(state.player.heldLeft).toBe('wood');
    expect(state.obstacles.get('5,5')).toBeUndefined();
    expect(state.floor.get('5,5')).toBe('dirt');
  });

  it('a non-pickable obstacle blocks reaching the floor underneath it', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.floor.set('5,5', 'dirt');
    state.obstacles.set('5,5', 'tree');

    doPickup(state, hud, 5, 5, 'left');

    expect(state.player.heldLeft).toBeNull();
    expect(state.obstacles.get('5,5')).toBe('tree');
    expect(state.floor.get('5,5')).toBe('dirt');
  });

  it('picking up into the right hand leaves the left hand untouched', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.player.heldLeft = 'sword';
    state.floor.set('5,5', 'dirt');

    doPickup(state, hud, 5, 5, 'right');

    expect(state.player.heldRight).toBe('dirt');
    expect(state.player.heldLeft).toBe('sword');
  });
});

describe('useHeldItem', () => {
  const eat = (held: 'meat' | 'berry' | 'sword', hp: number) => {
    const state = createTestGameState();
    state.player.maxHp = 100;
    state.player.hp = hp;
    state.player.heldLeft = held;
    useHeldItem(state, createTestHudRefs(), 'left');
    return {
      hp: state.player.hp,
      held: state.player.heldLeft,
      poops: [...state.items.values()].filter((i) => i.type === 'poop').length,
      text: state.floatingTexts.at(-1)?.text,
    };
  };

  it('only heals when less than 80% of the food is wasted', () => {
    expect(eat('meat', 20)).toEqual({
      hp: 100,
      held: null,
      poops: 0,
      text: '+80',
    });
    expect(eat('meat', 79.5)).toMatchObject({ hp: 100, poops: 0 });
    expect(eat('berry', 95.5)).toMatchObject({ hp: 100, poops: 0 });
  });

  it('heals and poops when at least 80% of the food is wasted', () => {
    expect(eat('meat', 80)).toEqual({
      hp: 100,
      held: null,
      poops: 1,
      text: '+20 poop',
    });
    expect(eat('berry', 96)).toMatchObject({ hp: 100, poops: 1 });
  });

  it('only poops at full hp', () => {
    expect(eat('meat', 100)).toMatchObject({ hp: 100, poops: 1, text: 'poop' });
  });

  it('keeps an item that is not food', () => {
    expect(eat('sword', 50)).toMatchObject({ hp: 50, held: 'sword', poops: 0 });
  });
});

describe('doPlace', () => {
  it('combines two things whichever of them is held', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const place = (held: CarryType) => {
      state.player.heldLeft = held;
      doPlace(state, hud, 5, 5, 'left');
      expect(state.player.heldLeft).toBeNull();
      const made = [
        state.obstacles.get('5,5'),
        state.items.get('5,5')?.type,
        state.floor.get('5,5'),
      ];
      state.obstacles.clear();
      state.items.clear();
      state.floor.clear();
      return made;
    };
    state.obstacles.set('5,5', 'wood');
    expect(place('rope')).toEqual([undefined, 'bow', undefined]);
    state.obstacles.set('5,5', 'wood');
    expect(place('stone')).toEqual(['campfire', undefined, undefined]);
    state.items.set('5,5', { x: 5, y: 5, type: 'coal' });
    expect(place('stone')).toEqual(['furnace', undefined, undefined]);
    state.floor.set('5,5', 'dirt');
    expect(place('poop')).toEqual([undefined, undefined, 'soil']);
    // other things still just lie on the dirt
    state.floor.set('5,5', 'dirt');
    expect(place('ore')).toEqual([undefined, 'ore', 'dirt']);
  });

  it('switches a thumper on when it is put down, not when it is made', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.obstacles.set('5,5', 'wood');
    state.player.heldLeft = 'ingot';
    doPlace(state, hud, 5, 5, 'left');
    expect(state.items.get('5,5')).toEqual({ x: 5, y: 5, type: 'thumper' });

    state.player.heldLeft = 'thumper';
    doPlace(state, hud, 9, 9, 'left');
    expect(state.items.get('9,9')!.pounding).toBe(true);
  });

  it('places a held floor tile onto an empty cell', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.player.heldLeft = 'dirt';

    doPlace(state, hud, 5, 5, 'left');

    expect(state.floor.get('5,5')).toBe('dirt');
    expect(state.player.heldLeft).toBeNull();
  });

  it('fails to place a held floor tile onto a cell that already has one', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.floor.set('5,5', 'dirt');
    state.player.heldLeft = 'dirt';

    doPlace(state, hud, 5, 5, 'left');

    expect(state.player.heldLeft).toBe('dirt'); // stays in hand
  });

  it('placing from the right hand leaves the left hand untouched', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.player.heldLeft = 'sword';
    state.player.heldRight = 'dirt';

    doPlace(state, hud, 5, 5, 'right');

    expect(state.floor.get('5,5')).toBe('dirt');
    expect(state.player.heldRight).toBeNull();
    expect(state.player.heldLeft).toBe('sword');
  });
});
