// The sandworm boss. It roams under the sand, hears the player's footsteps
// and hunts them with two attacks: a jump (its head comes half out of the
// sand, charges and bites) and a mouth that opens in the ground and pulls everything
// loose into it. Every third attack is the mouth; then it rests.
import type {
  Enemy,
  GameState,
  HudRefs,
  Point,
  WormAttack,
} from '../types/types';
import {
  ENEMY_DEFS,
  MAP_H,
  MAP_W,
  TICK_MS,
  WORM_ATTACK_DISTANCE,
  WORM_FORGET_TICKS,
  WORM_HEAR_RADIUS,
  WORM_JUMP,
  WORM_JUMP_RADIUS,
  WORM_LOST_TICKS,
  WORM_MOUTH,
  WORM_REST_TICKS,
  WORM_ROAM_RADIUS,
} from '../constants';
import { dirBetween, startStep } from '../entities/entities';
import {
  clearAttackTarget,
  setObstacle,
  startWormAttack,
  takeItem,
} from '../state/state';
import { showToast } from '../ui/hud';
import { OASIS } from '../worldgen/worldgen';
import { damagePlayer } from './combat';
import type { Walkable } from './pathfinding';

const TRAIL_LENGTH = 6;

// what the mouth can swallow: logs and stones that lie on their own
function isLoose(state: GameState, x: number, y: number): boolean {
  const type = state.obstacles.get(x + ',' + y);
  if (type === 'wood') return true;
  return (
    type === 'stone' &&
    [
      [x + 1, y],
      [x - 1, y],
      [x, y + 1],
      [x, y - 1],
    ].every(([nx, ny]) => state.obstacles.get(nx + ',' + ny) !== 'stone')
  );
}

// the worm can only come up through sand: boulders, plants, camps and water
// within two tiles keep a spot safe
export function isOpenSand(state: GameState, x: number, y: number): boolean {
  for (let ty = y - 2; ty <= y + 2; ty++)
    for (let tx = x - 2; tx <= x + 2; tx++) {
      const tile = state.map[ty]?.[tx];
      if (tile === undefined || tile === OASIS) return false;
      if (state.obstacles.has(tx + ',' + ty) && !isLoose(state, tx, ty))
        return false;
    }
  return true;
}

const onMap = (x: number, y: number): Point => ({
  x: Math.max(1, Math.min(MAP_W - 2, Math.round(x))),
  y: Math.max(1, Math.min(MAP_H - 2, Math.round(y))),
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

function swim(worm: Enemy, to: Point, speed: number): void {
  const step = (d: number) => Math.max(-speed, Math.min(speed, d));
  const x = worm.tileX + step(to.x - worm.tileX),
    y = worm.tileY + step(to.y - worm.tileY);
  const { trail } = worm.worm!;
  trail.push({ x: worm.tileX, y: worm.tileY });
  if (trail.length > TRAIL_LENGTH) trail.shift();
  startStep(worm, x, y, dirBetween(worm.tileX, worm.tileY, x, y));
}

// throws the player out of (x,y), as far as there's room: onward in the
// direction of a jump, or back out of the mouth
function throwPlayer(state: GameState, { kind, x, y, from }: WormAttack): void {
  const { player } = state;
  let dx = kind === 'jump' ? x - from.x : player.tileX - x,
    dy = kind === 'jump' ? y - from.y : player.tileY - y;
  if (!dx && !dy) dy = 1;
  const d = Math.hypot(dx, dy);
  dx /= d;
  dy /= d;
  player.path = [];
  player.pendingAction = null;
  clearAttackTarget(player);
  for (let far = 5; far > 0; far--) {
    const to = onMap(x + dx * far, y + dy * far);
    if (state.obstacles.has(to.x + ',' + to.y)) continue;
    player.moveDur = TICK_MS;
    startStep(player, to.x, to.y, player.dir);
    player.nextMoveAt = state.tick + 2;
    return;
  }
}

function hurtPlayer(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
): void {
  const attack = worm.worm!.attack!;
  damagePlayer(state, hud, ENEMY_DEFS.sandworm.atkDamage, now);
  // a dead player has already been put back at the start of a new world
  if (state.enemies.includes(worm)) throwPlayer(state, attack);
}

function updateJump(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
): void {
  const attack = worm.worm!.attack!;
  const t = state.tick - attack.startsAt;
  if (t === WORM_JUMP.warn + WORM_JUMP.air) {
    const { tileX: x, tileY: y } = state.player;
    if (distance({ x, y }, attack) <= WORM_JUMP_RADIUS)
      hurtPlayer(state, hud, worm, now);
  }
  if (state.tick >= attack.endsAt) worm.worm!.attack = null;
}

// drags loose things within `reach` tiles into the mouth. They count as eaten
// right away; `caught` only lets them be drawn on their way in
function swallow(
  state: GameState,
  worm: Enemy,
  reach: number,
  now: number,
): void {
  const { eaten } = worm.worm!;
  const attack = worm.worm!.attack!;
  const near = (p: Point) => distance(p, attack) <= reach;
  const drag = (type: (typeof attack.caught)[number]['type'], p: Point) => {
    const ticks = 1 + Math.ceil(distance(p, attack));
    attack.caught.push({
      type,
      x: p.x,
      y: p.y,
      from: now,
      until: now + ticks * TICK_MS,
    });
    return ticks;
  };
  for (const item of [...state.items.values()]) {
    // what lies on a bush or an oven stays there
    if (!near(item) || state.obstacles.has(item.x + ',' + item.y)) continue;
    takeItem(state, item.x, item.y);
    eaten.push(item.type);
    drag(item.type, item);
  }
  const r = Math.floor(reach);
  for (let y = attack.y - r; y <= attack.y + r; y++)
    for (let x = attack.x - r; x <= attack.x + r; x++) {
      const type = state.obstacles.get(x + ',' + y);
      if (!type || !near({ x, y }) || !isLoose(state, x, y)) continue;
      setObstacle(state, x, y, null);
      eaten.push(type);
      const ticks = drag(type, { x, y });
      // a stone makes it close early
      if (type === 'stone')
        attack.endsAt = Math.max(
          attack.startsAt + WORM_MOUTH.open + WORM_MOUTH.least,
          Math.min(attack.endsAt, state.tick + ticks + WORM_MOUTH.shut),
        );
    }
  for (const enemy of state.enemies.filter((e) => e.type === 'jerboa')) {
    const at = { x: enemy.tileX, y: enemy.tileY };
    if (!near(at)) continue;
    state.enemies.splice(state.enemies.indexOf(enemy), 1);
    enemy.hp = 0; // so that nothing keeps aiming at it
    if (enemy.carrying) eaten.push(enemy.carrying);
    drag('jerboa', at);
  }
}

function pullPlayer(state: GameState, to: Point, walkable: Walkable): void {
  const { player } = state;
  const { tileX: x, tileY: y } = player;
  const dx = Math.sign(to.x - x),
    dy = Math.sign(to.y - y);
  const sideways: Point = { x: x + dx, y },
    upright: Point = { x, y: y + dy };
  const steps =
    Math.abs(to.x - x) > Math.abs(to.y - y)
      ? [sideways, upright]
      : [upright, sideways];
  const step = steps.find(
    (p) => (p.x !== x || p.y !== y) && walkable(p.x, p.y),
  );
  if (!step) return;
  // a path goes on from the tile the player was pulled off
  if (player.path.length) player.path.unshift({ x, y });
  player.moveDur = TICK_MS;
  startStep(player, step.x, step.y, player.dir);
}

function updateMouth(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
  walkable: Walkable,
): void {
  const w = worm.worm!;
  const attack = w.attack!;
  const { player, tick } = state;
  const t = tick - attack.startsAt - WORM_MOUTH.open;
  const pulling = t >= 0 && tick < attack.endsAt - WORM_MOUTH.shut;
  if (pulling) {
    swallow(state, worm, Math.min(WORM_MOUTH.reach, 2.5 + t / 2), now);
    const every = (d: number) => (d <= 4 ? 3 : 4); // pulls harder up close
    const d = distance({ x: player.tileX, y: player.tileY }, attack);
    if (d <= WORM_MOUTH.reach) {
      // the pull takes the place of the player's own step on that tick
      if (t > 0 && t % every(d) === 0) pullPlayer(state, attack, walkable);
      if ((t + 1) % every(d) === 0)
        player.nextMoveAt = Math.max(player.nextMoveAt, tick + 2);
      if (
        distance({ x: player.tileX, y: player.tileY }, attack) <=
        WORM_MOUTH.radius
      ) {
        attack.endsAt = tick + WORM_MOUTH.shut;
        hurtPlayer(state, hud, worm, now);
      }
    }
  }
  if (tick < attack.endsAt) return;
  w.attack = null;
  w.heard = null;
  w.deafUntil = tick + WORM_REST_TICKS;
  w.goal = roamGoal(state);
}

const roamGoal = ({ player }: GameState): Point => {
  const some = () => (Math.random() * 2 - 1) * WORM_ROAM_RADIUS;
  return onMap(player.tileX + some(), player.tileY + some());
};

// swims to one side of the player, since it's drawn jumping sideways, and
// attacks from there if the ground lets it
function hunt(state: GameState, worm: Enemy, heard: Point, now: number): void {
  const w = worm.worm!;
  const at = { x: worm.tileX, y: worm.tileY };
  if (w.goal && distance(at, w.goal) > 0) return swim(worm, w.goal, 2);
  const dx = Math.abs(at.x - heard.x),
    dy = Math.abs(at.y - heard.y);
  const mouth = w.round % 3 === 2;
  const [min, max] = mouth
    ? WORM_ATTACK_DISTANCE.mouth
    : WORM_ATTACK_DISTANCE.jump;
  if (
    dx >= min &&
    dx <= max &&
    dy <= 3 &&
    isOpenSand(state, at.x, at.y) &&
    (mouth || isOpenSand(state, heard.x, heard.y))
  ) {
    startWormAttack(state, worm, mouth ? 'mouth' : 'jump', heard, now);
    w.round++;
    return;
  }
  // on to the other side when it's close, or it would turn back every time
  const side =
    distance(at, heard) > max
      ? Math.sign(at.x - heard.x) || 1
      : Math.random() < 0.5
        ? -1
        : 1;
  w.goal = onMap(
    heard.x + side * (mouth ? min : max - 1),
    heard.y + Math.random() * 4 - 2,
  );
  swim(worm, w.goal, 2);
}

export function updateWorm(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
  walkable: Walkable,
): void {
  const w = worm.worm!;
  const { player, tick } = state;
  const ears = { x: worm.tileX, y: worm.tileY };
  const feet = { x: player.tileX, y: player.tileY };
  const stepped = w.feet !== null && distance(feet, w.feet) > 0;
  w.feet = feet;
  if (
    stepped &&
    tick >= w.deafUntil &&
    state.map[feet.y]?.[feet.x] !== OASIS &&
    distance(ears, feet) <= WORM_HEAR_RADIUS
  ) {
    if (!w.heard) {
      showToast(hud, 'The sand rumbles... something heard you');
      w.goal = null;
    }
    // keep heading for the same side of the player
    if (w.heard && w.goal)
      w.goal = onMap(
        w.goal.x + feet.x - w.heard.x,
        w.goal.y + feet.y - w.heard.y,
      );
    w.heard = feet;
    w.heardAt = tick;
  }
  if (w.attack?.kind === 'jump') return updateJump(state, hud, worm, now);
  if (w.attack) return updateMouth(state, hud, worm, now, walkable);

  if (w.heard && tick - w.heardAt > WORM_FORGET_TICKS) {
    w.deafUntil = tick + WORM_LOST_TICKS;
    w.heard = null;
    w.goal = null;
  }
  if (w.heard) return hunt(state, worm, w.heard, now);
  if (!w.goal || distance(ears, w.goal) === 0) w.goal = roamGoal(state);
  swim(worm, w.goal, 1);
}
