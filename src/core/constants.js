// Game constants. docs/DESIGN.md is the human-readable source of truth; keep
// the two in step. Numbers here are tuned by tests/balance.mjs.

export const SIZE = 85;
export const CENTER = 42; // tower centre tile (x and y)

// Tile types
export const T = Object.freeze({
  VOID: 0, FLOOR: 1, WALL: 2, TOWER: 3, DOOR: 4, BARS: 5, BARDOOR: 6,
  VENT: 7, WINDOW: 8, CRATE: 9, BUNK: 10, GATE: 11, SEWER: 12, CHUTE: 13,
  SOLDOOR: 14, OUTSIDE: 15,
});

export const SURF = Object.freeze({
  CONCRETE: 'concrete', CLOTH: 'cloth', GRATE: 'grate', GRAVEL: 'gravel',
  PUDDLE: 'puddle', GLASS: 'glass', METAL: 'metal',
});
export const NOISY = new Set([SURF.GRATE, SURF.GRAVEL, SURF.PUDDLE, SURF.GLASS]);
/** Surfaces that make noise even when sneaking. */
export const LOUD_EVEN_SNEAKING = new Set([SURF.GRATE, SURF.GLASS]);
/** Surfaces silenced by soft soles. */
export const SOFTENED = new Set([SURF.GRAVEL, SURF.PUDDLE]);

// The five rings, from the tower outward. The real Gaze is one beam through
// all of them that narrows ring by ring ([owner] 90/80/70/60/45 degrees).
export const RINGS = Object.freeze([
  { id: 'A', name: 'Cell block', r0: 3.5, r1: 19, width: 90 },
  { id: 'B', name: 'Workshops', r0: 19, r1: 25, width: 80 },
  { id: 'C', name: 'Inner yard', r0: 25, r1: 31, width: 70 },
  { id: 'D', name: 'Guard corridor', r0: 31, r1: 35.5, width: 60 },
  { id: 'E', name: 'Outer yard', r0: 35.5, r1: 42.6, width: 45 },
]);
export const RING_NAMES = RINGS.map((r) => r.id);
export const RING_LABELS = RINGS.map((r) => r.name);
export const OCTANTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// Region radii used by the map generator (tile-centre distance from the tower).
export const R = Object.freeze({
  TOWER: 3.5, ATRIUM: 14, CELLS: 19, WORKSHOPS: 25, INNER_YARD: 31, GUARD: 35.5, OUTER_YARD: 41.3,
});

// Floor zones. Open zones are where a Gaze hit sends a prisoner straight back to their cell.
export const ZONE = Object.freeze({ ATRIUM: 0, CELL: 1, SPOKE: 2, WORKSHOP: 3, COURTYARD: 4, INNER_YARD: 5, GUARD: 6, OUTER_YARD: 7, COMMON_ROOM: 8, WALL: 9 });
export const OPEN_ZONES = new Set([ZONE.ATRIUM, ZONE.COURTYARD, ZONE.INNER_YARD, ZONE.OUTER_YARD]);

// Elevation model for the gaze: the tower is tall, so a blocker casts a
// "gaze shadow" behind it of length h * d / (TOWER_H - h).
export const TOWER_H = 14;

export const RULES = Object.freeze({
  DAWN: 28,              // rounds; the game ends after the Watcher phase of this round
  GRACE_ROUNDS: 0,       // the quiet night before the hunt replaces the old grace round
  BASE_MP: 4,
  RUN_BONUS: 2,
  SPRINT_BONUS: 3,
  HUNTED_TURNS: 2,       // counted in the prisoner's own turns
  MAX_ITEMS: 2,
  DREAD_MAX: 5,
  DREAD_SLOW: 3,         // Dread >= this costs 1 MP
  PANIC_RESET: 3,        // Dread after a panic turn
  PICK_TURNS: 2,
  PRY_TURNS: 2,
  DECOY_RANGE: 5,
  EFFECT_ROUNDS: 2,      // Lockdown / Floodlight / Alarm duration
  SENT_BACK_DREAD: 2,    // Dread added when the eye sends you back to your cell
  SEE_TEAMMATE: 6,       // tiles within which a teammate's capture raises Dread
  ACC_SHARP: 2, ACC_NEAR: 5,
  ACC_MULT: { sharp: 0.5, near: 1, wild: 1.5 },
  MAX_CHARGES: 3,
  // Charge timing, interpretation (a): from n charges, the next takes C * 2^n.
  CHARGE_GROWTH: 2,
});

export const GAITS = ['sneak', 'walk', 'run'];

export const ITEMS = Object.freeze({
  lockpick: { name: 'Lockpick', heavy: false, desc: 'Pick a locked door in 2 turns while adjacent.' },
  keycard: { name: 'Keycard', heavy: false, desc: 'Open one locked door or the gate instantly and silently. Used up.' },
  softsoles: { name: 'Soft soles', heavy: false, desc: 'Gravel and puddles stay quiet under your feet.' },
  rag: { name: 'Rag', heavy: false, desc: 'Muffles a window smash to a sector-only clue. Used up.' },
  mirror: { name: 'Mirror shard', heavy: false, desc: 'Once: learn whether the last cast that touched you was real.' },
  pebbles: { name: 'Pebbles', heavy: false, desc: 'Throw up to 5 tiles to fake a footstep clue. Used up.' },
  crowbar: { name: 'Crowbar', heavy: true, desc: 'Heavy (-1 MP). Pry the sewer grate open in 2 turns.' },
  scrap: { name: 'Scrap wire', heavy: false, desc: 'A Tinker can bend this into a lockpick.' },
  dummy: { name: 'Bed dummy', heavy: false, desc: 'Leave it on your bunk: your empty cell passes one bed check before the hunt.' },
});

/** [inferred] The day: real time on fixed ticks (owner: free roam). */
export const DAY = Object.freeze({
  TICKS_PER_SEC: 8,
  STEP_TICKS: 2,          // one tile every 2 ticks: walking pace
  DAY_TICKS: 120 * 8,     // about 2 minutes of free roam
  HEADCOUNT_TICKS: 30 * 8,
  PARCELS_BASE: 4, PARCELS_PER_N: 2,
  LATE_DREAD: 2,
  CELL_PICK_TURNS: 1, VENT_FORCE_TURNS: 2,
});
/** Skills the Watcher may use before the hunt begins (the rest unlock when a prisoner is noticed missing). */
export const QUIET_SKILLS = new Set(['gaze', 'feint', 'voice', 'echo']);

export const ARCHETYPES = Object.freeze({
  ghost: { name: 'Ghost', skill: 'holdstill', color: '#9fb4c7', blurb: 'Stillness is a hiding place.' },
  runner: { name: 'Runner', skill: 'sprint', color: '#e0a458', blurb: 'Fast, loud, gone.' },
  tinker: { name: 'Tinker', skill: 'quickpick', color: '#7fc8a9', blurb: 'No lock is a wall.' },
  trickster: { name: 'Trickster', skill: 'decoy', color: '#c58fd6', blurb: 'Lies back at the tower.' },
  lookout: { name: 'Lookout', skill: 'readtower', color: '#e2d36b', blurb: 'Reads the eye.' },
  brute: { name: 'Brute', skill: 'shoulder', color: '#d9736b', blurb: 'Doors are suggestions.' },
});
export const ARCHETYPE_ORDER = ['ghost', 'runner', 'tinker', 'trickster', 'lookout', 'brute'];

export const DIRS = { N: [0, -1], E: [1, 0], S: [0, 1], W: [-1, 0] };

/** Rule variants under evaluation (off by default; tests/balance.mjs can toggle them). */
export const VARIANTS = { smashEndsTurn: false, huntedBlocksExit: false, huntedTracked: false, sealUsedExits: false, smallTeamSlowEye: false, solitaryRelease: 4 };
/** [inferred] Dawn by team size: bigger teams get a shorter night (measured, see DESIGN.md). */
export const DAWN_BY_N = { 1: 36, 2: 30, 3: 24, 4: 21, 5: 19, 6: 18 };
/** Gaze and Alarm recharge multiplier by prisoner count when smallTeamSlowEye is on (Feint/Voice stay cheap). */
export const SMALL_TEAM_EYE = { 1: 1.5, 2: 1.25 };
