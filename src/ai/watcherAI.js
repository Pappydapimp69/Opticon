// Watcher AI. Reads ONLY a watcher view (viewFor(game, 'watcher')) and its
// own memory. It keeps a belief grid per free prisoner and picks the heading
// and skill with the best expected value. The real Gaze is one tapered beam
// along the heading (no depth choice); a Feint is the same beam at +-45.
import { T, RULES, QUIET_SKILLS } from '../core/constants.js';
import { makeRng, next, hash } from '../core/rng.js';
import {
  NT, mapInfo, visibilityGrid, enterCost, forwardSearch, normalize, uniformOver, reachMask, xy, angDiff,
  fieldDijkstra, isOpenExit,
} from './belief.js';
import { sectorOf } from '../core/geometry.js';

export const WATCHER_DIFFICULTY = {
  //        eps: clue floor (lower = sharper); noise: EV jitter; mp: extra diffusion budget over BASE_MP (blurrier);
  //        exitBias: drift toward exits; grades: use blurred accuracy as evidence;
  //        look: plan heading/area skills on the predicted (next-round) belief.
  easy: { eps: 0.3, noise: 0.45, gazeMin: 0.3, mp: 1, exitBias: 0.1, grades: false, look: false, clueBudget: 4, guard: 0.15, alarmOuter: 0.5 },
  medium: { eps: 0.1, noise: 0.15, gazeMin: 0.2, mp: 0, exitBias: 0.3, grades: true, look: false, clueBudget: 3, guard: 0.45, alarmOuter: 1.0 },
  hard: { eps: 0.04, noise: 0.04, gazeMin: 0.14, mp: 0, exitBias: 0.45, grades: true, look: true, clueBudget: 3, guard: 0.6, alarmOuter: 1.2 },
};

// value of a real hit: Spotted (indoors), sent back to the cell (open ground or a second hit), captured (Alarm)
const SPOT_V = 0.5, SENDBACK_V = 0.8, CAPTURE_V = 5;
const BED_V = 1.6; // noticing a prisoner missing starts the hunt

// ---------- belief maintenance ----------
function reachFrom(view, mi, i, budget, cache) {
  let r = cache.get(i);
  if (r) return r;
  const res = forwardSearch(mi, i, budget, (j) => (mi.stand[j] ? enterCost(view, mi, j) : Infinity));
  r = { tiles: res.tiles, cost: res.tiles.map((t) => res.cost.get(t)) };
  cache.set(i, r);
  return r;
}

/** Distance to the exits, pulled toward any exit that is open right now
 * (a smashed window, an unlocked chute or gate): teams pour through those. */
function exitField(view, mi) {
  const open = [];
  for (const i of [mi.gate, mi.chute, mi.sewer, ...mi.perimWindows]) if (i >= 0 && isOpenExit(view, mi, i)) open.push(i);
  if (!open.length) return mi.dExit;
  const key = open.join(',');
  if (mi._openKey === key) return mi._openField;
  const src = [];
  for (const i of [mi.gate, mi.chute, mi.sewer, ...mi.perimWindows]) if (i >= 0) src.push([i, open.includes(i) ? 0 : 12]);
  const cost = (i) => (mi.stand[i] ? (mi.type[i] === T.VENT ? 2 : view.doors[i] ? 2 : 1) : (mi.exitT[i] ? 1 : Infinity));
  const f = fieldDijkstra(mi, src, cost).dist;
  mi._openKey = key; mi._openField = f;
  return f;
}

function diffuse(b, view, mi, P, cache, round) {
  const out = new Float64Array(NT);
  const beta = P.exitBias * Math.min(1, round / 8);
  const dEx = exitField(view, mi);
  for (const i of mi.standList) {
    const m = b[i];
    if (m <= 0) continue;
    const r = reachFrom(view, mi, i, RULES.BASE_MP + P.mp, cache);
    let ws = 0;
    const w = new Float64Array(r.tiles.length);
    const di = dEx[i];
    for (let k = 0; k < r.tiles.length; k++) {
      const j = r.tiles[k];
      let e = Math.exp(-0.25 * r.cost[k]);
      if (beta > 0 && Number.isFinite(di)) e *= Math.exp(beta * Math.max(-4, Math.min(4, di - dEx[j])));
      w[k] = e; ws += e;
    }
    for (let k = 0; k < r.tiles.length; k++) out[r.tiles[k]] += (m * w[k]) / ws;
  }
  normalize(out);
  return out;
}

function multiplyMask(b, mask, eps, soft = null) {
  let s = 0;
  const nb = new Float64Array(NT);
  for (let i = 0; i < NT; i++) {
    if (b[i] <= 0) continue;
    const f = mask[i] ? 1 : soft && soft[i] ? Math.max(eps, soft[i]) : eps;
    nb[i] = b[i] * f; s += nb[i];
  }
  return { nb, s };
}

/** Source tiles a clue could have come from (standable tiles; non-standable sources are expanded by reachMask). */
function clueSources(view, mi, c) {
  if (c.exact && c.tile !== null) return [c.tile];
  const out = [];
  const map = view.map;
  for (let i = 0; i < NT; i++) {
    if (mi.sec[i] !== c.sector) continue;
    if (c.surface === 'door') { if (view.doors[i] && map.type[i] !== T.SEWER) out.push(i); }
    else if (c.surface === 'lock') { if (view.doors[i]) out.push(i); }
    else if (c.kind === 'smash') { if (map.type[i] === T.WINDOW || view.doors[i]) out.push(i); }
    else if (map.surf[i] === c.surface && (mi.stand[i] || map.type[i] === T.WINDOW)) out.push(i);
  }
  return out;
}

function clueBudget(c, P) {
  if (c.kind === 'pick' || c.kind === 'pry' || c.kind === 'vent') return 0;
  if (c.kind === 'smash') return 2;
  return P.clueBudget;
}

function applyClues(mem, view, mi, P, round) {
  const byPid = new Map();
  for (const c of view.clues) if (c.round === round) { if (!byPid.has(c.pid)) byPid.set(c.pid, []); byPid.get(c.pid).push(c); }
  for (const [pid, list] of byPid) {
    const b = mem.b[pid];
    if (!b) continue;
    list.sort((a, z) => a.id - z.id);
    const arche = view.prisoners[pid]?.archetype;
    // earlier clues of the turn: loose constraint; the latest one: tight
    for (let k = 0; k < list.length; k++) {
      const c = list[k];
      const last = k === list.length - 1;
      let src = clueSources(view, mi, c);
      if (c.kind === 'pick' || c.kind === 'vent' || c.kind === 'smash') {
        // worked from an adjacent tile: the prisoner stands next to the lock, vent or window
        const adj = new Set();
        for (const t of src) for (let q = 0; q < 4; q++) { const j = mi.nb[t * 4 + q]; if (j >= 0 && mi.stand[j]) adj.add(j); }
        src = [...adj];
      }
      if (!src.length) continue;
      const mask = reachMask(view, mi, src, last ? clueBudget(c, P) : 6);
      let soft = null;
      if (arche === 'trickster' || c.kind === 'step') {
        // a footstep might be a thrown pebble: the thrower is within 5 tiles of it
        soft = new Float64Array(NT);
        const f = arche === 'trickster' ? 0.35 : 0.12;
        for (const s of src.slice(0, 60)) {
          const [sx, sy] = xy(s);
          for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
            const x = sx + dx, y = sy + dy;
            if (dx * dx + dy * dy > 25 || x < 0 || y < 0 || x >= mi.size || y >= mi.size) continue;
            const i = y * mi.size + x;
            if (mi.stand[i]) soft[i] = f;
          }
        }
      }
      const { nb, s } = multiplyMask(b, mask, P.eps, soft);
      if (s > 1e-12) { normalize(nb); mem.b[pid] = nb; }
      else { const u = uniformOver([...mi.standList].filter((i) => mask[i])); if (normalize(u) > 0) mem.b[pid] = u; }
    }
  }
}

function regionTiles(mi, view, id, params, heading) {
  if (id === 'gaze' || id === 'feint') {
    const c = ((heading + (id === 'feint' ? params.side : 0)) % 8 + 8) % 8;
    return Array.from(mi.beam[c]);
  }
  const out = [];
  if (id === 'alarm') return out;
  for (let i = 0; i < NT; i++) {
    if (view.map.type[i] === T.TOWER) continue;
    if ((id === 'voice' || id === 'floodlight') && mi.sec[i] === params.sector) out.push(i);
    if ((id === 'echo' || id === 'lockdown') && mi.oct[i] === params.octant) out.push(i);
  }
  return out;
}

/** Where a sent-back prisoner now is: their own cell (bunk first), known to the warden. */
function homeBelief(mi, home) {
  const cell = mi.cells.find((c) => c.bunk === home);
  const b = new Float64Array(NT);
  b[home] = 0.85;
  const rest = cell ? cell.interior.filter((i) => i !== home && mi.stand[i]) : [];
  for (const i of rest) b[i] += 0.15 / rest.length;
  if (!rest.length) b[home] = 1;
  return b;
}

function cellTiles(mi, home) {
  const cell = mi.cells.find((c) => c.bunk === home);
  return cell ? [...new Set([...cell.interior, cell.bunk])] : [home];
}

/** Belief with the prisoner's own cell ruled out (spread just outside its vent and door if nothing is left). */
function outOfCell(mi, view, b, home) {
  const out = Float64Array.from(b);
  for (const t of cellTiles(mi, home)) out[t] = 0;
  if (normalize(out) > 0) return out;
  const cell = mi.cells.find((c) => c.bunk === home);
  const exits = [];
  for (const e of cell ? [cell.vent, cell.door] : []) {
    if (!(e >= 0)) continue;
    for (let q = 0; q < 4; q++) { const j = mi.nb[e * 4 + q]; if (j >= 0 && mi.stand[j] && !cell.interior.includes(j)) exits.push(j); }
  }
  return exits.length ? uniformOver(exits) : uniformOver(Array.from(mi.standList));
}

/** Before the hunt a real Gaze is a bed check: it pays when it lights an empty cell or a prisoner outside one. */
const sectorOfTile = (i) => { const [x, y] = xy(i); return sectorOf(x, y); };
function bedCheckEV(mi, view, vis, beliefs, c) {
  const beam = mi.wedge[c];
  let ev = 0;
  for (const { p, b } of beliefs) {
    const own = new Set(cellTiles(mi, p.home));
    let inCell = 0, seen = 0;
    for (const t of own) inCell += b[t];
    const tiles = mi.beam[c];
    for (let k = 0; k < tiles.length; k++) { const t = tiles[k]; if (vis[t] && !own.has(t) && b[t] > 0) seen += b[t]; }
    const checksBed = p.home >= 0 && beam[p.home] && vis[p.home];
    // The tower cannot see a lock picked in the dark, so a cell's belief cannot leak on its own.
    // Prior: the longer the night, the likelier a bed is empty; a vent scrape or lock click from
    // that prisoner (or that cell's sector) makes it very likely.
    const homeSector = p.home >= 0 ? sectorOfTile(p.home) : -1;
    const heard = (view.clues || []).some((c) => c.round >= view.round - 1 && (c.pid === p.id && (c.kind === 'vent' || c.kind === 'pick' || c.kind === 'smash') || c.sector === homeSector));
    const gone = Math.max(1 - inCell, 1 - Math.pow(0.72, view.round), heard ? 0.85 : 0);
    ev += BED_V * (checksBed ? Math.max(gone, seen) : seen);
  }
  return ev;
}

/** Things learned from last round's own actions, visible only now. */
function applyAftermath(mem, view, mi, P) {
  const prevRound = view.round - 1;
  // 1. sightings pin (spotted: where it stood; sent back: its own cell)
  for (const s of view.sightings) {
    if (s.round !== prevRound || !mem.b[s.pid]) continue;
    if (s.kind === 'sentback') {
      const home = view.prisoners[s.pid]?.home;
      mem.b[s.pid] = home >= 0 ? homeBelief(mi, home) : uniformOver(mi.bunks);
    } else if (s.kind === 'missing') {
      // a bed check found the cell empty: wherever they are, it is not there
      mem.b[s.pid] = outOfCell(mi, view, mem.b[s.pid], view.prisoners[s.pid]?.home);
    } else { const b = new Float64Array(NT); b[s.tile] = 1; mem.b[s.pid] = b; }
    mem.pinned[s.pid] = true;
  }
  // bed checks that found a prisoner (or a dummy) present
  for (const bc of view.bedChecks || []) {
    if (bc.round !== prevRound) continue;
    for (const c of bc.cells) {
      if (!c.present || !mem.b[c.pid] || mem.pinned[c.pid]) continue;
      const home = view.prisoners[c.pid]?.home;
      if (!(home >= 0)) continue;
      const hb = homeBelief(mi, home), b = mem.b[c.pid];
      for (let i = 0; i < NT; i++) b[i] = 0.92 * hb[i] + 0.08 * b[i]; // 8%: it was a dummy
      normalize(b);
      mem.pinned[c.pid] = true;
    }
  }
  // 2. an empty real gaze clears what it could see
  const pg = mem.pending;
  const noticedThen = view.hunt && view.huntRound === prevRound;
  if (pg && pg.round === prevRound && prevRound > RULES.GRACE_ROUNDS && !(pg.quiet && noticedThen)) {
    const cast = view.casts.find((c) => c.round === prevRound && c.real);
    if (cast) {
      const hit = new Set([...cast.spotted, ...cast.caught, ...(cast.sentBack || [])]);
      for (const p of view.prisoners) {
        if (p.status !== 'free' || hit.has(p.id) || !mem.b[p.id] || mem.pinned[p.id]) continue;
        const b = mem.b[p.id];
        const save = Float64Array.from(b);
        const ghost = p.archetype === 'ghost' ? 0.25 : 0;
        const own = pg.quiet ? new Set(cellTiles(mi, p.home)) : null; // a bed check never reports a prisoner who is home
        for (const t of pg.tiles) if (!own || !own.has(t)) b[t] *= Math.max(ghost, view.map.type[t] === T.BUNK ? 0.5 : 0.03);
        if (normalize(b) <= 0) mem.b[p.id] = save;
      }
    }
  }
  // 3. a 'wild' grade means no free prisoner was within 5 tiles of the skill
  if (P.grades && mem.lastSkill && mem.lastSkill.round === prevRound && mem.lastSkill.region.length) {
    const g = view.watcher.skills[mem.lastSkill.id]?.lastGrade;
    if (g === 'wild') {
      const reg = mem.lastSkill.region;
      const near = new Uint8Array(NT);
      for (const r of reg) {
        const [rx, ry] = xy(r);
        for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
          if (dx * dx + dy * dy > 25) continue;
          const x = rx + dx, y = ry + dy;
          if (x >= 0 && y >= 0 && x < mi.size && y < mi.size) near[y * mi.size + x] = 1;
        }
      }
      for (const p of view.prisoners) {
        const b = mem.b[p.id];
        if (p.status !== 'free' || !b || mem.pinned[p.id]) continue;
        const save = Float64Array.from(b);
        for (const i of mi.standList) if (near[i]) b[i] *= 0.1;
        if (normalize(b) <= 0) mem.b[p.id] = save;
      }
    }
  }
  for (const k of Object.keys(mem.pinned)) mem.pinned[k] = false;
}

function updateBeliefs(mem, view, mi, P) {
  if (!mem.init) {
    mem.init = true; mem.b = {}; mem.status = {}; mem.lastRound = 0; mem.pinned = {};
    mem.pending = null; mem.lastSkill = null;
  }
  if (mem.lastRound === view.round) return;
  applyAftermath(mem, view, mi, P);
  for (const p of view.prisoners) {
    if (p.status !== 'free') { delete mem.b[p.id]; mem.status[p.id] = p.status; continue; }
    if (!mem.b[p.id]) {
      if (mem.status[p.id] === 'solitary') mem.b[p.id] = uniformOver(mi.solInterior.length ? mi.solInterior : [mi.solDoor]);
      else if (p.home >= 0) mem.b[p.id] = homeBelief(mi, p.home); // the warden knows every prisoner's cell
      else mem.b[p.id] = uniformOver(mi.bunks);
    }
    mem.status[p.id] = p.status;
  }
  const steps = Math.max(1, view.round - mem.lastRound);
  const cache = new Map();
  for (const id of Object.keys(mem.b)) {
    let b = mem.b[id];
    for (let k = 0; k < steps; k++) b = diffuse(b, view, mi, P, cache, view.round);
    mem.b[id] = b;
  }
  mem.reachCache = cache;
  applyClues(mem, view, mi, P, view.round);
  mem.lastRound = view.round;
}

// ---------- evaluation ----------
function circ(a, b) { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); }

/** Is an Alarm sounding in this round's Watcher phase? */
export function alarmNow(view, round = view.round) {
  return view.effects.some((e) => e.kind === 'alarm' && e.from <= round && e.until >= round);
}

/** Value of a real hit on prisoner p standing (uncovered, visible) on tile t. */
function hitValue(mi, p, t, alarm) {
  if (alarm) return CAPTURE_V;
  if (mi.open[t] || p.hunted > 0) return SENDBACK_V + 0.35 * mi.ring[t]; // back to the cell: further out = bigger setback
  return SPOT_V;
}

function gazeEV(mi, view, vis, beliefs, c, alarm) {
  if (view.round <= RULES.GRACE_ROUNDS) return 0;
  let ev = 0;
  const tiles = mi.beam[c];
  for (const { p, b } of beliefs) {
    const ghost = p.archetype === 'ghost' ? 0.85 : 1;
    let m = 0;
    for (let k = 0; k < tiles.length; k++) {
      const t = tiles[k];
      if (!vis[t] || b[t] <= 0) continue;
      m += b[t] * (mi.type[t] === T.BUNK ? 0.45 : 1) * hitValue(mi, p, t, alarm);
    }
    ev += m * ghost;
  }
  return ev;
}

function passiveValue(mi, view, beliefs, h) {
  const w = mi.wedge[h];
  let v = 0;
  for (const { b } of beliefs) for (const i of mi.standList) if (w[i] && b[i] > 0 && !view.map.roof[i]) v += b[i];
  return v;
}

function feintEV(mi, view, beliefs, c) {
  let v = 0;
  const tiles = mi.beam[c];
  for (const { b } of beliefs) for (let k = 0; k < tiles.length; k++) { const t = tiles[k]; if (!view.map.roof[t]) v += b[t]; }
  return v;
}

function charges(view, id) { return view.watcher.skills[id]?.charges ?? 0; }

export function watcherDecide(view, mem, opts = {}) {
  const P = WATCHER_DIFFICULTY[opts.difficulty] ?? WATCHER_DIFFICULTY.medium;
  const rng = makeRng(hash(`${opts.seed ?? view.seed}:${view.round}:watcher`));
  const jit = () => 1 + P.noise * (next(rng) * 2 - 1);
  const mi = mapInfo(view.map);
  if (view.phase !== 'watcher') return [{ type: 'pass' }];
  updateBeliefs(mem, view, mi, P);
  const vis = visibilityGrid(view, mi);
  const beliefs = view.prisoners.filter((p) => p.status === 'free' && mem.b[p.id]).map((p) => ({ p, b: mem.b[p.id] }));
  const h0 = view.watcher.heading;
  const headings = [-2, -1, 0, 1, 2].map((d) => (h0 + d + 8) % 8);
  const alarm = alarmNow(view);
  const SC = mi.SECTORS;

  // predicted belief (one more prisoner phase) for skills that act next round
  const future = P.look
    ? beliefs.map(({ p, b }) => ({ p, b: diffuse(b, view, mi, P, mem.reachCache ?? new Map(), view.round + 1) }))
    : beliefs;

  // best real beam per heading
  let best = { v: -1 };
  const headScore = {};
  const hunt = view.hunt !== false; // older views have no quiet night
  for (const h of headings) {
    const ev = (hunt ? gazeEV(mi, view, vis, beliefs, h, alarm) : bedCheckEV(mi, view, vis, beliefs, h)) * jit();
    if (ev > best.v) best = { v: ev, h };
    headScore[h] = ev + 0.2 * passiveValue(mi, view, future, h);
  }

  const cands = [];
  const gz = charges(view, 'gaze');
  if (gz >= 1 && best.v > 0) {
    const thr = alarm ? 0.02 : P.gazeMin * (gz >= 2 ? 0.6 : 1) * (gz >= 3 ? 0.5 : 1) * (view.round >= view.dawn - 1 ? 0.3 : 1);
    if (best.v >= thr) cands.push({ v: best.v * (alarm ? 1.5 : 1), h: best.h, id: 'gaze', params: {}, reason: gazeReason(view, beliefs, alarm) });
  }
  // heading for non-gaze rounds: where next round's beam would pay, plus the passive view
  let hNon = h0, hv = -1;
  for (const h of headings) { const v = headScore[h] * jit(); if (v > hv) { hv = v; hNon = h; } }

  if (charges(view, 'feint') >= 1) {
    let fb = { v: 0 };
    for (const h of headings) for (const side of [-1, 1]) {
      const v = feintEV(mi, view, beliefs, (h + side + 8) % 8) * 0.12 * jit() + 0.05 * (headScore[h] ?? 0);
      if (v > fb.v) fb = { v, h, side };
    }
    if (fb.v > 0.03) cands.push({ v: fb.v, h: fb.h, id: 'feint', params: { side: fb.side } });
  }
  const secMass = new Float64Array(SC), octMass = new Float64Array(8), roofOct = new Float64Array(8), shadowSec = new Float64Array(SC);
  let nearChute = 0, outerMass = 0;
  const [cx, cy] = mi.chute >= 0 ? xy(mi.chute) : [-99, -99];
  for (const { p, b } of future) {
    const hw = p.hunted > 0 ? 2 : 1; // a Hunted prisoner hiding in a shadow is the floodlight's best target
    for (const i of mi.standList) {
      const m = b[i];
      if (m <= 0) continue;
      secMass[mi.sec[i]] += m; octMass[mi.oct[i]] += m;
      if (mi.ring[i] >= 3) outerMass += m;
      if (view.map.roof[i]) roofOct[mi.oct[i]] += m;
      else if (!vis[i] && view.map.type[i] !== T.BUNK) shadowSec[mi.sec[i]] += m * hw;
      const [x, y] = xy(i);
      if (Math.hypot(x - cx, y - cy) <= 5) nearChute += m;
    }
  }
  if (charges(view, 'voice') >= 1) {
    let s = 0; for (let k = 1; k < SC; k++) if (secMass[k] > secMass[s]) s = k;
    cands.push({ v: secMass[s] * 0.3 * jit(), h: hNon, id: 'voice', params: { sector: s } });
  }
  if (charges(view, 'echo') >= 1) {
    let o = 0, ov = -1;
    for (let k = 0; k < 8; k++) { const v = octMass[k] * 0.15 + roofOct[k] * 0.25; if (v > ov) { ov = v; o = k; } }
    cands.push({ v: ov * jit(), h: hNon, id: 'echo', params: { octant: o } });
  }
  if (charges(view, 'lockdown') >= 1 && mi.chute >= 0) {
    const d = view.doors[mi.chute];
    const sealed = d && d.sealedUntil >= view.round + 1;
    const o = mi.oct[mi.chute];
    // the chute is in the roofed guard ring: Lockdown is the only answer to it
    const v = sealed ? 0 : P.guard * Math.min(1, outerMass + 0.2) + nearChute * (d && !d.locked ? 3 : 1.2) + (d && !d.locked ? 1 : 0);
    cands.push({ v: v * jit(), h: hNon, id: 'lockdown', params: { octant: o } });
  }
  if (charges(view, 'floodlight') >= 1) {
    const soon = gz >= 1 || (view.watcher.skills.gaze.eta ?? 9) <= 1;
    let s = 0; for (let k = 1; k < SC; k++) if (shadowSec[k] > shadowSec[s]) s = k;
    const active = view.effects.some((e) => e.kind === 'floodlight' && e.sector === s && e.until >= view.round + 1);
    cands.push({ v: active ? 0 : shadowSec[s] * (soon ? 1.6 : 0.5) * jit() /* lights the next 2 rounds of Gaze */, h: hNon, id: 'floodlight', params: { sector: s } });
  }
  if (charges(view, 'alarm') >= 1 && !alarm && !alarmNow(view, view.round + 1)) {
    // Sirens make the next two beams captures. Worth it when the beam can reach
    // concentrated mass next round, or prisoners are near the outer exits, and a
    // Gaze will be ready to use it.
    const reach = [-2, -1, 0, 1, 2].map((d) => (hNon + d + 8) % 8);
    let m = 0;
    for (const h of reach) m = Math.max(m, gazeEV(mi, view, vis, future, h, true) / CAPTURE_V);
    const gazeReady = gz >= 2 ? 1 : gz >= 1 ? 0.75 : (view.watcher.skills.gaze.eta ?? 9) <= 1 ? 0.5 : 0.1;
    const late = view.round >= view.dawn - 3 ? 0.5 : 0;
    const v = (m * CAPTURE_V * 1.4 + outerMass * P.alarmOuter + late) * gazeReady;
    cands.push({ v: v * jit(), h: hNon, id: 'alarm', params: {} });
  }

  // before the hunt only the quiet skills work (Lockdown, Floodlight and Alarm unlock with it)
  if (!hunt) for (let k = cands.length - 1; k >= 0; k--) if (!QUIET_SKILLS.has(cands[k].id)) cands.splice(k, 1);
  cands.sort((a, z) => z.v - a.v);
  const pick = cands.find((c) => c.v > 0.02);
  const actions = [];
  const target = pick ? pick.h : hNon;
  let delta = ((target - h0 + 8) % 8); if (delta > 4) delta -= 8;
  if (circ(target, h0) <= 2 && delta !== 0) actions.push({ type: 'rotate', delta });
  actions.push({ type: 'commit' });
  const finalH = circ(target, h0) <= 2 ? target : h0;
  if (pick) {
    const a = { type: 'skill', id: pick.id, params: pick.params };
    if (pick.reason) a.reason = pick.reason;
    actions.push(a);
    mem.lastSkill = { round: view.round, id: pick.id, region: regionTiles(mi, view, pick.id, pick.params, finalH) };
    if (pick.id === 'gaze') {
      // what an empty beam rules out: before the hunt, only tiles outside each prisoner's own cell
      mem.pending = { round: view.round, quiet: !hunt, tiles: Array.from(mi.beam[finalH]).filter((t) => vis[t]) };
    }
  } else {
    actions.push({ type: 'pass' });
    mem.lastSkill = null;
  }
  return actions;
}

function gazeReason(view, beliefs, alarm) {
  if (alarm) return 'alarm';
  if (beliefs.some(({ p }) => p.hunted > 0)) return 'hunted';
  if (view.clues.some((c) => c.round === view.round && c.exact)) return 'exact-clue';
  if (view.clues.some((c) => c.round === view.round)) return 'sector-clue';
  return 'belief';
}

export { angDiff };
