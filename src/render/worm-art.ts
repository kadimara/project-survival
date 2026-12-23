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
import { chargeAt } from '../state/state';
import { mulberry32, OASIS } from '../worldgen/worldgen';
import {
  bayer,
  glows,
  lightOf,
  paint,
  palette,
  sandSlot,
  type Fire,
  type Look,
} from './pixel-art';

const FRAME_MS = 80;
const CRACKS = 34;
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

// the same mouth, but smaller, so with fewer and bigger teeth
function jawSlot(turn: number, d: number, x: number, y: number): string {
  const at = mod1(turn) * 24,
    k = Math.floor(at);
  const along = (1 - d) / (TEETH[k] * 1.15); // 1 at the tip
  if (d < 0.95 && Math.abs(at - k - 0.5) < 0.46 * (1 - along) ** 0.6)
    return at - k < 0.6 ? 's' : 'S';
  return ramp('0W', d * 1.5 - 0.6, x, y); // the throat
}

// from dark to light, dithered in between
function ramp(slots: string, light: number, x: number, y: number): string {
  const level = Math.max(0, Math.min(0.999, light)) * (slots.length - 1);
  const i = Math.floor(level);
  return slots[level - i > 0.15 + bayer(x, y) * 0.7 ? i + 1 : i];
}

const GIRTH = 31; // px from the middle of its body to its skin
const LONG = 180; // px of it that sticks out of the sand
const SLANT = 0.5; // how far 1px of height moves up the screen: mostly from above
const RING = 17; // px between the rings of its body
const SUN = { x: -0.5, y: -0.5, z: 0.7 };

// it breaks out of the sand, rushes past with its mouth in front, tilted up,
// and its back sloping down behind it, and dives: first the head, then the
// hump of its back. A round body in 3D, so it's right from every side
function chargeBody(attack: WormAttack, t: number): Picture {
  const charge = attack.charge!;
  const run = t - WORM_CHARGE.warn;
  const head = middle(chargeAt(attack, t));
  const pic = new Picture(
    head.x - 85 - Math.max(0, charge.x) * LONG,
    head.y - 100 - Math.max(0, charge.y) * LONG,
    170 + Math.abs(charge.x) * LONG,
    170 + Math.abs(charge.y) * LONG,
  );
  if (run <= 0) return pic;
  const left = WORM_CHARGE.run - run;
  const up = ease(run / 3 + 0.12) * (1 - ease(1 - left / 2.5));
  const dive = ease(1 - (left - 1) / (WORM_CHARGE.dive - 1));
  // how high the middle of its body is, `s` px behind the head
  const height = (s: number) =>
    up *
      ((1 - dive) * ((GIRTH + 5) * (1 - s / LONG) + 20 * Math.exp(-s / 24)) +
        dive * (GIRTH + 8) * Math.sin((Math.PI * s) / LONG)) -
    GIRTH;
  const girth = (s: number) =>
    GIRTH *
    (1 + 0.14 * (1 - dive) * Math.exp(-s / 9)) * // the lips stand out
    (1 - (0.25 * s) / LONG);

  const depths = new Float32Array(pic.w * pic.h).fill(-Infinity);
  // forward and sideways as seen from the head, z up from the sand
  const plot = (
    forward: number,
    side: number,
    z: number,
    slotAt: (x: number, y: number) => string,
  ) => {
    if (z < 0) return;
    const x = head.x + charge.x * forward - charge.y * side,
      ground = head.y + charge.y * forward + charge.x * side;
    const y = Math.floor(ground - z * SLANT),
      px = Math.floor(x);
    if (px < pic.left || px >= pic.left + pic.w) return;
    const at = (y - pic.top) * pic.w + px - pic.left;
    const depth = ground * SLANT + z;
    if (!(depth > depths[at])) return;
    depths[at] = depth;
    pic.set(px, y, slotAt(px, y));
  };
  const lit = (forward: number, side: number, z: number) =>
    (charge.x * forward - charge.y * side) * SUN.x +
    (charge.y * forward + charge.x * side) * SUN.y +
    z * SUN.z;

  drawDust(pic, head, 32 * up, t * 2);

  for (let s = 0; s < LONG; s += 0.8) {
    const z = height(s),
      r = girth(s);
    if (z < -r) continue;
    const steep = Math.atan(height(s) - height(s + 1));
    const cos = Math.cos(steep),
      sin = Math.sin(steep);
    const ring = s % RING;
    for (let a = -0.7; a < Math.PI + 0.7; a += 0.027) {
      const side = Math.cos(a),
        top = Math.sin(a);
      plot(-s - r * top * sin, r * side, z + r * top * cos, (x, y) => {
        const grain = Math.sin(s * 0.8 + a * 9) * Math.sin(a * 14 - s * 0.2);
        const light =
          0.4 +
          0.42 * lit(-top * sin, side, top * cos) +
          0.09 * grain -
          (ring < 2 ? 0.45 : ring < 5.5 ? -0.12 : 0);
        return ramp('0WwSs', light, x, y);
      });
    }
    if (s > 0) continue;
    // the mouth, across the end of its body
    for (let d = 0; d < 1; d += 0.02)
      for (let a = 0; a < Math.PI * 2; a += 0.02 / (d + 0.05)) {
        const side = Math.cos(a) * d,
          top = Math.sin(a) * d;
        plot(-r * top * sin, r * side, z + r * top * cos + 0.5, (x, y) =>
          d > 0.86
            ? ramp('0WwS', 0.62 + 0.4 * lit(-top * sin, side, top * cos), x, y)
            : jawSlot(a / 2 / Math.PI, d / 0.86, x, y),
        );
      }
  }

  // sand heaped up around it: (forward,side) is where its skin meets the sand
  const heap = (
    forward: number,
    side: number,
    out: { forward: number; side: number },
    size: number,
  ) => {
    const at = forward * 0.31 + side * 0.17 + t * 2;
    const wide = size * (1 + 0.25 * Math.sin(at) + 0.2 * Math.sin(at * 2.7));
    for (let k = -3; k < wide; k += 0.9) {
      const down = -Math.cos(Math.PI * ((k + 3) / (wide + 3)));
      const z = (wide / 2.4) * Math.sin(Math.PI * ((k + 3) / (wide + 3)));
      const light = 0.42 + 0.5 * lit(out.forward * down, out.side * down, 0.2);
      plot(forward + out.forward * k, side + out.side * k, z, (x, y) =>
        k > wide * 0.75 && bayer(x, y) > 0.5
          ? sandSlot(x, y)
          : ramp('wSs5', light, x, y),
      );
    }
  };
  const contact = (s: number) =>
    Math.sqrt(Math.max(0, girth(s) ** 2 - height(s) ** 2));
  for (let s = 0; s < LONG; s += 0.8)
    for (const way of [-1, 1])
      if (height(s) > -girth(s))
        heap(-s, way * contact(s), { forward: 0, side: way }, contact(s) * 0.3);
  if (height(0) > -girth(0))
    for (let a = 0; a < Math.PI; a += 0.025) {
      const out = { forward: Math.sin(a), side: Math.cos(a) };
      const w = contact(0);
      heap(out.forward * w * 0.3, out.side * w, out, w * 0.3);
    }
  return pic;
}

// the sand itself bulges over something that moves right under it: a hump at
// each spot, `high` 1 at most. The ripples run over it, with light on the side
// of the sun and shadow on the other
function bulge(
  pic: Picture,
  spots: (Point & { r: number; high: number })[],
  ripples: boolean,
): void {
  const { left, top, w, h } = pic;
  const heights = new Float32Array(w * h);
  for (const { x, y, r, high } of spots)
    for (let py = Math.ceil(y - r * 0.8); py <= y + r * 0.8; py++)
      for (let px = Math.ceil(x - r); px <= x + r; px++) {
        const d = Math.hypot((px - x) / r, (py - y) / (r * 0.8));
        const at = (py - top) * w + px - left;
        if (d < 1)
          heights[at] = Math.max(heights[at], Math.sqrt(1 - d * d) * high);
      }
  for (let y = 1; y < h - 1; y++)
    for (let x = 1; x < w - 1; x++) {
      const at = y * w + x;
      if (!heights[at]) continue;
      const slope =
        heights[at - w] -
        heights[at + w] +
        (heights[at - 1] - heights[at + 1]) / 2;
      const px = left + x,
        py = top + y,
        dots = bayer(px, py);
      if (slope > 0.4 && dots < slope * 2 - 0.8) pic.set(px, py, 'w');
      else if (slope > 0.04 && dots < slope * 3.4 - 0.1) pic.set(px, py, 'S');
      else if (!ripples) pic.set(px, py, 's');
      else if (slope < -0.1 && dots < -slope * 1.9 - 0.2) pic.set(px, py, '5');
      else pic.set(px, py, sandSlot(px, py + Math.floor(heights[at] * 13)));
    }
}

// little puffs of sand around its head, thinning out dot by dot
function drawDust(pic: Picture, { x, y }: Point, r: number, t: number): void {
  const rng = mulberry32(21);
  for (let i = 0; i < 16; i++) {
    const age = mod1(t * 0.35 + rng());
    const angle = rng() * Math.PI * 2;
    const far = r * (0.9 + age * 0.5);
    const size = 2 + 3 * rng() + 2 * age;
    pic.ellipse(
      x + far * Math.cos(angle),
      y + 2 + far * 0.8 * Math.sin(angle),
      size,
      size * 0.7,
      (px, py, d) => (bayer(px, py) < 0.6 - age * 0.5 - d * 0.25 ? 'S' : null),
    );
  }
}

// the bump where it's about to come up, and the furrow it leaves
function chargeGround(
  attack: WormAttack,
  t: number,
  ripples: boolean,
): Picture {
  const charge = attack.charge!;
  const from = middle(attack),
    to = middle(chargeAt(attack, t));
  const gone = Math.hypot(to.x - from.x, to.y - from.y);
  const pic = new Picture(
    Math.min(from.x, to.x) - 40,
    Math.min(from.y, to.y) - 40,
    Math.abs(from.x - to.x) + 80,
    Math.abs(from.y - to.y) + 80,
  );
  const fade = 1 - ease(t - WORM_CHARGE.warn - WORM_CHARGE.run + 1);
  const furrow = Array.from({ length: Math.ceil(gone / 6) }, (_, i) => ({
    x: from.x + charge.x * i * 6,
    y: from.y + charge.y * i * 6,
    r: Math.min(24, 10 + i * 2) + Math.sin(i * 0.9) * 1.3,
    high: 0.6 * fade,
  }));
  bulge(pic, furrow, ripples);
  if (t < WORM_CHARGE.warn) {
    bulge(pic, [{ ...from, r: 22, high: 1 }], ripples);
    drawDust(pic, from, 22, t * 2);
  }
  return pic;
}

// the bulge that moves over the worm while it swims
function ridge(worm: Enemy, t: number, ripples: boolean): Picture {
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
    Array.from({ length: 6 }, (_, k) => ({
      x: path[i].x + ((p.x - path[i].x) * (k + 1)) / 6,
      y: path[i].y + ((p.y - path[i].y) * (k + 1)) / 6,
    })),
  );
  bulge(
    pic,
    dots.map((p, i) => {
      const k = (i + 1) / dots.length; // 1 at the head
      // lumpy; the lumps stay where they are while it swims on
      const lump = Math.sin(p.x * 0.31 + p.y * 0.23) * 1.3;
      const r = 20 * (0.55 + 0.45 * k) + lump;
      return { ...p, r, high: Math.min(1, r / 20, k * 2.2) };
    }),
    ripples,
  );
  drawDust(pic, dots[dots.length - 1], 20, t);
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
  skin: string, // the slots that light up when it's hit
  glowAt: ((x: number, y: number) => boolean) | null,
): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(w, h);
  const pixels = new Uint32Array(image.data.buffer); // one number per pixel: ABGR
  const hexes = palette(look);
  const colors: Record<string, number> = { '.': 0 };
  for (const slot in hexes) {
    const hex = hexes[skin.includes(slot) ? '5' : slot];
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
    colors[slot] = ((255 << 24) | (b << 16) | (g << 8) | r) >>> 0;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const slot = look.pixelArt
        ? slots[y * w + x]
        : slots[(y - (y % CHUNK)) * w + x - (x % CHUNK)];
      const sand = slot === 's' || slot === 'S' || slot === '5';
      pixels[y * w + x] = colors[sand && glowAt?.(x, y) ? 'f' : slot];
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
  const skin = !flash ? '' : name === 'body' ? 'WwSs' : 'Ww';
  paint(
    ctx,
    // the blocky style has no night colors, only darkness on top
    display.pixelArt ? display : { ...display, night: false },
    (look) => {
      const id = `${lightOf(look)} ${look.pixelArt} ${flash}`;
      if (!canvases.has(id)) {
        // the ground around a fire glows, so what's drawn on it does too
        const glowing =
          name === 'ground' && lightOf(look) === 'night' && display.lighting;
        const left = picture.left - camX,
          top = picture.top - camY;
        const glowAt = (x: number, y: number) =>
          glows(fires, left + x, top + y);
        canvases.set(
          id,
          toCanvas(picture, look, skin, glowing ? glowAt : null),
        );
      }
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
  const { pixelArt } = state.refs.display; // the blocky sand has no ripples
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
        `ridge ${pixelArt} ${Math.floor(now / FRAME_MS)}`,
        () => clearBlocked(state, ridge(worm, now / TICK_MS, pixelArt)),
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
    `${attack.began} ${pixelArt} ${frame}`,
    () =>
      clearBlocked(
        state,
        attack.charge
          ? chargeGround(attack, t, pixelArt)
          : mouthGround(attack, t),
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

// in the dark, red dots show where its mouth is going to open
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
  if (!attack || attack.charge || !display.night) return;
  const t = (now - attack.began) / TICK_MS;
  if (t > WORM_MOUTH.open) return;
  const { x, y } = middle(attack);
  ctx.fillStyle = palette(display).e;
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
