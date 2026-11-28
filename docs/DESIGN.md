# OPTICON — design rules (source of truth)

Code constants live in `src/core/constants.js` and `src/core/skills.js`. When a rule changes,
change it here and there in the same commit.

Each rule is tagged:
- **[owner]**: the owner decided it. Do not change it without asking.
- **[inferred]**: we filled in a gap. Change it freely if testing says so.

## Owner rules (binding)
- **[owner]** Two teams: one Watcher, 1–6 Prisoners. The game is turn-based and grid-based, like the board game Stop Thief, with the psychology of Bentham's panopticon.
- **[owner]** Prisoners win by escaping the Opticon without being detected and captured. The Watcher wins by using psychological tricks and the architecture to steer and catch them.
- **[owner]** The Watcher looks down from the central tower. Prisoners never know when or where the Watcher is looking. Paranoia is the Watcher's main power.
- **[owner]** The Watcher sees 90° at a time. Each round the Watcher may rotate up to 90°, commits the rotation, then uses one skill.
- **[owner]** Casting the gaze lights up prisoners. A bluff gaze is cast 45° to either side. Prisoners see bluffs and feel revealed, but the Watcher sees nothing through them.
- **[owner]** Everyone gets one turn per round. All prisoners move first, then the Watcher.
- **[owner]** Watcher skill cooldowns depend on accuracy: how close the skill landed to a prisoner or a noise event.
- **[owner]** Skills bank up to 3 charges. The 2nd charge takes twice as long as the 1st, and the 3rd takes four times as long.
- **[owner]** Accuracy is hidden until later. In the round of use the Watcher sees only "recharging". From the next round they see a blurred estimate (±1 round).
- **[owner]** Prisoners have limited movement points. Items, cover and the path taken change their speed.
- **[owner]** Some doors are locked and need a collected item (a lockpick or keycard) to open.
- **[owner]** Some windows can be smashed, which makes a sound the Watcher detects.
- **[owner]** Walls are 0% see-through. A prisoner behind a wall is hidden from the gaze.
- **[owner]** Clues work like Stop Thief: a step on a noisy surface tells the Watcher the surface and the sector, not the tile.
- **[owner]** Prisoners win if at least half of them, ⌈N/2⌉, escape before the dawn roll call.
- **[owner]** Modes: solo against AI on either side, and local pass-and-play.
- **[owner]** Every graphic and sound is created by us: procedural canvas art and WebAudio synthesis, with no outside asset files or fonts.
- **[owner]** The UI works on mobile and gamepad, scales to the device's resolution and orientation, and opens with an animated splash that waits for player input.
- **[owner]** Art style: top-down 2.5D noir.
- **[owner]** A fresh codebase. The old "Opticon 3D" on `master` contributes lessons, not code.

## The board [inferred]
- **Grid**: 33×33, laid out as a round panopticon. From the centre outward:
  - the **tower**;
  - an open **atrium**;
  - the **cell ring**: 12 cells with barred, see-through doors and a bunk each. One cell is **Solitary**. Four radial **spokes** run through the ring;
  - the **corridor ring**: roofed, so the tower can never see into it;
  - the **yard**: open sky, with crates;
  - the **perimeter wall**.
- **Gaze shadows**: the tower is tall, so each blocker hides the tiles behind it out to a distance of `h * d / (TOWER_H - h)`. Hugging a wall or crate hides you.
- **Exits**:
  - **Gate** (south): needs a keycard.
  - **4 perimeter windows**: smash one, then vault out. Smashing is loud.
  - **Sewer grate**: pry it for 2 turns with a crowbar.
  - **Laundry chute**: a locked hatch in the corridor's outer wall.
- **Sectors**: 4 rings (A atrium, B cells, C corridor, D yard) × 8 octants. Labels look like `D-NE`.

## Prisoner turn [inferred]
- **Movement points (MP)**: 4. −1 when carrying a heavy item (crowbar). −1 at Dread 3 or more.
- **Step costs**:

  | Step | Cost |
  |---|---|
  | floor | 1 |
  | vent | 2 |
  | vault a smashed window | 2 |
  | opening a closed door | +1 |
  | a tile beside a crate (ducking behind cover) | +1 |

- **Gaits**:

  | Gait | Cost | Makes noise on |
  |---|---|---|
  | Sneak | double | grate and glass only |
  | Walk | normal | grate, gravel, puddle, glass (soft soles silence gravel and puddles) |
  | Run | +2 MP | every step |

- **Clue precision**: a clue gives the exact tile when it comes from inside the Watcher's real 90° wedge and the tile isn't roofed, when it is under Echo, or when it is loud (a smash or a Shoulder). Otherwise it gives the surface and sector only. Clues are labelled P1–P6.
- **Locks**: a lockpick takes 2 turns, or 1 turn for the Solitary door. A keycard takes 1 MP, is instant and silent, and is used up. The gate opens only with a keycard.
- **Rescue**: opening the Solitary door frees everyone inside.

## Watcher phase [inferred details]
1. Rotate in 45° steps, up to 90° from the start of the round. There are 8 headings.
2. Commit.
3. Use one skill, or pass.

The heading the Watcher commits is also their "passive wedge" for exact clues during the next prisoner phase.

### Watcher skills

| Skill | C | Start | Effect |
|---|---|---|---|
| Gaze | 2 | 1 | Real cast: the wedge at a depth band (Near r < 7.5, Mid < 12.5, Far beyond). |
| Feint | 1 | 1 | A bluff cast 45° to either side of the heading. +1 Dread to everyone it touches. Reveals nothing. |
| Voice | 3 | 0 | "I see you in ___" for one sector. +2 Dread to everyone in it. |
| Echo | 4 | 0 | One octant: next prisoner phase, every step there is exact and quiet steps are heard. |
| Lockdown | 3 | 1 | Seal doors, cell doors and the chute in one octant for 2 rounds. (Tuned from 5/0: the roofed chute is out of the Gaze's reach, so Lockdown is the Watcher's only answer to it.) |
| Floodlight | 4 | 0 | One sector for 2 rounds: gaze shadows there no longer hide anyone (roofs still do). |

### Charges and accuracy
- **Timing**: with `n` charges banked, the next charge takes `C × 2^n` ticks. A tick is one round for the Watcher and one own turn for a prisoner.
- **Accuracy**:
  - **Distance** is measured from the nearest tile the skill affected to the nearest free prisoner or this round's noise.
  - **Grades**:

    | Grade | Distance | Timer multiplier |
    |---|---|---|
    | Sharp | ≤ 2 | ×0.5 |
    | Near | ≤ 5 | ×1 |
    | Wild | > 5 | ×1.5 |

- **Refusals**: a refused use spends nothing.

## Capture: two strikes [inferred, from research]
This follows Specter Ops' seen/spotted with a Last Seen marker, Fury of Dracula's reveal-then-fight, and Nuns on the Run's Vanished marker.

1. **Spotted**: a real Gaze hits an uncovered prisoner.
   - The Watcher sees the exact tile.
   - The prisoner becomes **Hunted** through the next 2 Watcher phases.
2. **Caught**: a real Gaze hits a Hunted prisoner.
   - They go to Solitary and drop their items where they stood.
   - Free prisoners within 6 tiles gain +1 Dread.

**Covered** means any of:
- the tile isn't visible from the tower (roofed or in a gaze shadow);
- on a bunk without having moved last turn;
- under the Ghost's Hold Still.

**Grace**: no Spotted results in round 1.

**Win**:
- Prisoners win when ⌈N/2⌉ of them escape.
- The Watcher wins at the dawn roll call (end of round 20) or as soon as that target is out of reach.

## Dread [inferred]
- **Range**: 0–5.
- **Rises**:

  | Event | Dread |
  |---|---|
  | touched by any visible cast, real or Feint, on an unroofed tile | +1 |
  | Voice names your sector | +2 |
  | a teammate is caught within 6 tiles | +1 |

- **Falls**:
  - −1 when a turn ends hidden and still.
  - −2 for Steady, which takes the whole turn.
- **Effects**:
  - Dread 3 or more: −1 MP.
  - Dread 5 at the end of a turn: **Panic**. Next turn is forced to Run, then Dread resets to 3.

## Prisoner archetypes [inferred]
Each prisoner starts with 1 charge.

| Archetype | Skill | C | Effect |
|---|---|---|---|
| Ghost | Hold Still | 3 | Covered until their next turn if they don't move |
| Runner | Sprint | 3 | +3 MP, every step loud |
| Tinker | Quick Pick | 3 | Opens an adjacent lock instantly (not the gate); crafts scrap into a lockpick for 2 MP |
| Trickster | Decoy | 2 | A fake step clue up to 5 tiles away. Pebbles let anyone do it once. |
| Lookout | Read the Tower | 5 | Learns the true heading to one of two adjacent headings; shared with the team |
| Brute | Shoulder | 4 | Breaks an adjacent lock or window for 2 MP. Loud, exact clue. |

## Items [inferred]
Up to 2 can be carried: lockpick, keycard, soft soles, rag, mirror shard, pebbles, crowbar (heavy) and scrap wire. Item effects are described in `ITEMS` in `constants.js`.

## Information rules (binding for code)
- The UI, audio and AI read state only through `viewFor(game, role)` in `src/core/view.js`.
- "May this viewer see X" (`viewFor`) and "may this viewer act now" (`canAct`) are separate checks.
- **Prisoners** share one team view.
  - They never get the heading, the Watcher's skills, Echo, or whether a cast was real. They learn a cast was real only from a Spotted or Caught result, or a mirror.
- **The Watcher** never gets:
  - free prisoners' tiles, except through exact clues and sightings;
  - the decoy flag;
  - who a cast touched;
  - item spots.
- **AIs** receive a view, never `game.s`.
- **Simulation randomness**: only the seeded RNG in `src/core/rng.js`.

## Presentation (owner feedback, round 1)
These rules change how the game looks and sounds, never the rules engine.
- **[owner]** The map is dark. Light comes only from:
  - the tower's glow;
  - a few lamps;
  - a small radius around each prisoner, in the prisoners' view;
  - floodlit sectors and live gaze beams;
  - lightning.
  
  Items keep a faint glint so they can still be found.
- **[owner]** Tiles are large. The camera opens close up, about 38 px per tile on a phone, and follows the active prisoner or the Watcher's aim. ⤢ toggles the full-board overview, and you can pinch, scroll or drag to pan and zoom.
- **[owner]** Prisoner movement is planned first:
  - Arrows or taps draw a route line, costed and marked with noisy and exposed steps.
  - Nothing moves and no movement points are spent until the player confirms with **Move**.
  - Back or B removes the last step.
- **[owner]** The setup screen has a **?** pop-up for every seat that explains its skill.
- **[owner]** Weather changes and is seeded per game (`src/game/weather.js`).
  - Each round the sky drifts one step between clear, drizzle, rain and storm. Over many games that comes to about 17%, 30%, 33% and 20% of rounds.
  - Storms throw lightning that shines through the windows and gate into the map, followed by thunder. **[inferred]** Lightning is visual and audio only and reveals nothing to the Watcher.
- **[owner]** The game has its own score, separate from the menu, and the tension rises with events. That tension comes from dawn approaching, Hunted prisoners, recent sightings, Lockdown, your Dread, and how close the prisoners are to winning.
- **[owner]** Sounds are muffled by walls between the source and the listener. The listener is your prisoner, or the tower for the Watcher. Rain and music are muffled indoors.

## Balance status and candidate variants [inferred]
**AI-vs-AI medium results** (60 games per cell), Watcher win rate:

| Prisoners | Watcher win |
|---|---|
| N=1 | 38% |
| N=3 | 28% |
| N=6 | 25% |

The target is 45–55%.

**Diagnosis**: two-strike capture rarely converts. Across 40 games at N=3 there were 45 Spotted but only 6 Caught, because Hunted prisoners hide under the corridor roof.

**Variant flags** in `VARIANTS` (`src/core/constants.js`), all off by default:

| Flag | Rule | Measured effect |
|---|---|---|
| `smashEndsTurn` | Smashing a window ends your turn | no measured effect |
| `huntedBlocksExit` | A Hunted prisoner cannot use an exit | no measured effect alone |
| `huntedTracked` | A Hunted prisoner's every step is an exact clue | N=1 rises to 47% (57% with all three); N≥3 does not move |

None of these fixes N≥3. That needs a decision about scaling the Watcher with the number of prisoners, which is pending with the owner.

## Rings redesign (owner decisions, round 2): supersedes the board and capture sections above where they conflict
- **[owner]** The prison is five concentric rings to escape, one after another. Prisoners start in the innermost ring and must get through every ring wall.
  1. Cell block: atrium and cells.
  2. Workshops and laundry.
  3. Inner yard: open.
  4. Guard corridor: roofed, with locked bulkheads.
  5. Outer yard: up to the perimeter wall and its exits.
- **[owner]** The real Gaze is one tapered beam along the heading, through all rings at once. It narrows outward:

  | Ring | Beam width |
  |---|---|
  | 1 | 90° |
  | 2 | 80° |
  | 3 | 70° |
  | 4 | 60° |
  | 5 | 45° |

  There is no depth choice any more. A Feint is the same tapered shape, cast 45° to one side.
- **[owner]** A real Gaze hit (outside an Alarm) is never an instant capture.
  - **In an open area** (the atrium or a yard): the prisoner is sent back to their own cell. They keep their items and stay in the game.
  - **Anywhere else visible** (cells, workshops, passages): the prisoner is Spotted and Hunted. A second hit while Hunted sends them back to their cell.
- **[owner]** Every hit gives the prisoner a hard gut check: a flash, a screen shake, a stinger, the heartbeat, and a vibration where the device allows it.
- **[owner]** **Alarm** is a new Watcher skill.
  - Sirens are announced to everyone, and it lasts 2 rounds.
  - It has a long recharge and holds at most 1 charge.
  - While it sounds, every real Gaze hit on an uncovered prisoner is a capture to Solitary. Teammates can still rescue from Solitary.
- **[inferred]** The map is about 51×51. Sectors are 5 rings × 8 octants (A–E). Dawn is retuned for the larger map by the balance harness.
- **[owner]** Rings are larger, with more space to move. The map is 73×73.

  | Ring | Radius |
  |---|---|
  | A | 3.5–13 |
  | B | 13–19 |
  | C | 19–25 |
  | D | 25–29.5 |
  | E | 29.5–35.3 |

  **[inferred]** Crates and items are scaled up to match, and dawn is provisionally round 28, pending the balance harness.

### Balance on the rings map (AI vs AI, 20–30 games per cell)
Medium-difficulty Watcher win rate, against a target of 45–55%:

| Prisoners | Watcher win |
|---|---|
| N=1 | 95% |
| N=3 | 47–60% |
| N=6 | 5–17% |

- Every capture so far happens under Alarm.
- Most send-backs happen in ring A, the atrium.
- No single global number closes the gap between N=3 and N=6, so an N-dependent rule is needed: an escape target, dawn length or Watcher actions that scale with N. Pending the owner's decision.

### Balance by team size: research, tests and decisions (round 3)
**Research** (pages read, not search snippets):
- **Nuns on the Run** (rulespal.com rulebook transcription, "Game End & Winning" and "Catching a Novice"):
  - The guards win at "capture points greater than or equal to the number of players", or after turn 15.
  - A caught novice is sent back toward her cell and keeps her keys.
- **Dead by Daylight** (deadbydaylight.wiki.gg "Exit Gates", "Powering-Up"): the escape work scales with the team, "Generators (equal to Survivors starting the Trial + 1)".
- **Not Alone** (A.V. Club review, 2017): "The fewer players on the Hunted side, the more unbalanced… the Creature can focus just on cornering one player."

**Tested** (AI vs AI, medium, 30 games per cell unless noted):

| Change | Result | Kept? |
|---|---|---|
| `sealUsedExits`: an exit used this round closes before the Watcher acts | N=6 7% → 10%; escapes per game unchanged at 2.9 | No (flag left off) |
| `smallTeamSlowEye`: Gaze and Alarm recharge ×1.5 at N=1, ×1.25 at N=2 | No effect (83% → 87%) | No (flag left off) |
| Dawn by team size | N=6 dawn 18 gave 47%; dawn 21 gave 23% | Yes |
| `solitaryRelease` 4: Solitary lasts 4 rounds, then you're returned to your cell | Removed every "too few left" loss at N=1 | Yes |

About sealing exits: the premise was true (16 of 20 N=6 games shared an exit), but the cause was wrong. Teams just found other exits.

**Adopted** ([inferred]):
- `DAWN_BY_N`: 28 for 1 to 3 prisoners, 24 for 4, 21 for 5, 18 for 6.
- `solitaryRelease` = 4 rounds. This fits the owner's "never an instant capture" for a lone prisoner as well.

**Still open**:
- **N=1**: the Watcher still wins 60–85%. The lone AI prisoner escapes only 0.2–0.3 times per game and panics often, so the AI's Dread handling may be to blame rather than the rules. That needs human play.
- **N=6**: medium results swing between 10% and 50% across seed sets, so map-to-map variance is large. Cells of 20–30 games cannot tune it.
- **Confirmation** (120 games, N=6, medium, dawn 18): the Watcher wins 42% and 40% on two separate seed sets of 60. The 10% from 20 harness games was sampling and map variance.

## Day and Night (owner decisions, round 4): supersedes the earlier start-of-game rules
- **[owner]** A game starts at **sunrise** with the cell doors open. Prisoners may wander the common area of ring 1, which is **much larger** now, and gather items dropped there.
- **[owner]** The Watcher does not hunt by day.
- **[owner]** At **sunset** the prison goes into lockdown and prisoners return to their cells for **headcount**. Then **lights out**.
- **[owner]** After lights out the escape begins. Prisoners pick cell locks, force vents and so on. **The Watcher begins hunting once it notices one prisoner missing.**
- **[owner]** Night cells are **locked**, and every cell has a way out:
  - a bolted vent forced at night (slow and noisy);
  - or the door lock, picked with a lockpick found by day.
- **[owner]** By day the Watcher watches and has **one Shakedown** at headcount: it searches one prisoner's cell and confiscates their parcels.
- **[owner]** Day items are **parcels**. Everyone sees who picks one up, but not what is inside. Contents are revealed in the cell at lights out.
- **[owner, tentative: "maybe"]** The day is free roam, not turn-based. Implemented as real time on fixed ticks; see the plan.

**[inferred]** rules, from the approved plan:
- **Day timing**: about 120 s, then a 30 s headcount.
- **Ready**: the day ends early once every human prisoner is Ready in their cell.
- **Late to headcount**: escorted back, parcels confiscated, +2 Dread.
- **Floor parcels at lights out**: confiscated if the tower can see them; kept if stashed in shadow or under a roof.
- **Before the hunt**:
  - a real Gaze is a **bed check**, with no spotting and no sending back;
  - Lockdown, Floodlight and Alarm stay locked until the hunt begins.
- **Bed dummy**: a possible parcel that fools one bed check.
- **Vents**: forcing one takes 2 turns, with a clue each turn.
- **Cell locks**: picking one takes 1 turn.
- **Map**: 85×85. Ring A runs to radius 19, with the common yard to 14 and a roofed canteen and showers. Rings B–E keep their sizes.
- **[inferred]** The Watcher only knows a cell door or vent as it looked the last time its real beam covered it (`s.doorSeen`). A lock picked in the dark is not "noticed" until a Gaze shows it, which keeps the owner's rule that the hunt starts once the Watcher notices. Before this, the hunt started by round 2–4 from leaked door state.

### Balance after Day and Night (AI vs AI, medium, two seed sets of 40 games each, with the door-state leak fixed)
**Tested values:**

| Prisoners | Dawn (round) | Watcher wins, set A / set B | Combined |
|---|---|---|---|
| 1 | 36 | 53% / 58% | 55% |
| 3 | 26 | 33% / 50% | |
| 3 | 24 | 50% / 55% | 52% |
| 6 | 18 | 38% / 38% | 38% |
| 6 | 17 | 63% / 58% | 60% |

**Adopted** ([inferred]): `DAWN_BY_N` = 36 for 1 prisoner, 30 for 2, 24 for 3, 21 for 4, 19 for 5, 18 for 6. The values for 2, 4 and 5 are interpolated.

**N=6** cannot be centred with whole rounds. 18 is chosen on the prisoner-friendly side because the owner's latest direction was "the game starts too harsh".

**Map variance**: across 10-seed blocks the Watcher's win rate still ranges about 30–70%.
