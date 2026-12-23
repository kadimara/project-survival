# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A browser-based top-down survival game with a Dune-like desert setting: a single player character explores an open, procedurally generated desert dotted with scattered boulder formations, digs up and relocates the rock/resources within them, forages food, and establishes a base — informally, wherever the player spends the most time and accumulates the most crafted tiles/items, not (yet) a dedicated placement mechanic. Desert scavenger enemies roam the wastes looking to steal food and will fight the player if it comes to that. Rendered on an HTML canvas at a fixed tile size, panned/zoomed around the player. There is no framework (React was removed) — this is plain TypeScript + Vite + Canvas 2D.

## Commands

- `npm run dev` — start the Vite dev server
- `npm run build` — typecheck (`tsc -b`) then production-build with Vite; run this to catch type errors across the whole project
- `npm run lint` — ESLint (flat config, `eslint.config.js`)
- `npm run format` — Prettier, writes in place
- `npm run preview` — serve the production build locally
- `npm test` — run the Vitest unit suite (`vitest run`)

Tests are colocated `*.test.ts` files next to the module they cover (e.g. `src/systems/combat.test.ts`); shared `GameState`/`HudRefs` test fixtures live in `src/test/fixtures.ts`. Coverage currently targets the pure-logic modules — `systems/` (`pathfinding`, `combine`, `farming`, `smelting`, `cooking`, `combat`, `ai`, `player-actions`, `ticker`, `worm`), plus `entities/entities.ts`, `state/state.ts` (world start only), `state/persistence.ts` and `worldgen/worldgen.ts` — rendering, DOM, and `game.ts`'s orchestration are untested by design, not oversight. `prepare`/husky + lint-staged run Prettier on staged files at commit time.

**When implementing a feature or bug fix that touches a pure-logic module** (anything shaped like `(state, ...) -> mutation`, currently the `systems/` modules listed above plus any new ones with the same shape), add or update its `*.test.ts` file in the same change — new exported functions and new branches in existing ones should land with tests, not as a follow-up. Reuse `src/test/fixtures.ts` rather than hand-rolling a new `GameState`/`HudRefs` fixture per file. Changes confined to `render/`, `ui/`, or `game.ts`'s DOM/canvas wiring don't need tests under this suite.

## Architecture

`GameState` (defined in `src/types/types.ts`) is a single mutable object holding all simulation state — map/stone, food items, enemies, the player, floating combat text, camera/zoom/UI flags. Every module takes `state` as an explicit parameter instead of closing over module-level variables, so dependencies between files are visible from imports alone. `src/game.ts` is the only place that owns a `GameState` instance; everything else is a pure function of `(state, ...)` in, mutation out.

Module layout, roughly bottom-up:

- **`worldgen/worldgen.ts`** — seeded procedural desert generation (`mulberry32` PRNG, `buildMap`/`buildStones`). A numeric seed fully determines the world, so it can be typed in or shared to regenerate the same desert (`regenerateWorld` in `state/state.ts` rebuilds everything in place, no page reload).
- **`state/state.ts`** — `GameState` lifecycle (`createGameState`, `regenerateWorld`) plus terrain/occupancy queries (`isSolid`, `walkable`, `obstacleAt`, `floorAt`, `itemAt`, `occupantAt`, `isEnemyAt`, `isPlayerAt`, `randomOpenTile`, `placeItemNear`, etc.). This is the shared query layer nearly every other module reads from. The world model splits into three layers, bottom to top: `state.floor` (a `Map<string, FloorType>` — walkable ground material an obstacle or item can sit on top of; currently just `dirt`, placed under the oasis's vegetation), `state.obstacles` (a `Map<string, ObstacleType>` — solid, grid-level, baked into the ground atlas; e.g. stone/wood), and `state.items` (a `Map<string, Item>` — loose, walkable, drawn per-frame; e.g. energy/ore). `FLOOR_DEFS`/`OBSTACLE_DEFS`/`ITEM_DEFS` in `constants.ts` hold the per-type config (pickable/colors, solid where applicable) for each layer respectively.
- **`state/persistence.ts`** — save/load of `GameState` to `localStorage` (`loadGame`/`saveGame`), including an autosave wired in from `game.ts`, so a reload resumes the same world/player/inventory instead of regenerating.
- **`entities/entities.ts`** — entity factories (`makeEnemy`/`spawnEnemies`) and the generic tile-to-tile movement/animation primitives (`startStep`, `updateActorAnimation`, `dirBetween`) shared by the player and enemies. Imports from `state/state.ts` one-way only (no cycle: enemy spawning is injected into `createGameState`/`regenerateWorld` as a callback instead of `state.ts` importing this file).
- **`systems/`** — game logic:
  - `ticker.ts`: a fixed-timestep tick clock (`createTickClock`, `drainTicks`, `TICK_MS = 250`) that decouples simulation from the render framerate. `game.ts`'s `simulateTick` runs on ticks, and movement/attack/AI cooldowns are counted in ticks (`state.tick`) rather than wall-clock time.
  - `player-actions.ts`: movement, click-to-pickup/place obstacles and food, click-to-attack an enemy. All player behavior lives here; `input/player-input.ts` only tracks which keys are currently held.
  - `ai.ts`: enemy AI — wander until the player is sighted (line-of-sight + aggro radius), then chase and attack.
  - `combat.ts`: shared damage/death resolution (player and enemies, including dropping food on death and respawning the player), plus tree-felling, cactus destruction, and the ranged-weapon projectile system (`fireProjectile`/`updateProjectiles`).
  - `pathfinding.ts`: generic 4-directional BFS (`findPath`, `bfsToAdjacent`) and line-of-sight, parameterized by a `walkable`/`isSolid` callback so it has no game-state coupling.
  - `combine.ts`, `farming.ts`, `smelting.ts`, `cooking.ts`: the crafting/production systems. `combine.ts` holds a static recipe table resolving "place a held item onto an occupied cell" (e.g. wood+stone→campfire, ingot+ingot→sword); `farming.ts` regrows berries on berry-bush obstacles standing on `soil` floor; `smelting.ts` and `cooking.ts` run timed jobs on furnace/campfire obstacles respectively (ore/sword→ingot in the furnace, rawMeat→meat and meat/wood→coal in the campfire), tracked in `state.smelters`/`state.campfireJobs`.
- **`render/`** — presentation only, no game logic:
  - `render.ts`: the main per-frame draw (`render`) plus the world-map overview (`renderWorldMap`), reading `GameState` and calling into `rendering.ts`'s primitives.
  - `rendering.ts`: low-level canvas drawing functions (tiles, entity squares, HP bars) that take only primitive values, not `GameState`.
  - `ground-atlas.ts`: pre-renders the static terrain to an offscreen canvas so the per-frame draw is just a `drawImage` blit plus dynamic entities/effects on top.
  - `pixel-art.ts` / `sprites.ts` / `legend.ts`: the pixel art style. Sprites are text, one character per pixel, where each character is a color slot in `PALETTES` (day, night, and fire for things lit by a fire at night). Anything the player can carry also has a small in-hand version in `HELD`. A new obstacle/item/enemy type needs a sprite here as well as colors in `constants.ts` (used by the blocky style).
  - Players switch style, lighting and night with P/L/N; the choice lives in `refs.display` (`DisplaySettings`) and is stored apart from the save. Every visual change must work in both styles.
  - `camera.ts`: viewport/zoom math and screen↔tile coordinate conversion.
- **`ui/hud.ts`** — DOM stat bar, toast messages, and the world-map overlay open/close. Pure DOM manipulation (`document.getElementById` via a `byId` helper); never touches game logic directly — `game.ts` injects callbacks where the two need to meet.
- **`game.ts`** — the orchestrator: builds `GameRefs`/`GameState`, wires every DOM event listener (click, keydown, wheel, resize), and runs the `requestAnimationFrame` tick loop. This is the file to read first to see how everything connects.
- **`main.ts`** — entry point, just calls `initColonyGame()`.

`index.html` contains the game's entire DOM structure as static markup (canvas, HUD stat bar, world-map overlay, zoom controls) — there's no templating layer; `hud.ts` looks up fixed element IDs and `game.ts` mutates them directly.

### Notes for future changes

- `docs/game-design.md` holds the plan for the game loop, areas and bosses. It is a plan, not a description of what exists.
- `PLAYER_*` constants in `constants.ts` (color, move duration, attack damage/cooldown, HP cost per move/attack, water-tile move speed, etc.) are the single place player tuning lives — prefer adding there over hardcoding values in `player-actions.ts`/`render.ts`.
- `WEAPON_DEFS` (`constants.ts`) holds the two player weapons: `sword` (melee) and `bow` (ranged, fires a projectile resolved by `combat.ts`'s `fireProjectile`/`updateProjectiles`). Weapons are crafted via `combine.ts`'s recipes, not found in the world. What's in hand goes down on any free tile that's clicked, except weapons and food (`canPutDown`), so a missed hit never drops those: that takes a click on the player's own tile, or on something that does something with it (a recipe, a campfire, a furnace).
- `README.md` gives a human-facing overview and quickstart; this file is the fuller reference for architecture and conventions — keep both in sync when a change touches module layout or commands.
- The desert/boulder-formation framing above describes intent as much as implementation, so don't assume more exists than does:
  - `worldgen.ts`'s noise-thresholded stone clusters (already commented in-code as "boulder-cluster structures") already are the boulder formations conceptually — this doesn't need a generator rewrite, just future palette/threshold tuning to look and feel more desert-like.
  - The player's "base" is an emergent idea only — wherever the player concentrates activity and crafted tiles — not a coded mechanic. There is no placement/building system; don't assume one exists when reading the code.
  - The boss is a third enemy type, `sandworm` (`WORM_COUNT` per world, roaming the whole map; only one hunts at a time), with its own state on `Enemy.worm`, its own rules in `systems/worm.ts` (hears footsteps on sand, then sinks out of sight and charges past from any of the four sides, and opens a mouth that swallows loose things; tuned by the `WORM_*` constants; a `thumper` item the player put down, `Item.pounding`, calls the nearest one) and its own computed drawing in `render/worm-art.ts`. It never blocks a tile, and `isUnderSand` in `state/state.ts` says whether it can be hit.
  - The other enemies come in two types, defined in `ENEMY_DEFS` (`constants.ts`, mirrors `WEAPON_DEFS`'s per-variant-table shape — a new enemy type is a data addition, not a rearchitecture): `jerboa`, a skittish scavenger (`JERBOA_COUNT` of them) that roams the whole map, senses and steals loose food, flees on sight rather than fighting, and eats what it stole once safely away to heal; and `boulderGuardian`, which spawns tied to boulder-cluster structures (`planGuardianClusters` in `worldgen.ts`, placement tuned by the `GUARDIAN_*` constants), takes the place of one of its edge rocks and sleeps there disguised as that rock (`isDormant` in `state/state.ts`, painted into the ground through `refs.disguised`) until the player comes close or hits it; then it opens up, jumps at the player, chases/attacks within a leash of its home tile, and goes back to sleep. `systems/ai.ts`'s `updateEnemy` holds the wander/chase/attack/flee/forage state machine both types share.
