// Day AI: free roam on fixed ticks (owner round 4). Reads ONLY views from
// viewFor() plus static map data in them; randomness comes from its own seeded
// stream per tick, never Math.random.
//
// Prisoners: walk to the nearest parcel no teammate has claimed, carry at most
// 2, sometimes stash an extra under the canteen or shower roof (out of the
// tower's sight, so it survives lights out), and walk home at the sunset bell.
// Watcher: one Shakedown at headcount, on the prisoner holding most parcels, or
// {type:'noshakedown'} when nobody carries anything (headcount waits for the choice).
import { T, ZONE, RULES } from '../core/constants.js';
import { makeRng, next, hash } from '../core/rng.js';
import { NT, mapInfo, dirTo, visibilityGrid } from './belief.js';

export const DAY_DIFFICULTY = {
  // stash: chance to stash a third find; top: chance to stash before sunset when I
  // carry the most (the Watcher's one Shakedown goes to the biggest carrier)
  easy: { stash: 0.15, top: 0.2, wander: 0.25 },
  medium: { stash: 0.4, top: 0.6, wander: 0.08 },
  hard: { stash: 0.6, top: 0.9, wander: 0 },
};

/** Day passability: floor, bunks and open cell doors only (everything else is bolted by day). */
export function dayPassable(view, mi, i) {
  const t = mi.type[i];
  if (t === T.FLOOR || t === T.BUNK) return true;
  if (t === T.BARDOOR) return !!view.doors[i]?.open;
  return false;
}

function bfs(view, mi, start, blocked) {
  const dist = new Int32Array(NT).fill(-1);
  const prev = new Int32Array(NT).fill(-1);
  const q = new Int32Array(NT);
  let h = 0, tl = 0;
  dist[start] = 0; q[tl++] = start;
  while (h < tl) {
    const k = q[h++];
    for (let d = 0; d < 4; d++) {
      const j = mi.nb[k * 4 + d];
      if (j < 0 || dist[j] >= 0 || !dayPassable(view, mi, j) || blocked.has(j)) continue;
      dist[j] = dist[k] + 1; prev[j] = k; q[tl++] = j;
    }
  }
  return { dist, prev };
}

function firstStep(prev, start, goal) {
  let k = goal;
  if (prev[k] < 0) return -1;
  while (prev[k] !== start) { k = prev[k]; if (k < 0) return -1; }
  return k;
}

function ownCell(mi, home) {
  const c = mi.cells.find((x) => x.bunk === home);
  return new Set(c ? [...c.interior, c.bunk] : [home]);
}

function stashSpots(view, mi, mem) {
  if (mem.stashSpots) return mem.stashSpots;
  const out = [];
  for (let i = 0; i < NT; i++) if (mi.type[i] === T.FLOOR && view.map.roof[i] && view.map.zone[i] === ZONE.COMMON_ROOM) out.push(i);
  if (!out.length) { // no roofed room on this map: any yard tile the tower cannot see
    const vis = visibilityGrid(view, mi);
    for (let i = 0; i < NT; i++) if (mi.type[i] === T.FLOOR && view.map.zone[i] === ZONE.ATRIUM && !vis[i]) out.push(i);
  }
  mem.stashSpots = out;
  return out;
}

/**
 * Actions for the AI prisoners `pids` this tick, from ONE prisoners' view.
 * Each prisoner steps only when view.tick >= its nextStep. Teammates' planned
 * steps this tick are taken into account so two never collide.
 * @returns {{type:string, pid:number, dir?:string}[]}
 */
export function dayPrisonersDecide(view, pids, mem, opts = {}) {
  const P = DAY_DIFFICULTY[opts.difficulty] ?? DAY_DIFFICULTY.medium;
  const mi = mapInfo(view.map);
  mem.day ??= { claims: {}, stash: {}, stashing: {}, hidden: [] };
  const D = mem.day;
  const out = [];
  if (view.stage !== 'day' && view.stage !== 'headcount') return out;
  const free = view.prisoners.filter((p) => p.status === 'free');
  const pos = new Map(free.map((p) => [p.id, p.tile]));
  const parcelAt = new Map(view.parcels.map((pc) => [pc.tile, pc.id]));
  const live = new Set(view.parcels.map((pc) => pc.id));
  for (const [id, who] of Object.entries(D.claims)) if (!live.has(+id) || !pos.has(who)) delete D.claims[id];
  for (const pid of pids) {
    const me = view.prisoners.find((p) => p.id === pid);
    if (!me || me.status !== 'free') continue;
    const rng = makeRng(hash(`${opts.seed ?? view.seed}:day:${view.tick}:${pid}`));
    const here = pos.get(pid);
    const home = ownCell(mi, me.home);
    // ---- headcount: walk home, then report ready
    if (view.stage === 'headcount') {
      for (const id of Object.keys(D.claims)) if (D.claims[id] === pid) delete D.claims[id];
      if (here === me.home || (home.has(here) && view.tick >= view.headcountEnd - 4)) {
        if (!me.ready) out.push({ type: 'ready', pid });
        continue;
      }
      if (view.tick < me.nextStep) continue;
      stepToward(view, mi, pos, pid, here, me.home, out, D.hidden);
      continue;
    }
    // ---- day: stash an extra parcel where the tower will not see it at lights out
    if (D.stash[pid] === undefined) D.stash[pid] = next(makeRng(hash(`${opts.seed ?? view.seed}:daystash:${pid}`))) < P.stash;
    const carry = me.parcels;
    const target = D.stashing[pid];
    if (target !== undefined) {
      if (here === target) {
        delete D.stashing[pid];
        if (!parcelAt.has(here) && carry > 0) {
          out.push({ type: 'drop', pid }); parcelAt.set(here, -1); D.hidden.push(here); // ours: leave it for the night
          D.stash[pid] = !!D.top?.[pid] && carry - 1 > 0; // the expected Shakedown target hides everything
        }
        continue;
      }
      if (parcelAt.has(target)) delete D.stashing[pid];
      else { if (view.tick >= me.nextStep) stepToward(view, mi, pos, pid, here, target, out, D.hidden); continue; }
    }
    // late in the day the biggest carrier expects the Shakedown: hide one parcel first
    if (D.top?.[pid] === undefined && view.tick >= view.dayTicks - 160 && carry > 0 &&
        free.every((q) => q.id === pid || q.parcels < carry)) {
      (D.top ??= {})[pid] = next(makeRng(hash(`${opts.seed ?? view.seed}:daytop:${pid}`))) < P.top;
      if (D.top[pid]) D.stash[pid] = true;
    }
    if ((carry >= RULES.MAX_ITEMS || (D.top?.[pid] && carry > 0)) && D.stash[pid]) {
      const spots = stashSpots(view, mi, D).filter((t) => !parcelAt.has(t) && !Object.values(D.stashing).includes(t));
      const r = bfs(view, mi, here, new Set());
      let best = -1, bd = Infinity;
      for (const t of spots) if (r.dist[t] >= 0 && r.dist[t] < bd) { bd = r.dist[t]; best = t; }
      if (best >= 0) { D.stashing[pid] = best; if (view.tick >= me.nextStep) stepToward(view, mi, pos, pid, here, best, out, D.hidden); continue; }
    }
    if (view.tick < me.nextStep) continue;
    if (carry >= RULES.MAX_ITEMS || D.top?.[pid]) { // full, or my finds are hidden: wait near home
      if (!home.has(here)) stepToward(view, mi, pos, pid, here, me.home, out, D.hidden);
      continue;
    }
    // nearest parcel no teammate has claimed
    let claimed = Object.entries(D.claims).find(([, who]) => who === pid)?.[0];
    if (claimed !== undefined && !live.has(+claimed)) claimed = undefined;
    if (claimed === undefined || next(rng) < P.wander * 0.05) {
      const taken = new Set(Object.entries(D.claims).filter(([, who]) => who !== pid).map(([id]) => +id));
      const r = bfs(view, mi, here, new Set());
      let best = null, bd = Infinity;
      for (const pc of view.parcels) {
        if (taken.has(pc.id) || r.dist[pc.tile] < 0 || D.hidden.includes(pc.tile)) continue;
        const d = r.dist[pc.tile] + next(rng) * P.wander * 10;
        if (d < bd) { bd = d; best = pc; }
      }
      for (const id of Object.keys(D.claims)) if (D.claims[id] === pid) delete D.claims[id];
      if (best) { D.claims[best.id] = pid; claimed = best.id; } else claimed = undefined;
    }
    const pc = view.parcels.find((x) => x.id === +claimed);
    if (pc) stepToward(view, mi, pos, pid, here, pc.tile, out, D.hidden);
    else if (!home.has(here)) stepToward(view, mi, pos, pid, here, me.home, out, D.hidden);
  }
  return out;
}

function stepToward(view, mi, pos, pid, here, goal, out, avoid = []) {
  if (here === goal) return;
  const blocked = new Set(avoid.filter((t) => t !== goal && view.parcels.some((pc) => pc.tile === t))); // walk round our stashes
  const soft = new Set(blocked);
  for (const [id, t] of pos) if (id !== pid) blocked.add(t);
  let r = bfs(view, mi, here, blocked);
  let nx = firstStep(r.prev, here, goal);
  if (nx < 0) { // a teammate is in the way: plan through them, but never step onto one
    r = bfs(view, mi, here, soft);
    nx = firstStep(r.prev, here, goal);
    if (nx < 0) { r = bfs(view, mi, here, new Set()); nx = firstStep(r.prev, here, goal); } // through a stash if we must
    if (nx < 0 || blocked.has(nx)) return;
  }
  out.push({ type: 'step', pid, dir: dirTo(mi, here, nx) });
  pos.set(pid, nx);
}

/** The Watcher by day: one Shakedown at headcount, on the prisoner with the most parcels. */
export function watcherDayDecide(view, mem, opts = {}) {
  if (view.stage !== 'headcount' || view.shakedownUsed) return null;
  const mi = mapInfo(view.map);
  const free = view.prisoners.filter((p) => p.status === 'free');
  if (!free.length) return null;
  const allHome = free.every((p) => p.tile !== null && ownCell(mi, p.home).has(p.tile));
  const last = view.headcountEnd - view.tick <= 4;
  if (!allHome && !last) return null; // wait: parcels can still change hands or be stashed
  const rng = makeRng(hash(`${opts.seed ?? view.seed}:shakedown`));
  let best = null;
  for (const p of free) if (!best || p.parcels > best.parcels || (p.parcels === best.parcels && next(rng) < 0.5)) best = p;
  // decide early, once everyone is home: headcount (and the day) only ends after the Watcher has chosen
  if (!best || best.parcels <= 0) return { type: 'noshakedown' };
  return { type: 'shakedown', pid: best.id };
}
