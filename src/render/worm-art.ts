// Draws the sandworm (systems/worm.ts). It's far too big for a text sprite,
// so its pictures are computed: a grid of color slots, like the sprites, that
// is only redrawn every FRAME_MS and then painted in the current palette.
import type { Enemy, GameState, Point, WormAttack } from '../types/types';
import {
  HIT_FLASH_MS,
  TICK_MS,
  TILE,
  WORM_JUMP,
  WORM_JUMP_RADIUS,
  WORM_MOUTH,
} from '../constants';
import { mulberry32, OASIS } from '../worldgen/worldgen';
import { lightOf, paint, palette, type Fire, type Look } from './pixel-art';

const FRAME_MS = 80;
const CRACKS = 34;
const WIDE = 58; // px from the middle of the head to its side
const TALL = 66; // px of the head above the sand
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

// sand thrown up around a hole, `t` frames ago
function drawDebris(pic: Picture, { x, y }: Point, t: number): void {
  if (t < 0 || t > 14) return;
  const rng = mulberry32(9);
  for (let i = 0; i < 60; i++) {
    const angle = rng() * Math.PI * 2,
      speed = 2 + rng() * 4,
      up = (3 + rng() * 5) * t - 0.75 * t * t;
    const slot = rng() < 0.7 ? 'W' : 'S';
    if (up < 0) continue;
    const px = x + Math.cos(angle) * (WIDE * 0.7 + speed * t),
      py = y + Math.sin(angle) * (12 + speed * 0.7 * t) - up;
    for (const dx of [0, 1]) {
      pic.set(px + dx, py, slot);
      pic.set(px + dx, py + 1, 'S');
    }
  }
}

const middle = ({ x, y }: Point): Point => ({
  x: (x + 0.5) * TILE,
  y: (y + 0.6) * TILE,
});

const AIR = WORM_JUMP.warn + WORM_JUMP.air;

// where the head is; `t` is in ticks since the attack started
function headAt(attack: WormAttack, t: number): Point {
  const a = middle(attack.from),
    b = middle(attack);
  const k = ease((t - WORM_JUMP.warn) / WORM_JUMP.air);
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

// clouds of dust on both sides of the head
function drawDust(pic: Picture, { x, y }: Point, t: number, size: number) {
  const rng = mulberry32(21);
  for (let i = 0; i < 16; i++) {
    const side = i % 2 ? 1 : -1;
    const age = mod1(t * 0.22 + rng());
    const r = (5 + 9 * rng()) * size * (0.5 + age);
    pic.ellipse(
      x + side * (WIDE * 0.8 + rng() * 14 + age * 16),
      y - 2 - age * (16 + rng() * 22),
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
}

// the head, seen from the front: it only ever comes half out of the sand
function headBody(attack: WormAttack, t: number): Picture {
  const at = headAt(attack, t);
  const pic = new Picture(at.x - 100, at.y - 90, 200, 120);
  const moving = t - WORM_JUMP.warn;
  if (moving < 0) return pic;
  const sinking = (t - AIR - WORM_JUMP.slide) / WORM_JUMP.sink;
  // half up while it charges, all the way up for the bite
  const up =
    (0.62 * ease(moving + 0.4) + 0.38 * ease(t - AIR + 1)) *
    (1 - ease(sinking));
  const open = t < AIR ? 1 : 0.8 + 0.2 * Math.sin(t * 2.4);
  const ground = at.y + 6;
  const base = ground + (1 - up) * TALL; // the middle of the dome
  for (let y = Math.floor(base - TALL); y <= ground; y++)
    for (let x = Math.floor(at.x - WIDE); x <= at.x + WIDE; x++) {
      const dx = x - at.x,
        dy = y - base;
      const bump = 1.5 * Math.sin(dx * 0.3) + Math.sin(dy * 0.5);
      const d = Math.hypot(dx / (WIDE + bump), dy / (TALL + bump));
      if (d > 1) continue;
      const mx = dx / (WIDE * 0.78),
        my = (dy + TALL * 0.16) / (TALL * 0.68);
      const inside = Math.hypot(mx, my);
      pic.set(
        x,
        y,
        d > 0.97
          ? '0'
          : inside < 1
            ? mouthSlot(Math.atan2(my, mx) / 2 / Math.PI, inside, open)
            : inside < 1.1
              ? '0' // the shadow under the lip
              : hideSlot(dx, dy, dy < -TALL * 0.55 && d > 0.85),
      );
    }
  // sand heaped up in front of it
  const rng = mulberry32(1);
  for (let dx = -WIDE - 8; dx <= WIDE + 8; dx++) {
    const heap = Math.sqrt(Math.max(0, 1 - (dx / (WIDE + 9)) ** 2)) * up;
    const top = ground - 1 - rng() * 4 * heap;
    for (let y = top; y <= ground + 9 * heap; y++)
      pic.set(at.x + dx, y, y > top + 3 + rng() * 3 ? 'S' : 's');
  }
  drawDust(pic, { x: at.x, y: ground }, t, up);
  const frames = TICK_MS / FRAME_MS;
  drawDebris(pic, at, (t - AIR) * frames);
  return pic;
}

function jumpGround(attack: WormAttack, t: number): Picture {
  const a = middle(attack.from),
    b = middle(attack);
  const pic = new Picture(
    Math.min(a.x, b.x) - 70,
    Math.min(a.y, b.y) - 55,
    Math.abs(a.x - b.x) + 140,
    Math.abs(a.y - b.y) + 110,
  );
  const total = AIR + WORM_JUMP.slide + WORM_JUMP.sink;
  const fade = 1 - ease(t - total + 1);
  // the furrow behind it
  if (t >= WORM_JUMP.warn) {
    const at = headAt(attack, t);
    for (let i = 0; i <= 40; i++) {
      const k = i / 40;
      const r = WIDE * (0.45 + 0.35 * k) * fade;
      pic.ellipse(
        a.x + (at.x - a.x) * k,
        a.y + (at.y - a.y) * k + 4,
        r,
        r * 0.4,
        (_x, _y, d) => (d > 0.6 ? 'S' : 's'),
      );
    }
  }
  // where it's going to bite
  if (t < AIR) {
    const r = WORM_JUMP_RADIUS * TILE * ease((t + 1) / AIR) + 1;
    pic.ellipse(b.x, b.y, r, r * FLATTEN, (_x, _y, d) =>
      d > 0.93 ? 'W' : 'S',
    );
  }
  if (t < WORM_JUMP.warn) drawCracks(pic, a, ease((t + 1) / WORM_JUMP.warn));
  return pic;
}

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

// everything that lies flat on the ground: ridge, cracks, shadow, open mouth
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
        attack.kind === 'jump' ? jumpGround(attack, t) : mouthGround(attack, t),
      ),
    camX,
    camY,
    fires,
    attack.kind === 'mouth' && isFlashing(worm, now),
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
    () => headBody(attack, (frame * FRAME_MS) / TICK_MS),
    camX,
    camY,
    fires,
    isFlashing(worm, now),
  );
}

// in the dark, a red edge shows where it's going to land or open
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
  const jump = attack.kind === 'jump';
  if (t > (jump ? AIR : WORM_MOUTH.open)) return;
  const { x, y } = middle(attack);
  const r = jump ? WORM_JUMP_RADIUS * TILE : MOUTH;
  ctx.fillStyle = palette(display).e;
  for (let i = 0; i < 24; i++) {
    const angle = (i / 24) * Math.PI * 2;
    ctx.fillRect(
      Math.round(x + r * Math.cos(angle)) - camX,
      Math.round(y + r * FLATTEN * Math.sin(angle)) - camY,
      2,
      1,
    );
  }
}
