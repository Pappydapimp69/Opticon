// Shared helpers for the AIs: static map tables, visibility from PUBLIC
// architecture state (doors, windows, floodlights), movement costs that mirror
// rules.stepCost, bounded Dijkstra, and small belief-grid utilities.
//
// Everything here takes a view (from viewFor) or its `map`, never a game.
// The map arrays in a view are shared with the live game, so nothing in this
// module ever writes into view.map.
import { SIZE, T, NOISY, LOUD_EVEN_SNEAKING, SOFTENED, RINGS, OPEN_ZONES } from '../core/constants.js';
import { xy, angleOf, radiusOf, sectorOf, octantOf, ringOf, inBeam, angDiff, visibleFromTower, SECTOR_COUNT } from '../core/geometry.js';

export const NT = SIZE * SIZE;
const infoCache = new WeakMap();

/** Static per-map tables, cached on the (shared, immutable) type array. */
export function mapInfo(map) {
  let mi = infoCache.get(map.type);
  if (mi) return mi;
  const type = map.type;
  const perim = new Set(map.perimWindows);
  const stand = new Uint8Array(NT);
  const exitT = new Uint8Array(NT);
  const nb = new Int32Array(NT * 4).fill(-1);
  const crateAdj = new Uint8Array(NT);
  const ang = new Float32Array(NT), rad = new Float32Array(NT);
  const sec = new Uint8Array(NT), oct = new Uint8Array(NT), ring = new Int8Array(NT).fill(-1);
  const open = new Uint8Array(NT);
  const standList = [];
  const bunks = [];
  for (let i = 0; i < NT; i++) {
    const [x, y] = xy(i);
    const t = type[i];
    stand[i] = (t === T.FLOOR || t === T.BUNK || t === T.SEWER || t === T.VENT || t === T.DOOR ||
      t === T.BARDOOR || t === T.SOLDOOR || (t === T.WINDOW && !perim.has(i))) ? 1 : 0;
    exitT[i] = (t === T.GATE || t === T.CHUTE || perim.has(i)) ? 1 : 0;
    if (stand[i]) standList.push(i);
    if (t === T.BUNK) bunks.push(i);
    const d4 = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let k = 0; k < 4; k++) {
      const nx = x + d4[k][0], ny = y + d4[k][1];
      if (nx >= 0 && ny >= 0 && nx < SIZE && ny < SIZE) nb[i * 4 + k] = ny * SIZE + nx;
    }
    ang[i] = angleOf(x, y); rad[i] = radiusOf(x, y);
    sec[i] = sectorOf(x, y); oct[i] = octantOf(x, y);
    ring[i] = Math.min(RINGS.length - 1, ringOf(x, y));
    open[i] = map.zone && OPEN_ZONES.has(map.zone[i]) && (t === T.FLOOR || t === T.SEWER) ? 1 : 0;
  }
  for (let i = 0; i < NT; i++) {
    if (type[i] !== T.FLOOR) continue;
    for (let k = 0; k < 4; k++) { const j = nb[i * 4 + k]; if (j >= 0 && type[j] === T.CRATE) crateAdj[i] = 1; }
  }
  // The tapered beam (standable tiles only) for the 8 centre angles: the real
  // Gaze, a Feint (heading +-45) and the passive view all use this shape.
  const beam = [], wedge = [];
  for (let c = 0; c < 8; c++) {
    const w = new Uint8Array(NT);
    const list = [];
    for (const i of standList) { const [x, y] = xy(i); if (inBeam(x, y, c * 45)) { w[i] = 1; list.push(i); } }
    wedge.push(w); beam.push(Int32Array.from(list));
  }
  const DIRN = ['E', 'W', 'S', 'N'];
  mi = {
    type, stand, exitT, nb, crateAdj, ang, rad, sec, oct, ring, open, beam, wedge, DIRN, SECTORS: SECTOR_COUNT, size: SIZE,
    standList: Int32Array.from(standList), bunks, perim,
    gate: map.gate, chute: map.chute, sewer: map.sewer, perimWindows: map.perimWindows,
    solDoor: map.solitary ? map.solitary.door : -1, solInterior: map.solitary ? map.solitary.interior : [],
    cells: map.cells || [],
  };
  mi.dExit = staticExitDistance(mi, map);
  infoCache.set(map.type, mi);
  return mi;
}

/** Direction name for a step from a to an adjacent b. */
export function dirTo(mi, a, b) {
  for (let k = 0; k < 4; k++) if (mi.nb[a * 4 + k] === b) return mi.DIRN[k];
  return null;
}

function staticExitDistance(mi, map) {
  const src = [];
  for (let i = 0; i < NT; i++) if (mi.exitT[i] || i === map.sewer) src.push([i, 0]);
  const cost = (i) => (mi.stand[i] ? (map.type[i] === T.VENT ? 2 : map.type[i] === T.DOOR || map.type[i] === T.BARDOOR ? 2 : 1) : Infinity);
  return fieldDijkstra(mi, src, cost).dist;
}

// ---------- heap + Dijkstra ----------
export class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const topV = v[0]; this.topKey = k[0];
    const lk = k.pop(), lv = v.pop();
    const n = k.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return topV;
  }
}

/**
 * Backward multi-source field: dist[j] = cheapest cost from j to any source,
 * where moving into tile k costs enterCost(k). Sources are [tile, initial,
 * label]. Only statically standable tiles are expanded into.
 */
export function fieldDijkstra(mi, sources, enterCost) {
  const dist = new Float64Array(NT).fill(Infinity);
  const label = new Int16Array(NT).fill(-1);
  const h = new MinHeap();
  for (const [t, c0, lab] of sources) {
    if (c0 < dist[t]) { dist[t] = c0; label[t] = lab ?? 0; h.push(c0, t); }
  }
  const ec = new Float64Array(NT).fill(NaN);
  while (h.size) {
    const k = h.pop();
    const d = h.topKey;
    if (d > dist[k]) continue;
    let c = ec[k];
    if (Number.isNaN(c)) { c = enterCost(k); ec[k] = c; }
    if (!Number.isFinite(c)) continue;
    const nd = d + c;
    for (let q = 0; q < 4; q++) {
      const j = mi.nb[k * 4 + q];
      if (j < 0 || !mi.stand[j]) continue;
      if (nd < dist[j]) { dist[j] = nd; label[j] = label[k]; h.push(nd, j); }
    }
  }
  return { dist, label };
}

/**
 * Forward bounded search from `start`: tiles reachable for at most `budget`
 * movement. stepCost(j) returns the movement to enter j (Infinity = blocked);
 * extra(j) is a non-movement penalty accumulated along the path (noise).
 * terminal(j) tiles are reachable but not expanded (exits).
 */
const fwdDist = new Float64Array(NT).fill(Infinity);
export function forwardSearch(mi, start, budget, stepCost, extra = null, terminal = null) {
  const touched = [start];
  const prev = new Map();
  const pen = new Map();
  fwdDist[start] = 0; pen.set(start, 0);
  const h = new MinHeap();
  h.push(0, start);
  const out = [];
  while (h.size) {
    const k = h.pop();
    const key = h.topKey;
    const d = fwdDist[k];
    if (key > d + pen.get(k) * 1e-3 + 1e-9) continue;
    out.push(k);
    if (k !== start && terminal && terminal(k)) continue;
    for (let q = 0; q < 4; q++) {
      const j = mi.nb[k * 4 + q];
      if (j < 0) continue;
      const c = stepCost(j);
      if (!Number.isFinite(c)) continue;
      const nd = d + c;
      if (nd > budget + 1e-9) continue;
      const np = pen.get(k) + (extra ? extra(j) : 0);
      const old = fwdDist[j];
      if (nd < old - 1e-9 || (Math.abs(nd - old) < 1e-9 && np < pen.get(j) - 1e-9)) {
        if (old === Infinity) touched.push(j);
        fwdDist[j] = nd; pen.set(j, np); prev.set(j, k);
        h.push(nd + np * 1e-3, j);
      }
    }
  }
  const res = { tiles: [], cost: new Map(), pen, prev, start };
  const seen = new Set();
  for (const k of out) { if (seen.has(k)) continue; seen.add(k); res.tiles.push(k); res.cost.set(k, fwdDist[k]); }
  for (const t of touched) fwdDist[t] = Infinity;
  return res;
}

export function pathTo(res, end) {
  const path = [];
  let k = end;
  while (k !== res.start && k !== undefined) { path.push(k); k = res.prev.get(k); }
  return path.reverse();
}

// ---------- public-state geometry ----------
export function heightFn(view) {
  const { map, doors, windows } = view;
  return (b) => {
    const d = doors[b];
    if (d && d.open) return 0;
    if (map.type[b] === T.WINDOW && windows[b]) return 0;
    return map.height[b];
  };
}

/** Which standable tiles the tower can see right now (architecture is public). */
export function visibilityGrid(view, mi) {
  const hAt = heightFn(view);
  const flood = new Set();
  for (const e of view.effects) if (e.kind === 'floodlight' && e.until >= view.round) flood.add(e.sector);
  const vis = new Uint8Array(NT);
  for (const i of mi.standList) vis[i] = visibleFromTower(view.map, i, hAt, flood.has(mi.sec[i])) ? 1 : 0;
  return vis;
}

/** Movement cost to enter tile i, mirroring rules.stepCost from public state. */
export function enterCost(view, mi, i, gait = 'walk') {
  const t = mi.type[i];
  let c = 1;
  switch (t) {
    case T.FLOOR: case T.BUNK: case T.SEWER: break;
    case T.VENT: if (view.doors[i]?.locked) return Infinity; c = 2; break; // cell vents are bolted until forced
    case T.WINDOW: if (!view.windows[i] || view.boarded?.[i]) return Infinity; c = 2; break;
    case T.DOOR: case T.BARDOOR: case T.SOLDOOR: case T.GATE: case T.CHUTE: {
      const d = view.doors[i];
      if (!d || d.locked || d.sealedUntil >= view.round) return Infinity;
      if (!d.open) c += 1;
      break;
    }
    default: return Infinity;
  }
  if (t === T.FLOOR && mi.crateAdj[i]) c += 1;
  if (gait === 'sneak') c *= 2;
  return c;
}

export function stepNoisy(surf, gait, sprint, softsoles) {
  if (gait === 'run' || sprint) return true;
  if (gait === 'sneak') return LOUD_EVEN_SNEAKING.has(surf);
  if (softsoles && SOFTENED.has(surf)) return false;
  return NOISY.has(surf);
}

/** Is tile i an exit a prisoner escapes through by stepping on it, given public state? */
export function isOpenExit(view, mi, i) {
  const t = mi.type[i];
  if (t === T.GATE || t === T.CHUTE) { const d = view.doors[i]; return !!d && !d.locked; }
  if (t === T.SEWER) return !!view.doors[i]?.open;
  if (t === T.WINDOW) return mi.perim.has(i) && !!view.windows[i] && !view.boarded?.[i];
  return false;
}

// ---------- belief utilities ----------
export function normalize(b, floor = 1e-7) {
  let s = 0;
  for (let i = 0; i < b.length; i++) s += b[i];
  if (s <= 0) return 0;
  for (let i = 0; i < b.length; i++) { const v = b[i] / s; b[i] = v < floor ? 0 : v; }
  return s;
}

export function uniformOver(tiles) {
  const b = new Float64Array(NT);
  if (!tiles.length) return b;
  for (const t of tiles) b[t] += 1 / tiles.length;
  return b;
}

/** Mask of tiles within `budget` movement of any source tile (walk costs). */
export function reachMask(view, mi, sources, budget) {
  const mask = new Uint8Array(NT);
  const src = [];
  for (const s of sources) {
    if (mi.stand[s]) src.push(s);
    else for (let q = 0; q < 4; q++) { const j = mi.nb[s * 4 + q]; if (j >= 0 && mi.stand[j]) src.push(j); }
  }
  for (const s of src) mask[s] = 1;
  if (budget <= 0) return mask;
  // forward multi-source bounded Dijkstra (doors at their public state; locked passable
  // only if already standing in them)
  const dist = new Map();
  const h = new MinHeap();
  for (const s of src) { dist.set(s, 0); h.push(0, s); }
  while (h.size) {
    const k = h.pop(); const d = h.topKey;
    if (d > dist.get(k)) continue;
    for (let q = 0; q < 4; q++) {
      const j = mi.nb[k * 4 + q];
      if (j < 0 || !mi.stand[j]) continue;
      const c = enterCost(view, mi, j);
      if (!Number.isFinite(c)) continue;
      const nd = d + c;
      if (nd > budget) continue;
      if (nd < (dist.get(j) ?? Infinity)) { dist.set(j, nd); mask[j] = 1; h.push(nd, j); }
    }
  }
  return mask;
}

export function entropy8(p) {
  let e = 0;
  for (const v of p) if (v > 1e-12) e -= v * Math.log2(v);
  return e;
}

export { xy, angDiff };
