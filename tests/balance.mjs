// AI-vs-AI balance harness: node tests/balance.mjs [gamesPerCell=20]
// Cells: N in {1,3,6} x difficulty in {easy, medium, hard} (both sides the
// same), plus a small Watcher-difficulty x Prisoner-difficulty cross table
// at N=3. Seeds are deterministic. Every game runs to game over or a step
// budget, never on the clock. Exits non-zero if a Watcher skill is never used.
import { createGame } from '../src/core/rules.js';
import { WATCHER_SKILL_ORDER } from '../src/core/skills.js';
import { ARCHETYPE_ORDER, ARCHETYPES } from '../src/core/constants.js';
import { ringOf, xy } from '../src/core/geometry.js';
import { playToEnd } from '../src/ai/index.js';

// The 73x73 rings map is slow to simulate: 20 games per cell keeps a full run near 3 minutes.
const DEFAULT_GAMES = 20;

const GAMES = Math.max(1, parseInt(process.argv[2] ?? String(DEFAULT_GAMES), 10) || DEFAULT_GAMES);
const CROSS_GAMES = Math.max(1, Math.round(GAMES / 4));
const DIFFS = ['easy', 'medium', 'hard'];
const PSKILLS = ARCHETYPE_ORDER.map((a) => ARCHETYPES[a].skill);
const RINGS = ['A', 'B', 'C', 'D', 'E', 'P'];

function runCell(n, wd, pd, games, cellId) {
  const t0 = performance.now();
  const c = {
    games, w: 0, p: 0, rounds: 0, reasons: {}, caught: 0, caughtRing: {}, caughtReason: {}, spotted: 0, sentBack: 0, sentRing: {}, alarms: 0,
    escapes: {}, wskill: Object.fromEntries(WATCHER_SKILL_ORDER.map((k) => [k, 0])),
    pskill: Object.fromEntries(PSKILLS.map((k) => [k, 0])), pact: {}, dread: 0, dreadN: 0, panics: 0,
    fallbacks: 0, budgetHits: 0, steps: 0, rescues: 0,
  };
  for (let g = 0; g < games; g++) {
    const seed = (cellId * 100003 + g * 7919 + 17) >>> 0;
    const game = createGame({
      seed,
      prisoners: Array.from({ length: n }, (_, k) => ({ archetype: ARCHETYPE_ORDER[(k + g) % 6], ai: true, difficulty: pd })),
      watcher: { ai: true, difficulty: wd },
    });
    const r = playToEnd(game, { watcherDifficulty: wd, prisonerDifficulty: pd, budget: 6000 });
    const s = game.s;
    c.steps += r.steps;
    if (r.budgetHit) { c.budgetHits++; c.reasons.budget = (c.reasons.budget ?? 0) + 1; }
    else {
      if (s.winner === 'watcher') c.w++; else c.p++;
      const reason = /Dawn/.test(s.endReason) ? 'dawn' : /Too few/.test(s.endReason) ? 'too-few' : 'escaped';
      c.reasons[reason] = (c.reasons[reason] ?? 0) + 1;
    }
    c.rounds += s.round;
    const reasons = r.stats.gazeReasons;
    for (const e of s.events) {
      if (e.type === 'wskill') c.wskill[e.id]++;
      else if (e.type === 'pskill') c.pskill[e.skill]++;
      else if (e.type === 'spotted') c.spotted++;
      else if (e.type === 'sentback') { c.sentBack++; const ring = RINGS[ringOf(...xy(e.tile))]; c.sentRing[ring] = (c.sentRing[ring] ?? 0) + 1; }
      else if (e.type === 'alarm') c.alarms++;
      else if (e.type === 'caught') {
        c.caught++;
        const ring = RINGS[ringOf(...xy(e.tile))];
        c.caughtRing[ring] = (c.caughtRing[ring] ?? 0) + 1;
        const gr = reasons.find((x) => x.round === e.round && x.caught > 0);
        const why = gr ? gr.reason : '?';
        c.caughtReason[why] = (c.caughtReason[why] ?? 0) + 1;
      } else if (e.type === 'escape') c.escapes[e.via] = (c.escapes[e.via] ?? 0) + 1;
      else if (e.type === 'rescue') c.rescues++;
      else if (e.type === 'smash' || e.type === 'decoy' || e.type === 'pickup' || e.type === 'unlock') {
        const k = e.type === 'unlock' ? `unlock:${e.how}` : e.type;
        c.pact[k] = (c.pact[k] ?? 0) + 1;
      }
    }
    c.dread += r.dread.sum; c.dreadN += r.dread.n; c.panics += r.panics;
    c.fallbacks += r.stats.fallbacks.watcher + r.stats.fallbacks.prisoner + r.stats.forcedEnds;
  }
  c.ms = performance.now() - t0;
  return c;
}

const pct = (a, b) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
const fmt = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(' ') || '-';

function print(label, c) {
  console.log(`\n${label}  (${c.games} games, ${(c.ms / 1000).toFixed(1)}s)`);
  console.log(`  watcher ${pct(c.w, c.games)}  prisoners ${pct(c.p, c.games)}  mean rounds ${(c.rounds / c.games).toFixed(1)}  end: ${fmt(c.reasons)}`);
  console.log(`  spotted ${c.spotted}  sent back ${c.sentBack} [where ${fmt(c.sentRing)}]  captured ${c.caught} [where ${fmt(c.caughtRing)}] [gaze aimed by ${fmt(c.caughtReason)}]  alarms ${c.alarms}  rescues ${c.rescues}`);
  console.log(`  escapes: ${fmt(c.escapes)}`);
  console.log(`  watcher skills: ${fmt(c.wskill)}`);
  console.log(`  prisoner skills: ${fmt(c.pskill)}   actions: ${fmt(c.pact)}`);
  console.log(`  mean dread ${(c.dread / Math.max(1, c.dreadN)).toFixed(2)}  panics ${c.panics}  fallbacks ${c.fallbacks}  budget hits ${c.budgetHits}`);
}

const total = Object.fromEntries(WATCHER_SKILL_ORDER.map((k) => [k, 0]));
const tAll = performance.now();
const summary = [];
let cellId = 1;
for (const n of [1, 3, 6]) {
  for (const d of DIFFS) {
    const c = runCell(n, d, d, GAMES, cellId++);
    for (const k of WATCHER_SKILL_ORDER) total[k] += c.wskill[k];
    print(`N=${n} ${d} vs ${d}`, c);
    summary.push([n, d, pct(c.w, c.games), (c.rounds / c.games).toFixed(1)]);
  }
}

console.log(`\nCross table, N=3, ${CROSS_GAMES} games per cell: Watcher win % (rows: Watcher difficulty, cols: Prisoner difficulty)`);
console.log(`            ${DIFFS.map((d) => d.padStart(7)).join(' ')}`);
for (const wd of DIFFS) {
  const row = [];
  for (const pd of DIFFS) {
    const c = runCell(3, wd, pd, CROSS_GAMES, cellId++);
    for (const k of WATCHER_SKILL_ORDER) total[k] += c.wskill[k];
    row.push(pct(c.w, c.games).padStart(7));
  }
  console.log(`  ${wd.padEnd(9)} ${row.join(' ')}`);
}

console.log('\nSummary (N, difficulty, watcher win %, mean rounds)');
for (const r of summary) console.log(`  N=${r[0]} ${r[1].padEnd(6)} ${r[2].padStart(4)}  ${r[3]}`);
console.log(`\nWatcher skill uses overall: ${fmt(total)}`);
console.log(`Total ${((performance.now() - tAll) / 1000).toFixed(1)}s`);
const unused = WATCHER_SKILL_ORDER.filter((k) => total[k] === 0);
if (unused.length) {
  console.error(`FAIL: watcher skill(s) never used: ${unused.join(', ')}`);
  process.exit(1);
}
