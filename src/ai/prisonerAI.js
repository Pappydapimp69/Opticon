// Prisoner AI. Reads ONLY the prisoners' team view (viewFor(game, 'prisoners'))
// and its own memory. It keeps a belief over the Watcher's 8 headings, turns
// it into a soft risk map, and plans with Dijkstra fields whose step costs
// carry that risk as a penalty (never a hard avoid-filter).
import { T, RULES, SIZE } from '../core/constants.js';
import { makeRng, next, hash } from '../core/rng.js';
import {
  NT, mapInfo, visibilityGrid, enterCost, stepNoisy, fieldDijkstra, forwardSearch, pathTo, dirTo,
  isOpenExit, entropy8, xy, angDiff,
} from './belief.js';

export const PRISONER_DIFFICULTY = {
  //  risk: weight on being seen (paranoia); trust: P(a visible cast was real), so
  //  a trusting prisoner is steered by bluffs; horizon: furthest item worth a detour;
  //  stallK: rounds without a new best before taking more risk; jitter: planning noise.
  //  Boldness is strong in this ruleset, so weaker levels are more paranoid.
  easy: { risk: 2.6, trust: 0.85, noiseW: 0.6, horizon: 8, stallK: 6, jitter: 2.0, decoy: 0.5 },
  medium: { risk: 2.0, trust: 0.7, noiseW: 1.0, horizon: 14, stallK: 5, jitter: 0.6, decoy: 1 },
  hard: { risk: 1.2, trust: 0.5, noiseW: 1.2, horizon: 22, stallK: 3, jitter: 0.1, decoy: 1 },
};

// Costs (in movement points) of a real hit, by what it does to me:
const W_SPOT = 6;      // Spotted indoors: Hunted, the next hit sends me back
const W_OPEN = 16;     // field estimate of being sent back from open ground
const W_CAPTURE = 70;  // any hit while the Alarm sounds: Solitary
const W_NOTICE = 8;    // before the hunt: being seen out of my cell starts the hunt
const FIELD_RISK = 0.22; // share of the end-of-turn risk charged to every tile on a long route
const ROT = [0.12, 0.2, 0.36, 0.2, 0.12]; // Watcher turn model, offsets -2..2
const ITEM_KINDS = ['lockpick', 'keycard', 'crowbar', 'scrap'];
const JUNK = ['scrap', 'mirror', 'rag', 'pebbles', 'softsoles', 'crowbar'];

// ---------- team model: heading belief + risk grids ----------
function predict(hb) {
  const out = new Float64Array(8);
  for (let h = 0; h < 8; h++) for (let d = -2; d <= 2; d++) out[(h + d + 8) % 8] += hb[h] * ROT[d + 2];
  return out;
}
function applyL(hb, L) {
  let s = 0;
  const o = new Float64Array(8);
  for (let h = 0; h < 8; h++) { o[h] = hb[h] * L[h]; s += o[h]; }
  if (s <= 1e-12) return hb;
  for (let h = 0; h < 8; h++) o[h] /= s;
  return o;
}

export function headingBelief(view, trust) {
  let hb = new Float64Array(8).fill(1 / 8);
  const look = (t) => {
    for (const l of view.lookouts) if (l.round === t + 1) {
      const L = new Float64Array(8).fill(0.02);
      for (const h of l.headings) L[h] = 1;
      hb = applyL(hb, L);
    }
  };
  look(0);
  for (let t = 1; t < view.round; t++) {
    hb = predict(hb);
    for (const c of view.casts) {
      if (c.round !== t) continue;
      const k = Math.round(c.centerDeg / 45) % 8;
      const L = new Float64Array(8).fill(0.02);
      if (c.knownReal === true) L[k] = 1;
      else if (c.knownReal === false) { L[(k + 1) % 8] = 1; L[(k + 7) % 8] = 1; }
      else { L[k] = trust; L[(k + 1) % 8] = (1 - trust) / 2; L[(k + 7) % 8] = (1 - trust) / 2; }
      hb = applyL(hb, L);
    }
    look(t);
  }
  return { cur: hb, next: predict(hb) };
}

function teamModel(view, tm, mi, P) {
  const openSig = Object.entries(view.doors).filter(([, d]) => d.open).map(([k]) => k).join(',') + '|' +
    Object.keys(view.windows).join(',') + '/' + Object.keys(view.boarded || {}).join(',') + '|' + view.effects.map((e) => `${e.kind}${e.sector ?? e.octant}:${e.until}`).join(',');
  const sig = `${view.round}|${view.casts.length}|${view.casts.map((c) => c.knownReal).join('')}|${view.lookouts.length}|${openSig}`;
  if (tm.sig === sig) return tm.model;
  const { cur, next: nxt } = headingBelief(view, P.trust);
  const vis = visibilityGrid(view, mi);
  const pWedgeNext = new Float64Array(NT), pWedgeCur = new Float64Array(NT), touch = new Float64Array(NT), pGaze = new Float64Array(NT);
  // how often the tower has cast at all (prisoners see every cast, real or bluff)
  const rounds = Math.max(1, view.round - 1);
  const castRate = Math.min(1, view.casts.length / rounds);
  const gReal = Math.max(0.25, Math.min(0.75, (view.round <= 1 ? 0.5 : castRate) * (0.5 + P.trust * 0.5)));
  for (const i of mi.standList) {
    let wn = 0, wc = 0, tc = 0;
    for (let h = 0; h < 8; h++) {
      if (mi.wedge[h][i]) { wn += nxt[h]; wc += cur[h]; tc += nxt[h]; }
      else if (mi.wedge[(h + 1) % 8][i] || mi.wedge[(h + 7) % 8][i]) tc += nxt[h] * 0.5;
    }
    pWedgeNext[i] = wn; pWedgeCur[i] = view.map.roof[i] ? 0 : wc;
    touch[i] = view.map.roof[i] ? 0 : tc * 0.5;
    pGaze[i] = vis[i] * wn * gReal; // one beam through every ring: no depth to dodge
  }
  // Alarm sirens are announced: does it sound in this round's Watcher phase?
  const alarm = view.effects.some((e) => e.kind === 'alarm' && e.from <= view.round && e.until >= view.round);
  tm.sig = sig;
  tm.model = { cur, next: nxt, vis, pWedgeNext, pWedgeCur, touch, pGaze, alarm, fields: tm.model?.round === view.round ? tm.model.fields : new Map(), round: view.round };
  return tm.model;
}

// ---------- planning fields ----------
function standNbrs(mi, i) {
  const out = [];
  for (let q = 0; q < 4; q++) { const j = mi.nb[i * 4 + q]; if (j >= 0 && mi.stand[j]) out.push(j); }
  return out;
}

function capsOf(me) {
  const has = (k) => me.items.includes(k);
  return {
    lp: has('lockpick'), kc: has('keycard'), cb: has('crowbar'), rag: has('rag'), ss: has('softsoles'),
    qp: me.archetype === 'tinker' && me.skill.charges >= 1,
    sh: me.archetype === 'brute' && me.skill.charges >= 1,
  };
}
const capsSig = (c) => `${+c.lp}${+c.kc}${+c.cb}${+c.rag}${+c.qp}${+c.sh}${+c.ss}`;

function withItem(caps, kind, arche) {
  const c = { ...caps };
  if (kind === 'lockpick' || (kind === 'scrap' && arche === 'tinker')) c.lp = true;
  if (kind === 'keycard') c.kc = true;
  if (kind === 'crowbar') c.cb = true;
  return c;
}

function makeCost(ctx, caps, rs) {
  const { view, mi, tm, P } = ctx;
  const round = view.round;
  return (k) => {
    const t = mi.type[k];
    if (mi.exitT[k]) return t === T.WINDOW ? (view.boarded?.[k] ? Infinity : 2) : view.doors[k]?.open ? 1 : 2;
    let c;
    const d = view.doors[k];
    if (t === T.WINDOW) c = view.boarded?.[k] ? Infinity : view.windows[k] ? 2 : 4 + 3 * rs;
    else if (t === T.VENT && d && d.locked) {
      // a bolted cell vent: forced in 2 noisy turns (Shoulder or Quick Pick do it at once)
      c = 2 + (caps.qp ? 1 : caps.sh ? 2 + 3 * rs : 8 + rs * P.noiseW * (1 + 4 * tm.pWedgeCur[k]));
    } else if (d && (t === T.DOOR || t === T.BARDOOR || t === T.SOLDOOR)) {
      c = d.open ? 1 : 2;
      if (d.locked) {
        const quick = t === T.SOLDOOR || d.kind === 'cell'; // one turn with a lockpick
        if (caps.qp) c += 1;
        else if (caps.lp) c += quick ? 4 : 8;
        else if (caps.sh) c += 2 + 3 * rs;
        else if (caps.kc) c += 6; // spends the card
        else return Infinity;
      }
      if (d.sealedUntil >= round) c += (d.sealedUntil - round + 1) * 4;
    } else {
      c = enterCost(view, mi, k, 'walk');
      if (!Number.isFinite(c)) return Infinity;
    }
    let r = FIELD_RISK * tm.pGaze[k] * (!view.hunt ? W_NOTICE : tm.alarm ? W_CAPTURE * 0.5 : mi.open[k] ? W_OPEN : W_SPOT);
    if (stepNoisy(view.map.surf[k], 'walk', false, caps.ss)) r += P.noiseW * (0.4 + 2.5 * tm.pWedgeCur[k]);
    c += rs * r;
    if (!caps.cb && ctx.crowbarAt.has(k)) c += 3;
    return c;
  };
}

function exitSources(ctx, caps, rs) {
  const { view, mi, tm } = ctx;
  const S = [];
  const wait = (i) => { const d = view.doors[i]; return d && d.sealedUntil >= view.round ? (d.sealedUntil - view.round + 1) * 4 : 0; };
  if (mi.gate >= 0) {
    const d = view.doors[mi.gate];
    if (!d.locked) S.push([mi.gate, 0, 0]);
    else if (caps.kc) for (const n of standNbrs(mi, mi.gate)) S.push([n, 1.5, 0]);
  }
  if (mi.chute >= 0) {
    const d = view.doors[mi.chute];
    if (!d.locked) S.push([mi.chute, wait(mi.chute), 0]);
    else {
      let a = Infinity;
      if (caps.kc) a = 1.5;
      if (caps.qp) a = Math.min(a, 0.8);
      if (caps.sh) a = Math.min(a, 2 + 4 * rs);
      if (caps.lp) a = Math.min(a, 8);
      if (Number.isFinite(a)) for (const n of standNbrs(mi, mi.chute)) S.push([n, a + wait(mi.chute), 0]);
    }
  }
  for (const w of mi.perimWindows) {
    if (view.boarded?.[w]) continue;
    if (view.windows[w]) S.push([w, 0, 0]);
    else for (const n of standNbrs(mi, w)) S.push([n, 4 + (caps.rag ? 1.5 : 4.5) * rs, 0]);
  }
  if (mi.sewer >= 0) {
    if (view.doors[mi.sewer]?.open) S.push([mi.sewer, 0, 0]);
    else if (caps.cb) S.push([mi.sewer, 8 + rs * 2 * W_OPEN * tm.pGaze[mi.sewer], 0]);
  }
  return S;
}

function baseField(ctx, caps, rs) {
  const key = `${capsSig(caps)}|${rs.toFixed(2)}|${ctx.lockSig}`;
  const cache = ctx.tm.fields;
  let f = cache.get(key);
  if (!f) { f = fieldDijkstra(ctx.mi, exitSources(ctx, caps, rs), makeCost(ctx, caps, rs)).dist; cache.set(key, f); }
  return f;
}

/** The prisoner's potential: cheapest (risk-weighted) cost to finish from each tile. */
function combinedField(ctx, me, caps, rs) {
  const { view, mi, P } = ctx;
  const base = baseField(ctx, caps, rs);
  const S = exitSources(ctx, caps, rs);
  const slotsFree = me.items.length < RULES.MAX_ITEMS || me.items.some((k) => isJunk(k, me, caps));
  const [mx, my] = xy(me.tile);
  if (slotsFree) {
    for (const it of view.floorItems) {
      const code = ITEM_KINDS.indexOf(it.kind);
      if (code < 0) continue;
      if (it.kind === 'scrap' && (me.archetype !== 'tinker' || caps.lp)) continue;
      if ((it.kind === 'lockpick' && caps.lp) || (it.kind === 'keycard' && caps.kc) || (it.kind === 'crowbar' && caps.cb)) continue;
      const [ix, iy] = xy(it.tile);
      if (Math.hypot(ix - mx, iy - my) > P.horizon) continue;
      const f = baseField(ctx, withItem(caps, it.kind, me.archetype), rs);
      let v = f[it.tile];
      if (!Number.isFinite(v)) continue;
      if (it.kind === 'crowbar') v = v * 1.33 + 1;
      if (it.kind === 'scrap') v += 2;
      S.push([it.tile, v + 0.5, code + 1]);
    }
  }
  // rescue: someone is in Solitary and I can open its door
  const held = view.prisoners.filter((p) => p.status === 'solitary').length;
  const sd = mi.solDoor;
  if (held && sd >= 0 && view.doors[sd]?.locked && (caps.kc || caps.qp || caps.sh || caps.lp)) {
    const free = view.prisoners.filter((p) => p.status === 'free').length;
    const esc = view.prisoners.filter((p) => p.status === 'escaped').length;
    const critical = esc + free < view.need;
    const bonus = held * (critical ? 14 : 5);
    const act = caps.qp ? 0.5 : caps.kc ? 1.5 : caps.lp ? 4 : 2 + 3 * rs;
    for (const n of standNbrs(mi, sd)) {
      if (mi.solInterior.includes(n)) continue;
      const after = Number.isFinite(base[n]) ? base[n] : 40;
      S.push([n, Math.max(0, after + act - bonus), 9]);
    }
  }
  return fieldDijkstra(mi, S, makeCost(ctx, caps, rs));
}

function isJunk(kind, me, caps) {
  if (kind === 'lockpick' || kind === 'keycard') return false;
  if (kind === 'scrap' && me.archetype === 'tinker' && !caps.lp) return false;
  return JUNK.includes(kind);
}

// ---------- turn-level helpers ----------
function huntedRisk(ctx, me) {
  const { view, mi } = ctx;
  const s = [...view.sightings].reverse().find((x) => x.pid === me.id);
  if (!s || me.hunted <= 0) return null;
  const sa = mi.ang[s.tile], sb = mi.ring[s.tile];
  const r = new Float64Array(NT);
  for (const i of mi.standList) {
    if (!ctx.tm.vis[i]) continue;
    const ad = angDiff(mi.ang[i], sa);
    const f = ad <= 50 ? 1 : ad <= 95 ? 0.5 : 0.08;
    r[i] = 0.9 * f * (Math.abs(mi.ring[i] - sb) <= 1 ? 1 : 0.6);
  }
  return r;
}

/** Still on a bunk this turn = covered in the coming Watcher phase. */
function covered(ctx, me, pm, e, stay) {
  return stay && ctx.mi.type[e] === T.BUNK;
}

/** What a real hit on tile e would cost me: progress lost if sent back, Solitary in an Alarm. */
function hitCost(ctx, me, e) {
  const { tm, mi, nominal, home, view } = ctx;
  if (!view.hunt) return ctx.ownCell.has(e) ? 0 : W_NOTICE; // a bed check: in my cell I am simply present
  if (tm.alarm) return W_CAPTURE;
  if (mi.open[e] || me.hunted > 0) {
    const back = home >= 0 && Number.isFinite(nominal[home]) && Number.isFinite(nominal[e]) ? nominal[home] - nominal[e] : 20;
    return Math.max(5, Math.min(60, back)) + 3; // + the Dread of being dragged back
  }
  return W_SPOT;
}

function endScore(ctx, me, pm, e, stay, extraPen) {
  const { tm, mi, rs, phi, hr } = ctx;
  let s = Number.isFinite(phi[e]) ? phi[e] : 300 + (Number.isFinite(mi.dExit[e]) ? mi.dExit[e] : 50);
  if (!covered(ctx, me, pm, e, stay)) {
    const pg = me.hunted > 0 ? Math.max(tm.pGaze[e] * 2, hr ? hr[e] : 0) : tm.pGaze[e];
    s += rs * pg * hitCost(ctx, me, e);
  }
  s += rs * tm.touch[e] * (1 + me.dread) * 0.6;
  s += rs * extraPen;
  if (stay && me.dread > 0 && (!tm.vis[e] || mi.type[e] === T.BUNK)) s -= 0.4 * rs * me.dread;
  return s;
}

function plan(ctx, me, pm, gait, mp, sprint) {
  const { view, mi, occ, P, caps } = ctx;
  const step = (j) => {
    if (occ.has(j)) return Infinity;
    if (!mi.stand[j] && !mi.exitT[j]) return Infinity;
    return enterCost(view, mi, j, gait);
  };
  const extra = (j) => {
    let p = 0;
    if (stepNoisy(view.map.surf[j], gait, sprint, caps.ss)) p += P.noiseW * (0.4 + 3 * ctx.tm.pWedgeCur[j]);
    const d = view.doors[j];
    if (d && !d.open && (gait !== 'sneak' || mi.type[j] === T.DOOR)) p += P.noiseW * (0.2 + 2 * ctx.tm.pWedgeCur[j]);
    if (!caps.cb && ctx.crowbarAt.has(j) && ctx.goalLabel !== 3) p += 3;
    return p;
  };
  const res = forwardSearch(mi, me.tile, mp, step, extra, (j) => mi.exitT[j] === 1 || isOpenExit(view, mi, j));
  let best = null;
  for (const e of res.tiles) {
    const rem = mp - res.cost.get(e);
    let s;
    if (e !== me.tile && isOpenExit(view, mi, e)) s = -1e9 + res.cost.get(e);
    else {
      s = endScore(ctx, me, pm, e, e === me.tile && !me.moved, res.pen.get(e));
      s += actNowBonus(ctx, me, e, rem, gait);
      s += ctx.jit(e);
    }
    if (!best || s < best.s) best = { s, e, rem };
  }
  best.res = res;
  return best;
}

/** Ending here with movement left lets me act on an exit straight away. */
function actNowBonus(ctx, me, e, rem, gait) {
  const { view, mi, caps } = ctx;
  let b = 0;
  for (let q = 0; q < 4; q++) {
    const n = mi.nb[e * 4 + q];
    if (n < 0) continue;
    if (mi.perim.has(n) && !view.windows[n] && !view.boarded?.[n]) {
      if (rem >= 2 + (gait === 'sneak' ? 4 : 2)) return -1e8; // smash and vault this turn
      if (rem >= 2) b = Math.min(b, -1);
    }
    if (n === mi.chute && view.doors[n].locked && view.doors[n].sealedUntil < view.round) {
      if ((caps.kc || caps.qp) && rem >= 1 + 2) return -1e8;
      if (caps.lp && rem >= 1) b = Math.min(b, -3);
    }
    if (n === mi.gate && view.doors[n].locked && caps.kc && rem >= 3) return -1e8;
  }
  if (e === mi.sewer && caps.cb && rem >= 1) b = Math.min(b, -3);
  return b;
}

function decoyTarget(ctx, me, from) {
  const { view, mi, tm } = ctx;
  const [fx, fy] = xy(from);
  let best = -1, bv = -Infinity;
  for (let dy = -5; dy <= 5; dy++) for (let dx = -5; dx <= 5; dx++) {
    if (dx * dx + dy * dy > 25) continue;
    const x = fx + dx, y = fy + dy;
    if (x < 0 || y < 0 || x >= SIZE || y >= SIZE) continue;
    const t = y * SIZE + x;
    const ty = mi.type[t];
    if (ty !== T.FLOOR && ty !== T.BUNK && ty !== T.SEWER) continue;
    let v = Math.hypot(dx, dy) + (mi.sec[t] !== mi.sec[from] ? 3 : 0) + 2 * tm.pWedgeCur[t];
    if (Number.isFinite(ctx.phi[t]) && Number.isFinite(ctx.phi[from]) && ctx.phi[t] < ctx.phi[from]) v -= 2; // throw away from my route
    v += ctx.jit(t) * 0.5;
    if (v > bv) { bv = v; best = t; }
  }
  return best;
}

/** The obstacle (bolted vent, locked door, intact window) on my best route, and how to get through it. */
function obstacleAction(ctx, me, here, mp, caps) {
  const { view, mi, occ, phi, rs } = ctx;
  const pid = me.id;
  const cost = makeCost(ctx, caps, rs);
  let bestN = -1, bestV = Number.isFinite(phi[here]) ? phi[here] + 0.5 : Infinity;
  for (let q = 0; q < 4; q++) {
    const n = mi.nb[here * 4 + q];
    if (n < 0 || !mi.stand[n] || occ.has(n)) continue;
    const t = mi.type[n];
    const d = view.doors[n];
    const obstacle = (t === T.WINDOW && !view.windows[n] && !view.boarded?.[n]) || (d && d.locked && t !== T.SEWER && d.sealedUntil < view.round);
    if (!obstacle) continue;
    const v = phi[n] + cost(n);
    if (v <= bestV) { bestV = v; bestN = n; }
  }
  if (bestN < 0) return null;
  const dir = dirTo(mi, here, bestN);
  const t = mi.type[bestN];
  const has = (k) => me.items.includes(k);
  if (t === T.WINDOW) return mp >= 2 ? { type: 'smash', dir, pid } : null;
  if (caps.qp) return { type: 'skill', dir, pid };
  if (caps.sh && mp >= 2) return { type: 'skill', dir, pid };
  if (t === T.VENT) return mp >= 1 ? { type: 'force', dir, pid } : null;
  if (has('lockpick') && mp >= 1) return { type: 'pick', dir, pid };
  if (has('keycard') && mp >= 1) return { type: 'key', dir, pid };
  return null;
}

// ---------- main ----------
export function prisonerDecide(view, pid, mem, opts = {}) {
  const P = PRISONER_DIFFICULTY[opts.difficulty] ?? PRISONER_DIFFICULTY.medium;
  const END = { type: 'end', pid };
  if (view.phase !== 'prisoners' || view.turnPid !== pid) return END;
  const me = view.prisoners.find((p) => p.id === pid);
  if (!me || me.status !== 'free') return END;
  const mi = mapInfo(view.map);
  mem.p ??= {}; mem.team ??= {};
  const pm = (mem.p[pid] ??= { best: Infinity, stall: 0, level: 0, turn: null });
  // my own cell (the eye drags me back there; a bed check looks for me there)
  if (pm.home === undefined) pm.home = me.home ?? (view.round <= 1 && !me.moved ? me.tile : -1);
  const myCell = mi.cells.find((c) => c.bunk === pm.home);
  const ownCell = new Set(myCell ? [...myCell.interior, myCell.bunk] : []);
  if (!pm.turn || pm.turn.round !== view.round) {
    pm.turn = { round: view.round, calls: 0, gait: false, pre: false, decoy: false, stallDone: false, fields: new Map() };
  }
  pm.turn.calls++;
  if (pm.turn.calls > 40 || me.holdStill) return END;
  const rng = makeRng(hash(`${opts.seed ?? view.seed}:${view.round}:p${pid}`));
  const jitTab = new Map();
  const jit = (t) => { let v = jitTab.get(t); if (v === undefined) { v = (next(rng) - 0.5) * P.jitter; jitTab.set(t, v); } return v; };
  const tm = teamModel(view, mem.team, mi, P);
  const caps = capsOf(me);
  const crowbarAt = new Set(view.floorItems.filter((it) => it.kind === 'crowbar').map((it) => it.tile));
  const lockSig = Object.entries(view.doors).map(([k, d]) => (d.locked ? 'L' : '') + (d.sealedUntil >= view.round ? `S${d.sealedUntil}` : '')).join('') +
    Object.keys(view.windows).join(',') + '/' + Object.keys(view.boarded || {}).join(',') + '|' + view.floorItems.length;
  const occ = new Set(view.prisoners.filter((p) => p.status === 'free' && p.id !== pid).map((p) => p.tile));

  // risk scale: base weight, escalated by stalls, cut near dawn
  const roundsLeft = view.dawn - view.round + 1;
  const ctx0 = { view, mi, tm, P, caps, crowbarAt, lockSig, occ, jit };
  const cf = (r) => {
    const key = `${capsSig(caps)}|${r}|${lockSig}|${me.items.join(',')}`;
    let f = pm.turn.fields.get(key);
    if (!f) { f = combinedField(ctx0, me, caps, r); pm.turn.fields.set(key, f); }
    return f;
  };
  const nominal = cf(0).dist;
  const nom = nominal[me.tile];
  if (!pm.turn.stallDone) {
    pm.turn.stallDone = true;
    if (Number.isFinite(nom) && nom < pm.best - 0.5) { pm.best = nom; pm.stall = 0; pm.level = Math.max(0, pm.level - 1); }
    else if (++pm.stall >= P.stallK) { pm.level = Math.min(5, pm.level + 1); pm.stall = 0; }
  }
  const mpGuess = Math.max(2, RULES.BASE_MP - (caps.cb ? 1 : 0) - (me.dread >= RULES.DREAD_SLOW ? 1 : 0));
  const turnsNeeded = Number.isFinite(nom) ? nom / mpGuess : 99;
  let urgency = 1;
  if (roundsLeft <= turnsNeeded + 1) urgency = 0.25; else if (roundsLeft <= turnsNeeded + 3) urgency = 0.55;
  let rs = P.risk * 0.6 ** pm.level * urgency;
  rs = Math.round(rs * 20) / 20;
  const field = cf(rs);
  const ctx = { ...ctx0, rs, phi: field.dist, goalLabel: field.label[me.tile], hr: huntedRisk({ view, mi, tm }, me), nominal, home: pm.home, ownCell };

  const here = me.tile;
  const mp = me.mp;
  const has = (k) => me.items.includes(k);

  // A. step out through an open exit
  for (let q = 0; q < 4; q++) {
    const n = mi.nb[here * 4 + q];
    if (n < 0 || occ.has(n)) continue;
    if (isOpenExit(view, mi, n) && enterCost(view, mi, n, me.gait) <= mp) return { type: 'move', dir: dirTo(mi, here, n), pid };
  }
  if (here === mi.sewer && has('crowbar') && mp >= 1 && !view.doors[here]?.open) return { type: 'pry', pid };

  // B. work a lock or window that leads out
  for (let q = 0; q < 4; q++) {
    const n = mi.nb[here * 4 + q];
    if (n < 0) continue;
    const dir = dirTo(mi, here, n);
    const d = view.doors[n];
    const sealed = d && d.sealedUntil >= view.round;
    if (n === mi.chute && d.locked && !sealed) {
      if (has('keycard') && mp >= 1) return { type: 'key', dir, pid };
      if (caps.qp) return { type: 'skill', dir, pid };
      if (caps.sh && mp >= 2) return { type: 'skill', dir, pid };
      if (has('lockpick') && mp >= 1) return { type: 'pick', dir, pid };
    }
    if (n === mi.gate && d.locked && has('keycard') && mp >= 1) return { type: 'key', dir, pid };
    if (mi.perim.has(n) && !view.windows[n] && !view.boarded?.[n] && mp >= 2) {
      const vaultCost = me.gait === 'sneak' ? 4 : 2;
      const maxMp = RULES.BASE_MP - (caps.cb ? 1 : 0) - (me.dread >= RULES.DREAD_SLOW ? 1 : 0);
      if (mp >= 2 + vaultCost) return { type: 'smash', dir, pid };
      // never enough for smash + vault in one turn: smash now, vault next turn
      if (maxMp < 2 + vaultCost && me.hunted <= 0) return { type: 'smash', dir, pid };
    }
  }
  // C. rescue
  const held = view.prisoners.some((p) => p.status === 'solitary');
  if (held && mi.solDoor >= 0 && view.doors[mi.solDoor]?.locked) {
    for (let q = 0; q < 4; q++) {
      const n = mi.nb[here * 4 + q];
      if (n !== mi.solDoor) continue;
      const dir = dirTo(mi, here, n);
      if (caps.qp) return { type: 'skill', dir, pid };
      if (has('lockpick') && mp >= 1) return { type: 'pick', dir, pid };
      if (has('keycard') && mp >= 1) return { type: 'key', dir, pid };
      if (caps.sh && mp >= 2) return { type: 'skill', dir, pid };
    }
  }

  // D. start-of-turn choices
  if (!me.moved && !pm.turn.pre) {
    pm.turn.pre = true;
    // mirror: was the last cast that touched me real?
    if (has('mirror')) {
      const c = [...view.casts].reverse().find((x) => x.touched.includes(pid));
      if (c && c.knownReal === null && c.round === view.round - 1) return { type: 'mirror', pid };
    }
    if (me.archetype === 'lookout' && me.skill.charges >= 1 && !me.acted && entropy8(tm.next) > 1.9) return { type: 'skill', pid };
    if (me.archetype === 'tinker' && has('scrap') && !caps.lp && mp >= 2) return { type: 'craft', pid };
    // a bed dummy on my bunk fools one bed check while I am gone
    if (has('dummy') && !view.hunt && here === pm.home && mp >= 1 && !me.dummyOnBunk && !me.acted) return { type: 'dummy', pid };
  }

  if (!me.moved && !pm.turn.gait) {
    pm.turn.gait = true;
    const options = [];
    if (me.panic) options.push({ gait: 'run', mp, sprint: false });
    else {
      const walkMp = me.gait === 'run' ? mp - RULES.RUN_BONUS : mp;
      options.push({ gait: 'walk', mp: walkMp, sprint: false });
      options.push({ gait: 'sneak', mp: walkMp, sprint: false, pen: 0.3 });
      options.push({ gait: 'run', mp: walkMp + RULES.RUN_BONUS, sprint: false, pen: 0.5 });
      if (me.archetype === 'runner' && me.skill.charges >= 1) options.push({ gait: 'walk', mp: walkMp + RULES.SPRINT_BONUS, sprint: true, pen: 1.2 });
    }
    let bestO = null;
    for (const o of options) {
      const b = plan(ctx, me, pm, o.gait, o.mp, o.sprint);
      const s = b.s + (o.pen ?? 0);
      if (!bestO || s < bestO.s) bestO = { ...o, s, b };
    }
    const stay = endScore(ctx, me, pm, here, true, 0);
    // Ghost: Hold Still when exposed and the move does not get me clear
    if (me.archetype === 'ghost' && me.skill.charges >= 1 && !me.acted) {
      const exposed = tm.vis[here] && !covered(ctx, me, pm, here, true);
      const hold = (Number.isFinite(ctx.phi[here]) ? ctx.phi[here] : 300) + 0.3;
      const danger = tm.pGaze[here] * hitCost(ctx, me, here);
      // stillness is a hiding place: worth a little lost progress when the eye is likely to land here
      if (exposed && (me.hunted > 0 || danger > 0.8) && hold < bestO.s + Math.min(2, danger)) { pm.turn.hold = true; return { type: 'skill', pid }; }
    }
    // Steady when Dread is high and I am hidden
    const hidden = !tm.vis[here] || mi.type[here] === T.BUNK;
    const steadyAt = tm.alarm ? 1 : 3; // sirens: hunker down where the eye cannot see
    if (!me.acted && hidden && me.dread >= steadyAt && !me.panic && !obstacleAction(ctx, me, here, mp, caps) &&
      (bestO.b.e === here || (me.dread >= 4 && bestO.s > stay - 3 * rs))) {
      return { type: 'steady', pid };
    }
    pm.turn.choice = bestO;
    if (bestO.sprint) return { type: 'skill', pid };
    if (bestO.gait !== me.gait) return { type: 'gait', gait: bestO.gait, pid };
  }

  // E. move along the best plan
  const sprint = !!me.sprinting;
  const b = plan(ctx, me, pm, me.gait, mp, sprint);
  if (b.e !== here) {
    const path = pathTo(b.res, b.e);
    const nx = path[0];
    // make room for a wanted item
    if (me.items.length >= RULES.MAX_ITEMS && view.floorItems.some((it) => it.tile === nx && ITEM_KINDS.includes(it.kind) && !isJunk(it.kind, me, caps))) {
      const junk = me.items.find((k) => isJunk(k, me, caps));
      if (junk) return { type: 'drop', item: junk, pid };
    }
    return { type: 'move', dir: dirTo(mi, here, nx), pid };
  }

  // F. staying here: break through an obstacle that lies downhill
  {
    const ob = obstacleAction(ctx, me, here, mp, caps);
    if (ob) return ob;
  }
  // drop an unwanted crowbar (heavy)
  if (has('crowbar')) {
    const cbField = baseField(ctx, caps, rs);
    const noCb = baseField(ctx, { ...caps, cb: false }, rs);
    if (!(cbField[here] < noCb[here] - 2)) return { type: 'drop', item: 'crowbar', pid };
  }
  // G. end of turn: a decoy away from my route
  if (!pm.turn.decoy && (me.moved || me.hunted > 0)) {
    pm.turn.decoy = true;
    const want = me.moved && (next(rng) < P.decoy);
    if (want && me.archetype === 'trickster' && me.skill.charges >= 1) {
      const t = decoyTarget(ctx, me, here);
      if (t >= 0) return { type: 'skill', target: t, pid };
    }
    if (has('pebbles') && (me.hunted > 0 || (view.round >= 4 && ctx.tm.pWedgeCur[here] > 0.3))) {
      const t = decoyTarget(ctx, me, here);
      if (t >= 0) return { type: 'throw', target: t, pid };
    }
  }
  return END;
}
