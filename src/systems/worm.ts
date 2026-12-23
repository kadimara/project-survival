// The sandworm boss. It roams under the sand, hears the player's footsteps
// and hunts them with two attacks: a charge (half out of the sand, past the
// player from any of the four sides) and a mouth that opens in the ground and pulls
// everything loose into it. Every third attack is the mouth; then it rests.
// A pounding thumper calls the nearest worm, which opens its mouth under it.
import type {
  Dir,
  Enemy,
  GameState,
  HudRefs,
  Point,
  WormAttack,
  WormState,
} from '../types/types';
import {
  ENEMY_DEFS,
  MAP_H,
  MAP_W,
  TICK_MS,
  WORM_ATTACK_DISTANCE,
  WORM_CALL_SINK_DISTANCE,
  WORM_CHARGE,
  WORM_FORGET_TICKS,
  WORM_HIDE_TICKS,
  WORM_HEAR_RADIUS,
  WORM_HUNT_RADIUS,
  WORM_HUNT_SPEED,
  WORM_LOST_TICKS,
  WORM_MOUTH,
  WORM_REST_TICKS,
  WORM_ROAM_SINK_CHANCE,
  WORM_SEARCH_TICKS,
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
import { findPath, type Walkable } from './pathfinding';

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

// the worm only fits through open sand: boulders, plants, camps, water and the
// edge of the world stop it. It needs more room to come up than to swim
export function isOpenSand(
  state: GameState,
  x: number,
  y: number,
  room = 2,
): boolean {
  for (let ty = y - room; ty <= y + room; ty++)
    for (let tx = x - room; tx <= x + room; tx++) {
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

const SWIM_ROOM = 1;
const WAY: Record<Dir, Point> = {
  up: { x: 0, y: -1 },
  down: { x: 0, y: 1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 },
};
const isBack = (dir: Dir, dx: number, dy: number) =>
  WAY[dir].x * dx + WAY[dir].y * dy < 0;
// how far out of its way it goes to get around something
const DETOUR = 20;

// the way around what blocks the worm: to the first free tile behind it, or
// all the way to the goal when that is hidden behind it too
function detour(
  state: GameState,
  worm: Enemy,
  next: Point,
  to: Point,
): Point[] {
  const free = (x: number, y: number) => isOpenSand(state, x, y, SWIM_ROOM);
  const { tileX, tileY } = worm;
  const dx = Math.sign(next.x - tileX),
    dy = Math.sign(next.y - tileY);
  let x = tileX,
    y = tileY,
    end = to;
  while ((dx && x !== to.x) || (dy && y !== to.y)) {
    x += dx;
    y += dy;
    // not the last free tile in front of it
    if (free(x, y) && !free(x - dx, y - dy)) {
      end = { x, y };
      break;
    }
  }
  // a longer search would make the game stutter; it picks another goal instead
  if (distance({ x: tileX, y: tileY }, end) > DETOUR * 1.5) return [];
  const near = (v: number, a: number, b: number) =>
    v >= Math.min(a, b) - DETOUR && v <= Math.max(a, b) + DETOUR;
  const behind = { x: tileX - WAY[worm.dir].x, y: tileY - WAY[worm.dir].y };
  const way = (turns: boolean) =>
    findPath(
      tileX,
      tileY,
      end.x,
      end.y,
      (px, py) =>
        !(turns && px === behind.x && py === behind.y) &&
        near(px, tileX, end.x) &&
        near(py, tileY, end.y) &&
        free(px, py),
    );
  const path = way(true);
  return path.length ? path : way(false); // out of a dead end
}

// a wide turn, for when it has to go back: a few tiles to the side first, away
// from the player if it can, so that it comes out facing them
function turnAside(state: GameState, worm: Enemy): Point[] {
  const { tileX: x, tileY: y, dir } = worm;
  const { heard } = worm.worm!;
  const side = { x: Math.abs(WAY[dir].y), y: Math.abs(WAY[dir].x) };
  const away =
    heard && (x - heard.x) * side.x + (y - heard.y) * side.y < 0 ? -1 : 1;
  for (const length of [3, 2, 1])
    for (const sign of [away, -away]) {
      const path = Array.from({ length }, (_, i) => ({
        x: x + side.x * sign * (i + 1),
        y: y + side.y * sign * (i + 1),
      }));
      if (path.every((p) => isOpenSand(state, p.x, p.y, SWIM_ROOM)))
        return path;
    }
  return []; // a dead end: then it does go straight back
}

// moves in four directions only, keeps going until it has to turn and never
// turns straight back. Swims around whatever is in the way; without a way
// around it gives up its goal
function swim(state: GameState, worm: Enemy, to: Point, speed: number): void {
  const w = worm.worm!;
  const free = (x: number, y: number) => isOpenSand(state, x, y, SWIM_ROOM);
  const dx = to.x - worm.tileX,
    dy = to.y - worm.tileY;
  const along = WAY[worm.dir].x !== 0;
  const [ahead, aside] = along ? [dx, dy] : [dy, dx];
  const back = isBack(worm.dir, along ? dx : 0, along ? 0 : dy);
  const straight = aside === 0 || (!back && Math.abs(ahead) > 1);
  const sideways = straight === along;
  if (straight && back && !w.path.length) w.path = turnAside(state, worm);
  let { tileX: x, tileY: y } = worm;
  // something may have been built right on top of it: then it just moves on
  const stuck = !free(x, y);
  for (let i = 0; i < speed; i++) {
    if (!w.path.length) {
      const next = sideways
        ? { x: x + Math.sign(to.x - x), y }
        : { x, y: y + Math.sign(to.y - y) };
      if (stuck || free(next.x, next.y)) {
        ({ x, y } = next);
        continue;
      }
      if (i) break; // first up to it
      w.path = detour(state, worm, next, to);
      if (!w.path.length) {
        w.goal = null;
        return;
      }
    }
    // no corners within one move
    const [next] = w.path;
    if (next.x !== worm.tileX && next.y !== worm.tileY) break;
    ({ x, y } = next);
    w.path.shift();
    if (!w.path.length) break;
  }
  if (x === worm.tileX && y === worm.tileY) return;
  const { trail } = w;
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

// back under the sand it swims on right away, with its trail behind it
function endCharge(worm: Enemy, attack: WormAttack): void {
  const { x, y } = attack.charge!;
  const head = chargeAt(attack, attack.endsAt - attack.startsAt);
  worm.tileX = Math.round(head.x);
  worm.tileY = Math.round(head.y);
  worm.worm!.trail = Array.from({ length: TRAIL_LENGTH }, (_, i) => ({
    x: worm.tileX - x * 2 * (TRAIL_LENGTH - i),
    y: worm.tileY - y * 2 * (TRAIL_LENGTH - i),
  }));
  worm.worm!.attack = null;
}

function updateCharge(
  state: GameState,
  hud: HudRefs,
  worm: Enemy,
  now: number,
): void {
  const attack = worm.worm!.attack!;
  const { player, tick } = state;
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
  // a dead player is already back at the start
  if (!damagePlayer(state, hud, ENEMY_DEFS.sandworm.atkDamage, now))
    throwPlayer(state, attack);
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
    const at = { x: player.tileX, y: player.tileY };
    if (distance(at, attack) <= WORM_MOUTH.reach) {
      // whoever stands still is dragged in tick after tick
      const still = attack.feet !== null && distance(at, attack.feet) === 0;
      // the pull takes the place of the player's own step on that tick
      if (t > 0 && (still || t % WORM_MOUTH.every === 0))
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
  attack.feet = { x: player.tileX, y: player.tileY };
  if (tick < attack.endsAt) return;
  w.attack = null;
  w.trail = [];
  w.heard = null;
  w.deafUntil = Math.max(w.deafUntil, tick + WORM_REST_TICKS);
  w.goal = roamGoal();
}

// anywhere on the map
const roamGoal = (): Point =>
  onMap(Math.random() * MAP_W, Math.random() * MAP_H);

// swims to a random side of the player and attacks from there, if there's open
// sand everywhere it would come up
function hunt(state: GameState, worm: Enemy, heard: Point, now: number): void {
  const w = worm.worm!;
  w.sankAt ??= now;
  if (attackFrom(state, worm, heard, now)) return;
  // not where it already is: it never stops
  while (!w.goal || distance(w.goal, { x: worm.tileX, y: worm.tileY }) === 0) {
    const [min, max] =
      WORM_ATTACK_DISTANCE[isMouthNext(w) ? 'mouth' : 'charge'];
    const far = (Math.random() < 0.5 ? -1 : 1) * ((min + max) / 2);
    // next to the line it will charge along, on the side it comes from
    const off = (from: number, to: number) => to + (from < to ? -3 : 3);
    w.goal =
      Math.random() < 0.5
        ? onMap(heard.x + far, off(worm.tileY, heard.y))
        : onMap(off(worm.tileX, heard.x), heard.y + far);
  }
  swim(state, worm, w.goal, WORM_HUNT_SPEED);
}

const isMouthNext = (w: WormState) => w.round % 3 === 2;

// attacks when it's where it wants to be. Before it swims on, so that the
// charge starts right where its last move ended
function attackFrom(
  state: GameState,
  worm: Enemy,
  heard: Point,
  now: number,
): boolean {
  const w = worm.worm!;
  const at = { x: worm.tileX, y: worm.tileY };
  // the goal moves along with the player, so close is good enough
  const off = w.goal ? distance(at, w.goal) : Infinity;
  if (off > 1) return false;
  if (off === 0) w.goal = null;
  if (now - w.sankAt! < WORM_HIDE_TICKS * TICK_MS) return false;
  const mouth = isMouthNext(w);
  const [min, max] = WORM_ATTACK_DISTANCE[mouth ? 'mouth' : 'charge'];
  const dx = heard.x - at.x,
    dy = heard.y - at.y;
  const sideways = Math.abs(dx) > Math.abs(dy);
  const along = Math.max(Math.abs(dx), Math.abs(dy)),
    across = Math.min(Math.abs(dx), Math.abs(dy));
  // up to 5 aside: 3 is what it aims for, and a runner gets a bit ahead of it
  if (along < min || along > max || across > 5) return false;
  const way = sideways
    ? { x: Math.sign(dx), y: 0 }
    : { x: 0, y: Math.sign(dy) };
  if (!mouth) {
    // first in line with the player
    if (across > 1) {
      w.goal = sideways ? { x: at.x, y: heard.y } : { x: heard.x, y: at.y };
      return false;
    }
  }
  w.goal = null; // it attacks now, or else from another side
  if (!mouth && isBack(worm.dir, way.x, way.y)) return false;
  w.round++; // also when there's no room: the next attack may fit
  if (mouth) {
    if (!isOpenSand(state, heard.x, heard.y)) return false;
    // nobody sees it go the last bit
    worm.tileX = heard.x;
    worm.tileY = heard.y;
    startWormAttack(state, worm, null, now);
    return true;
  }
  const attack = { ...at, charge: way } as WormAttack;
  const reach = (t: number) => distance(at, chargeAt(attack, t));
  const up = Math.floor(reach(WORM_CHARGE.warn)),
    end = Math.ceil(reach(WORM_CHARGE.warn + WORM_CHARGE.run));
  for (let i = 0; i <= end; i++)
    if (
      !isOpenSand(
        state,
        at.x + way.x * i,
        at.y + way.y * i,
        i < up ? SWIM_ROOM : undefined,
      )
    )
      return false;
  worm.dir = dirBetween(0, 0, way.x, way.y);
  startWormAttack(state, worm, way, now);
  return true;
}

// its trail shows again, a new one from here on
function comeUp(w: WormState): void {
  w.sankAt = null;
  w.trail = [];
}

// switches on a thumper the player just put down
export function startThumper(
  state: GameState,
  hud: HudRefs,
  x: number,
  y: number,
): void {
  state.items.get(x + ',' + y)!.pounding = true;
  showToast(
    hud,
    !isOpenSand(state, x, y)
      ? 'No worm can come up here. A thumper needs open sand around it'
      : state.enemies.some((e) => e.worm)
        ? 'Thump... thump... A worm is on its way. Get away from here!'
        : 'Thump... thump... But there is no worm left to hear it',
  );
}

// the thumper that calls this worm: the nearest worm answers, however far it is
function callOf(state: GameState, worm: Enemy): Point | undefined {
  const from = (e: Enemy, p: Point) => distance({ x: e.tileX, y: e.tileY }, p);
  for (const item of state.items.values())
    if (
      item.pounding &&
      isOpenSand(state, item.x, item.y) &&
      !state.enemies.some((e) => e.worm && from(e, item) < from(worm, item))
    )
      return item;
}

// swims to the thumper, out of sight for the last bit, and opens its mouth there
function answer(state: GameState, worm: Enemy, at: Point, now: number): void {
  const w = worm.worm!;
  const ears = { x: worm.tileX, y: worm.tileY };
  const far = distance(ears, at);
  w.heard = null;
  if (far <= WORM_HUNT_SPEED) {
    worm.tileX = at.x;
    worm.tileY = at.y;
    return startWormAttack(state, worm, null, now);
  }
  if (far <= WORM_CALL_SINK_DISTANCE) w.sankAt ??= now;
  else if (w.sankAt !== null) comeUp(w);
  // when something is in the way it swims around for a bit, then tries again
  if (!w.goal || distance(ears, w.goal) === 0 || Math.random() < 1 / 8)
    w.goal = { x: at.x, y: at.y };
  swim(state, worm, w.goal, WORM_HUNT_SPEED);
  w.goal ??= roamGoal();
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
  const call = callOf(state, worm);
  if (
    !call &&
    stepped &&
    tick >= w.deafUntil &&
    state.map[feet.y]?.[feet.x] !== OASIS &&
    distance(ears, feet) <= (w.heard ? WORM_HUNT_RADIUS : WORM_HEAR_RADIUS) &&
    // one at a time: two of them at once leave no way out
    !state.enemies.some((other) => other !== worm && other.worm?.heard)
  ) {
    if (!w.heard) {
      showToast(hud, 'The sand rumbles... something heard you');
      w.goal = null;
      w.attacked = false;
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
  if (w.attack?.charge) {
    if (tick < w.attack.endsAt) return updateCharge(state, hud, worm, now);
    endCharge(worm, w.attack);
  }
  if (w.attack) return updateMouth(state, hud, worm, now, walkable);
  if (call) return answer(state, worm, call, now);

  const patience = w.attacked ? WORM_FORGET_TICKS : WORM_SEARCH_TICKS;
  if (w.heard && tick - w.heardAt > patience) {
    w.deafUntil = tick + WORM_LOST_TICKS;
    if (w.sankAt !== null) comeUp(w);
    w.heard = null;
    w.goal = null;
  }
  if (w.heard) return hunt(state, worm, w.heard, now);
  // now and then it goes out of sight, just to scare the player
  if (Math.random() < WORM_ROAM_SINK_CHANCE) {
    if (w.sankAt === null) w.sankAt = now;
    else if (now - w.sankAt >= WORM_HIDE_TICKS * TICK_MS) comeUp(w);
  }
  if (!w.goal || distance(ears, w.goal) === 0) w.goal = roamGoal();
  swim(state, worm, w.goal, 1);
}
