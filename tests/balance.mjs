// AI-vs-AI balance harness (day + night, both sides AI).
//
//   node tests/balance.mjs [gamesPerSet=30] [--grid] [--dawn 1:28,3:28,6:18]
//
// Default: medium vs medium for N = 1, 3, 6 on TWO independent seed sets, with
// the per-seed outcome spread (Watcher win % per block of 10 seeds, and the
// histogram of escapes per game). --grid adds easy/hard cells and a Watcher x
// Prisoner difficulty cross table at N=3. --dawn overrides DAWN_BY_N for a
// sweep (createGame's dawn option), without editing constants.
// Every game runs to game over or a step budget, never on the clock.
// Exits non-zero if a Watcher skill is never used.
import { createGame } from '../src/core/rules.js';
import { WATCHER_SKILL_ORDER } from '../src/core/skills.js';
import { ARCHETYPE_ORDER, ARCHETYPES, DAWN_BY_N, T } from '../src/core/constants.js';
import { ringOf, xy } from '../src/core/geometry.js';
import { playToEnd } from '../src/ai/index.js';

// A full game (a ~1000-tick day, then the night) on the 85x85 map takes 0.5-2 s,
// so the default is 30 games per seed set; the milestone numbers use 60.
const DEFAULT_GAMES = 30;
const args = process.argv.slice(2);
const flag = (f) => args.includes(f);
const optVal = (f) => { const k = args.indexOf(f); return k >= 0 ? args[k + 1] : null; };
const GAMES = Math.max(1, parseInt(args.find((a) => /^\d+$/.test(a)) ?? String(DEFAULT_GAMES), 10));
const DAWN = { ...DAWN_BY_N };
if (optVal('--dawn')) for (const kv of optVal('--dawn').split(',')) { const [n, d] = kv.split(':').map(Number); DAWN[n] = d; }
const SETS = [{ name: 'A', base: 1000 }, { name: 'B', base: 7_000_000 }];
const DIFFS = ['easy', 'medium', 'hard'];
const PSKILLS = ARCHETYPE_ORDER.map((a) => ARCHETYPES[a].skill);
const RINGS = ['A', 'B', 'C', 'D', 'E', 'P'];

function runCell(n, wd, pd, games, base) {
  const t0 = performance.now();
  const c = {
    n, games, w: 0, p: 0, rounds: 0, reasons: {}, caught: 0, caughtRing: {}, spotted: 0, sentBack: 0, sentRing: {}, alarms: 0,
    escapes: {}, wskill: Object.fromEntries(WATCHER_SKILL_ORDER.map((k) => [k, 0])),
    pskill: Object.fromEntries(PSKILLS.map((k) => [k, 0])), pact: {}, dread: 0, dreadN: 0, panics: 0,
    fallbacks: 0, budgetHits: 0, rescues: 0, released: 0,
    // day and the quiet night
    parcels: 0, stashed: 0, shakeFound: 0, late: 0, huntRound: 0, hunts: 0, cellExit: {}, escHist: {}, blocks: [],
  };
  let blockW = 0, blockN = 0;
  for (let g = 0; g < games; g++) {
    const seed = (base + n * 1009 + g * 7919) >>> 0;
    const game = createGame({
      seed, dawn: DAWN[n],
      prisoners: Array.from({ length: n }, (_, k) => ({ archetype: ARCHETYPE_ORDER[(k + g) % 6], ai: true, difficulty: pd })),
      watcher: { ai: true, difficulty: wd },
    });
    const r = playToEnd(game, { watcherDifficulty: wd, prisonerDifficulty: pd });
    const s = game.s;
    if (r.budgetHit) { c.budgetHits++; c.reasons.budget = (c.reasons.budget ?? 0) + 1; }
    else {
      if (s.winner === 'watcher') { c.w++; blockW++; } else c.p++;
      const reason = /Dawn/.test(s.endReason) ? 'dawn' : /Too few/.test(s.endReason) ? 'too-few' : 'escaped';
      c.reasons[reason] = (c.reasons[reason] ?? 0) + 1;
    }
    if (++blockN === 10) { c.blocks.push(blockW * 10); blockW = 0; blockN = 0; }
    c.rounds += s.round;
    let esc = 0, lightsOut = false;
    for (const e of s.events) {
      if (e.type === 'lightsout') lightsOut = true;
      if (e.type === 'wskill') c.wskill[e.id]++;
      else if (e.type === 'pskill') c.pskill[e.skill]++;
      else if (e.type === 'spotted') c.spotted++;
      else if (e.type === 'sentback') { c.sentBack++; const ring = RINGS[ringOf(...xy(e.tile))]; c.sentRing[ring] = (c.sentRing[ring] ?? 0) + 1; }
      else if (e.type === 'alarm') c.alarms++;
      else if (e.type === 'caught') { c.caught++; const ring = RINGS[ringOf(...xy(e.tile))]; c.caughtRing[ring] = (c.caughtRing[ring] ?? 0) + 1; }
      else if (e.type === 'escape') { esc++; c.escapes[e.via] = (c.escapes[e.via] ?? 0) + 1; }
      else if (e.type === 'rescue') c.rescues++;
      else if (e.type === 'released') c.released++;
      else if (e.type === 'parcel') c.parcels++;
      else if (e.type === 'shakedown') c.shakeFound += e.found;
      else if (e.type === 'late') c.late++;
      else if (e.type === 'hunt') { c.hunts++; c.huntRound += e.round; }
      else if (e.type === 'unlock' && lightsOut) {
        const t = game.map.type[e.tile];
        const cellish = game.map.cells.some((cl) => cl.vent === e.tile || cl.door === e.tile);
        if (cellish) { const k = `${t === T.VENT ? 'vent' : 'door'}:${e.how}`; c.cellExit[k] = (c.cellExit[k] ?? 0) + 1; }
        else { const k = `unlock:${e.how}`; c.pact[k] = (c.pact[k] ?? 0) + 1; }
      } else if (e.type === 'smash' || e.type === 'decoy') c.pact[e.type] = (c.pact[e.type] ?? 0) + 1;
    }
    c.stashed += s.stashes.length;
    c.escHist[esc] = (c.escHist[esc] ?? 0) + 1;
    c.dread += r.dread.sum; c.dreadN += r.dread.n; c.panics += r.panics;
    c.fallbacks += r.stats.fallbacks.watcher + r.stats.fallbacks.prisoner + r.stats.forcedEnds;
  }
  c.ms = performance.now() - t0;
  return c;
}

const pct = (a, b) => `${((100 * a) / Math.max(1, b)).toFixed(0)}%`;
const fmt = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => `${k}:${v}`).join(' ') || '-';
const sd = (xs) => { const m = xs.reduce((a, b) => a + b, 0) / Math.max(1, xs.length); return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / Math.max(1, xs.length)); };

function print(label, c) {
  console.log(`\n${label}  (${c.games} games, dawn ${DAWN[c.n]}, ${(c.ms / 1000).toFixed(1)}s)`);
  console.log(`  watcher ${pct(c.w, c.games)}  prisoners ${pct(c.p, c.games)}  mean rounds ${(c.rounds / c.games).toFixed(1)}  end: ${fmt(c.reasons)}`);
  if (c.blocks.length) console.log(`  per-seed spread: watcher % per 10-seed block [${c.blocks.join(' ')}] (sd ${sd(c.blocks).toFixed(0)})  escapes per game: ${fmt(c.escHist)}`);
  console.log(`  day: parcels ${c.parcels}  stashed ${c.stashed}  shakedown found ${c.shakeFound}  late ${c.late}  | hunt began in ${c.hunts}/${c.games} games, mean round ${(c.huntRound / Math.max(1, c.hunts)).toFixed(1)}`);
  console.log(`  out of the cells: ${fmt(c.cellExit)}`);
  console.log(`  spotted ${c.spotted}  sent back ${c.sentBack} [${fmt(c.sentRing)}]  captured ${c.caught} [${fmt(c.caughtRing)}]  alarms ${c.alarms}  rescues ${c.rescues}  released ${c.released}`);
  console.log(`  escapes: ${fmt(c.escapes)}`);
  console.log(`  watcher skills: ${fmt(c.wskill)}`);
  console.log(`  prisoner skills: ${fmt(c.pskill)}   actions: ${fmt(c.pact)}`);
  console.log(`  mean dread ${(c.dread / Math.max(1, c.dreadN)).toFixed(2)}  panics ${c.panics}  fallbacks ${c.fallbacks}  budget hits ${c.budgetHits}`);
}

const total = Object.fromEntries(WATCHER_SKILL_ORDER.map((k) => [k, 0]));
const add = (c) => { for (const k of WATCHER_SKILL_ORDER) total[k] += c.wskill[k]; };
const tAll = performance.now();
const summary = [];
for (const set of SETS) {
  for (const n of [1, 3, 6]) {
    const c = runCell(n, 'medium', 'medium', GAMES, set.base);
    add(c);
    print(`Set ${set.name}  N=${n} medium vs medium`, c);
    summary.push({ set: set.name, n, w: c.w, games: c.games, rounds: c.rounds / c.games, blocks: c.blocks });
  }
}
if (flag('--grid')) {
  const g = Math.max(5, Math.round(GAMES / 3));
  for (const n of [1, 3, 6]) for (const d of ['easy', 'hard']) { const c = runCell(n, d, d, g, 31337); add(c); print(`Grid N=${n} ${d} vs ${d}`, c); }
  console.log(`\nCross table, N=3, ${g} games per cell: Watcher win % (rows: Watcher difficulty, cols: Prisoner difficulty)`);
  console.log(`            ${DIFFS.map((d) => d.padStart(7)).join(' ')}`);
  for (const wd of DIFFS) {
    const row = [];
    for (const pd of DIFFS) { const c = runCell(3, wd, pd, g, 4242); add(c); row.push(pct(c.w, c.games).padStart(7)); }
    console.log(`  ${wd.padEnd(9)} ${row.join(' ')}`);
  }
}

console.log(`\nSummary, medium vs medium: Watcher win % by seed set (dawn ${JSON.stringify({ 1: DAWN[1], 3: DAWN[3], 6: DAWN[6] })})`);
console.log('  N   set A   set B   both   10-seed blocks (A | B)');
for (const n of [1, 3, 6]) {
  const a = summary.find((r) => r.n === n && r.set === 'A'), b = summary.find((r) => r.n === n && r.set === 'B');
  console.log(`  ${n}   ${pct(a.w, a.games).padStart(5)}   ${pct(b.w, b.games).padStart(5)}   ${pct(a.w + b.w, a.games + b.games).padStart(4)}   ${a.blocks.join(' ')} | ${b.blocks.join(' ')}`);
}
console.log(`\nWatcher skill uses overall: ${fmt(total)}`);
console.log(`Total ${((performance.now() - tAll) / 1000).toFixed(1)}s`);
const unused = WATCHER_SKILL_ORDER.filter((k) => total[k] === 0);
if (unused.length) {
  console.error(`FAIL: watcher skill(s) never used: ${unused.join(', ')}`);
  process.exit(1);
}
