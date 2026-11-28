// Watcher AI. Reads ONLY a watcher view (viewFor(game, 'watcher')) and its
// own memory. It keeps a belief grid per free prisoner and picks the heading
// and skill with the best expected value.
import { T, RULES, BANDS } from '../core/constants.js';
import { makeRng, next, hash } from '../core/rng.js';
import {
  NT, mapInfo, visibilityGrid, enterCost, forwardSearch, normalize, uniformOver, reachMask, xy, angDiff,
} from './belief.js';

export const WATCHER_DIFFICULTY = {
  //        eps: clue floor (lower = sharper); noise: EV jitter; mp: extra diffusion budget over BASE_MP (blurrier);
  //        exitBias: drift toward exits; grades: use blurred accuracy as evidence;
  //        look: plan heading/area skills on the predicted (next-round) belief.
  easy: { eps: 0.3, noise: 0.45, gazeMin: 0.3, mp: 1, exitBias: 0.1, grades: false, look: false, clueBudget: 4, guard: 0.15 },
  medium: { eps: 0.1, noise: 0.15, gazeMin: 0.2, mp: 0, exitBias: 0.3, grades: true, look: false, clueBudget: 3, guard: 0.45 },
  hard: { eps: 0.04, noise: 0.04, gazeMin: 0.14, mp: 0, exitBias: 0.45, grades: true, look: true, clueBudget: 3, guard: 0.6 },
};

const SPOT_V = 1, CATCH_V = 4;

// ---------- belief maintenance ----------
function reachFrom(view, mi, i, budget, cache) {
  let r = cache.get(i);
  if (r) return r;
  const res = forwardSearch(mi, i, budget, (j) => (mi.stand[j] ? enterCost(view, mi, j) : Infinity));
  r = { tiles: res.tiles, cost: res.tiles.map((t) => res.cost.get(t)) };
  cache.set(i, r);
  return r;
}

function diffuse(b, view, mi, P, cache, round) {
  const out = new Float64Array(NT);
  const beta = P.exitBias * Math.min(1, round / 8);
  for (const i of mi.standList) {
    const m = b[i];
    if (m <= 0) continue;
    const r = reachFrom(view, mi, i, RULES.BASE_MP + P.mp, cache);
    let ws = 0;
    const w = new Float64Array(r.tiles.length);
    const di = mi.dExit[i];
    for (let k = 0; k < r.tiles.length; k++) {
      const j = r.tiles[k];
      let e = Math.exp(-0.25 * r.cost[k]);
      if (beta > 0 && Number.isFinite(di)) e *= Math.exp(beta * Math.max(-4, Math.min(4, di - mi.dExit[j])));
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
  if (c.kind === 'pick' || c.kind === 'pry') return 0;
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
      const src = clueSources(view, mi, c);
      if (!src.length) continue;
      const mask = reachMask(view, mi, src, last ? clueBudget(c, P) : 6);
      let soft = null;
      if (arche === 'trickster' || c.kind === 'step') {
        // a footstep might be a thrown pebble: the thrower is within 5 tiles of it
        soft = new Float64Array(NT);
        const f = arche === 'trickster' ? 0.35 : 0.12;
        for (const s of src.slice(0, 40)) {
          const [sx, sy] = xy(s);
          for (const i of mi.standList) { const [x, y] = xy(i); if (Math.hypot(x - sx, y - sy) <= 5) soft[i] = f; }
        }
      }
      const { nb, s } = multiplyMask(b, mask, P.eps, soft);
      if (s > 1e-12) { normalize(nb); mem.b[pid] = nb; }
      else { const u = uniformOver([...mi.standList].filter((i) => mask[i])); if (normalize(u) > 0) mem.b[pid] = u; }
    }
  }
}

function regionTiles(mi, view, id, params, heading) {
  const out = [];
  if (id === 'gaze' || id === 'feint') {
    const c = ((heading + (id === 'feint' ? params.side : 0)) % 8 + 8) % 8;
    return Array.from(mi.cast[c][params.band]);
  }
  for (let i = 0; i < NT; i++) {
    if (view.map.type[i] === T.TOWER) continue;
    if ((id === 'voice' || id === 'floodlight') && mi.sec[i] === params.sector) out.push(i);
    if ((id === 'echo' || id === 'lockdown') && mi.oct[i] === params.octant) out.push(i);
  }
  return out;
}

/** Things learned from last round's own actions, visible only now. */
function applyAftermath(mem, view, mi, P) {
  const prevRound = view.round - 1;
  // 1. sightings pin
  for (const s of view.sightings) {
    if (s.round !== prevRound) continue;
    if (mem.b[s.pid]) { const b = new Float64Array(NT); b[s.tile] = 1; mem.b[s.pid] = b; mem.pinned[s.pid] = true; }
  }
  // 2. an empty real gaze clears what it could see
  const pg = mem.pending;
  if (pg && pg.round === prevRound && prevRound > RULES.GRACE_ROUNDS) {
    const cast = view.casts.find((c) => c.round === prevRound && c.real);
    if (cast) {
      const hit = new Set([...cast.spotted, ...cast.caught]);
      for (const p of view.prisoners) {
        if (p.status !== 'free' || hit.has(p.id) || !mem.b[p.id] || mem.pinned[p.id]) continue;
        const b = mem.b[p.id];
        const ghost = p.archetype === 'ghost' ? 0.25 : 0;
        for (const t of pg.tiles) b[t] *= Math.max(ghost, view.map.type[t] === T.BUNK ? 0.5 : 0.03);
        if (normalize(b) <= 0) mem.b[p.id] = uniformOver(Array.from(mi.standList));
      }
    }
  }
  // 3. a 'wild' grade means no free prisoner was within 5 tiles of the skill
  if (P.grades && mem.lastSkill && mem.lastSkill.round === prevRound) {
    const g = view.watcher.skills[mem.lastSkill.id]?.lastGrade;
    if (g === 'wild') {
      const reg = mem.lastSkill.region;
      const near = new Uint8Array(NT);
      for (const i of mi.standList) {
        const [x, y] = xy(i);
        for (const r of reg) { const [rx, ry] = xy(r); if ((x - rx) ** 2 + (y - ry) ** 2 <= 25) { near[i] = 1; break; } }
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
    mem.pending = null; mem.lastSkill = null; mem.stats = { evals: 0 };
  }
  if (mem.lastRound === view.round) return;
  applyAftermath(mem, view, mi, P);
  for (const p of view.prisoners) {
    if (p.status !== 'free') { delete mem.b[p.id]; mem.status[p.id] = p.status; continue; }
    if (!mem.b[p.id]) {
      if (mem.status[p.id] === 'solitary') mem.b[p.id] = uniformOver(mi.solInterior.length ? mi.solInterior : [mi.solDoor]);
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

function gazeEV(mi, view, vis, beliefs, c, band) {
  if (view.round <= RULES.GRACE_ROUNDS) return 0;
  let ev = 0;
  const tiles = mi.cast[c][band];
  for (const { p, b } of beliefs) {
    const w = p.hunted > 0 ? CATCH_V : SPOT_V;
    const ghost = p.archetype === 'ghost' ? 0.85 : 1;
    let m = 0;
    for (let k = 0; k < tiles.length; k++) {
      const t = tiles[k];
      if (!vis[t] || b[t] <= 0) continue;
      m += b[t] * (mi.type[t] === T.BUNK ? 0.45 : 1);
    }
    ev += w * m * ghost;
  }
  return ev;
}

function passiveValue(mi, view, beliefs, h) {
  const w = mi.wedge[h];
  let v = 0;
  for (const { b } of beliefs) for (const i of mi.standList) if (w[i] && b[i] > 0 && !view.map.roof[i]) v += b[i];
  return v;
}

function feintEV(mi, view, beliefs, c, band) {
  let v = 0;
  const tiles = mi.cast[c][band];
  for (const { b } of beliefs) for (let k = 0; k < tiles.length; k++) { const t = tiles[k]; if (!view.map.roof[t]) v += b[t]; }
  return v;
}

function charges(view, id) { return view.watcher.skills[id].charges; }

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

  // predicted belief (one more prisoner phase) for skills that act next round
  let future = beliefs;
  if (P.look) {
    future = beliefs.map(({ p, b }) => ({ p, b: diffuse(b, view, mi, P, mem.reachCache ?? new Map(), view.round + 1) }));
  }

  // best gaze per heading
  let best = { v: -1 };
  const headScore = {};
  for (const h of headings) {
    let hb = 0;
    for (let band = 0; band < BANDS.length; band++) {
      const ev = gazeEV(mi, view, vis, beliefs, h, band) * jit();
      if (ev > hb) hb = ev;
      if (ev > best.v) best = { v: ev, h, band };
    }
    headScore[h] = hb + 0.25 * passiveValue(mi, view, future, h);
  }

  const cands = [];
  const gz = charges(view, 'gaze');
  if (gz >= 1 && best.v > 0) {
    const thr = P.gazeMin * (gz >= 2 ? 0.6 : 1) * (gz >= 3 ? 0.5 : 1) * (view.round >= view.dawn - 1 ? 0.3 : 1);
    if (best.v >= thr) cands.push({ v: best.v, h: best.h, id: 'gaze', params: { band: best.band }, reason: gazeReason(view, beliefs, mem) });
  }
  // heading for non-gaze rounds: point where next round's gaze would pay, plus the passive wedge
  let hNon = h0, hv = -1;
  for (const h of headings) { const v = headScore[h] * jit(); if (v > hv) { hv = v; hNon = h; } }

  if (charges(view, 'feint') >= 1) {
    let fb = { v: 0 };
    for (const h of headings) for (const side of [-1, 1]) for (let band = 0; band < 3; band++) {
      const v = feintEV(mi, view, beliefs, (h + side + 8) % 8, band) * 0.22 * jit() + 0.05 * (headScore[h] ?? 0);
      if (v > fb.v) fb = { v, h, side, band };
    }
    if (fb.v > 0.03) cands.push({ v: fb.v, h: fb.h, id: 'feint', params: { band: fb.band, side: fb.side } });
  }
  const secMass = new Float64Array(32), octMass = new Float64Array(8), roofOct = new Float64Array(8), shadowSec = new Float64Array(32);
  let nearChute = 0;
  const [cx, cy] = mi.chute >= 0 ? xy(mi.chute) : [-99, -99];
  for (const { p, b } of future) {
    const hw = p.hunted > 0 ? CATCH_V : SPOT_V; // a Hunted prisoner hiding in a shadow is the floodlight's best target
    for (const i of mi.standList) {
      const m = b[i];
      if (m <= 0) continue;
      secMass[mi.sec[i]] += m; octMass[mi.oct[i]] += m;
      if (view.map.roof[i]) roofOct[mi.oct[i]] += m;
      else if (!vis[i] && view.map.type[i] !== T.BUNK) shadowSec[mi.sec[i]] += m * hw;
      const [x, y] = xy(i);
      if (Math.hypot(x - cx, y - cy) <= 4.5) nearChute += m;
    }
  }
  if (charges(view, 'voice') >= 1) {
    let s = 0; for (let k = 1; k < 32; k++) if (secMass[k] > secMass[s]) s = k;
    cands.push({ v: secMass[s] * 0.35 * jit(), h: hNon, id: 'voice', params: { sector: s } });
  }
  if (charges(view, 'echo') >= 1) {
    let o = 0, ov = -1;
    for (let k = 0; k < 8; k++) { const v = octMass[k] * 0.2 + roofOct[k] * 0.25; if (v > ov) { ov = v; o = k; } }
    cands.push({ v: ov * jit(), h: hNon, id: 'echo', params: { octant: o } });
  }
  if (charges(view, 'lockdown') >= 1 && mi.chute >= 0) {
    const d = view.doors[mi.chute];
    const sealed = d && d.sealedUntil >= view.round + 1;
    const o = mi.oct[mi.chute];
    // the chute is in the roofed corridor: Lockdown is the only answer to it
    const v = sealed ? 0 : P.guard + nearChute * (d && !d.locked ? 3 : 1.2) + octMass[o] * 0.05 + (d && !d.locked ? 1 : 0);
    cands.push({ v: v * jit(), h: hNon, id: 'lockdown', params: { octant: o } });
  }
  if (charges(view, 'floodlight') >= 1) {
    const soon = gz >= 1 || (view.watcher.skills.gaze.eta ?? 9) <= 1;
    let s = 0; for (let k = 1; k < 32; k++) if (shadowSec[k] > shadowSec[s]) s = k;
    const active = view.effects.some((e) => e.kind === 'floodlight' && e.sector === s && e.until >= view.round + 1);
    cands.push({ v: active ? 0 : shadowSec[s] * (soon ? 1.6 : 0.5) * jit() /* lights the next 2 rounds of Gaze */, h: hNon, id: 'floodlight', params: { sector: s } });
  }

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
      mem.pending = { round: view.round, tiles: Array.from(mi.cast[finalH][pick.params.band]).filter((t) => vis[t]) };
    }
  } else {
    actions.push({ type: 'pass' });
    mem.lastSkill = null;
  }
  return actions;
}

function gazeReason(view, beliefs, mem) {
  if (beliefs.some(({ p }) => p.hunted > 0)) return 'hunted';
  if (view.clues.some((c) => c.round === view.round && c.exact)) return 'exact-clue';
  if (view.clues.some((c) => c.round === view.round)) return 'sector-clue';
  return 'belief';
}

export { angDiff };
