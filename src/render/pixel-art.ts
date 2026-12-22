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

// 16 colors, one letter each: 0 outline, 5 cream, s/S sand, q/r/R rock,
// w/W wood and earth, g/G leaves, b/B water, e/f/y red, orange and yellow.
// Night has a bluish version of each, and fire a reddish one for the things
// it lights up at night.
type Light = 'day' | 'night' | 'fire';
const PALETTES: Record<Light, Record<string, string>> = {
  day: {
    0: '#2a1f24',
    5: '#f5ead0',
    s: '#dcb67a',
    S: '#c0965c',
    q: '#b5aa98',
    r: '#8c8279',
    R: '#5f5853',
    w: '#a56c3c',
    W: '#69422a',
    g: '#74a048',
    G: '#416a34',
    b: '#45a0b0',
    B: '#2c6c8a',
    e: '#c8402f',
    f: '#f0953a',
    y: '#ffd968',
  },
  night: {
    0: '#0b0d1c',
    5: '#c3cdea',
    s: '#4f5c7c',
    S: '#424d6b',
    q: '#5a6a90',
    r: '#38445f',
    R: '#262f49',
    w: '#4a4363',
    W: '#2e2a45',
    g: '#2f5f62',
    G: '#1d3f4c',
    b: '#1c4e7f',
    B: '#133667',
    e: '#b23a5e',
    f: '#d98468',
    y: '#f3dfa6',
  },
  fire: {
    0: '#3b1d18',
    5: '#ffdcae',
    s: '#f2a468',
    S: '#dd7c3f',
    q: '#d18c67',
    r: '#a56c52',
    R: '#754a38',
    w: '#c05a29',
    W: '#7f391d',
    g: '#8b8431',
    G: '#545923',
    b: '#598478',
    B: '#3e5a5e',
    e: '#c8402f',
    f: '#f0953a',
    y: '#ffd968',
  },
};

// the display settings, or those for the firelit version of a picture
type Look = DisplaySettings & { firelit?: boolean };
const lightOf = (look: Look): Light =>
  look.firelit ? 'fire' : look.night ? 'night' : 'day';
export const palette = (look: Look) => PALETTES[lightOf(look)];

// color slot per kind of tile/item on the world map
export const MAP_SLOTS: Record<ObstacleType | FloorType, string> = {
  stone: 'r',
  furnace: 'f',
  campfire: 'f',
  wood: 'w',
  berryBush: 'g',
  tree: 'G',
  cactus: 'g',
  reed: 'g',
  dirt: 'w',
  soil: 'W',
};
export const itemMapSlot = (type: ItemType) => (type === 'ore' ? '5' : 'f');

const cache = new Map<string, HTMLCanvasElement>();

// paints a canvas once per palette from a "which slot goes at (x,y)" function
function bake(
  display: Look,
  name: string,
  w: number,
  h: number,
  slotAt: (x: number, y: number) => string,
): HTMLCanvasElement {
  const key = lightOf(display) + ' ' + name;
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

const FLAMES = ['e', 'f', 'y', '5'];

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

// a burning furnace or campfire; (x,y) is the corner of its tile in the
// coordinates of the canvas being drawn on
export interface Fire {
  type: 'campfire' | 'furnace';
  x: number;
  y: number;
  shadow: Shadow | null;
}

const FIRE_REACH = 7; // tiles around a fire that its light touches
const GLOW = (FIRE_REACH * 2 + 1) * TILE;
const FIRE_RADIUS = { campfire: 4.6, furnace: 3.2 }; // in tiles, on the sand

// how strongly a fire lights pixel (px,py) of the GLOW square around it: 0 to 1
const fireLight = (radius: number, px: number, py: number) =>
  Math.max(0, 1 - Math.hypot(px - GLOW / 2, py - GLOW / 2) / TILE / radius);

// where firelight shows at night: on things it reaches further out
// than on the sand and the shadows on it, which turn reddish first
const LIT = {
  things: (type: Fire['type'], px: number, py: number) =>
    fireLight(FIRE_RADIUS[type] * 1.5, px, py) * 2 > bayer(px, py),
  sand: (type: Fire['type'], px: number, py: number) =>
    (fireLight(FIRE_RADIUS[type], px, py) - 0.3) * 3 > bayer(px, py),
};

// what the rocks around a fire keep dark, for each pixel of its GLOW square
interface Shadow {
  dark: Uint8Array;
  mask: HTMLCanvasElement;
  lights: Map<string, HTMLCanvasElement>; // see withShadow
}
const shadows = new Map<string, Shadow>();

// the shadow around a fire on tile (tx,ty); null if there are no rocks near it
export function fireShadow(
  obstacles: Map<string, ObstacleType>,
  tx: number,
  ty: number,
): Shadow | null {
  const tiles = FIRE_REACH * 2 + 1;
  let rocks = '';
  for (let y = ty - FIRE_REACH; y <= ty + FIRE_REACH; y++)
    for (let x = tx - FIRE_REACH; x <= tx + FIRE_REACH; x++)
      rocks += obstacles.get(x + ',' + y) === 'stone' ? '1' : '0';
  if (!rocks.includes('1')) return null;
  const known = shadows.get(rocks);
  if (known) return known;

  const isRock = (x: number, y: number) =>
    x >= 0 && x < tiles && rocks[y * tiles + x] === '1';
  // which pixels are rock, without the corners that rocks have cut off
  const solid = new Uint8Array(GLOW * GLOW);
  for (let y = 0; y < GLOW; y++)
    for (let x = 0; x < GLOW; x++) {
      const cx = Math.floor(x / TILE),
        cy = Math.floor(y / TILE);
      if (!isRock(cx, cy)) continue;
      const joins =
        (isRock(cx, cy - 1) ? UP : 0) |
        (isRock(cx, cy + 1) ? DOWN : 0) |
        (isRock(cx - 1, cy) ? LEFT : 0) |
        (isRock(cx + 1, cy) ? RIGHT : 0);
      if (edgeDistance(x % TILE, y % TILE, joins) >= 0) solid[y * GLOW + x] = 1;
    }

  const c = GLOW / 2;
  const RAYS = 1440;
  const angle = (x: number, y: number) =>
    Math.round((Math.atan2(y, x) / Math.PI / 2 + 1) * RAYS) % RAYS;
  // a fire is a few pixels wide, which softens the edges of its shadows, so
  // the light comes from four points; `free` is how far each ray gets
  const sources = [
    [-5, 0],
    [5, 0],
    [0, -5],
    [0, 5],
  ].map(([dx, dy]) => {
    const free = new Float32Array(RAYS).fill(Infinity);
    for (let ray = 0; ray < RAYS; ray++) {
      const stepX = Math.cos((ray / RAYS) * Math.PI * 2),
        stepY = Math.sin((ray / RAYS) * Math.PI * 2);
      for (let far = 0; far < c - 5; far++) {
        const x = Math.floor(c + dx + stepX * far),
          y = Math.floor(c + dy + stepY * far);
        if (!solid[y * GLOW + x]) continue;
        free[ray] = far;
        break;
      }
    }
    return { x: c + dx, y: c + dy, free };
  });
  const mask = document.createElement('canvas');
  mask.width = mask.height = GLOW;
  const ctx = mask.getContext('2d')!;
  const image = ctx.createImageData(GLOW, GLOW);
  const dark = new Uint8Array(GLOW * GLOW);
  for (let y = 0; y < GLOW; y++)
    for (let x = 0; x < GLOW; x++) {
      // a rock is lit as a whole if its nearest point is, or the rock next to
      // it would cast a dark slit on it
      const onRock = solid[y * GLOW + x];
      const nearest = (v: number) => {
        const start = v - (v % TILE);
        return Math.max(start, Math.min(start + TILE, c));
      };
      const px = onRock ? nearest(x) : x + 0.5,
        py = onRock ? nearest(y) : y + 0.5;
      let share = 0;
      for (const { x: fromX, y: fromY, free } of sources) {
        const far = Math.hypot(px - fromX, py - fromY);
        if (far > free[angle(px - fromX, py - fromY)] + (onRock ? 6 : 0))
          share += 0.25;
      }
      if (share <= bayer(x, y)) continue;
      dark[y * GLOW + x] = 1;
      image.data[(y * GLOW + x) * 4 + 3] = 255;
    }
  ctx.putImageData(image, 0, 0);
  const shadow = { dark, mask, lights: new Map() };
  if (shadows.size > 40) shadows.clear(); // moving rocks keeps making new ones
  shadows.set(rocks, shadow);
  return shadow;
}

// a fire's light, a square centered on the fire, with the shadow cut out
export function withShadow(
  shadow: Shadow | null,
  name: string,
  light: HTMLCanvasElement,
  strength = 1,
): HTMLCanvasElement {
  if (!shadow) return light;
  let canvas = shadow.lights.get(name);
  if (canvas) return canvas;
  canvas = document.createElement('canvas');
  canvas.width = canvas.height = light.width;
  const ctx = canvas.getContext('2d')!;
  ctx.drawImage(light, 0, 0);
  ctx.globalCompositeOperation = 'destination-out';
  ctx.globalAlpha = strength;
  const offset = (light.width - GLOW) / 2;
  ctx.drawImage(shadow.mask, offset, offset);
  shadow.lights.set(name, canvas);
  return canvas;
}

// whether the middle of the tile at (x,y) lies on sand in its day color
export const onLitSand = (fires: Fire[], x: number, y: number) =>
  fires.some(({ type, x: fx, y: fy, shadow }) => {
    const px = Math.round(x - fx) + GLOW / 2,
      py = Math.round(y - fy) + GLOW / 2;
    return LIT.sand(type, px, py) && !shadow?.dark[py * GLOW + px];
  });

let litCanvas: HTMLCanvasElement | null = null;

// draws a picture and, at night, its firelit colors on top of it wherever
// firelight reaches (sand and its shadows get their day colors), thinning out dot by dot with the distance to the fire
function paint(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  picture: (display: DisplaySettings) => HTMLCanvasElement,
  x: number,
  y: number,
  fires: Fire[],
  flip = false,
  surface: keyof typeof LIT = 'things',
): void {
  const img = picture(display);
  const { width, height } = img;
  const draw = (
    to: CanvasRenderingContext2D,
    what: HTMLCanvasElement,
    left: number,
    top: number,
  ) => {
    if (!flip) return to.drawImage(what, left, top);
    to.save();
    to.translate(left + width, top);
    to.scale(-1, 1);
    to.drawImage(what, 0, 0);
    to.restore();
  };
  draw(ctx, img, x, y);
  if (!display.night || !display.lighting) return;

  const near = fires
    .map(({ type, x: fx, y: fy, shadow }) => ({
      type,
      shadow,
      left: Math.round(fx) - FIRE_REACH * TILE - x,
      top: Math.round(fy) - FIRE_REACH * TILE - y,
    }))
    .filter(
      ({ left, top }) =>
        left < width && top < height && left > -GLOW && top > -GLOW,
    );
  if (near.length === 0) return;
  const bright: Look = {
    ...display,
    night: false,
    firelit: surface === 'things',
  };
  litCanvas ??= document.createElement('canvas');
  // setting the size also clears it
  litCanvas.width = width;
  litCanvas.height = height;
  const lit = litCanvas.getContext('2d')!;
  for (const { type, shadow, left, top } of near)
    lit.drawImage(
      withShadow(
        shadow,
        `${type} light on ${surface}`,
        bake(bright, `${type} light on ${surface}`, GLOW, GLOW, (px, py) =>
          LIT[surface](type, px, py) ? '0' : '.',
        ),
      ),
      left,
      top,
    );
  lit.globalCompositeOperation = 'source-in';
  draw(lit, picture(bright), 0, 0);
  ctx.drawImage(litCanvas, x, y);
}

// draws a sprite standing on the tile at (sx,sy): bottom-aligned and
// centered, so a sprite bigger than a tile sticks out at the top and sides
export function drawSprite(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  name: SpriteName,
  sx: number,
  sy: number,
  fires: Fire[],
  { flip = false, flash = false, flicker = false } = {},
): void {
  const rows = SPRITES[name];
  paint(
    ctx,
    display,
    (d) => spriteCanvas(d, name, { flash, flicker }),
    Math.round(sx) + (TILE - rows[0].length) / 2,
    Math.round(sy) + TILE - rows.length,
    fires,
    flip,
  );
}

export function drawShadow(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  sx: number,
  sy: number,
  fires: Fire[],
): void {
  paint(
    ctx,
    display,
    (d) =>
      bake(d, 'shadow', 15, 3, (px, py) =>
        py > 0 || (px > 0 && px < 13) ? 'S' : '.',
      ),
    Math.round(sx) + 2,
    Math.round(sy) + 13,
    fires,
    false,
    'sand',
  );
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
  fires: Fire[],
): void {
  drawShadow(ctx, display, sx, sy, fires);
  drawSprite(ctx, display, name, sx, sy - lift, fires, {
    flip: dir === 'left',
    flash,
  });
}

const HAND = ['.00.', '0SS0', '0SS0', '.00.'];

// something in the player's hand on the left or right side of the screen,
// for a player standing on the tile at (sx,sy)
export function drawHeld(
  ctx: CanvasRenderingContext2D,
  display: DisplaySettings,
  type: CarryType,
  side: 'left' | 'right',
  sx: number,
  sy: number,
  fires: Fire[],
): void {
  const { grip, reach = 0, rows } = HELD[type as keyof typeof HELD];
  // x counts from the middle of the player outward
  const itemX = 6 + reach - grip[0],
    handX = 4 + reach,
    width = Math.max(itemX + rows[0].length, handX + 4),
    above = Math.max(grip[1], 2);
  const slotAt = (px: number, py: number) => {
    const y = py - above;
    const hand = HAND[y + 2]?.[px - handX] ?? '.';
    if (hand !== '.') return hand;
    const item = rows[y + grip[1]]?.[px - itemX] ?? '.';
    if (item !== '.') return item;
    if (px < 4 || px >= handX || y < -2 || y > 1) return '.';
    return y === -2 || y === 1 ? '0' : 's'; // the arm
  };
  const height = above + Math.max(rows.length - grip[1], 2);
  const middle = Math.round(sx) + 7;
  paint(
    ctx,
    display,
    (d) => bake(d, 'held ' + type, width, height, slotAt),
    side === 'left' ? middle - width : middle,
    Math.round(sy) + 10 - above,
    fires,
    side === 'left',
  );
}

// ---- ground ----

const SAND = 256; // sand texture size in px; repeats every 16 tiles
const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export const bayer = (x: number, y: number) =>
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

// the sand's brightness: wind ripples with dark troughs.
// Whole numbers of waves per SAND pixels, so the texture tiles seamlessly.
function sandLevel(px: number, py: number): number {
  const ripple = Math.sin(
    turn(17, py, SAND) + Math.sin(turn(2, px, SAND) + turn(1, py, SAND)) * 2.6,
  );
  if (ripple < -0.975) return 2.27;
  if (ripple < -0.93) return 2.5; // the only dither: soft edges on the troughs
  return noise(px, py) > 0.987 ? 2.2 : 2.75;
}

const sandSlot = (px: number, py: number) =>
  shade(sandLevel(px, py), px, py) > 2 ? 's' : 'S';

// sand in its day color around the fire at tile (x,y), see LIT
function litSand(
  display: DisplaySettings,
  type: Fire['type'],
  x: number,
  y: number,
): HTMLCanvasElement {
  const period = SAND / TILE;
  const left = ((x - FIRE_REACH + period) % period) * TILE,
    top = ((y - FIRE_REACH + period) % period) * TILE;
  return bake(
    { ...display, night: false },
    `${type} sand ${left},${top}`,
    GLOW,
    GLOW,
    (px, py) => (LIT.sand(type, px, py) ? sandSlot(left + px, top + py) : '.'),
  );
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
    if (material === 'soil') return py % 5 === 0 || n > 0.9 ? 'w' : 'W';
    if (edge < 0) return '.';
    if (material === 'dirt')
      return Math.min(edge / 5, 0.55) > bayer(px, py) ? 'w' : '.';
    if (edge === 0) return '0';
    // the front of the rock, seen below its flat top
    if (!(joins & DOWN) && py > 8) return 'R';
    if (!(joins & UP) && py === 2 && px % 4 === 2) return 'q';
    const crack = 8 + Math.round(Math.sin(px * 0.35 + variant * 2) * 2);
    if (py === crack && noise(px >> 2, variant) > 0.45) return 'R';
    const rough = noise((px >> 1) + variant * 8, py >> 1) > 0.9;
    return rough && bayer(px, py) < 0.4 ? 'R' : 'r';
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
    if (d < 0.5) return 'S'; // wet sand
    if (d < 0.58) return '5';
    if (d < 0.9 && depth(px, py - 4) < 0.56) return 'B'; // shaded far bank
    const gx = col * TILE + px,
      gy = row * TILE + py,
      size = WATER * TILE;
    const ripple = Math.sin(
      turn(11, gy, size) + Math.sin(turn(1, gx, size)) * 1.6,
    );
    if (ripple > 0.93 && noise(gx >> 3, gy >> 1) > 0.55) return '5';
    return shade(1.66, px, py) === 1 ? 'B' : 'b';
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
  const fires: Fire[] = [];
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
    paint(
      ctx,
      display,
      (d) => groundTile(d, material, joins, variant),
      x * TILE,
      y * TILE,
      fires,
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
    if (type !== 'campfire' && type !== 'furnace') return;
    const shadow =
      display.night && display.lighting ? fireShadow(obstacles, x, y) : null;
    fires.push({ type, x: x * TILE, y: y * TILE, shadow });
  });
  if (display.night && display.lighting) {
    // all the reddish glow first, so it can't cover another fire's bright sand
    for (const { type, x, y, shadow } of fires)
      ctx.drawImage(
        withShadow(
          shadow,
          `${type} glow`,
          bake(display, `${type} glow`, GLOW, GLOW, (px, py) =>
            fireLight(FIRE_RADIUS[type], px, py) * 2 > bayer(px, py)
              ? 'f'
              : '.',
          ),
        ),
        x - FIRE_REACH * TILE,
        y - FIRE_REACH * TILE,
      );
    for (const { type, x, y, shadow } of fires) {
      const period = SAND / TILE;
      ctx.drawImage(
        withShadow(
          shadow,
          `${type} sand ${(x / TILE) % period},${(y / TILE) % period}`,
          litSand(display, type, x / TILE, y / TILE),
        ),
        x - FIRE_REACH * TILE,
        y - FIRE_REACH * TILE,
      );
    }
  }
  eachTile(1, (x, y) => {
    if (at(x, y) !== 'stone') return;
    paint(
      ctx,
      display,
      (d) => bake(d, 'stone shadow', TILE, TILE - 1, () => 'S'),
      x * TILE + 3,
      y * TILE + 4,
      fires,
      false,
      'sand',
    );
  });

  eachTile(0, (x, y) => {
    const type = at(x, y);
    const floorType = floor.get(x + ',' + y);
    let near = '';
    for (let ny = y - 1; ny <= y + 1; ny++)
      for (let nx = x - 1; nx <= x + 1; nx++)
        near += map[ny]?.[nx] === OASIS ? '1' : '0';
    if (near.includes('1'))
      paint(
        ctx,
        display,
        (d) => waterTile(d, near, x, y),
        x * TILE,
        y * TILE,
        fires,
      );
    if (floorType)
      tile(floorType, x, y, (nx, ny) => floor.get(nx + ',' + ny) === floorType);
    if (!type) return;
    if (type === 'stone')
      return tile('stone', x, y, (nx, ny) => at(nx, ny) === 'stone');
    if (type !== 'reed') drawShadow(ctx, display, x * TILE, y * TILE, fires);
    if (type !== 'tree' && type !== 'campfire' && type !== 'furnace')
      drawSprite(ctx, display, type, x * TILE, y * TILE, fires);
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
