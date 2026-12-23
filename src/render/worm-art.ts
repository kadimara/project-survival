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
const BODY = 31; // px from the middle of the body to its side
const HEAD = 37;
const MOUTH = 42;
const FLATTEN = 0.78; // circles on the ground look like ellipses
const HEIGHT = 74; // of the curve that a jump follows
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

// rings of teeth: how far out they start, how long they are, and per tooth
// how much of it is left (some are broken off or gone)
const teethRng = mulberry32(8);
const LEFT = [1, 1, 1, 1, 0.9, 0.8, 0.55, 0.4, 0];
const ring = (start: number, length: number, count: number) => ({
  start,
  length,
  left: Array.from(
    { length: count },
    () => LEFT[Math.floor(teethRng() * LEFT.length)],
  ),
});
const HEAD_TEETH = [ring(0.8, 0.3, 18), ring(0.5, 0.22, 11)];
const MOUTH_TEETH = [
  ring(0.8, 0.24, 22),
  ring(0.55, 0.2, 16),
  ring(0.33, 0.13, 10),
];

// a round mouth looking along `angle`; `open` goes from 0 (shut) to 1
function drawMouth(
  pic: Picture,
  cx: number,
  cy: number,
  r: number,
  angle: number,
  open: number,
  squash: number,
  teeth: typeof HEAD_TEETH,
  bite = 0,
): void {
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  const scale = 0.18 + 0.82 * open;
  pic.ellipse(cx, cy, r, r, (x, y) => {
    const u = ((x - cx) * cos + (y - cy) * sin) / squash / r,
      v = ((y - cy) * cos - (x - cx) * sin) / r;
    const d = Math.hypot(u, v);
    if (d > 1) return null;
    if (d > 1 - 1.6 / r) return '0';
    const turn = Math.atan2(v, u) / 2 / Math.PI;
    const inside = d / scale;
    if (inside > 0.8) {
      // folds in the lips while they close
      const fold = Math.abs(mod1(turn * 7) - 0.5) < 0.09 * (1 - open);
      if (open < 0.9 && fold && d < 0.85) return '0';
      return (y - cy) / r < -0.1 ? 'w' : 'W';
    }
    for (const [i, { start, length, left }] of teeth.entries()) {
      const at = turn * left.length + i / 2,
        across = mod1(at) - 0.5,
        along = (start - inside) / (length + (i % 2 ? -bite : bite));
      const whole = left[Math.floor(mod1(at / left.length) * left.length)];
      // a broken tooth ends in a slant
      const end = whole - (whole < 0.7 && across > 0 ? 0.12 : 0);
      if (along >= 0 && along < end && Math.abs(across) < 0.4 * (1 - along))
        return across > 0.1 || along < 0.14 ? 'S' : 's';
    }
    return inside > 0.56 && inside < 0.74 ? 'e' : '0';
  });
}

// a hole the body goes through: the back goes behind it, the heap in front
function drawHole(pic: Picture, { x, y }: Point, back: boolean): void {
  const rx = BODY + 9,
    ry = 13;
  if (back) {
    pic.ellipse(x, y, rx + 7, ry + 5, () => 'S');
    pic.ellipse(x, y, rx, ry, () => '0');
    return;
  }
  const rng = mulberry32(1);
  for (let dx = -rx - 5; dx <= rx + 5; dx++) {
    const heap = 1 - (dx / (rx + 6)) ** 2;
    const top =
      y + ry * Math.sqrt(Math.max(0, 1 - (dx / rx) ** 2)) - 4 - rng() * 3;
    for (let py = top; py <= y + (ry + 6) * heap; py++)
      pic.set(x + dx, py, py > top + 2 + rng() * 2 ? 'S' : 's');
  }
}

// cracks in sinking sand, where it's about to come up
function drawCracks(pic: Picture, { x, y }: Point, size: number): void {
  if (size <= 0) return;
  const rng = mulberry32(5);
  const r = BODY * size;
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
    const px = x + Math.cos(angle) * (BODY + speed * t),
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

function jumpCurve(a: Point, b: Point): Point[] {
  const dx = b.x - a.x;
  const steps = 260;
  const mix = (t: number, p: number[]) =>
    (1 - t) ** 3 * p[0] +
    3 * (1 - t) ** 2 * t * p[1] +
    3 * (1 - t) * t * t * p[2] +
    t ** 3 * p[3];
  return Array.from({ length: steps + 1 }, (_, i) => ({
    x: mix(i / steps, [a.x, a.x + dx * 0.06, b.x - dx * 0.2, b.x]),
    y: mix(i / steps, [a.y, a.y - HEIGHT, b.y - HEIGHT, b.y]),
  }));
}

const AIR = WORM_JUMP.warn + WORM_JUMP.air;

// `t` is in ticks since the attack started
function jumpBody(attack: WormAttack, t: number): Picture {
  const a = middle(attack.from),
    b = middle(attack);
  const left = Math.min(a.x, b.x) - 90,
    top = Math.min(a.y, b.y) - 110;
  const pic = new Picture(
    left,
    top,
    Math.abs(a.x - b.x) + 180,
    Math.ceil(Math.abs(a.y - b.y)) + 160,
  );
  const out = (t - WORM_JUMP.warn) / WORM_JUMP.air;
  if (out < 0) return pic;
  const curve = jumpCurve(a, b);
  const points = curve.slice(0, Math.max(4, Math.ceil(curve.length * out)));
  const landed = out >= 0.93;
  const sunk = ease((t - AIR - WORM_JUMP.slide) / WORM_JUMP.sink) * 95;
  const holes = landed ? [a, b] : [a];
  for (const hole of holes) drawHole(pic, hole, true);

  // it's longer than it shows: rings keep sliding by until it sinks
  let along = 0,
    previous = points[0];
  const lengthTo = points.map((p) => {
    along += Math.hypot(p.x - previous.x, p.y - previous.y);
    previous = p;
    return along;
  });
  const slid = Math.max(0, t - AIR) * 26;
  const ground = (x: number) =>
    a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x || 1) + 6;
  const plot = (x: number, y: number, slot: string) => {
    if (y + sunk <= ground(x)) pic.set(x, y + sunk, slot);
  };
  points.forEach((p, i) => {
    const from = points[Math.max(0, i - 2)],
      to = points[Math.min(points.length - 1, i + 2)];
    const n = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    const dx = (to.x - from.x) / n,
      dy = (to.y - from.y) / n;
    const RING = 13;
    const inRing = mod1((lengthTo[i] - along - slid) / RING) * RING;
    const r = BODY + 2 * Math.sin((inRing / RING) * Math.PI);
    for (let u = -r; u <= r; u += 0.5) {
      const f = u / r;
      // bends each ring, so that the body looks round
      const bend = Math.sqrt(Math.max(0, 1 - f * f)) * BODY * 0.28;
      const slot =
        Math.abs(u) > r - 1.5 || inRing < 1.2
          ? '0'
          : f * dx < -0.45 || (dy < 0 && f * -dy < -0.5)
            ? 'w'
            : 'W';
      plot(p.x - dy * u + dx * bend, p.y + dx * u + dy * bend, slot);
    }
  });
  if (!landed) {
    const head = points[points.length - 1],
      neck = points[points.length - 4];
    drawMouth(
      pic,
      head.x,
      head.y,
      HEAD,
      Math.atan2(head.y - neck.y, head.x - neck.x),
      Math.min(1, 0.35 + out * 1.6),
      0.62,
      HEAD_TEETH,
    );
  }
  for (const hole of holes) drawHole(pic, hole, false);
  const frames = TICK_MS / FRAME_MS;
  drawDebris(pic, a, (t - WORM_JUMP.warn) * frames);
  drawDebris(pic, b, (t - AIR) * frames);
  return pic;
}

function jumpGround(attack: WormAttack, t: number): Picture {
  const a = middle(attack.from),
    b = middle(attack);
  const pic = new Picture(
    Math.min(a.x, b.x) - 60,
    Math.min(a.y, b.y) - 45,
    Math.abs(a.x - b.x) + 120,
    Math.ceil(Math.abs(a.y - b.y)) + 90,
  );
  const total = AIR + WORM_JUMP.slide + WORM_JUMP.sink;
  const fade = 1 - ease((t - total + 1) / 1);
  // the shadow of the arc, and where it's going to land
  if (t >= WORM_JUMP.warn) {
    const reach = Math.min(1, (t - WORM_JUMP.warn) / WORM_JUMP.air);
    for (let i = 0; i <= 24; i++) {
      const k = (i / 24) * reach;
      pic.ellipse(
        a.x + (b.x - a.x) * k,
        a.y + (b.y - a.y) * k + 4,
        24 * fade,
        9 * fade,
        () => 'S',
      );
    }
  }
  const size = ease((t + 1) / AIR) * fade;
  pic.ellipse(
    b.x,
    b.y,
    WORM_JUMP_RADIUS * TILE * size + 1,
    WORM_JUMP_RADIUS * TILE * FLATTEN * size + 1,
    (_x, _y, d) => (d > 0.93 ? 'W' : 'S'),
  );
  if (t < WORM_JUMP.warn) drawCracks(pic, a, ease((t + 1) / WORM_JUMP.warn));
  return pic;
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
  if (mouth > 3)
    drawMouth(
      pic,
      x,
      y,
      mouth,
      Math.PI / 2,
      1,
      FLATTEN,
      MOUTH_TEETH,
      0.04 * Math.sin(t * 2.8), // the rings grind
    );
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
    () => jumpBody(attack, (frame * FRAME_MS) / TICK_MS),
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
