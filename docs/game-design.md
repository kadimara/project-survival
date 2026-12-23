# Game design plan

Where the game is heading. **Nothing on this page is built yet** unless it says so.

## The idea

You are stuck on a desert planet, in the spirit of Dune. You survive, explore, get stronger and beat the final boss in the heart of a sandstorm.

## Story: why are you here?

Two ideas. Neither is chosen yet, and they could be combined.

### Exile

You did something wrong, and your punishment is to be dropped on the desert planet. New exiles arrive all the time, every week or every month.

- **Fits replaying:** every new world is simply the next exile. Starting over makes sense in the story.
- **Traces of earlier exiles:** abandoned camps, notes and graves. They give you loot and tell the story bit by bit.
- **Still open:** what did you do, who sent you, and is beating the sand boss your way out?

### Ship crash

You are a scavenger whose ship crashed in a sandstorm. You need parts to repair it and leave.

- **Gives a clear goal:** bosses can drop ship parts, and the sand boss guards the last one.
- **Opens the door to machines:** ship parts could become simple automation, a bit like Factorio. For example a solar drill on an ore patch, or a drone that carries things to your camp.
- **Gives you something to defend:** sandworms could be drawn to the vibration of your machines.
- **Weak spot:** a crash happens once, so it doesn't explain why you start over so often.
- **Watch out:** if you need the parts to leave, they must not be needed to reach or fight the sand boss. Otherwise it breaks the main rule below.

### Combined

The ship that drops off exiles crashes with you on board. Or you find the wreck of an older one and repair it to escape.

## Pillars

Every new idea should fit these three.

1. **The world wants you dead.** Every biome has its own danger, that you wake up by what you do there. There is always a sign you can learn to read, and what you need lies where the danger is. In the dunes a worm hears your footsteps; at the boulders a "rock" wakes up when you come close. (Both built)
2. **Home matters.** You go out to make your home better, and a better home lets you go further. It is where you heal, wake up, cook and make things. (Partly built)
3. **Two is better than one.**
   - **Two hands:** no backpack and no menus. What you own lies in the world, and every trip is a choice: a weapon, food or loot? (Built)
   - **Two things:** you craft by putting two things together. (Built)

For every new biome, first answer: what does the player do here that wakes up the danger?

## Game loop

What you do again and again (a first draft):

**Fight → gather → return home → restore health → craft → farm** → and out again, stronger and with food.

- **Fight:** danger lies where the resources are.
- **Gather:** take what two hands can carry.
- **Return home, restore health:** a trip costs health, and home gives it back.
- **Craft:** turn what you brought into something that helps on the next trip.
- **Farm:** grow the food for that trip.

The goal of the loop: **items and resources bring you further into the world.**

Over the whole game:

1. **Survive:** find food, set up a camp, craft the basics. (Built)
2. **Explore:** visit other areas for new resources and recipes.
3. **Defend:** protect your base. (An early idea, not worked out)
4. **Beat the bosses**, ending with the sand boss.

## Main rule: nothing is locked

Every area is open from the first minute, and bosses can be fought in any order. You can walk straight to the final boss, like a Minecraft speedrun. Gear and boss rewards make things easier or safer, but are never required.

So never add a door, key or item that you must have to go further.

## Areas

We start with the smallest set: three areas, all hot and dry, so they fit next to each other.

| Area           | What makes it different                      | Enemies and boss                                                                                                                                                                                                                                    |
| -------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Dunes**      | The start area in the middle, with the oasis | A sandworm roams here and hunts you by your footsteps, so standing still keeps you unheard, but doesn't save you once it has heard you (built: four per world, which roam the whole map; a thumper made of wood and an ingot calls the nearest one) |
| **Rocky land** | Stone and caves                              | **Brood mother**, in a cave. Keeps spawning small crawlers until you smash her egg sacs                                                                                                                                                             |
| **Sandstorm**  | You only see a couple of tiles around you    | **Sand boss**, the final boss, in the calm and clear eye of the storm                                                                                                                                                                               |

## World shape

Like Don't Starve Together: a middle area with other areas branching off it, joined by narrow passages. Something you can't cross surrounds it all, such as deep sand or a chasm.

- The dunes are the middle. The rocky land and the sandstorm branch off.
- The narrow passages are good spots for guardians.
- The same seed must still give the same world.

## Not now

- Playing with two players
- Seasons
- Cold areas: they feel strange next to hot ones
- A volcano: replaced by the sandstorm
- More than three areas: first see if these are fun

## Still to decide

- Which story: exile, ship crash or both?
- Do we want machines and automation?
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
- Dying keeps the world: the player wakes up at the campfire nearest to where they fell (or at the start without one), and what they carried stays where they fell.
- Saves keep working only if older worlds can still load without areas.
