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
// Hidden information: this module takes only sound names and options. It never reads
// game state; callers decide what each viewer may hear (src/core/view.js).

import { RECIPES, RECIPE_NAMES, makeKit, makeNoiseBuffer, heartbeat, drip, mtof, rand, pick, env, swell } from './sfx.js';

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
  const mk = (b) => { const g = ctx.createGain(); g.gain.value = busGain(settings[b]); g.connect(master); return g; };
  nodes = { comp, master, sfx: mk('sfx'), music: mk('music'), ambience: mk('ambience') };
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
    if (music.on) scheduleMusic(now);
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

const music = { on: false, mood: 'menu', next: 0, chord: 'i', graph: null };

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
  return { out, pad, lfo, lfoDepth, bells, dl, fb, fbLp };
}

function applyMood() {
  if (!music.graph) return;
  const m = MOODS[music.mood];
  const t = ctx.currentTime;
  music.graph.pad.frequency.setTargetAtTime(m.cutoff, t, 1.5);
  music.graph.lfoDepth.gain.setTargetAtTime(m.lfo, t, 1.5);
}

function scheduleMusic(now) {
  if (music.next < now) music.next = now + 0.1;
  while (music.next < now + MUSIC_AHEAD) {
    scheduleBar(music.next);
    music.next += MOODS[music.mood].bar;
  }
}

function scheduleBar(t) {
  const g = music.graph;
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

function startMusicNow() {
  if (!ready() || music.graph) return;
  music.graph = buildMusicGraph();
  music.next = ctx.currentTime + 0.1;
  music.chord = 'i';
  ensureTimer();
}

function stopMusicNow() {
  if (!ready() || !music.graph) return;
  const g = music.graph;
  music.graph = null;
  const t = ctx.currentTime;
  g.out.gain.cancelScheduledValues(t);
  g.out.gain.setTargetAtTime(0, t, 0.4);
  ensureTimer();
  setTimeout(() => {
    try { g.lfo.stop(); } catch { /* ignore */ }
    for (const n of Object.values(g)) { try { n.disconnect(); } catch { /* ignore */ } }
  }, 2500)?.unref?.();
}

// ---- ambience -------------------------------------------------------------------------

const amb = { on: false, graph: null, nextGust: 0, nextDrip: 0 };

function startAmbienceNow() {
  if (!ready() || amb.graph) return;
  const t = ctx.currentTime;
  const out = ctx.createGain();
  out.gain.value = 0.0001;
  out.connect(nodes.ambience);
  const gust = ctx.createGain();
  gust.gain.value = 0.7;
  gust.connect(out);
  const srcs = [];
  const layer = (type, f, q, v, rate, p) => {
    const s = ctx.createBufferSource();
    s.buffer = noiseBuf;
    s.loop = true;
    s.playbackRate.value = rate;
    const fl = ctx.createBiquadFilter();
    fl.type = type;
    fl.frequency.value = f;
    fl.Q.value = q;
    const g = ctx.createGain();
    g.gain.value = v;
    s.connect(fl).connect(g);
    let tail = g;
    if (typeof ctx.createStereoPanner === 'function') {
      const pn = ctx.createStereoPanner();
      pn.pan.value = p;
      g.connect(pn);
      tail = pn;
      srcs.push(pn);
    }
    tail.connect(gust);
    s.start(t, Math.random() * (noiseBuf.duration - 0.1));
    srcs.push(s, fl, g);
    return s;
  };
  layer('bandpass', 2400, 0.4, 0.45, 1.0, -0.6);   // rain hiss, left
  layer('bandpass', 2900, 0.4, 0.45, 0.97, 0.6);   // rain hiss, right
  layer('lowpass', 320, 0.7, 0.6, 0.93, 0);        // rumble on roofs
  out.gain.setTargetAtTime(1, t, 1.2);
  amb.graph = { out, gust, srcs };
  amb.nextGust = t + 1;
  amb.nextDrip = t + rand(0.5, 2);
  ensureTimer();
}

function scheduleAmbience(now) {
  const g = amb.graph;
  if (!g) return;
  if (amb.nextGust < now) amb.nextGust = now + 0.1;
  while (amb.nextGust < now + AMB_AHEAD) {
    g.gust.gain.setTargetAtTime(rand(0.45, 1.0), amb.nextGust, rand(0.8, 2));
    amb.nextGust += rand(2.5, 6);
  }
  if (amb.nextDrip < now) amb.nextDrip = now + 0.1;
  while (amb.nextDrip < now + AMB_AHEAD) {
    retire(drip(ctx, g.out, noiseBuf, amb.nextDrip, rand(0.5, 1)));
    amb.nextDrip += rand(0.7, 3.5);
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
  setTimeout(() => {
    for (const n of g.srcs) {
      try { if (typeof n.stop === 'function') n.stop(); } catch { /* ignore */ }
      try { n.disconnect(); } catch { /* ignore */ }
    }
    try { g.gust.disconnect(); g.out.disconnect(); } catch { /* ignore */ }
  }, 2500)?.unref?.();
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
   * Fire a one-shot. opts: { surface, pan: -1..1, intensity: 0..1 (default 1) }.
   * Unknown names and calls before unlock are silent no-ops.
   */
  play(name, opts = {}) {
    if (!ready() || settings.muted) return;
    const recipe = RECIPES[name];
    if (!recipe || activeVoices >= MAX_VOICES) return;
    try {
      const o = opts || {};
      const intensity = Number.isFinite(o.intensity) ? clamp01(o.intensity) : 1;
      const pan = Number.isFinite(o.pan) ? Math.max(-1, Math.min(1, o.pan)) : 0;
      const t = ctx.currentTime + 0.005;
      const out = ctx.createGain();
      out.gain.value = 0.2 + 0.8 * intensity;
      let head = out;
      if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
        const p = ctx.createStereoPanner();
        p.pan.value = pan;
        out.connect(p);
        p.connect(nodes.sfx);
        head = p;
      } else {
        out.connect(nodes.sfx);
      }
      const k = makeKit(ctx, out, noiseBuf, t);
      k.nodes.push(out);
      if (head !== out) k.nodes.push(head);
      recipe(k, { surface: typeof o.surface === 'string' ? o.surface : 'concrete', intensity });
      activeVoices++;
      retire(k, 0.15, () => { activeVoices--; });
    } catch (e) {
      if (typeof console !== 'undefined') console.warn('[audio] play', name, e);
    }
  },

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
