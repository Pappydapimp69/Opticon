// OPTICON audio engine. WebAudio synthesis only: no audio files, no URLs.
//
//   import { audio } from './audio/engine.js';
//   audio.unlock();                 // from a user gesture (the splash input)
//   audio.play('step', { surface: 'grate', pan: -0.3, intensity: 0.6 });
//
// Graph: sources -> sfx | music | ambience -> master -> compressor -> speakers.
// Before unlock(), or where WebAudio is missing (Node, old browsers), every call is a
// silent no-op. Settings (volumes, mute, dread, music mood, whether music and ambience
// are wanted) are still remembered, and music/ambience/heartbeat start on unlock if
// they were asked for. One-shot play() calls before unlock are dropped, not queued.
//
// Scenes: setScene('menu') is the menu score and outdoor rain; setScene('game') crossfades to
// a sparse percussive score layered by setIntensity(), with weather and walls from
// setEnvironment({ rain, indoor }). One-shots take opts.muffle / opts.distance for walls.
// setScene('day') is a warmer, slower game score (no tension layers) plus birds and a yard murmur.
//
// Hidden information: this module takes only sound names and options. It never reads
// game state; callers decide what each viewer may hear (src/core/view.js).

import {
  RECIPES, RECIPE_NAMES, DISTANCE_AWARE, RECIPE_BUS, makeKit, makeNoiseBuffer, heartbeat, drip, birdCall,
  thunderDelay, mtof, rand, pick, env, swell, bell, burst, tone,
} from './sfx.js';

const STORE_KEY = 'opticon.audio';
const BUSES = ['master', 'sfx', 'music', 'ambience'];
const DEFAULTS = { master: 0.8, sfx: 0.9, music: 0.6, ambience: 0.5 };
const TICK_MS = 250;        // scheduler interval
const MUSIC_AHEAD = 2.0;    // seconds of music scheduled ahead
const HEART_AHEAD = 0.5;    // heartbeat reacts faster to dread changes
const AMB_AHEAD = 2.0;
const MAX_VOICES = 48;      // one-shot SFX cap; extra plays are dropped
const SMOOTH = 0.05;        // setTargetAtTime constant for volume changes

const clamp01 = (v) => Math.min(1, Math.max(0, v));
const num01 = (v, d) => (Number.isFinite(v) ? clamp01(v) : d);
const sstep = (a, b, x) => { const u = clamp01((x - a) / (b - a)); return u * u * (3 - 2 * u); };
const OPEN_HZ = 18000;
const busGain = (v) => v * v; // slider position -> gain (rough perceptual curve)

// ---- persisted settings -----------------------------------------------------------

const settings = { ...DEFAULTS, muted: false };

function storage() {
  try { return typeof localStorage !== 'undefined' ? localStorage : null; } catch { return null; }
}

(function load() {
  try {
    const raw = storage()?.getItem(STORE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    for (const b of BUSES) {
      const v = Number(data?.[b]);
      if (Number.isFinite(v)) settings[b] = clamp01(v);
    }
    if (typeof data?.muted === 'boolean') settings.muted = data.muted;
  } catch { /* ignore bad or blocked storage */ }
})();

function save() {
  try { storage()?.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}

// ---- context ------------------------------------------------------------------------

let ctx = null;
let nodes = null;       // { master, comp, sfx, music, ambience }
let noiseBuf = null;
let activeVoices = 0;
let timer = null;

function AudioCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

function ready() { return !!(ctx && nodes); }

function retire(k, extra = 0.1, onDone) {
  const ms = Math.max(0, (k.end - ctx.currentTime + extra) * 1000);
  const h = setTimeout(() => {
    for (const n of k.nodes) { try { n.disconnect(); } catch { /* already gone */ } }
    if (onDone) onDone();
  }, ms);
  h?.unref?.(); // Node only: cleanup timers must not keep a test process alive
}

function applyGain(bus) {
  if (!ready()) return;
  const target = bus === 'master'
    ? (settings.muted ? 0 : busGain(settings.master))
    : busGain(settings[bus]);
  nodes[bus].gain.setTargetAtTime(target, ctx.currentTime, SMOOTH);
}

function build() {
  const C = AudioCtor();
  if (!C) return false;
  try {
    ctx = new C({ latencyHint: 'interactive' });
  } catch {
    try { ctx = new C(); } catch { ctx = null; return false; }
  }
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -14;
  comp.knee.value = 12;
  comp.ratio.value = 4;
  comp.attack.value = 0.005;
  comp.release.value = 0.25;
  comp.connect(ctx.destination);
  const master = ctx.createGain();
  master.gain.value = settings.muted ? 0 : busGain(settings.master);
  master.connect(comp);
  const mk = (b, dest = master) => { const g = ctx.createGain(); g.gain.value = busGain(settings[b]); g.connect(dest); return g; };
  // music and ambience pass through "indoor" lowpasses (wide open in the menu scene)
  const lp = () => {
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = OPEN_HZ;
    f.Q.value = 0.5;
    f.connect(master);
    return f;
  };
  const musicLP = lp(), ambLP = lp();
  // the siren ducks the music through its own gain, separate from the music volume
  const musicDuck = ctx.createGain();
  musicDuck.gain.value = 1;
  musicDuck.connect(musicLP);
  nodes = { comp, master, musicLP, ambLP, musicDuck, sfx: mk('sfx'), music: mk('music', musicDuck), ambience: mk('ambience', ambLP) };
  noiseBuf = makeNoiseBuffer(ctx, 3);
  return true;
}

// ---- scheduler (music, heartbeat, ambience drips) -------------------------------------

function wantTimer() {
  return ready() && (music.on || amb.on || heart.level >= 2);
}

function ensureTimer() {
  if (wantTimer() && timer === null) {
    timer = setInterval(tick, TICK_MS);
    tick();
  } else if (!wantTimer() && timer !== null) {
    clearInterval(timer);
    timer = null;
  }
}

function tick() {
  if (!ready()) return;
  try {
    const now = ctx.currentTime;
    const dt = Math.max(0, Math.min(5, now - music.lastT));
    music.lastT = now;
    music.intSmooth += (music.intensity - music.intSmooth) * (1 - Math.exp(-dt / 1.6)); // ~1.6 s smoothing
    if (music.on && music.graph) scheduleMusic(now);
    if (heart.level >= 2) scheduleHeart(now);
    if (amb.on) scheduleAmbience(now);
  } catch (e) {
    // Never let a scheduling hiccup take the game down.
    if (typeof console !== 'undefined') console.warn('[audio] scheduler', e);
  }
}

// ---- heartbeat ------------------------------------------------------------------------

// period in seconds and loudness per dread level
const HEART = { 2: [1.15, 0.35], 3: [0.9, 0.5], 4: [0.7, 0.72], 5: [0.52, 0.95] };
const heart = { level: 0, next: 0, gain: null };

function heartBus() {
  if (!heart.gain) {
    heart.gain = ctx.createGain();
    heart.gain.gain.value = 0;
    heart.gain.connect(nodes.sfx);
  }
  return heart.gain;
}

function applyDread() {
  if (!ready()) return;
  const g = heartBus();
  const on = heart.level >= 2;
  g.gain.setTargetAtTime(on ? 1 : 0, ctx.currentTime, on ? 0.3 : 0.08);
  if (on && heart.next < ctx.currentTime) heart.next = ctx.currentTime + 0.1;
  ensureTimer();
}

function scheduleHeart(now) {
  const [period, v] = HEART[heart.level];
  if (heart.next < now) heart.next = now + 0.05;
  while (heart.next < now + HEART_AHEAD) {
    retire(heartbeat(ctx, heartBus(), noiseBuf, heart.next, v));
    heart.next += period * rand(0.97, 1.03);
  }
}

// ---- music ----------------------------------------------------------------------------

const MOODS = {
  menu:      { bar: 8.0, cutoff: 480,  lfo: 220, bell: 0.10, pulse: [1, 0, 0, 0], hum: 0.25, pad: 0.06 },
  prisoners: { bar: 6.4, cutoff: 650,  lfo: 300, bell: 0.12, pulse: [1, 0, 1, 0], hum: 0.15, pad: 0.055 },
  watcher:   { bar: 7.2, cutoff: 820,  lfo: 350, bell: 0.08, pulse: [1, 0, 0, 1], hum: 0.45, pad: 0.05 },
  tense:     { bar: 4.4, cutoff: 1300, lfo: 500, bell: 0.20, pulse: [1, 1, 1, 1], hum: 0.3,  pad: 0.06 },
};

// A-minor noir: chords as MIDI notes [root, ...voicing]; NEXT is a tiny Markov table.
const CHORDS = {
  i:    [33, 45, 52, 60],   // Am
  VI:   [29, 41, 52, 57],   // Fmaj7
  iv:   [26, 38, 53, 60],   // Dm9
  V:    [28, 40, 56, 62],   // E7
  bII:  [34, 46, 53, 57],   // Bbmaj7
};
const NEXT = { i: ['VI', 'iv', 'bII', 'VI'], VI: ['iv', 'V', 'i'], iv: ['V', 'i', 'bII'], V: ['i', 'i', 'VI'], bII: ['V', 'i'] };
const BELL_NOTES = [69, 72, 74, 76, 79, 81, 84];

let scene = 'menu';
const music = { on: false, mood: 'menu', next: 0, chord: 'i', graph: null, menuNodes: null, beat: 0, intensity: 0, intSmooth: 0, lastT: 0 };

function buildMusicGraph() {
  const m = MOODS[music.mood];
  const out = ctx.createGain();
  out.gain.value = 0.0001;
  out.connect(nodes.music);
  const pad = ctx.createBiquadFilter();
  pad.type = 'lowpass';
  pad.frequency.value = m.cutoff;
  pad.Q.value = 2;
  pad.connect(out);
  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0.07;
  const lfoDepth = ctx.createGain();
  lfoDepth.gain.value = m.lfo;
  lfo.connect(lfoDepth).connect(pad.frequency);
  lfo.start();
  // bells through a feedback delay
  const bells = ctx.createGain();
  bells.gain.value = 1;
  music.menuNodes = { pad, lfoDepth, bells };
  const dl = ctx.createDelay(1.5);
  dl.delayTime.value = 0.48;
  const fb = ctx.createGain();
  fb.gain.value = 0.42;
  const fbLp = ctx.createBiquadFilter();
  fbLp.type = 'lowpass';
  fbLp.frequency.value = 2500;
  bells.connect(out);
  bells.connect(dl);
  dl.connect(fbLp).connect(fb).connect(dl);
  dl.connect(out);
  out.gain.setTargetAtTime(1.4, ctx.currentTime, 0.8);
  return { kind: 'menu', out, srcs: [lfo], all: [out, pad, lfo, lfoDepth, bells, dl, fb, fbLp] };
}

function applyMood() {
  const g = music.graph;
  if (!g) return;
  const t = ctx.currentTime;
  if (g.kind === 'game') { retuneGame(g, t); return; }
  const m = MOODS[music.mood];
  music.menuNodes.pad.frequency.setTargetAtTime(m.cutoff, t, 1.5);
  music.menuNodes.lfoDepth.gain.setTargetAtTime(m.lfo, t, 1.5);
}

function scheduleMusic(now) {
  if (music.next < now) music.next = now + 0.1;
  while (music.next < now + MUSIC_AHEAD) {
    if (music.graph.kind === 'game') {
      gameBeat(music.next, music.beat++);
      music.next += gameBeatSec();
    } else {
      scheduleBar(music.next);
      music.next += MOODS[music.mood].bar;
    }
  }
}

function scheduleBar(t) {
  const g = { ...music.menuNodes, out: music.graph.out };
  const m = MOODS[music.mood];
  const bar = m.bar;
  const [root, ...voicing] = CHORDS[music.chord];

  // pad: two detuned saws per chord tone, overlapping into the next bar
  const k = makeKit(ctx, g.pad, noiseBuf, t);
  const pg = k.gain();
  swell(pg.gain, t, bar * 0.4, m.pad, bar * 0.5, bar * 0.5);
  pg.connect(g.pad);
  const len = bar * 1.45;
  for (const n of voicing) {
    for (const det of [-7, 7]) {
      const o = k.osc('sawtooth', mtof(n), t, len);
      o.detune.value = det + rand(-2, 2);
      o.connect(pg);
    }
  }
  retire(k);

  // sub pulse on the beat pattern
  const beat = bar / 4;
  m.pulse.forEach((on, i) => {
    if (!on) return;
    const kp = makeKit(ctx, g.out, noiseBuf, t + i * beat);
    const o = kp.osc('sine', mtof(root), kp.t, 0.7);
    const pgn = kp.gain();
    env(pgn.gain, kp.t, 0.02, i === 0 ? 0.22 : 0.14, 0.6);
    o.connect(pgn).connect(g.out);
    retire(kp);
  });

  // sparse FM bells on eighth notes
  for (let i = 0; i < 8; i++) {
    if (Math.random() >= m.bell) continue;
    const tb = t + i * (bar / 8) + rand(0, 0.04);
    const f = mtof(pick(BELL_NOTES));
    const kb = makeKit(ctx, g.bells, noiseBuf, tb);
    const car = kb.osc('sine', f, tb, 2.6);
    const mod = kb.osc('sine', f * 1.4, tb, 2.6);
    const idx = kb.gain();
    env(idx.gain, tb, 0.002, f * 1.2, 1.2);
    mod.connect(idx).connect(car.frequency);
    const bg = kb.gain();
    env(bg.gain, tb, 0.003, 0.05, 2.4);
    car.connect(bg).connect(g.bells);
    retire(kb);
  }

  // occasional distant tower hum
  if (Math.random() < m.hum) {
    const th = t + rand(0, bar * 0.5);
    const kh = makeKit(ctx, g.out, noiseBuf, th);
    const bp = kh.filter('bandpass', 180, 1.5);
    const hg = kh.gain();
    swell(hg.gain, th, 3, 0.05, 0.5, 3);
    kh.osc('sawtooth', 49, th, 6.6).connect(bp);
    kh.osc('sine', 98, th, 6.6).connect(bp);
    bp.connect(hg).connect(g.out);
    retire(kh);
  }

  music.chord = pick(NEXT[music.chord]);
}

// ---- game score: sparse, cold, percussive ---------------------------------------------
// A bowed drone, clock ticks, a low tom pulse, tension tremolo and a soft alarm. Layers
// fade in with setIntensity(); setMusicMood() tints the drone. No chord progression.

const GAME_TINT = {
  prisoners: { root: 41.2, cutoff: 380, bow: 0.5, tick: 2200, tempo: 1.0, cluster: 45 },  // lower, closer
  watcher:   { root: 110, cutoff: 1100, bow: 0.25, tick: 3400, tempo: 1.0, cluster: 69 }, // colder, higher
  tense:     { root: 55, cutoff: 650, bow: 0.4, tick: 2700, tempo: 0.85, cluster: 57 },
};
// Day: the same instruments, warmer (an open fifth) and slower, with no tension layers.
const DAY_TINT = { root: 65.41, ratio: 1.5, cutoff: 700, bow: 0.15, tick: 1800, tempo: 1.4, cluster: 60 };
const tintOf = (day = music.graph?.day) => (day ? DAY_TINT : GAME_TINT[music.mood] || GAME_TINT.prisoners);
/** Day honours setIntensity only mildly. */
const effIntensity = (x, day = music.graph?.day) => (day ? x * 0.5 : x);

function layerLevels(x, day = false) {
  if (day) {
    return { drone: 0.04 + 0.03 * x, tick: 0.5 * sstep(0.3, 0.6, x), pulse: 0.5 * sstep(0.4, 0.7, x), tens: 0, alarm: 0 };
  }
  return {
    drone: 0.035 + 0.07 * x,
    tick: sstep(0.25, 0.4, x),
    pulse: sstep(0.28, 0.42, x),
    tens: sstep(0.5, 0.68, x),
    alarm: sstep(0.8, 0.92, x),
  };
}

function gameBeatSec() {
  const x = effIntensity(music.intSmooth);
  return (x >= 0.85 ? 0.62 : x >= 0.6 ? 0.78 : 1.05) * tintOf().tempo;
}

function buildGameGraph(day = false) {
  const tn = tintOf(day);
  const t = ctx.currentTime;
  const all = [];
  const G = (v, dest) => { const g = ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); all.push(g); return g; };
  const F = (type, f, q, dest) => {
    const n = ctx.createBiquadFilter(); n.type = type; n.frequency.value = f; n.Q.value = q;
    if (dest) n.connect(dest); all.push(n); return n;
  };
  const O = (type, f) => { const o = ctx.createOscillator(); o.type = type; o.frequency.value = f; all.push(o); return o; };

  const out = G(0.0001, nodes.music);
  const lv = layerLevels(music.intSmooth, day);
  // bowed drone: two saws an octave apart plus band-passed noise "bow hair"
  const droneGain = G(lv.drone, out);
  const droneLP = F('lowpass', tn.cutoff, 1.2, droneGain);
  const o1 = O('sawtooth', tn.root);
  const o2 = O('sawtooth', tn.root * (tn.ratio || 2.006));
  o1.connect(droneLP); o2.connect(droneLP);
  const bowSrc = ctx.createBufferSource();
  bowSrc.buffer = noiseBuf; bowSrc.loop = true; bowSrc.playbackRate.value = 0.7;
  all.push(bowSrc);
  const bowGain = G(tn.bow, droneLP);
  const bowF = F('bandpass', tn.root * 6, 5, bowGain);
  bowSrc.connect(bowF);
  const lfo = O('sine', 0.05);
  const lfoDepth = G(tn.cutoff * 0.4, droneLP.frequency);
  lfo.connect(lfoDepth);
  const lfo2 = O('sine', 0.13);
  const bowAm = G(0.3, bowGain.gain);
  lfo2.connect(bowAm);
  // layer buses
  const tick = G(lv.tick, out), pulse = G(lv.pulse, out), tens = G(lv.tens, out), alarm = G(lv.alarm, out);
  // far bells through a feedback delay
  const bells = G(1, out);
  const dl = ctx.createDelay(1.5); dl.delayTime.value = 0.62; all.push(dl);
  const fb = G(0.38);
  const fbLp = F('lowpass', 2000, 0.7);
  bells.connect(dl); dl.connect(fbLp).connect(fb).connect(dl); dl.connect(out);
  const srcs = [o1, o2, bowSrc, lfo, lfo2];
  for (const s of srcs) s.start(t);
  out.gain.setTargetAtTime(1.4, t, 1.0); // ~3 s crossfade in
  return { kind: 'game', day, out, srcs, all, o1, o2, droneLP, droneGain, bowF, bowGain, lfoDepth, tick, pulse, tens, alarm, bells };
}

function retuneGame(g, t) {
  const tn = tintOf();
  g.o1.frequency.setTargetAtTime(tn.root, t, 2);
  g.o2.frequency.setTargetAtTime(tn.root * (tn.ratio || 2.006), t, 2);
  g.droneLP.frequency.setTargetAtTime(tn.cutoff, t, 2);
  g.lfoDepth.gain.setTargetAtTime(tn.cutoff * 0.4, t, 2);
  g.bowF.frequency.setTargetAtTime(tn.root * 6, t, 2);
  g.bowGain.gain.setTargetAtTime(tn.bow, t, 2);
}

function applyIntensity() {
  const g = music.graph;
  if (!g || g.kind !== 'game') return;
  const t = ctx.currentTime;
  const lv = layerLevels(music.intensity, g.day);
  for (const key of ['drone', 'tick', 'pulse', 'tens', 'alarm']) {
    const node = key === 'drone' ? g.droneGain : g[key];
    node.gain.setTargetAtTime(lv[key], t, 1.2);
  }
}

function gameBeat(t, n) {
  const g = music.graph;
  const x = effIntensity(music.intSmooth, g.day);
  const tn = tintOf();
  const beat = gameBeatSec();
  if (x > 0.22) { // clock: tick-tock
    const k = makeKit(ctx, g.tick, noiseBuf, t);
    burst(k, { type: 'highpass', f: tn.tick * 1.5, d: 0.012, peak: 0.18 });
    tone(k, { f: tn.tick * (n % 2 ? 0.75 : 1), d: 0.03, peak: 0.08 });
    retire(k);
  }
  if (x > 0.25 && n % (x >= 0.6 ? 1 : 2) === 0) { // low tom
    const k = makeKit(ctx, g.pulse, noiseBuf, t);
    const accent = n % 4 === 0;
    tone(k, { f: accent ? 95 : 88, f2: 52, d: 0.4, peak: accent ? 0.45 : 0.3, glideDur: 0.25 });
    burst(k, { type: 'lowpass', f: 300, d: 0.05, peak: 0.15 });
    retire(k);
  }
  if (n % 8 !== 0) return;
  const phrase = beat * 8;
  if (x > 0.45 && !g.day) { // tension strings: a tremolo cluster
    const k = makeKit(ctx, g.tens, noiseBuf, t);
    const bp = k.filter('bandpass', 1100, 1);
    const trem = k.gain(0.5);
    const lfo = k.osc('sine', 6 + 6 * x, t, phrase * 1.1);
    const depth = k.gain(0.5);
    lfo.connect(depth).connect(trem.gain);
    const sw = k.gain();
    swell(sw.gain, t, phrase * 0.3, 0.05, phrase * 0.4, phrase * 0.35);
    for (const m of [0, 1, 6]) k.osc('sawtooth', mtof(tn.cluster + 12 + m), t, phrase * 1.1).connect(bp);
    bp.connect(trem).connect(sw).connect(g.tens);
    retire(k);
  }
  if (x > 0.78 && !g.day) { // soft two-tone alarm, low and rounded
    const k = makeKit(ctx, g.alarm, noiseBuf, t);
    const lp = k.filter('lowpass', 1400, 0.7);
    lp.connect(g.alarm);
    [415.3, 392].forEach((f, i) => {
      const ti = t + i * beat * 2;
      const gg = k.gain();
      swell(gg.gain, ti, 0.25, 0.035, Math.max(0.05, beat * 2 - 0.6), 0.35);
      k.osc('triangle', f, ti, beat * 2 + 0.1).connect(gg).connect(lp);
    });
    retire(k);
  }
  const r = Math.random();
  if (r < 0.22) { // dissonant cluster swell
    const k = makeKit(ctx, g.out, noiseBuf, t);
    const lp = k.filter('lowpass', 700, 0.8);
    const sw = k.gain();
    swell(sw.gain, t, 2.5, 0.03, 0.5, 2.5);
    for (const m of g.day ? [0, 7, 16] : [0, 1, 6]) k.osc('sawtooth', mtof(tn.cluster + m), t, 5.6).connect(lp);
    lp.connect(sw).connect(g.out);
    retire(k);
  } else if (r < 0.45) { // a far bell
    const k = makeKit(ctx, g.bells, noiseBuf, t + rand(0, beat * 4));
    bell(k, { f: mtof(pick(g.day ? [72, 76, 79, 84] : [81, 82, 87, 88])), peak: 0.04, d: 3 });
    retire(k);
  }
}

function teardownGraph(g) {
  for (const s of g.srcs || []) { try { s.stop(); } catch { /* ignore */ } }
  for (const n of g.all || []) { try { n.disconnect(); } catch { /* ignore */ } }
}

function fadeOutGraph(g, tc, ms) {
  const t = ctx.currentTime;
  g.out.gain.cancelScheduledValues(t);
  g.out.gain.setTargetAtTime(0, t, tc);
  setTimeout(() => teardownGraph(g), ms)?.unref?.();
}

function startMusicNow() {
  if (!ready() || music.graph) return;
  music.graph = scene === 'menu' ? buildMusicGraph() : buildGameGraph(scene === 'day');
  music.next = ctx.currentTime + 0.1;
  music.chord = 'i';
  music.beat = 0;
  ensureTimer();
}

function stopMusicNow() {
  if (!ready() || !music.graph) return;
  const g = music.graph;
  music.graph = null;
  fadeOutGraph(g, 0.4, 2500);
  ensureTimer();
}

/** Crossfade to the current scene's score (~3 s). */
function swapScore() {
  if (!ready() || !music.graph) return;
  const g = music.graph;
  music.graph = null;
  fadeOutGraph(g, 1.0, 5000);
  startMusicNow();
}

// ---- ambience -------------------------------------------------------------------------

const amb = { on: false, graph: null, nextGust: 0, nextDrip: 0, nextPatter: 0, nextBird: 0 };
const envState = { rain: 1, indoor: 0 };

/** The menu always hears today's outdoor rain; the game hears setEnvironment(). */
function effEnv() { return scene === 'menu' ? { rain: 1, indoor: 0 } : envState; }
function roofLevel(e) { return e.rain * sstep(0.5, 0.9, e.indoor) * 1.4; }

function applyEnv(tc = 0.7) {
  if (!ready()) return;
  const e = effEnv();
  const t = ctx.currentTime;
  nodes.ambLP.frequency.setTargetAtTime(OPEN_HZ * Math.pow(600 / OPEN_HZ, e.indoor), t, tc);
  nodes.musicLP.frequency.setTargetAtTime(OPEN_HZ * Math.pow(2500 / OPEN_HZ, e.indoor), t, tc);
  const g = amb.graph;
  if (!g) return;
  g.rainGain.gain.setTargetAtTime(e.rain, t, tc);
  g.windGain.gain.setTargetAtTime(0.5 * (1 - e.rain), t, tc);
  g.roofGain.gain.setTargetAtTime(roofLevel(e), t, tc);
  g.dayGain.gain.setTargetAtTime(scene === 'day' ? 1 : 0, t, tc);
  g.birds.gain.setTargetAtTime(1 - 0.8 * e.rain, t, tc);
}

function startAmbienceNow() {
  if (!ready() || amb.graph) return;
  const t = ctx.currentTime;
  const e = effEnv();
  const all = [];
  const srcs = [];
  const G = (v, dest) => { const g = ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); all.push(g); return g; };
  const out = G(0.0001, nodes.ambience);
  const rainGain = G(e.rain, out);
  const gust = G(0.7, rainGain);
  const windGain = G(0.5 * (1 - e.rain), out);
  const windGust = G(0.6, windGain);
  const roofGain = G(roofLevel(e), out);
  // day: birds and a distant yard murmur
  const dayGain = G(scene === 'day' ? 1 : 0, out);
  const birds = G(1 - 0.8 * e.rain, dayGain);
  const murmurLP = ctx.createBiquadFilter();
  murmurLP.type = 'lowpass'; murmurLP.frequency.value = 1400; murmurLP.Q.value = 0.5;
  all.push(murmurLP);
  const murmur = G(0.5, murmurLP);
  murmurLP.connect(G(0.6, dayGain));
  const layer = (type, f, q, v, rate, p, dest) => {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    s.playbackRate.value = rate;
    const fl = ctx.createBiquadFilter();
    fl.type = type;
    fl.frequency.value = f;
    fl.Q.value = q;
    const g = G(v);
    s.connect(fl).connect(g);
    let tail = g;
    if (p !== 0 && typeof ctx.createStereoPanner === 'function') {
      const pn = ctx.createStereoPanner();
      pn.pan.value = p;
      g.connect(pn);
      tail = pn;
      all.push(pn);
    }
    tail.connect(dest);
    s.start(t, Math.random() * (noiseBuf.duration - 0.1));
    srcs.push(s);
    all.push(s, fl);
  };
  layer('bandpass', 2400, 0.4, 0.45, 1.0, -0.6, gust);   // rain hiss, left
  layer('bandpass', 2900, 0.4, 0.45, 0.97, 0.6, gust);   // rain hiss, right
  layer('lowpass', 320, 0.7, 0.6, 0.93, 0, gust);        // rumble on roofs
  layer('bandpass', 420, 0.5, 0.5, 0.6, 0, windGust);    // night wind
  layer('bandpass', 190, 0.9, 0.5, 0.8, 0, roofGain);    // drumming on the roof overhead
  layer('bandpass', 450, 2, 0.5, 0.9, -0.3, murmur);     // yard murmur: two voice-band layers,
  layer('bandpass', 1100, 3, 0.35, 1.1, 0.3, murmur);    // syllable-modulated below
  for (const [f, dep] of [[3.3, 0.25], [4.7, 0.2], [0.21, 0.15]]) {
    const lfo = ctx.createOscillator(); lfo.frequency.value = f;
    lfo.connect(G(dep, murmur.gain));
    lfo.start(t);
    srcs.push(lfo); all.push(lfo);
  }
  out.gain.setTargetAtTime(1, t, 1.2);
  amb.graph = { out, rainGain, gust, windGain, windGust, roofGain, dayGain, birds, srcs, all };
  amb.nextBird = t + rand(0.5, 2);
  amb.nextGust = t + 1;
  amb.nextDrip = t + rand(0.5, 2);
  amb.nextPatter = t + 0.2;
  ensureTimer();
}

function scheduleAmbience(now) {
  const g = amb.graph;
  if (!g) return;
  const e = effEnv();
  if (amb.nextGust < now) amb.nextGust = now + 0.1;
  while (amb.nextGust < now + AMB_AHEAD) {
    g.gust.gain.setTargetAtTime(rand(0.45, 1.0), amb.nextGust, rand(0.8, 2));
    g.windGust.gain.setTargetAtTime(rand(0.25, 1.0), amb.nextGust, rand(1.5, 3));
    amb.nextGust += rand(2.5, 6);
  }
  if (amb.nextDrip < now) amb.nextDrip = now + 0.1;
  while (amb.nextDrip < now + AMB_AHEAD) {
    retire(drip(ctx, g.out, noiseBuf, amb.nextDrip, rand(0.5, 1)));
    amb.nextDrip += rand(0.7, 3.5) * (1 + 3 * (1 - e.rain)); // rare drips when dry
  }
  if (scene === 'day') {
    if (amb.nextBird < now) amb.nextBird = now + 0.1;
    while (amb.nextBird < now + AMB_AHEAD) {
      retire(birdCall(ctx, g.birds, noiseBuf, amb.nextBird, rand(0.5, 1)));
      amb.nextBird += rand(1.2, 4.5);
    }
  }
  if (roofLevel(e) < 0.02) { amb.nextPatter = now + 0.2; return; }
  if (amb.nextPatter < now) amb.nextPatter = now + 0.05;
  while (amb.nextPatter < now + AMB_AHEAD) {
    const k = makeKit(ctx, g.roofGain, noiseBuf, amb.nextPatter);
    burst(k, { type: 'lowpass', f: rand(350, 600), d: rand(0.015, 0.03), peak: rand(0.08, 0.25) });
    retire(k);
    amb.nextPatter += rand(0.06, 0.25);
  }
}

function stopAmbienceNow() {
  if (!ready() || !amb.graph) return;
  const g = amb.graph;
  amb.graph = null;
  const t = ctx.currentTime;
  g.out.gain.cancelScheduledValues(t);
  g.out.gain.setTargetAtTime(0, t, 0.4);
  ensureTimer();
  setTimeout(() => teardownGraph(g), 2500)?.unref?.();
}

// ---- siren (Watcher's Alarm) ------------------------------------------------------------
// A slow wail (triangle LFO on pitch, ~6 s rise and fall) with a distant echo, on sfx.

const siren = { on: false, graph: null };
const SIREN_DUCK = 0.6;

function startSirenNow() {
  if (!ready() || siren.graph) return;
  const t = ctx.currentTime;
  const all = [];
  const G = (v, dest) => { const g = ctx.createGain(); g.gain.value = v; if (dest) g.connect(dest); all.push(g); return g; };
  const out = G(0.0001, nodes.sfx);
  const voice = G(0.09, out);
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 1700; lp.Q.value = 1;
  lp.connect(voice); all.push(lp);
  const o1 = ctx.createOscillator(); o1.type = 'sawtooth'; o1.frequency.value = 560;
  const o2 = ctx.createOscillator(); o2.type = 'square'; o2.frequency.value = 563;
  const o2g = G(0.35, lp);
  o1.connect(lp); o2.connect(o2g);
  const lfo = ctx.createOscillator(); lfo.type = 'triangle'; lfo.frequency.value = 0.16;
  const depth = G(230);
  lfo.connect(depth);
  depth.connect(o1.frequency); depth.connect(o2.frequency);
  // distant echo off the outer wall
  const dl = ctx.createDelay(1.5); dl.delayTime.value = 0.42;
  const fb = G(0.35);
  const fbLp = ctx.createBiquadFilter(); fbLp.type = 'lowpass'; fbLp.frequency.value = 1100;
  const wet = G(0.5, out);
  voice.connect(dl); dl.connect(fbLp).connect(fb).connect(dl); dl.connect(wet);
  all.push(o1, o2, lfo, dl, fbLp);
  const srcs = [o1, o2, lfo];
  for (const s of srcs) s.start(t);
  out.gain.setTargetAtTime(1, t, 0.25);
  nodes.musicDuck.gain.setTargetAtTime(SIREN_DUCK, t, 0.4);
  siren.graph = { out, srcs, all };
}

function stopSirenNow() {
  if (!ready() || !siren.graph) return;
  const g = siren.graph;
  siren.graph = null;
  nodes.musicDuck.gain.setTargetAtTime(1, ctx.currentTime, 0.8);
  fadeOutGraph(g, 0.5, 3000);
}

function playRecipe(name, opts) {
  if (!ready() || settings.muted) return false;
  const recipe = RECIPES[name];
  if (!recipe || activeVoices >= MAX_VOICES) return false;
  try {
    const o = opts || {};
    const intensity = num01(o.intensity, 1);
    const pan = Number.isFinite(o.pan) ? Math.max(-1, Math.min(1, o.pan)) : 0;
    const muffle = num01(o.muffle, 0);
    const selfDistance = DISTANCE_AWARE.has(name);
    const distance = num01(o.distance, selfDistance ? 0.4 : 0);
    const falloff = selfDistance ? 0 : distance;
    const t = ctx.currentTime + 0.005;
    const out = ctx.createGain();
    out.gain.value = (0.2 + 0.8 * intensity) * (1 - 0.6 * muffle) * (1 - 0.75 * falloff);
    const chain = [out];
    if (muffle > 0 || falloff > 0) {
      const lp = ctx.createBiquadFilter();
      lp.type = 'lowpass';
      lp.frequency.value = 16000 * Math.pow(450 / 16000, muffle) * Math.pow(0.55, falloff);
      lp.Q.value = 0.5;
      chain.push(lp);
    }
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const p = ctx.createStereoPanner();
      p.pan.value = pan;
      chain.push(p);
    }
    for (let i = 0; i < chain.length - 1; i++) chain[i].connect(chain[i + 1]);
    chain[chain.length - 1].connect(nodes[RECIPE_BUS[name] || 'sfx']);
    const k = makeKit(ctx, out, noiseBuf, t);
    k.nodes.push(...chain);
    recipe(k, { surface: typeof o.surface === 'string' ? o.surface : 'concrete', intensity, muffle, distance });
    activeVoices++;
    retire(k, 0.15, () => { activeVoices--; });
    return true;
  } catch (e) {
    if (typeof console !== 'undefined') console.warn('[audio] play', name, e);
    return false;
  }
}

// ---- public API -----------------------------------------------------------------------

export const audio = {
  /** Create or resume the AudioContext. Call from a user gesture. Returns true if audio is available. */
  unlock() {
    try {
      if (!ctx && !build()) return false;
      if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
        const p = ctx.resume();
        if (p && typeof p.catch === 'function') p.catch(() => {});
      }
      // Old iOS needs a sound started inside the gesture.
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      s.connect(ctx.destination);
      s.start(0);
      if (music.on) startMusicNow();
      if (amb.on) startAmbienceNow();
      if (siren.on) startSirenNow();
      applyEnv(0.01);
      applyIntensity();
      applyDread();
      return true;
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[audio] unlock failed', e);
      return false;
    }
  },

  /** True once an AudioContext exists. */
  isUnlocked() { return ready(); },

  /** The available one-shot names. */
  names() { return [...RECIPE_NAMES]; },

  setVolume(bus, v) {
    if (!BUSES.includes(bus)) return;
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    settings[bus] = clamp01(n);
    save();
    applyGain(bus);
  },

  getVolume(bus) { return BUSES.includes(bus) ? settings[bus] : 0; },

  setMuted(m) {
    settings.muted = !!m;
    save();
    applyGain('master');
  },

  isMuted() { return settings.muted; },

  /**
   * Fire a one-shot. opts:
   *   surface   step surface ('concrete', 'grate', ...)
   *   pan       -1..1
   *   intensity 0..1, default 1
   *   muffle    0..1, walls between listener and source: lowpass 16 kHz -> 450 Hz, gain x (1 - 0.6 muffle)
   *   distance  0..1, extra falloff and a little more lowpass ('thunder' reads it itself)
   * Unknown names and calls before unlock are silent no-ops.
   */
  play(name, opts = {}) {
    playRecipe(name, opts);
  },

  /**
   * Thunder after a lightning flash. opts: { distance 0..1 (default 0.4), muffle 0..1, pan }.
   * Plays on the ambience bus, so indoor already muffles it. Returns the flash-to-crack
   * delay in seconds, or 0 if nothing played (before unlock, muted).
   */
  thunder(opts = {}) {
    const o = opts || {};
    const distance = num01(o.distance, 0.4);
    return playRecipe('thunder', { ...o, distance }) ? thunderDelay(distance) : 0;
  },

  /**
   * 'menu' keeps the menu score and outdoor rain; 'game' crossfades (~3 s) to the in-game score;
   * 'day' to a warmer, slower variant with birds and a yard murmur (ambience).
   */
  setScene(s) {
    if (!['menu', 'game', 'day'].includes(s) || s === scene) return;
    scene = s;
    if (!ready()) return;
    if (music.graph) swapScore();
    applyEnv(1.0);
  },

  getScene() { return scene; },

  /** Game-score tension 0..1 (smoothed): ~0 drone, 0.35 ticks and pulse, 0.6 tremolo strings, 0.85 alarm. */
  setIntensity(v) {
    const n = Number(v);
    if (!Number.isFinite(n)) return;
    music.intensity = clamp01(n);
    if (ready()) applyIntensity();
  },

  getIntensity() { return music.intensity; },

  /** Weather and walls for the game scene, smoothed ~2 s. { rain: 0..1, indoor: 0..1 }; omitted keys keep their value. */
  setEnvironment(e = {}) {
    if (!e || typeof e !== 'object') return;
    envState.rain = num01(Number(e.rain), envState.rain);
    envState.indoor = num01(Number(e.indoor), envState.indoor);
    applyEnv(0.7);
  },

  getEnvironment() { return { ...envState }; },

  /** Heartbeat by dread 0..5: silent at 0-1, slow at 2, faster and louder up to 5. */
  setDread(level) {
    const n = Number(level);
    const l = Number.isFinite(n) ? Math.max(0, Math.min(5, Math.round(n))) : 0;
    if (l === heart.level) return;
    heart.level = l;
    applyDread();
  },

  getDread() { return heart.level; },

  startMusic() {
    music.on = true;
    startMusicNow();
  },

  stopMusic() {
    music.on = false;
    stopMusicNow();
  },

  /** 'menu' | 'prisoners' | 'watcher' | 'tense'. Unknown moods are ignored. */
  setMusicMood(mood) {
    if (!MOODS[mood] || mood === music.mood) return;
    music.mood = mood;
    if (ready()) applyMood();
  },

  getMusicMood() { return music.mood; },

  /** Looping prison siren while the Watcher's Alarm runs; ducks music ~40%. Idempotent. */
  startSiren() {
    siren.on = true;
    startSirenNow();
  },

  stopSiren() {
    siren.on = false;
    stopSirenNow();
  },

  isSirenOn() { return siren.on; },

  startAmbience() {
    amb.on = true;
    startAmbienceNow();
  },

  stopAmbience() {
    amb.on = false;
    stopAmbienceNow();
  },
};

export default audio;
