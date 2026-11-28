// Glue between rules, views, AI, presentation cues and the pass-and-play gate.
// Display reads only viewFor(role). Engine calls (act, stepCost) are made on
// behalf of the seat that canAct, which is the input-authority check.
import { createGame, act, snapshot, restore, stepCost, skillRegion, stepIsNoisy, tileVisible } from '../core/rules.js';
import { viewFor, canAct } from '../core/view.js';
import { T, DIRS, ARCHETYPES, CENTER, DAY } from '../core/constants.js';
import { xy, idx, inBounds, sectorOf, octantOf, angleOf, sectorLabel } from '../core/geometry.js';
import { neighbours4 } from '../core/mapgen.js';

const UNDOABLE = new Set(['move', 'gait', 'drop']);

export class Controller {
  /**
   * @param {{seed:number, prisoners:{archetype:string, human:boolean}[], watcherHuman:boolean, difficulty:string}} cfg
   * @param {{onCue:(c:object)=>void, onChange:()=>void}} hooks
   * @param {{runAiStep:Function}} ai the AI module (injected so the shell loads without it)
   */
  constructor(cfg, hooks, ai) {
    this.cfg = cfg;
    this.hooks = hooks;
    this.ai = ai;
    this.game = createGame({
      seed: cfg.seed,
      prisoners: cfg.prisoners.map((p) => ({ archetype: p.archetype, ai: !p.human, difficulty: cfg.difficulty })),
      watcher: { ai: !cfg.watcherHuman, difficulty: cfg.difficulty },
      dawn: cfg.dawn,
    });
    this.humanPids = new Set(cfg.prisoners.map((p, k) => (p.human ? k : -1)).filter((k) => k >= 0));
    this.watcherHuman = cfg.watcherHuman;
    this.both = this.watcherHuman && this.humanPids.size > 0;
    this.mems = {};
    this.displayed = this.both ? 'prisoners' : this.watcherHuman ? 'watcher' : 'prisoners';
    this.demo = !this.watcherHuman && this.humanPids.size === 0;
    this.gate = null; // {to: 'watcher'|'prisoners'}
    this.nextAiAt = 0;
    this.busyUntil = 0;
    this.seen = {}; // per role: what this viewer has already been shown
    this.turnSnap = null; this.turnActions = []; this.turnKey = '';
    this.ui = { plan: [], mode: 'idle', cursor: -1, skill: null, side: 1, preview: null, msg: '', msgErr: false, armedEnd: 0, clueSel: null };
    this.prevView = null;
    this.stats = { fallbacks: 0 };
    this.refresh(true);
  }

  // ---------- who acts / who is shown ----------
  actorSide() { const ph = this.game.s.phase; return ph === 'watcher' ? 'watcher' : ph === 'prisoners' ? 'prisoners' : 'over'; }
  currentPid() { return this.game.s.phase === 'prisoners' ? this.game.s.prisoners[this.game.s.turn].id : null; }
  actorIsHuman() {
    const side = this.actorSide();
    if (side === 'watcher') return this.watcherHuman;
    if (side === 'prisoners') return this.humanPids.has(this.currentPid());
    return false;
  }
  role() { return this.displayed; }
  view() { return viewFor(this.game, this.role()); }
  humanCanAct() {
    if (this.gate || this.game.s.phase === 'over') return false;
    const side = this.actorSide();
    if (!this.actorIsHuman() || side !== this.displayed) return false;
    return canAct(this.game, side, side === 'prisoners' ? this.currentPid() : null);
  }

  // ---------- the day: real time turned into fixed rule ticks ----------
  isDay() { const st = this.game.s.stage; return st === 'day' || st === 'headcount'; }
  dayHumans() { return [...this.humanPids].filter((pid) => this.game.s.prisoners[pid].status === 'free'); }
  daySpeed() { return this.cfg.daySpeed || (this.cfg.fast ? 40 : this.humanPids.size === 0 || this.ui.fastForward ? 4 : 1); }
  dayPassable(i) {
    const { map, s } = this.game;
    const t = map.type[i];
    return t === T.FLOOR || t === T.BUNK || (t === T.BARDOOR && !!s.doors[i]?.open);
  }
  /** Route for a prisoner to a tile through the day-walkable ring-1 floor (ignores other prisoners). */
  dayPath(pid, goal) {
    const p = this.game.s.prisoners[pid];
    if (goal === p.tile || !this.dayPassable(goal)) return null;
    const prev = new Map([[p.tile, -1]]), q = [p.tile];
    for (let h = 0; h < q.length; h++) {
      const i = q[h];
      if (i === goal) break;
      for (const j of neighbours4(i)) if (!prev.has(j) && this.dayPassable(j)) { prev.set(j, i); q.push(j); }
    }
    if (!prev.has(goal)) return null;
    const path = [];
    for (let i = goal; i !== p.tile; i = prev.get(i)) path.unshift(i);
    return path;
  }
  setDayDest(pid, goal) {
    const path = this.dayPath(pid, goal);
    if (!path) { this.say('No way there by day: the outer rings are bolted until lights out.', true); return false; }
    (this.ui.dayPaths ||= {})[pid] = path;
    this.say('');
    return true;
  }
  /** Advance the day. `held` maps pid -> direction from keys or pads (overrides any route). */
  dayUpdate(t, held = {}) {
    const s0 = this.game.s;
    if (this.lastDayT === undefined) this.lastDayT = t;
    const due = Math.min(this.cfg.fast ? 400 : 12, Math.floor(((t - this.lastDayT) / 1000) * DAY.TICKS_PER_SEC * this.daySpeed()));
    if (due <= 0) return;
    this.lastDayT += (due * 1000) / (DAY.TICKS_PER_SEC * this.daySpeed());
    const paths = (this.ui.dayPaths ||= {});
    for (let k = 0; k < due && this.isDay(); k++) {
      const s = this.game.s;
      for (const pid of this.dayHumans()) {
        const p = s.prisoners[pid];
        if (s.tick < p.nextStep) continue;
        let dir = held[pid] || null;
        if (dir) delete paths[pid];
        else if (paths[pid]?.length) dir = this.dirBetween(p.tile, paths[pid][0]);
        if (!dir) continue;
        const r = act(this.game, { type: 'step', pid, dir });
        if (r.ok && paths[pid]?.length && p.tile === paths[pid][0]) paths[pid].shift();
        else if (!r.ok && paths[pid]?.length) { const goal = paths[pid].at(-1); paths[pid] = this.dayPath(pid, goal) || []; }
      }
      const before = s.tick;
      const r = this.ai.runAiStep(this.game, this.mems, { difficulty: this.cfg.difficulty, seed: this.cfg.seed });
      if (this.game.s.tick === before && this.isDay()) act(this.game, { type: 'tick' }); // AI did not tick: the clock still runs
      if (r?.fallback) this.stats.fallbacks++;
    }
    if (!this.isDay()) {
      this.ui.dayPaths = {};
      this.lastDayT = undefined;
      // pass-and-play: the shared day screen must not show what the parcels held
      if (this.both) { this.displayed = 'watcher'; this.gate = { to: 'prisoners' }; this.hooks.onCue({ type: 'gate', to: 'prisoners' }); }
    }
    this.refresh();
    void s0;
  }
  inOwnCell(pid) {
    const p = this.game.s.prisoners[pid];
    const c = p && this.game.map.cells.find((cc) => cc.bunk === p.home);
    return !!c && (c.interior.includes(p.tile) || p.tile === c.bunk);
  }
  humanCanShakedown() { return this.watcherHuman && this.game.s.stage === 'headcount' && !this.game.s.shakedownUsed; }
  dayDo(a) {
    const r = act(this.game, a);
    if (!r.ok) { this.say(r.error, true); this.hooks.onCue({ type: 'error' }); } else this.say('');
    this.refresh();
    return r;
  }

  // ---------- main loop ----------
  update(t, held) {
    if (this.game.s.phase === 'over') return;
    if (this.gate) return;
    if (this.isDay()) { this.dayUpdate(t, held); return; }
    if (t < this.busyUntil) return;
    // pass-and-play: switch sides behind a gate
    if (this.both && this.actorIsHuman() && this.actorSide() !== this.displayed) {
      this.gate = { to: this.actorSide() };
      this.hooks.onCue({ type: 'gate', to: this.gate.to });
      this.hooks.onChange();
      return;
    }
    if (!this.actorIsHuman() && t >= this.nextAiAt) {
      const before = this.actorSide();
      const r = this.ai.runAiStep(this.game, this.mems, { difficulty: this.cfg.difficulty, seed: this.cfg.seed });
      if (r?.fallback) this.stats.fallbacks++;
      const visibleToHuman = before === this.displayed || this.demo;
      const a = r?.action || {};
      let delay = visibleToHuman ? 230 : 90;
      if (before === 'watcher') delay = a.type === 'rotate' ? 420 : a.type === 'commit' ? 380 : 700;
      if (a.type === 'end') delay = visibleToHuman ? 300 : 120;
      this.nextAiAt = t + (this.cfg.fast ? 0 : delay);
      this.refresh();
    }
  }

  passGate() {
    if (!this.gate) return;
    this.displayed = this.gate.to;
    this.gate = null;
    this.prevView = null;
    this.refresh(true);
  }

  /** Recompute the view and emit presentation cues from what changed. */
  refresh(initial = false) {
    const v = this.view();
    const role = this.role();
    const cues = [];
    const seen = (this.seen[role] ||= { casts: new Set(), clues: new Set(), sightings: 0 });
    const prev = this.prevView && this.prevView.role === v.role ? this.prevView : null;
    if (v.casts) for (const c of v.casts) {
      if (seen.casts.has(c.id)) continue;
      seen.casts.add(c.id);
      cues.push({ type: 'cast', cast: c, replay: initial });
    }
    if (role === 'watcher' && v.clues) {
      const fresh = v.clues.filter((c) => !seen.clues.has(c.id));
      for (const c of fresh) seen.clues.add(c.id);
      if (fresh.length) cues.push({ type: 'clues', clues: fresh, replay: initial });
    }
    if (v.sightings.length > seen.sightings) {
      for (const s of v.sightings.slice(seen.sightings)) cues.push({ type: s.kind, pid: s.pid, tile: s.tile, replay: initial, mine: this.humanPids.has(s.pid) && role === 'prisoners' });
      seen.sightings = v.sightings.length;
    }
    if (prev) {
      for (const p of v.prisoners) {
        const q = prev.prisoners[p.id];
        if (q && q.status !== 'escaped' && p.status === 'escaped') cues.push({ type: 'escape', pid: p.id, via: p.exitVia });
        if (q && q.status === 'solitary' && p.status === 'free') cues.push({ type: 'rescue', pid: p.id });
        if (role === 'prisoners' && q && p.tile !== q.tile && p.status === 'free') cues.push({ type: 'step', pid: p.id, tile: p.tile, surface: v.map.surf[p.tile], gait: p.gait, mine: this.humanPids.has(p.id) });
        if (role === 'prisoners' && q && p.items.length > q.items.length) cues.push({ type: 'pickup', pid: p.id });
      }
      for (const [k, d] of Object.entries(v.doors)) {
        const pd = prev.doors[k];
        if (pd && pd.locked && !d.locked) cues.push({ type: 'unlock', tile: +k });
        if (pd && !pd.open && d.open && role !== 'watcher') cues.push({ type: 'door', tile: +k, kind: d.kind });
        if (pd && d.sealedUntil > pd.sealedUntil) cues.push({ type: 'lockdown' });
      }
      for (const k of Object.keys(v.windows)) if (!prev.windows[k]) cues.push({ type: 'smash', tile: +k });
      if (v.announcements.length > prev.announcements.length) cues.push({ type: 'voice', sector: v.announcements.at(-1).sector });
      if ((v.effects || []).some((e) => e.kind === 'floodlight') && !(prev.effects || []).some((e) => e.kind === 'floodlight' && e.from === v.effects.find((x) => x.kind === 'floodlight').from)) cues.push({ type: 'floodlight' });
      const alarmOn = (x) => (x.effects || []).some((e) => e.kind === 'alarm' && e.until >= x.round);
      if (alarmOn(v) && !alarmOn(prev)) cues.push({ type: 'alarm' });
      if (!alarmOn(v) && alarmOn(prev)) cues.push({ type: 'alarmEnd' });
      if (prev.stage !== v.stage) cues.push({ type: 'stage', stage: v.stage, from: prev.stage });
      if (!prev.hunt && v.hunt) cues.push({ type: 'hunt', sighting: v.sightings.at(-1) });
      if (v.shakedown && !prev.shakedown) cues.push({ type: 'shakedown', ...v.shakedown });
      if (v.stage === 'day' || v.stage === 'headcount') {
        for (const p of v.prisoners) { const q = prev.prisoners[p.id]; if (q && p.parcels > q.parcels) cues.push({ type: 'parcel', pid: p.id, mine: this.humanPids.has(p.id) }); }
      }
      if (prev.phase !== v.phase) cues.push({ type: 'phase', phase: v.phase });
      if (prev.round !== v.round) cues.push({ type: 'round', round: v.round });
      if (v.phase === 'over' && prev.phase !== 'over') cues.push({ type: 'over', winner: v.winner });
    }
    if (v.phase === 'over' && !prev && !initial) cues.push({ type: 'over', winner: v.winner });
    this.prevView = v;
    this.trackTurn();
    for (const c of cues) this.hooks.onCue(c);
    this.hooks.onChange();
  }

  trackTurn() {
    const s = this.game.s;
    const key = `${s.round}:${s.phase}:${s.turn}`;
    if (key === this.turnKey) return;
    this.turnKey = key;
    this.turnSnap = s.phase === 'prisoners' && this.humanPids.has(this.currentPid()) ? snapshot(this.game) : null;
    this.turnActions = [];
    this.ui.mode = 'idle'; this.ui.skill = null; this.ui.preview = null; this.ui.cursor = -1; this.ui.armedEnd = 0; this.ui.plan = [];
    if (s.phase === 'prisoners' && this.humanPids.has(this.currentPid())) this.ui.cursor = s.prisoners[s.turn].tile;
    if (s.phase === 'watcher' && this.watcherHuman) this.ui.cursor = -1;
    if (s.phase !== 'over' && this.actorIsHuman()) this.hooks.onCue({ type: 'yourTurn', side: this.actorSide(), pid: this.currentPid() });
  }

  // ---------- human actions ----------
  say(msg, err = false) { this.ui.msg = msg; this.ui.msgErr = err; this.hooks.onChange(); }

  do(a) {
    if (!this.humanCanAct()) return { ok: false, error: 'Not your turn.' };
    if (this.actorSide() === 'prisoners') a = { ...a, pid: this.currentPid() };
    const r = act(this.game, a);
    if (!r.ok) { this.say(r.error, true); this.hooks.onCue({ type: 'error' }); return r; }
    if (this.actorSide() === 'prisoners' || r.turnEnded) {
      if (UNDOABLE.has(a.type)) this.turnActions.push(a);
      else if (!r.turnEnded) { this.turnSnap = snapshot(this.game); this.turnActions = []; }
    }
    this.say('');
    this.refresh();
    return r;
  }

  canUndo() { return !!this.turnSnap && this.turnActions.length > 0 && this.humanCanAct(); }
  undo() {
    if (!this.canUndo()) return;
    const actions = this.turnActions.slice(0, -1);
    restore(this.game, this.turnSnap);
    for (const a of actions) act(this.game, a);
    this.turnActions = actions;
    this.prevView = null;
    this.refresh(true);
    this.say('Undone.');
  }

  /** The prisoner whose turn it is (engine-side, for a seat with input authority). */
  me() { return this.game.s.phase === 'prisoners' ? this.game.s.prisoners[this.game.s.turn] : null; }

  /** Cheapest path from the current prisoner to `goal` within reach this turn. */
  pathTo(goal) {
    const p = this.me();
    if (!p || goal < 0) return null;
    const n = this.game.map.type.length;
    const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
    dist[p.tile] = 0;
    const open = [p.tile];
    const occupied = new Set(this.game.s.prisoners.filter((q) => q.status === 'free' && q !== p).map((q) => q.tile));
    while (open.length) {
      open.sort((a, b) => dist[a] - dist[b]);
      const i = open.shift();
      if (i === goal) break;
      for (const j of neighbours4(i)) {
        if (occupied.has(j)) continue;
        const c = stepCost(this.game, p, j);
        if (!Number.isFinite(c)) continue;
        if (dist[i] + c < dist[j]) { dist[j] = dist[i] + c; prev[j] = i; open.push(j); }
      }
    }
    if (!Number.isFinite(dist[goal])) return null;
    const tiles = [];
    for (let i = goal; i !== p.tile; i = prev[i]) tiles.unshift(i);
    return tiles.map((tile) => ({ tile, cost: dist[tile], ok: dist[tile] <= p.mp }));
  }

  dirBetween(a, b) {
    const [ax, ay] = xy(a), [bx, by] = xy(b);
    for (const [d, [dx, dy]] of Object.entries(DIRS)) if (ax + dx === bx && ay + dy === by) return d;
    return null;
  }

  /** Walk a previewed path step by step (stops on the first refusal or turn end). */
  walk(path) {
    for (const step of path) {
      if (!step.ok) break;
      const p = this.me();
      if (!p) break;
      const d = this.dirBetween(p.tile, step.tile);
      if (!d) break;
      const r = this.do({ type: 'move', dir: d });
      if (!r.ok || r.turnEnded) break;
    }
    this.ui.preview = null;
  }

  // ---------- planned movement: nothing moves or spends points until committed ----------
  /** The current plan as drawable, costed steps. */
  planView() {
    const p = this.me();
    if (!p || !this.ui.plan.length) return null;
    const { map, s } = this.game;
    let cost = 0;
    const steps = this.ui.plan.map((tile) => {
      cost += stepCost(this.game, p, tile);
      const door = s.doors[tile];
      const noisy = stepIsNoisy(this.game, p, tile) || (door && !door.open && p.gait !== 'sneak');
      return { tile, cost, ok: cost <= p.mp, noisy, exposed: tileVisible(this.game, tile) && !map.roof[tile] };
    });
    return { from: p.tile, steps, total: cost, mp: p.mp };
  }
  planEnd() { const p = this.me(); return this.ui.plan.length ? this.ui.plan.at(-1) : p ? p.tile : -1; }
  /** Extend the route one tile; stepping back onto the previous tile removes the last step. */
  planAdd(dir) {
    const p = this.me();
    if (!p) return false;
    const from = this.planEnd();
    const [x, y] = xy(from), [dx, dy] = DIRS[dir];
    if (!inBounds(x + dx, y + dy)) return false;
    const to = idx(x + dx, y + dy);
    const prev = this.ui.plan.length >= 2 ? this.ui.plan.at(-2) : p.tile;
    if (this.ui.plan.length && to === prev) { this.ui.plan.pop(); this.say(''); return true; }
    if (this.ui.plan.includes(to) || to === p.tile) { this.say('Your route already crosses that tile.', true); return false; }
    if (this.game.s.prisoners.some((q) => q.status === 'free' && q !== p && q.tile === to)) { this.say('Someone is already there.', true); return false; }
    const c = stepCost(this.game, p, to);
    if (!Number.isFinite(c)) { const d = this.game.s.doors[to]; this.say(d?.locked ? 'Locked.' : d && d.sealedUntil >= this.game.s.round ? 'Sealed by Lockdown.' : 'Blocked.', true); return false; }
    const pv = this.planView();
    const total = (pv ? pv.total : 0) + c;
    if (total > p.mp) { this.say(`Not enough movement (${total} needed, ${p.mp} left).`, true); return false; }
    this.ui.plan.push(to);
    this.say('');
    return true;
  }
  /** Plan the cheapest route to a tile (steps beyond this turn's movement show red). */
  planTo(goal) {
    const path = this.pathTo(goal);
    if (!path || !path.length) { this.say(goal === this.me()?.tile ? 'That is where you stand.' : 'No way there.', true); return false; }
    this.ui.plan = path.map((s) => s.tile);
    const pv = this.planView();
    this.say(pv.total <= pv.mp ? `Route costs ${pv.total} of ${pv.mp}. Confirm to move.` : `Too far this turn (${pv.total}). Confirm moves you as far as ${pv.mp} allows.`);
    return true;
  }
  clearPlan() { this.ui.plan = []; this.say(''); }
  /** Walk the route. Stops at the first refusal, an escape, or the end of affordable steps. */
  commitPlan() {
    const pv = this.planView();
    if (!pv) return false;
    const steps = pv.steps.filter((s) => s.ok);
    this.ui.plan = [];
    if (!steps.length) { this.say('Not enough movement for that route.', true); return false; }
    this.walk(steps);
    return true;
  }

  // ---------- exit guide (architecture and door state are public to prisoners) ----------
  /** Every exit with what it still needs. */
  exits() {
    const { map, s } = this.game;
    const out = [];
    const gate = s.doors[map.gate];
    if (map.gate >= 0) out.push({ tile: map.gate, kind: 'gate', label: 'Gate', need: gate.locked ? 'keycard' : null });
    for (const w of map.perimWindows) out.push({ tile: w, kind: 'window', label: 'Window', need: s.windows[w] ? null : 'smash' });
    if (map.sewer >= 0) out.push({ tile: map.sewer, kind: 'sewer', label: 'Sewer', need: s.doors[map.sewer]?.open ? null : 'crowbar' });
    if (map.chute >= 0) out.push({ tile: map.chute, kind: 'chute', label: 'Chute', need: s.doors[map.chute]?.locked ? 'lock' : null });
    return out;
  }
  /** Cheapest way from the current prisoner to any exit, locks included, with what they require. */
  exitGuide() {
    const p = this.me();
    if (!p) return null;
    const { map, s } = this.game;
    const n = map.type.length;
    const dist = new Float64Array(n).fill(Infinity), prev = new Int32Array(n).fill(-1);
    const exits = this.exits();
    const exitAt = new Map(exits.map((e) => [e.tile, e]));
    // What this prisoner can do right now; routes that need something they lack cost far more.
    const can = {
      keycard: p.items.includes('keycard'),
      crowbar: p.items.includes('crowbar'),
      lock: p.items.includes('lockpick') || p.items.includes('keycard') || ['tinker', 'brute'].includes(p.archetype),
      smash: true,
    };
    const lack = (need) => (need && !can[need] ? 30 : 0);
    const cost = (i) => {
      const t = map.type[i];
      if (exitAt.has(i)) return (t === T.WINDOW && !s.windows[i] ? 4 : 1) + lack(exitAt.get(i).need);
      if ([T.FLOOR, T.BUNK, T.SEWER].includes(t)) return 1;
      if (t === T.VENT) return 2;
      if (t === T.WINDOW) return s.windows[i] ? 2 : 4;
      const d = s.doors[i];
      if (d && [T.DOOR, T.BARDOOR, T.SOLDOOR].includes(t)) return d.locked ? 4 + lack('lock') : d.open ? 1 : 2;
      return Infinity;
    };
    dist[p.tile] = 0;
    const open = [p.tile];
    let best = null;
    while (open.length) {
      let bi = 0; for (let k = 1; k < open.length; k++) if (dist[open[k]] < dist[open[bi]]) bi = k;
      const i = open.splice(bi, 1)[0];
      if (exitAt.has(i)) { best = i; break; }
      for (const j of neighbours4(i)) {
        const c = cost(j);
        if (!Number.isFinite(c) || dist[i] + c >= dist[j]) continue;
        dist[j] = dist[i] + c; prev[j] = i; open.push(j);
      }
    }
    if (best === null) return null;
    const tiles = [];
    for (let i = best; i !== p.tile && i >= 0; i = prev[i]) tiles.unshift(i);
    const needs = new Set();
    const ex = exitAt.get(best);
    if (ex.need) needs.add(ex.need);
    for (const i of tiles) {
      if (i === best) continue;
      if (s.doors[i]?.locked) needs.add('lock');
      if (map.type[i] === T.WINDOW && !s.windows[i]) needs.add('smash');
    }
    let steps = 0;
    for (const i of tiles) steps += map.type[i] === T.WINDOW && !s.windows[i] ? 4 : map.type[i] === T.VENT ? 2 : 1;
    return { from: p.tile, tiles, exit: ex, steps, needs: [...needs].map((n) => ({ need: n, have: can[n] })) };
  }

  /** Context interactions around the current prisoner. */
  interactions() {
    const p = this.me();
    if (!p || !this.humanCanAct()) return [];
    const { map, s } = this.game;
    const out = [];
    const arrows = { N: '▲', E: '▶', S: '▼', W: '◀' };
    for (const [d, [dx, dy]] of Object.entries(DIRS)) {
      const [x, y] = xy(p.tile);
      if (!inBounds(x + dx, y + dy)) continue;
      const i = idx(x + dx, y + dy);
      const t = map.type[i];
      const door = s.doors[i];
      if (door?.locked && t !== T.SEWER) {
        const name = t === T.GATE ? 'gate' : t === T.CHUTE ? 'chute' : t === T.SOLDOOR ? 'Solitary' : 'lock';
        if (t !== T.GATE && p.items.includes('lockpick')) out.push({ label: `Pick ${name} ${arrows[d]}`, a: { type: 'pick', dir: d } });
        if (p.items.includes('keycard')) out.push({ label: `Keycard ${name} ${arrows[d]}`, a: { type: 'key', dir: d } });
      }
      if (t === T.WINDOW && !s.windows[i]) out.push({ label: `Smash window ${arrows[d]}`, a: { type: 'smash', dir: d } });
      if (t === T.VENT && s.doors[i]?.locked) out.push({ label: `Force vent ${arrows[d]}${p.force?.vent === i ? ` (${p.force.n}/2)` : ''}`, a: { type: 'force', dir: d } });
    }
    if (map.type[p.tile] === T.SEWER && p.items.includes('crowbar')) out.push({ label: 'Pry grate', a: { type: 'pry' } });
    if (p.items.includes('dummy') && p.tile === p.home) out.push({ label: 'Leave bed dummy', a: { type: 'dummy' } });
    if (p.archetype === 'tinker' && p.items.includes('scrap')) out.push({ label: 'Craft lockpick', a: { type: 'craft' } });
    if (p.items.includes('mirror') && p.lastTouchedCast) out.push({ label: 'Check mirror', a: { type: 'mirror' } });
    return out;
  }

  /** Skill targets for the current prisoner's archetype skill. */
  skillOptions() {
    const p = this.me();
    if (!p) return [];
    const id = ARCHETYPES[p.archetype].skill;
    const { map, s } = this.game;
    const arrows = { N: '▲', E: '▶', S: '▼', W: '◀' };
    if (['holdstill', 'sprint', 'readtower'].includes(id)) return [{ label: 'Use', a: { type: 'skill' } }];
    if (id === 'decoy') return [{ label: 'Throw…', target: 'decoy' }];
    const out = [];
    for (const [d, [dx, dy]] of Object.entries(DIRS)) {
      const [x, y] = xy(p.tile);
      if (!inBounds(x + dx, y + dy)) continue;
      const i = idx(x + dx, y + dy), t = map.type[i];
      if (id === 'quickpick' && s.doors[i]?.locked && ![T.GATE, T.SEWER].includes(t)) out.push({ label: `Quick Pick ${arrows[d]}`, a: { type: 'skill', dir: d } });
      if (id === 'shoulder' && ((s.doors[i]?.locked && ![T.GATE, T.SEWER].includes(t)) || (t === T.WINDOW && !s.windows[i]))) out.push({ label: `Shoulder ${arrows[d]}`, a: { type: 'skill', dir: d } });
    }
    return out;
  }

  // ---------- watcher helpers ----------
  watcherPreview() {
    const v = this.prevView;
    if (!v || v.role !== 'watcher' || !v.watcher) return {};
    const w = v.watcher;
    const sk = this.ui.skill;
    const deg = (w.committed ? w.heading : w.pending) * 45;
    const out = { wedge: { deg, dash: !w.committed || sk !== 'gaze' } };
    if (!w.committed) return out;
    if (sk === 'feint') out.feint = { deg: deg + 45 * this.ui.side };
    if (['voice', 'floodlight', 'echo', 'lockdown'].includes(sk) && this.ui.cursor >= 0) {
      out.region = skillRegion(this.game, sk, this.skillParams());
      out.regionColor = sk === 'lockdown' ? 'rgba(224,87,79,0.18)' : sk === 'echo' ? 'rgba(121,172,208,0.2)' : 'rgba(243,216,146,0.18)';
    }
    return out;
  }
  skillParams() {
    const sk = this.ui.skill;
    if (sk === 'gaze' || sk === 'alarm') return {};
    if (sk === 'feint') return { side: this.ui.side };
    const [x, y] = xy(Math.max(0, this.ui.cursor));
    if (sk === 'voice' || sk === 'floodlight') return { sector: sectorOf(x, y) };
    if (sk === 'echo' || sk === 'lockdown') return { octant: octantOf(x, y) };
    return {};
  }
  defaultCursorFor(sk) {
    const v = this.prevView;
    const h = v?.watcher?.heading ?? 0;
    const a = (h * 45 * Math.PI) / 180, r = 16;
    return idx(Math.round(CENTER + Math.sin(a) * r), Math.round(CENTER - Math.cos(a) * r));
  }
  targetLabel() {
    const sk = this.ui.skill;
    if (!sk) return '';
    const p = this.skillParams();
    if (sk === 'gaze') return 'one beam through every ring';
    if (sk === 'alarm') return 'sirens for the next 2 rounds';
    if (sk === 'feint') return `45° ${p.side > 0 ? 'right' : 'left'} of your heading`;
    if (p.sector !== undefined) return `sector ${sectorLabel(p.sector)}`;
    if (p.octant !== undefined) return `octant ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][p.octant]}`;
    return '';
  }
}

export { angleOf };
