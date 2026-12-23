// Player action resolution: movement, picking up/placing obstacles and
// food, and attacking enemies. Raw key tracking (which keys are currently
// held) lives in input/player-input.ts.
import type {
  CarryType,
  Dir,
  FloorType,
  GameState,
  Hand,
  HudRefs,
  ItemType,
  Point,
} from '../types/types';
import {
  carryColor,
  carryColors,
  FLOOR_DEFS,
  FOOD_HEAL_AMOUNTS,
  OBSTACLE_DEFS,
  PLAYER_ATK_COOLDOWN_TICKS,
  PLAYER_ATK_DAMAGE,
  PLAYER_WATER_MOVE_TICKS,
  PLAYER_FIRE_REGEN_RADIUS,
  PLAYER_FIRE_REGEN_TICKS,
  PLAYER_REGEN_TICKS,
  PLAYER_REST_TICKS,
  POOP_WASTE_SHARE,
  TICK_MS,
  weaponRange,
  WEAPON_DEFS,
} from '../constants';
import {
  clearAttackTarget,
  floorAt,
  getHeld,
  isEnemyAt,
  leaveFootprint,
  occupantAt,
  openForItem,
  placeItemNear,
  setFloor,
  setHeld,
  setObstacle,
  setOccupant,
  spawnFloatingText,
  takeItem,
  terrainWalkable,
} from '../state/state';
import { OASIS } from '../worldgen/worldgen';
import { dirBetween, startStep } from '../entities/entities';
import {
  bfsToAdjacent,
  findPath,
  isAdjacent,
  type Walkable,
} from './pathfinding';
import {
  damageCactus,
  damageEnemy,
  damageTree,
  fireProjectile,
  spendAttackHp,
  spendMoveHp,
} from './combat';
import { tryCombine } from './combine';
import { dumpInCampfire } from './cooking';
import { dumpInFurnace, outcomeFor } from './smelting';
import { showToast, updateHud } from '../ui/hud';

// advances the player one tile onto open ground, spending move hp. Returns
// false if the tile is blocked, so callers can bail out of whatever path
// they were following.
export function tryPlayerStep(
  state: GameState,
  hud: HudRefs,
  nx: number,
  ny: number,
  dir: Dir,
  walkable: Walkable,
): boolean {
  const { player } = state;
  if (!walkable(nx, ny)) return false;
  const enteringWater = state.map[ny]?.[nx] === OASIS;
  // both the glide animation and the tick-gate below (nextMoveAt) use the
  // same water-slowed duration, so the extra time reads as one smooth slow
  // glide through the water rather than a normal-speed step followed by a
  // stall (moveDur alone controls only the visual lerp — see
  // updateActorAnimation in entities/entities.ts — so leaving it at TICK_MS
  // while nextMoveAt held the player back for longer was what produced the
  // stutter this replaces)
  player.moveDur = TICK_MS * (enteringWater ? PLAYER_WATER_MOVE_TICKS : 1);
  // recorded before startStep overwrites tileX/tileY, so the mark lands on
  // the tile being left rather than the one being walked onto (never
  // directly under the player). On water this same mark renders as a wake
  // instead of a sand darkening (see render.ts), so walking through the
  // oasis leaves a trailing stream of marks behind the player rather than
  // under or ahead of them.
  leaveFootprint(state, player.tileX, player.tileY);
  startStep(player, nx, ny, dir);
  spendMoveHp(state, hud);
  // gates when game.ts's simulateTick is allowed to issue the player's next
  // step (see Player.nextMoveAt in types.ts) — stepping onto water takes
  // PLAYER_WATER_MOVE_TICKS instead of the normal 1, so wading through the
  // oasis takes twice as long in real time without changing the underlying
  // tick rate
  player.nextMoveAt =
    state.tick + (enteringWater ? PLAYER_WATER_MOVE_TICKS : 1);
  return true;
}

// per-tick: heals a player who neither walks nor hits, after a short rest
export function regenHealth(state: GameState, hud: HudRefs): void {
  const { player, tick } = state;
  const rested = tick - Math.max(player.nextMoveAt, player.nextAttackAt);
  if (player.hp >= player.maxHp || rested < PLAYER_REST_TICKS) return;
  const warm = [...state.campfires.values()].some(
    ({ x, y }) =>
      Math.hypot(x - player.tileX, y - player.tileY) <=
      PLAYER_FIRE_REGEN_RADIUS,
  );
  if (rested % (warm ? PLAYER_FIRE_REGEN_TICKS : PLAYER_REGEN_TICKS)) return;
  player.hp = Math.min(player.maxHp, player.hp + 1);
  updateHud(state, hud);
}

// takes the next step of player.path, if one is due. The step is only shifted
// off once it's actually taken, so a tick still on cooldown (see
// Player.nextMoveAt) leaves the path untouched; a blocked step drops the path.
export function stepAlongPath(
  state: GameState,
  hud: HudRefs,
  walkable: Walkable,
): void {
  const { player } = state;
  if (!player.path.length || state.tick < player.nextMoveAt) return;
  const next = player.path[0];
  const dir = dirBetween(player.tileX, player.tileY, next.x, next.y);
  if (tryPlayerStep(state, hud, next.x, next.y, dir, walkable))
    player.path.shift();
  else player.path = [];
}

export function tryMove(
  state: GameState,
  hud: HudRefs,
  dir: Dir,
  walkable: Walkable,
): void {
  let dx = 0,
    dy = 0;
  if (dir === 'up') dy = -1;
  else if (dir === 'down') dy = 1;
  else if (dir === 'left') dx = -1;
  else if (dir === 'right') dx = 1;
  const { player } = state;
  tryPlayerStep(
    state,
    hud,
    player.tileX + dx,
    player.tileY + dy,
    dir,
    walkable,
  );
}

// consumes the held item, if it's usable (heals). Triggered by the "Use
// item" button, which is only shown while something is held. When most of
// the healing goes to waste because hp is (nearly) full (see
// POOP_WASTE_SHARE in constants.ts), the player also drops a poop item at their feet (see placeItemNear), which combines
// with dirt to make more soil (see RECIPES in systems/combine.ts). Anything else held just declines with a toast,
// since it's not food (see FOOD_HEAL_AMOUNTS in constants.ts).
export function useHeldItem(state: GameState, hud: HudRefs, hand: Hand): void {
  const { player } = state;
  const held = getHeld(player, hand);
  if (!held) return;
  const healAmount = FOOD_HEAL_AMOUNTS[held as ItemType];
  if (healAmount === undefined) {
    showToast(hud, "You can't use that");
    return;
  }
  setHeld(player, hand, null);
  const healed = Math.min(healAmount, player.maxHp - player.hp);
  const poops = healAmount - healed >= healAmount * POOP_WASTE_SHARE;
  player.hp += healed;
  if (poops) placeItemNear(state, player.tileX, player.tileY, 'poop');
  // one text, since two at once would overlap; hp can be a half
  const text = [healed > 0 && '+' + Math.ceil(healed), poops && 'poop'];
  spawnFloatingText(
    state,
    player,
    text.filter(Boolean).join(' '),
    healed > 0 ? '#7fd47f' : carryColor('poop'),
  );
  updateHud(state, hud);
}

export function computeClickPath(
  state: GameState,
  x: number,
  y: number,
  walkable: Walkable,
): Point[] {
  const { player } = state;
  return findPath(player.tileX, player.tileY, x, y, walkable);
}

export function doPickup(
  state: GameState,
  hud: HudRefs,
  x: number,
  y: number,
  hand: Hand,
): void {
  const { player } = state;
  const key = x + ',' + y;

  // a loose item (e.g. a berry a bush grew) sits on top of the obstacle
  // layer, so it takes priority: picking up harvests the item and leaves
  // whatever produced it (a berryBush) behind
  const item = state.items.get(key);
  if (item) {
    takeItem(state, x, y);
    setHeld(player, hand, item.type);
    spawnFloatingText(
      state,
      player,
      'picked up ' + item.type,
      carryColor(item.type),
    );
    updateHud(state, hud);
    return;
  }

  // an item mid-smelt/mid-melt on a furnace can be reclaimed as-is any
  // time before its timer fires, canceling the job
  const job = state.smelters.get(key);
  if (job) {
    state.smelters.delete(key);
    setHeld(player, hand, job.item);
    spawnFloatingText(
      state,
      player,
      'picked up ' + job.item,
      carryColor(job.item),
    );
    updateHud(state, hud);
    return;
  }

  // same cancel-in-progress-job pickup as the furnace above, for a campfire
  const campfireJob = state.campfireJobs.get(key);
  if (campfireJob) {
    state.campfireJobs.delete(key);
    setHeld(player, hand, campfireJob.item);
    spawnFloatingText(
      state,
      player,
      'picked up ' + campfireJob.item,
      carryColor(campfireJob.item),
    );
    updateHud(state, hud);
    return;
  }

  // an obstacle here — pickable or not — is the topmost thing at this
  // cell, so it's the end of the line either way: a non-pickable obstacle
  // (e.g. a tree) blocks reaching the floor underneath it, same as a
  // pickable one leaving the floor exposed only once it's actually removed
  const obstacle = state.obstacles.get(key);
  if (obstacle) {
    if (OBSTACLE_DEFS[obstacle].pickable) {
      setObstacle(state, x, y, null);
      setHeld(player, hand, obstacle);
      spawnFloatingText(
        state,
        player,
        'picked up ' + obstacle,
        carryColor(obstacle),
      );
      updateHud(state, hud);
    }
    return;
  }

  const floor = floorAt(state, x, y);
  if (floor && FLOOR_DEFS[floor].pickable) {
    setFloor(state, x, y, null);
    setHeld(player, hand, floor);
    spawnFloatingText(state, player, 'picked up ' + floor, carryColor(floor));
    updateHud(state, hud);
  }
}

export function doPlace(
  state: GameState,
  hud: HudRefs,
  x: number,
  y: number,
  hand: Hand,
): void {
  const { player } = state;
  const held = getHeld(player, hand);
  if (!terrainWalkable(state, x, y) || isEnemyAt(state, x, y) || !held) return;
  const key = x + ',' + y;

  // a held floor tile is placed onto the floor layer, not the
  // obstacle/item layers — checked first since 'dirt'/'soil' aren't keys in
  // OBSTACLE_DEFS, and falling through to the generic item-drop branch
  // below would wrongly stash it in state.items as a fake ItemType. The one
  // exception is a matching combine target already sitting here as a loose
  // item (dirt + poop -> soil, see RECIPES in systems/combine.ts) — checked
  // first so that recipe can fire; an obstacle occupying the cell doesn't
  // block floor placement either way, since floor/obstacle are independent
  // layers.
  if (held in FLOOR_DEFS) {
    const targetItem = state.items.get(key);
    if (targetItem) {
      const resultType = tryCombine(held, targetItem.type);
      if (resultType !== null) {
        setOccupant(state, x, y, resultType);
        spawnFloatingText(
          state,
          player,
          'combined into ' + resultType,
          carryColor(resultType),
        );
        setHeld(player, hand, null);
        updateHud(state, hud);
        return;
      }
    }
    if (floorAt(state, x, y)) return; // already has a floor tile, stays in hand
    setFloor(state, x, y, held as FloorType);
    spawnFloatingText(state, player, 'placed ' + held, carryColor(held));
    setHeld(player, hand, null);
    updateHud(state, hud);
    return;
  }

  // furnace/campfire both allow an item to drop straight onto them without
  // needing an empty cell or a combine recipe — the dump is consumed, what's
  // left depends on the item (see systems/smelting.ts, systems/cooking.ts).
  // A campfire additionally accepts a held obstacle (wood — see
  // BURNS_TO_COAL in cooking.ts), so it's checked before the item-only
  // furnace/plain-drop cases below. Anything else held that reaches here
  // (an item not dumped anywhere) just sits as a plain loose item.
  if (openForItem(state, x, y)) {
    const targetObstacle = state.obstacles.get(key);
    if (targetObstacle === 'campfire') {
      const outcome = dumpInCampfire(state, x, y, held);
      const text =
        outcome === 'cooking'
          ? 'cooking ' + held
          : outcome === 'burning'
            ? 'burning ' + held
            : 'burning up ' + held;
      spawnFloatingText(
        state,
        player,
        text,
        outcome === 'destroyed' ? '#ff6b35' : carryColors(held).primary,
      );
      setHeld(player, hand, null);
      updateHud(state, hud);
      return;
    }
    if (!(held in OBSTACLE_DEFS)) {
      const item = held as ItemType;
      if (targetObstacle === 'furnace') {
        const outcome = dumpInFurnace(state, x, y, item);
        const text =
          outcome === 'smelting'
            ? 'smelting ' + item
            : outcome === 'survived'
              ? 'placed ' + item
              : 'melting ' + item;
        spawnFloatingText(
          state,
          player,
          text,
          outcome === 'destroyed' ? '#ff6b35' : carryColor(item),
        );
      } else {
        state.items.set(key, { x, y, type: item });
        spawnFloatingText(state, player, 'placed ' + item, '#ecdfc4');
      }
      setHeld(player, hand, null);
      updateHud(state, hud);
      return;
    }
    // held is an obstacle (e.g. wood) but the target isn't a campfire — not
    // a valid dump, falls through to the combine/occupancy tail below
  }

  const target = occupantAt(state, x, y);

  if (target === null) {
    setOccupant(state, x, y, held);
    spawnFloatingText(state, player, 'placed ' + held, '#ecdfc4');
    setHeld(player, hand, null);
    updateHud(state, hud);
    return;
  }

  const resultType = tryCombine(held, target);
  if (resultType === null) return; // occupied, no matching recipe: stays in hand

  setOccupant(state, x, y, resultType);
  spawnFloatingText(
    state,
    player,
    'combined into ' + resultType,
    carryColor(resultType),
  );
  setHeld(player, hand, null);
  updateHud(state, hud);
}

// Sets pendingAction unconditionally, even when already adjacent — the
// player-actions.ts one-tile-per-decision convention (see attemptPlayerAttack,
// tryPlayerStep) means the actual pickup only resolves once game.ts's
// simulateTick sees the pendingAction on a tick, not synchronously here.
export function trySelectPickup(
  state: GameState,
  x: number,
  y: number,
  walkable: (x: number, y: number) => boolean,
  hand: Hand,
): void {
  const { player } = state;
  clearAttackTarget(player);
  if (isAdjacent(player.tileX, player.tileY, x, y)) {
    player.pendingAction = { type: 'pickup', x, y, hand };
    player.path = [];
    return;
  }
  const path = bfsToAdjacent(player.tileX, player.tileY, x, y, walkable);
  if (path.length) {
    player.pendingAction = { type: 'pickup', x, y, hand };
    player.path = path;
  }
}

// same deferred-resolution note as trySelectPickup above
// a weapon only goes down where the player stands, or into a furnace that
// makes something of it: a click that just misses an enemy must not drop it
export function canPutDown(
  state: GameState,
  held: CarryType,
  x: number,
  y: number,
): boolean {
  if (!(held in WEAPON_DEFS)) return true;
  if (state.obstacles.get(x + ',' + y) === 'furnace')
    return outcomeFor(held as ItemType) === 'smelting';
  return x === state.player.tileX && y === state.player.tileY;
}

export function tryPlaceAt(
  state: GameState,
  x: number,
  y: number,
  walkable: (x: number, y: number) => boolean,
  hand: Hand,
): void {
  const { player } = state;
  const held = getHeld(player, hand);
  if (!terrainWalkable(state, x, y) || !held) return;
  // furnace/campfire-dump bypass — occupantAt reports a bare allowItem
  // obstacle (furnace, campfire) as occupied even with nothing dumped in it
  // yet, which would otherwise wrongly block a drop there via the
  // tryCombine check below. A campfire additionally accepts a held obstacle
  // (wood), not just an item, so it gets its own unconditional check rather
  // than reusing dropsOnItem's `!(held in OBSTACLE_DEFS)` guard (see doPlace).
  const dropsOnCampfire =
    state.obstacles.get(x + ',' + y) === 'campfire' && openForItem(state, x, y);
  const dropsOnItem = !(held in OBSTACLE_DEFS) && openForItem(state, x, y);
  if (!dropsOnCampfire && !dropsOnItem) {
    const target = occupantAt(state, x, y);
    if (target !== null && tryCombine(held, target) === null) return;
  }
  clearAttackTarget(player);
  if (isAdjacent(player.tileX, player.tileY, x, y)) {
    player.pendingAction = { type: 'place', x, y, hand };
    player.path = [];
    return;
  }
  const path = bfsToAdjacent(player.tileX, player.tileY, x, y, walkable);
  if (path.length) {
    player.pendingAction = { type: 'place', x, y, hand };
    player.path = path;
  }
}

// ---- attack a targeted enemy or tree ----
export function attemptPlayerAttack(
  state: GameState,
  hud: HudRefs,
  now: number,
): void {
  const { player } = state;
  const t = player.attackTarget;
  if (!t || t.hp <= 0) return;
  // which hand initiated this attack — set alongside attackTarget by
  // setAttackTarget (state/state.ts) when the player clicked the target;
  // defaults to 'left' as a defensive fallback, though attackHand should
  // always be non-null whenever attackTarget is
  const hand = player.attackHand ?? 'left';
  const held = getHeld(player, hand);
  // a weapon in-hand (see WEAPON_DEFS in constants.ts) overrides the
  // unarmed damage/cooldown; anything else held (or nothing) attacks unarmed
  const weapon = held ? WEAPON_DEFS[held as ItemType] : undefined;
  const damage = weapon?.damage ?? PLAYER_ATK_DAMAGE;
  const cooldownTicks = weapon?.cooldownTicks ?? PLAYER_ATK_COOLDOWN_TICKS;
  // gated against state.tick, not `now`, so cadence is exact regardless of
  // frame timing — see PLAYER_ATK_COOLDOWN_TICKS's comment in constants.ts
  if (state.tick < player.nextAttackAt) return;
  player.nextAttackAt = state.tick + cooldownTicks;
  // a ranged weapon (WEAPON_DEFS' optional `range`, > 1) fires a
  // delayed-hit projectile instead of applying damage instantly — see
  // fireProjectile's comment in combat.ts. game.ts's attack-chase loop
  // already confirmed the target is in range (and, for range > 1, in line
  // of sight) before calling this, so no geometry check is needed here.
  if (weaponRange(held) > 1) {
    fireProjectile(state, player, t, damage, now);
  } else if (t.kind === 'enemy') {
    damageEnemy(state, hud, t, damage, now);
  } else if (t.kind === 'tree') {
    damageTree(state, hud, t, damage, now);
  } else {
    damageCactus(state, hud, t, damage, now);
  }
  spendAttackHp(state, hud);
}
