import test from 'node:test';
import assert from 'node:assert/strict';
import { createGame, inOwnCell } from '../src/core/rules.js';
import { viewFor } from '../src/core/view.js';
import { WATCHER_SKILL_ORDER } from '../src/core/skills.js';
import { ARCHETYPE_ORDER, ARCHETYPES } from '../src/core/constants.js';
import {
  runAiStep, playToEnd, newMems, watcherDecide, prisonerDecide, dayPrisonersDecide, watcherDayDecide,
} from '../src/ai/index.js';

const BUDGET = 12000; // a full day is ~1000 ticks, then the night

function makeGame(n, seed, ai = true, startAt) {
  return createGame({
    seed, startAt,
    prisoners: Array.from({ length: n }, (_, k) => ({ archetype: ARCHETYPE_ORDER[(k + seed) % 6], ai })),
    watcher: { ai },
  });
}
const inCell = (g, pid, tile) => {
  const c = g.map.cells.find((x) => x.bunk === g.s.prisoners[pid].home);
  return !!c && (c.interior.includes(tile) || c.bunk === tile);
};

// One shared batch of AI-vs-AI games (both sides AI), used by several tests.
let batch = null;
function getBatch() {
  if (batch) return batch;
  batch = [];
  for (const n of [1, 3, 6]) {
    for (const seed of [11, 12, 13]) {
      for (const difficulty of ['easy', 'medium', 'hard']) {
        if (difficulty !== 'medium' && seed > 11) continue;
        const g = makeGame(n, seed * 7 + n);
        const r = playToEnd(g, { difficulty, budget: BUDGET });
        batch.push({ n, seed, difficulty, g, r });
      }
    }
  }
  // one all-Ghost team, so Hold Still (used only when the eye is likely to land on you) is exercised
  const ghosts = createGame({ seed: 1, prisoners: [0, 1, 2].map(() => ({ archetype: 'ghost', ai: true })), watcher: { ai: true } });
  batch.push({ n: 3, seed: 1, difficulty: 'medium', g: ghosts, r: playToEnd(ghosts, { difficulty: 'medium', budget: BUDGET }) });
  return batch;
}

test('fair information: a cheating AI that reads game.s is caught by the seal', () => {
  // negative control: proves the trap can fail (by day and by night)
  const d = makeGame(2, 3);
  const dayCheat = () => [{ type: 'step', pid: 0, dir: 'N', peek: d.s.parcels[0].kind }];
  assert.throws(() => runAiStep(d, newMems(), { dayPrisonersDecide: dayCheat, rethrow: true }), /hidden game state/);
  const g = makeGame(2, 3, true, 'night');
  let leaked = g; // an AI holding a reference to the live game through a side channel
  const cheat = () => ({ type: 'move', dir: 'N', tile: leaked.s.prisoners[0].tile });
  assert.throws(() => runAiStep(g, newMems(), { prisonerDecide: cheat, rethrow: true }), /hidden game state/);
  // and without rethrow it is counted as a fallback, not silently applied
  const mems = newMems();
  runAiStep(g, mems, { prisonerDecide: cheat });
  assert.equal(mems.stats.fallbacks.prisoner, 1);
  leaked = null;
});

test('fair information: AIs only ever receive fresh viewFor objects and never touch game.s', () => {
  const produced = new WeakSet();
  const vf = (game, role) => { const v = viewFor(game, role); produced.add(v); return v; };
  for (const [n, seed] of [[1, 5], [3, 6], [6, 7]]) {
    const g = makeGame(n, seed);
    const typeBefore = Buffer.from(g.map.type).toString('base64');
    const checkView = (view, role) => {
      assert.ok(produced.has(view), 'view came from viewFor');
      assert.equal(view.role, role);
      assert.throws(() => g.s.round, /hidden game state/, 'game.s is sealed during the AI call');
      assert.equal('full' in view, false, 'not a spectator view');
      for (const pc of view.parcels) assert.equal('kind' in pc, false, 'parcel contents are never public');
      if (role === 'watcher') {
        if (view.stage === 'night') for (const p of view.prisoners) if (p.status === 'free') assert.equal(p.tile, null);
        for (const c of view.clues) assert.equal('decoy' in c, false);
        for (const c of view.casts) assert.equal('touched' in c, false);
        assert.equal('items' in view.map, false);
      } else {
        assert.equal(view.watcher, undefined);
        for (const c of view.casts) assert.equal('real' in c, false);
      }
    };
    const opts = {
      all: true, rethrow: true, viewFor: vf,
      watcherDecide: (view, mem, o) => { checkView(view, 'watcher'); return watcherDecide(view, mem, o); },
      prisonerDecide: (view, pid, mem, o) => { checkView(view, 'prisoners'); return prisonerDecide(view, pid, mem, o); },
      dayPrisonersDecide: (view, pids, mem, o) => { checkView(view, 'prisoners'); return dayPrisonersDecide(view, pids, mem, o); },
      watcherDayDecide: (view, mem, o) => { checkView(view, 'watcher'); return watcherDayDecide(view, mem, o); },
    };
    const mems = newMems();
    let steps = 0;
    while (g.s.phase !== 'over' && steps++ < BUDGET) runAiStep(g, mems, opts);
    assert.equal(g.s.phase, 'over');
    assert.equal(Buffer.from(g.map.type).toString('base64'), typeBefore, 'AIs never write into the shared map');
  }
});

test('runAiStep: one tick per call by day, one action per call by night, idle when no AI is to act', () => {
  const day = makeGame(3, 9, true);
  const dm = newMems();
  for (let k = 0; k < 40; k++) {
    const t = day.s.tick;
    const r = runAiStep(day, dm, {});
    assert.equal(r.action.type, 'tick');
    assert.equal(day.s.tick, t + 1, 'exactly one tick per call');
  }
  assert.ok(day.s.prisoners.some((p) => p.tile !== p.home), 'AI prisoners walk by day');
  const g = makeGame(2, 9, false, 'night');
  assert.deepEqual(runAiStep(g, newMems()), { acted: false }, 'human seats are left alone at night');
  const h = makeGame(2, 9, true, 'night');
  const mems = newMems();
  const before = h.s.events.length;
  const r = runAiStep(h, mems, {});
  assert.equal(r.acted, true);
  assert.ok(r.action && typeof r.action.type === 'string', 'a single action');
  assert.ok(h.s.events.length - before <= 2);
  // drive to the watcher phase; the watcher's plan is popped one action per call
  let guard = 200;
  while (h.s.phase === 'prisoners' && guard--) runAiStep(h, mems, {});
  assert.equal(h.s.phase, 'watcher');
  const round = h.s.round;
  const seen = [];
  guard = 10;
  while (h.s.phase === 'watcher' && h.s.round === round && guard--) seen.push(runAiStep(h, mems, {}).action.type);
  assert.ok(seen.includes('commit'));
  assert.ok(['skill', 'pass'].includes(seen.at(-1)));
});

test('AI vs AI games terminate within the step budget for N = 1, 3, 6', () => {
  for (const { n, seed, difficulty, g, r } of getBatch()) {
    assert.equal(r.budgetHit, false, `n=${n} seed=${seed} ${difficulty} hit the budget`);
    assert.equal(g.s.phase, 'over');
    assert.ok(g.s.winner === 'watcher' || g.s.winner === 'prisoners');
  }
});

test('illegal-action fallbacks stay rare', () => {
  let fb = 0, actions = 0, forced = 0;
  for (const { r } of getBatch()) {
    fb += r.stats.fallbacks.watcher + r.stats.fallbacks.prisoner;
    actions += r.stats.actions.watcher + r.stats.actions.prisoner;
    forced += r.stats.forcedEnds;
  }
  assert.ok(fb / actions < 0.01, `fallback rate ${fb}/${actions}`);
  assert.equal(forced, 0, 'no prisoner AI ever needed a forced end');
});

test('every watcher skill and every prisoner archetype skill gets used', () => {
  const w = Object.fromEntries(WATCHER_SKILL_ORDER.map((id) => [id, 0]));
  const p = Object.fromEntries(ARCHETYPE_ORDER.map((a) => [ARCHETYPES[a].skill, 0]));
  for (const { g } of getBatch()) {
    for (const e of g.s.events) {
      if (e.type === 'wskill') w[e.id]++;
      if (e.type === 'pskill') p[e.skill]++;
    }
  }
  for (const [id, c] of Object.entries(w)) assert.ok(c > 0, `watcher skill ${id} never used: ${JSON.stringify(w)}`);
  for (const [id, c] of Object.entries(p)) assert.ok(c > 0, `prisoner skill ${id} never used: ${JSON.stringify(p)}`);
});

test('a full AI day ends with everyone in their own cell (or escorted there)', () => {
  for (const [n, seed] of [[1, 31], [3, 32], [6, 33], [6, 34]]) {
    const g = makeGame(n, seed);
    const mems = newMems();
    let guard = 4000;
    while (g.s.stage !== 'night' && guard--) runAiStep(g, mems, {});
    assert.equal(g.s.stage, 'night', `n=${n} the day ended`);
    for (const p of g.s.prisoners) assert.ok(inOwnCell(g, p), `n=${n} ${p.name} home at lights out`);
    const late = g.s.events.filter((e) => e.type === 'late').length;
    assert.equal(late, 0, `n=${n}: AI prisoners make headcount on time`);
    assert.ok(g.s.events.some((e) => e.type === 'parcel'), 'they gathered parcels');
    assert.ok(g.s.shakedownUsed, 'the Watcher chose to search (or declined) at headcount');
    assert.ok(g.s.events.some((e) => e.type === 'shakedown'), 'the Watcher searched someone carrying parcels');
  }
});

test('AI prisoners get out of their locked cells at night (vent or lock) in most games', () => {
  let games = 0, gamesOut = 0, prisoners = 0, out = 0;
  for (const { g } of getBatch()) {
    const lo = g.s.events.findIndex((e) => e.type === 'lightsout');
    const left = new Set();
    for (const e of g.s.events.slice(lo)) if (e.type === 'move' && !inCell(g, e.pid, e.tile)) left.add(e.pid);
    games++; if (left.size) gamesOut++;
    prisoners += g.s.prisoners.length; out += left.size;
  }
  assert.ok(gamesOut / games >= 0.8, `someone left their cell in ${gamesOut}/${games} games`);
  assert.ok(out / prisoners >= 0.6, `${out}/${prisoners} prisoners left their cells`);
});

test('AI games replay identically from the same seed', () => {
  const a = makeGame(3, 21), b = makeGame(3, 21);
  playToEnd(a, { difficulty: 'medium' }); playToEnd(b, { difficulty: 'medium' });
  assert.equal(JSON.stringify(a.s.events), JSON.stringify(b.s.events));
});
