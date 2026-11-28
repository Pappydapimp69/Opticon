// Procedural panopticon layout on a square grid.
//
// Regions by radius: tower, atrium, cell zone, corridor (roofed), yard,
// outside. Walls between regions are the "4-boundary" of the inner region:
// every tile that has a 4-neighbour in the next region out. Any 4-step path
// from one region to the next must cross a boundary tile, so a ring wall is a
// guaranteed barrier and a door is a tile on it that touches both sides.
import { SIZE, CENTER, T, SURF, R } from './constants.js';
import { idx, xy, inBounds, angleOf, radiusOf, angDiff, buildRays } from './geometry.js';
import { makeRng, next, int, shuffle } from './rng.js';

const REG = { TOWER: 0, ATRIUM: 1, CELLS: 2, CORR: 3, YARD: 4, OUT: 5 };
const SLOT_DEG = 22.5;
export const SPOKE_SLOTS = [0, 4, 8, 12];
export const SOLITARY_SLOT = 2;

function regionAt(x, y) {
  const r = radiusOf(x, y);
  if (r < R.TOWER) return REG.TOWER;
  if (r < 6.5) return REG.ATRIUM;
  if (r < 9.5) return REG.CELLS;
  if (r < 12.5) return REG.CORR;
  if (r < 15.8) return REG.YARD;
  return REG.OUT;
}
const slotOf = (x, y) => Math.round(angleOf(x, y) / SLOT_DEG) % 16;
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function neighbours4(i) {
  const [x, y] = xy(i);
  const out = [];
  for (const [dx, dy] of N4) {
    const nx = x + dx, ny = y + dy;
    if (inBounds(nx, ny)) out.push(idx(nx, ny));
  }
  return out;
}

export function generateMap(seed, prisonerCount = 6) {
  const rng = makeRng(seed ^ 0x5eed);
  const n = SIZE * SIZE;
  const type = new Uint8Array(n);
  const height = new Uint8Array(n);
  const roof = new Uint8Array(n);
  const surf = new Array(n).fill(SURF.CONCRETE);
  const region = new Uint8Array(n);
  const slot = new Int8Array(n).fill(-1);
  const zone = new Uint8Array(n); // 0 atrium,1 cell,2 spoke,3 corridor,4 yard,5 wall/feature
  const isSpokeSlot = (s) => SPOKE_SLOTS.includes(s);

  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = idx(x, y);
    region[i] = regionAt(x, y);
    if (region[i] === REG.CELLS) slot[i] = slotOf(x, y);
  }

  // 1. Base fill
  for (let i = 0; i < n; i++) {
    const rg = region[i];
    if (rg === REG.TOWER) { type[i] = T.TOWER; }
    else if (rg === REG.OUT) { type[i] = T.OUTSIDE; }
    else { type[i] = T.FLOOR; }
    if (rg === REG.CORR) roof[i] = 1;
  }
  const boundaryOut = (i) => neighbours4(i).some((j) => region[j] === region[i] + 1);

  // 2. Cell dividers: a cell-zone tile with a 4-neighbour in the next slot
  for (let i = 0; i < n; i++) {
    if (region[i] !== REG.CELLS) continue;
    const s = slot[i];
    if (neighbours4(i).some((j) => region[j] === REG.CELLS && slot[j] === (s + 1) % 16)) {
      type[i] = T.WALL; height[i] = 2; zone[i] = 5;
    }
  }

  // 3. Ring boundaries
  const bars = [], cellBack = [], corrOuter = [], perim = [];
  for (let i = 0; i < n; i++) {
    const rg = region[i];
    if (rg === REG.ATRIUM && boundaryOut(i)) {
      const cellNbrs = neighbours4(i).filter((j) => region[j] === REG.CELLS);
      const allSpoke = cellNbrs.every((j) => isSpokeSlot(slot[j]) && type[j] === T.FLOOR);
      if (!allSpoke) { type[i] = T.BARS; height[i] = 0; zone[i] = 5; bars.push(i); }
    } else if (rg === REG.CELLS && boundaryOut(i) && type[i] === T.FLOOR) {
      type[i] = T.WALL; height[i] = 2; zone[i] = 5; cellBack.push(i);
    } else if (rg === REG.CORR && boundaryOut(i)) {
      type[i] = T.WALL; height[i] = 1; roof[i] = 0; zone[i] = 5; corrOuter.push(i);
    } else if (rg === REG.YARD && boundaryOut(i)) {
      type[i] = T.WALL; height[i] = 3; zone[i] = 5; perim.push(i);
    }
  }
  // Cell-zone boundary walls that are also dividers are already walls; make
  // sure they are in cellBack for door picking as well.
  for (let i = 0; i < n; i++) {
    if (region[i] === REG.CELLS && type[i] === T.WALL && boundaryOut(i) && !cellBack.includes(i)) cellBack.push(i);
  }

  // Zones for open tiles
  for (let i = 0; i < n; i++) {
    if (type[i] !== T.FLOOR) continue;
    const rg = region[i];
    zone[i] = rg === REG.ATRIUM ? 0 : rg === REG.CELLS ? (isSpokeSlot(slot[i]) ? 2 : 1)
      : rg === REG.CORR ? 3 : 4;
  }

  /** Picks the wall tile nearest angle `deg` (and radius `r`) that touches an
   * open tile of `fromZone(j)` and an open tile of `toZone(j)`. */
  function pickDoor(cands, deg, r, fromOk, toOk) {
    let best = -1, bestD = 1e9;
    for (const i of cands) {
      if (type[i] === T.FLOOR) continue;
      const nb = neighbours4(i);
      if (!nb.some(fromOk) || !nb.some(toOk)) continue;
      const [x, y] = xy(i);
      const d = angDiff(angleOf(x, y), deg) * (Math.PI / 180) * radiusOf(x, y) + Math.abs(radiusOf(x, y) - r) * 0.3;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }

  const doors = {}; // idx -> { kind, locked, open, height }
  const addDoor = (i, t, kind, locked, h) => {
    type[i] = t; height[i] = h; zone[i] = 5;
    doors[i] = { kind, locked, open: false };
  };

  // 4. Cell doors (barred, see-through), solitary door, bunks, vents
  const cells = [];
  for (let s = 0; s < 16; s++) {
    if (isSpokeSlot(s)) continue;
    const deg = s * SLOT_DEG;
    const inCell = (j) => region[j] === REG.CELLS && slot[j] === s && type[j] === T.FLOOR;
    const inAtrium = (j) => region[j] === REG.ATRIUM && type[j] === T.FLOOR;
    const d = pickDoor(bars, deg, 6, inAtrium, inCell);
    const solitary = s === SOLITARY_SLOT;
    if (d >= 0) addDoor(d, solitary ? T.SOLDOOR : T.BARDOOR, solitary ? 'solitary' : 'cell', solitary, 0);
    // bunk: interior tile nearest the back of the cell
    let bunk = -1, bd = 1e9;
    const interior = [];
    for (let i = 0; i < n; i++) {
      if (!inCell(i)) continue;
      interior.push(i);
      const [x, y] = xy(i);
      const dd = angDiff(angleOf(x, y), deg) * 0.15 + Math.abs(radiusOf(x, y) - 8.3);
      if (dd < bd) { bd = dd; bunk = i; }
    }
    if (bunk >= 0 && !solitary) { type[bunk] = T.BUNK; surf[bunk] = SURF.CLOTH; }
    if (!solitary && next(rng) < 0.55) {
      const inCorr = (j) => region[j] === REG.CORR && type[j] === T.FLOOR;
      const v = pickDoor(cellBack, deg, 9.2, inCell, inCorr);
      if (v >= 0) { type[v] = T.VENT; height[v] = 2; surf[v] = SURF.METAL; }
    }
    cells.push({ slot: s, door: d, bunk, interior, solitary });
  }

  // 5. Spoke doors into the corridor (solid, opaque)
  for (const s of SPOKE_SLOTS) {
    const deg = s * SLOT_DEG;
    const inSpoke = (j) => region[j] === REG.CELLS && slot[j] === s && type[j] === T.FLOOR;
    const inCorr = (j) => region[j] === REG.CORR && type[j] === T.FLOOR;
    const d = pickDoor(cellBack, deg, 9.2, inSpoke, inCorr);
    if (d >= 0) addDoor(d, T.DOOR, 'spoke', false, 2);
  }

  // 6. Corridor outer wall features at the 8 odd slots
  const featureAngles = [];
  for (let k = 0; k < 8; k++) featureAngles.push(22.5 + 45 * k);
  shuffle(rng, featureAngles);
  const inCorrOpen = (j) => region[j] === REG.CORR && type[j] === T.FLOOR;
  const inYardOpen = (j) => region[j] === REG.YARD && type[j] === T.FLOOR;
  const features = {};
  featureAngles.forEach((deg, k) => {
    const isChute = k === 0;
    const d = pickDoor(corrOuter, deg, 12.2, inCorrOpen, isChute ? inCorrOpen : inYardOpen);
    if (d < 0) return;
    if (isChute) { addDoor(d, T.CHUTE, 'chute', true, 1); features.chute = d; }
    else if (k <= 4) addDoor(d, T.DOOR, 'yard', k <= 2, 1); // 2 locked, 2 open
    else { type[d] = T.WINDOW; height[d] = 1; zone[d] = 5; }
  });

  // 7. Perimeter: gate (S) and four windows (diagonals) are exits
  const inOut = (j) => region[j] === REG.OUT;
  const gate = pickDoor(perim, 180, 15.5, inYardOpen, inOut);
  if (gate >= 0) addDoor(gate, T.GATE, 'gate', true, 3);
  const perimWindows = [];
  for (const deg of [45, 135, 225, 315]) {
    const w = pickDoor(perim, deg, 15.5, inYardOpen, inOut);
    if (w >= 0) { type[w] = T.WINDOW; height[w] = 3; zone[w] = 5; perimWindows.push(w); }
  }

  // 8. Surfaces
  for (let i = 0; i < n; i++) {
    if (type[i] !== T.FLOOR) continue;
    const z = zone[i], u = next(rng);
    if (z === 0) surf[i] = u < 0.12 ? SURF.GRATE : SURF.CONCRETE;
    else if (z === 2) surf[i] = u < 0.25 ? SURF.GRATE : SURF.CONCRETE;
    else if (z === 3) surf[i] = u < 0.2 ? SURF.GRATE : u < 0.28 ? SURF.PUDDLE : SURF.CONCRETE;
    else if (z === 4) surf[i] = u < 0.5 ? SURF.GRAVEL : u < 0.62 ? SURF.PUDDLE : SURF.CONCRETE;
  }
  for (const w of perimWindows) {
    const [wx, wy] = xy(w);
    for (let i = 0; i < n; i++) {
      if (type[i] !== T.FLOOR || zone[i] !== 4) continue;
      const [x, y] = xy(i);
      if (Math.hypot(x - wx, y - wy) <= 1.6) surf[i] = SURF.GLASS;
    }
  }

  // 9. Yard crates (cover) and the sewer grate; keep every exit reachable
  const nearFeature = (i) => neighbours4(i).some((j) => type[j] !== T.FLOOR && type[j] !== T.WALL && type[j] !== T.OUTSIDE);
  const yardTiles = [];
  for (let i = 0; i < n; i++) if (type[i] === T.FLOOR && zone[i] === 4) yardTiles.push(i);
  shuffle(rng, yardTiles);
  let sewer = -1;
  for (const i of yardTiles) {
    const [x, y] = xy(i);
    if (angDiff(angleOf(x, y), 180) > 60 && radiusOf(x, y) > 13.5 && !nearFeature(i)) { sewer = i; break; }
  }
  if (sewer >= 0) { type[sewer] = T.SEWER; surf[sewer] = SURF.METAL; doors[sewer] = { kind: 'sewer', locked: true, open: false }; }

  const atriumTiles = [];
  for (let i = 0; i < n; i++) if (type[i] === T.FLOOR && zone[i] === 0 && radiusOf(...xy(i)) > 3.6) atriumTiles.push(i);
  shuffle(rng, atriumTiles);
  const crateCandidates = [...yardTiles.filter((i) => type[i] === T.FLOOR).slice(0, 26), ...atriumTiles.slice(0, 3)];
  const map0 = { type, doors };
  for (const i of crateCandidates) {
    if (type[i] !== T.FLOOR || nearFeature(i)) continue;
    type[i] = T.CRATE; height[i] = 1;
    if (!openRegionConnected(map0)) { type[i] = T.FLOOR; height[i] = 0; }
  }

  const map = {
    seed, type, height, roof, surf, region, zone, slot, doors, cells,
    gate, perimWindows, sewer, chute: features.chute ?? -1,
    solitary: cells.find((c) => c.solitary),
    rays: buildRays(),
  };
  map.items = placeItems(map, rng, prisonerCount);
  return map;
}

/** Every open tile (all doors treated as passable) is in one component. */
export function openRegionConnected(map) {
  const { type } = map;
  const passable = (i) => type[i] !== T.WALL && type[i] !== T.TOWER && type[i] !== T.OUTSIDE &&
    type[i] !== T.CRATE && type[i] !== T.BARS;
  let start = -1, total = 0;
  for (let i = 0; i < type.length; i++) if (passable(i)) { total++; if (start < 0) start = i; }
  const seen = new Uint8Array(type.length);
  const q = [start]; seen[start] = 1; let count = 0;
  while (q.length) {
    const i = q.pop(); count++;
    for (const j of neighbours4(i)) if (!seen[j] && passable(j)) { seen[j] = 1; q.push(j); }
  }
  return count === total;
}

function placeItems(map, rng, prisonerCount) {
  const { type, zone } = map;
  const spots = { cell: [], corr: [], yard: [], atrium: [] };
  for (let i = 0; i < type.length; i++) {
    if (type[i] !== T.FLOOR) continue;
    if (zone[i] === 1 && !map.solitary.interior.includes(i)) spots.cell.push(i);
    else if (zone[i] === 3) spots.corr.push(i);
    else if (zone[i] === 4) spots.yard.push(i);
    else if (zone[i] === 0 && radiusOf(...xy(i)) > 3.6) spots.atrium.push(i);
  }
  for (const k of Object.keys(spots)) shuffle(rng, spots[k]);
  const items = [];
  const used = new Set();
  const put = (kind, pool) => {
    const list = spots[pool];
    while (list.length) {
      const i = list.pop();
      if (used.has(i)) continue;
      used.add(i); items.push({ tile: i, kind }); return;
    }
  };
  const lp = Math.max(2, Math.ceil(prisonerCount / 2) + 1);
  for (let k = 0; k < lp; k++) put('lockpick', k % 2 ? 'corr' : 'cell');
  put('keycard', 'atrium');
  if (prisonerCount >= 4) put('keycard', 'yard');
  put('crowbar', 'yard');
  put('softsoles', 'cell'); put('softsoles', 'corr');
  put('rag', 'corr'); put('rag', 'cell');
  put('mirror', 'cell'); put('mirror', 'corr');
  for (let k = 0; k < 3; k++) put('pebbles', ['cell', 'corr', 'yard'][k]);
  for (let k = 0; k < 3; k++) put('scrap', ['cell', 'corr', 'yard'][k]);
  return items;
}

export { REG, neighbours4 };
export const _int = int;
