// Game constants. docs/DESIGN.md is the human-readable source of truth; keep
// the two in step. Numbers here are tuned by tests/balance.mjs.

export const SIZE = 33;
export const CENTER = 16; // tower centre tile (x and y)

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

// Ring radii (tile-centre distance from tower centre)
export const R = Object.freeze({
  TOWER: 2.5, ATRIUM: 6, CELLS: 9.5, CORRIDOR: 12.5, YARD: 15.5, PERIM: 16.6,
});
export const RING_NAMES = ['A', 'B', 'C', 'D']; // atrium, cells, corridor, yard
export const RING_LABELS = ['Atrium', 'Cell ring', 'Corridor', 'Yard'];
export const OCTANTS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

// Elevation model for the gaze: the tower is tall, so a blocker casts a
// "gaze shadow" behind it of length h * d / (TOWER_H - h).
export const TOWER_H = 10;
export const HEIGHT = { [T.WALL]: 2, [T.DOOR]: 2, [T.CRATE]: 1, [T.VENT]: 2, [T.WINDOW]: 2,
  [T.GATE]: 2, [T.SOLDOOR]: 2, [T.CHUTE]: 2 };

// Gaze depth bands (by radius)
export const BANDS = [
  { id: 'near', label: 'Near', r0: 2.5, r1: 7.5 },
  { id: 'mid', label: 'Mid', r0: 7.5, r1: 12.5 },
  { id: 'far', label: 'Far', r0: 12.5, r1: 17 },
];

export const RULES = Object.freeze({
  DAWN: 20,              // rounds; the game ends after the Watcher phase of this round
  GRACE_ROUNDS: 1,       // no Spotted results in these rounds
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
  EFFECT_ROUNDS: 2,      // Lockdown / Floodlight duration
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
});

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
export const VARIANTS = { smashEndsTurn: false, huntedBlocksExit: false, huntedTracked: false };
