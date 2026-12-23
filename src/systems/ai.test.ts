import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createTestEnemy,
  createTestGameState,
  createTestHudRefs,
} from '../test/fixtures';
import {
  BERRY_BUSH_GROW_TICKS,
  ENEMY_DEFS,
  FOOD_HEAL_AMOUNTS,
  GUARDIAN_JUMP_TILES,
  GUARDIAN_WAKE_TICKS,
  STEAL_COOLDOWN_TICKS,
  TICK_MS,
} from '../constants';
import { isDormant, walkable } from '../state/state';
import { updateEnemy } from './ai';

const alwaysWalkable = () => true;

describe('updateEnemy: wander anchoring', () => {
  // ai.ts's wander branch draws its offset from plain Math.random() (not an
  // injectable rng), so pin it to its max value — offset = +wanderRadius in
  // both axes — to get a deterministic, guaranteed-nonzero displacement from
  // the anchor instead of a ~1-in-(2r+1)^2 chance of landing back on the
  // anchor tile itself (which would leave path empty and make this flaky).
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('anchors the wander target to `home` when set, not the current tile', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.player.hp = 0; // never sighted, so this stays in the wander branch
    const home = { x: 10, y: 10 };
    const guardian = createTestEnemy(20, 20, {
      type: 'boulderGuardian',
      home,
      nextWanderAt: 0,
    });

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(guardian.path.length).toBeGreaterThan(0);
    const dest = guardian.path[guardian.path.length - 1];
    const r = ENEMY_DEFS.boulderGuardian.wanderRadius;
    expect(Math.abs(dest.x - home.x)).toBeLessThanOrEqual(r);
    expect(Math.abs(dest.y - home.y)).toBeLessThanOrEqual(r);
  });

  it('anchors to its own current tile when `home` is null (cockroach regression)', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.999);
    const state = createTestGameState();
    const hud = createTestHudRefs();
    state.player.hp = 0;
    const guardian = createTestEnemy(50, 50, {
      type: 'cockroach',
      home: null,
      nextWanderAt: 0,
    });

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(guardian.path.length).toBeGreaterThan(0);
    const dest = guardian.path[guardian.path.length - 1];
    const r = ENEMY_DEFS.cockroach.wanderRadius;
    expect(Math.abs(dest.x - 50)).toBeLessThanOrEqual(r);
    expect(Math.abs(dest.y - 50)).toBeLessThanOrEqual(r);
  });
});

describe('updateEnemy: leash', () => {
  it('breaks off a chase once pulled past leashRadius from home, even while still sighted', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const guardian = createTestEnemy(20, 0, {
      type: 'boulderGuardian',
      home: { x: 0, y: 0 }, // 20 tiles away — well past leashRadius (6)
      state: 'chase',
    });
    state.player.tileX = 21;
    state.player.tileY = 0; // adjacent, well within aggroRadius (2) — still sighted

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(guardian.state).toBe('wander');
    expect(guardian.target).toBeNull();
    expect(guardian.path).toEqual([]);
  });

  it('walks back home and then re-engages, instead of freezing at the leash', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const { aggroRadius, leashRadius } = ENEMY_DEFS.boulderGuardian;
    const guardian = createTestEnemy(101 + leashRadius, 100, {
      type: 'boulderGuardian',
      home: { x: 100, y: 100 },
      state: 'chase',
    });
    state.player.tileX = guardian.tileX + 1; // adjacent the whole time it's out
    state.player.tileY = 100;
    const distFromHome = () =>
      Math.hypot(guardian.tileX - 100, guardian.tileY - 100);

    let now = 1000;
    const tick = () =>
      updateEnemy(state, hud, guardian, (now += 250), alwaysWalkable);
    for (let i = 0; i < 40 && distFromHome() > aggroRadius; i++) tick();
    expect(distFromHome()).toBeLessThanOrEqual(aggroRadius);

    state.player.tileX = guardian.tileX + 1;
    state.player.tileY = guardian.tileY;
    tick();
    expect(guardian.state).toBe('chase');
  });

  it('keeps chasing while still within leashRadius of home', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const guardian = createTestEnemy(20, 0, {
      type: 'boulderGuardian',
      home: { x: 19, y: 0 }, // 1 tile away — well within leashRadius (6)
    });
    state.player.tileX = 22;
    state.player.tileY = 0; // 2 tiles away — within aggroRadius (2), not adjacent

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(guardian.state).toBe('chase');
    expect(guardian.target).not.toBeNull();
  });
});

describe('updateEnemy: per-type stats', () => {
  it("uses the boulderGuardian's own damage/cooldown, not the cockroach's", () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const guardian = createTestEnemy(5, 5, {
      type: 'boulderGuardian',
      state: 'chase', // already awake
      home: { x: 5, y: 5 },
    });
    state.player.tileX = 6;
    state.player.tileY = 5; // adjacent
    const hpBefore = state.player.hp;

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(state.player.hp).toBe(
      hpBefore - ENEMY_DEFS.boulderGuardian.atkDamage,
    );
    expect(ENEMY_DEFS.boulderGuardian.atkDamage).not.toBe(
      ENEMY_DEFS.cockroach.atkDamage,
    );
    expect(guardian.nextAttackAt).toBe(
      state.tick + ENEMY_DEFS.boulderGuardian.atkCooldownTicks,
    );
  });
});

describe('updateEnemy: cockroach flee/forage', () => {
  it('flees instead of chasing/attacking when sighted, moving away from the player', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const cockroach = createTestEnemy(10, 10, { type: 'cockroach' });
    state.player.tileX = 12;
    state.player.tileY = 10; // within aggroRadius (5)
    const distBefore = Math.hypot(
      cockroach.tileX - state.player.tileX,
      cockroach.tileY - state.player.tileY,
    );

    updateEnemy(state, hud, cockroach, 1000, alwaysWalkable);

    expect(cockroach.state).toBe('flee');
    const distAfter = Math.hypot(
      cockroach.tileX - state.player.tileX,
      cockroach.tileY - state.player.tileY,
    );
    expect(distAfter).toBeGreaterThan(distBefore);
  });

  it('picks up food on its own tile and starts fleeing, even when the player is unsighted', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const cockroach = createTestEnemy(10, 10, { type: 'cockroach' });
    state.items.set('10,10', { x: 10, y: 10, type: 'meat' });
    // 6 tiles away: outside aggroRadius (5), so not sighted, but inside
    // fleeRadius (7), so the flee this triggers doesn't immediately resolve
    // (eat) within the same tick
    state.player.tileX = 16;
    state.player.tileY = 10;

    updateEnemy(state, hud, cockroach, 1000, alwaysWalkable);

    expect(state.items.has('10,10')).toBe(false);
    expect(cockroach.carrying).toBe('meat');
    expect(cockroach.state).toBe('flee');
  });

  it('eats stolen food once fled far enough, healing and clearing carrying', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const cockroach = createTestEnemy(0, 0, {
      type: 'cockroach',
      state: 'flee',
      carrying: 'meat',
      hp: 1,
    });
    state.player.tileX = 20; // well past fleeRadius (7)
    state.player.tileY = 0;

    updateEnemy(state, hud, cockroach, 1000, alwaysWalkable);

    expect(cockroach.hp).toBe(
      Math.min(cockroach.maxHp, 1 + FOOD_HEAL_AMOUNTS.meat!),
    );
    expect(cockroach.carrying).toBeNull();
    expect(cockroach.state).toBe('wander');
    const text = state.floatingTexts.at(-1);
    expect(text?.text).toBe('+' + FOOD_HEAL_AMOUNTS.meat);
    expect(text?.color).toBe('#7fd47f');
  });

  it('walks up to a berry on its solid bush, takes it, and restarts the bush', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const cockroach = createTestEnemy(100, 100, { nextWanderAt: 0 });
    state.obstacles.set('105,100', 'berryBush');
    state.berryBushes.set('105,100', { x: 105, y: 100, readyAt: 0 });
    state.items.set('105,100', { x: 105, y: 100, type: 'berry' });
    state.player.tileX = 101; // near enough that the thief is still carrying
    state.player.tileY = 105;
    const isWalkable = (x: number, y: number) => walkable(state, x, y);

    for (let i = 1; i <= 5; i++) {
      state.tick++;
      updateEnemy(state, hud, cockroach, i * 250, isWalkable);
    }

    expect(cockroach.carrying).toBe('berry');
    expect(state.items.size).toBe(0);
    expect(state.obstacles.get('105,100')).toBe('berryBush');
    expect(state.berryBushes.get('105,100')!.readyAt).toBe(
      state.tick + BERRY_BUSH_GROW_TICKS,
    );
  });

  it('leaves food alone for a minute after stealing some', () => {
    const state = createTestGameState();
    const cockroach = createTestEnemy(100, 100, { nextWanderAt: Infinity });
    const berryUnderIt = () =>
      state.items.set('100,100', { x: 100, y: 100, type: 'berry' });
    state.player.tileX = 105; // near enough that it doesn't eat right away
    state.player.tileY = 100;
    const steals = () => {
      Object.assign(cockroach, {
        tileX: 100,
        tileY: 100,
        carrying: null,
        path: [],
        state: 'wander',
      });
      berryUnderIt();
      updateEnemy(state, createTestHudRefs(), cockroach, 1000, alwaysWalkable);
      return cockroach.carrying !== null;
    };

    expect(steals()).toBe(true);
    state.tick += STEAL_COOLDOWN_TICKS - 1;
    expect(steals()).toBe(false);
    state.tick += 1;
    expect(steals()).toBe(true);
    expect(STEAL_COOLDOWN_TICKS * TICK_MS).toBe(60_000);
  });

  it('leaves loose food one tile away alone until it stands on it', () => {
    const state = createTestGameState();
    const cockroach = createTestEnemy(100, 100, { nextWanderAt: Infinity });
    state.items.set('101,100', { x: 101, y: 100, type: 'meat' });

    updateEnemy(state, createTestHudRefs(), cockroach, 1000, alwaysWalkable);

    expect(cockroach.carrying).toBeNull();
    expect(state.items.size).toBe(1);
  });

  it('keeps wandering when the sensed food is walled in', () => {
    vi.spyOn(Math, 'random').mockReturnValue(0.99);
    const state = createTestGameState();
    const cockroach = createTestEnemy(100, 100, { nextWanderAt: 0 });
    state.items.set('106,100', { x: 106, y: 100, type: 'meat' });
    for (const key of ['105,100', '107,100', '106,99', '106,101'])
      state.obstacles.set(key, 'stone');

    updateEnemy(state, createTestHudRefs(), cockroach, 1000, (x, y) =>
      walkable(state, x, y),
    );

    expect(cockroach.moving).toBe(true);
    expect(state.items.size).toBe(1);
  });

  it('boulderGuardian never forages or flees (regression guard)', () => {
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const guardian = createTestEnemy(10, 10, {
      type: 'boulderGuardian',
      home: { x: 10, y: 10 },
    });
    state.items.set('10,10', { x: 10, y: 10, type: 'meat' });
    state.player.tileX = 11;
    state.player.tileY = 10; // adjacent — sighted

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(state.items.has('10,10')).toBe(true); // never picked up
    expect(guardian.carrying).toBeNull();
    expect(guardian.state).toBe('chase'); // not flee
  });
});

describe('updateEnemy: mid-move (tick-based)', () => {
  it('still makes a decision even while a previous step is visually animating', () => {
    // tileX/tileY update instantly at step-start (see entities.ts's
    // startStep) — `moving` only gates the cosmetic tween, which is now
    // advanced centrally, once per rendered frame, from game.ts's frame().
    // updateEnemy itself must run its decision logic unconditionally, once
    // per simulation tick, regardless of `moving`: otherwise a frame hitch
    // that lets more than one tick drain at once would silently waste every
    // tick after the first (moving has no chance to reset mid-drain, since
    // it's only updated once per frame, after all drained ticks run).
    const state = createTestGameState();
    const hud = createTestHudRefs();
    const guardian = createTestEnemy(10, 10, {
      type: 'boulderGuardian',
      moving: true,
    });
    state.player.tileX = 11;
    state.player.tileY = 10;
    const hpBefore = state.player.hp;

    updateEnemy(state, hud, guardian, 1000, alwaysWalkable);

    expect(state.player.hp).toBe(
      hpBefore - ENEMY_DEFS.boulderGuardian.atkDamage,
    );
    expect(guardian.moving).toBe(true); // animation state is untouched by this function
  });
});

describe('updateEnemy: sleeping guardian', () => {
  const setup = (playerX: number) => {
    const state = createTestGameState();
    const guardian = createTestEnemy(10, 10, {
      type: 'boulderGuardian',
      home: { x: 10, y: 10 },
      nextWanderAt: 0,
    });
    state.enemies.push(guardian);
    state.player.tileX = playerX;
    state.player.tileY = 10;
    const tick = (now: number) => {
      state.tick++;
      updateEnemy(state, createTestHudRefs(), guardian, now, alwaysWalkable);
    };
    return { state, guardian, tick };
  };
  const { aggroRadius } = ENEMY_DEFS.boulderGuardian;

  it('stays asleep at home while the player is not close', () => {
    const { guardian, tick } = setup(10 + aggroRadius + 1);
    for (let i = 1; i <= 20; i++) tick(i * 1000);
    expect(isDormant(guardian)).toBe(true);
  });

  it('jumps next to the player in one go once it is open', () => {
    const { state, guardian, tick } = setup(13);
    for (let i = 0; i < GUARDIAN_WAKE_TICKS; i++) tick(250);
    expect(guardian.tileX).toBe(10);
    tick(500);
    expect([guardian.tileX, guardian.tileY]).toEqual([12, 10]);
    expect(guardian.moving).toBe(true);
    expect(state.player.hp).toBe(state.player.maxHp); // still in the air
    tick(750);
    expect(state.player.hp).toBeLessThan(state.player.maxHp);
  });

  it('jumps no further than it can when the player runs', () => {
    const { state, guardian, tick } = setup(12);
    tick(250);
    state.player.tileX = 20;
    for (let i = 0; i < GUARDIAN_WAKE_TICKS; i++) tick(500);
    expect(guardian.tileX).toBe(10 + GUARDIAN_JUMP_TILES);
  });

  it('opens up first when the player is next to it, then attacks', () => {
    const { state, guardian, tick } = setup(11);
    const hp = state.player.hp;
    for (let i = 1; i <= GUARDIAN_WAKE_TICKS; i++) {
      tick(i * 250);
      expect(isDormant(guardian)).toBe(false);
      expect(state.player.hp).toBe(hp);
    }
    tick(1000); // jumps up on the spot
    expect(guardian.tileX).toBe(10);
    tick(2000);
    expect(state.player.hp).toBeLessThan(hp);
  });

  it('falls asleep again once it is back home', () => {
    const { state, guardian, tick } = setup(100);
    guardian.tileX = 13;
    for (let i = 1; i <= 10 && !isDormant(guardian); i++) {
      tick(i * 5000);
      guardian.moving = false; // the frame loop ends each step
    }
    expect(isDormant(guardian)).toBe(true);
    expect(state.player.hp).toBe(state.player.maxHp);
  });
});
