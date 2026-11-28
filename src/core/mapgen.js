// Procedural panopticon: five rings around the tower ([owner] round 2).
//   A  cell block   atrium + 12 barred cells (+ Solitary) + 4 spoke passages
//   B  workshops    8 rooms: roofed workshops (N/E/S/W) and open courtyards
//   C  inner yard   open sky, crates
//   D  guard ring   roofed corridor split by bulkheads, some locked; the laundry chute
//   E  outer yard   open sky to the perimeter wall: gate, four windows, sewer grate
//
// Walls between regions are the "4-boundary" of the inner region: every tile
// with a 4-neighbour in the next region out. Any 4-step path outward must
// cross one, so each ring wall is a guaranteed barrier, and a door is a wall
// tile that touches open floor on both sides.
import { SIZE, T, SURF, R, ZONE } from './constants.js';
import { idx, xy, inBounds, angleOf, radiusOf, angDiff, buildRays } from './geometry.js';
import { makeRng, next, int, shuffle } from './rng.js';

const REG = { TOWER: 0, ATRIUM: 1, CELLS: 2, WORK: 3, INNER: 4, GUARD: 5, OUTER: 6, OUT: 7 };
const SLOT_DEG = 22.5;
export const SPOKE_SLOTS = [0, 4, 8, 12];
export const SOLITARY_SLOT = 2;
const N4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];

function regionAt(x, y) {
  const r = radiusOf(x, y);
  if (r < R.TOWER) return REG.TOWER;
  if (r < R.ATRIUM) return REG.ATRIUM;
  if (r < R.CELLS) return REG.CELLS;
  if (r < R.WORKSHOPS) return REG.WORK;
  if (r < R.INNER_YARD) return REG.INNER;
  if (r < R.GUARD) return REG.GUARD;
  if (r < R.OUTER_YARD) return REG.OUTER;
  return REG.OUT;
}
const slot16 = (x, y) => Math.round(angleOf(x, y) / SLOT_DEG) % 16;
const room8 = (x, y) => Math.round(angleOf(x, y) / 45) % 8;           // rooms centred on N, NE, ...
const seg8 = (x, y) => Math.floor(angleOf(x, y) / 45) % 8;            // bulkhead segments between them

export function neighbours4(i) {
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
  const type = new Uint8Array(n), height = new Uint8Array(n), roof = new Uint8Array(n);
  const surf = new Array(n).fill(SURF.CONCRETE);
  const region = new Uint8Array(n), zone = new Uint8Array(n).fill(ZONE.WALL);
  const slot = new Int8Array(n).fill(-1), part = new Int8Array(n).fill(-1);
  const isSpokeSlot = (s) => SPOKE_SLOTS.includes(s);
  const doors = {};

  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const i = idx(x, y);
    const rg = regionAt(x, y);
    region[i] = rg;
    type[i] = rg === REG.TOWER ? T.TOWER : rg === REG.OUT ? T.OUTSIDE : T.FLOOR;
    if (rg === REG.CELLS) slot[i] = slot16(x, y);
    if (rg === REG.WORK) part[i] = room8(x, y);
    if (rg === REG.GUARD) { part[i] = seg8(x, y); roof[i] = 1; }
  }
  const wall = (i, h) => { type[i] = T.WALL; height[i] = h; zone[i] = ZONE.WALL; roof[i] = 0; };
  const boundaryOut = (i) => neighbours4(i).some((j) => region[j] === region[i] + 1);

  // 1. Dividers inside a ring: a tile with a 4-neighbour in the next slot/room/segment.
  for (let i = 0; i < n; i++) {
    const rg = region[i];
    if (rg === REG.CELLS) {
      const s = slot[i];
      if (neighbours4(i).some((j) => region[j] === REG.CELLS && slot[j] === (s + 1) % 16)) wall(i, 2);
    } else if (rg === REG.WORK || rg === REG.GUARD) {
      const k = part[i];
      if (neighbours4(i).some((j) => region[j] === rg && part[j] === (k + 1) % 8)) { wall(i, 2); if (rg === REG.GUARD) roof[i] = 0; }
    }
  }

  // 2. Ring walls.
  const B = { bars: [], cellBack: [], work: [], inner: [], guard: [], perim: [] };
  for (let i = 0; i < n; i++) {
    const rg = region[i];
    if (!boundaryOut(i)) continue;
    if (rg === REG.ATRIUM) {
      const cellNbrs = neighbours4(i).filter((j) => region[j] === REG.CELLS);
      const allSpoke = cellNbrs.every((j) => isSpokeSlot(slot[j]) && type[j] === T.FLOOR);
      if (!allSpoke) { type[i] = T.BARS; height[i] = 0; zone[i] = ZONE.WALL; B.bars.push(i); }
    } else if (rg === REG.CELLS) { wall(i, 2); B.cellBack.push(i); }
    else if (rg === REG.WORK) { wall(i, 1); B.work.push(i); }
    else if (rg === REG.INNER) { wall(i, 2); B.inner.push(i); }
    else if (rg === REG.GUARD) { wall(i, 1); B.guard.push(i); }
    else if (rg === REG.OUTER) { wall(i, 3); B.perim.push(i); }
  }

  // Zones for open floor
  for (let i = 0; i < n; i++) {
    if (type[i] !== T.FLOOR) continue;
    switch (region[i]) {
      case REG.ATRIUM: zone[i] = ZONE.ATRIUM; break;
      case REG.CELLS: zone[i] = isSpokeSlot(slot[i]) ? ZONE.SPOKE : ZONE.CELL; break;
      case REG.WORK: zone[i] = part[i] % 2 === 0 ? ZONE.WORKSHOP : ZONE.COURTYARD; if (zone[i] === ZONE.WORKSHOP) roof[i] = 1; break;
      case REG.INNER: zone[i] = ZONE.INNER_YARD; break;
      case REG.GUARD: zone[i] = ZONE.GUARD; break;
      case REG.OUTER: zone[i] = ZONE.OUTER_YARD; break;
    }
  }
  const openIn = (rg, extra = () => true) => (j) => region[j] === rg && type[j] === T.FLOOR && extra(j);

  // Ring A common yard: a roofed canteen and shower block (night hiding and stash spots).
  const commonRooms = [];
  for (const [name, deg] of [['canteen', 135 + (next(rng) - 0.5) * 40], ['showers', 315 + (next(rng) - 0.5) * 40]]) {
    const r0 = 5.5, r1 = 11, half = 24; // stays clear of the cell bars (r 14) so no pocket is sealed off
    const inRoom = new Set();
    for (let i = 0; i < n; i++) {
      if (region[i] !== REG.ATRIUM || type[i] !== T.FLOOR) continue;
      const [x, y] = xy(i);
      const r = radiusOf(x, y);
      if (r >= r0 && r <= r1 && angDiff(angleOf(x, y), deg) <= half) inRoom.add(i);
    }
    const interior = [];
    for (const i of inRoom) {
      if (neighbours4(i).some((j) => !inRoom.has(j))) { wall(i, 2); continue; }
      interior.push(i); roof[i] = 1; zone[i] = ZONE.COMMON_ROOM;
      surf[i] = name === 'showers' ? (next(rng) < 0.4 ? SURF.PUDDLE : SURF.GRATE) : SURF.CONCRETE;
    }
    // two doorways: one facing the tower, one facing the cells
    for (const rr of [r0, r1]) {
      let best = -1, bd = 1e9;
      for (const i of inRoom) {
        if (type[i] !== T.WALL) continue;
        const [x, y] = xy(i);
        const d = Math.abs(radiusOf(x, y) - rr) + angDiff(angleOf(x, y), deg) * 0.05;
        if (d < bd && neighbours4(i).some((j) => interior.includes(j)) && neighbours4(i).some((j) => !inRoom.has(j) && type[j] === T.FLOOR)) { bd = d; best = i; }
      }
      if (best >= 0) { type[best] = T.FLOOR; height[best] = 0; zone[best] = ZONE.ATRIUM; }
    }
    // Guarantee a way in: if this room is still sealed, open the wall tile that joins its
    // interior to outside floor (repair from clear floor only, never from inside a wall).
    const reachesOut = () => {
      if (!interior.length) return true;
      const seen = new Set([interior[0]]), q = [interior[0]];
      while (q.length) {
        const i = q.pop();
        for (const j of neighbours4(i)) {
          if (seen.has(j) || type[j] !== T.FLOOR) continue;
          if (!inRoom.has(j)) return true;
          seen.add(j); q.push(j);
        }
      }
      return false;
    };
    for (let tries = 0; tries < 6 && !reachesOut(); tries++) {
      const cand = [...inRoom].find((i) => type[i] === T.WALL && neighbours4(i).some((j) => interior.includes(j)) &&
        neighbours4(i).some((j) => !inRoom.has(j) && type[j] === T.FLOOR));
      if (cand === undefined) break;
      type[cand] = T.FLOOR; height[cand] = 0; zone[cand] = ZONE.ATRIUM;
    }
    commonRooms.push({ name, deg, interior });
  }

  /** The wall tile nearest angle `deg` at radius `r` that touches floor of both sides. */
  function pickDoor(cands, deg, r, fromOk, toOk) {
    let best = -1, bestD = 1e9;
    for (const i of cands) {
      if (type[i] !== T.WALL && type[i] !== T.BARS) continue;
      const nb = neighbours4(i);
      if (!nb.some(fromOk) || !nb.some(toOk)) continue;
      const [x, y] = xy(i);
      const d = angDiff(angleOf(x, y), deg) * (Math.PI / 180) * radiusOf(x, y) + Math.abs(radiusOf(x, y) - r) * 0.3;
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  }
  const addDoor = (i, t, kind, locked, h) => {
    type[i] = t; height[i] = h; zone[i] = ZONE.WALL; roof[i] = 0;
    doors[i] = { kind, locked, open: false };
  };
  const addWindow = (i, h) => { type[i] = T.WINDOW; height[i] = h; zone[i] = ZONE.WALL; roof[i] = 0; };

  // 3. Ring A: cells (barred doors, bunks, vents into the workshops), spokes, Solitary.
  const cells = [];
  for (let s = 0; s < 16; s++) {
    if (isSpokeSlot(s)) continue;
    const deg = s * SLOT_DEG;
    const inCell = (j) => region[j] === REG.CELLS && slot[j] === s && type[j] === T.FLOOR;
    const solitary = s === SOLITARY_SLOT;
    const d = pickDoor(B.bars, deg, R.ATRIUM, openIn(REG.ATRIUM), inCell);
    if (d >= 0) addDoor(d, solitary ? T.SOLDOOR : T.BARDOOR, solitary ? 'solitary' : 'cell', solitary, 0);
    const interior = [];
    let bunk = -1, bd = 1e9;
    for (let i = 0; i < n; i++) {
      if (!inCell(i)) continue;
      interior.push(i);
      const [x, y] = xy(i);
      const dd = angDiff(angleOf(x, y), deg) * 0.15 + Math.abs(radiusOf(x, y) - (R.CELLS - 1.4));
      if (dd < bd) { bd = dd; bunk = i; }
    }
    if (bunk >= 0 && !solitary) { type[bunk] = T.BUNK; surf[bunk] = SURF.CLOTH; }
    let vent = -1;
    if (!solitary) {
      vent = pickDoor(B.cellBack, deg, R.CELLS - 0.3, inCell, openIn(REG.WORK));
      if (vent >= 0) { type[vent] = T.VENT; height[vent] = 2; surf[vent] = SURF.METAL; doors[vent] = { kind: 'vent', locked: true, open: false }; }
    }
    cells.push({ slot: s, door: d, bunk, interior, solitary, vent });
  }
  for (const s of SPOKE_SLOTS) {
    const inSpoke = (j) => region[j] === REG.CELLS && slot[j] === s && type[j] === T.FLOOR;
    const d = pickDoor(B.cellBack, s * SLOT_DEG, R.CELLS - 0.3, inSpoke, openIn(REG.WORK));
    if (d >= 0) addDoor(d, T.DOOR, 'spoke', false, 2);
  }

  // 4. Ring B: doors between neighbouring rooms, then the outer wall to the inner yard.
  const workDividers = [];
  for (let i = 0; i < n; i++) if (region[i] === REG.WORK && type[i] === T.WALL && !B.work.includes(i)) workDividers.push(i);
  for (let k = 0; k < 8; k++) {
    const d = pickDoor(workDividers, 22.5 + 45 * k, (R.CELLS + R.WORKSHOPS) / 2,
      openIn(REG.WORK, (j) => part[j] === k), openIn(REG.WORK, (j) => part[j] === (k + 1) % 8));
    if (d >= 0) addDoor(d, T.DOOR, 'room', false, 2);
  }
  const features = (cands, angles, r, fromRg, toRg, kinds, wallH) => {
    shuffle(rng, kinds);
    angles.forEach((deg, k) => {
      const kind = kinds[k];
      if (!kind || kind === 'none') return;
      const toOk = kind === 'chute' ? openIn(fromRg) : openIn(toRg);
      const d = pickDoor(cands, deg, r, openIn(fromRg), toOk);
      if (d < 0) return;
      if (kind === 'door') addDoor(d, T.DOOR, 'ring', false, wallH);
      else if (kind === 'locked') addDoor(d, T.DOOR, 'ring', true, wallH);
      else if (kind === 'window') addWindow(d, wallH);
      else if (kind === 'chute') { addDoor(d, T.CHUTE, 'chute', true, wallH); chute = d; }
    });
  };
  let chute = -1;
  const rooms = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => 45 * k);
  const between = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => 22.5 + 45 * k);
  features(B.work, rooms, R.WORKSHOPS - 0.4, REG.WORK, REG.INNER, ['door', 'door', 'door', 'locked', 'window', 'window', 'window', 'none'], 1);
  // 5. Ring C -> D: the guard corridor's inner wall.
  features(B.inner, between, R.INNER_YARD - 0.4, REG.INNER, REG.GUARD, ['door', 'door', 'locked', 'locked', 'window', 'window', 'none', 'none'], 2);
  // 6. Ring D: bulkheads between corridor segments (some locked), then the outer wall with the chute.
  const guardDividers = [];
  for (let i = 0; i < n; i++) if (region[i] === REG.GUARD && type[i] === T.WALL && !B.guard.includes(i)) guardDividers.push(i);
  const bulkLocked = shuffle(rng, [true, true, true, false, false, false, false, false]);
  for (let k = 0; k < 8; k++) {
    const d = pickDoor(guardDividers, 45 * ((k + 1) % 8), (R.INNER_YARD + R.GUARD) / 2,
      openIn(REG.GUARD, (j) => part[j] === k), openIn(REG.GUARD, (j) => part[j] === (k + 1) % 8));
    if (d >= 0) addDoor(d, T.DOOR, 'bulkhead', bulkLocked[k], 2);
  }
  features(B.guard, between, R.GUARD - 0.4, REG.GUARD, REG.OUTER, ['door', 'door', 'locked', 'locked', 'window', 'window', 'window', 'chute'], 1);
  // 7. Perimeter: gate (S) and four windows are exits.
  const inOut = (j) => region[j] === REG.OUT;
  const gate = pickDoor(B.perim, 180, R.OUTER_YARD, openIn(REG.OUTER), inOut);
  if (gate >= 0) addDoor(gate, T.GATE, 'gate', true, 3);
  const perimWindows = [];
  for (const deg of [45, 135, 225, 315]) {
    const w = pickDoor(B.perim, deg, R.OUTER_YARD, openIn(REG.OUTER), inOut);
    if (w >= 0) { addWindow(w, 3); perimWindows.push(w); }
  }

  // 8. Surfaces
  for (let i = 0; i < n; i++) {
    if (type[i] !== T.FLOOR) continue;
    const u = next(rng);
    switch (zone[i]) {
      case ZONE.ATRIUM: surf[i] = u < 0.12 ? SURF.GRATE : SURF.CONCRETE; break;
      case ZONE.SPOKE: surf[i] = u < 0.25 ? SURF.GRATE : SURF.CONCRETE; break;
      case ZONE.WORKSHOP: surf[i] = u < 0.15 ? SURF.GRATE : u < 0.27 ? SURF.CLOTH : SURF.CONCRETE; break;
      case ZONE.COURTYARD: surf[i] = u < 0.35 ? SURF.GRAVEL : u < 0.45 ? SURF.PUDDLE : SURF.CONCRETE; break;
      case ZONE.INNER_YARD: surf[i] = u < 0.5 ? SURF.GRAVEL : u < 0.62 ? SURF.PUDDLE : SURF.CONCRETE; break;
      case ZONE.GUARD: surf[i] = u < 0.2 ? SURF.GRATE : u < 0.28 ? SURF.PUDDLE : SURF.CONCRETE; break;
      case ZONE.OUTER_YARD: surf[i] = u < 0.55 ? SURF.GRAVEL : u < 0.67 ? SURF.PUDDLE : SURF.CONCRETE; break;
    }
  }
  for (const w of perimWindows) {
    const [wx, wy] = xy(w);
    for (let i = 0; i < n; i++) {
      if (type[i] !== T.FLOOR || zone[i] !== ZONE.OUTER_YARD) continue;
      const [x, y] = xy(i);
      if (Math.hypot(x - wx, y - wy) <= 1.6) surf[i] = SURF.GLASS;
    }
  }

  // 9. Sewer grate (outer yard, away from the gate), then crates, keeping every tile reachable.
  const nearWall = (i) => neighbours4(i).some((j) => type[j] === T.WALL);
  const nearFeature = (i) => neighbours4(i).some((j) => ![T.FLOOR, T.WALL, T.OUTSIDE, T.BARS, T.CRATE].includes(type[j]));
  const pool = (z) => shuffle(rng, [...Array(n).keys()].filter((i) => type[i] === T.FLOOR && zone[i] === z));
  let sewer = -1;
  for (const i of pool(ZONE.OUTER_YARD)) {
    const [x, y] = xy(i);
    if (angDiff(angleOf(x, y), 180) > 60 && radiusOf(x, y) > R.GUARD + 1.2 && !nearFeature(i)) { sewer = i; break; }
  }
  if (sewer >= 0) { type[sewer] = T.SEWER; surf[sewer] = SURF.METAL; doors[sewer] = { kind: 'sewer', locked: true, open: false }; }
  const atrium = pool(ZONE.ATRIUM).filter((i) => radiusOf(...xy(i)) > R.TOWER + 1.5 && !nearWall(i));
  const crateCands = [...atrium.slice(0, 22), ...pool(ZONE.COURTYARD).slice(0, 22), ...pool(ZONE.INNER_YARD).slice(0, 48), ...pool(ZONE.OUTER_YARD).slice(0, 40)];
  const map0 = { type, doors };
  for (const i of crateCands) {
    if (type[i] !== T.FLOOR || nearFeature(i)) continue;
    type[i] = T.CRATE; height[i] = 1;
    if (!openRegionConnected(map0)) { type[i] = T.FLOOR; height[i] = 0; }
  }

  const map = {
    seed, type, height, roof, surf, region, zone, slot, doors, cells,
    gate, perimWindows, sewer, chute, commonRooms,
    parcelSpots: [...Array(n).keys()].filter((i) => (zone[i] === ZONE.ATRIUM || zone[i] === ZONE.COMMON_ROOM) && type[i] === T.FLOOR && radiusOf(...xy(i)) > R.TOWER + 1.5),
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
  const spots = {};
  for (let i = 0; i < type.length; i++) {
    if (type[i] !== T.FLOOR) continue;
    if (zone[i] === ZONE.CELL && map.solitary.interior.includes(i)) continue;
    if (zone[i] === ZONE.ATRIUM && radiusOf(...xy(i)) < R.TOWER + 1.2) continue;
    (spots[zone[i]] ||= []).push(i);
  }
  for (const k of Object.keys(spots)) shuffle(rng, spots[k]);
  const items = [];
  const used = new Set();
  const put = (kind, z) => {
    const list = spots[z] || [];
    while (list.length) {
      const i = list.pop();
      if (used.has(i)) continue;
      used.add(i); items.push({ tile: i, kind }); return;
    }
  };
  const Z = ZONE;
  const lp = Math.max(4, Math.ceil(prisonerCount / 2) + 3);
  for (let k = 0; k < lp - 1; k++) put('lockpick', [Z.WORKSHOP, Z.COURTYARD][k % 2]);
  put('keycard', Z.GUARD);
  if (prisonerCount >= 4) put('keycard', Z.INNER_YARD);
  put('crowbar', Z.WORKSHOP); put('crowbar', Z.INNER_YARD);
  put('softsoles', Z.COURTYARD); put('softsoles', Z.WORKSHOP);
  put('rag', Z.WORKSHOP); put('rag', Z.GUARD);
  put('mirror', Z.WORKSHOP); put('mirror', Z.COURTYARD);
  for (const z of [Z.COURTYARD, Z.INNER_YARD, Z.GUARD, Z.OUTER_YARD]) put('pebbles', z);
  put('softsoles', Z.INNER_YARD); put('rag', Z.COURTYARD); put('mirror', Z.GUARD);
  for (const z of [Z.WORKSHOP, Z.INNER_YARD, Z.GUARD]) put('scrap', z);
  return items;
}

export { REG };
export const _int = int;
