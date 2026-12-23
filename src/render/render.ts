// The main canvas draw loop plus the world-map overview panel. Reads
// GameState and draws it using the low-level primitives in rendering.ts —
// no game logic lives here, only presentation.
import type {
  Cactus,
  CarryType,
  Dir,
  Enemy,
  GameState,
  Hand,
  Point,
  Tree,
} from '../types/types';
import {
  carryColor,
  carryColors,
  ENEMY_DEFS,
  GUARDIAN_JUMP_HEIGHT,
  FOOTPRINT_FADE_MS,
  FOOTPRINT_MAX_ALPHA,
  ITEM_DEFS,
  MAP_H,
  MAP_W,
  PLAYER_COLOR,
  PLAYER_EDGE,
  PLAYER_INSET,
  TILE,
  TREE_CANOPY_COLORS,
  WAKE_FADE_MS,
  WAKE_MAX_ALPHA,
  WORLD_TILE,
  WORM_THICKNESS,
} from '../constants';
import { getClampedCamX, getClampedCamY } from './camera';
import {
  enemyAtClick,
  floorAt,
  getHeld,
  isDormant,
  isUnderSand,
  obstacleAt,
} from '../state/state';
import { patchGroundAtlasTile, patchWorldMapAtlasTile } from './ground-atlas';
import {
  COLORS,
  drawBowIcon,
  drawCampfireGlow,
  drawFurnaceGlow,
  drawHpBar,
  drawItemIcon,
  drawThumperIcon,
  drawProjectile,
  drawSquareEntity,
  drawStepDarken,
  drawSwordIcon,
  drawTreeCanopy,
  drawWake,
} from './rendering';
import {
  bayer,
  drawActor,
  drawHeld,
  drawSprite,
  drawWater,
  itemMapSlot,
  onLitSand,
  palette,
  snap,
  type Fire,
} from './pixel-art';
import type { SpriteName } from './sprites';
import { drawWormBody, drawWormGround, drawWormWarning } from './worm-art';
import { DIRT, OASIS } from '../worldgen/worldgen';

// per-tile pseudo-random phase so several furnaces/campfires don't flicker
// in lockstep with each other
function firePhase(x: number, y: number): number {
  return (x * 12.9898 + y * 78.233) % (Math.PI * 2);
}

const PLAYER_VIEW: Record<Dir, SpriteName> = {
  up: 'playerBack',
  down: 'player',
  left: 'playerSide', // mirrored by drawActor
  right: 'playerSide',
};

const JERBOA_VIEW: Record<Dir, SpriteName> = {
  up: 'jerboaBack',
  down: 'jerboaFront',
  left: 'jerboa', // mirrored by drawActor
  right: 'jerboa',
};

// alternates between a fire's two flame pictures
const flick = (now: number, phase: number) =>
  Math.floor(now / 180 + phase) % 2 === 0;

function* fires(state: GameState): Generator<Point> {
  yield* state.furnaces.values();
  yield* state.campfires.values();
}

const THUMP_MS = 1000; // between two knocks of a thumper
const WATER_STEP_MS = 600; // how often a shrinking ripple loses a pixel
// in water, players and animals stand WATER_DEPTH px lower, and everything
// below WATERLINE (px from the top of their tile) is hidden
const WATER_DEPTH = 3;
const WATERLINE = 13;
const NIGHT_COLOR = 'rgba(3,4,12,0.95)';
const LIGHT_STEPS = 4; // brightness steps that the dither mixes
const lights = new Map<string, HTMLCanvasElement>();

// a round light whose opacity is the share of darkness it removes. It fades
// by dithering; (left,top) is its corner in the world, so that the dots stay
// put on the ground while the light moves
function lightCanvas(
  radius: number,
  strength: number,
  left: number,
  top: number,
): HTMLCanvasElement {
  const dx = left & 3,
    dy = top & 3; // the dither pattern repeats every 4px
  const key = `${radius} ${strength} ${dx},${dy}`;
  let canvas = lights.get(key);
  if (canvas) return canvas;
  const size = radius * 2;
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const far = Math.hypot(x + 0.5 - radius, y + 0.5 - radius) / radius;
      const near = Math.min(1, Math.max(0, (1 - far) / 0.6));
      const share = near * near * (3 - 2 * near) * strength;
      const step = Math.floor(share * LIGHT_STEPS + bayer(x + dx, y + dy));
      image.data[(y * size + x) * 4 + 3] = (step / LIGHT_STEPS) * 255;
    }
  ctx.putImageData(image, 0, 0);
  lights.set(key, canvas);
  return canvas;
}

let nightCanvas: HTMLCanvasElement | null = null;

// night: almost black, except around fires. The player only gets enough light
// to see the tiles next to them. Without lighting it's an even, much lighter dark.
function drawDarkness(state: GameState, camX: number, camY: number): void {
  const { ctx, display } = state.refs;
  const viewW = state.VP_W * TILE,
    viewH = state.VP_H * TILE;
  if (!display.lighting) {
    ctx.fillStyle = 'rgba(8,10,28,0.45)';
    ctx.fillRect(0, 0, viewW, viewH);
    return;
  }
  nightCanvas ??= document.createElement('canvas');
  // setting the size also clears it
  // in whole art pixels, so its dots stay the size of the art's
  nightCanvas.width = viewW + 1;
  nightCanvas.height = viewH + 1;
  const nightX = Math.floor(camX),
    nightY = Math.floor(camY);
  const night = nightCanvas.getContext('2d')!;
  night.fillStyle = NIGHT_COLOR;
  night.fillRect(0, 0, viewW + 1, viewH + 1);
  night.globalCompositeOperation = 'destination-out';
  const light = (px: number, py: number, tiles: number, strength: number) => {
    const radius = tiles * TILE;
    const left = Math.round(px + TILE / 2 - radius),
      top = Math.round(py + TILE / 2 - radius);
    night.drawImage(
      lightCanvas(radius, strength, left, top),
      left - nightX,
      top - nightY,
    );
  };
  // a whole number of LIGHT_STEPS, so there are no dither dots on the player
  light(state.player.px, state.player.py, 2.5, 2 / LIGHT_STEPS);
  for (const { x, y } of state.campfires.values())
    light(x * TILE, y * TILE, 7.5, 1);
  for (const { x, y } of state.furnaces.values())
    light(x * TILE, y * TILE, 5.5, 1);
  ctx.drawImage(nightCanvas, nightX - camX, nightY - camY);
}

export function renderWorldMap(state: GameState): void {
  const { worldCanvas, worldCtx, worldAtlas } = state.refs;
  // same sand color as the main canvas background (COLORS[DIRT] in
  // rendering.ts) — this fill only shows through at the atlas's own edges,
  // since patchWorldMapAtlasTile already paints every open-ground cell the
  // same color
  const { display } = state.refs;
  const slots = palette(display);
  worldCtx.fillStyle = display.pixelArt ? slots.s : COLORS[DIRT][0];
  worldCtx.fillRect(0, 0, worldCanvas.width, worldCanvas.height);
  worldCtx.drawImage(worldAtlas, 0, 0);
  const drawMarker = (x: number, y: number, color: string) => {
    if (display.pixelArt) {
      // few colors to go around, so markers get an outline to stand out
      worldCtx.fillStyle = slots[0];
      worldCtx.fillRect(
        x * WORLD_TILE - 2,
        y * WORLD_TILE - 2,
        WORLD_TILE + 4,
        WORLD_TILE + 4,
      );
    }
    worldCtx.fillStyle = color;
    worldCtx.fillRect(
      x * WORLD_TILE - 1,
      y * WORLD_TILE - 1,
      WORLD_TILE + 2,
      WORLD_TILE + 2,
    );
  };
  for (const item of state.items.values()) {
    worldCtx.fillStyle = display.pixelArt
      ? slots[itemMapSlot(item.type)]
      : ITEM_DEFS[item.type].colors.primary;
    worldCtx.fillRect(
      item.x * WORLD_TILE,
      item.y * WORLD_TILE,
      WORLD_TILE,
      WORLD_TILE,
    );
  }
  for (const en of state.enemies) {
    if (en.hp <= 0 || isDormant(en)) continue;
    drawMarker(
      en.tileX,
      en.tileY,
      display.pixelArt ? slots.e : ENEMY_DEFS[en.type].colors.primary,
    );
  }
  drawMarker(
    state.player.tileX,
    state.player.tileY,
    display.pixelArt ? slots[5] : PLAYER_COLOR,
  );
}

// repaints the ground where a guardian fell asleep as a rock or broke loose
function updateDisguises(state: GameState) {
  const { refs, map, floor, obstacles, enemies } = state;
  const before = refs.disguised;
  refs.disguised = new Set(
    enemies
      // still part of the boulder while it cracks open
      .filter((e) => isDormant(e) || state.tick < e.wakesAt)
      .map((e) => e.tileX + ',' + e.tileY),
  );
  for (const key of new Set([...before, ...refs.disguised])) {
    if (before.has(key) && refs.disguised.has(key)) continue;
    const [x, y] = key.split(',').map(Number);
    patchGroundAtlasTile(refs, map, floor, obstacles, x, y);
    patchWorldMapAtlasTile(refs, map, floor, x, y, obstacles.get(key));
  }
}

export function render(state: GameState, now: number): void {
  updateDisguises(state);
  const { ctx, display } = state.refs;
  const viewW = state.VP_W * TILE,
    viewH = state.VP_H * TILE;
  const { pixelArt } = display;
  const slots = palette(display);
  const { player } = state;
  const camX = getClampedCamX(state),
    camY = getClampedCamY(state);
  ctx.drawImage(
    state.refs.groundAtlas,
    camX,
    camY,
    viewW,
    viewH,
    0,
    0,
    viewW,
    viewH,
  );

  // near these, the pixel art shows things in their day colors at night
  const lit: Fire[] = [];
  for (const { x, y } of state.furnaces.values())
    lit.push({ type: 'furnace', x: x * TILE - camX, y: y * TILE - camY });
  for (const { x, y } of state.campfires.values())
    lit.push({ type: 'campfire', x: x * TILE - camX, y: y * TILE - camY });

  // barely moving water; anything standing in it but reeds hides it anyway
  const step = Math.floor(now / WATER_STEP_MS);
  for (let y = Math.floor(camY / TILE); y * TILE < camY + viewH; y++)
    for (let x = Math.floor(camX / TILE); x * TILE < camX + viewW; x++) {
      if (state.map[y]?.[x] !== OASIS || floorAt(state, x, y)) continue;
      const obstacle = obstacleAt(state, x, y);
      if (obstacle && obstacle !== 'reed') continue;
      const sx = x * TILE - camX,
        sy = y * TILE - camY;
      if (pixelArt) {
        const drawn = drawWater(
          ctx,
          display,
          state.map,
          x,
          y,
          sx,
          sy,
          step,
          lit,
        );
        if (drawn && obstacle) drawSprite(ctx, display, 'reed', sx, sy, lit);
      } else if (!obstacle && (x + y * 2) % 3 === 0) {
        // one still line on every third tile, slowly fading in and out
        const spot = x * 7 + y * 5;
        const alpha = 0.15 + 0.12 * Math.sin(now / 2000 + spot);
        ctx.fillStyle = `rgba(255,255,255,${alpha})`;
        ctx.fillRect(sx + (spot % 10), sy + (spot % 13) + 1, 6, 1);
      }
    }

  // the pixel art bakes firelight into the ground itself (see pixel-art.ts)
  if (display.lighting && !pixelArt)
    for (const fire of fires(state)) {
      const x = (fire.x + 0.5) * TILE - camX,
        y = (fire.y + 0.5) * TILE - camY;
      const r = TILE * 3.5;
      const glow = ctx.createRadialGradient(x, y, 0, x, y, r);
      glow.addColorStop(0, 'rgba(255,150,60,0.55)');
      glow.addColorStop(1, 'rgba(255,150,60,0)');
      ctx.fillStyle = glow;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }

  // the furnace body is baked into the atlas above as plain stone; only
  // its firebox glow is redrawn each frame here so it can flicker
  for (const furnace of state.furnaces.values()) {
    const sx = furnace.x * TILE - camX,
      sy = furnace.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    const phase = firePhase(furnace.x, furnace.y);
    if (pixelArt)
      drawSprite(ctx, display, 'furnace', sx, sy, lit, {
        flicker: flick(now, phase),
      });
    else drawFurnaceGlow(ctx, TILE, sx, sy, now, phase);
  }

  // campfire counterpart of the furnace glow loop above — same baked-as-
  // stone body, its own dimmer/smaller per-frame glow (see drawCampfireGlow)
  for (const campfire of state.campfires.values()) {
    const sx = campfire.x * TILE - camX,
      sy = campfire.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    const phase = firePhase(campfire.x, campfire.y);
    if (pixelArt)
      drawSprite(ctx, display, 'campfire', sx, sy, lit, {
        flicker: flick(now, phase),
      });
    else drawCampfireGlow(ctx, TILE, sx, sy, now, phase);
  }

  // cactus body/fruit are baked into the ground atlas above (see
  // drawCactusBody in rendering.ts) since, unlike a tree's canopy, a cactus
  // never extends past its own tile — no y-sorting against the player is
  // needed, so only the on-hit flash and hp bar are redrawn per frame here
  for (const cactus of state.cacti.values()) {
    const sx = cactus.px - camX,
      sy = cactus.py - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    if (cactus.flashUntil && now < cactus.flashUntil) {
      if (pixelArt)
        drawSprite(ctx, display, 'cactus', sx, sy, lit, { flash: true });
      else {
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.fillRect(sx + 2, sy + 2, TILE - 4, TILE - 4);
      }
    }
    if (cactus.hp < cactus.maxHp)
      drawHpBar(ctx, TILE, sx, sy, cactus.hp / cactus.maxHp);
  }

  // player's trail: fades out over FOOTPRINT_FADE_MS (sand) or the shorter
  // WAKE_FADE_MS (water — see below). Expired marks are pruned in this same
  // pass (iterating backwards so splice is safe), same convention as the
  // floatingTexts cleanup further down. A mark left on the oasis's water
  // (state.map, not state.obstacles — see OASIS in worldgen.ts) draws as a pale
  // wake instead of a sand darkening, so walking through the water leaves a
  // trailing stream behind the player.
  for (let i = state.footprints.length - 1; i >= 0; i--) {
    const fp = state.footprints[i];
    const isWater = state.map[fp.y]?.[fp.x] === OASIS;
    const fadeMs = isWater ? WAKE_FADE_MS : FOOTPRINT_FADE_MS;
    const age = now - fp.born;
    if (age > fadeMs) {
      state.footprints.splice(i, 1);
      continue;
    }
    const sx = fp.x * TILE - camX,
      sy = fp.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    const alpha = 1 - age / fadeMs;
    if (pixelArt) {
      ctx.globalAlpha = alpha;
      const { night, lighting } = display;
      const bright = night && lighting && onLitSand(lit, sx, sy);
      ctx.fillStyle = (bright ? palette({ ...display, night: false }) : slots)[
        isWater ? '5' : 'S'
      ];
      if (isWater) ctx.fillRect(sx + 3, sy + 8, 10, 1);
      else {
        ctx.fillRect(sx + 4, sy + 5, 3, 2);
        ctx.fillRect(sx + 9, sy + 10, 3, 2);
      }
      ctx.globalAlpha = 1;
    } else if (isWater) {
      drawWake(ctx, TILE, sx, sy, WAKE_MAX_ALPHA * alpha);
    } else {
      drawStepDarken(ctx, TILE, sx, sy, FOOTPRINT_MAX_ALPHA * alpha);
    }
  }

  for (const step of player.path) {
    const cx = step.x * TILE + TILE / 2 - camX,
      cy = step.y * TILE + TILE / 2 - camY;
    ctx.fillStyle = 'rgba(236,223,196,0.7)';
    ctx.beginPath();
    ctx.arc(cx, cy, 1.5, 0, Math.PI * 2);
    ctx.fill();
  }

  // a furnace job mid-timer renders exactly like the item it started
  // from, so the cell reads as "still that item, just working" until it
  // resolves into whatever's left (see systems/smelting.ts)
  for (const smelter of state.smelters.values()) {
    const sx = smelter.x * TILE - camX,
      sy = smelter.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    // lifted, so the fire underneath stays visible
    if (pixelArt) drawSprite(ctx, display, smelter.item, sx, sy - 7, lit);
    else
      drawItemIcon(
        ctx,
        TILE,
        sx,
        sy,
        smelter.item,
        ITEM_DEFS[smelter.item].colors,
      );
  }

  // campfire counterpart of the smelter loop above — a job's `item` can be
  // an obstacle (wood), not just an ItemType, so colors come from
  // carryColors rather than ITEM_DEFS directly
  for (const campfireJob of state.campfireJobs.values()) {
    const sx = campfireJob.x * TILE - camX,
      sy = campfireJob.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    if (pixelArt)
      drawSprite(ctx, display, campfireJob.item as SpriteName, sx, sy - 7, lit);
    else
      drawItemIcon(
        ctx,
        TILE,
        sx,
        sy,
        campfireJob.item,
        carryColors(campfireJob.item),
      );
  }

  for (const worm of state.enemies) {
    if (!worm.worm) continue;
    drawWormGround(ctx, state, worm, camX, camY, now, lit);
    for (const { type, x, y, from, until } of worm.worm.attack?.caught ?? []) {
      const t = (now - from) / (until - from);
      if (t >= 1) continue;
      const { x: toX, y: toY } = worm.worm.attack!;
      const at = (a: number, b: number) => (a + (b - a) * t * t) * TILE;
      const sx = at(x, toX) - camX,
        sy = at(y, toY) - camY;
      if (pixelArt) drawSprite(ctx, display, type as SpriteName, sx, sy, lit);
      else {
        ctx.fillStyle =
          type === 'jerboa'
            ? ENEMY_DEFS.jerboa.colors.primary
            : carryColor(type);
        ctx.fillRect(sx + 4, sy + 4, TILE - 8, TILE - 8);
      }
    }
  }

  for (const item of state.items.values()) {
    const sx = item.x * TILE - camX,
      sy = item.y * TILE - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    if (item.pounding) {
      const beat = (now / THUMP_MS + firePhase(item.x, item.y)) % 1;
      // up slowly, down at once, and then the sand jumps up around it
      const lift =
        beat < 0.2 ? 0 : Math.round(4 * Math.min(1, (beat - 0.2) / 0.5));
      if (beat < 0.45) {
        const r = 7 + beat * 22;
        // sand by a fire keeps its day color
        const bright =
          display.night && display.lighting && onLitSand(lit, sx, sy);
        ctx.fillStyle = !pixelArt
          ? 'rgba(90,60,30,0.45)'
          : (bright ? palette({ ...display, night: false }) : slots)['S'];
        for (let i = 0; i < 20; i++) {
          if (beat > 0.25 && i % 2) continue; // it thins out
          const angle = (i / 20) * Math.PI * 2;
          ctx.fillRect(
            Math.round(item.x * TILE + 8 + r * Math.cos(angle)) - camX,
            Math.round(item.y * TILE + 13 + r * 0.6 * Math.sin(angle)) - camY,
            beat < 0.25 ? 2 : 1,
            1,
          );
        }
      }
      if (pixelArt) {
        drawSprite(ctx, display, 'thumperPole', sx, sy - lift, lit);
        drawSprite(ctx, display, 'thumperFrame', sx, sy, lit);
      } else drawThumperIcon(ctx, sx, sy, ITEM_DEFS.thumper.colors, lift);
    } else if (pixelArt) drawSprite(ctx, display, item.type, sx, sy, lit);
    else
      drawItemIcon(ctx, TILE, sx, sy, item.type, ITEM_DEFS[item.type].colors);
  }

  // in-flight ranged shots: lerp between fire-time and land-time positions
  // by wall-clock progress, same interpolation idea as
  // entities.ts's updateActorAnimation
  for (const p of state.projectiles) {
    const frac = Math.min(
      1,
      Math.max(0, (now - p.spawnAt) / (p.landAt - p.spawnAt)),
    );
    const wx = p.fromPx + (p.toPx - p.fromPx) * frac,
      wy = p.fromPy + (p.toPy - p.fromPy) * frac;
    const sx = wx - camX,
      sy = wy - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    drawProjectile(
      ctx,
      sx,
      sy,
      pixelArt ? slots[5] : ITEM_DEFS.bow.colors.primary,
    );
  }

  // layering: enemies, the player, and every tree's canopy are drawn in one
  // y-sorted pass instead of a fixed enemies-then-player order, so a tree's
  // canopy (drawn one tile north of its trunk, no data-layer presence of
  // its own — see state.trees) correctly appears behind an actor standing
  // above it and in front of one standing at/below it; enemy-vs-player
  // ordering is sorted the same way as a natural side effect.
  const layered: { y: number; draw: () => void; wading?: Point }[] = [];
  const inWater = ({ px, py }: { px: number; py: number }) => {
    const x = Math.round(px / TILE),
      y = Math.round(py / TILE);
    return state.map[y]?.[x] === OASIS && !floorAt(state, x, y);
  };

  // how high an enemy is above the ground: a small hop per step (see
  // ENEMY_DEFS.hopHeight), or the big jump of a guardian bursting out.
  // Cosmetic only, no effect on its tile or timing
  const hop = (enemy: Enemy) => {
    if (!enemy.moving) return 0;
    const height =
      state.tick === enemy.wakesAt
        ? GUARDIAN_JUMP_HEIGHT
        : ENEMY_DEFS[enemy.type].hopHeight;
    const t = Math.min(1, (now - enemy.moveStart) / enemy.moveDur);
    return Math.sin(t * Math.PI) * height;
  };

  for (const enemy of state.enemies) {
    if (isDormant(enemy)) continue; // part of the ground
    if (enemy.worm) {
      // the open mouth is drawn with the ground
      if (enemy.worm.attack?.charge)
        layered.push({
          y: enemy.py,
          draw: () => drawWormBody(ctx, state, enemy, camX, camY, now, lit),
        });
      continue;
    }
    const sx = snap(ctx, enemy.px) - camX,
      sy = snap(ctx, enemy.py) - camY;
    if (sx < -TILE || sy < -TILE || sx > viewW || sy > viewH) continue;
    const wet = inWater(enemy);
    layered.push({
      y: enemy.py,
      wading: wet ? { x: sx, y: sy } : undefined,
      draw: () => {
        const def = ENEMY_DEFS[enemy.type];
        const drawSy = sy + (wet ? WATER_DEPTH : 0) - hop(enemy);
        const flashing = now < enemy.flashUntil;
        if (pixelArt && state.tick < enemy.wakesAt)
          // no shadow: it is still in the wall
          drawSprite(ctx, display, 'guardianWaking', sx, sy, lit, {
            flip: enemy.dir === 'left',
            flash: flashing,
          });
        else if (pixelArt)
          drawActor(
            ctx,
            display,
            enemy.type === 'jerboa'
              ? JERBOA_VIEW[enemy.dir]
              : 'boulderGuardian',
            sx,
            sy,
            enemy.dir,
            sy - drawSy,
            flashing,
            lit,
          );
        else
          drawSquareEntity(
            ctx,
            TILE,
            sx,
            drawSy,
            def.colors.primary,
            def.colors.secondary,
            def.inset,
          );
        if (flashing && !pixelArt) {
          ctx.fillStyle = 'rgba(255,255,255,0.5)';
          ctx.fillRect(sx + 2, drawSy + 2, TILE - 4, TILE - 4);
        }
        const loot = enemy.carrying;
        if (loot && pixelArt) {
          const paw = enemy.dir === 'left' ? 'left' : 'right';
          drawHeld(ctx, display, loot, paw, sx, drawSy, lit);
        } else if (loot)
          drawItemIcon(ctx, TILE, sx, drawSy - 6, loot, ITEM_DEFS[loot].colors);
        if (enemy.hp < enemy.maxHp)
          drawHpBar(ctx, TILE, sx, drawSy, enemy.hp / enemy.maxHp);
      },
    });
  }

  {
    const sx = snap(ctx, player.px) - camX,
      sy = snap(ctx, player.py) - camY;
    const wet = inWater(player);
    layered.push({
      y: player.py,
      wading: wet ? { x: sx, y: sy } : undefined,
      draw: () => {
        const flashing = now < player.flashUntil;
        // a small bob halfway each step
        const lift =
          player.moving && (now - player.moveStart) * 2 > player.moveDur
            ? 1
            : 0;
        const bodySy = sy - lift + (wet ? WATER_DEPTH : 0);
        // the hands stay up, so they and what they hold are above the water
        const drawHand = (hand: Hand) => {
          const held = getHeld(player, hand);
          if (held) drawHeld(ctx, display, held, hand, sx, sy - lift, lit);
        };
        // hands on the far side of the body go behind it
        const behind = (hand: Hand) =>
          player.dir === 'up' ||
          (player.dir === 'left' && hand === 'right') ||
          (player.dir === 'right' && hand === 'left');
        const hands: Hand[] = ['left', 'right'];
        if (pixelArt) {
          hands.filter(behind).forEach(drawHand);
          drawActor(
            ctx,
            display,
            PLAYER_VIEW[player.dir],
            sx,
            sy,
            player.dir,
            sy - bodySy,
            flashing,
            lit,
          );
          hands.filter((hand) => !behind(hand)).forEach(drawHand);
        } else
          drawSquareEntity(
            ctx,
            TILE,
            sx,
            bodySy + lift,
            PLAYER_COLOR,
            PLAYER_EDGE,
            PLAYER_INSET,
          );
        if (flashing && !pixelArt) {
          ctx.fillStyle = 'rgba(255,255,255,0.5)';
          ctx.fillRect(sx + 2, bodySy + lift + 2, TILE - 4, TILE - 4);
        }
        // each hand's icon is centered on the player square's own edge —
        // left hand on the left edge, right hand on the right edge — so
        // they read as held to the character's sides rather than floating
        // above the head
        const drawHandIcon = (held: CarryType | null, edgeX: number) => {
          if (!held || pixelArt) return;
          const midY = sy + TILE / 2;
          if (held === 'sword' || held === 'bow') {
            const box = Math.round(TILE * 0.5);
            const drawIcon = held === 'sword' ? drawSwordIcon : drawBowIcon;
            drawIcon(
              ctx,
              box,
              edgeX - box / 2,
              midY - box / 2,
              ITEM_DEFS[held].colors,
            );
          } else {
            ctx.fillStyle = carryColor(held);
            ctx.fillRect(edgeX - 2, midY - 2, 4, 4);
          }
        };
        drawHandIcon(getHeld(player, 'left'), sx);
        drawHandIcon(getHeld(player, 'right'), sx + TILE);
        if (player.hp < player.maxHp)
          drawHpBar(ctx, TILE, sx, sy, player.hp / player.maxHp);
      },
    });
  }

  for (const tree of state.trees.values()) {
    const sx = tree.px - camX,
      sy = tree.py - camY;
    // culled against the canopy's own screen rect (one tile north of the
    // trunk), since that extends furthest of anything drawn for a tree
    if (sx < -TILE || sy - TILE < -TILE || sx > viewW || sy - TILE > viewH)
      continue;
    layered.push({
      y: tree.py,
      draw: () => {
        const flashing = now < tree.flashUntil;
        if (pixelArt)
          drawSprite(ctx, display, 'palm', sx, sy, lit, { flash: flashing });
        else drawTreeCanopy(ctx, TILE, sx, sy - TILE, TREE_CANOPY_COLORS);
        if (flashing && !pixelArt) {
          ctx.fillStyle = 'rgba(255,255,255,0.5)';
          ctx.fillRect(sx + 2, sy + 2, TILE - 4, TILE - 4);
        }
        if (tree.hp < tree.maxHp)
          drawHpBar(ctx, TILE, sx, sy, tree.hp / tree.maxHp);
      },
    });
  }

  layered.sort((a, b) => a.y - b.y);
  for (const { draw, wading } of layered) {
    if (!wading) {
      draw();
      continue;
    }
    const x = wading.x,
      waterY = wading.y + WATERLINE;
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - TILE, waterY - TILE * 3, TILE * 3, TILE * 3);
    ctx.clip();
    draw();
    ctx.restore();
    ctx.fillStyle = pixelArt ? slots['5'] : 'rgba(255,255,255,0.45)';
    ctx.fillRect(x + 3, waterY, TILE - 6, 1); // where the water meets the body
  }

  if (display.night && (display.lighting || !pixelArt))
    drawDarkness(state, camX, camY);

  for (const worm of state.enemies) {
    if (!worm.worm) continue;
    drawWormWarning(ctx, state, worm, camX, camY, now);
    if (worm.hp < worm.maxHp && !isUnderSand(state, worm))
      drawHpBar(
        ctx,
        TILE * 4,
        worm.px - camX - TILE * 1.5,
        worm.py - camY + TILE * 3.5,
        worm.hp / worm.maxHp,
      );
  }

  // a guardian's eyes glow in the dark
  if (pixelArt && display.night && display.lighting)
    for (const enemy of state.enemies)
      if (
        enemy.type === 'boulderGuardian' &&
        !isDormant(enemy) &&
        state.tick >= enemy.wakesAt
      )
        drawSprite(
          ctx,
          display,
          enemy.type,
          enemy.px - camX,
          enemy.py - camY + (inWater(enemy) ? WATER_DEPTH : 0) - hop(enemy),
          lit,
          { flip: enemy.dir === 'left', glow: true },
        );

  // squares show what a click would do and what the player is busy with
  const { hoveredTile: hovered, player: me } = state;
  const square = (px: number, py: number, wider = 0) =>
    ctx.strokeRect(
      snap(ctx, px) - camX + 0.5 - wider,
      snap(ctx, py) - camY + 0.5 - wider,
      TILE - 1 + wider * 2,
      TILE - 1 + wider * 2,
    );
  const aim = (target: Enemy | Tree | Cactus) =>
    square(
      target.px,
      target.py,
      target.kind === 'enemy' && target.worm ? WORM_THICKNESS * TILE : 0,
    );
  const hoveredKey = hovered && hovered.x + ',' + hovered.y;
  const enemy = hovered && enemyAtClick(state, hovered.x, hovered.y);
  const aimedAt = enemy
    ? !isDormant(enemy) && enemy // asleep it has to pass for a rock
    : hoveredKey &&
      (state.trees.get(hoveredKey) ?? state.cacti.get(hoveredKey));
  ctx.lineWidth = 1;
  // white: pick up, put down or walk
  ctx.strokeStyle = pixelArt ? slots[5] : '#ffffff';
  if (
    hovered &&
    !aimedAt &&
    hovered.x >= 0 &&
    hovered.y >= 0 &&
    hovered.x < MAP_W &&
    hovered.y < MAP_H
  )
    square(hovered.x * TILE, hovered.y * TILE);
  if (me.pendingAction)
    square(me.pendingAction.x * TILE, me.pendingAction.y * TILE);
  // red: hit
  ctx.strokeStyle = pixelArt ? slots['e'] : '#e05c5c';
  if (aimedAt) aim(aimedAt);
  if (me.attackTarget) aim(me.attackTarget);

  for (let i = state.floatingTexts.length - 1; i >= 0; i--) {
    const ft = state.floatingTexts[i];
    const age = now - ft.born;
    if (age > 700) {
      state.floatingTexts.splice(i, 1);
      continue;
    }
    const alpha = 1 - age / 700,
      yOff = (age / 700) * 9;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = ft.color;
    ctx.font = 'bold 6px monospace';
    ctx.textAlign = 'center';
    if (pixelArt) {
      ctx.strokeStyle = slots[0];
      ctx.lineWidth = 2;
      ctx.strokeText(ft.text, ft.worldX - camX, ft.worldY - camY - yOff);
    }
    ctx.fillText(ft.text, ft.worldX - camX, ft.worldY - camY - yOff);
    ctx.globalAlpha = 1;
  }

  const grad = ctx.createRadialGradient(
    viewW / 2,
    viewH / 2,
    viewH / 2.2,
    viewW / 2,
    viewH / 2,
    viewH / 1.1,
  );
  grad.addColorStop(0, 'rgba(0,0,0,0)');
  grad.addColorStop(1, 'rgba(0,0,0,0.35)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, viewW, viewH);
}
