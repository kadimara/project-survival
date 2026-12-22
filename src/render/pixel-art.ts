// The pixel art style: day/night palettes, sprites and the ground painter.
// The blocky style lives in rendering.ts; which one is drawn is decided by
// refs.display (see DisplaySettings in types.ts).
import { MAP_H, MAP_W, TILE } from '../constants';
import { OASIS } from '../worldgen/worldgen';
import type {
  Dir,
  DisplaySettings,
  FloorType,
  GameRefs,
  ItemType,
  ObstacleType,
} from '../types/types';
import { SPRITES, type SpriteName } from './sprites';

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

export function spriteCanvas(
  display: DisplaySettings,
  name: SpriteName,
  flash = false,
): HTMLCanvasElement {
  const rows = SPRITES[name];
  return bake(
    display,
    name + (flash ? ' flash' : ''),
    rows[0].length,
    rows.length,
    (x, y) => (flash && rows[y][x] !== '.' ? '5' : rows[y][x]),
  );
}

// draws a sprite standing on the tile at (sx,sy): bottom-aligned and
// centered, so a sprite bigger than a tile sticks out at the top and sides
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  name: SpriteName,
  sx: number,
  sy: number,
  { flip = false, flash = false } = {},
): void {
  const img = spriteCanvas(display, name, flash);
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

// ---- ground ----

const SAND = 256; // sand texture size in px; repeats every 16 tiles
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
const bayer = (x: number, y: number) =>
  (BAYER[(y & 3) * 4 + (x & 3)] + 0.5) / 16;
const noise = (x: number, y: number) => {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
};

// wind ripples: whole numbers of waves per SAND pixels, so it tiles seamlessly
function sandSlot(px: number, py: number): string {
  const u = ((px % SAND) / SAND) * Math.PI * 2,
    v = ((py % SAND) / SAND) * Math.PI * 2;
  const ripple = Math.sin(
    v * 13 +
      2.4 * Math.sin(u * 2 + Math.sin(v)) +
      1.1 * Math.sin(u * 5 + v * 2),
  );
  const patch = Math.sin(u * 2 + v) + Math.sin(v * 3 - u * 2 + 1);
  if (ripple > 0.965 && patch < 1.1) return '2';
  if (ripple > 0.2 && (ripple * patch) / 3 > bayer(px, py)) return '2';
  return '3';
}

const FIRE_REACH = 3; // tiles around a fire that its light touches
const GLOW = (FIRE_REACH * 2 + 1) * TILE;

// firelit sand around the fire at tile (x,y), fading out in a dither pattern;
// transparent wherever the sand stays unlit
function glowCanvas(
  display: DisplaySettings,
  x: number,
  y: number,
): HTMLCanvasElement {
  const period = SAND / TILE;
  const left = ((x - FIRE_REACH + period) % period) * TILE,
    top = ((y - FIRE_REACH + period) % period) * TILE;
  return bake(display, `glow ${left},${top}`, GLOW, GLOW, (px, py) => {
    const light =
      1 - Math.hypot(px + 0.5 - GLOW / 2, py + 0.5 - GLOW / 2) / (GLOW / 2);
    const lit = light * 2.2 > bayer(px, py);
    if (light <= 0 || !lit) return '.';
    if (sandSlot(left + px, top + py) === '3') return 'l';
    return light > 0.45 ? 'g' : '3';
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
  const far = TILE - 1;
  const open: number[] = [];
  const d = { u: py, d: far - py, l: px, r: far - px };
  if (!(joins & UP)) open.push(d.u);
  if (!(joins & DOWN)) open.push(d.d);
  if (!(joins & LEFT)) open.push(d.l);
  if (!(joins & RIGHT)) open.push(d.r);
  const cut = 5;
  if (!(joins & (UP | LEFT))) open.push(d.u + d.l - cut);
  if (!(joins & (UP | RIGHT))) open.push(d.u + d.r - cut);
  if (!(joins & (DOWN | LEFT))) open.push(d.d + d.l - cut);
  if (!(joins & (DOWN | RIGHT))) open.push(d.d + d.r - cut);
  return Math.min(TILE, ...open);
}

type Material = 'stone' | 'water' | 'dirt' | 'soil';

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
    if (material === 'soil') return py % 5 === 1 ? '2' : n > 0.93 ? '0' : '1';
    if (edge < 0) return '.';
    if (material === 'dirt')
      return Math.min(edge / 5, 0.55) > bayer(px, py) ? '2' : '.';
    if (material === 'water') {
      if (edge === 0) return '4';
      const row = (variant * 5 + 3) % TILE;
      const start = (variant * 7) % 9;
      if (edge > 2 && py === row && px >= start && px < start + 6) return '4';
      if (edge > 2 && py === (row + 8) % TILE && px > start && px < start + 5)
        return '2';
      return '1';
    }
    if (edge === 0) return '0';
    // the front of the rock, seen below its flat top
    if (!(joins & DOWN) && py > 9)
      return (px + variant * 3) % 7 === 0 && n > 0.25 ? '0' : '1';
    if (!(joins & UP) && py < 3 && n < 0.8) return '3';
    const crack = 8 + Math.round(Math.sin(px * 0.45 + variant * 2) * 3);
    if (variant < 2 && py === crack && px > 2 && px < 12) return '1';
    return n > 0.95 ? '1' : '2';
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
        glowCanvas(display, x, y),
        (x - FIRE_REACH) * TILE,
        (y - FIRE_REACH) * TILE,
      );
  });
  eachTile(1, (x, y) => {
    if (at(x, y) !== 'stone') return;
    ctx.fillStyle = palette(display)[2];
    ctx.fillRect(x * TILE + 4, y * TILE + 6, TILE, TILE - 3);
  });

  eachTile(0, (x, y) => {
    const type = at(x, y);
    const floorType = floor.get(x + ',' + y);
    if (map[y][x] === OASIS)
      tile('water', x, y, (nx, ny) => map[ny]?.[nx] === OASIS);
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
