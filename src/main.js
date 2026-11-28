// App shell: splash → menu → setup → game → results. Routes every input intent
// to the top layer (gate, modal, screen, or the board).
import { attachInput, onIntent, isPadHeld, isKeyHeld, lastDevice, padStates, keyDir } from './input/input.js';
import { Renderer } from './render/renderer.js';
import { startSplash } from './ui/splash.js';
import { applyLayout, boardRect } from './ui/layout.js';
import { settings, saveSettings } from './ui/settings.js';
import { setFocusRoot, moveFocus, activateFocus, focused } from './ui/focus.js';
import { buildHud, updateHud } from './ui/hud.js';
import { menuScreen, setupScreen, settingsScreen, howtoScreen, pauseModal, gateScreen, resultsScreen } from './ui/screens.js';
import { Controller } from './game/controller.js';
import { viewFor } from './core/view.js';
import { xy, idx, angleOf, radiusOf, sectorLabel, sectorOf as sectorOfTile } from './core/geometry.js';
import { ITEMS, SIZE, CENTER } from './core/constants.js';
import { audio } from './audio/engine.js';
import { skyFor, indoorAt, occlusion } from './game/weather.js';

const app = document.getElementById('app');
const boardCanvas = document.getElementById('board');
const splashCanvas = document.getElementById('splash');
const renderer = new Renderer(boardCanvas);

const S = { renderer, mode: 'splash', screen: null, modal: null, gate: null, ctrl: null, hud: null, cfg: null, dirty: true, beams: [], vignette: null, resultsTimer: 0, reveal: false };
window.__opticon = S; // test hook (read-only use in tests)

// ---------- layout ----------
function relayout() {
  applyLayout();
  renderer.resize();
  renderer.reduced = !!settings.reducedMotion;
  requestAnimationFrame(() => { renderer.setArea(boardRect()); renderer.clampPan(); S.dirty = true; });
}
window.addEventListener('resize', relayout);
window.addEventListener('orientationchange', () => setTimeout(relayout, 120));
relayout();
attachInput(boardCanvas);

// ---------- splash ----------
let splash = startSplash(splashCanvas, { reduced: settings.reducedMotion });
function leaveSplash() {
  if (S.mode !== 'splash') return;
  audio.unlock();
  audio.play('splash_eye');
  audio.startAmbience();
  audio.setMusicMood('menu');
  audio.startMusic();
  splash.stop();
  splashCanvas.classList.add('hidden');
  showMenu();
}
splashCanvas.addEventListener('pointerdown', leaveSplash);

// ---------- screens ----------
function clearScreen() { if (S.screen) S.screen.remove(); S.screen = null; }
function showScreen(elm) {
  clearScreen();
  S.screen = elm;
  app.appendChild(elm);
  elm.addEventListener('refocus', (e) => setFocusRoot(elm.querySelector('.popover') || elm, e.detail || undefined));
  setFocusRoot(elm);
}
function showMenu() {
  endGame();
  S.mode = 'menu';
  audio.setScene?.('menu');
  audio.setMusicMood('menu');
  renderer.rainLevel = 1;
  showScreen(menuScreen((go) => {
    audio.play('ui_select');
    if (go === 'howto') return showHowto(showMenu);
    if (go === 'settings') return showSettings(showMenu);
    S.mode = 'setup';
    showScreen(setupScreen(go, startGame, showMenu));
  }));
}
function showHowto(back) { S.mode = S.ctrl ? S.mode : 'howto'; openLayer(howtoScreen(() => closeLayer(back))); }
function showSettings(back) { openLayer(settingsScreen(audio, () => closeLayer(back), relayout)); }
/** Screens opened from the pause modal stack above the game. */
function openLayer(elm) {
  if (S.ctrl) { closeModal(); S.modal = elm; elm.style.zIndex = 45; app.appendChild(elm); elm.addEventListener('refocus', (e) => setFocusRoot(elm, e.detail || undefined)); setFocusRoot(elm); }
  else showScreen(elm);
}
function closeLayer(back) { if (S.ctrl) { closeModal(); openPause(); } else back(); }
function closeModal() { if (S.modal) S.modal.remove(); S.modal = null; if (S.hud) setFocusRoot(S.hud.querySelector('.panel')); }
function openPause() {
  closeModal();
  S.modal = pauseModal((go) => {
    audio.play('ui_select');
    if (go === 'resume') closeModal();
    else if (go === 'howto') showHowto();
    else if (go === 'settings') showSettings();
    else if (go === 'quit') showMenu();
  });
  app.appendChild(S.modal);
  setFocusRoot(S.modal);
}

// ---------- game ----------
async function startGame(cfg) {
  const ai = await import('./ai/index.js');
  if (new URLSearchParams(location.search).has('fast')) cfg.fast = true; // test switch: no AI delays
  { const ds = +new URLSearchParams(location.search).get('dayspeed'); if (ds > 0) cfg.daySpeed = ds; } // test switch: day clock speed
  clearScreen();
  S.cfg = cfg; S.mode = 'game'; S.reveal = false; S.beams = [];
  S.hud = buildHud(app);
  S.vignette = document.createElement('div'); S.vignette.className = 'vignette'; app.appendChild(S.vignette);
  S.ctrl = new Controller(cfg, { onCue, onChange: () => (S.dirty = true) }, ai);
  S.ctrl.hints = settings.hints;
  renderer.tokens.clear();
  relayout();
  requestAnimationFrame(() => {
    renderer.setArea(boardRect()); renderer.resetCamera('close');
    const first = S.ctrl ? [...S.ctrl.humanPids][0] : undefined;
    const p = first !== undefined ? S.ctrl.game.s.prisoners[first] : null;
    renderer.centerOn(p ? p.tile : idx(CENTER, CENTER), false);
  });
  S.hud.addEventListener('click', onHudClick);
  audio.setScene?.('day');
  audio.play('sunrise');
  S.padSeat = new Map();
  S.ctrl.ui.daySel = [...S.ctrl.humanPids][0];
  toast('Sunrise. The cell doors are open.');
  S.nextStrike = performance.now() + 6000;
  setFocusRoot(S.hud.querySelector('.panel'));
}
function endGame() {
  audio.stopSiren?.();
  if (S.hud) S.hud.remove();
  if (S.vignette) S.vignette.remove();
  if (S.gate) S.gate.remove();
  closeModal();
  clearTimeout(S.resultsTimer);
  S.hud = null; S.ctrl = null; S.gate = null; S.vignette = null;
  audio.setDread(0);
}

function toast(text, bad = false) {
  const t = document.createElement('div');
  t.className = `toast ${bad ? 'bad' : ''}`; t.textContent = text;
  app.appendChild(t);
  setTimeout(() => t.remove(), 2500);
}
const pName = (pid) => `P${pid + 1}`;
/** Where the human is listening from: their prisoner, or the tower. */
function listenerTile() {
  const ctrl = S.ctrl, v = ctrl?.prevView;
  if (!v || ctrl.role() === 'watcher' || ctrl.demo) return idx(CENTER, CENTER);
  const mine = v.prisoners.filter((p) => ctrl.humanPids.has(p.id) && p.status === 'free');
  return (mine.find((p) => p.id === v.turnPid) || mine[0])?.tile ?? idx(CENTER, CENTER);
}
/** Play a sound from a tile, muffled by the walls between it and the listener. */
function sfxAt(name, tile, opts = {}) {
  const v = S.ctrl?.prevView;
  if (!v || tile === null || tile === undefined || tile < 0) { audio.play(name, opts); return; }
  const o = occlusion(v.map, v.doors, v.windows, listenerTile(), tile);
  audio.play(name, { pan: panFor(tile), ...opts, muffle: o.muffle, distance: o.distance });
}
const panFor = (tile) => { const [x, y] = xy(tile); return Math.max(-1, Math.min(1, (x - CENTER) / CENTER)); };

function onCue(c) {
  const ctrl = S.ctrl;
  if (!ctrl) return;
  const role = ctrl.role();
  const now = performance.now();
  switch (c.type) {
    case 'cast': {
      const start = Math.max(now, ...S.beams.map((b) => b.t0 + 600));
      S.beams.push({ centerDeg: c.cast.centerDeg, band: c.cast.band, t0: start, dur: 1500, seed: c.cast.id });
      setTimeout(() => audio.play('gaze'), Math.max(0, start - now));
      const hitMine = (c.cast.spotted || []).concat(c.cast.sentBack || [], c.cast.caught || []).some((pid) => ctrl.humanPids.has(pid));
      if (role === 'prisoners' && c.cast.touched?.some((pid) => ctrl.humanPids.has(pid)) && !hitMine) setTimeout(() => { audio.play('near_miss'); toast('The light passes over you…'); }, start - now + 400);
      break;
    }
    case 'clues': {
      c.clues.forEach((cl, k) => setTimeout(() => {
        const name = cl.kind === 'door' ? 'door_creak' : cl.kind === 'smash' ? 'smash' : cl.kind === 'pry' ? 'pry' : cl.kind === 'pick' ? 'lock_pick' : 'step';
        if (cl.tile !== null) sfxAt(name, cl.tile, { surface: cl.surface, intensity: 0.8 });
        else audio.play(name, { surface: cl.surface, intensity: 0.8, muffle: 0.35, distance: 0.5 });
        if (cl.kind === 'smash') toast(`Glass breaks — ${cl.exact ? 'you saw where' : sectorLabel(cl.sector)}`);
      }, (c.replay ? 400 : 0) + k * 240));
      break;
    }
    case 'spotted': setTimeout(() => {
      if (c.mine) { gutCheck(0.7); audio.play('spotted_you'); toast(`${pName(c.pid)}: SPOTTED. One more and you're dragged back.`, true); }
      else { audio.play('spotted'); toast(`${pName(c.pid)} spotted!`, true); }
    }, c.replay ? 900 : 300); break;
    case 'sentback': setTimeout(() => {
      if (c.mine) { gutCheck(1); audio.play('sent_back'); toast(`${pName(c.pid)}: SEEN. Dragged back to your cell.`, true); const p = S.ctrl?.prevView?.prisoners[c.pid]; if (p) renderer.centerOn(p.tile); }
      else { audio.play('sent_back_other'); toast(`${pName(c.pid)} was seen and dragged back to their cell`, true); }
    }, c.replay ? 900 : 300); break;
    case 'alarm': audio.play('alarm_start'); audio.startSiren?.(); toast('SIRENS. Every gaze now captures.', true); if (role === 'prisoners') gutCheck(0.5); break;
    case 'alarmEnd': audio.stopSiren?.(); toast('The sirens stop.'); break;
    case 'stage':
      if (c.stage === 'headcount') { audio.play('sunset_bell'); setTimeout(() => audio.play('headcount'), 1800); toast('Sunset. Lockdown: back to your cell for headcount!', true); }
      if (c.stage === 'night') {
        renderer.lightsOutAt = performance.now(); audio.play('lights_out'); audio.setScene?.('game');
        audio.setMusicMood(S.ctrl.role() === 'watcher' ? 'watcher' : 'prisoners');
        toast('Lights out. The cells are locked. The escape begins.');
      }
      break;
    case 'hunt':
      audio.play('missing');
      toast(`A prisoner is missing! The hunt begins.`, true);
      if (role === 'prisoners') gutCheck(0.6);
      break;
    case 'shakedown': audio.play('shakedown'); toast(`Shakedown: ${pName(c.pid)}'s cell ${c.found ? `searched, ${c.found} parcel${c.found > 1 ? 's' : ''} confiscated` : 'searched, nothing found'}.`, !!c.found); break;
    case 'parcel': if (c.mine) audio.play('parcel'); break;
    case 'caught': setTimeout(() => { audio.play('caught'); toast(`${pName(c.pid)} caught — dragged to Solitary`, true); }, c.replay ? 1100 : 400); break;
    case 'escape': audio.play('escape'); toast(`${pName(c.pid)} escaped via the ${c.via}!`); break;
    case 'rescue': audio.play('unlock'); toast(`${pName(c.pid)} is free!`); break;
    case 'unlock': sfxAt('unlock', c.tile); break;
    case 'door': sfxAt(c.kind === 'cell' || c.kind === 'solitary' ? 'door_bars' : 'door_creak', c.tile, { intensity: 0.5 }); break;
    case 'smash': if (role !== 'watcher') sfxAt('smash', c.tile); break;
    case 'voice': audio.play('voice'); toast(`“I see you in ${sectorLabel(c.sector)}.”`, true); break;
    case 'lockdown': audio.play('lockdown'); toast('LOCKDOWN', true); break;
    case 'floodlight': audio.play('floodlight'); break;
    case 'step': if (c.mine) audio.play('step', { surface: c.surface, pan: panFor(c.tile), intensity: c.gait === 'sneak' ? 0.35 : c.gait === 'run' ? 1 : 0.65 });
      else sfxAt('step', c.tile, { surface: c.surface, intensity: 0.4 }); break;
    case 'pickup': audio.play('pickup'); break;
    case 'phase': audio.setMusicMood(c.phase === 'watcher' ? (role === 'watcher' ? 'watcher' : 'tense') : 'prisoners'); break;
    case 'yourTurn':
      audio.play('turn_start');
      if (ctrl.both || ctrl.humanPids.size > 1) toast(c.side === 'watcher' ? 'Watcher, your move' : `${pName(c.pid)}, your move`);
      if (c.side === 'prisoners') { const p = ctrl.me(); if (p) renderer.centerOn(p.tile); }
      else renderer.centerOn(idx(CENTER, CENTER));
      break;
    case 'gate': audio.play('pass_device'); showGate(c.to); break;
    case 'error': audio.play('ui_error'); break;
    case 'over':
      audio.play(c.winner === 'prisoners' ? 'escape' : 'dawn');
      S.resultsTimer = setTimeout(showResults, S.cfg?.fast ? 100 : 1600);
      break;
  }
}

/** The gut check: white-hot flash fading to red, a hard shake, a buzz on phones. */
function gutCheck(power = 1) {
  const f = document.createElement('div');
  f.className = 'gutflash';
  f.style.opacity = String(Math.min(1, 0.5 + power * 0.5));
  app.appendChild(f);
  setTimeout(() => f.remove(), 1000);
  if (!settings.reducedMotion) renderer.shake(performance.now(), power);
  try { navigator.vibrate?.(power >= 1 ? [90, 40, 160] : [70]); } catch { /* not allowed here */ }
}

function showGate(to) {
  if (S.gate) S.gate.remove();
  S.gate = gateScreen(to, () => {
    S.gate.remove(); S.gate = null;
    S.ctrl.passGate();
    audio.setMusicMood(S.ctrl.role() === 'watcher' ? 'watcher' : 'prisoners');
    setFocusRoot(S.hud.querySelector('.panel'));
  });
  app.appendChild(S.gate);
  setFocusRoot(S.gate);
}

function showResults() {
  if (!S.ctrl) return;
  const v = viewFor(S.ctrl.game, 'spectator');
  const scr = resultsScreen(v, S.cfg, (go) => {
    audio.play('ui_select');
    if (go === 'menu') showMenu();
    else if (go === 'again') { const cfg = { ...S.cfg, seed: (S.cfg.seed * 7 + 13) % 1000000 }; endGame(); startGame(cfg); }
    else if (go === 'reveal') { clearScreen(); S.reveal = true; S.dirty = true; toast('Tap ☰ for the menu'); }
  });
  S.modal = null;
  showScreen(scr);
}

// ---------- HUD clicks ----------
function onHudClick(e) {
  const b = e.target.closest('[data-act]');
  if (!b || b.disabled || !S.ctrl) return;
  const ctrl = S.ctrl, a = b.dataset.act, arg = b.dataset.arg;
  audio.play('ui_select');
  switch (a) {
    case 'pause': openPause(); return;
    case 'recenter': renderer.toggleOverview(); break;
    case 'move': commitMove(); break;
    case 'clearPlan': ctrl.clearPlan(); break;
    case 'guide': settings.exitGuide = settings.exitGuide === false; saveSettings(); break;
    case 'daysel': ctrl.ui.daySel = +arg; break;
    case 'daydrop': ctrl.dayDo({ type: 'drop', pid: ctrl.ui.daySel }); break;
    case 'dayhand': handOff(); break;
    case 'ready': ctrl.dayDo({ type: 'ready', pid: ctrl.ui.daySel }); break;
    case 'gohome': { const p = ctrl.game.s.prisoners[ctrl.ui.daySel]; if (p) ctrl.setDayDest(p.id, p.home); break; }
    case 'shakedown': ctrl.dayDo({ type: 'shakedown', pid: +arg }); break;
    case 'noshakedown': ctrl.dayDo({ type: 'noshakedown' }); break;
    case 'ff': ctrl.ui.fastForward = !ctrl.ui.fastForward; break;
    case 'gait': ctrl.do({ type: 'gait', gait: arg }); break;
    case 'interact': { const o = ctrl.interactions()[+arg]; if (o) ctrl.do(o.a); break; }
    case 'skill': prisonerSkill(); break;
    case 'item': itemMenu(arg); break;
    case 'choice': { const o = ctrl.ui.choices[+arg]; ctrl.ui.mode = 'idle'; if (o?.run) o.run(); else if (o?.a) ctrl.do(o.a); break; }
    case 'cancel': ctrl.ui.mode = 'idle'; ctrl.ui.skill = null; ctrl.ui.preview = null; break;
    case 'steady': ctrl.do({ type: 'steady' }); break;
    case 'undo': ctrl.undo(); break;
    case 'end': endTurnPressed(); break;
    case 'rotate': ctrl.do({ type: 'rotate', delta: +arg }); break;
    case 'commit': ctrl.do({ type: 'commit' }); break;
    case 'side': ctrl.ui.side = +arg; break;
    case 'wskill': selectWatcherSkill(arg); break;
    case 'cast': castWatcherSkill(); break;
    case 'pass': passPressed(); break;
    case 'clue': { const id = +arg; ctrl.ui.clueSel = ctrl.ui.clueSel === id ? null : id; break; }
    case 'toggleClues': ctrl.ui.cluesOpen = !ctrl.ui.cluesOpen; break;
  }
  S.dirty = true;
}

/** Hand a parcel to the nearest adjacent teammate. */
function handOff() {
  const ctrl = S.ctrl, s = ctrl.game.s, p = s.prisoners[ctrl.ui.daySel];
  if (!p) return;
  const [x, y] = xy(p.tile);
  const mate = s.prisoners.find((q) => q !== p && q.status === 'free' && Math.abs(xy(q.tile)[0] - x) + Math.abs(xy(q.tile)[1] - y) === 1);
  if (!mate) { ctrl.say('Stand next to a teammate to hand off.', true); return; }
  ctrl.dayDo({ type: 'handoff', pid: p.id, to: mate.id });
}

function choose(title, choices) {
  const ctrl = S.ctrl;
  ctrl.ui.mode = 'choose'; ctrl.ui.chooseTitle = title; ctrl.ui.choices = choices;
  S.dirty = true;
  requestAnimationFrame(() => { updateHud(S.hud, ctrl); setFocusRoot(S.hud.querySelector('.panel')); });
}
function prisonerSkill() {
  const ctrl = S.ctrl, p = ctrl.me();
  if (!p || !ctrl.humanCanAct()) return;
  if (p.skill.charges < 1) { ctrl.say('Recharging.', true); audio.play('ui_error'); return; }
  const opts = ctrl.skillOptions();
  if (!opts.length) { ctrl.say('Nothing to use it on here.', true); audio.play('ui_error'); return; }
  if (opts.length === 1 && opts[0].a) { ctrl.do(opts[0].a); return; }
  if (opts.length === 1 && opts[0].target) { startTargeting('skill'); return; }
  choose('Use where?', opts);
}
function startTargeting(source) {
  const ctrl = S.ctrl;
  ctrl.ui.mode = 'target'; ctrl.ui.targetSource = source; ctrl.ui.cursor = ctrl.me().tile;
  S.dirty = true;
}
function itemMenu(kind) {
  const ctrl = S.ctrl;
  const list = [{ label: `Drop ${ITEMS[kind].name}`, a: { type: 'drop', item: kind } }];
  if (kind === 'pebbles') list.unshift({ label: 'Throw pebbles…', run: () => startTargeting('pebbles') });
  if (kind === 'mirror') list.unshift({ label: 'Check the mirror', a: { type: 'mirror' } });
  if (kind === 'scrap' && ctrl.me()?.archetype === 'tinker') list.unshift({ label: 'Craft a lockpick', a: { type: 'craft' } });
  choose(ITEMS[kind].desc, list);
}
function commitMove() {
  const ctrl = S.ctrl;
  if (ctrl.commitPlan()) { const p = ctrl.me(); if (p) renderer.centerOn(p.tile); }
}
function endTurnPressed() {
  const ctrl = S.ctrl;
  const now = performance.now();
  if (ctrl.ui.armedEnd > now) { ctrl.ui.armedEnd = 0; ctrl.ui.plan = []; ctrl.do({ type: 'end' }); }
  else { ctrl.ui.armedEnd = now + 1600; ctrl.say(ctrl.ui.plan.length ? 'Your route has not been walked. Press End turn again to end anyway.' : 'Press End turn again to confirm.'); setTimeout(() => (S.dirty = true), 1700); }
}
function passPressed() {
  const ctrl = S.ctrl;
  const now = performance.now();
  if (ctrl.ui.armedEnd > now) { ctrl.ui.armedEnd = 0; ctrl.do({ type: 'pass' }); }
  else { ctrl.ui.armedEnd = now + 1600; ctrl.say('Press Pass again to skip your skill this round.'); }
}
function selectWatcherSkill(id) {
  const ctrl = S.ctrl, v = ctrl.prevView;
  const sk = v?.watcher?.skills?.[id];
  if (!sk) return;
  if (sk.charges < 1) { ctrl.say(`${sk.name} is recharging (${sk.label}).`, true); audio.play('ui_error'); return; }
  ctrl.ui.skill = id; ctrl.say('');
  if (['voice', 'floodlight', 'echo', 'lockdown'].includes(id) && ctrl.ui.cursor < 0) ctrl.ui.cursor = ctrl.defaultCursorFor(id);
  S.dirty = true;
}
function castWatcherSkill() {
  const ctrl = S.ctrl;
  if (!ctrl.ui.skill) return;
  const id = ctrl.ui.skill;
  const r = ctrl.do({ type: 'skill', id, params: ctrl.skillParams() });
  if (r.ok) { ctrl.ui.skill = null; if (id === 'echo') audio.play('echo'); }
}

// ---------- intents ----------
const DIR = { up: 'N', down: 'S', left: 'W', right: 'E' };
onIntent((name, arg) => {
  if (name === 'device') { S.dirty = true; return; }
  if (S.mode === 'splash') { if (name === 'any') { leaveSplash(); S.swallowUntil = performance.now() + 350; } return; }
  if (performance.now() < (S.swallowUntil || 0)) return; // the press that left the splash must not also click the menu
  // Gamepad presses may not count as a user gesture for audio; any later key or tap retries.
  if (name === 'any') { audio.unlock(); return; }
  // top layer first: gate, modal, menu screens
  if (S.gate) {
    if (name === 'confirm') S.gate.holdBegin();
    return;
  }
  const layer = S.modal || (S.mode !== 'game' || !S.ctrl ? S.screen : null) || (S.screen && S.ctrl ? S.screen : null);
  if (layer) {
    if (['up', 'down', 'left', 'right'].includes(name)) { if (moveFocus(name)) audio.play('ui_move'); return; }
    if (name === 'confirm') { activateFocus(); return; }
    if (name === 'back' || name === 'pause') {
      const back = layer.querySelector('.popover [data-act="popclose"]') || layer.querySelector('[data-act="back"],[data-act="close"],[data-go="resume"]');
      if (back) back.click(); else if (S.modal) closeModal();
      return;
    }
    if (name === 'prev' || name === 'next') { const hb = layer.querySelector(`[data-act="${name}"]`); if (hb && !hb.disabled) hb.click(); }
    return;
  }
  if (S.mode !== 'game' || !S.ctrl) return;
  gameIntent(name, arg);
  S.dirty = true;
});

function gameIntent(name, arg) {
  const ctrl = S.ctrl;
  if (name === 'pause') { openPause(); return; }
  if (name === 'info') { showHowto(); return; }
  if (name === 'pan') { renderer.pan(arg.dx, arg.dy); return; }
  if (name === 'zoom') { renderer.zoomBy(arg.factor, arg.x, arg.y); return; }
  if (S.reveal) return;
  if (ctrl.isDay()) { dayIntent(name, arg); return; }
  if (!ctrl.humanCanAct()) return;
  if (ctrl.actorSide() === 'prisoners') prisonerIntent(name, arg);
  else watcherIntent(name, arg);
}

function dayIntent(name, arg) {
  const ctrl = S.ctrl, ui = ctrl.ui;
  const mine = [...ctrl.humanPids].filter((pid) => ctrl.game.s.prisoners[pid].status === 'free');
  if (!mine.length) return;
  if (name === 'tap') {
    const t = renderer.tileAt(arg.x, arg.y);
    if (t < 0) return;
    const who = mine.find((pid) => ctrl.game.s.prisoners[pid].tile === t);
    if (who !== undefined) { ui.daySel = who; renderer.centerOn(t); audio.play('ui_move'); return; }
    if (ui.daySel === undefined) ui.daySel = mine[0];
    if (ctrl.setDayDest(ui.daySel, t)) audio.play('ui_move'); else audio.play('ui_error');
    return;
  }
  if (name === 'next' || name === 'prev') {
    const k = mine.indexOf(ui.daySel);
    ui.daySel = mine[(k + (name === 'next' ? 1 : mine.length - 1)) % mine.length];
    renderer.centerOn(ctrl.game.s.prisoners[ui.daySel].tile);
    return;
  }
  if (name === 'confirm') { ctrl.dayDo({ type: 'ready', pid: ui.daySel }); return; }
  if (name === 'item') { ctrl.dayDo({ type: 'drop', pid: ui.daySel }); return; }
  if (name === 'skill') { handOff(); return; }
  if (name === 'back') { const p = ctrl.game.s.prisoners[ui.daySel]; if (p) ctrl.setDayDest(p.id, p.home); }
}

/** Held keys and each gamepad steer their own prisoner by day (pads claim seats in the order they are first pressed). */
function dayHeld() {
  const ctrl = S.ctrl, held = {};
  const mine = [...ctrl.humanPids].filter((pid) => ctrl.game.s.prisoners[pid].status === 'free');
  for (const { index, dir } of padStates()) {
    if (!S.padSeat.has(index)) {
      const free = mine.find((pid) => ![...S.padSeat.values()].includes(pid));
      if (free === undefined) continue;
      S.padSeat.set(index, free);
      if (padStates().length > 1) toast(`Gamepad ${index + 1} controls ${pName(free)}`);
    }
    if (dir) held[S.padSeat.get(index)] = dir;
  }
  const k = keyDir();
  if (k && ctrl.ui.daySel !== undefined) held[ctrl.ui.daySel] = k;
  return held;
}

function moveCursor(dir, step = 1) {
  const ctrl = S.ctrl;
  const [x, y] = xy(Math.max(0, ctrl.ui.cursor));
  const d = { N: [0, -1], S: [0, 1], W: [-1, 0], E: [1, 0] }[dir];
  const nx = Math.max(0, Math.min(SIZE - 1, x + d[0] * step)), ny = Math.max(0, Math.min(SIZE - 1, y + d[1] * step));
  ctrl.ui.cursor = idx(nx, ny);
  audio.play('ui_move');
}

function prisonerIntent(name, arg) {
  const ctrl = S.ctrl, ui = ctrl.ui;
  if (ui.mode === 'choose') {
    if (['up', 'down', 'left', 'right'].includes(name)) { moveFocus(name); return; }
    if (name === 'confirm') { const f = focused(); if (f) f.click(); return; }
    if (name === 'back') { ui.mode = 'idle'; return; }
    return;
  }
  if (ui.mode === 'target') {
    if (DIR[name]) { moveCursor(DIR[name]); return; }
    if (name === 'tap') { const t = renderer.tileAt(arg.x, arg.y); if (t >= 0) { ui.cursor = t; } else return; }
    if (name === 'confirm' || name === 'tap') {
      const r = ctrl.do(ui.targetSource === 'pebbles' ? { type: 'throw', target: ui.cursor } : { type: 'skill', target: ui.cursor });
      if (r.ok) { ui.mode = 'idle'; audio.play('decoy'); ui.cursor = ctrl.me()?.tile ?? -1; }
      return;
    }
    if (name === 'back') { ui.mode = 'idle'; ui.cursor = ctrl.me()?.tile ?? -1; return; }
    return;
  }
  if (DIR[name]) { if (ctrl.planAdd(DIR[name])) audio.play('ui_move'); else audio.play('ui_error'); renderer.centerOn(ctrl.planEnd()); return; }
  switch (name) {
    case 'tap': {
      const t = renderer.tileAt(arg.x, arg.y);
      if (t < 0) return;
      if (ui.plan.length && ui.plan.at(-1) === t) { ctrl.say('Press Move to walk this route, or Clear to change it.'); return; }
      if (ctrl.planTo(t)) audio.play('ui_move');
      return;
    }
    case 'confirm': {
      if (ui.plan.length) { commitMove(); return; }
      const opts = ctrl.interactions();
      if (!opts.length) { ctrl.say('Nothing to work on here. Walk up to a lock, window or grate.'); return; }
      if (opts.length === 1) ctrl.do(opts[0].a); else choose('Interact', opts);
      return;
    }
    case 'skill': prisonerSkill(); return;
    case 'item': {
      const p = ctrl.me();
      if (!p?.items.length) { ctrl.say('You carry nothing.', true); return; }
      if (p.items.length === 1) itemMenu(p.items[0]);
      else choose('Items', p.items.map((k) => ({ label: ITEMS[k].name, run: () => itemMenu(k) })));
      return;
    }
    case 'prev': case 'next': {
      const p = ctrl.me(); if (!p) return;
      const order = ['sneak', 'walk', 'run'];
      const k = Math.max(0, Math.min(2, order.indexOf(p.gait) + (name === 'next' ? 1 : -1)));
      ctrl.do({ type: 'gait', gait: order[k] });
      return;
    }
    case 'back': if (ui.plan.length) { ui.plan.pop(); ctrl.say(''); } else ctrl.undo(); return;
    case 'rtrig': case 'end': endTurnPressed(); return;
    case 'ltrig': renderer.toggleOverview(); return;
  }
}

function watcherIntent(name, arg) {
  const ctrl = S.ctrl, ui = ctrl.ui, w = ctrl.prevView?.watcher;
  if (!w) return;
  if (!w.committed) {
    if (name === 'left' || name === 'prev') ctrl.do({ type: 'rotate', delta: -1 });
    else if (name === 'right' || name === 'next') ctrl.do({ type: 'rotate', delta: 1 });
    else if (name === 'confirm') ctrl.do({ type: 'commit' });
    else if (name === 'tap') {
      const t = renderer.tileAt(arg.x, arg.y);
      if (t < 0) return;
      const [x, y] = xy(t);
      const h = Math.round(angleOf(x, y) / 45) % 8;
      const d = Math.min(Math.abs(h - w.heading) % 8, 8 - (Math.abs(h - w.heading) % 8));
      if (d <= 2) ctrl.do({ type: 'face', heading: h }); else ctrl.say('You can turn at most 90° this round.', true);
    }
    return;
  }
  const order = Object.keys(w.skills);
  const aiming = ['voice', 'floodlight', 'echo', 'lockdown'].includes(ui.skill);
  if (name === 'slot') { if (order[arg]) selectWatcherSkill(order[arg]); return; }
  if (name === 'skill' || (!aiming && (name === 'up' || name === 'down'))) {
    const avail = order.filter((id) => w.skills[id].charges > 0);
    if (!avail.length) { ctrl.say('Nothing charged. Pass this round.', true); return; }
    const k = avail.indexOf(ui.skill);
    selectWatcherSkill(avail[(k + (name === 'up' ? -1 : 1) + avail.length) % avail.length]);
    audio.play('ui_move');
    return;
  }
  if (aiming && DIR[name]) { moveCursor(DIR[name], 2); return; }
  if (ui.skill === 'feint' && (name === 'left' || name === 'right')) { ui.side = name === 'left' ? -1 : 1; return; }
  if (name === 'confirm') { if (ui.skill) castWatcherSkill(); else ctrl.say('Pick a skill first (X or 1–6), or Pass.'); return; }
  if (name === 'back') { ui.skill = null; return; }
  if (name === 'end' || (name === 'rtrig' && !ui.skill)) { passPressed(); return; }
  if (name === 'tap') {
    const t = renderer.tileAt(arg.x, arg.y);
    if (t < 0) return;
    if (aiming) { ui.cursor = t; return; }
    if (ui.skill === 'feint') {
      const [x, y] = xy(t);
      const rel = ((angleOf(x, y) - w.heading * 45 + 540) % 360) - 180; ui.side = rel < 0 ? -1 : 1;
    }
  }
}

// ---------- frame loop ----------
function frame(t) {
  requestAnimationFrame(frame);
  const ctrl = S.ctrl;
  if (S.gate && !(isPadHeld(0) || isKeyHeld('Space') || isKeyHeld('Enter')) && lastDevice() !== 'touch' && lastDevice() !== 'pointer') S.gate.holdCancel();
  if (!ctrl) { if (S.mode !== 'splash') renderer.draw({ view: null }); return; }
  ctrl.update(t, ctrl.isDay() ? dayHeld() : undefined);
  if (S.dirty && S.hud) { ctrl.guideOn = settings.exitGuide !== false; updateHud(S.hud, ctrl); S.dirty = false; }
  const role = ctrl.role();
  let v = ctrl.prevView;
  if (S.reveal) v = viewFor(ctrl.game, 'prisoners');
  const ui = {};
  if (role === 'watcher' && !S.reveal) {
    Object.assign(ui, ctrl.watcherPreview());
    // keep the part of the prison the Watcher is aiming at in view
    if (ctrl.humanCanAct() && ui.wedge && renderer.follow !== null && !['voice', 'floodlight', 'echo', 'lockdown'].includes(ctrl.ui.skill)) {
      const deg = ui.feint ? ui.feint.deg : ui.wedge.deg, r = 18, a = (deg * Math.PI) / 180;
      renderer.follow = idx(Math.round(CENTER + Math.sin(a) * r), Math.round(CENTER - Math.cos(a) * r));
    }
    if (['voice', 'floodlight', 'echo', 'lockdown'].includes(ctrl.ui.skill) && ctrl.ui.cursor >= 0 && renderer.follow !== null) renderer.follow = ctrl.ui.cursor;
    if (['voice', 'floodlight', 'echo', 'lockdown'].includes(ctrl.ui.skill)) ui.cursor = ctrl.ui.cursor;
    if (ctrl.ui.clueSel !== null) {
      const c = v.clues.find((q) => q.id === ctrl.ui.clueSel);
      if (c) ui.candidates = c.exact ? [c.tile] : candidateTiles(v, c);
    }
  } else if (v) {
    if (ctrl.ui.mode === 'target') ui.cursor = ctrl.ui.cursor;
    if (ctrl.humanCanAct()) ui.plan = ctrl.planView();
    if (v.phase === 'prisoners') ui.lastCasts = (v.casts || []).filter((c) => c.round === v.round - 1);
  }
  // weather: seeded sky per round; storms throw lightning through the windows
  const sky = v ? skyFor(v.seed, v.round) : null;
  if (sky) {
    renderer.rainLevel = sky.rain;
    if (sky.id === 'storm' && t > (S.nextStrike || 0)) {
      renderer.strike(t, 0.7 + Math.random() * 0.3);
      const dist = Math.random();
      const indoor = indoorAt(v.map, listenerTile(), role);
      setTimeout(() => audio.thunder ? audio.thunder({ distance: dist, muffle: indoor * 0.7 }) : audio.play('thunder'), 250 + dist * 2200);
      S.nextStrike = t + 7000 + Math.random() * 14000;
    }
    if (t > (S.envAt || 0)) {
      S.envAt = t + 400;
      audio.setEnvironment?.({ rain: sky.rain, indoor: indoorAt(v.map, listenerTile(), role) });
      audio.setIntensity?.(tension(v, role));
    }
  }
  S.beams = S.beams.filter((b) => t < b.t0 + b.dur);
  ui.beams = S.beams;
  if (ctrl.isDay()) {
    ui.daySel = ctrl.ui.daySel;
    const selP = ctrl.game.s.prisoners[ctrl.ui.daySel];
    if (selP && renderer.follow !== null) renderer.follow = selP.tile; // the camera walks with your prisoner
    const path = ctrl.ui.dayPaths?.[ctrl.ui.daySel];
    if (path?.length) ui.dayPath = [{ from: ctrl.game.s.prisoners[ctrl.ui.daySel].tile, tiles: path }];
  }
  if (!S.reveal && !ctrl.isDay()) ui.exits = ctrl.exits(); // exits are bolted by day
  if (role === 'prisoners' && ctrl.humanCanAct() && settings.exitGuide !== false && !S.reveal) ui.guide = guideFor(ctrl);
  renderer.draw({ view: v, role: S.reveal ? 'prisoners' : role, ui, t });
  // Dread vignette & heartbeat for the human prisoner on the clock
  if (S.vignette) {
    let dread = 0, hunted = false;
    if (role === 'prisoners' && v && !S.reveal) {
      const mine = v.prisoners.filter((p) => ctrl.humanPids.has(p.id) && p.status === 'free');
      const cur = mine.find((p) => p.id === v.turnPid) || mine[0];
      if (cur) { dread = cur.dread; hunted = cur.hunted > 0; }
    }
    const k = dread / 5;
    const pulse = hunted ? 0.5 + 0.5 * Math.sin(t / 160) : 1;
    S.vignette.style.boxShadow = `inset 0 0 ${80 + k * 120}px ${k * 60}px rgba(160,20,20,${(0.15 + k * 0.45) * pulse * (dread > 0 || hunted ? 1 : 0)})`;
    audio.setDread(dread);
  }
}
requestAnimationFrame(frame);

function guideFor(ctrl) {
  const p = ctrl.me();
  if (!p) return null;
  const key = `${p.tile}:${ctrl.game.s.round}:${ctrl.game.s.events.length}`;
  if (S.guideKey !== key) { S.guideKey = key; S.guide = ctrl.exitGuide(); }
  return S.guide;
}

/** Music tension from what this viewer knows: dawn approaching, hunts, captures, lockdowns, Dread. */
function tension(v, role) {
  if (v.phase === 'over') return 0.1;
  let x = Math.pow(v.round / v.dawn, 2) * 0.35;
  const hunted = v.prisoners.filter((p) => p.status === 'free' && p.hunted > 0).length;
  x += Math.min(0.3, hunted * 0.18);
  if (v.sightings.some((s) => s.round >= v.round - 1)) x += 0.2;
  if ((v.effects || []).some((e) => e.kind === 'lockdown' && e.until >= v.round)) x += 0.1;
  if (role !== 'watcher') {
    const mine = v.prisoners.filter((p) => S.ctrl.humanPids.has(p.id) && p.status === 'free');
    x += Math.max(0, ...mine.map((p) => p.dread)) * 0.05;
  }
  const out = v.prisoners.filter((p) => p.status === 'escaped').length;
  if (out >= v.need - 1 && v.need > 1) x += 0.12;
  return Math.max(0, Math.min(1, x));
}

function candidateTiles(v, c) {
  const out = [];
  for (let i = 0; i < v.map.type.length; i++) {
    const [x, y] = xy(i);
    if (v.map.surf[i] === c.surface && (v.map.type[i] === 1 || v.map.type[i] === 10 || v.map.type[i] === 12) && sectorOfTile(x, y) === c.sector) out.push(i);
  }
  return out;
}
