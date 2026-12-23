// Save/load: snapshots the player-driven parts of GameState to localStorage
// so closing and reopening the tab picks up where it left off. `state.map`
// is all sand except for the oasis, so only its water tiles are saved — but `state.obstacles` is saved in full rather than
// replayed from the seed, since it already reflects everything the player
// has dug up or placed since world-gen ran. It's stored as a dense
// one-byte-per-cell grid rather than a sparse [key, type][] list: a solid
// cave is mostly "stone", so a per-cell byte (base64-encoded) runs an order
// of magnitude smaller than repeating "stone" and an "x,y" string per cell.
// Transient per-frame/interaction fields (paths, pending actions, attack
// targets, timers keyed off the old performance.now() epoch) are
// deliberately dropped on load and rebuilt fresh, the same way
// createGameState/regenerateWorld initialize them.
//
// Note: the SaveData field names below (`tilesGrid`, `groundItems`) are the
// serialized wire format and intentionally kept as-is even though the
// TypeScript-side names they're built from (state.obstacles, state.items)
// were renamed — renaming a persisted field would silently drop that data
// out of every save already sitting in a user's localStorage.
import type {
  BerryBush,
  Cactus,
  CampfireJob,
  CarryType,
  Dir,
  DisplaySettings,
  EnemyType,
  FloorType,
  GameRefs,
  GameState,
  Item,
  ItemType,
  ObstacleType,
  Player,
  Point,
  Smelter,
  Tree,
} from '../types/types';
import {
  MAP_H,
  MAP_W,
  PLAYER_MAX_HP,
  TICK_MS,
  TILE,
  WORM_COUNT,
} from '../constants';
import { buildMap, mulberry32, OASIS } from '../worldgen/worldgen';
import { buildGroundAtlas, buildWorldMapAtlas } from '../render/ground-atlas';
import { makeEnemy, makeSandworm } from '../entities/entities';
import { makeBerryBushAt, makeCactusAt, makeTreeAt, paintOasis } from './state';

export const SAVE_KEY = 'project-survival-save-v1';
// where the oasis was in saves from before the water itself was saved
const OLD_OASIS_DISTANCE = 20;
const DISPLAY_KEY = 'project-survival-display';

export function loadDisplay(): DisplaySettings {
  let saved: Partial<DisplaySettings> | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(DISPLAY_KEY) ?? 'null');
  } catch {
    // unreadable or blocked storage: fall through to the defaults
  }
  return {
    pixelArt: saved?.pixelArt !== false,
    lighting: saved?.lighting !== false,
    night: saved?.night === true,
  };
}

export function saveDisplay(display: DisplaySettings): void {
  try {
    localStorage.setItem(DISPLAY_KEY, JSON.stringify(display));
  } catch {
    // blocked storage: the choice just isn't remembered
  }
}

// grid-cell byte id, 0 = no obstacle (open ground). Room for 255 obstacle
// types before this needs to grow past one byte per cell. ids 2 and 5 are
// retired — 2 used to be the 'soil' ObstacleType, now a FloorType (see
// FLOOR_TO_ID below); 5 used to be the old (dead, never actually placed)
// 'dirt' ObstacleType, also reclaimed as a FloorType. Both are deliberately
// left unassigned rather than reused, so there's no ambiguity decoding an
// old save. 6 keeps its old id across the fiber -> berryBush rename, same
// obstacle, new name. 9 (campfire) is the next free id after 8. reed is
// added at the next free id after that (9).
const OBSTACLE_TO_ID: Record<ObstacleType, number> = {
  stone: 1,
  furnace: 3,
  wood: 4,
  berryBush: 6,
  tree: 7,
  cactus: 8,
  campfire: 9,
  reed: 10,
};
const ID_TO_OBSTACLE: (ObstacleType | undefined)[] = [
  undefined,
  'stone',
  undefined,
  'furnace',
  'wood',
  undefined,
  'berryBush',
  'tree',
  'cactus',
  'campfire',
  'reed',
];

function encodeObstacleGrid(obstacles: Map<string, ObstacleType>): string {
  const bytes = new Uint8Array(MAP_W * MAP_H);
  for (const [key, type] of obstacles) {
    const [x, y] = key.split(',').map(Number);
    bytes[y * MAP_W + x] = OBSTACLE_TO_ID[type];
  }
  return bytesToBase64(bytes);
}

function decodeObstacleGrid(
  b64: string,
  tick: number,
): {
  obstacles: Map<string, ObstacleType>;
  furnaces: Map<string, { x: number; y: number }>;
  campfires: Map<string, { x: number; y: number }>;
  trees: Map<string, Tree>;
  cacti: Map<string, Cactus>;
  berryBushes: Map<string, BerryBush>;
} {
  const bytes = base64ToBytes(b64);
  if (bytes.length !== MAP_W * MAP_H)
    throw new Error('save is from a different map size');
  const obstacles = new Map<string, ObstacleType>();
  const furnaces = new Map<string, { x: number; y: number }>();
  const campfires = new Map<string, { x: number; y: number }>();
  const trees = new Map<string, Tree>();
  const cacti = new Map<string, Cactus>();
  const berryBushes = new Map<string, BerryBush>();
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const type = ID_TO_OBSTACLE[bytes[y * MAP_W + x]];
      if (!type) continue;
      const key = x + ',' + y;
      obstacles.set(key, type);
      if (type === 'furnace') furnaces.set(key, { x, y });
      if (type === 'campfire') campfires.set(key, { x, y });
      // a tree/cactus's hp isn't persisted — makeTreeAt/makeCactusAt always
      // start at full hp, so a half-chopped one just resets on reload.
      // Low-stakes (both are rare, hp isn't precious state) and simpler
      // than threading a second parallel hp grid through the save format
      // for this first pass. A berryBush's grow timer isn't persisted
      // either, but unlike hp it does need a starting point — restarted
      // from the loaded tick (see makeBerryBushAt), same full wait as any
      // other fresh placement, rather than a free instant berry.
      if (type === 'tree') trees.set(key, makeTreeAt(x, y));
      if (type === 'cactus') cacti.set(key, makeCactusAt(x, y));
      if (type === 'berryBush')
        berryBushes.set(key, makeBerryBushAt(x, y, tick));
    }
  }
  return { obstacles, furnaces, campfires, trees, cacti, berryBushes };
}

// same dense one-byte-per-cell approach as the obstacle grid above, its own
// id space starting fresh at 1 (independent of OBSTACLE_TO_ID's ids)
const FLOOR_TO_ID: Record<FloorType, number> = {
  dirt: 1,
  soil: 2,
};
const ID_TO_FLOOR: (FloorType | undefined)[] = [undefined, 'dirt', 'soil'];

function encodeFloorGrid(floor: Map<string, FloorType>): string {
  const bytes = new Uint8Array(MAP_W * MAP_H);
  for (const [key, type] of floor) {
    const [x, y] = key.split(',').map(Number);
    bytes[y * MAP_W + x] = FLOOR_TO_ID[type];
  }
  return bytesToBase64(bytes);
}

// `b64` is undefined when loading a save from before the floor layer
// existed — an empty floor map is the correct, unambiguous default there
function decodeFloorGrid(b64: string | undefined): Map<string, FloorType> {
  const floor = new Map<string, FloorType>();
  if (!b64) return floor;
  const bytes = base64ToBytes(b64);
  for (let y = 0; y < MAP_H; y++) {
    for (let x = 0; x < MAP_W; x++) {
      const type = ID_TO_FLOOR[bytes[y * MAP_W + x]];
      if (!type) continue;
      floor.set(x + ',' + y, type);
    }
  }
  return floor;
}

// chunked to stay well under the argument-count limit String.fromCharCode
// would otherwise hit if spread across a million-plus byte array at once
const BASE64_CHUNK = 0x8000;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

// items are sparse (a couple hundred scattered across thousands of cells at
// most), so a dense per-cell grid like the obstacle grid above would waste
// space on all the empty cells — instead each item is 3 plain numbers (x,
// y, item-type id) flattened into one array, which drops the repeated
// "x"/"y"/"type" object keys and the redundant "x,y" string key that the
// old [key, {x,y,type}][] shape paid for on every entry. ids 1 and 2 are
// retired (used to be 'energy'/'energySeed', both removed) — left
// deliberately unassigned rather than reused, same convention as
// OBSTACLE_TO_ID above. rawMeat/meat/coal are added at the next free ids
// after the previous max (9). rope is added at the next free id after that
// (12) — id 13 (formerly reed, moved to OBSTACLE_TO_ID above) is
// deliberately left unassigned rather than reused. fishingRod is added at
// the next free id after rope (14).
const ITEM_TO_ID: Record<ItemType, number> = {
  ore: 3,
  ingot: 4,
  sword: 5,
  bow: 6,
  cactusFruit: 7,
  berry: 8,
  poop: 9,
  rawMeat: 10,
  meat: 11,
  coal: 12,
  rope: 14,
  fishingRod: 15,
  thumper: 16,
};
const ID_TO_ITEM: (ItemType | undefined)[] = [
  undefined,
  undefined,
  undefined,
  'ore',
  'ingot',
  'sword',
  'bow',
  'cactusFruit',
  'berry',
  'poop',
  'rawMeat',
  'meat',
  'coal',
  undefined,
  'rope',
  'fishingRod',
  'thumper',
];

function encodeItems(items: Map<string, Item>): number[] {
  const flat: number[] = [];
  for (const item of items.values()) {
    flat.push(item.x, item.y, ITEM_TO_ID[item.type]);
  }
  return flat;
}

function decodeItems(flat: number[]): Map<string, Item> {
  const items = new Map<string, Item>();
  for (let i = 0; i < flat.length; i += 3) {
    const x = flat[i],
      y = flat[i + 1];
    const type = ID_TO_ITEM[flat[i + 2]];
    if (!type) continue;
    items.set(x + ',' + y, { x, y, type });
  }
  return items;
}

interface SavedEnemy {
  tileX: number;
  tileY: number;
  dir: Dir;
  hp: number;
  maxHp: number;
  // absent on saves from before enemy types existed — loadGame defaults
  // both to a jerboa with no home, same as a pre-existing enemy always was
  type?: EnemyType;
  home?: Point | null;
  // absent on saves from before jerboa food-stealing existed — defaults to
  // not carrying anything
  carrying?: ItemType | null;
  // absent on saves from before stealing had a cooldown
  nextStealAt?: number;
  eaten?: CarryType[]; // by a sandworm
}

interface SavedPlayer {
  tileX: number;
  tileY: number;
  dir: Dir;
  // optional: absent on saves from before dual-wielding existed — defaults
  // to an empty hand on load (see loadGame below)
  heldLeft?: Player['heldLeft'];
  heldRight?: Player['heldRight'];
  hp: number;
  maxHp: number;
}

interface SaveData {
  seed: number;
  // saved and restored verbatim (unlike the old wall-clock timers this
  // replaced) so smelters/campfireJobs readyAt — measured in ticks — stays
  // valid across a reload instead of desyncing against a fresh
  // performance.now() epoch
  tick: number;
  tilesGrid: string;
  // x, y of every water tile; absent on older saves (see OLD_OASIS_DISTANCE)
  water?: number[];
  // absent on saves from before the floor layer existed — decodeFloorGrid
  // treats that as an empty floor map
  floorGrid?: string;
  groundItems: number[];
  pounding?: string[]; // keys of the thumpers that are switched on
  smelters: [string, Smelter][];
  // absent on saves from before the campfire/cooking system existed —
  // loadGame defaults to no jobs in progress
  campfireJobs?: [string, CampfireJob][];
  enemies: SavedEnemy[];
  hasWorms?: true; // absent on saves from before there were several sandworms
  player: SavedPlayer;
  zoomIndex: number;
}

export function saveGame(state: GameState): void {
  const data: SaveData = {
    seed: state.seed,
    tick: state.tick,
    tilesGrid: encodeObstacleGrid(state.obstacles),
    water: state.map.flatMap((row, y) =>
      row.flatMap((tile, x) => (tile === OASIS ? [x, y] : [])),
    ),
    floorGrid: encodeFloorGrid(state.floor),
    groundItems: encodeItems(state.items),
    pounding: [...state.items].flatMap(([key, i]) => (i.pounding ? [key] : [])),
    smelters: Array.from(state.smelters.entries()),
    campfireJobs: Array.from(state.campfireJobs.entries()),
    enemies: state.enemies.map((e) => ({
      tileX: e.tileX,
      tileY: e.tileY,
      dir: e.dir,
      hp: e.hp,
      maxHp: e.maxHp,
      type: e.type,
      home: e.home,
      carrying: e.carrying,
      nextStealAt: e.nextStealAt,
      eaten: e.worm?.eaten,
    })),
    hasWorms: true,
    player: {
      tileX: state.player.tileX,
      tileY: state.player.tileY,
      dir: state.player.dir,
      heldLeft: state.player.heldLeft,
      heldRight: state.player.heldRight,
      hp: state.player.hp,
      maxHp: state.player.maxHp,
    },
    zoomIndex: state.zoomIndex,
  };
  try {
    localStorage.setItem(SAVE_KEY, JSON.stringify(data));
  } catch {
    // best-effort — storage full/unavailable/private-browsing, nothing to recover
  }
}

// rebuilds a full GameState from a snapshot, or returns null if there's no
// save or it can't be read — callers fall back to createGameState in that case
export function loadGame(refs: GameRefs): GameState | null {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(SAVE_KEY);
    return raw ? decodeSave(refs, JSON.parse(raw) as SaveData) : null;
  } catch (err) {
    console.error('Could not load the saved game', err);
    // keep the unreadable save — the next autosave overwrites SAVE_KEY
    try {
      if (raw) localStorage.setItem(SAVE_KEY + '-unreadable', raw);
    } catch {
      // storage full/unavailable, same as saveGame
    }
    return null;
  }
}

function decodeSave(refs: GameRefs, data: SaveData): GameState {
  const map = buildMap(MAP_W, MAP_H);
  const { water } = data;
  if (water)
    for (let i = 0; i < water.length; i += 2)
      map[water[i + 1]][water[i]] = OASIS;
  else paintOasis(map, data.seed, OLD_OASIS_DISTANCE);
  const { obstacles, furnaces, campfires, trees, cacti, berryBushes } =
    decodeObstacleGrid(data.tilesGrid, data.tick ?? 0);
  const floor = decodeFloorGrid(data.floorGrid);

  const sp = data.player;
  const player: Player = {
    tileX: sp.tileX,
    tileY: sp.tileY,
    px: sp.tileX * TILE,
    py: sp.tileY * TILE,
    dir: sp.dir,
    moving: false,
    moveStart: 0,
    moveDur: TICK_MS,
    fromX: sp.tileX,
    fromY: sp.tileY,
    toX: sp.tileX,
    toY: sp.tileY,
    path: [],
    heldLeft: sp.heldLeft ?? null,
    heldRight: sp.heldRight ?? null,
    pendingAction: null,
    pendingUseLeft: false,
    pendingUseRight: false,
    attackTarget: null,
    attackHand: null,
    nextAttackAt: 0,
    nextMoveAt: 0,
    hp: sp.hp,
    maxHp: sp.maxHp ?? PLAYER_MAX_HP,
    flashUntil: 0,
  };

  const enemies = data.enemies.map((se) => {
    const e = makeEnemy(
      // for a short while they were saved as 'cockroach'
      se.type === 'boulderGuardian' || se.type === 'sandworm'
        ? se.type
        : 'jerboa',
      se.tileX,
      se.tileY,
      se.home ?? null,
    );
    e.dir = se.dir;
    e.hp = se.hp;
    e.maxHp = se.maxHp;
    e.carrying = se.carrying ?? null;
    e.nextStealAt = se.nextStealAt ?? 0;
    if (e.worm && se.eaten) e.worm.eaten = se.eaten;
    return e;
  });
  // older saves had one sandworm or none; from then on beaten ones stay away
  for (
    let worms = enemies.filter((e) => e.worm).length;
    !data.hasWorms && worms < WORM_COUNT;
    worms++
  )
    enemies.push(makeSandworm(sp.tileX, sp.tileY, Math.random));
  const items = decodeItems(data.groundItems);
  for (const key of data.pounding ?? []) {
    const item = items.get(key);
    if (item) item.pounding = true;
  }
  const state: GameState = {
    refs,
    // old saves predate the tick clock — default to 0, same as a fresh game
    tick: data.tick ?? 0,
    seed: data.seed,
    rng: mulberry32(data.seed),
    map,
    floor,
    obstacles,
    items,
    smelters: new Map(data.smelters),
    furnaces,
    campfireJobs: new Map(data.campfireJobs ?? []),
    campfires,
    trees,
    cacti,
    berryBushes,
    enemies,
    player,
    floatingTexts: [],
    projectiles: [],
    footprints: [],
    zoomIndex: data.zoomIndex,
    VP_W: 0,
    VP_H: 0,
    mapOpen: false,
    hoveredTile: null,
  };

  buildGroundAtlas(refs, map, floor, obstacles);
  buildWorldMapAtlas(refs, map, floor, obstacles);
  return state;
}
