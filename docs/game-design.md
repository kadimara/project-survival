# Game design plan

Where the game is heading. **Nothing on this page is built yet** unless it says so.

## The idea

You are stranded on a desert planet, in the spirit of Dune. You survive, explore, get stronger and beat the final boss in the heart of a sandstorm.

## Game loop

1. **Survive:** find food, set up a camp, craft the basics. (Built)
2. **Explore:** visit other areas for new resources and recipes.
3. **Defend:** protect your base. (An early idea, not worked out)
4. **Beat the bosses**, ending with the sand boss.

## Main rule: nothing is locked

Every area is open from the first minute, and bosses can be fought in any order. You can walk straight to the final boss, like a Minecraft speedrun. Gear and boss rewards make things easier or safer, but are never required.

So never add a door, key or item that you must have to go further.

## Areas

We start with the smallest set: three areas, all hot and dry, so they fit next to each other.

| Area           | What makes it different                      | Enemies and boss                                                                        |
| -------------- | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| **Dunes**      | The start area in the middle, with the oasis | Sandworms roam here and hunt you by your footsteps, so standing still is your defence   |
| **Rocky land** | Stone and caves                              | **Brood mother**, in a cave. Keeps spawning small crawlers until you smash her egg sacs |
| **Sandstorm**  | You only see a couple of tiles around you    | **Sand boss**, the final boss, in the calm and clear eye of the storm                   |

## World shape

Like Don't Starve Together: a middle area with other areas branching off it, joined by narrow passages. Something you can't cross surrounds it all, such as deep sand or a chasm.

- The dunes are the middle. The rocky land and the sandstorm branch off.
- The narrow passages are good spots for guardians.
- The same seed must still give the same world.

## Not now

- Seasons
- Cold areas: they feel strange next to hot ones
- A volcano: replaced by the sandstorm
- More than three areas: first see if these are fun

## Still to decide

- What does each boss drop, and how does it help?
- Do the dunes get their own boss, such as a giant sandworm, or only roaming worms?
- Does the player always start in the dunes, or can the start differ?
- Which new resources and recipes does each area have?
- What attacks the base, and when?
- What happens after you beat the sand boss?
- What surrounds the world: deep sand or a chasm?

## Useful to know when building this

- The world is now one open desert of 300 by 300 tiles, with one oasis and scattered rocks. Areas need a new step in `src/worldgen/worldgen.ts`.
- The sandstorm can reuse the night darkness in `src/render/render.ts`, in a sand color. It must also work with lighting switched off.
- Dying now rebuilds the whole world. That may be too harsh once players travel far, so look at it again before adding bosses.
- Saves keep working only if older worlds can still load without areas.
