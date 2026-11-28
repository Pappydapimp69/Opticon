// AI driver. The AIs only ever receive a view from viewFor(); while an AI is
// thinking, game.s is swapped for a Proxy that throws on any access, so an AI
// that reached for hidden state through some side channel fails loudly.
import { act } from '../core/rules.js';
import { viewFor } from '../core/view.js';
import { watcherDecide } from './watcherAI.js';
import { prisonerDecide } from './prisonerAI.js';
import { dayPrisonersDecide, watcherDayDecide } from './dayAI.js';

export { watcherDecide, prisonerDecide, dayPrisonersDecide, watcherDayDecide };
export { DAY_DIFFICULTY } from './dayAI.js';
export { WATCHER_DIFFICULTY } from './watcherAI.js';
export { PRISONER_DIFFICULTY, headingBelief } from './prisonerAI.js';

const SEALED = new Proxy({}, {
  get(_, k) { throw new Error(`AI touched hidden game state (game.s.${String(k)})`); },
  has(_, k) { throw new Error(`AI touched hidden game state (${String(k)} in game.s)`); },
  set(_, k) { throw new Error(`AI wrote hidden game state (game.s.${String(k)})`); },
  ownKeys() { throw new Error('AI enumerated hidden game state'); },
  getOwnPropertyDescriptor() { throw new Error('AI inspected hidden game state'); },
});

/** Runs fn with game.s sealed. */
export function sealed(game, fn) {
  const s = game.s;
  game.s = SEALED;
  try { return fn(); } finally { game.s = s; }
}

export function newMems() {
  return { watcher: {}, prisoners: {}, stats: newStats() };
}
export function newStats() {
  return { fallbacks: { watcher: 0, prisoner: 0 }, actions: { watcher: 0, prisoner: 0 }, forcedEnds: 0, gazeReasons: [] };
}

/**
 * If the current actor is an AI (or opts.all), applies exactly ONE action for
 * it. The Watcher plans its whole phase at once; the remaining actions are
 * queued in mems.watcherQueue and popped one per call. A prisoner is asked
 * for one action per call. Illegal AI actions fall back (prisoner: end turn;
 * Watcher: commit if needed, then pass, on the following calls) and are
 * counted in mems.stats.
 * @returns {{acted:boolean, action?:any, result?:any, fallback?:boolean}}
 */
export function runAiStep(game, mems, opts = {}) {
  const s = game.s;
  if (s.phase === 'over') return { acted: false };
  const stats = (mems.stats ??= newStats());
  mems.watcher ??= {}; mems.prisoners ??= {};
  const wDecide = opts.watcherDecide ?? watcherDecide;
  const pDecide = opts.prisonerDecide ?? prisonerDecide;
  const seed = (opts.seed ?? s.seed) >>> 0;
  if (s.stage === 'day' || s.stage === 'headcount') return runDayTick(game, mems, opts, stats, seed);
  if (s.phase === 'watcher') {
    if (!opts.all && !s.watcher.ai) return { acted: false };
    const difficulty = opts.watcherDifficulty ?? opts.difficulty ?? s.watcher.difficulty ?? 'medium';
    let q = mems.watcherQueue;
    if (!q || q.round !== s.round) {
      const view = (opts.viewFor ?? viewFor)(game, 'watcher');
      let list;
      try {
        list = sealed(game, () => wDecide(view, mems.watcher, { difficulty, seed }));
      } catch (e) {
        if (opts.rethrow) throw e;
        list = null;
      }
      q = mems.watcherQueue = { round: s.round, list: Array.isArray(list) ? list.slice() : [], fellBack: !Array.isArray(list) };
      if (q.fellBack) stats.fallbacks.watcher++;
    }
    let fallback = false;
    if (!q.list.length) {
      // the plan ran out (or failed) without ending the phase: commit if needed, then pass
      if (!q.fellBack) { stats.fallbacks.watcher++; q.fellBack = true; }
      q.list = s.watcher.committed ? [{ type: 'pass' }] : [{ type: 'commit' }, { type: 'pass' }];
      fallback = true;
    }
    const a = q.list.shift();
    const round = s.round;
    stats.actions.watcher++;
    let result = act(game, a);
    if (!result.ok) {
      fallback = true;
      if (!q.fellBack) { stats.fallbacks.watcher++; q.fellBack = true; }
      if (opts.logFallbacks) console.log('watcher fallback', round, JSON.stringify(a), result.error);
      q.list = game.s.watcher.committed ? [{ type: 'pass' }] : [{ type: 'commit' }, { type: 'pass' }];
    } else if (a.type === 'skill' && a.id === 'gaze') {
      stats.gazeReasons.push({ round, reason: a.reason ?? 'belief', spotted: result.spotted, caught: result.caught });
    }
    if (game.s.phase !== 'watcher' || game.s.round !== round) mems.watcherQueue = null;
    return { acted: true, action: a, result, fallback };
  }
  // prisoners
  const p = s.prisoners[s.turn];
  if (!p || p.status !== 'free') return { acted: false };
  if (!opts.all && !p.ai) return { acted: false };
  const difficulty = opts.prisonerDifficulty ?? opts.difficulty ?? p.difficulty ?? 'medium';
  const view = (opts.viewFor ?? viewFor)(game, 'prisoners');
  let a;
  try {
    a = sealed(game, () => pDecide(view, p.id, mems.prisoners, { difficulty, seed }));
  } catch (e) {
    if (opts.rethrow) throw e;
    a = null;
  }
  stats.actions.prisoner++;
  let result = a && typeof a === 'object' ? act(game, { ...a, pid: p.id }) : { ok: false, error: 'no action' };
  let fallback = false;
  if (!result.ok) {
    fallback = true;
    stats.fallbacks.prisoner++;
    if (opts.logFallbacks) console.log('fallback', s.round, p.name, JSON.stringify(a), result.error);
    if (game.s.phase === 'prisoners' && game.s.prisoners[game.s.turn] === p) result = act(game, { type: 'end' });
  }
  return { acted: true, action: a, result, fallback };
}

/**
 * One day tick: the AI prisoners whose step is due act (one shared prisoners'
 * view, sealed), the AI Watcher may Shakedown at headcount (sealed), then
 * exactly one {type:'tick'} is applied. The browser calls this once per tick.
 */
function runDayTick(game, mems, opts, stats, seed) {
  const s = game.s;
  const vf = opts.viewFor ?? viewFor;
  const pDay = opts.dayPrisonersDecide ?? dayPrisonersDecide;
  const wDay = opts.watcherDayDecide ?? watcherDayDecide;
  const applied = [];
  let fallback = false;
  const ais = s.prisoners.filter((p) => p.status === 'free' && (opts.all || p.ai));
  const needsThought = ais.some((p) => s.tick >= p.nextStep || (s.stage === 'headcount' && !p.ready));
  if (ais.length && needsThought) {
    const difficulty = opts.prisonerDifficulty ?? opts.difficulty ?? ais[0].difficulty ?? 'medium';
    const view = vf(game, 'prisoners');
    let list;
    try { list = sealed(game, () => pDay(view, ais.map((p) => p.id), mems.prisoners, { difficulty, seed })); } catch (e) {
      if (opts.rethrow) throw e;
      list = [];
    }
    const allowed = new Set(ais.map((p) => p.id));
    for (const a of Array.isArray(list) ? list : []) {
      if (!a || !allowed.has(a.pid)) { stats.fallbacks.prisoner++; fallback = true; continue; }
      stats.actions.prisoner++;
      const r = act(game, a);
      applied.push(a);
      if (!r.ok) { stats.fallbacks.prisoner++; fallback = true; if (opts.logFallbacks) console.log('day fallback', s.tick, JSON.stringify(a), r.error); }
      if (game.s.stage !== 'day' && game.s.stage !== 'headcount') break;
    }
  }
  if ((opts.all || s.watcher.ai) && game.s.stage === 'headcount' && !game.s.shakedownUsed) {
    const difficulty = opts.watcherDifficulty ?? opts.difficulty ?? s.watcher.difficulty ?? 'medium';
    const view = vf(game, 'watcher');
    let a = null;
    try { a = sealed(game, () => wDay(view, mems.watcher, { difficulty, seed })); } catch (e) { if (opts.rethrow) throw e; }
    if (a) {
      stats.actions.watcher++;
      const r = act(game, a);
      applied.push(a);
      if (!r.ok) { stats.fallbacks.watcher++; fallback = true; }
    }
  }
  if (game.s.stage !== 'day' && game.s.stage !== 'headcount') return { acted: true, action: applied.at(-1) ?? null, actions: applied, result: { ok: true }, fallback };
  const result = act(game, { type: 'tick' });
  return { acted: true, action: { type: 'tick' }, actions: applied, result, fallback };
}

/**
 * Plays a game to the end with AIs on both sides, within a step budget
 * (never a clock). Returns per-game stats read from the finished game (the
 * harness may read game.s; the AIs never do).
 */
export function playToEnd(game, opts = {}) {
  const mems = newMems();
  const budget = opts.budget ?? 12000; // the day alone is ~1000 ticks
  const perTurn = opts.perTurn ?? 60;
  let steps = 0, turnSteps = 0, lastTurnKey = '';
  let panics = 0;
  const dread = { sum: 0, n: 0 };
  let lastRoundSampled = 0;
  const panicked = new Map();
  while (game.s.phase !== 'over' && steps < budget) {
    const s = game.s;
    if (s.phase === 'watcher' && s.round !== lastRoundSampled) {
      lastRoundSampled = s.round;
      for (const q of s.prisoners) if (q.status === 'free') { dread.sum += q.dread; dread.n++; }
    }
    const key = `${s.round}:${s.phase}:${s.turn}`;
    turnSteps = key === lastTurnKey ? turnSteps + 1 : 0;
    lastTurnKey = key;
    if (s.phase === 'prisoners' && turnSteps > perTurn) {
      // an AI that never ends its turn: force it (counted)
      mems.stats.forcedEnds++;
      act(game, { type: 'end' });
      steps++;
      continue;
    }
    runAiStep(game, mems, { ...opts, all: true });
    steps++;
    for (const q of game.s.prisoners) {
      const was = panicked.get(q.id) ?? false;
      if (q.panic && !was) panics++;
      panicked.set(q.id, q.panic);
    }
  }
  return { game, steps, budgetHit: game.s.phase !== 'over', stats: mems.stats, panics, dread, mems };
}
