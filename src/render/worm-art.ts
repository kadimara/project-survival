// Draws the sandworm (systems/worm.ts). It's far too big for a text sprite,
// so its pictures are computed: a grid of color slots, like the sprites, that
// is only redrawn every FRAME_MS and then painted in the current palette.
import type { Enemy, GameState, Point, WormAttack } from '../types/types';
import {
  HIT_FLASH_MS,
  TICK_MS,
  TILE,
  WORM_CHARGE,
  WORM_MOUTH,
} from '../constants';
import { chargeX } from '../state/state';
import { mulberry32, OASIS } from '../worldgen/worldgen';
import { lightOf, paint, palette, type Fire, type Look } from './pixel-art';

const FRAME_MS = 80;
const CRACKS = 34;
const TALL = 60; // px that a charging worm rises above the sand
const MOUTH = 42;
const FLATTEN = 0.78; // circles on the ground look like ellipses
const CHUNK = 4; // pixel size in the blocky style

class Picture {
  left: number;
  top: number;
  w: number;
  h: number;
  slots: string[];

  // (left,top) is its corner in the world, in px
  constructor(left: number, top: number, w: number, h: number) {
    this.left = Math.round(left);
    this.top = Math.round(top);
    this.w = Math.ceil(w);
    this.h = Math.ceil(h);
    this.slots = new Array<string>(this.w * this.h).fill('.');
  }

  set(x: number, y: number, slot: string): void {
    const px = Math.floor(x - this.left),
      py = Math.floor(y - this.top);
    if (px >= 0 && py >= 0 && px < this.w && py < this.h)
      this.slots[py * this.w + px] = slot;
  }

  // slotAt gets the distance from the middle, 1 being the edge
  ellipse(
    cx: number,
    cy: number,
    rx: number,
    ry: number,
    slotAt: (x: number, y: number, d: number) => string | null,
  ): void {
    for (let y = Math.floor(cy - ry); y <= cy + ry; y++)
      for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
        const d = Math.hypot((x - cx) / rx, (y - cy) / ry);
        const slot = d <= 1 && slotAt(x, y, d);
        if (slot) this.set(x, y, slot);
      }
  }
}

const mod1 = (v: number) => v - Math.floor(v);
const ease = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  return c * c * (3 - 2 * c);
};

// thin teeth around the throat, like a brush. How far each one reaches in;
// some are broken off
const teethRng = mulberry32(8);
const TEETH = Array.from({ length: 64 }, () =>
  teethRng() < 0.14 ? 0.14 + teethRng() * 0.1 : 0.42 + teethRng() * 0.1,
);

// the inside of the mouth: `turn` goes around it, `d` is 1 at the lips
function mouthSlot(turn: number, d: number, open: number): string {
  if (d > 0.95) return '0';
  const at = mod1(turn) * TEETH.length,
    k = Math.floor(at);
  const reach = TEETH[k] + (1 - open) * 0.5;
  if (d < 0.95 - reach) return '0';
  if (at - k > 0.62) return d > 0.66 ? 'W' : '0';
  return d > 0.8 || k % 4 === 0 ? 'S' : 's';
}

// cracked hide, in patches
function hideSlot(x: number, y: number, light: boolean): string {
  const patch = Math.sin(x * 0.55 + Math.sin(y * 0.4) * 2) * Math.sin(y * 0.7);
  if (patch > 0.86) return '0';
  if (light && patch > 0.3) return 'S'; // sand on its back
  return patch > (light ? -0.25 : 0.5) ? 'w' : 'W';
}

// cracks in sinking sand, where it's about to come up
function drawCracks(pic: Picture, { x, y }: Point, size: number): void {
  if (size <= 0) return;
  const rng = mulberry32(5);
  const r = CRACKS * size;
  pic.ellipse(x, y, r * 1.6, r * 1.1, (_x, _y, d) =>
    d > 0.94 || (d > 0.68 && d < 0.74) ? 'S' : null,
  );
  pic.ellipse(x, y, r * 0.6, r * 0.4, (px, py, d) =>
    d > 0.84 || (Math.floor(px) * 7 + Math.floor(py) * 5) % 11 < 4 ? '0' : 'W',
  );
  for (let i = 0; i < 10; i++) {
    let angle = (i / 10) * Math.PI * 2,
      px = x + r * 0.5 * Math.cos(angle),
      py = y + r * 0.35 * Math.sin(angle);
    for (let k = 0; k < r * 0.8; k++) {
      angle += rng() * 0.5 - 0.25;
      px += Math.cos(angle);
      py += Math.sin(angle) * 0.8;
      pic.set(px, py, '0');
    }
  }
}

const middle = ({ x, y }: Point): Point => ({
  x: (x + 0.5) * TILE,
  y: (y + 0.6) * TILE,
});

// how ragged each edge of the pit is, per piece of its circumference
const ragged = (seed: number, pieces: number, depth: number) => {
  const rng = mulberry32(seed);
  const at = Array.from({ length: pieces }, () => 1 - rng() * depth);
  return (turn: number) => at[Math.floor(mod1(turn) * pieces)];
};
// the pit goes down in ledges: size, how much lower it lies in px, its edge
const LEDGES = [
  { size: 1, drop: 0, edge: ragged(3, 23, 0.1) },
  { size: 0.82, drop: 3, edge: ragged(4, 19, 0.09) },
  { size: 0.68, drop: 6, edge: ragged(6, 29, 0.05) },
];

// the mouth from above: the sand itself breaks open in slabs and ledges, with
// the teeth and the throat at the bottom
function drawPit(
  pic: Picture,
  x: number,
  y: number,
  size: number,
  open: number,
): void {
  const grown = size / MOUTH;
  // how far inside a ledge a pixel is: 1 at its edge, 0 in the middle
  const within = (px: number, py: number, level: number, lower = 0) => {
    const { size: share, drop, edge } = LEDGES[level];
    const dx = (px - x) / (size * share),
      dy = (py - y - (drop + lower) * grown) / (size * share * FLATTEN);
    return Math.hypot(dx, dy) / edge(Math.atan2(dy, dx) / 2 / Math.PI);
  };
  pic.ellipse(x, y, size, size * FLATTEN, (px, py) => {
    if (within(px, py, 0) > 1) return null;
    for (const level of [2, 1, 0]) {
      const d = within(px, py, level);
      if (d > 1) continue;
      // the wall below the far edge, which is the only one in sight
      if (within(px, py, level, 5) > 1)
        return within(px, py, level, 2) > 1 ? '0' : 'W';
      if (level === 2) {
        const dy = (py - y) / FLATTEN;
        return mouthSlot(Math.atan2(dy, px - x) / 2 / Math.PI, d, open);
      }
      if (d > 0.96) return 'S';
      // layers in the sand
      const layer = Math.sin(d * 60 + Math.sin(px * 0.3) + py * 0.2);
      return level ? (layer > 0.2 ? 'S' : 'w') : layer > 0.75 ? 'S' : 's';
    }
    return null;
  });
  // cracks that run on into the sand around it
  const rng = mulberry32(12);
  for (let i = 0; i < 13; i++) {
    let angle = ((i + rng() * 0.6) / 13) * Math.PI * 2;
    let r = size * 0.93;
    for (const end = size * (1.12 + rng() * 0.35); r < end; r++) {
      angle += (rng() - 0.5) * 0.09;
      const px = x + r * Math.cos(angle),
        py = y + r * FLATTEN * Math.sin(angle);
      pic.set(px, py, r < size * 1.15 ? '0' : 'W');
      pic.set(px, py + 1, 'S');
    }
  }
}

function mouthGround(attack: WormAttack, t: number): Picture {
  const { x, y } = middle(attack);
  const w = (WORM_MOUTH.reach * 2 + 1) * TILE;
  const h = Math.ceil(w * FLATTEN);
  const pic = new Picture(x - w / 2, y - h / 2, w, h);
  const shutting = (attack.endsAt - attack.startsAt - t) / WORM_MOUTH.shut;
  const wide =
    Math.min(ease((t + 0.5) / WORM_MOUTH.open), ease(shutting)) * (w / 2);
  const mouth =
    Math.min(ease((t - 1) / (WORM_MOUTH.open - 1)), ease(shutting)) * MOUTH;
  if (wide > 4)
    // streaks of sand that run to the mouth, darker and denser close to it
    pic.ellipse(x, y, wide, wide * FLATTEN, (px, py, d) => {
      const r = d * wide;
      if (r < mouth * 0.9) return null;
      const turn =
        mod1(Math.atan2((py - y) / FLATTEN, px - x) / 2 / Math.PI) * 56;
      const k = Math.floor(turn),
        off = Math.abs(turn - k - 0.5);
      const v = mod1(Math.log(r / 20 + 0.2) * 1.7 + t * 0.53 + k * 0.618);
      if (v < 0.42 && off < Math.min(0.5, 16 / (r + 1)) * (1 - d * 0.35))
        return v < 0.2 && d < 0.68 ? 'W' : 'S';
      return d > 0.975 && k % 3 ? 'S' : null;
    });
  if (mouth > 3) drawPit(pic, x, y, mouth, 0.9 + 0.1 * Math.sin(t * 2.8));
  else drawCracks(pic, { x, y }, ease((t + 1) / 3) * 0.7);
  return pic;
}

// it breaks out of the sand, rushes past with its mouth in front and its back
// sloping down behind it, and dives: first the head, then the hump of its back
function chargeBody(attack: WormAttack, t: number): Picture {
  const { charge } = attack;
  const run = t - WORM_CHARGE.warn;
  const headX = (chargeX(attack, t) + 0.5) * TILE;
  const ground = middle(attack).y + 4;
  const pic = new Picture(headX - 190, ground - 90, 380, 115);
  if (run <= 0) return pic;
  const left = WORM_CHARGE.run - run;
  const up = ease(run / 3 + 0.12);
  const dive = ease(1 - (left - 1) / (WORM_CHARGE.dive - 1));
  const high = TALL * up * (1 - ease(1 - left / 2.5));
  const head = TALL * up * (1 - dive);
  const long = 50 + 95 * up;
  const slope = 1.4 - 0.9 * up; // steep at first, then a long flat back
  const back = (s: number) => {
    const u = s / long;
    return u < 0 || u > 1
      ? 0
      : (1 - dive) * high * (1 - u) ** slope +
          dive * high * 0.75 * Math.sin(Math.PI * u) ** 0.7;
  };
  const wide = 6 + 18 * (head / TALL); // the mouth, seen almost from the side
  // dust thrown up by the head, left behind while it moves on
  const dust = mulberry32(21);
  for (let i = 0; i < 14; i++) {
    const age = mod1(t * 0.3 + dust());
    const r = (4 + 7 * dust()) * up * (0.5 + age);
    pic.ellipse(
      headX + charge * (wide + 6 - age * 50) + dust() * 10,
      ground + 3 - age * (6 + dust() * 18),
      r,
      r * 0.8,
      (px, py, d) =>
        // thins out dot by dot
        (px + py) % 2 === 0 && d < 1 - age * 0.6
          ? d > 0.55
            ? 'S'
            : 's'
          : null,
    );
  }
  for (let s = 0; s <= long; s++) {
    const h = back(s) + Math.sin(s * 0.48);
    for (let y = 0; y < h; y++) {
      const v = y / h;
      // the rings of its body bend like the edge of the mouth
      const ring = (s + wide * Math.sqrt(1 - v * v)) % 13;
      pic.set(
        headX - charge * s,
        ground - y,
        h - y < 1.5 || ring < 1.5
          ? '0'
          : ring < 4 && v > 0.25
            ? 'w'
            : hideSlot(s, y, v > 0.8),
      );
    }
  }
  if (head > 6)
    pic.ellipse(headX, ground, wide, head + 5, (x, y, d) => {
      if (y > ground) return null;
      if (d > 0.95) return '0';
      if (d > 0.82)
        return hideSlot(x - headX, y - ground, y < ground - head / 2);
      const turn =
        Math.atan2((y - ground) / (head + 5), (x - headX) / wide) / 2 / Math.PI;
      return mouthSlot(turn, d / 0.82, 0.9 + 0.1 * Math.sin(t * 2.4));
    });
  // sand heaped up along it
  const rng = mulberry32(1);
  for (let s = -wide - 10; s <= long + 8; s++) {
    const heap = Math.min(1, back(Math.max(0, Math.min(long, s))) / 24 + 0.15);
    const top = ground - rng() * 5 * heap;
    for (let y = top; y <= ground + 7 * heap; y++)
      pic.set(headX - charge * s, y, y > top + 3 + rng() * 3 ? 'S' : 's');
  }
  return pic;
}

// the sand that shakes along the way it will go, and the furrow behind it
function chargeGround(attack: WormAttack, t: number): Picture {
  const { charge } = attack;
  const { x, y } = middle(attack);
  const length = WORM_CHARGE.run * WORM_CHARGE.speed * TILE;
  const pic = new Picture(
    x - 60 - (charge < 0 ? length : 0),
    y - 45,
    length + 120,
    90,
  );
  const gone = Math.abs(chargeX(attack, t) - attack.x) * TILE;
  const rng = mulberry32(Math.floor(t * 3)); // jumps about
  for (let s = gone; s < length * ease((t + 1) / WORM_CHARGE.warn); s += 3) {
    const side = rng() * 2 - 1;
    const px = x + charge * s,
      py = y + side * 22;
    for (let k = 0; k < 3; k++) pic.set(px + k, py, 'W');
    pic.set(px + 1, py + 1, 'S');
  }
  const fade = 1 - ease(t - WORM_CHARGE.warn - WORM_CHARGE.run + 1);
  for (let s = 0; s < gone; s += 5) {
    const r = Math.min(20, 8 + s * 0.3) * fade;
    pic.ellipse(x + charge * s, y + 4, r, r * 0.45, (_x, _y, d) =>
      d > 0.7 ? 'S' : 's',
    );
  }
  if (t < WORM_CHARGE.warn)
    drawCracks(pic, { x, y }, ease((t + 1) / WORM_CHARGE.warn));
  return pic;
}

// a ridge of sand that moves over the worm while it swims
function ridge(worm: Enemy): Picture {
  const px = worm.px / TILE,
    py = worm.py / TILE;
  const path = [...worm.worm!.trail, { x: px, y: py }].map(middle);
  const xs = path.map((p) => p.x),
    ys = path.map((p) => p.y);
  const left = Math.min(...xs) - 34,
    top = Math.min(...ys) - 30;
  const pic = new Picture(
    left,
    top,
    Math.ceil(Math.max(...xs) - left + 34),
    Math.ceil(Math.max(...ys) - top + 30),
  );
  const dots = path.slice(1).flatMap((p, i) =>
    Array.from({ length: 12 }, (_, k) => ({
      x: path[i].x + ((p.x - path[i].x) * (k + 1)) / 12,
      y: path[i].y + ((p.y - path[i].y) * (k + 1)) / 12,
    })),
  );
  dots.forEach((p, i) => {
    const r = 22 * (0.35 + (0.65 * (i + 1)) / dots.length);
    pic.ellipse(p.x, p.y + 2, r + 3, r * 0.7 + 3, () => 'S');
    pic.ellipse(p.x, p.y - r * 0.35, r, r * 0.7, (_x, y, d) =>
      d > 0.86 && y > p.y - r * 0.35 ? 'S' : 's',
    );
  });
  return pic;
}

// nothing on the ground shows on top of water, rocks or plants
function clearBlocked(state: GameState, pic: Picture): Picture {
  const { left, top, w, h } = pic;
  for (let ty = Math.floor(top / TILE); ty * TILE < top + h; ty++)
    for (let tx = Math.floor(left / TILE); tx * TILE < left + w; tx++) {
      const water = state.map[ty]?.[tx] === OASIS;
      if (!water && !state.obstacles.has(tx + ',' + ty)) continue;
      for (let y = 0; y < TILE; y++)
        for (let x = 0; x < TILE; x++)
          pic.set(tx * TILE + x, ty * TILE + y, '.');
    }
  return pic;
}

interface Kept {
  key: string;
  picture: Picture;
  canvases: Map<string, HTMLCanvasElement>;
}
const kept: Record<string, Kept> = {};

function toCanvas(
  { w, h, slots }: Picture,
  look: Look,
  flash: boolean,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(w, h);
  const colors = Object.fromEntries(
    Object.entries(palette(look)).map(([slot, hex]) => [
      slot,
      [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)),
    ]),
  );
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const slot = look.pixelArt
        ? slots[y * w + x]
        : slots[(y - (y % CHUNK)) * w + x - (x % CHUNK)];
      if (slot === '.') continue;
      const skin = slot === 'w' || slot === 'W';
      image.data.set(
        [...colors[flash && skin ? '5' : slot], 255],
        (y * w + x) * 4,
      );
    }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function show(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  name: string,
  key: string,
  draw: () => Picture,
  camX: number,
  camY: number,
  fires: Fire[],
  flash = false,
): void {
  if (kept[name]?.key !== key)
    kept[name] = { key, picture: draw(), canvases: new Map() };
  const { picture, canvases } = kept[name];
  const { display } = state.refs;
  paint(
    ctx,
    // the blocky style has no night colors, only darkness on top
    display.pixelArt ? display : { ...display, night: false },
    (look) => {
      const id = `${lightOf(look)} ${look.pixelArt} ${flash}`;
      if (!canvases.has(id)) canvases.set(id, toCanvas(picture, look, flash));
      return canvases.get(id)!;
    },
    picture.left - camX,
    picture.top - camY,
    fires,
    false,
    name === 'ground' ? 'sand' : 'things',
  );
}

const frameOf = (attack: WormAttack, now: number) =>
  Math.max(0, Math.floor((now - attack.began) / FRAME_MS));
const isFlashing = (worm: Enemy, now: number) =>
  now < worm.flashUntil && worm.flashUntil - now <= HIT_FLASH_MS;

// everything that lies flat on the ground: ridge, cracks, open mouth
export function drawWormGround(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  worm: Enemy,
  camX: number,
  camY: number,
  now: number,
  fires: Fire[],
): void {
  const { attack } = worm.worm!;
  const far = TILE * 12;
  if (
    worm.px - camX < -far ||
    worm.py - camY < -far ||
    worm.px - camX > state.VP_W * TILE + far ||
    worm.py - camY > state.VP_H * TILE + far
  )
    return;
  if (!attack) {
    if (worm.worm!.trail.length)
      show(
        ctx,
        state,
        'ground',
        `ridge ${Math.floor(now / FRAME_MS)}`,
        () => clearBlocked(state, ridge(worm)),
        camX,
        camY,
        fires,
      );
    return;
  }
  const frame = frameOf(attack, now);
  const t = (frame * FRAME_MS) / TICK_MS;
  show(
    ctx,
    state,
    'ground',
    `${attack.began} ${frame}`,
    () =>
      clearBlocked(
        state,
        attack.charge ? chargeGround(attack, t) : mouthGround(attack, t),
      ),
    camX,
    camY,
    fires,
    isFlashing(worm, now),
  );
}

export function drawWormBody(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  worm: Enemy,
  camX: number,
  camY: number,
  now: number,
  fires: Fire[],
): void {
  const attack = worm.worm!.attack!;
  const frame = frameOf(attack, now);
  show(
    ctx,
    state,
    'body',
    `${attack.began} ${frame}`,
    () => chargeBody(attack, (frame * FRAME_MS) / TICK_MS),
    camX,
    camY,
    fires,
    isFlashing(worm, now),
  );
}

// in the dark, red dots show where it's going to open or charge
export function drawWormWarning(
  ctx: CanvasRenderingContext2D,
  state: GameState,
  worm: Enemy,
  camX: number,
  camY: number,
  now: number,
): void {
  const { attack } = worm.worm!;
  const { display } = state.refs;
  if (!attack || !display.night) return;
  const t = (now - attack.began) / TICK_MS;
  if (t > (attack.charge ? WORM_CHARGE.warn + 2 : WORM_MOUTH.open)) return;
  const { x, y } = middle(attack);
  ctx.fillStyle = palette(display).e;
  if (attack.charge) {
    for (let s = 0; s < WORM_CHARGE.run * WORM_CHARGE.speed * TILE; s += 12)
      for (const side of [-24, 24])
        ctx.fillRect(
          Math.round(x + attack.charge * s) - camX,
          Math.round(y + side) - camY,
          2,
          1,
        );
    return;
  }
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    ctx.fillRect(
      Math.round(x + MOUTH * Math.cos(angle)) - camX,
      Math.round(y + MOUTH * FLATTEN * Math.sin(angle)) - camY,
      2,
      1,
    );
  }
}
