// OPTICON sound recipes. Every sound is synthesised with WebAudio: no files, no URLs.
//
// A recipe is a function (k, o) => void. `k` is a per-play kit (see makeKit) that creates
// nodes on k.ctx, registers them for automatic disconnection, and tracks when the sound ends.
// Recipes connect their final nodes to k.out. `o` holds normalised options:
//   { surface: string, intensity: 0..1 }   (pan is applied by the engine on k.out)
//
// This module touches no browser globals at import time, so Node can import it.
// Audio is cosmetic, so Math.random is fine here (the determinism rule covers src/core only).

const rand = (a, b) => a + Math.random() * (b - a);
const vary = (x, amt = 0.08) => x * (1 + (Math.random() * 2 - 1) * amt);
const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];
export const mtof = (m) => 440 * Math.pow(2, (m - 69) / 12);
const FLOOR = 0.0001;

/** A few seconds of shared white noise. Built once per AudioContext by the engine. */
export function makeNoiseBuffer(ctx, seconds = 3) {
  const len = Math.max(1, Math.floor(ctx.sampleRate * seconds));
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  return buf;
}

/** Attack-decay envelope on an AudioParam, exponential both ways. */
export function env(param, t, attack, peak, decay) {
  const p = Math.max(peak, FLOOR * 2);
  param.setValueAtTime(FLOOR, t);
  param.exponentialRampToValueAtTime(p, t + Math.max(attack, 0.001));
  param.exponentialRampToValueAtTime(FLOOR, t + Math.max(attack, 0.001) + Math.max(decay, 0.005));
}

/** Attack-hold-release envelope (linear attack, exponential release). */
export function swell(param, t, attack, peak, hold, release) {
  const p = Math.max(peak, FLOOR * 2);
  param.setValueAtTime(FLOOR, t);
  param.linearRampToValueAtTime(p, t + attack);
  param.setValueAtTime(p, t + attack + hold);
  param.exponentialRampToValueAtTime(FLOOR, t + attack + hold + release);
}

/** Exponential glide of an AudioParam from `a` to `b`. */
export function glide(param, t, a, b, dur) {
  param.setValueAtTime(Math.max(a, 0.01), t);
  param.exponentialRampToValueAtTime(Math.max(b, 0.01), t + Math.max(dur, 0.001));
}

/**
 * Per-play kit. Every node made through it is remembered in k.nodes so the engine can
 * disconnect them once k.end has passed. Sources are started and stopped here.
 */
export function makeKit(ctx, out, noiseBuf, t) {
  const nodes = [];
  const reg = (n) => { nodes.push(n); return n; };
  let end = t;
  const k = {
    ctx, out, t, nodes, buf: noiseBuf,
    get end() { return end; },
    /** Keep the voice alive until at least time `when` (for delay tails). */
    hold(when) { end = Math.max(end, when); },
    osc(type, freq, start = t, dur = 0.2) {
      const o = reg(ctx.createOscillator());
      o.type = type;
      o.frequency.setValueAtTime(freq, start);
      o.start(start);
      o.stop(start + dur);
      end = Math.max(end, start + dur);
      return o;
    },
    noise(start = t, dur = 0.2, rate = 1) {
      const s = reg(ctx.createBufferSource());
      s.buffer = noiseBuf;
      s.loop = true;
      s.playbackRate.setValueAtTime(rate, start);
      s.start(start, Math.random() * Math.max(0, noiseBuf.duration - 0.05));
      s.stop(start + dur);
      end = Math.max(end, start + dur);
      return s;
    },
    gain(v = 0) {
      const g = reg(ctx.createGain());
      g.gain.value = v;
      return g;
    },
    filter(type, freq, q = 1) {
      const f = reg(ctx.createBiquadFilter());
      f.type = type;
      f.frequency.value = freq;
      f.Q.value = q;
      return f;
    },
    delay(time, max = 1) {
      const d = reg(ctx.createDelay(max));
      d.delayTime.value = time;
      return d;
    },
    pan(p) {
      if (typeof ctx.createStereoPanner !== 'function') return k.gain(1);
      const s = reg(ctx.createStereoPanner());
      s.pan.value = Math.max(-1, Math.min(1, p));
      return s;
    },
  };
  return k;
}

// ---- building blocks -------------------------------------------------------------

/** One enveloped oscillator, optionally gliding to f2. */
function tone(k, { type = 'sine', f, f2, t = k.t, a = 0.005, peak = 0.3, d = 0.2, dest = k.out, glideDur }) {
  const o = k.osc(type, f, t, a + d + 0.02);
  if (f2) glide(o.frequency, t, f, f2, glideDur ?? a + d);
  const g = k.gain();
  env(g.gain, t, a, peak, d);
  o.connect(g).connect(dest);
  return { o, g };
}

/** One enveloped burst of filtered noise, optionally sweeping the filter to f2. */
function burst(k, { t = k.t, a = 0.002, d = 0.05, peak = 0.3, type = 'bandpass', f = 1000, q = 1, f2, rate = 1, dest = k.out }) {
  const s = k.noise(t, a + d + 0.02, rate);
  const fl = k.filter(type, f, q);
  if (f2) glide(fl.frequency, t, f, f2, a + d);
  const g = k.gain();
  env(g.gain, t, a, peak, d);
  s.connect(fl).connect(g).connect(dest);
  return { s, fl, g };
}

/** Inharmonic metallic ring: a few sines at non-integer ratios. */
function ring(k, { t = k.t, f, ratios = [1, 2.76, 5.4], peak = 0.2, d = 0.4, type = 'sine', dest = k.out }) {
  ratios.forEach((r, i) => tone(k, { type, f: f * r, t, a: 0.002, peak: peak / (1 + i * 0.8), d: d / (1 + i * 0.5), dest }));
}

/** Soft bell: a sine plus a quieter inharmonic partial. */
function bell(k, { t = k.t, f, peak = 0.2, d = 1.2, dest = k.out }) {
  tone(k, { f, t, a: 0.004, peak, d, dest });
  tone(k, { f: f * 2.76, t, a: 0.002, peak: peak * 0.25, d: d * 0.35, dest });
}

// ---- recipes ---------------------------------------------------------------------

const STEPS = {
  concrete(k) {
    burst(k, { f: vary(900), q: 1.2, d: 0.05, peak: 0.28 });
    tone(k, { f: vary(130), f2: 70, d: 0.05, peak: 0.22 });
  },
  grate(k) {
    burst(k, { type: 'highpass', f: 3000, d: 0.02, peak: 0.25 });
    ring(k, { f: vary(523, 0.05), ratios: [1, 2.76, 5.4], peak: 0.16, d: 0.38, type: 'triangle' });
  },
  gravel(k) {
    const n = 4 + Math.floor(Math.random() * 3);
    for (let i = 0; i < n; i++) {
      burst(k, { t: k.t + rand(0, 0.09), f: vary(2600, 0.3), q: 0.9, d: rand(0.015, 0.035), peak: rand(0.2, 0.4) });
    }
  },
  puddle(k) {
    burst(k, { type: 'lowpass', f: 1200, d: 0.1, peak: 0.25 });
    burst(k, { t: k.t + 0.01, type: 'highpass', f: 4000, d: 0.16, peak: 0.12 });
    tone(k, { t: k.t + 0.02, f: vary(320), f2: 950, d: 0.07, peak: 0.1 });
  },
  glass(k) {
    for (let i = 0; i < 3; i++) burst(k, { t: k.t + i * rand(0.012, 0.03), type: 'highpass', f: 3500, d: 0.03, peak: 0.22 });
    for (let i = 0; i < 3; i++) tone(k, { t: k.t + rand(0.01, 0.12), f: rand(2500, 5200), d: rand(0.08, 0.2), peak: 0.05 });
  },
  cloth(k) {
    burst(k, { type: 'lowpass', f: vary(500), q: 0.7, a: 0.01, d: 0.08, peak: 0.45 });
  },
  metal(k) {
    burst(k, { f: 2000, q: 2, d: 0.02, peak: 0.25 });
    ring(k, { f: vary(310, 0.05), ratios: [1, 1.51, 2.37], peak: 0.18, d: 0.25, type: 'triangle' });
  },
};

function step(k, o) {
  (STEPS[o.surface] || STEPS.concrete)(k, o);
}

function doorCreak(k) {
  const t = k.t, dur = rand(0.8, 1.1);
  // FM: a slow "stick-slip" modulator wobbles a resonant carrier.
  const car = k.osc('triangle', vary(420, 0.1), t, dur);
  const mod = k.osc('square', 18, t, dur);
  glide(mod.frequency, t, rand(14, 20), rand(38, 52), dur);
  const depth = k.gain(rand(120, 180));
  mod.connect(depth).connect(car.frequency);
  const bp = k.filter('bandpass', 900, 3);
  const g = k.gain();
  swell(g.gain, t, 0.06, 0.5, dur - 0.3, 0.22);
  car.connect(bp).connect(g).connect(k.out);
}

function doorBars(k) {
  burst(k, { f: 1200, q: 1.5, d: 0.05, peak: 0.4 });
  ring(k, { f: vary(140, 0.04), ratios: [1, 1.51, 2.69], peak: 0.3, d: 0.65, type: 'triangle' });
  const t2 = k.t + rand(0.1, 0.14);
  burst(k, { t: t2, f: 1500, q: 2, d: 0.03, peak: 0.18 });
  ring(k, { t: t2, f: 377, ratios: [1, 1.71], peak: 0.1, d: 0.3, type: 'triangle' });
}

function lockPick(k) {
  const n = 3 + Math.floor(Math.random() * 3);
  let t = k.t;
  for (let i = 0; i < n; i++) {
    burst(k, { t, type: 'highpass', f: 4000, d: 0.008, peak: 0.2 });
    tone(k, { t, f: rand(2600, 3400), d: 0.012, peak: 0.05 });
    t += rand(0.06, 0.14);
  }
}

function unlock(k) {
  burst(k, { type: 'highpass', f: 3800, d: 0.01, peak: 0.25 });
  const t2 = k.t + 0.09;
  burst(k, { t: t2, f: 700, q: 1.5, d: 0.05, peak: 0.35 });
  tone(k, { t: t2, f: 200, f2: 120, d: 0.07, peak: 0.3 });
}

function smash(k) {
  burst(k, { type: 'lowpass', f: 400, d: 0.12, peak: 0.7 });
  burst(k, { type: 'highpass', f: 1500, d: 0.35, peak: 0.55, f2: 3500 });
  for (let i = 0; i < 5; i++) {
    tone(k, { t: k.t + rand(0.0, 0.45), f: rand(2000, 6000), d: rand(0.05, 0.2), peak: rand(0.04, 0.1), type: 'triangle' });
  }
}

function pry(k) {
  const t = k.t, dur = 1.2;
  const o = k.osc('sawtooth', vary(90), t, dur);
  const vib = k.osc('sine', rand(5, 8), t, dur);
  const vd = k.gain(6);
  vib.connect(vd).connect(o.frequency);
  const bp = k.filter('bandpass', 600, 8);
  glide(bp.frequency, t, 600, 1400, dur * 0.9);
  const g = k.gain();
  swell(g.gain, t, 0.25, 0.7, dur - 0.45, 0.2);
  o.connect(bp).connect(g).connect(k.out);
  burst(k, { t: t + dur - 0.12, f: 1800, q: 4, d: 0.06, peak: 0.15 });
}

function lockdown(k) {
  burst(k, { type: 'lowpass', f: 800, d: 0.2, peak: 0.8 });
  tone(k, { f: 82, f2: 41, d: 1.5, peak: 0.55 });
  const base = vary(82, 0.02);
  [1, 1.6, 2.4, 3.21, 4.26].forEach((r, i) => {
    tone(k, { type: 'triangle', f: base * r, a: 0.003, peak: 0.22 / (1 + i * 0.6), d: 3.6 - i * 0.5 });
  });
}

/** Searchlight power-up and sweep. Feint uses this exact function. */
function gaze(k) {
  const t = k.t;
  const o = k.osc('sawtooth', 40, t, 1.6);
  glide(o.frequency, t, 40, 120, 0.6);
  const lp = k.filter('lowpass', 200, 4);
  glide(lp.frequency, t, 200, 1800, 0.7);
  const g = k.gain();
  swell(g.gain, t, 0.35, 0.16, 0.6, 0.6);
  o.connect(lp).connect(g).connect(k.out);
  tone(k, { f: 120, t, a: 0.4, peak: 0.12, d: 1.1 });
  tone(k, { f: 240, t, a: 0.4, peak: 0.05, d: 0.9 });
  // the beam sweeping through rain
  const s = k.noise(t + 0.3, 1.2);
  const bp = k.filter('bandpass', 500, 3);
  bp.frequency.setValueAtTime(500, t + 0.3);
  bp.frequency.exponentialRampToValueAtTime(3000, t + 0.85);
  bp.frequency.exponentialRampToValueAtTime(800, t + 1.45);
  const sg = k.gain();
  swell(sg.gain, t + 0.3, 0.4, 0.18, 0.2, 0.55);
  s.connect(bp).connect(sg).connect(k.out);
}

function voice(k) {
  const t = k.t;
  // two-tone chime
  bell(k, { t, f: 784, peak: 0.18, d: 0.6 });
  bell(k, { t: t + 0.35, f: 523.25, peak: 0.18, d: 0.8 });
  // the PA voice: buzzy band-limited saw through formant-ish bandpasses
  const t0 = t + 0.95, dur = 1.5;
  const src = k.osc('sawtooth', vary(110, 0.05), t0, dur);
  const jit = k.osc('sine', 3.1, t0, dur);
  const jd = k.gain(9);
  jit.connect(jd).connect(src.frequency);
  const lp = k.filter('lowpass', 3000, 0.7);
  src.connect(lp);
  const mix = k.gain(1);
  [[700, 0.9], [1220, 0.6], [2600, 0.35]].forEach(([f, v]) => {
    const bp = k.filter('bandpass', vary(f, 0.06), 6);
    const fg = k.gain(v);
    lp.connect(bp).connect(fg).connect(mix);
  });
  // syllable cadence
  const amp = k.gain(0.5);
  const syl = k.osc('sine', rand(4.2, 5.4), t0, dur);
  const sd = k.gain(0.5);
  syl.connect(sd).connect(amp.gain);
  const g = k.gain();
  swell(g.gain, t0, 0.05, 0.5, dur - 0.3, 0.2);
  mix.connect(amp).connect(g).connect(k.out);
}

function echo(k) {
  const t = k.t;
  const d = k.delay(0.18, 0.5);
  const fb = k.gain(0.35);
  const lp = k.filter('lowpass', 2200, 0.7);
  d.connect(lp).connect(fb).connect(d);
  d.connect(k.out);
  const { g } = tone(k, { f: 1400, f2: 1250, a: 0.005, peak: 0.14, d: 0.6 });
  g.connect(d);
  k.hold(t + 2.0);
}

function floodlight(k) {
  const t = k.t;
  tone(k, { f: 90, f2: 45, d: 0.15, peak: 0.8 });
  burst(k, { type: 'lowpass', f: 600, d: 0.08, peak: 0.5 });
  const t1 = t + 0.08, dur = 1.0;
  const a = k.osc('sawtooth', 100, t1, dur);
  const b = k.osc('square', 200, t1, dur);
  const bp = k.filter('bandpass', 1800, 2);
  const g = k.gain();
  swell(g.gain, t1, 0.03, 0.08, dur - 0.35, 0.3);
  const fl = k.osc('square', rand(9, 14), t1, dur); // flicker
  const fd = k.gain(0.03);
  fl.connect(fd).connect(g.gain);
  a.connect(bp); b.connect(bp);
  bp.connect(g).connect(k.out);
}

function spotted(k) {
  const t = k.t;
  burst(k, { type: 'highpass', f: 2500, d: 0.15, peak: 0.35 });
  const lp = k.filter('lowpass', 4000, 3);
  glide(lp.frequency, t, 4000, 800, 0.7);
  const g = k.gain();
  env(g.gain, t, 0.008, 0.28, 0.75);
  [466.16, 493.88, 698.46].forEach((f) => k.osc('sawtooth', f, t, 0.8).connect(lp));
  lp.connect(g).connect(k.out);
  tone(k, { type: 'square', f: 1864, d: 0.12, peak: 0.06 });
}

function caught(k) {
  const t = k.t, dur = 1.4;
  const lp = k.filter('lowpass', 2500, 2);
  glide(lp.frequency, t, 2500, 300, dur);
  const g = k.gain();
  env(g.gain, t, 0.01, 0.26, dur);
  [220, 233.08].forEach((f) => {
    const o = k.osc('sawtooth', f, t, dur + 0.05);
    glide(o.frequency, t, f, f / 2, dur);
    o.connect(lp);
  });
  lp.connect(g).connect(k.out);
  tone(k, { f: 55, f2: 30, d: 1.3, peak: 0.45 });
  // chains
  for (let i = 0; i < 6; i++) {
    const tc = t + rand(0.2, 1.2);
    burst(k, { t: tc, f: rand(3000, 5000), q: 10, d: 0.04, peak: 0.25 });
    tone(k, { t: tc, type: 'triangle', f: rand(1800, 2600), d: 0.08, peak: 0.05 });
  }
}

function escape(k) {
  const t = k.t;
  [293.66, 369.99, 440, 587.33, 739.99].forEach((f, i) => {
    const last = i === 4;
    tone(k, { type: 'triangle', f, t: t + i * 0.12, a: 0.01, peak: 0.18, d: last ? 1.6 : 0.45 });
  });
  const lp = k.filter('lowpass', 900, 0.7);
  const g = k.gain();
  swell(g.gain, t, 0.6, 0.06, 0.6, 1.0);
  [146.83, 147.5].forEach((f) => k.osc('sawtooth', f, t, 2.3).connect(lp));
  lp.connect(g).connect(k.out);
}

function pickup(k) {
  tone(k, { f: 880, d: 0.15, peak: 0.16 });
  tone(k, { f: 1318.5, t: k.t + 0.06, d: 0.25, peak: 0.16 });
}

function drop(k) {
  tone(k, { type: 'triangle', f: 440, f2: 220, d: 0.25, peak: 0.2 });
}

function uiMove(k) { tone(k, { f: 1800, d: 0.02, peak: 0.08 }); }

function blip(k, f1, f2) {
  const lp = k.filter('lowpass', 3000, 0.7);
  lp.connect(k.out);
  tone(k, { type: 'square', f: f1, d: 0.06, peak: 0.07, dest: lp });
  tone(k, { type: 'square', f: f2, t: k.t + 0.06, d: 0.08, peak: 0.07, dest: lp });
}
function uiSelect(k) { blip(k, 660, 990); }
function uiBack(k) { blip(k, 520, 390); }

function uiError(k) {
  const lp = k.filter('lowpass', 600, 1);
  const g = k.gain();
  swell(g.gain, k.t, 0.01, 0.16, 0.18, 0.06);
  [110, 116].forEach((f) => k.osc('sawtooth', f, k.t, 0.26).connect(lp));
  lp.connect(g).connect(k.out);
}

function turnStart(k) { bell(k, { f: 659.25, peak: 0.14, d: 1.2 }); }

function passDevice(k) {
  const t = k.t;
  const lp = k.filter('lowpass', 300, 1.5);
  lp.frequency.setValueAtTime(300, t);
  lp.frequency.exponentialRampToValueAtTime(900, t + 0.8);
  lp.frequency.exponentialRampToValueAtTime(300, t + 2.0);
  const g = k.gain();
  swell(g.gain, t, 0.8, 0.2, 0.1, 1.2);
  [55, 55.4].forEach((f) => k.osc('sawtooth', f, t, 2.2).connect(lp));
  k.osc('sine', 110, t, 2.2).connect(lp);
  lp.connect(g).connect(k.out);
}

function dawn(k) {
  const t = k.t;
  const lp = k.filter('lowpass', 800, 0.8);
  glide(lp.frequency, t, 800, 5000, 1.8);
  const g = k.gain();
  swell(g.gain, t, 1.5, 0.12, 0.6, 2.0);
  [293.66, 440, 587.33, 659.25, 739.99].forEach((f, i) => {
    k.osc(i % 2 ? 'triangle' : 'sawtooth', vary(f, 0.002), t, 4.2).connect(lp);
  });
  lp.connect(g).connect(k.out);
  bell(k, { t: t + 1.2, f: 1174.66, peak: 0.08, d: 2.0 });
}

function splashEye(k) {
  const t = k.t;
  const s = k.noise(t, 2.0);
  const lp = k.filter('lowpass', 200, 1.2);
  lp.frequency.setValueAtTime(200, t);
  lp.frequency.exponentialRampToValueAtTime(2000, t + 0.9);
  lp.frequency.exponentialRampToValueAtTime(300, t + 1.9);
  const ng = k.gain();
  swell(ng.gain, t, 0.8, 0.35, 0.2, 0.9);
  s.connect(lp).connect(ng).connect(k.out);
  const g = k.gain();
  swell(g.gain, t + 0.4, 0.8, 0.14, 0.6, 1.3);
  [55, 110, 164.81].forEach((f) => k.osc('sine', f, t + 0.4, 2.8).connect(g));
  g.connect(k.out);
}

function decoy(k) {
  let t = k.t, amp = 0.5, gap = 0.12;
  for (let i = 0; i < 5; i++) {
    burst(k, { t, f: rand(2000, 4000), q: 6, d: 0.03, peak: amp });
    tone(k, { t, f: rand(2500, 4200), d: 0.02, peak: amp * 0.2 });
    t += gap * rand(0.8, 1.1);
    gap *= 0.72;
    amp *= 0.7;
  }
}

/** Seconds from the lightning flash to the crack, for a thunder distance 0..1. */
export function thunderDelay(distance) {
  const d = Math.min(1, Math.max(0, Number.isFinite(distance) ? distance : 0.4));
  return 0.03 + d * 2.2;
}

/** Thunder: a crack whose delay and brightness depend on distance, then a long roll. */
function thunder(k, o) {
  const d = Math.min(1, Math.max(0, Number.isFinite(o.distance) ? o.distance : 0.4));
  const tc = k.t + thunderDelay(d);
  const loud = 1 - 0.65 * d;
  const bright = 9000 * Math.pow(0.12, d); // ~9 kHz close, ~1 kHz far
  // the crack: a few rapid bright bursts when close, one dull thump when far
  const cracks = d < 0.6 ? 3 + Math.floor((1 - d) * 3) : 1;
  let tt = tc;
  for (let i = 0; i < cracks; i++) {
    burst(k, { t: tt, type: 'lowpass', f: bright, q: 0.5, a: 0.002, d: rand(0.04, 0.12) + d * 0.25, peak: 1.0 * loud * (i ? 0.65 : 1) });
    tt += rand(0.015, 0.07);
  }
  // the roll: two layers of slowed noise under a lumpy linear envelope
  const dur = 3 + 2.6 * d + rand(0, 0.4);
  const lp = k.filter('lowpass', 500, 0.7);
  glide(lp.frequency, tc, 500 * (1 - 0.5 * d) + 120, 110, dur);
  const g = k.gain();
  const peak = 1.0 * loud;
  g.gain.setValueAtTime(0, tc);
  g.gain.linearRampToValueAtTime(peak, tc + 0.08 + d * 0.35);
  const lumps = 3 + Math.floor(Math.random() * 2);
  for (let j = 1; j <= lumps; j++) {
    g.gain.linearRampToValueAtTime(peak * rand(0.3, 0.95) * (1 - j / (lumps + 2)), tc + (dur * j) / (lumps + 1));
  }
  g.gain.linearRampToValueAtTime(0, tc + dur);
  k.noise(tc, dur + 0.05, 0.5).connect(lp);
  const sub = k.filter('lowpass', 70, 0.7);
  k.noise(tc, dur + 0.05, 0.25).connect(sub).connect(lp);
  lp.connect(g).connect(k.out);
}

/** Klaxon burst for the moment the Alarm is raised. */
function alarmStart(k) {
  const t = k.t;
  tone(k, { f: 70, f2: 40, d: 0.4, peak: 0.6 });
  const bp = k.filter('bandpass', 900, 0.9);
  bp.connect(k.out);
  for (let i = 0; i < 3; i++) {
    const tb = t + i * 0.45;
    const g = k.gain();
    swell(g.gain, tb, 0.02, 0.22, 0.3, 0.06);
    g.connect(bp);
    for (const f of [311.13, 440]) k.osc(i % 2 ? 'square' : 'sawtooth', f, tb, 0.4).connect(g);
  }
}

/** You were seen in the open and dragged back: hit, whoosh, cell-door slam (~1.5 s). */
function sentBackCore(k, soft) {
  const t = k.t;
  const v = soft ? 0.45 : 1;
  // the hit: a dissonant cluster closing down
  const lp = k.filter('lowpass', soft ? 2500 : 5000, 2);
  glide(lp.frequency, t, soft ? 2500 : 5000, 500, 0.5);
  const hg = k.gain();
  env(hg.gain, t, 0.004, 0.3 * v, 0.55);
  const cluster = soft ? [233.08, 349.23] : [233.08, 246.94, 349.23, 369.99];
  for (const f of cluster) k.osc('sawtooth', f, t, 0.6).connect(lp);
  lp.connect(hg).connect(k.out);
  if (!soft) burst(k, { type: 'highpass', f: 2500, d: 0.08, peak: 0.5 });
  tone(k, { f: 90, f2: 40, d: 0.35, peak: 0.5 * v });
  // the whoosh: being dragged away
  const tw = t + 0.15;
  const s = k.noise(tw, 0.75);
  const bp = k.filter('bandpass', 300, 1.5);
  bp.frequency.setValueAtTime(300, tw);
  bp.frequency.exponentialRampToValueAtTime(soft ? 1500 : 3000, tw + 0.35);
  bp.frequency.exponentialRampToValueAtTime(200, tw + 0.7);
  const wg = k.gain();
  swell(wg.gain, tw, 0.3, 0.3 * v, 0.05, 0.35);
  s.connect(bp).connect(wg).connect(k.out);
  // the slam
  const ts = t + 0.85;
  tone(k, { t: ts, f: 70, f2: 32, d: 0.55, peak: 0.85 * v });
  burst(k, { t: ts, type: 'lowpass', f: 900, d: 0.12, peak: 0.6 * v });
  ring(k, { t: ts, f: 110, ratios: [1, 1.51, 2.69, 3.9], peak: 0.25 * v, d: 0.65, type: 'triangle' });
}
function sentBack(k) { sentBackCore(k, false); }
function sentBackOther(k) { sentBackCore(k, true); }

/** You were spotted: a sharp intake, a stab, and a heartbeat thump that bends down. */
function spottedYou(k) {
  const t = k.t;
  // intake of breath
  const s = k.noise(t, 0.3);
  const bp = k.filter('bandpass', 800, 2);
  glide(bp.frequency, t, 800, 3500, 0.22);
  const ig = k.gain();
  swell(ig.gain, t, 0.18, 0.18, 0.02, 0.06);
  s.connect(bp).connect(ig).connect(k.out);
  // the stab
  const ts = t + 0.2;
  const lp = k.filter('lowpass', 6000, 3);
  glide(lp.frequency, ts, 6000, 900, 0.6);
  const sg = k.gain();
  env(sg.gain, ts, 0.003, 0.38, 0.7);
  for (const f of [466.16, 493.88, 739.99]) k.osc('sawtooth', f, ts, 0.75).connect(lp);
  lp.connect(sg).connect(k.out);
  burst(k, { t: ts, type: 'highpass', f: 3000, d: 0.1, peak: 0.45 });
  tone(k, { t: ts, type: 'square', f: 1864.66, d: 0.15, peak: 0.08 });
  // pitch-bent heartbeat: lub-dub sagging downward
  tone(k, { t: ts + 0.12, f: 85, f2: 30, a: 0.006, d: 0.3, peak: 0.9, glideDur: 0.28 });
  tone(k, { t: ts + 0.42, f: 70, f2: 26, a: 0.006, d: 0.3, peak: 0.65, glideDur: 0.28 });
}

/** The beam passes over you while you are hidden: low swelling hum, held breath. Subtle. */
function nearMiss(k) {
  const t = k.t;
  const lp = k.filter('lowpass', 250, 1);
  glide(lp.frequency, t, 250, 600, 1.0);
  const hg = k.gain();
  swell(hg.gain, t, 0.9, 0.07, 0.4, 1.0);
  k.osc('sawtooth', 55, t, 2.4).connect(lp);
  k.osc('sine', 110, t, 2.4).connect(lp);
  lp.connect(hg).connect(k.out);
  // held breath: a faint high ring in the ears, then a small exhale at the end
  const rg = k.gain();
  swell(rg.gain, t + 0.2, 0.8, 0.012, 0.5, 0.6);
  k.osc('sine', 1760, t + 0.2, 2.2).connect(rg).connect(k.out);
  burst(k, { t: t + 1.9, type: 'lowpass', f: 700, a: 0.08, d: 0.35, peak: 0.05 });
}

// ---- day and night ------------------------------------------------------------------

/** Soft rising swell with a distant bell. */
function sunrise(k) {
  const t = k.t;
  const lp = k.filter('lowpass', 400, 0.7);
  glide(lp.frequency, t, 400, 2500, 2.5);
  const g = k.gain();
  swell(g.gain, t, 1.5, 0.1, 1.0, 2.0);
  [130.81, 196, 261.63, 329.63].forEach((f, i) => k.osc(i % 2 ? 'triangle' : 'sawtooth', vary(f, 0.002), t, 4.6).connect(lp));
  lp.connect(g).connect(k.out);
  const far = k.filter('lowpass', 2500, 0.7);
  far.connect(k.out);
  bell(k, { t: t + 1.2, f: 523.25, peak: 0.07, d: 2.6, dest: far });
}

/** One heavy bell strike: church-bell partials (hum, prime, minor third, fifth, nominal). */
function bigBell(k, t, f, v) {
  burst(k, { t, f: f * 4, q: 2, d: 0.03, peak: 0.25 * v });
  [[0.5, 0.35, 4.2], [1, 0.3, 3.4], [1.19, 0.18, 2.6], [1.5, 0.1, 2.0], [2.0, 0.12, 1.6]].forEach(([r, a, d]) => {
    tone(k, { f: f * r, t, a: 0.003, peak: a * v, d });
  });
}

/** The prison bell tolls three times with a long decay. */
function sunsetBell(k) {
  for (let i = 0; i < 3; i++) bigBell(k, k.t + i * 1.6, 220, 1 - i * 0.1);
}

/** Short PA klaxon, then a two-tone chime. */
function headcount(k) {
  const t = k.t;
  const bp = k.filter('bandpass', 1000, 1);
  bp.connect(k.out);
  for (let i = 0; i < 2; i++) {
    const tb = t + i * 0.36;
    const g = k.gain();
    swell(g.gain, tb, 0.015, 0.2, 0.24, 0.05);
    g.connect(bp);
    for (const f of [233.08, 349.23]) k.osc('square', f, tb, 0.33).connect(g);
  }
  bell(k, { t: t + 0.85, f: 659.25, peak: 0.16, d: 0.6 });
  bell(k, { t: t + 1.2, f: 523.25, peak: 0.16, d: 0.9 });
}

/** Four heavy breaker clunks, each cutting part of the hum, then a deep door-lock slam. */
function lightsOut(k) {
  const t = k.t;
  // the building hum, stepped down by each breaker
  const hum = k.gain();
  hum.gain.setValueAtTime(0.0001, t);
  hum.gain.linearRampToValueAtTime(0.12, t + 0.05);
  const hlp = k.filter('lowpass', 420, 1);
  const h1 = k.osc('sawtooth', 60, t, 1.5);
  const h2 = k.osc('sine', 120, t, 1.5);
  h1.connect(hlp); h2.connect(hlp);
  hlp.connect(hum).connect(k.out);
  for (let i = 0; i < 4; i++) {
    const tc = t + 0.1 + i * 0.35;
    tone(k, { t: tc, f: 80, f2: 40, d: 0.22, peak: 0.7 });
    burst(k, { t: tc, type: 'lowpass', f: 500, d: 0.06, peak: 0.5 });
    burst(k, { t: tc, type: 'highpass', f: 3000, d: 0.01, peak: 0.15 });
    hum.gain.setValueAtTime(0.12 * (3 - i) / 4 + 0.0001, tc);
    h1.frequency.setValueAtTime(60 - i * 3, tc);
  }
  // the door-lock slam
  const ts = t + 0.1 + 4 * 0.35 + 0.2;
  tone(k, { t: ts, f: 60, f2: 28, d: 0.75, peak: 0.9 });
  burst(k, { t: ts, type: 'lowpass', f: 700, d: 0.15, peak: 0.6 });
  ring(k, { t: ts, f: 90, ratios: [1, 1.51, 2.69, 3.9], peak: 0.22, d: 0.8, type: 'triangle' });
  burst(k, { t: ts + 0.12, f: 1800, q: 3, d: 0.03, peak: 0.25 });
}

/** Metal grinding in a vent, about 0.8 s. */
function ventScrape(k) {
  const t = k.t, dur = 0.8;
  const s = k.noise(t, dur);
  const bp = k.filter('bandpass', vary(1800, 0.1), 9);
  const jit = k.osc('square', rand(11, 15), t, dur);
  const jd = k.gain(250);
  jit.connect(jd).connect(bp.frequency);
  s.connect(bp);
  const o = k.osc('sawtooth', vary(140), t, dur);
  const wob = k.osc('sine', rand(6, 9), t, dur);
  const wd = k.gain(25);
  wob.connect(wd).connect(o.frequency);
  const bp2 = k.filter('bandpass', 2200, 6);
  o.connect(bp2);
  const stutter = k.gain(0.6);
  const st = k.osc('square', rand(16, 22), t, dur);
  const sd = k.gain(0.4);
  st.connect(sd).connect(stutter.gain);
  bp.connect(stutter); bp2.connect(stutter);
  const g = k.gain();
  swell(g.gain, t, 0.06, 0.6, dur - 0.2, 0.12);
  stutter.connect(g).connect(k.out);
}

/** The hunt begins: a sharp two-tone alarm burst and a low drop. */
function missing(k) {
  const t = k.t;
  const bp = k.filter('bandpass', 1500, 1.2);
  bp.connect(k.out);
  for (let i = 0; i < 4; i++) {
    tone(k, { type: 'square', f: i % 2 ? 660 : 880, t: t + i * 0.12, a: 0.004, d: 0.1, peak: 0.22, dest: bp });
  }
  const td = t + 0.5;
  tone(k, { t: td, f: 110, f2: 35, d: 0.9, peak: 0.7, glideDur: 0.8 });
  const lp = k.filter('lowpass', 1200, 1.5);
  glide(lp.frequency, td, 1200, 200, 0.9);
  const g = k.gain();
  env(g.gain, td, 0.01, 0.18, 0.95);
  for (const f of [220, 233.08]) {
    const o = k.osc('sawtooth', f, td, 1.0);
    glide(o.frequency, td, f, f / 2, 0.9);
    o.connect(lp);
  }
  lp.connect(g).connect(k.out);
}

/** A soft paper rustle and a tiny chime. */
function parcel(k) {
  const n = 6 + Math.floor(Math.random() * 3);
  for (let i = 0; i < n; i++) {
    burst(k, { t: k.t + rand(0, 0.35), f: rand(3000, 6000), q: 0.7, a: 0.004, d: rand(0.02, 0.06), peak: rand(0.08, 0.2) });
  }
  tone(k, { t: k.t + 0.4, f: 1567.98, d: 0.35, peak: 0.1 });
  tone(k, { t: k.t + 0.46, f: 2349.32, d: 0.4, peak: 0.07 });
}

/** Rummaging thuds, then a metal locker bang. */
function shakedown(k) {
  const t = k.t;
  for (let i = 0; i < 5; i++) {
    const tt = t + rand(0, 0.85);
    burst(k, { t: tt, type: 'lowpass', f: 300, d: rand(0.05, 0.1), peak: rand(0.25, 0.45) });
    tone(k, { t: tt, f: rand(100, 140), f2: 70, d: 0.08, peak: 0.25 });
    if (Math.random() < 0.5) burst(k, { t: tt + 0.03, f: rand(1500, 3000), q: 4, d: 0.03, peak: 0.08 });
  }
  const tb = t + 1.0;
  burst(k, { t: tb, f: 1500, q: 1.2, d: 0.06, peak: 0.5 });
  tone(k, { t: tb, f: 90, f2: 50, d: 0.3, peak: 0.5 });
  ring(k, { t: tb, f: vary(180, 0.03), ratios: [1, 1.47, 2.09, 2.83], peak: 0.25, d: 0.8, type: 'triangle' });
}

/** One bird call: a few fast sine chirps. Used by the day ambience. */
export function birdCall(ctx, dest, noiseBuf, t, v = 1) {
  const k = makeKit(ctx, dest, noiseBuf, t);
  const p = k.pan(rand(-0.9, 0.9));
  p.connect(dest);
  const base = rand(2500, 4200);
  const n = 2 + Math.floor(Math.random() * 4);
  let tt = t;
  for (let i = 0; i < n; i++) {
    const f1 = base * rand(0.9, 1.1);
    tone(k, { t: tt, f: f1, f2: f1 * rand(1.15, 1.5), a: 0.004, d: rand(0.03, 0.07), peak: 0.05 * v, dest: p, glideDur: 0.04 });
    tt += rand(0.07, 0.14);
  }
  return k;
}

/** The recipe table. engine.play(name) looks names up here. */
export const RECIPES = Object.freeze({
  step,
  door_creak: doorCreak,
  door_bars: doorBars,
  lock_pick: lockPick,
  unlock,
  smash,
  pry,
  lockdown,
  gaze,
  // Prisoners must not be able to tell a bluff from a real cast by ear: same function.
  feint: gaze,
  voice,
  echo,
  floodlight,
  spotted,
  caught,
  escape,
  pickup,
  drop,
  ui_move: uiMove,
  ui_select: uiSelect,
  ui_back: uiBack,
  ui_error: uiError,
  turn_start: turnStart,
  pass_device: passDevice,
  dawn,
  splash_eye: splashEye,
  decoy,
  thunder,
  alarm_start: alarmStart,
  sent_back: sentBack,
  sent_back_other: sentBackOther,
  spotted_you: spottedYou,
  near_miss: nearMiss,
  sunrise,
  sunset_bell: sunsetBell,
  headcount,
  lights_out: lightsOut,
  vent_scrape: ventScrape,
  missing,
  parcel,
  shakedown,
});

/** Recipes that read opts.distance themselves (the engine skips its generic falloff). */
export const DISTANCE_AWARE = Object.freeze(new Set(['thunder']));
/** Recipes that play on a bus other than sfx. */
export const RECIPE_BUS = Object.freeze({ thunder: 'ambience' });

export const RECIPE_NAMES = Object.freeze(Object.keys(RECIPES));
export const SURFACES = Object.freeze(Object.keys(STEPS));

// ---- recurring voices used by the engine's scheduler --------------------------------

/** One heartbeat ("lub-dub") at time t, into dest, at loudness v. Returns the kit. */
export function heartbeat(ctx, dest, noiseBuf, t, v) {
  const k = makeKit(ctx, dest, noiseBuf, t);
  tone(k, { f: 62, f2: 38, t, a: 0.008, d: 0.18, peak: 0.9 * v, glideDur: 0.12 });
  burst(k, { t, type: 'lowpass', f: 150, d: 0.05, peak: 0.4 * v });
  tone(k, { f: 55, f2: 35, t: t + 0.17, a: 0.008, d: 0.16, peak: 0.6 * v, glideDur: 0.1 });
  return k;
}

/** A faint water drip at time t. */
export function drip(ctx, dest, noiseBuf, t, v = 1) {
  const k = makeKit(ctx, dest, noiseBuf, t);
  const p = k.pan(rand(-0.8, 0.8));
  p.connect(dest);
  const f = rand(700, 1400);
  tone(k, { f, f2: f * rand(1.8, 2.6), t, a: 0.002, d: 0.05, peak: 0.08 * v, dest: p, glideDur: 0.03 });
  return k;
}

export { pick, rand, tone, burst, bell };
