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
  WORM_SINK_TICKS,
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
const MOUTH = 46;
const SUN = { x: -0.5, y: -0.5, z: 0.7 }; // where the light comes from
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

// how far each tooth reaches into the throat; some are broken off
const teethRng = mulberry32(8);
const TEETH = Array.from({ length: 24 }, () =>
  teethRng() < 0.14 ? 0.14 + teethRng() * 0.1 : 0.42 + teethRng() * 0.1,
);

// the inside of the mouth: `turn` goes around it, `d` is 1 at the lips
function mouthSlot(turn: number, d: number, teeth: number): string {
  const at = mod1(turn) * teeth,
    k = Math.floor(at);
  if (d > 0.93) return '0';
  const along = (0.93 - d) / (TEETH[k] * 1.1); // 1 at the tip
  if (Math.abs(at - k - 0.5) < 0.42 * (1 - along))
    return at - k < 0.6 ? 's' : 'S';
  return d > 0.72 ? 'W' : '0'; // gums and throat
}

const middle = ({ x, y }: Point): Point => ({
  x: (x + 0.5) * TILE,
  y: (y + 0.6) * TILE,
});

// its mouth in the ground, seen from above: sand that slopes down to its lips,
// which stand out of the sand like those of a charging worm
function drawPit(pic: Picture, { x, y }: Point, size: number, t: number): void {
  const LIPS = 0.8,
    INSIDE = 0.66;
  const chew = 1 + 0.03 * Math.sin(t * 2.8);
  pic.ellipse(x, y, size, size * FLATTEN, (px, py, d) => {
    const dx = (px - x) / size,
      dy = (py - y) / size / FLATTEN;
    const turn = Math.atan2(dy, dx) / 2 / Math.PI;
    // the edge of the pit is wavy
    const edge = 0.95 + 0.05 * Math.sin(turn * Math.PI * 14 + 1);
    if (d > edge) return null;
    const bright = dx * SUN.x + dy * SUN.y;
    if (d > LIPS)
      // the slope that faces the sun is the one at the far side of it
      return d > edge - 0.04 ? 'S' : bright > -0.1 ? 'S' : 's';
    if (d > LIPS - 0.03) return '0';
    if (d > INSIDE) return bright > 0.35 ? 'S' : bright < -0.25 ? 'W' : 'w';
    return mouthSlot(turn, (d / INSIDE) * chew, 24);
  });
}

function mouthGround(attack: WormAttack, t: number): Picture {
  const { x, y } = middle(attack);
  const w = (WORM_MOUTH.reach * 2 + 1) * TILE;
  const h = Math.ceil(w * FLATTEN);
  const pic = new Picture(x - w / 2, y - h / 2, w, h);
  const shutting = (attack.endsAt - attack.startsAt - t) / WORM_MOUTH.shut;
  const wide = Math.min(ease((t + 0.5) / 2.5), ease(shutting)) * (w / 2);
  const mouth =
    Math.min(ease((t + 0.3) / WORM_MOUTH.open), ease(shutting)) * MOUTH;
  if (wide > 4)
    // streaks of sand that run to the mouth
    pic.ellipse(x, y, wide, wide * FLATTEN, (px, py, d) => {
      const r = d * wide;
      const turn =
        mod1(Math.atan2((py - y) / FLATTEN, px - x) / 2 / Math.PI) * 32;
      const k = Math.floor(turn);
      const v = mod1(Math.log(r / 20 + 0.2) * 1.4 + t * 0.8 + k * 0.618);
      // faint far out and close to the mouth, strongest in between
      const between = (r - mouth) / (wide - mouth);
      const fat = 1.7 * Math.sin(Math.max(0, between) ** 0.7 * Math.PI);
      const off = Math.abs(turn - k - 0.5) * ((r * Math.PI * 2) / 32);
      return v < 0.4 && off < fat * Math.sin((v / 0.4) * Math.PI) ? 'S' : null;
    });
  if (mouth > 3) drawPit(pic, { x, y }, mouth, t);
  return pic;
}

// flat colors from dark to light, like the sprites
const tone = (slots: string, light: number): string =>
  slots[Math.floor(Math.max(0, Math.min(0.999, light)) * slots.length)];

const GIRTH = 22; // px from the middle of its body to its skin: as wide as its trail
const LONG = 135; // px of it that sticks out of the sand
const SLANT = 0.5; // how far 1px of height moves up the screen: mostly from above
const RING = 17; // px between the rings of its body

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
  const up = ease(run / 2 + 0.12) * (1 - ease(1 - left / 1.6));
  const dive = ease(1 - (left - 0.8) / WORM_CHARGE.dive);
  // how high the middle of its body is, `s` px behind the head
  const height = (s: number) =>
    up *
      ((1 - dive) * ((GIRTH + 4) * (1 - s / LONG) + 14 * Math.exp(-s / 17)) +
        dive * (GIRTH + 6) * Math.sin((Math.PI * s) / LONG)) -
    GIRTH;
  const girth = (s: number) =>
    GIRTH *
    (1 + 0.14 * (1 - dive) * Math.exp(-s / 7)) * // the lips stand out
    (1 - (0.25 * s) / LONG);

  const depths = new Float32Array(pic.w * pic.h).fill(-Infinity);
  const body = new Uint8Array(pic.w * pic.h); // 1: worm, 2: sand lying on it
  // forward and sideways as seen from the head, z up from the sand
  const plot = (
    forward: number,
    side: number,
    z: number,
    slot: string,
    part: 0 | 1 | 2,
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
    body[at] = part;
    pic.set(px, y, slot);
  };
  // its skin, with sand drifted against it: higher in some places than in
  // others, and most of all at its tail. The drifts stay put while it passes
  const gone = head.x * charge.x + head.y * charge.y;
  const skin = (
    s: number,
    forward: number,
    side: number,
    z: number,
    slot: string,
  ) => {
    const at = forward + gone,
      way = 1 + side / GIRTH; // the two sides differ
    const drift =
      3.5 +
      2 * Math.sin(at * 0.13 + way) +
      1.5 * Math.sin(at * 0.31 + way * 2) +
      8 * (s / LONG) ** 2;
    if (z > drift) plot(forward, side, z, slot, 1);
    else plot(forward, side, z, z > drift - 1.5 ? 'S' : 's', 2);
  };
  const lit = (forward: number, side: number, z: number) =>
    (charge.x * forward - charge.y * side) * SUN.x +
    (charge.y * forward + charge.x * side) * SUN.y +
    z * SUN.z;

  for (let s = 0; s < LONG; s += 0.6) {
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
      const light = lit(-top * sin, side, top * cos);
      // light catches the front edge of each plate
      const shine = ring < 4 && light > 0.55;
      skin(
        s,
        -s - r * top * sin,
        r * side,
        z + r * top * cos,
        ring < 1.6 ? '0' : light < -0.05 ? 'W' : shine ? 'S' : 'w',
      );
    }
    if (s > 0) continue;
    // the mouth, across the end of its body
    for (let d = 0; d < 1; d += 0.02)
      for (let a = 0; a < Math.PI * 2; a += 0.02 / (d + 0.05)) {
        const side = Math.cos(a) * d,
          top = Math.sin(a) * d;
        skin(
          0,
          -r * top * sin,
          r * side,
          z + r * top * cos + 0.5,
          d > 0.86
            ? tone('WwS', 0.5 + 0.4 * lit(-top * sin, side, top * cos))
            : mouthSlot(a / 2 / Math.PI, d / 0.86, 16),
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
    const wide = size * (1 + 0.2 * Math.sin(at * 0.7));
    for (let k = -3; k < wide; k += 0.9) {
      const down = -Math.cos(Math.PI * ((k + 3) / (wide + 3)));
      const z = (wide / 2.4) * Math.sin(Math.PI * ((k + 3) / (wide + 3)));
      const light = 0.55 + 0.5 * lit(out.forward * down, out.side * down, 0);
      plot(
        forward + out.forward * k,
        side + out.side * k,
        z,
        tone('SSss', light),
        0,
      );
    }
  };
  const contact = (s: number) =>
    Math.sqrt(Math.max(0, girth(s) ** 2 - height(s) ** 2));
  for (let s = 0; s < LONG; s += 0.8)
    for (const way of [-1, 1])
      if (height(s) > -girth(s))
        heap(-s, way * contact(s), { forward: 0, side: way }, contact(s) * 0.3);
  // its mouth leans back, so further forward the higher it is
  const lean = height(0) * (height(0) - height(1));
  if (height(0) > -girth(0))
    for (let a = 0; a < Math.PI; a += 0.025) {
      const out = { forward: Math.sin(a), side: Math.cos(a) };
      const w = contact(0);
      heap(lean + out.forward * w * 0.3, out.side * w, out, w * 0.3);
    }
  // the dark outline that everything in the game has, but not along the sand
  for (let at = 0; at < body.length; at++)
    if (
      body[at] === 1 &&
      !(body[at - 1] && body[at + 1] && body[at - pic.w] && body[at + pic.w])
    )
      pic.slots[at] = '0';
  return pic;
}

// the sand itself bulges over something that moves right under it: a hump at
// each spot, `high` 1 at most. The ripples run over it, with a little shadow
// on the side away from the sun
function bulge(
  pic: Picture,
  spots: (Point & { r: number; high: number })[],
  ripples: boolean,
): void {
  const { left, top, w, h } = pic;
  const heights = new Float32Array(w * h);
  for (const { x, y, r, high } of spots)
    for (
      let py = Math.max(top, Math.ceil(y - r * 0.8));
      py <= Math.min(top + h - 1, y + r * 0.8);
      py++
    )
      for (
        let px = Math.max(left, Math.ceil(x - r));
        px <= Math.min(left + w - 1, x + r);
        px++
      ) {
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
      else if (!ripples) {
        // loose blocks of sand, fewer where it's lower
        const block = bayer(Math.floor(px / CHUNK), Math.floor(py / CHUNK));
        if (block < heights[at] * 0.9) pic.set(px, py, 's');
      } else pic.set(px, py, sandSlot(px, py + Math.floor(heights[at] * 7)));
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
      (px, py, d) => (bayer(px, py) < 0.4 - age * 0.35 - d * 0.2 ? 'S' : null),
    );
  }
}

const TRAIL = 11 * TILE; // px of raised sand behind its head
const FAINT = 0.6; // how high that sand is; 1 is very clear

// the bulge that moves over the worm while it swims along `path`, which ends
// at its head. `high` 1 is normal, 0 is flat
function drawTrail(
  pic: Picture,
  path: Point[],
  ripples: boolean,
  high = 1,
): void {
  const long = path
    .slice(1)
    .reduce(
      (sum, p, i) => sum + Math.hypot(p.x - path[i].x, p.y - path[i].y),
      0,
    );
  const length = Math.min(TRAIL, long);
  const spots = [];
  let behind = 0; // px behind its head
  for (let i = path.length - 1; i > 0 && behind < length; i--) {
    const to = path[i],
      from = path[i - 1];
    const piece = Math.hypot(to.x - from.x, to.y - from.y);
    for (let k = 0; k < piece && behind + k < length; k += 5) {
      const x = to.x + ((from.x - to.x) * k) / piece,
        y = to.y + ((from.y - to.y) * k) / piece;
      const near = 1 - (behind + k) / length; // 1 at its head
      // lumpy; the lumps stay where they are while it swims on
      const lump = Math.sin(x * 0.31 + y * 0.23) * 1.3;
      const r = 20 * (0.55 + 0.45 * near) + lump;
      spots.push({
        x,
        y,
        r,
        high: FAINT * high * Math.min(1, r / 20, near * 2.2),
      });
    }
    behind += piece;
  }
  bulge(pic, spots, ripples);
}

function around(path: Point[]): Picture {
  const xs = path.map((p) => p.x),
    ys = path.map((p) => p.y);
  // in line with the blocks of the blocky style, or its trail flickers
  const left = Math.floor((Math.min(...xs) - 34) / CHUNK) * CHUNK,
    top = Math.floor((Math.min(...ys) - 30) / CHUNK) * CHUNK;
  return new Picture(
    left,
    top,
    Math.max(...xs) - left + 34,
    Math.max(...ys) - top + 30,
  );
}

// the sand it pushes up from where it came out
function chargeGround(
  attack: WormAttack,
  t: number,
  ripples: boolean,
): Picture {
  const out = chargeAt(attack, WORM_CHARGE.warn);
  const path = [out, chargeAt(attack, t)].map(middle);
  const pic = around(path);
  drawTrail(pic, path, ripples);
  return pic;
}

function ridge(
  worm: Enemy,
  t: number,
  ripples: boolean,
  high: number,
): Picture {
  const head = { x: worm.px / TILE, y: worm.py / TILE };
  const path = [...worm.worm!.trail, head].map(middle);
  const pic = around(path);
  drawTrail(pic, path, ripples, high);
  if (high === 1) drawDust(pic, path[path.length - 1], 20, t);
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
// each worm's last ground and body picture
const keptOf = new WeakMap<Enemy, Record<string, Kept>>();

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
  worm: Enemy,
  name: string,
  key: string,
  draw: () => Picture,
  camX: number,
  camY: number,
  fires: Fire[],
  flash = false,
): void {
  const kept = keptOf.get(worm) ?? {};
  keptOf.set(worm, kept);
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
  const { attack, trail, sankAt } = worm.worm!;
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
    const high =
      sankAt === null
        ? 1
        : 1 - ease((now - sankAt) / TICK_MS / WORM_SINK_TICKS);
    if (trail.length && high > 0)
      show(
        ctx,
        state,
        worm,
        'ground',
        `ridge ${pixelArt} ${Math.floor(now / FRAME_MS)}`,
        () => clearBlocked(state, ridge(worm, now / TICK_MS, pixelArt, high)),
        camX,
        camY,
        fires,
      );
    return;
  }
  const frame = frameOf(attack, now);
  const t = (frame * FRAME_MS) / TICK_MS;
  if (attack.charge && t <= WORM_CHARGE.warn) return; // nobody sees it coming
  show(
    ctx,
    state,
    worm,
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
    worm,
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
