// The rules engine. Pure and deterministic: (game, action) -> result.
// A game is { map, s } where `map` is static and `s` is the mutable state.
// Only `s` is snapshotted for undo and replay.
import {
  T, SURF, RULES, VARIANTS, SMALL_TEAM_EYE, DAWN_BY_N, DAY, QUIET_SKILLS, ZONE, OPEN_ZONES, NOISY, LOUD_EVEN_SNEAKING, SOFTENED, ITEMS, ARCHETYPES, DIRS,
} from './constants.js';
import {
  idx, xy, inBounds, inWedge, inBeam, SECTOR_COUNT, headingAngle, visibleFromTower, sectorOf, octantOf,
  euclid, manhattan, angleOf,
} from './geometry.js';
import { generateMap, neighbours4 } from './mapgen.js';
import { makeRng, next, int, shuffle } from './rng.js';
import {
  WATCHER_SKILLS, WATCHER_SKILL_ORDER, PRISONER_SKILLS, newCharge, tickCharge, spendCharge, gradeAccuracy,
} from './skills.js';

export const PRISONER_NAMES = ['P1', 'P2', 'P3', 'P4', 'P5', 'P6'];

/**
 * @param {object} opts
 * @param {number} opts.seed
 * @param {{archetype:string, ai?:boolean}[]} opts.prisoners 1..6 seats
 * @param {{ai?:boolean, difficulty?:string}} [opts.watcher]
 * @param {number} [opts.dawn]
 */
export function createGame(opts) {
  const seed = opts.seed >>> 0;
  const seats = opts.prisoners.slice(0, 6);
  if (seats.length < 1) throw new Error('need at least one prisoner');
  const map = generateMap(seed, seats.length);
  const rng = makeRng(seed ^ 0xa11ce);
  const spawnCells = shuffle(rng, map.cells.filter((c) => !c.solitary && c.bunk >= 0).slice());
  const doors = {};
  for (const [k, d] of Object.entries(map.doors)) doors[k] = { ...d, sealedUntil: 0 };
  const s = {
    seed, round: 1, phase: 'prisoners', turn: 0, rng,
    dawn: opts.dawn ?? DAWN_BY_N[seats.length] ?? RULES.DAWN,
    watcher: {
      heading: int(rng, 0, 7), pending: null, committed: false, used: false,
      ai: !!opts.watcher?.ai, difficulty: opts.watcher?.difficulty ?? 'medium',
      skills: Object.fromEntries(WATCHER_SKILL_ORDER.map((id) => [id, newCharge(WATCHER_SKILLS[id].C * eyeScale(id, seats.length), WATCHER_SKILLS[id].start, WATCHER_SKILLS[id].max)])),
    },
    prisoners: seats.map((seat, k) => {
      const arch = ARCHETYPES[seat.archetype] ? seat.archetype : 'ghost';
      return {
        id: k, name: PRISONER_NAMES[k], archetype: arch, ai: !!seat.ai, difficulty: seat.difficulty ?? 'medium',
        tile: spawnCells[k % spawnCells.length].bunk, home: spawnCells[k % spawnCells.length].bunk, status: 'free', hunted: 0, dread: 0, panic: false,
        items: [], gait: 'walk', mp: 0, moved: false, movedLastTurn: false, acted: false,
        holdStill: false, holdStillActive: false, pick: null, pry: 0, exitVia: null, lastTouchedCast: null,
        skill: newCharge(PRISONER_SKILLS[ARCHETYPES[arch].skill].C, 1), sprinting: false,
        parcels: [], nextStep: 0, ready: false, dummyOnBunk: false, force: null,
      };
    }),
    doors, windows: {}, boarded: {}, usedExits: [], floorItems: map.items.map((it) => ({ ...it })),
    effects: [], clues: [], casts: [], sightings: [], announcements: [], lookouts: [], mirrors: [],
    events: [], log: [], winner: null, endReason: null, nextId: 1, solitaryOpen: false,
    // day and night
    stage: 'day', tick: 0, headcountEnd: 0, hunt: false, huntRound: 0,
    dayRng: makeRng(seed ^ 0xda7d), parcels: [], shakedownUsed: false, shakedown: null,
    confiscated: [], stashes: [], bedChecks: [], doorSeen: {},
  };
  const game = { map, s };
  if (opts.startAt === 'night') { beginNight(game); return game; }
  startDay(game);
  return game;
}

// ---------- the day: free roam on fixed ticks (owner: free roam; inferred: ticks) ----------
function cellOf(game, p) { return game.map.cells.find((c) => c.bunk === p.home); }
export function inOwnCell(game, p) {
  const c = cellOf(game, p);
  return !!c && (c.interior.includes(p.tile) || p.tile === c.bunk);
}

function startDay(game) {
  const { s, map } = game;
  s.stage = 'day'; s.phase = 'day'; s.tick = 0;
  for (const c of map.cells) if (!c.solitary && c.door >= 0) { s.doors[c.door].locked = false; s.doors[c.door].open = true; }
  const n = s.prisoners.length;
  const count = DAY.PARCELS_BASE + DAY.PARCELS_PER_N * n;
  const kinds = [];
  for (let k = 0; k < Math.ceil(n / 2) + 1; k++) kinds.push('lockpick');
  const pool = ['scrap', 'pebbles', 'softsoles', 'rag', 'mirror', 'dummy', 'dummy', 'scrap', 'pebbles', 'lockpick'];
  if (n >= 3) pool.push('keycard');
  while (kinds.length < count) kinds.push(pool[int(s.dayRng, 0, pool.length - 1)]);
  shuffle(s.dayRng, kinds);
  const spots = shuffle(s.dayRng, map.parcelSpots.slice());
  const taken = new Set(s.prisoners.map((p) => p.tile));
  for (const kind of kinds) {
    const tile = spots.find((t) => !taken.has(t));
    if (tile === undefined) break;
    taken.add(tile);
    s.parcels.push({ id: s.nextId++, tile, kind });
  }
  log(s, 'Sunrise. The cell doors open; the common yard is yours until sunset.', 'all');
  emit(s, { type: 'sunrise' });
}

/** Tiles a prisoner may walk on by day: ring 1 floor, bunks and open cell doors. Everything else is bolted. */
function dayPassable(game, i) {
  const { map, s } = game;
  const t = map.type[i];
  if (t === T.FLOOR || t === T.BUNK) return true;
  if (t === T.BARDOOR) return !!s.doors[i]?.open;
  return false;
}

function sunset(game) {
  const { s } = game;
  s.stage = 'headcount'; s.phase = 'headcount';
  s.headcountEnd = s.tick + DAY.HEADCOUNT_TICKS;
  for (const p of s.prisoners) p.ready = false;
  log(s, 'Sunset. Lockdown: return to your cell for headcount.', 'all');
  emit(s, { type: 'sunset' });
}

function lightsOut(game) {
  const { s, map } = game;
  // late for headcount: escorted back, parcels confiscated, a fright
  for (const p of s.prisoners) {
    if (p.status !== 'free' || inOwnCell(game, p)) continue;
    p.tile = p.home;
    s.confiscated.push(...p.parcels.map((kind) => ({ pid: p.id, kind, why: 'late' })));
    p.parcels = [];
    p.dread = Math.min(RULES.DREAD_MAX, p.dread + DAY.LATE_DREAD);
    log(s, `${p.name} missed headcount: escorted to their cell, parcels confiscated.`, 'all');
    emit(s, { type: 'late', pid: p.id });
  }
  // parcels left on the floor: confiscated if the tower can see them, else a stash for the night
  for (const pc of s.parcels) {
    if (tileVisible(game, pc.tile) && !map.roof[pc.tile]) s.confiscated.push({ pid: null, kind: pc.kind, why: 'floor' });
    else { s.floorItems.push({ tile: pc.tile, kind: pc.kind }); s.stashes.push(pc.tile); }
  }
  s.parcels = [];
  beginNight(game);
}

/** Lock the cells, unwrap parcels, and start the turn-based night before the hunt. */
function beginNight(game) {
  const { s, map } = game;
  for (const c of map.cells) if (!c.solitary && c.door >= 0) { s.doors[c.door].locked = true; s.doors[c.door].open = false; }
  // [inferred] The Watcher only knows a cell door or vent as it looked the last time its beam fell on it:
  // a lock picked in the dark is not "noticed" until a Gaze shows it (owner: the hunt starts once it notices).
  s.doorSeen = {};
  for (const c of map.cells) for (const i of [c.door, c.vent]) if (i >= 0 && s.doors[i]) s.doorSeen[i] = { locked: s.doors[i].locked, open: s.doors[i].open };
  for (const p of s.prisoners) {
    for (const kind of p.parcels) {
      if (p.items.length < RULES.MAX_ITEMS) p.items.push(kind);
      else s.floorItems.push({ tile: p.home, kind });
    }
    p.parcels = []; p.ready = false; p.movedLastTurn = false;
  }
  s.stage = 'night'; s.round = 1; s.hunt = false; s.tick = 0;
  s.phase = 'prisoners'; s.turn = -1;
  log(s, 'Lights out. The cells are locked. The escape begins.', 'all');
  emit(s, { type: 'lightsout' });
  nextPrisonerOrWatcher(game);
}

/** Day and headcount actions. All tick-driven; nothing here reads the clock. */
function dayAction(game, a) {
  const { s, map } = game;
  if (a.type === 'tick') {
    s.tick += 1;
    if (s.stage === 'day' && s.tick >= DAY.DAY_TICKS) sunset(game);
    else if (s.stage === 'headcount' && (s.tick >= s.headcountEnd ||
      (s.shakedownUsed && s.prisoners.every((p) => p.status !== 'free' || (inOwnCell(game, p) && (p.ready || p.ai)))))) lightsOut(game);
    return ok({ tick: s.tick });
  }
  if (a.type === 'noshakedown') {
    if (s.stage !== 'headcount' || s.shakedownUsed) return fail('Nothing to decline.');
    s.shakedownUsed = true;
    log(s, 'No shakedown tonight.', 'all');
    return ok();
  }
  if (a.type === 'shakedown') {
    if (s.stage !== 'headcount') return fail('Shakedowns happen at headcount.');
    if (s.shakedownUsed) return fail('One shakedown per day.');
    const p = s.prisoners[a.pid];
    if (!p || p.status !== 'free') return fail('Pick a prisoner to search.');
    s.shakedownUsed = true;
    const found = p.parcels.length;
    s.confiscated.push(...p.parcels.map((kind) => ({ pid: p.id, kind, why: 'shakedown' })));
    p.parcels = [];
    s.shakedown = { pid: p.id, found };
    log(s, found ? `Shakedown: ${p.name}'s cell searched, ${found} parcel${found > 1 ? 's' : ''} confiscated.` : `Shakedown: ${p.name}'s cell searched. Nothing found.`, 'all');
    emit(s, { type: 'shakedown', pid: p.id, found });
    return ok({ found });
  }
  const p = s.prisoners[a.pid];
  if (!p || p.status !== 'free') return fail('No such prisoner.');
  switch (a.type) {
    case 'step': {
      if (s.tick < p.nextStep) return fail('Still walking.');
      const i = adjacentTarget(game, p, a.dir);
      if (i < 0 || !dayPassable(game, i)) return fail('Bolted until lights out.');
      if (s.prisoners.some((q) => q !== p && q.status === 'free' && q.tile === i)) return fail('Someone is there.');
      p.tile = i; p.nextStep = s.tick + DAY.STEP_TICKS; p.ready = false;
      const k = s.parcels.findIndex((pc) => pc.tile === i);
      if (k >= 0 && p.parcels.length < RULES.MAX_ITEMS) {
        const pc = s.parcels.splice(k, 1)[0];
        p.parcels.push(pc.kind);
        emit(s, { type: 'parcel', pid: p.id, tile: i });
      }
      return ok();
    }
    case 'handoff': {
      const q = s.prisoners[a.to];
      if (!q || q === p || q.status !== 'free' || manhattan(p.tile, q.tile) !== 1) return fail('Stand next to a teammate to hand off.');
      if (!p.parcels.length) return fail('Nothing to hand off.');
      if (q.parcels.length >= RULES.MAX_ITEMS) return fail(`${q.name} can't carry more.`);
      q.parcels.push(p.parcels.shift());
      emit(s, { type: 'handoff', pid: p.id, to: q.id });
      return ok();
    }
    case 'drop': {
      if (!p.parcels.length) return fail('Nothing to drop.');
      if (s.parcels.some((pc) => pc.tile === p.tile)) return fail('Something is already here.');
      s.parcels.push({ id: s.nextId++, tile: p.tile, kind: p.parcels.shift() });
      emit(s, { type: 'dropParcel', pid: p.id, tile: p.tile });
      return ok();
    }
    case 'ready': {
      if (!inOwnCell(game, p)) return fail('Go back to your own cell first.');
      p.ready = true;
      const humans = s.prisoners.filter((q) => !q.ai && q.status === 'free');
      if (s.stage === 'day' && humans.length && humans.every((q) => q.ready && inOwnCell(game, q))) sunset(game);
      if (s.stage === 'headcount') for (const q of humans) if (q.ready) q.ready = true;
      return ok();
    }
    case 'unready': p.ready = false; return ok();
    default: return fail('Not by day.');
  }
}

/** [inferred] Against a small team the eye recharges its real Gaze and Alarm more slowly. */
function eyeScale(id, n) {
  if (!VARIANTS.smallTeamSlowEye || (id !== 'gaze' && id !== 'alarm')) return 1;
  return SMALL_TEAM_EYE[n] ?? 1;
}

// ---------- helpers ----------
const ok = (extra = {}) => ({ ok: true, ...extra });
const fail = (error) => ({ ok: false, error });

export function currentPrisoner(game) {
  const { s } = game;
  return s.phase === 'prisoners' ? s.prisoners[s.turn] : null;
}

function log(s, text, vis = 'all') { s.log.push({ round: s.round, text, vis }); }
function emit(s, ev) { ev.round = s.round; ev.seq = s.events.length; s.events.push(ev); }

export function heightAt(game, i) {
  const { map, s } = game;
  const t = map.type[i];
  if (s.doors[i] && s.doors[i].open && t !== T.VENT) return 0; // an open vent is still a wall
  if (t === T.WINDOW && s.windows[i] && !s.boarded[i]) return 0;
  return map.height[i];
}

function floodlitAt(game, i) {
  const [x, y] = xy(i);
  const sec = sectorOf(x, y);
  return game.s.effects.some((e) => e.kind === 'floodlight' && e.sector === sec && e.until >= game.s.round);
}

export function tileVisible(game, i) {
  return visibleFromTower(game.map, i, (b) => heightAt(game, b), floodlitAt(game, i));
}

/** Covered = the real gaze cannot spot this prisoner right now. */
export function isCovered(game, p) {
  const t = game.map.type[p.tile];
  if (!tileVisible(game, p.tile)) return true;
  if (t === T.BUNK && !p.movedLastTurn) return true;
  if (p.holdStillActive) return true;
  return false;
}

function hasItem(p, kind) { return p.items.includes(kind); }
function takeItem(p, kind) { const k = p.items.indexOf(kind); if (k >= 0) p.items.splice(k, 1); }

function prisonerAt(s, i) { return s.prisoners.find((p) => p.status === 'free' && p.tile === i); }

function doorSealed(s, i) { const d = s.doors[i]; return !!d && d.sealedUntil >= s.round; }

/** Movement cost into tile `i`, or Infinity if not enterable. */
export function stepCost(game, p, i) {
  const { map, s } = game;
  const t = map.type[i];
  let c = 1;
  switch (t) {
    case T.FLOOR: case T.BUNK: case T.SEWER: break;
    case T.VENT: if (s.doors[i]?.locked) return Infinity; c = 2; break;
    case T.WINDOW: if (!s.windows[i] || s.boarded[i]) return Infinity; c = 2; break;
    case T.DOOR: case T.BARDOOR: case T.SOLDOOR: case T.GATE: case T.CHUTE: {
      const d = s.doors[i];
      if (!d || d.locked || doorSealed(s, i)) return Infinity;
      if (!d.open) c += 1;
      break;
    }
    default: return Infinity;
  }
  if (map.type[i] === T.FLOOR && neighbours4(i).some((j) => map.type[j] === T.CRATE)) c += 1; // ducking behind cover
  if (p.gait === 'sneak') c *= 2;
  return c;
}

function isExitTile(game, i) {
  const { map, s } = game;
  const t = map.type[i];
  if (t === T.GATE || t === T.CHUTE) return true;
  if (t === T.SEWER) return !!s.doors[i]?.open;
  if (t === T.WINDOW) return map.perimWindows.includes(i) && !!s.windows[i] && !s.boarded[i];
  return false;
}

export function stepIsNoisy(game, p, i) {
  const surf = game.map.surf[i];
  if (p.gait === 'run' || p.sprinting) return true;
  if (p.gait === 'sneak') return LOUD_EVEN_SNEAKING.has(surf);
  if (hasItem(p, 'softsoles') && SOFTENED.has(surf)) return false;
  return NOISY.has(surf);
}

function echoAt(game, i) {
  const [x, y] = xy(i);
  const o = octantOf(x, y);
  return game.s.effects.some((e) => e.kind === 'echo' && e.octant === o && e.until >= game.s.round);
}

/** Records a sound. Exact tile if inside the Watcher's real wedge and not
 * roofed, or under Echo, or `loud`; otherwise surface + sector only. */
function addClue(game, p, i, kind, opts = {}) {
  const { map, s } = game;
  const [x, y] = xy(i);
  const echo = echoAt(game, i);
  const inView = inWedge(x, y, s.watcher.heading) && !map.roof[i];
  const exact = !opts.muffled && (opts.loud || echo || inView);
  const surface = opts.surface ?? map.surf[i];
  const key = `${p.id}:${kind}:${surface}:${exact ? i : sectorOf(x, y)}`;
  if (s.clues.some((c) => c.round === s.round && c.key === key)) return;
  s.clues.push({
    id: s.nextId++, round: s.round, pid: p.id, kind, surface, sector: sectorOf(x, y),
    tile: i, exact, decoy: !!opts.decoy, key,
  });
}

// ---------- prisoner turn ----------
function startPrisonerTurn(game) {
  const { s } = game;
  const p = s.prisoners[s.turn];
  if (!p) return;
  tickCharge(p.skill);
  p.moved = false; p.acted = false; p.sprinting = false;
  p.holdStill = false; p.holdStillActive = false;
  const heavy = p.items.some((k) => ITEMS[k]?.heavy);
  p.mp = RULES.BASE_MP - (heavy ? 1 : 0) - (p.dread >= RULES.DREAD_SLOW ? 1 : 0);
  p.gait = p.panic ? 'run' : 'walk';
  if (p.gait === 'run') p.mp += RULES.RUN_BONUS;
  if (p.pick && manhattan(p.pick.door, p.tile) !== 1) p.pick = null;
}

function nextPrisonerOrWatcher(game) {
  const { s } = game;
  for (let k = s.turn + 1; k < s.prisoners.length; k++) {
    if (s.prisoners[k].status === 'free') { s.turn = k; startPrisonerTurn(game); return; }
  }
  startWatcherPhase(game);
}

function endPrisonerTurn(game) {
  const { s } = game;
  const p = s.prisoners[s.turn];
  if (p.status === 'free') {
    if (!p.moved && !p.holdStill && isCoveredStatic(game, p)) p.dread = Math.max(0, p.dread - 1);
    if (p.holdStill && !p.moved) p.holdStillActive = true;
    if (p.panic) { p.panic = false; p.dread = RULES.PANIC_RESET; }
    else if (p.dread >= RULES.DREAD_MAX) p.panic = true;
    p.movedLastTurn = p.moved;
  }
  emit(s, { type: 'turnEnd', pid: p.id });
  if (checkWin(game)) return;
  nextPrisonerOrWatcher(game);
}

/** Cover check used for Dread relief (not the gaze): hidden from the tower. */
function isCoveredStatic(game, p) {
  return !tileVisible(game, p.tile) || game.map.type[p.tile] === T.BUNK;
}

function adjacentTarget(game, p, dir) {
  const d = DIRS[dir];
  if (!d) return -1;
  const [x, y] = xy(p.tile);
  const nx = x + d[0], ny = y + d[1];
  return inBounds(nx, ny) ? idx(nx, ny) : -1;
}

function escape(game, p, via) {
  p.status = 'escaped'; p.exitVia = via; p.hunted = 0;
  if (!game.s.usedExits.includes(p.tile)) game.s.usedExits.push(p.tile);
  log(game.s, `${p.name} escaped via the ${via}.`);
  emit(game.s, { type: 'escape', pid: p.id, via });
}

function unlockDoor(game, i, how) {
  const { s, map } = game;
  const d = s.doors[i];
  d.locked = false;
  if (map.type[i] === T.SOLDOOR) {
    d.open = true;
    const freed = s.prisoners.filter((q) => q.status === 'solitary');
    for (const q of freed) { q.status = 'free'; q.hunted = 0; q.movedLastTurn = true; }
    if (freed.length) {
      log(s, `Solitary is open: ${freed.map((q) => q.name).join(', ')} freed.`, 'prisoners');
      emit(s, { type: 'rescue', pids: freed.map((q) => q.id), how });
    }
  }
  emit(s, { type: 'unlock', tile: i, how });
}

function pickUp(game, p) {
  const { s } = game;
  if (p.items.length >= RULES.MAX_ITEMS) return;
  const k = s.floorItems.findIndex((it) => it.tile === p.tile);
  if (k < 0) return;
  const it = s.floorItems.splice(k, 1)[0];
  p.items.push(it.kind);
  emit(s, { type: 'pickup', pid: p.id, kind: it.kind });
}

/** Legal actions are checked here; every refusal says why and spends nothing. */
export function prisonerAction(game, a) {
  const { s, map } = game;
  if (s.phase !== 'prisoners') return fail('Not the prisoners\' phase.');
  const p = s.prisoners[s.turn];
  if (a.pid !== undefined && a.pid !== p.id) return fail(`It is ${p.name}'s turn.`);
  switch (a.type) {
    case 'gait': {
      if (p.moved) return fail('Choose a gait before moving.');
      if (p.panic) return fail('Panic: you can only run this turn.');
      if (!['sneak', 'walk', 'run'].includes(a.gait)) return fail('Unknown gait.');
      if (p.gait === 'run' && a.gait !== 'run') p.mp -= RULES.RUN_BONUS;
      if (p.gait !== 'run' && a.gait === 'run') p.mp += RULES.RUN_BONUS;
      p.gait = a.gait;
      return ok();
    }
    case 'move': {
      const i = adjacentTarget(game, p, a.dir);
      if (i < 0) return fail('Edge of the map.');
      if (prisonerAt(s, i)) return fail('Someone is already there.');
      const cost = stepCost(game, p, i);
      if (!Number.isFinite(cost)) {
        const t = map.type[i];
        if (s.doors[i]?.locked) return fail('Locked.');
        if (doorSealed(s, i)) return fail('Sealed by Lockdown.');
        if (t === T.WINDOW) return fail('The window is intact. Smash it first.');
        return fail('Blocked.');
      }
      if (cost > p.mp) return fail(`Needs ${cost} movement, ${p.mp} left.`);
      if (p.holdStill) return fail('You are holding still this turn.');
      if (VARIANTS.huntedBlocksExit && p.hunted > 0 && isExitTile(game, i)) return fail('The alarm is on you. Lose the hunt before you slip out.');
      const d = s.doors[i];
      if (d && !d.open) {
        d.open = true;
        if (p.gait !== 'sneak' || map.type[i] === T.DOOR) addClue(game, p, i, 'door', { surface: 'door' });
      }
      p.mp -= cost; p.tile = i; p.moved = true; p.pick = null; p.pry = 0;
      if (VARIANTS.huntedTracked && p.hunted > 0) addClue(game, p, i, 'step', { loud: true });
      else if (stepIsNoisy(game, p, i) || echoAt(game, i)) addClue(game, p, i, 'step');
      emit(s, { type: 'move', pid: p.id, tile: i });
      if (isExitTile(game, i)) {
        const via = { [T.GATE]: 'gate', [T.CHUTE]: 'laundry chute', [T.SEWER]: 'sewer', [T.WINDOW]: 'window' }[map.type[i]];
        escape(game, p, via);
        if (checkWin(game)) return ok({ escaped: true });
        nextPrisonerOrWatcher(game);
        return ok({ escaped: true, turnEnded: true });
      }
      pickUp(game, p);
      return ok();
    }
    case 'pick': {
      const i = adjacentTarget(game, p, a.dir);
      const d = s.doors[i];
      if (!d || !d.locked) return fail('Nothing locked there.');
      if (map.type[i] === T.GATE) return fail('The gate needs a keycard.');
      if (map.type[i] === T.SEWER) return fail('The grate must be pried with a crowbar.');
      if (map.type[i] === T.VENT) return fail('Vents are forced, not picked.');
      if (doorSealed(s, i)) return fail('Sealed by Lockdown.');
      if (!hasItem(p, 'lockpick')) return fail('You need a lockpick.');
      if (p.mp < 1) return fail('No movement left to work the lock.');
      const need = map.type[i] === T.SOLDOOR ? 1 : d.kind === 'cell' ? DAY.CELL_PICK_TURNS : RULES.PICK_TURNS;
      if (!p.pick || p.pick.door !== i) p.pick = { door: i, n: 0 };
      p.pick.n += 1; p.mp = 0; p.acted = true;
      if (echoAt(game, p.tile)) addClue(game, p, i, 'pick', { surface: 'lock' });
      if (p.pick.n >= need) { unlockDoor(game, i, 'pick'); p.pick = null; }
      return ok({ progress: p.pick ? p.pick.n : need, need });
    }
    case 'key': {
      const i = adjacentTarget(game, p, a.dir);
      const d = s.doors[i];
      if (!d || !d.locked || map.type[i] === T.SEWER) return fail('Nothing a keycard opens there.');
      if (doorSealed(s, i)) return fail('Sealed by Lockdown.');
      if (!hasItem(p, 'keycard')) return fail('You need a keycard.');
      if (p.mp < 1) return fail('No movement left.');
      takeItem(p, 'keycard'); p.mp -= 1; p.acted = true;
      unlockDoor(game, i, 'keycard');
      return ok();
    }
    case 'smash': {
      const i = adjacentTarget(game, p, a.dir);
      if (map.type[i] === T.WINDOW && s.boarded[i]) return fail('Boarded up after the last breakout.');
      if (map.type[i] !== T.WINDOW || s.windows[i]) return fail('No intact window there.');
      if (p.mp < 2) return fail('Smashing takes 2 movement.');
      p.mp -= 2; p.acted = true;
      s.windows[i] = true;
      const muffled = hasItem(p, 'rag');
      if (muffled) takeItem(p, 'rag');
      addClue(game, p, i, 'smash', { surface: SURF.GLASS, loud: !muffled, muffled });
      log(s, muffled ? 'A muffled crack of glass.' : 'Glass shatters!', 'all');
      emit(s, { type: 'smash', pid: p.id, tile: i, muffled });
      if (VARIANTS.smashEndsTurn) { endPrisonerTurn(game); return ok({ turnEnded: true }); }
      return ok();
    }
    case 'pry': {
      if (map.type[p.tile] !== T.SEWER) return fail('Stand on the sewer grate to pry it.');
      if (!hasItem(p, 'crowbar')) return fail('You need a crowbar.');
      if (p.mp < 1) return fail('No movement left.');
      p.pry += 1; p.mp = 0; p.acted = true;
      addClue(game, p, p.tile, 'pry', { surface: SURF.METAL });
      if (p.pry >= RULES.PRY_TURNS) {
        s.doors[p.tile].open = true; s.doors[p.tile].locked = false;
        escape(game, p, 'sewer');
        if (checkWin(game)) return ok({ escaped: true });
        nextPrisonerOrWatcher(game);
        return ok({ escaped: true, turnEnded: true });
      }
      return ok({ progress: p.pry, need: RULES.PRY_TURNS });
    }
    case 'force': {
      const i = adjacentTarget(game, p, a.dir);
      const d = s.doors[i];
      if (map.type[i] !== T.VENT || !d) return fail('No vent there.');
      if (!d.locked) return fail('That vent is already open.');
      if (p.mp < 1) return fail('No movement left to work the bolts.');
      if (!p.force || p.force.vent !== i) p.force = { vent: i, n: 0 };
      p.force.n += 1; p.mp = 0; p.acted = true;
      addClue(game, p, i, 'vent', { surface: SURF.METAL });
      if (p.force.n >= DAY.VENT_FORCE_TURNS) { d.locked = false; d.open = true; p.force = null; emit(s, { type: 'unlock', tile: i, how: 'force' }); }
      return ok({ progress: p.force ? p.force.n : DAY.VENT_FORCE_TURNS, need: DAY.VENT_FORCE_TURNS });
    }
    case 'dummy': {
      if (!hasItem(p, 'dummy')) return fail('You need a bed dummy.');
      if (p.tile !== p.home) return fail('Stand on your own bunk to leave the dummy.');
      if (p.mp < 1) return fail('No movement left.');
      takeItem(p, 'dummy'); p.dummyOnBunk = true; p.mp -= 1; p.acted = true;
      return ok();
    }
    case 'drop': {
      if (!hasItem(p, a.item)) return fail('You are not carrying that.');
      takeItem(p, a.item);
      s.floorItems.push({ tile: p.tile, kind: a.item });
      return ok();
    }
    case 'craft': {
      if (p.archetype !== 'tinker') return fail('Only a Tinker can craft.');
      if (!hasItem(p, 'scrap')) return fail('You need scrap wire.');
      if (p.mp < 2) return fail('Crafting takes 2 movement.');
      takeItem(p, 'scrap'); p.items.push('lockpick'); p.mp -= 2; p.acted = true;
      return ok();
    }
    case 'mirror': {
      if (!hasItem(p, 'mirror')) return fail('You need a mirror shard.');
      const cast = s.casts.find((c) => c.id === p.lastTouchedCast);
      if (!cast) return fail('No cast has touched you yet.');
      takeItem(p, 'mirror');
      s.mirrors.push({ round: s.round, pid: p.id, castId: cast.id, real: cast.real });
      log(s, `${p.name}'s mirror: that cast was ${cast.real ? 'REAL' : 'a bluff'}.`, 'prisoners');
      return ok({ real: cast.real });
    }
    case 'throw': return throwDecoy(game, p, a.target, 'pebbles');
    case 'skill': return prisonerSkill(game, p, a);
    case 'steady': {
      if (p.moved || p.acted) return fail('Steady takes your whole turn.');
      p.dread = Math.max(0, p.dread - 2);
      p.acted = true;
      endPrisonerTurn(game);
      return ok({ turnEnded: true });
    }
    case 'end': endPrisonerTurn(game); return ok({ turnEnded: true });
    default: return fail('Unknown action.');
  }
}

function throwDecoy(game, p, target, source) {
  const { s, map } = game;
  if (typeof target !== 'number' || target < 0 || target >= map.type.length) return fail('Pick a tile to throw at.');
  if (euclid(p.tile, target) > RULES.DECOY_RANGE) return fail('Too far to throw.');
  const t = map.type[target];
  if (![T.FLOOR, T.BUNK, T.SEWER].includes(t)) return fail('The pebble needs open floor.');
  if (source === 'pebbles') {
    if (!hasItem(p, 'pebbles')) return fail('You need pebbles.');
    takeItem(p, 'pebbles');
  }
  p.acted = true;
  addClue(game, p, target, 'step', { decoy: true });
  emit(s, { type: 'decoy', pid: p.id, tile: target });
  return ok();
}

function prisonerSkill(game, p, a) {
  const { s, map } = game;
  const id = ARCHETYPES[p.archetype].skill;
  if (p.skill.charges < 1) return fail(`${PRISONER_SKILLS[id].name} is recharging.`);
  let res;
  switch (id) {
    case 'holdstill':
      if (p.moved) return fail('Hold Still only works if you have not moved.');
      p.holdStill = true; res = ok(); break;
    case 'sprint':
      if (p.sprinting) return fail('Already sprinting.');
      p.sprinting = true; p.mp += RULES.SPRINT_BONUS; res = ok(); break;
    case 'quickpick': {
      const i = adjacentTarget(game, p, a.dir);
      const d = s.doors[i];
      if (!d || !d.locked || [T.GATE, T.SEWER].includes(map.type[i])) return fail('No lock Quick Pick can open there.');
      if (doorSealed(s, i)) return fail('Sealed by Lockdown.');
      unlockDoor(game, i, 'quickpick'); p.acted = true; res = ok(); break;
    }
    case 'decoy':
      res = throwDecoy(game, p, a.target, 'skill');
      if (!res.ok) return res;
      break;
    case 'readtower': {
      const h = s.watcher.heading;
      const pair = next(s.rng) < 0.5 ? [h, (h + 1) % 8] : [(h + 7) % 8, h];
      s.lookouts.push({ round: s.round, pid: p.id, headings: pair });
      log(s, `${p.name} reads the tower: facing ${pair.map(hName).join(' or ')}.`, 'prisoners');
      p.acted = true; res = ok({ headings: pair }); break;
    }
    case 'shoulder': {
      const i = adjacentTarget(game, p, a.dir);
      const t = map.type[i];
      if (p.mp < 2) return fail('Shoulder takes 2 movement.');
      if (t === T.WINDOW && !s.windows[i] && !s.boarded[i]) {
        s.windows[i] = true;
        addClue(game, p, i, 'smash', { surface: SURF.GLASS, loud: true });
      } else if (t === T.VENT && s.doors[i]?.locked) {
        s.doors[i].locked = false; s.doors[i].open = true;
        addClue(game, p, i, 'smash', { surface: SURF.METAL, loud: true });
      } else if (s.doors[i]?.locked && ![T.GATE, T.SEWER].includes(t) && !doorSealed(s, i)) {
        unlockDoor(game, i, 'shoulder'); s.doors[i].open = true;
        addClue(game, p, i, 'smash', { surface: 'door', loud: true });
      } else return fail('Nothing to break there.');
      p.mp -= 2; p.acted = true; res = ok(); break;
    }
    default: return fail('Unknown skill.');
  }
  spendCharge(p.skill, 1, s.round);
  emit(s, { type: 'pskill', pid: p.id, skill: id });
  return res;
}

const H_NAMES = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
export const hName = (h) => H_NAMES[((h % 8) + 8) % 8];

// ---------- watcher phase ----------
function startWatcherPhase(game) {
  const { s } = game;
  s.phase = 'watcher';
  s.turn = -1;
  const w = s.watcher;
  for (const id of WATCHER_SKILL_ORDER) tickCharge(w.skills[id]);
  w.pending = w.heading; w.committed = false; w.used = false;
  if (VARIANTS.sealUsedExits) sealBreaches(game);
  emit(s, { type: 'watcherPhase' });
}

const circ = (a, b) => { const d = Math.abs(a - b) % 8; return Math.min(d, 8 - d); };

/** Tiles a watcher skill affects, used for accuracy grading and validation. */
export function skillRegion(game, id, params) {
  const { s } = game;
  const out = [];
  const n = game.map.type.length;
  for (let i = 0; i < n; i++) {
    const [x, y] = xy(i);
    let hit = false;
    if (id === 'gaze') hit = inBeam(x, y, headingAngle(s.watcher.heading));
    else if (id === 'feint') hit = inBeam(x, y, headingAngle(s.watcher.heading) + 45 * params.side);
    else if (id === 'voice' || id === 'floodlight') hit = sectorOf(x, y) === params.sector && game.map.type[i] !== T.TOWER;
    else if (id === 'echo' || id === 'lockdown') hit = octantOf(x, y) === params.octant && game.map.type[i] !== T.TOWER;
    if (hit) out.push(i);
  }
  return out;
}

function validateParams(id, p) {
  const def = WATCHER_SKILLS[id];
  switch (def.target) {
    case 'beam': case 'none': return true;
    case 'feint': return p?.side === 1 || p?.side === -1;
    case 'sector': return Number.isInteger(p?.sector) && p.sector >= 0 && p.sector < SECTOR_COUNT;
    case 'octant': return Number.isInteger(p?.octant) && p.octant >= 0 && p.octant < 8;
    default: return false;
  }
}

function accuracyFor(game, region) {
  const { s } = game;
  const targets = s.prisoners.filter((p) => p.status === 'free').map((p) => p.tile);
  for (const c of s.clues) if (c.round === s.round) targets.push(c.tile);
  if (!targets.length || !region.length) return 'wild';
  let best = Infinity;
  const set = new Set(region);
  for (const t of targets) {
    if (set.has(t)) { best = 0; break; }
    for (const r of region) { const d = euclid(r, t); if (d < best) best = d; }
  }
  return gradeAccuracy(best);
}

export function watcherAction(game, a) {
  const { s } = game;
  if (s.phase !== 'watcher') return fail('Not the Watcher\'s phase.');
  const w = s.watcher;
  switch (a.type) {
    case 'rotate': {
      if (w.committed) return fail('Rotation is committed.');
      const target = (((w.pending + a.delta) % 8) + 8) % 8;
      if (circ(target, w.heading) > 2) return fail('You can turn at most 90° per round.');
      w.pending = target;
      return ok({ heading: target });
    }
    case 'face': {
      if (w.committed) return fail('Rotation is committed.');
      if (circ(a.heading, w.heading) > 2) return fail('You can turn at most 90° per round.');
      w.pending = a.heading; return ok();
    }
    case 'commit': {
      if (w.committed) return fail('Already committed.');
      w.heading = w.pending; w.committed = true;
      emit(s, { type: 'commit', heading: w.heading });
      return ok();
    }
    case 'skill': {
      if (!w.committed) return fail('Commit your rotation first.');
      if (w.used) return fail('One skill per round.');
      const def = WATCHER_SKILLS[a.id];
      if (!def) return fail('Unknown skill.');
      if (!s.hunt && !QUIET_SKILLS.has(a.id)) return fail(`${def.name} is locked until a prisoner is noticed missing.`);
      if (w.skills[a.id].charges < 1) return fail(`${def.name} is recharging.`);
      if (!validateParams(a.id, a.params)) return fail(`${def.name} needs a target.`);
      const region = skillRegion(game, a.id, a.params);
      const grade = def.target === 'none' ? null : accuracyFor(game, region);
      const result = resolveWatcherSkill(game, a.id, a.params || {}, region);
      spendCharge(w.skills[a.id], grade ? RULES.ACC_MULT[grade] : 1, s.round, grade);
      w.used = true;
      emit(s, { type: 'wskill', id: a.id, params: a.params, grade });
      if (!s.winner) endWatcherPhase(game);
      return ok({ ...result, grade });
    }
    case 'pass': {
      if (!w.committed) return fail('Commit your rotation first.');
      endWatcherPhase(game);
      return ok();
    }
    default: return fail('Unknown action.');
  }
}

function touchCast(game, cast, region) {
  const { s, map } = game;
  const set = new Set(region);
  for (const p of s.prisoners) {
    if (p.status !== 'free' || !set.has(p.tile) || map.roof[p.tile]) continue;
    p.dread = Math.min(RULES.DREAD_MAX, p.dread + 1);
    p.lastTouchedCast = cast.id;
    cast.touched.push(p.id);
  }
}

function resolveWatcherSkill(game, id, params, region) {
  const { s, map } = game;
  const w = s.watcher;
  switch (id) {
    case 'gaze': case 'feint': {
      const real = id === 'gaze';
      const center = headingAngle(w.heading) + (real ? 0 : 45 * params.side);
      const cast = { id: s.nextId++, round: s.round, centerDeg: ((center % 360) + 360) % 360, real, touched: [], spotted: [], caught: [], sentBack: [] };
      s.casts.push(cast);
      touchCast(game, cast, region);
      if (real) { const set = new Set(region); for (const k of Object.keys(s.doorSeen)) if (set.has(+k)) s.doorSeen[k] = { locked: s.doors[k].locked, open: s.doors[k].open }; }
      if (real && !s.hunt) return { castId: cast.id, ...bedCheck(game, cast, region), spotted: 0, caught: 0, sentBack: 0 };
      if (real && s.round > RULES.GRACE_ROUNDS) {
        const set = new Set(region);
        const alarm = alarmActive(game);
        for (const p of s.prisoners) {
          if (p.status !== 'free' || !set.has(p.tile) || isCovered(game, p)) continue;
          // [owner] never an instant capture outside an Alarm: open ground sends you back to your cell,
          // elsewhere you are Spotted and a second hit while Hunted sends you back.
          if (alarm) capture(game, p, cast);
          else if (OPEN_ZONES.has(game.map.zone[p.tile]) || p.hunted > 0) sendBack(game, p, cast);
          else {
            p.hunted = RULES.HUNTED_TURNS; p.spottedRound = s.round;
            cast.spotted.push(p.id);
            s.sightings.push({ round: s.round, pid: p.id, tile: p.tile, kind: 'spotted' });
            log(s, `${p.name} spotted!`, 'all');
            emit(s, { type: 'spotted', pid: p.id, tile: p.tile });
          }
        }
      }
      return { castId: cast.id, spotted: real ? cast.spotted.length : 0, caught: real ? cast.caught.length : 0, sentBack: real ? cast.sentBack.length : 0 };
    }
    case 'voice': {
      s.announcements.push({ round: s.round, sector: params.sector });
      for (const p of s.prisoners) {
        if (p.status !== 'free') continue;
        const [x, y] = xy(p.tile);
        if (sectorOf(x, y) === params.sector) p.dread = Math.min(RULES.DREAD_MAX, p.dread + 2);
      }
      return {};
    }
    case 'echo':
      s.effects.push({ kind: 'echo', octant: params.octant, from: s.round + 1, until: s.round + 1 });
      return {};
    case 'lockdown': {
      let sealed = 0;
      for (const [k, d] of Object.entries(s.doors)) {
        const i = +k;
        const [x, y] = xy(i);
        if (octantOf(x, y) !== params.octant) continue;
        if (![T.DOOR, T.BARDOOR, T.CHUTE].includes(map.type[i])) continue;
        if (prisonerAt(s, i)) continue;
        d.open = false; d.sealedUntil = s.round + RULES.EFFECT_ROUNDS; sealed++;
        for (const p of s.prisoners) if (p.pick?.door === i) p.pick = null;
      }
      s.effects.push({ kind: 'lockdown', octant: params.octant, from: s.round + 1, until: s.round + RULES.EFFECT_ROUNDS });
      log(s, 'CLANG. Lockdown.', 'all');
      return { sealed };
    }
    case 'floodlight':
      s.effects.push({ kind: 'floodlight', sector: params.sector, from: s.round, until: s.round + RULES.EFFECT_ROUNDS });
      return {};
    case 'alarm':
      s.effects.push({ kind: 'alarm', from: s.round + 1, until: s.round + RULES.EFFECT_ROUNDS });
      log(s, 'SIRENS. The Alarm is raised: every gaze now captures.', 'all');
      emit(s, { type: 'alarm' });
      return {};
  }
  return {};
}

/** [inferred] The breach is noticed: every exit used this round is closed again before the Watcher acts.
 * Prisoners who went out together this round all made it; the next ones need another way out. */
function sealBreaches(game) {
  const { s, map } = game;
  for (const i of s.usedExits) {
    const t = map.type[i];
    if (t === T.WINDOW) { delete s.windows[i]; s.boarded[i] = true; }
    else if (s.doors[i]) { s.doors[i].locked = true; s.doors[i].open = false; }
    log(s, `The breach is sealed: ${t === T.WINDOW ? 'a window is boarded up' : t === T.GATE ? 'the gate is relocked' : t === T.SEWER ? 'the sewer grate is bolted down' : 'the chute is locked again'}.`, 'all');
    emit(s, { type: 'sealed', tile: i });
  }
  s.usedExits = [];
}

/**
 * [owner] Before the hunt the eye only checks beds. Lighting an empty cell, or a
 * prisoner outside their cell, is noticing someone missing: the hunt begins.
 * A bed dummy passes one check. Nobody is spotted or sent back by a bed check.
 */
function bedCheck(game, cast, region) {
  const { s, map } = game;
  const set = new Set(region);
  const cells = [];
  let noticed = null;
  for (const p of s.prisoners) {
    const cell = map.cells.find((c) => c.bunk === p.home);
    if (!cell || !set.has(cell.bunk) || !tileVisible(game, cell.bunk)) continue;
    const present = p.status === 'free' && inOwnCell(game, p);
    if (present) { cells.push({ pid: p.id, present: true }); continue; }
    if (p.dummyOnBunk) { p.dummyOnBunk = false; cells.push({ pid: p.id, present: true }); continue; }
    cells.push({ pid: p.id, present: false });
    noticed ??= { pid: p.id, tile: cell.bunk, kind: 'missing' };
  }
  for (const p of s.prisoners) {
    if (noticed || p.status !== 'free' || inOwnCell(game, p) || !set.has(p.tile) || isCovered(game, p)) continue;
    noticed = { pid: p.id, tile: p.tile, kind: 'seen' };
  }
  s.bedChecks.push({ round: s.round, castId: cast.id, cells });
  if (noticed) {
    s.hunt = true; s.huntRound = s.round;
    s.sightings.push({ round: s.round, pid: noticed.pid, tile: noticed.tile, kind: noticed.kind });
    log(s, `A prisoner is missing! ${s.prisoners[noticed.pid].name} is not in their bed. The hunt begins.`, 'all');
    emit(s, { type: 'hunt', pid: noticed.pid, tile: noticed.tile });
  }
  return { bedCheck: cells.length, noticed: !!noticed };
}

export function alarmActive(game) {
  const { s } = game;
  return s.effects.some((e) => e.kind === 'alarm' && e.from <= s.round && e.until >= s.round);
}

/** The eye found you: back to your own cell, items kept, Hunted cleared. */
function sendBack(game, p, cast) {
  const { s, map } = game;
  const hitAt = p.tile;
  const cell = map.cells.find((c) => c.bunk === p.home);
  const taken = new Set(s.prisoners.filter((q) => q !== p && q.status !== 'escaped').map((q) => q.tile));
  const spots = [p.home, ...(cell ? cell.interior : [])].filter((i) => i >= 0 && !taken.has(i));
  p.tile = spots[0] ?? p.home;
  p.hunted = 0; p.pick = null; p.pry = 0; p.movedLastTurn = true;
  p.dread = Math.min(RULES.DREAD_MAX, p.dread + RULES.SENT_BACK_DREAD);
  cast.sentBack.push(p.id);
  s.sightings.push({ round: s.round, pid: p.id, tile: hitAt, kind: 'sentback' });
  log(s, `${p.name} seen in the open and dragged back to their cell.`, 'all');
  emit(s, { type: 'sentback', pid: p.id, tile: hitAt, home: p.tile });
}

function capture(game, p, cast) {
  const { s, map } = game;
  for (const k of p.items) s.floorItems.push({ tile: p.tile, kind: k });
  p.items = [];
  const caughtAt = p.tile;
  const inside = map.solitary.interior.filter((i) => !s.prisoners.some((q) => q !== p && q.status === 'solitary' && q.tile === i));
  p.tile = inside[0] ?? map.solitary.interior[0];
  p.status = 'solitary'; p.hunted = 0; p.pick = null; p.pry = 0; p.panic = false; p.dread = Math.max(p.dread, 2);
  p.solitaryUntil = VARIANTS.solitaryRelease ? s.round + VARIANTS.solitaryRelease : Infinity;
  const door = map.solitary.door;
  if (door >= 0) { s.doors[door].locked = true; s.doors[door].open = false; }
  cast.caught.push(p.id);
  s.sightings.push({ round: s.round, pid: p.id, tile: caughtAt, kind: 'caught' });
  for (const q of s.prisoners) {
    if (q.status === 'free' && euclid(q.tile, caughtAt) <= RULES.SEE_TEAMMATE) q.dread = Math.min(RULES.DREAD_MAX, q.dread + 1);
  }
  log(s, `${p.name} caught and dragged to Solitary.`, 'all');
  emit(s, { type: 'caught', pid: p.id, tile: caughtAt });
  checkWin(game);
}

function endWatcherPhase(game) {
  const { s } = game;
  // Hunted lasts through the next HUNTED_TURNS Watcher phases after the spotting.
  for (const p of s.prisoners) if (p.status === 'free' && p.hunted > 0 && p.spottedRound !== s.round) p.hunted -= 1;
  if (checkWin(game)) return;
  if (s.round >= s.dawn) {
    finish(game, 'watcher', 'Dawn roll call.');
    return;
  }
  s.round += 1;
  s.effects = s.effects.filter((e) => e.until >= s.round);
  // [inferred] Solitary does not hold you forever: after its term you are returned to your own cell.
  for (const p of s.prisoners) {
    if (p.status !== 'solitary' || !(p.solitaryUntil <= s.round)) continue;
    p.status = 'free'; p.tile = p.home; p.hunted = 0; p.movedLastTurn = true;
    log(s, `${p.name} is released from Solitary back to their cell.`, 'all');
    emit(s, { type: 'released', pid: p.id });
  }
  s.phase = 'prisoners';
  s.turn = -1;
  nextPrisonerOrWatcher(game);
}

export function escapeTarget(s) { return Math.ceil(s.prisoners.length / 2); }

export function checkWin(game) {
  const { s } = game;
  if (s.winner) return true;
  const need = escapeTarget(s);
  const escaped = s.prisoners.filter((p) => p.status === 'escaped').length;
  const free = s.prisoners.filter((p) => p.status === 'free').length;
  const held = s.prisoners.filter((p) => p.status === 'solitary').length;
  if (escaped >= need) { finish(game, 'prisoners', `${escaped} of ${s.prisoners.length} escaped.`); return true; }
  if (escaped + free + (free > 0 || VARIANTS.solitaryRelease ? held : 0) < need) { finish(game, 'watcher', 'Too few left to escape.'); return true; }
  return false;
}

function finish(game, winner, reason) {
  const { s } = game;
  s.winner = winner; s.endReason = reason; s.phase = 'over';
  log(s, winner === 'prisoners' ? `The prisoners win. ${reason}` : `The Watcher wins. ${reason}`);
  emit(s, { type: 'over', winner, reason });
}

/** Dispatch helper used by UI, AI and tests. */
export function act(game, a) {
  if (game.s.phase === 'over') return fail('The game is over.');
  if (game.s.stage === 'day' || game.s.stage === 'headcount') return dayAction(game, a);
  return game.s.phase === 'watcher' ? watcherAction(game, a) : prisonerAction(game, a);
}

/** Snapshot / restore of the mutable state (map is static). */
export const snapshot = (game) => structuredClone(game.s);
export const restore = (game, snap) => { game.s = structuredClone(snap); };

export { WATCHER_SKILLS, WATCHER_SKILL_ORDER, PRISONER_SKILLS };
