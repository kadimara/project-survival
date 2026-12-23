// The sandworm boss. It roams under the sand, hears the player's footsteps
// and hunts them with two attacks: a charge (half out of the sand, past the
// player from any of the four sides) and a mouth that opens in the ground and pulls
// everything loose into it. Every third attack is the mouth; then it rests.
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
  WORM_CHARGE,
  WORM_FORGET_TICKS,
  WORM_HEAR_RADIUS,
  WORM_LOST_TICKS,
  WORM_MOUTH,
  WORM_REST_TICKS,
  WORM_ROAM_RADIUS,
} from '../constants';
import { dirBetween, startStep } from '../entities/entities';
import {
  chargeAt,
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

// the worm can come up anywhere, also under trees, boulders and camps, but not
// within two tiles of water or the edge of the world
export function isOpenSand(state: GameState, x: number, y: number): boolean {
  for (let ty = y - 2; ty <= y + 2; ty++)
    for (let tx = x - 2; tx <= x + 2; tx++) {
      const tile = state.map[ty]?.[tx];
      if (tile === undefined || tile === OASIS) return false;
    }
  return true;
}

const onMap = (x: number, y: number): Point => ({
  x: Math.max(1, Math.min(MAP_W - 2, Math.round(x))),
  y: Math.max(1, Math.min(MAP_H - 2, Math.round(y))),
});

const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

// moves in four directions only, and keeps going until it has to turn
function swim(worm: Enemy, to: Point, speed: number): void {
  const step = (d: number) => Math.max(-speed, Math.min(speed, d));
  const dx = to.x - worm.tileX,
    dy = to.y - worm.tileY;
  const sideways =
    worm.dir === 'left' || worm.dir === 'right'
      ? Math.abs(dx) > 1 || !dy
      : Math.abs(dy) <= 1 && dx !== 0;
  const x = worm.tileX + (sideways ? step(dx) : 0),
    y = worm.tileY + (sideways ? 0 : step(dy));
  const { trail } = worm.worm!;
  trail.push({ x: worm.tileX, y: worm.tileY });
  if (trail.length > TRAIL_LENGTH) trail.shift();
  startStep(worm, x, y, dirBetween(worm.tileX, worm.tileY, x, y));
}

// throws the player onward and out of the way of a charge, as far as there's room
function throwPlayer(state: GameState, attack: WormAttack): void {
  const { player } = state;
  const { x, y } = attack.charge!;
  const dx = x || (player.tileX < attack.x ? -1 : 1),
    dy = y || (player.tileY < attack.y ? -1 : 1);
  player.path = [];
  player.pendingAction = null;
  clearAttackTarget(player);
  for (let far = 4; far > 0; far--) {
    const to = onMap(player.tileX + dx * far, player.tileY + dy * far);
    if (state.obstacles.has(to.x + ',' + to.y)) continue;
    player.moveDur = TICK_MS;
    startStep(player, to.x, to.y, player.dir);
    player.nextMoveAt = state.tick + 2;
    return;
  }
}

function updateCharge(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
): void {
  const attack = worm.worm!.attack!;
  const { player, tick } = state;
  if (tick >= attack.endsAt) {
    worm.worm!.attack = null;
    return;
  }
  const t = tick - attack.startsAt;
  const head = chargeAt(attack, t);
  startStep(worm, Math.round(head.x), Math.round(head.y), worm.dir);
  if (
    attack.hit ||
    t <= WORM_CHARGE.warn ||
    tick > attack.endsAt - WORM_CHARGE.dive
  )
    return;
  const { x, y } = attack.charge!;
  const dx = head.x - player.tileX,
    dy = head.y - player.tileY;
  const behind = dx * x + dy * y;
  if (behind < -1 || behind > 4 || Math.abs(x ? dy : dx) > 1) return;
  attack.hit = true;
  damagePlayer(state, hud, ENEMY_DEFS.sandworm.atkDamage, now);
  // a dead player has already been put back at the start of a new world
  if (state.enemies.includes(worm)) throwPlayer(state, attack);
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
    const d = distance({ x: player.tileX, y: player.tileY }, attack);
    if (d <= WORM_MOUTH.reach) {
      // the pull takes the place of the player's own step on that tick
      if (t > 0 && t % WORM_MOUTH.every === 0)
        pullPlayer(state, attack, walkable);
      if ((t + 1) % WORM_MOUTH.every === 0)
        player.nextMoveAt = Math.max(player.nextMoveAt, tick + 2);
      if (
        distance({ x: player.tileX, y: player.tileY }, attack) <=
        WORM_MOUTH.radius
      ) {
        attack.endsAt = tick + WORM_MOUTH.shut;
        damagePlayer(state, hud, player.hp, now); // always deadly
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

// swims to a random side of the player and attacks from there, if there's no
// water where it would come up
function hunt(state: GameState, worm: Enemy, heard: Point, now: number): void {
  const w = worm.worm!;
  const mouth = w.round % 3 === 2;
  const [min, max] = WORM_ATTACK_DISTANCE[mouth ? 'mouth' : 'charge'];
  if (!w.goal) {
    const far = (Math.random() < 0.5 ? -1 : 1) * (min + 0.5),
      off = Math.random() * 4 - 2;
    w.goal =
      Math.random() < 0.5
        ? onMap(heard.x + far, heard.y + off)
        : onMap(heard.x + off, heard.y + far);
  }
  swim(worm, w.goal, 2);
  const at = { x: worm.tileX, y: worm.tileY };
  if (distance(at, w.goal) > 0) return;
  w.goal = null;
  const dx = heard.x - at.x,
    dy = heard.y - at.y;
  const sideways = Math.abs(dx) > Math.abs(dy);
  const along = Math.max(Math.abs(dx), Math.abs(dy)),
    across = Math.min(Math.abs(dx), Math.abs(dy));
  if (along >= min && along <= max && across <= 3) {
    w.round++; // also when there's no room: the next attack may fit
    if (mouth) {
      if (isOpenSand(state, at.x, at.y) && isOpenSand(state, heard.x, heard.y))
        return startWormAttack(state, worm, null, now);
    } else {
      const way = sideways
        ? { x: Math.sign(dx), y: 0 }
        : { x: 0, y: Math.sign(dy) };
      const from = sideways ? { x: at.x, y: heard.y } : { x: heard.x, y: at.y };
      const length = Math.ceil(WORM_CHARGE.run * WORM_CHARGE.speed);
      let free = 0;
      while (
        free <= length &&
        isOpenSand(state, from.x + way.x * free, from.y + way.y * free)
      )
        free++;
      if (free > length) {
        Object.assign(worm, { tileX: from.x, tileY: from.y });
        return startWormAttack(state, worm, way, now);
      }
    }
  }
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
  if (w.attack?.charge) return updateCharge(state, hud, worm, now);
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
