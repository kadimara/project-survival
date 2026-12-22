// The pixel art style: day/night palettes, sprites and the ground painter.
// The blocky style lives in rendering.ts; which one is drawn is decided by
// refs.display (see DisplaySettings in types.ts).
import { MAP_H, MAP_W, TILE } from '../constants';
import { OASIS } from '../worldgen/worldgen';
import type {
  CarryType,
  Dir,
  DisplaySettings,
  FloorType,
  GameRefs,
  ItemType,
  ObstacleType,
} from '../types/types';
import { HELD, SPRITES, type SpriteName } from './sprites';

// 0 outline .. 5 brightest (3 is the sand itself), e/f/g fire and food,
// l firelit sand
const PALETTES: Record<'day' | 'night', Record<string, string>> = {
  day: {
    0: '#1a1028',
    1: '#3d1f45',
    2: '#7b2f4b',
    3: '#c4533f',
    4: '#ee9a4d',
    5: '#ffdf9a',
    e: '#c4533f',
    f: '#ee9a4d',
    g: '#ffdf9a',
    l: '#ee9a4d',
  },
  night: {
    0: '#080a1c',
    1: '#161c42',
    2: '#2c3568',
    3: '#4a5890',
    4: '#90a2d4',
    5: '#e6ecff',
    e: '#c4533f',
    f: '#ee9a4d',
    g: '#ffdf9a',
    l: '#b0705c',
  },
};

export const palette = (display: DisplaySettings) =>
  PALETTES[display.night ? 'night' : 'day'];

// color slot per kind of tile/item on the world map
export const MAP_SLOTS: Record<ObstacleType | FloorType, string> = {
  stone: '2',
  furnace: 'f',
  campfire: 'f',
  wood: '4',
  berryBush: '0',
  tree: '0',
  cactus: '0',
  reed: '0',
  dirt: '3',
  soil: '1',
};
export const itemMapSlot = (type: ItemType) => (type === 'ore' ? '5' : 'f');

const cache = new Map<string, HTMLCanvasElement>();

// paints a canvas once per palette from a "which slot goes at (x,y)" function
function bake(
  display: DisplaySettings,
  name: string,
  w: number,
  h: number,
  slotAt: (x: number, y: number) => string,
): HTMLCanvasElement {
  const key = (display.night ? 'night ' : 'day ') + name;
  let canvas = cache.get(key);
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const colors = palette(display);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const slot = slotAt(x, y);
      if (slot === '.') continue;
      ctx.fillStyle = colors[slot];
      ctx.fillRect(x, y, 1, 1);
    }
  cache.set(key, canvas);
  return canvas;
}

const FLAMES = ['e', 'f', 'g'];

export function spriteCanvas(
  display: DisplaySettings,
  name: SpriteName,
  { flash = false, flicker = false } = {},
): HTMLCanvasElement {
  const rows = SPRITES[name];
  const key = name + (flash ? ' flash' : '') + (flicker ? ' flicker' : '');
  return bake(display, key, rows[0].length, rows.length, (x, y) => {
    const slot = rows[y][x];
    if (flash && slot !== '.') return '5';
    // mirrors just the flames, so a fire flickers but its stones stay put
    const mirrored = rows[y][rows[y].length - 1 - x];
    return flicker && FLAMES.includes(slot) && FLAMES.includes(mirrored)
      ? mirrored
      : slot;
  });
}

// draws a sprite standing on the tile at (sx,sy): bottom-aligned and
// centered, so a sprite bigger than a tile sticks out at the top and sides
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  name: SpriteName,
  sx: number,
  sy: number,
  { flip = false, flash = false, flicker = false } = {},
): void {
  const img = spriteCanvas(display, name, { flash, flicker });
  const x = Math.round(sx) + (TILE - img.width) / 2;
  const y = Math.round(sy) + TILE - img.height;
  if (!flip) {
    ctx.drawImage(img, x, y);
    return;
  }
  ctx.save();
  ctx.translate(x + img.width, y);
  ctx.scale(-1, 1);
  ctx.drawImage(img, 0, 0);
  ctx.restore();
}

export function drawShadow(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  sx: number,
  sy: number,
): void {
  const x = Math.round(sx),
    y = Math.round(sy);
  ctx.fillStyle = palette(display)[2];
  ctx.fillRect(x + 3, y + 13, 12, 1);
  ctx.fillRect(x + 2, y + 14, 15, 2);
}

// an actor: shadow on the ground, sprite `lift` pixels above it, mirrored to
// face left (the sprites are drawn facing right)
export function drawActor(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  name: SpriteName,
  sx: number,
  sy: number,
  dir: Dir,
  lift: number,
  flash: boolean,
): void {
  drawShadow(ctx, display, sx, sy);
  drawSprite(ctx, display, name, sx, sy - lift, {
    flip: dir === 'left',
    flash,
  });
}

const HAND = ['.00.', '0330', '0330', '.00.'];

// something in the player's hand on the left or right side of the screen,
// for a player standing on the tile at (sx,sy)
export function drawHeld(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  type: CarryType,
  side: 'left' | 'right',
  sx: number,
  sy: number,
): void {
  const { grip, reach = 0, rows } = HELD[type as keyof typeof HELD];
  const item = bake(
    display,
    'held ' + type,
    rows[0].length,
    rows.length,
    (x, y) => rows[y][x],
  );
  const hand = bake(display, 'hand', 4, 4, (x, y) => HAND[y][x]);
  ctx.save();
  // from the middle of the player outward
  ctx.translate(Math.round(sx) + 7, Math.round(sy) + 10);
  if (side === 'left') ctx.scale(-1, 1);
  const colors = palette(display);
  ctx.fillStyle = colors[0];
  ctx.fillRect(4, -2, reach, 4);
  ctx.fillStyle = colors[3];
  ctx.fillRect(4, -1, reach, 2);
  ctx.drawImage(item, 6 + reach - grip[0], -grip[1]);
  ctx.drawImage(hand, 4 + reach, -2);
  ctx.restore();
}

// ---- ground ----

const SAND = 256; // sand texture size in px; repeats every 16 tiles
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x: number, y: number) =>
  (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
const noise = (x: number, y: number) => {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

// a brightness from 0 to 5 as a color slot, with a dither pattern between
// two neighboring slots
function shade(level: number, px: number, py: number): number {
  const low = Math.floor(level);
  return Math.min(5, low + (level - low > 0.3 + bayer(px, py) * 0.4 ? 1 : 0));
}

const turn = (cycles: number, at: number, size: number) =>
  (cycles * at * Math.PI * 2) / size;

// the sand's brightness: wind ripples with bright crests and dark troughs.
// Whole numbers of waves per SAND pixels, so the texture tiles seamlessly.
function sandLevel(px: number, py: number): number {
  const ripple = Math.sin(
    turn(17, py, SAND) + Math.sin(turn(2, px, SAND) + turn(1, py, SAND)) * 2.6,
  );
  if (ripple > 0.965) return CREST;
  if (ripple < -0.975) return 2.27;
  return noise(px, py) > 0.987 ? 2.2 : 2.58;
}

const sandSlot = (px: number, py: number) =>
  String(shade(sandLevel(px, py), px, py));

const CREST = 2.89;
const FIRE_REACH = 5; // tiles around a fire that its light touches
const GLOW = (FIRE_REACH * 2 + 1) * TILE;
const FIRE_RADIUS = { campfire: 4.6, furnace: 3.2 }; // in tiles

// firelit sand around the fire at tile (x,y); transparent wherever the light
// doesn't change the color
function glowCanvas(
  display: DisplaySettings,
  type: keyof typeof FIRE_RADIUS,
  x: number,
  y: number,
): HTMLCanvasElement {
  const period = SAND / TILE;
  const left = ((x - FIRE_REACH + period) % period) * TILE,
    top = ((y - FIRE_REACH + period) % period) * TILE;
  return bake(display, `${type} glow ${left},${top}`, GLOW, GLOW, (px, py) => {
    const tiles = Math.hypot(px - GLOW / 2, py - GLOW / 2) / TILE;
    const light = Math.max(0, 1 - tiles / FIRE_RADIUS[type]);
    const level = sandLevel(left + px, top + py);
    if (level === CREST && light > 0.55) return 'g'; // crests catch the light
    const lit = shade(level * (1 + light * 0.55), px, py);
    if (lit === shade(level, px, py)) return '.';
    return lit === 5 ? 'g' : lit === 4 ? 'l' : String(lit);
  });
}

// which of the four sides continue with the same material
const UP = 1,
  DOWN = 2,
  LEFT = 4,
  RIGHT = 8;

// distance in px from a tile's outer edge, with corners cut off where two
// open sides meet: negative is outside the shape, 0 is its outline
function edgeDistance(px: number, py: number, joins: number): number {
  const up = joins & UP ? TILE : py,
    down = joins & DOWN ? TILE : TILE - 1 - py,
    left = joins & LEFT ? TILE : px,
    right = joins & RIGHT ? TILE : TILE - 1 - px;
  return Math.min(
    up,
    down,
    left,
    right,
    Math.min(up, down) + Math.min(left, right) - 5,
  );
}

type Material = 'stone' | 'dirt' | 'soil';

function groundTile(
  display: DisplaySettings,
  material: Material,
  joins: number,
  variant: number,
): HTMLCanvasElement {
  const name = `${material} ${joins} ${variant}`;
  return bake(display, name, TILE, TILE, (px, py) => {
    const edge = edgeDistance(px, py, joins);
    const n = noise(px + variant * 16, py);
    if (material === 'soil') return py % 5 === 0 || n > 0.85 ? '0' : '1';
    if (edge < 0) return '.';
    if (material === 'dirt')
      return Math.min(edge / 5, 0.55) > bayer(px, py) ? '2' : '.';
    if (edge === 0) return '0';
    // the front of the rock, seen below its flat top
    if (!(joins & DOWN) && py > 8) return '1';
    if (!(joins & UP) && py === 2 && px % 4 === 2) return '3';
    const crack = 8 + Math.round(Math.sin(px * 0.35 + variant * 2) * 2);
    if (py === crack && noise(px >> 2, variant) > 0.45) return '1';
    const rough = noise((px >> 1) + variant * 8, py >> 1) > 0.9;
    return rough && bayer(px, py) < 0.4 ? '1' : '2';
  });
}

const WATER = 4; // the water texture repeats every 4 tiles

// a tile of the oasis, including the sand just outside it: `near` lists which
// of the 3x3 tiles around it are water ('1') or not ('0'). Blending those
// gives a round shoreline instead of a square one.
function waterTile(
  display: DisplaySettings,
  near: string,
  x: number,
  y: number,
): HTMLCanvasElement {
  const col = x % WATER,
    row = y % WATER;
  // how far inside the water a pixel is: 0.5 is the shoreline
  const depth = (px: number, py: number) => {
    const u = (px + 0.5) / TILE - 0.5,
      v = (py + 0.5) / TILE - 0.5;
    const nx = u < 0 ? 0 : 2,
      ny = v < 0 ? 0 : 2;
    const a = Math.abs(u),
      b = Math.abs(v);
    return (
      Number(near[4]) * (1 - a) * (1 - b) +
      Number(near[3 + nx]) * a * (1 - b) +
      Number(near[ny * 3 + 1]) * (1 - a) * b +
      Number(near[ny * 3 + nx]) * a * b
    );
  };
  return bake(display, `water ${near} ${col},${row}`, TILE, TILE, (px, py) => {
    const d = depth(px, py);
    if (d < 0.3) return '.';
    if (d < 0.5) return '2'; // wet sand
    if (d < 0.58) return '3';
    if (d < 0.9 && depth(px, py - 4) < 0.56) return '1'; // shaded far bank
    const gx = col * TILE + px,
      gy = row * TILE + py,
      size = WATER * TILE;
    const ripple = Math.sin(
      turn(11, gy, size) + Math.sin(turn(1, gx, size)) * 1.6,
    );
    if (ripple > 0.93 && noise(gx >> 3, gy >> 1) > 0.55) return '4';
    return String(shade(1.66, px, py));
  });
}

// paints the ground for tiles (x0,y0)..(x1,y1); fires, the player and
// everything else that moves are drawn per frame in render.ts
function paintGround(
  refs: GameRefs,
  map: number[][],
  floor: Map<string, FloorType>,
  obstacles: Map<string, ObstacleType>,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): void {
  const { groundAtlasCtx: ctx, display } = refs;
  const at = (x: number, y: number) => obstacles.get(x + ',' + y);
  const eachTile = (margin: number, visit: (x: number, y: number) => void) => {
    for (
      let y = Math.max(0, y0 - margin);
      y <= Math.min(MAP_H - 1, y1 + margin);
      y++
    )
      for (
        let x = Math.max(0, x0 - margin);
        x <= Math.min(MAP_W - 1, x1 + margin);
        x++
      )
        visit(x, y);
  };
  const tile = (
    material: Material,
    x: number,
    y: number,
    same: (x: number, y: number) => boolean,
  ) => {
    const joins =
      (same(x, y - 1) ? UP : 0) |
      (same(x, y + 1) ? DOWN : 0) |
      (same(x - 1, y) ? LEFT : 0) |
      (same(x + 1, y) ? RIGHT : 0);
    const variant = Math.floor(noise(x, y) * 4);
    ctx.drawImage(
      groundTile(display, material, joins, variant),
      x * TILE,
      y * TILE,
    );
  };

  ctx.save();
  ctx.beginPath();
  ctx.rect(x0 * TILE, y0 * TILE, (x1 - x0 + 1) * TILE, (y1 - y0 + 1) * TILE);
  ctx.clip();
  ctx.fillStyle = ctx.createPattern(
    bake(display, 'sand', SAND, SAND, sandSlot),
    'repeat',
  )!;
  ctx.fillRect(
    x0 * TILE,
    y0 * TILE,
    (x1 - x0 + 1) * TILE,
    (y1 - y0 + 1) * TILE,
  );

  // light and shadows reach in from tiles just outside the painted area
  eachTile(FIRE_REACH, (x, y) => {
    const type = at(x, y);
    if (display.lighting && (type === 'campfire' || type === 'furnace'))
      ctx.drawImage(
        glowCanvas(display, type, x, y),
        (x - FIRE_REACH) * TILE,
        (y - FIRE_REACH) * TILE,
      );
  });
  eachTile(1, (x, y) => {
    if (at(x, y) !== 'stone') return;
    ctx.fillStyle = palette(display)[2];
    ctx.fillRect(x * TILE + 3, y * TILE + 4, TILE, TILE - 1);
  });

  eachTile(0, (x, y) => {
    const type = at(x, y);
    const floorType = floor.get(x + ',' + y);
    let near = '';
    for (let ny = y - 1; ny <= y + 1; ny++)
      for (let nx = x - 1; nx <= x + 1; nx++)
        near += map[ny]?.[nx] === OASIS ? '1' : '0';
    if (near.includes('1'))
      ctx.drawImage(waterTile(display, near, x, y), x * TILE, y * TILE);
    if (floorType)
      tile(floorType, x, y, (nx, ny) => floor.get(nx + ',' + ny) === floorType);
    if (!type) return;
    if (type === 'stone')
      return tile('stone', x, y, (nx, ny) => at(nx, ny) === 'stone');
    if (type !== 'reed') drawShadow(ctx, display, x * TILE, y * TILE);
    if (type !== 'tree' && type !== 'campfire' && type !== 'furnace')
      drawSprite(ctx, display, type, x * TILE, y * TILE);
  });
  ctx.restore();
}

export function buildPixelGround(
  refs: GameRefs,
  map: number[][],
  floor: Map<string, FloorType>,
  obstacles: Map<string, ObstacleType>,
): void {
  paintGround(refs, map, floor, obstacles, 0, 0, MAP_W - 1, MAP_H - 1);
}

// one tile's change can alter its neighbors' edges and, for a fire, the
// light around it, so the surroundings are repainted too
export function patchPixelGround(
  refs: GameRefs,
  map: number[][],
  floor: Map<string, FloorType>,
  obstacles: Map<string, ObstacleType>,
  x: number,
  y: number,
): void {
  paintGround(
    refs,
    map,
    floor,
    obstacles,
    Math.max(0, x - FIRE_REACH),
    Math.max(0, y - FIRE_REACH),
    Math.min(MAP_W - 1, x + FIRE_REACH),
    Math.min(MAP_H - 1, y + FIRE_REACH),
  );
}
