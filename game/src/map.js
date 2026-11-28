// map.js — Procedural panopticon map generation for Opticon 3D.
// Pure data: no rendering, no DOM. Runs in browser (ES module) and Node.
//
// The world is a square grid. The Watcher's tower sits dead center, ringed by an
// impassable moat, then a series of concentric playable "rings" (bands) that wrap
// the tower. Prisoners spawn in the outermost ring and must reach an EXIT gate.
//
// Coordinates: grid[y][x]. Chebyshev radius r = max(|x-cx|, |y-cy|) defines bands.

export const TILE = Object.freeze({
  FLOOR: 0,
  WALL: 1,
  MOAT: 2,
  TOWER: 3,
});

export const OBJ = Object.freeze({
  NONE: 0,
  DOOR: 1, // blocks until opened; opening is silent, costs 1 MP
  GLASS: 2, // a breakable window on a WALL tile; blocks until broken (loud,
  // costs 1 MP), then passable + sight-open permanently — a deliberate
  // shortcut/distraction tool, not a floor hazard.
  SWITCH: 3, // toggles a linked light group; silent, costs 1 MP
  EXIT: 4, // reach it to win (prisoner)
  LIGHT: 5, // a lamp fixture; emits light when its group is on
  ITEM: 6, // a one-use pickup lying on the floor; see ITEM_KINDS + map.items
});

// Prisoner pickups. Each is a small twist on a system that ALREADY exists
// (noise / doors / lights) rather than a new mechanic — and each declares
// what the map must actually contain for it to be usable, so a generator
// that happened to roll zero doors never scatters lockpicks nobody can
// spend (`requires: null` = always usable).
export const ITEM_KINDS = Object.freeze({
  DISTRACT: "distract", // fake a noise ping on a chosen tile — the prisoner's own bluff
  MUFFLE: "muffle", // this turn's movement noise is suppressed
  LOCKPICK: "lockpick", // open an adjacent door for free (normally costs 1 MP)
  CUTTERS: "cutters", // at an adjacent switch: kill that light group permanently
  // Plucked from the all-seeing bird. The one thing this game keeps from a
  // Prisoner is where the eye is actually pointed — bluffs exist precisely to
  // poison that guess. The feather answers it, once.
  FEATHER: "feather",
  // ---- Custody items ----
  // Being seized gives you three turns and, bare-handed, poor odds. These are
  // the three ways to spend an inventory slot on insurance instead of tempo:
  // get out NOW, buy more time, or take the guard off you. Each answers a
  // different reason you are still in that cell.
  SHIM: "shim", // held only: slip the cuffs immediately, guard or no guard
  TRANSFER: "transfer", // held only: forged papers reset the processing clock
  FLARE: "flare", // any time: drag a quadrant's guards to a burning tile
});

// `blurb` says what the item DOES, `use` says how to fire it. Both are part of
// the item's definition rather than tucked into the how-to-play panel, because
// pickup is automatic — you walk over a thing and now you are carrying it, with
// no shop screen or inspect step in between. Reported from play: "I picked up a
// pair of scissors and had no idea what it was used for." An icon plus a noun
// is not a rule; the HUD needs the rest of the sentence.
//
// `targeted: true` means the item needs a direction after arming, which is what
// makes the difference between "press 1" and "press 1, then press a direction"
// — the step players were silently missing.
export const ITEM_INFO = Object.freeze({
  [ITEM_KINDS.DISTRACT]: {
    weight: 3,
    label: "Distraction", icon: "🔔", requires: null, targeted: true,
    blurb: "Throws a fake noise for the Watcher to chase, somewhere that isn't you.",
    use: "pick the direction to throw it",
  },
  [ITEM_KINDS.MUFFLE]: {
    weight: 3,
    label: "Muffle", icon: "🧣", requires: null, targeted: false,
    blurb: "Silences this turn's movement: run the full 3 tiles quietly, with no noise mark and no loud turn for the eye to catch.",
    use: "spends the moment you press it",
  },
  [ITEM_KINDS.LOCKPICK]: {
    weight: 3,
    label: "Lockpick", icon: "🗝️", requires: OBJ.DOOR, targeted: true,
    blurb: "Opens a door next to you for free, instead of spending your move on it.",
    use: "pick the direction of the door",
  },
  [ITEM_KINDS.CUTTERS]: {
    weight: 3,
    label: "Cutters", icon: "✂️", requires: OBJ.SWITCH, targeted: true,
    blurb: "Kills a whole bank of lights for good, and the tower cannot restore it. Dark and quiet, the gaze cannot take you.",
    use: "stand next to a light switch and pick its direction",
  },
  [ITEM_KINDS.FEATHER]: {
    weight: 1,
    label: "Golden Feather", icon: "🪶", requires: null, targeted: false,
    blurb: "Shows the eye's true facing for one round, so your Gaze readout stops saying \"?\".",
    use: "spends the moment you press it",
  },
  // `heldOnly` items are dead weight until you are caught — that is the trade.
  // They are marked so the HUD can grey them out and say why, rather than
  // letting a player burn a turn discovering it.
  [ITEM_KINDS.SHIM]: {
    weight: 2,
    label: "Shim", icon: "🧷", requires: null, targeted: false, heldOnly: true,
    blurb: "Slips the cuffs. Walks you out of custody at once, even with a guard standing over you.",
    use: "spends the moment you press it",
  },
  [ITEM_KINDS.TRANSFER]: {
    weight: 2,
    label: "Forged Transfer", icon: "📋", requires: null, targeted: false, heldOnly: true,
    blurb: "The tower's own paperwork says you belong elsewhere. Resets your processing clock to full.",
    use: "spends the moment you press it",
  },
  [ITEM_KINDS.FLARE]: {
    weight: 2,
    label: "Flare", icon: "🔥", requires: null, targeted: true,
    blurb: "Pulls every guard in that quadrant to where it lands and costs them a move. Thrown from a cell, you slip away under it.",
    use: "pick the direction to throw it",
  },
});

export const DIRS = Object.freeze(["North", "East", "South", "West"]);
export const DIR_VEC = Object.freeze([
  { dx: 0, dy: -1 }, // North
  { dx: 1, dy: 0 }, // East
  { dx: 0, dy: 1 }, // South
  { dx: -1, dy: 0 }, // West
]);

// Small deterministic PRNG (mulberry32) so maps are reproducible from a seed.
export function makeRng(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Default map shape. Grid is derived so all rings fit with a 1-tile outer wall.
export const MAP_DEFAULTS = Object.freeze({
  towerRadius: 2, // tower spans Chebyshev r <= towerRadius (a (2R+1)^2 block)
  moatThickness: 2,
  ringCount: 4,
  ringThickness: 3,
  border: 1, // outer bounding wall thickness
  prisonerCount: 1, // how many spawn points to place (map.spawns); map.spawn stays the primary one either way
  // One-use prisoner pickups scattered on floor (map.items). 10, up from 5:
  // five across a 35x35 building, shared with two companions who pick them up
  // too, meant most players met one or two a game and almost never a custody
  // item, which made custody luck rather than preparation.
  itemCount: 10,
});

export function computeGridSize(cfg = MAP_DEFAULTS) {
  const playRadius =
    cfg.towerRadius + cfg.moatThickness + cfg.ringCount * cfg.ringThickness;
  const half = playRadius + cfg.border;
  return 2 * half + 1; // odd => a true center tile
}

// Classify a Chebyshev radius into a band.
// returns { kind: 'tower'|'moat'|'ring'|'border', ring: n|null }
export function classifyRadius(r, cfg = MAP_DEFAULTS) {
  const moatOuter = cfg.towerRadius + cfg.moatThickness;
  const playOuter = moatOuter + cfg.ringCount * cfg.ringThickness;
  if (r <= cfg.towerRadius) return { kind: "tower", ring: null };
  if (r <= moatOuter) return { kind: "moat", ring: null };
  if (r <= playOuter) {
    const ring = Math.floor((r - moatOuter - 1) / cfg.ringThickness) + 1;
    return { kind: "ring", ring };
  }
  return { kind: "border", ring: null };
}

// Quadrant of a tile relative to center: 0..3 (N/E/S/W), matching DIRS.
// Ties on the diagonal are broken toward N/S (vertical dominance) for coverage.
export function quadrantOf(x, y, cx, cy) {
  const dx = x - cx;
  const dy = y - cy;
  if (dx === 0 && dy === 0) return 0;
  if (Math.abs(dy) >= Math.abs(dx)) return dy < 0 ? 0 : 2; // N : S
  return dx > 0 ? 1 : 3; // E : W
}

// Generate a full map object.
export function generateMap(seed = 1, cfg = MAP_DEFAULTS) {
  const rng = makeRng(seed);
  const size = computeGridSize(cfg);
  const c = (size - 1) / 2;

  const tiles = grid(size, TILE.FLOOR);
  const objects = grid(size, OBJ.NONE);
  const ring = grid(size, 0); // 0 => not a playable ring
  const quad = grid(size, -1);
  const lightGroup = grid(size, -1); // which switch-group a LIGHT/SWITCH belongs to

  const moatOuter = cfg.towerRadius + cfg.moatThickness;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.max(Math.abs(x - c), Math.abs(y - c));
      const cl = classifyRadius(r, cfg);
      if (cl.kind === "tower") tiles[y][x] = TILE.TOWER;
      else if (cl.kind === "moat") tiles[y][x] = TILE.MOAT;
      else if (cl.kind === "border") tiles[y][x] = TILE.WALL;
      else {
        tiles[y][x] = TILE.FLOOR;
        ring[y][x] = cl.ring;
        quad[y][x] = quadrantOf(x, y, c, c);
      }
    }
  }

  // --- The building itself, laid out like the place it depicts (Panopticon.md:
  // concentric rings around the tower). A wall ring separates each ring from
  // the next, crossed only at a few openings per side, some of them doors,
  // and spoke walls on the diagonals split each ring into quadrant wings.
  // This replaced open floor with ~20 randomly scattered wall blocks, where
  // "rings" were only labels and doors stood in open floor to be walked
  // round. Connected BY CONSTRUCTION (every wall has openings on every side,
  // and every spoke has a gap in the outer yard), not carved afterwards.
  const openings = buildRingWalls(tiles, objects, ring, size, c, cfg, rng);

  // --- Lights + switches: each ring gets a few lamp fixtures grouped to a
  // switch. A placement that would block a corridor is skipped.
  const lights = placeLightsAndSwitches(tiles, objects, ring, lightGroup, size, c, cfg, rng, openings);

  // --- Windows: breakable shortcuts on "thin" wall segments (floor on both
  // opposite sides), so breaking one actually connects two areas.
  placeWindows(tiles, objects, ring, size, rng, cfg);


  // --- Exit gate: on the outer edge of the outermost ring, one cardinal side.
  const exit = placeExit(tiles, objects, ring, size, c, cfg, rng);

  // --- Prisoner spawn(s): outermost ring, opposite side from the exit. All
  // additional spawns (for prisonerCount > 1) are placed via a floor-only
  // BFS from the primary spawn, so they land in the SAME connected
  // component by construction — ensureConnected below only needs to
  // guarantee the primary spawn reaches the exit for all of them to.
  const spawns = placeSpawns(tiles, objects, ring, size, c, cfg, exit, cfg.prisonerCount || 1, rng);
  const spawn = spawns[0];

  // Repair connectivity: guarantee spawn can reach exit (flood fill; carve if needed).
  ensureConnected(tiles, objects, size, spawn, exit);

  // --- Item pickups. Placed LAST, on purpose: an item's eligibility depends
  // on what the generator actually produced (doors/switches are probabilistic
  // — addBoundaryDoors rolls per slot, so a map CAN come out with zero), and
  // ensureConnected may carve tiles that change the layout. Deciding the pool
  // only once the world is final is what keeps a lockpick from ever spawning
  // on a doorless map.
  const items = placeItems(tiles, objects, ring, size, rng, cfg);

  // Fixed per-quadrant guard posts for the Watcher's DISPATCH skill — one
  // per cardinal side, symmetric by construction (same as the panopticon's
  // ring layout), at the outer edge so dispatched guards have real ground
  // to cover before reaching the interior.
  //
  // The gate also sits at the outer edge of a cardinal side, so on the gate's
  // side the post landed beside it on every map (196 of 200 seeds adjacent, 2
  // on the gate tile itself). A guard sees one square and spends nothing while
  // it has no noise to chase, so one dispatch there parked a guard on the exit
  // for the rest of the game. Checked against the gate the generator actually
  // placed (opticon#E16: validate against the finished world, not the plan),
  // that post slides along the edge, away from the gate, still in its quadrant.
  const guardPosts = DIR_VEC.map(({ dx, dy }) => {
    const r = Math.floor(size / 2) - 2;
    let x = Math.max(1, Math.min(size - 2, c + dx * r));
    let y = Math.max(1, Math.min(size - 2, c + dy * r));
    if (Math.max(Math.abs(x - exit.x), Math.abs(y - exit.y)) < GATE_POST_CLEARANCE) {
      const px = dy !== 0 ? 1 : 0, py = dx !== 0 ? 1 : 0; // along the edge
      const away = (x - exit.x) * px + (y - exit.y) * py >= 0 ? 1 : -1;
      x = Math.max(1, Math.min(size - 2, x + px * away * (GATE_POST_CLEARANCE + 1)));
      y = Math.max(1, Math.min(size - 2, y + py * away * (GATE_POST_CLEARANCE + 1)));
    }
    const found = nearestFloor(tiles, objects, size, x, y);
    if (found) { x = found.x; y = found.y; }
    return { x, y };
  });

  return {
    seed,
    cfg,
    size,
    center: { x: c, y: c },
    tiles,
    objects,
    ring,
    quad,
    lightGroup,
    lights, // [{x,y,group,radius}]
    lightState: lights.reduce((m, l) => ((m[l.group] = true), m), {}), // group -> on/off
    items, // [{x,y,kind}] — one-use prisoner pickups; kinds are map-validated
    exit, // {x,y}
    spawn, // {x,y} — the primary spawn, unchanged shape for existing callers
    spawns, // [{x,y}, ...] — length === cfg.prisonerCount, spawns[0] === spawn
    guardPosts, // [{x,y}, ...] length 4, index === quadrant (0 N, 1 E, 2 S, 3 W)
    ringCount: cfg.ringCount,
  };
}

function grid(n, fill) {
  return Array.from({ length: n }, () => new Array(n).fill(fill));
}

function inBounds(x, y, size) {
  return x >= 0 && y >= 0 && x < size && y < size;
}

// Wall rings between the play rings, openings through them, and spoke walls
// on the diagonals. Returns the set of opening tiles (y*size+x) so later
// placement can keep them clear.
//
// Every wall ring gets OPENINGS_PER_SIDE openings on each of its four sides,
// so every quadrant wing connects inward and outward; every spoke is open in
// the outer yard, so the four quadrants connect to each other there. That is
// what makes the whole building one connected space by construction.
const OPENINGS_PER_SIDE = 3;
const DOOR_SHARE = 0.5;        // share of openings that are doors, not archways
const INNER_SPOKE_GAP = 0.75;  // chance an inner ring's spoke has a gap
function buildRingWalls(tiles, objects, ring, size, c, cfg, rng) {
  const moatOuter = cfg.towerRadius + cfg.moatThickness;
  const openings = new Set();
  const mark = (x, y) => openings.add(y * size + x);
  const wallAt = (x, y) => { tiles[y][x] = TILE.WALL; ring[y][x] = 0; };

  // Wall rings: the outermost row of every ring but the last.
  const wallRadii = [];
  for (let k = 1; k < cfg.ringCount; k++) wallRadii.push(moatOuter + k * cfg.ringThickness);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const r = Math.max(Math.abs(x - c), Math.abs(y - c));
      if (wallRadii.includes(r)) wallAt(x, y);
    }
  }

  // Spokes: the diagonals through every ring.
  const playOuter = moatOuter + cfg.ringCount * cfg.ringThickness;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const dx = x - c, dy = y - c;
      const r = Math.max(Math.abs(dx), Math.abs(dy));
      if (r <= moatOuter || r > playOuter) continue;
      if (Math.abs(dx) === Math.abs(dy)) wallAt(x, y);
    }
  }
  // Spoke gaps: one tile of each spoke, per ring. Always in the outer yard
  // (the guarantee), by chance further in (loops, so a wing is not a dead end).
  const diagonals = [[1, -1], [1, 1], [-1, 1], [-1, -1]];
  for (let k = 1; k <= cfg.ringCount; k++) {
    const inner = moatOuter + (k - 1) * cfg.ringThickness + 1;
    const outer = k < cfg.ringCount ? inner + cfg.ringThickness - 2 : playOuter;
    for (const [sx, sy] of diagonals) {
      if (k < cfg.ringCount && rng() >= INNER_SPOKE_GAP) continue;
      const r = inner + Math.floor(rng() * (outer - inner + 1));
      const x = c + sx * r, y = c + sy * r;
      tiles[y][x] = TILE.FLOOR;
      ring[y][x] = k;
      mark(x, y);
      // An archway, never a door: the gap sits between two diagonal wall
      // tiles, so a door there would hang in no straight wall.
      if (k < cfg.ringCount) rng(); // keep the stream's draw count stable
    }
  }

  // Openings through each wall ring, OPENINGS_PER_SIDE per side, kept off
  // the corners and apart from each other.
  for (let i = 0; i < wallRadii.length; i++) {
    const R = wallRadii[i];
    for (const { dx, dy } of DIR_VEC) {
      const span = R - 2; // offsets along the side, corners excluded
      const picks = [];
      let guard = 50;
      while (picks.length < OPENINGS_PER_SIDE && guard-- > 0) {
        const t = -span + Math.floor(rng() * (2 * span + 1));
        if (picks.some((u) => Math.abs(u - t) < 3)) continue;
        picks.push(t);
      }
      for (const t of picks) {
        const x = c + dx * R + (dy !== 0 ? t : 0);
        const y = c + dy * R + (dx !== 0 ? t : 0);
        tiles[y][x] = TILE.FLOOR;
        ring[y][x] = 0; // a passage, not a place: nothing is placed on it
        mark(x, y);
        if (rng() < DOOR_SHARE) objects[y][x] = OBJ.DOOR;
      }
    }
  }
  return openings;
}

// A window only makes sense on a "thin" wall segment — one with FLOOR on
// both opposite sides (N/S or E/W) — so breaking it actually joins two
// areas into a shortcut, rather than opening onto a dead corner or the
// moat/tower. Placed independently of `ring` (a wall tile between two rings
// has `ring === 0` itself, which would incorrectly skip every candidate).
function placeWindows(tiles, objects, ring, size, rng, cfg) {
  const attempts = size * size * 0.05;
  for (let i = 0; i < attempts; i++) {
    const x = 1 + Math.floor(rng() * (size - 2));
    const y = 1 + Math.floor(rng() * (size - 2));
    if (tiles[y][x] !== TILE.WALL) continue;
    if (objects[y][x] !== OBJ.NONE) continue;
    const nsOpen = tiles[y - 1][x] === TILE.FLOOR && tiles[y + 1][x] === TILE.FLOOR;
    const ewOpen = tiles[y][x - 1] === TILE.FLOOR && tiles[y][x + 1] === TILE.FLOOR;
    if (!nsOpen && !ewOpen) continue;
    if (rng() < 0.35) objects[y][x] = OBJ.GLASS;
  }
}

// Scatter one-use pickups on plain floor. An item kind is only eligible if
// the finished map actually contains the object it acts on — otherwise a
// player picks up a lockpick on a doorless map and can never spend it, which
// reads as a broken item rather than an unlucky seed. DISTRACT/MUFFLE have
// no dependency (`requires: null`) so the pool is never empty.
function placeItems(tiles, objects, ring, size, rng, cfg) {
  const present = new Set();
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) present.add(objects[y][x]);
  }
  const pool = Object.values(ITEM_KINDS).filter((k) => {
    const req = ITEM_INFO[k].requires;
    return req == null || present.has(req);
  });
  if (!pool.length) return [];
  // Weighted, not uniform. A flat pool meant every new item kind quietly made
  // the Golden Feather rarer — it was 1-in-5 when it was written and would be
  // 1-in-8 now — and it would have scattered custody insurance as often as the
  // tools you use every turn. Weight makes the rate a decision instead of a
  // side effect of how many kinds happen to exist.
  const totalWeight = pool.reduce((a, k) => a + (ITEM_INFO[k].weight ?? 1), 0);
  const pick = (r) => {
    let t = r * totalWeight;
    for (const k of pool) {
      t -= ITEM_INFO[k].weight ?? 1;
      if (t < 0) return k;
    }
    return pool[pool.length - 1];
  };

  const items = [];
  // Raised from 5 alongside the custody kit: the same count spread over eight
  // kinds instead of five would have left most maps with no way out of a cell.
  const want = cfg.itemCount == null ? 7 : cfg.itemCount;
  let guard = size * size;
  while (items.length < want && guard-- > 0) {
    const x = 1 + Math.floor(rng() * (size - 2));
    const y = 1 + Math.floor(rng() * (size - 2));
    if (tiles[y][x] !== TILE.FLOOR) continue;
    if (objects[y][x] !== OBJ.NONE) continue;
    if (ring[y][x] === 0) continue;
    if (items.some((it) => Math.max(Math.abs(it.x - x), Math.abs(it.y - y)) <= 2)) continue;
    const kind = pick(rng());
    objects[y][x] = OBJ.ITEM;
    items.push({ x, y, kind });
  }
  return items;
}

function placeLightsAndSwitches(tiles, objects, ring, lightGroup, size, c, cfg, rng, openings = new Set()) {
  const lights = [];
  let group = 0;
  // A lamp or a switch is solid, and the corridors are two squares wide, so a
  // badly placed pair could wall a wing off. Refuse any spot next to an
  // opening, and any spot that would cut floor off from the rest.
  const nextToOpening = (x, y) => DIR_VEC.some(({ dx, dy }) => openings.has((y + dy) * size + (x + dx)));
  const reachableCount = () => {
    let start = null;
    for (let y = 0; y < size && !start; y++) for (let x = 0; x < size && !start; x++) {
      if (passableForConnectivity(tiles, objects, x, y, size)) start = { x, y };
    }
    return start ? floodReachable(tiles, objects, size, start).size : 0;
  };
  let open = reachableCount();
  // Two solids side by side can hide one behind the other in a corner pocket
  // (the floor count below cannot see that: neither is floor), so keep them apart.
  const nextToSolid = (x, y) => DIR_VEC.some(({ dx, dy }) => {
    const o = objects[y + dy] && objects[y + dy][x + dx];
    return o === OBJ.LIGHT || o === OBJ.SWITCH;
  });
  const trySolid = (spot, obj) => {
    if (!spot || nextToOpening(spot.x, spot.y) || nextToSolid(spot.x, spot.y)) return false;
    objects[spot.y][spot.x] = obj;
    const now = reachableCount();
    if (now !== open - 1) { objects[spot.y][spot.x] = OBJ.NONE; return false; }
    open = now;
    return true;
  };
  for (let rIdx = 1; rIdx <= cfg.ringCount; rIdx++) {
    const perRing = 2 + (rIdx % 2); // 2 or 3 lamp groups per ring
    for (let k = 0; k < perRing; k++) {
      let spot = null;
      for (let tries = 0; tries < 8 && !spot; tries++) {
        const at = randomFloorInRing(tiles, objects, ring, size, rIdx, rng);
        if (trySolid(at, OBJ.LIGHT)) spot = at;
      }
      if (!spot) continue;
      const g = group++;
      lightGroup[spot.y][spot.x] = g;
      lights.push({ x: spot.x, y: spot.y, group: g, radius: 3 + (rIdx % 2) });
      // A switch a short distance away, same ring.
      // Its switch, somewhere else in the same ring. A few tries, since a
      // refused spot is common in narrow corridors.
      for (let tries = 0; tries < 8; tries++) {
        const sw = randomFloorInRing(tiles, objects, ring, size, rIdx, rng);
        if (trySolid(sw, OBJ.SWITCH)) { lightGroup[sw.y][sw.x] = g; break; }
      }
    }
  }
  return lights;
}

// How far (in squares, Chebyshev) a guard post must stand from the gate.
// 3 is the smallest distance at which a guard idling at its post (sight 1)
// cannot see the gate or any square beside it. Measured over 150 AI-vs-AI
// games a tier, guards camped at the gate had been making many last-step
// captures: escape went 74/53/25% (easy/medium/hard) with the post beside the
// gate, 77/67/40% at 3, 83/79/57% at 6. 3 removes the camping and keeps the
// most of the guards' reach; set it to 0 to restore the old placement.
export const GATE_POST_CLEARANCE = 3;

function placeExit(tiles, objects, ring, size, c, cfg, rng) {
  // Exit sits on the outer edge of the outermost ring, on a random cardinal side.
  const side = Math.floor(rng() * 4);
  const { dx, dy } = DIR_VEC[side];
  const rr = cfg.towerRadius + cfg.moatThickness + cfg.ringCount * cfg.ringThickness;
  let x = c + dx * rr;
  let y = c + dy * rr;
  x = Math.max(1, Math.min(size - 2, x));
  y = Math.max(1, Math.min(size - 2, y));
  tiles[y][x] = TILE.FLOOR;
  objects[y][x] = OBJ.EXIT;
  // Clear a short lead-in so the gate isn't walled off.
  const ix = c + dx * (rr - 1);
  const iy = c + dy * (rr - 1);
  if (tiles[iy] && tiles[iy][ix] === TILE.FLOOR && objects[iy][ix] === OBJ.LIGHT) objects[iy][ix] = OBJ.NONE;
  return { x, y, side };
}

function placeSpawn(tiles, objects, ring, size, c, cfg, exit) {
  // Spawn in an INNER ring (near the tower — maximum tension under the eye),
  // offset ~90 degrees from the exit so the run is a bounded radial+lateral
  // journey outward toward the gate, not a half-circumference slog.
  const spawnSide = (exit.side + 1) % 4;
  const { dx, dy } = DIR_VEC[spawnSide];
  const innerR = cfg.towerRadius + cfg.moatThickness + 2; // just inside ring 1
  let x = Math.max(1, Math.min(size - 2, c + dx * innerR));
  let y = Math.max(1, Math.min(size - 2, c + dy * innerR));
  // Clear floor only: a spawn on a switch or lamp tile (both solid) left the
  // prisoner standing inside an object, and the connectivity check, which
  // starts from the spawn, then found nothing and carved through walls.
  const found = nearestFloor(tiles, objects, size, x, y, true);
  if (found) {
    x = found.x;
    y = found.y;
  }
  tiles[y][x] = TILE.FLOOR;
  if (objects[y][x] === OBJ.DOOR || objects[y][x] === OBJ.LIGHT) objects[y][x] = OBJ.NONE;
  return { x, y };
}

// Places `count` spawn points: the primary one via placeSpawn (unchanged —
// offset ~90deg from the exit, per the T24 bounded-run design), then the
// group's remaining members via farthest-point sampling over every floor
// tile reachable from the primary. Reachable-from-primary keeps the exit
// connectivity guarantee (ensureConnected only has to carve FROM the
// primary; anything already in its connected component is exit-reachable
// too), but picking the candidate FARTHEST from every spawn chosen so far
// (rng-broken ties) spreads the group across the map's quadrants instead of
// clustering them in one corner, which is what nearest-first BFS did.
function placeSpawns(tiles, objects, ring, size, c, cfg, exit, count, rng = Math.random) {
  const primary = placeSpawn(tiles, objects, ring, size, c, cfg, exit);
  const spawns = [primary];
  if (count <= 1) return spawns;

  // Collect every open-floor tile reachable from the primary spawn.
  const seen = new Set([`${primary.x},${primary.y}`]);
  const queue = [primary];
  const candidates = [];
  while (queue.length) {
    const cur = queue.shift();
    for (const { dx, dy } of DIR_VEC) {
      const nx = cur.x + dx;
      const ny = cur.y + dy;
      if (!inBounds(nx, ny, size)) continue;
      const key = `${nx},${ny}`;
      if (seen.has(key)) continue;
      seen.add(key);
      if (tiles[ny][nx] !== TILE.FLOOR) continue;
      // A switch can never actually be crossed (see pathfind.js
      // prisonerPassable) — treating it as a pass-through node here would
      // "discover" candidates only reachable by walking through one, which
      // real in-game pathing then can't actually reach.
      if (objects[ny][nx] === OBJ.SWITCH || objects[ny][nx] === OBJ.LIGHT) continue;
      queue.push({ x: nx, y: ny });
      if (objects[ny][nx] === OBJ.NONE) candidates.push({ x: nx, y: ny });
    }
  }

  while (spawns.length < count && candidates.length) {
    let bestIdx = 0;
    let bestDist = -1;
    for (let i = 0; i < candidates.length; i++) {
      const cand = candidates[i];
      let minDist = Infinity;
      for (const s of spawns) {
        const d = Math.abs(cand.x - s.x) + Math.abs(cand.y - s.y);
        if (d < minDist) minDist = d;
      }
      // Tiny rng-scaled jitter so ties (common on symmetric maps) don't
      // always resolve to the same candidate — keeps spawns seed-varied
      // rather than deterministic-degenerate across similar maps.
      const scored = minDist + rng() * 0.5;
      if (scored > bestDist) { bestDist = scored; bestIdx = i; }
    }
    spawns.push(candidates[bestIdx]);
    candidates.splice(bestIdx, 1);
  }
  // A tight corner could run out of reachable open floor — reuse the primary
  // tile rather than leave a slot undefined; rules.js never requires
  // distinct starting tiles (two prisoners CAN share a spawn cell).
  while (spawns.length < count) spawns.push({ x: primary.x, y: primary.y });
  return spawns;
}

function randomFloorInRing(tiles, objects, ring, size, rIdx, rng) {
  for (let tries = 0; tries < 60; tries++) {
    const x = 1 + Math.floor(rng() * (size - 2));
    const y = 1 + Math.floor(rng() * (size - 2));
    if (ring[y][x] === rIdx && tiles[y][x] === TILE.FLOOR && objects[y][x] === OBJ.NONE) {
      return { x, y };
    }
  }
  return null;
}

function nearestFloor(tiles, objects, size, sx, sy, clearOnly = false) {
  const seen = new Set();
  const q = [{ x: sx, y: sy }];
  while (q.length) {
    const { x, y } = q.shift();
    const key = y * size + x;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!inBounds(x, y, size)) continue;
    if (tiles[y][x] === TILE.FLOOR && (clearOnly ? objects[y][x] === OBJ.NONE : objects[y][x] !== OBJ.DOOR)) return { x, y };
    for (const { dx, dy } of DIR_VEC) q.push({ x: x + dx, y: y + dy });
  }
  return null;
}

// Passable for connectivity purposes: floors, and doors (they can be opened),
// and glass/switch/light-adjacent floors. Tower/moat/wall/border block.
function passableForConnectivity(tiles, objects, x, y, size) {
  if (!inBounds(x, y, size)) return false;
  const t = tiles[y][x];
  if (t !== TILE.FLOOR) return false;
  const o = objects[y][x];
  if (o === OBJ.LIGHT) return false; // lamp fixture is solid
  // A switch can never actually be occupied (stepping toward one only
  // toggles it in place — see rules.js moveActivePrisoner), so it must not
  // count as a connectivity pass-through either, or the generator could
  // "guarantee" a route that real movement can never actually complete.
  if (o === OBJ.SWITCH) return false;
  return true; // doors count as passable (openable)
}

function ensureConnected(tiles, objects, size, spawn, exit) {
  // BFS from spawn; if exit unreachable, carve a path by knocking walls toward it.
  const reached = floodReachable(tiles, objects, size, spawn);
  if (reached.has(exit.y * size + exit.x)) return;
  // Greedy carve: walk from exit toward spawn, converting blockers to floor.
  let x = exit.x;
  let y = exit.y;
  let guard = size * size;
  while ((x !== spawn.x || y !== spawn.y) && guard-- > 0) {
    const sx = Math.sign(spawn.x - x);
    const sy = Math.sign(spawn.y - y);
    // Prefer the axis with greater remaining distance.
    if (Math.abs(spawn.x - x) >= Math.abs(spawn.y - y) && sx !== 0) x += sx;
    else if (sy !== 0) y += sy;
    else if (sx !== 0) x += sx;
    if (!inBounds(x, y, size)) break;
    if (tiles[y][x] !== TILE.TOWER && tiles[y][x] !== TILE.MOAT) {
      tiles[y][x] = TILE.FLOOR;
      if (objects[y][x] === OBJ.LIGHT || objects[y][x] === OBJ.WALL) objects[y][x] = OBJ.NONE;
    }
  }
}

function floodReachable(tiles, objects, size, start) {
  const seen = new Set();
  const q = [start];
  while (q.length) {
    const { x, y } = q.pop();
    const key = y * size + x;
    if (seen.has(key)) continue;
    if (!passableForConnectivity(tiles, objects, x, y, size)) continue;
    seen.add(key);
    for (const { dx, dy } of DIR_VEC) q.push({ x: x + dx, y: y + dy });
  }
  return seen;
}
