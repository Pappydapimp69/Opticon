// Audio checks that run in plain Node, without a browser.
// A strict fake AudioContext stands in for WebAudio: it throws where browsers throw
// (exponential ramps to 0, negative or non-finite times, bad enum values, double start).
import test from 'node:test';
import assert from 'node:assert/strict';

const REQUIRED = [
  'step', 'door_creak', 'door_bars', 'lock_pick', 'unlock', 'smash', 'pry', 'lockdown',
  'gaze', 'feint', 'voice', 'echo', 'floodlight', 'spotted', 'caught', 'escape', 'pickup',
  'drop', 'ui_move', 'ui_select', 'ui_back', 'ui_error', 'turn_start', 'pass_device',
  'dawn', 'splash_eye', 'decoy',
];
const SURFACES = ['concrete', 'grate', 'gravel', 'puddle', 'glass', 'cloth', 'metal'];

// ---- strict fake WebAudio ---------------------------------------------------------

function checkTime(t, what) {
  if (!Number.isFinite(t) || t < 0) throw new RangeError(`${what}: bad time ${t}`);
}
function checkVal(v, what) {
  if (!Number.isFinite(v)) throw new TypeError(`${what}: non-finite value ${v}`);
}
class FakeParam {
  constructor(v = 0) { this._v = v; this.events = 0; }
  get value() { return this._v; }
  set value(v) { checkVal(v, 'param.value'); this._v = v; }
  setValueAtTime(v, t) { checkVal(v, 'setValueAtTime'); checkTime(t, 'setValueAtTime'); this.events++; return this; }
  linearRampToValueAtTime(v, t) { checkVal(v, 'linearRamp'); checkTime(t, 'linearRamp'); this.events++; return this; }
  exponentialRampToValueAtTime(v, t) {
    checkVal(v, 'expRamp'); checkTime(t, 'expRamp');
    if (v <= 0) throw new RangeError(`expRamp to non-positive ${v}`);
    this.events++; return this;
  }
  setTargetAtTime(v, t, c) {
    checkVal(v, 'setTarget'); checkTime(t, 'setTarget');
    if (!(c > 0)) throw new RangeError(`setTarget time constant ${c}`);
    this.events++; return this;
  }
  cancelScheduledValues(t) { checkTime(t, 'cancel'); return this; }
}
class FakeNode {
  constructor(ctx) { this.ctx = ctx; ctx.stats.created++; this.outs = []; }
  connect(dest) {
    if (!(dest instanceof FakeNode || dest instanceof FakeParam)) throw new TypeError('connect to non-node');
    this.outs.push(dest); return dest;
  }
  disconnect() { this.outs = []; }
}
const enumProp = (obj, name, allowed, init) => {
  let v = init;
  Object.defineProperty(obj, name, {
    get: () => v,
    set: (x) => { if (!allowed.includes(x)) throw new TypeError(`bad ${name} '${x}'`); v = x; },
  });
};
class FakeSource extends FakeNode {
  constructor(ctx) { super(ctx); this.started = false; this.stopped = false; ctx.stats.sources.push(this); }
  start(t = 0, offset = 0) {
    if (this.started) throw new Error('InvalidStateError: start twice');
    checkTime(t, 'start'); checkTime(offset, 'start offset'); this.started = true;
  }
  stop(t = 0) { if (!this.started) throw new Error('InvalidStateError: stop before start'); checkTime(t, 'stop'); this.stopped = true; }
}
class FakeOsc extends FakeSource {
  constructor(ctx) {
    super(ctx);
    this.frequency = new FakeParam(440); this.detune = new FakeParam(0);
    enumProp(this, 'type', ['sine', 'square', 'sawtooth', 'triangle'], 'sine');
  }
}
class FakeBufferSource extends FakeSource {
  constructor(ctx) { super(ctx); this.buffer = null; this.loop = false; this.playbackRate = new FakeParam(1); }
  start(t, o) { if (!this.buffer) throw new Error('no buffer'); super.start(t, o); }
}
class FakeGain extends FakeNode { constructor(ctx) { super(ctx); this.gain = new FakeParam(1); } }
class FakeBiquad extends FakeNode {
  constructor(ctx) {
    super(ctx);
    this.frequency = new FakeParam(350); this.Q = new FakeParam(1); this.gain = new FakeParam(0);
    enumProp(this, 'type', ['lowpass', 'highpass', 'bandpass', 'lowshelf', 'highshelf', 'peaking', 'notch', 'allpass'], 'lowpass');
  }
}
class FakeDelay extends FakeNode {
  constructor(ctx, max = 1) { super(ctx); this.max = max; this.delayTime = new FakeParam(0); }
}
class FakePanner extends FakeNode { constructor(ctx) { super(ctx); this.pan = new FakeParam(0); } }
class FakeComp extends FakeNode {
  constructor(ctx) {
    super(ctx);
    for (const p of ['threshold', 'knee', 'ratio', 'attack', 'release']) this[p] = new FakeParam(0);
  }
}
class FakeAudioContext {
  constructor() {
    this.sampleRate = 48000; this.currentTime = 0; this.state = 'suspended';
    this.stats = { created: 0, sources: [] };
    this.destination = new FakeNode(this);
    FakeAudioContext.last = this;
  }
  resume() { this.state = 'running'; return Promise.resolve(); }
  createOscillator() { return new FakeOsc(this); }
  createBufferSource() { return new FakeBufferSource(this); }
  createGain() { return new FakeGain(this); }
  createBiquadFilter() { return new FakeBiquad(this); }
  createDelay(max) { return new FakeDelay(this, max); }
  createStereoPanner() { return new FakePanner(this); }
  createDynamicsCompressor() { return new FakeComp(this); }
  createBuffer(ch, len, sr) {
    const data = Array.from({ length: ch }, () => new Float32Array(len));
    return { numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: (i) => data[i] };
  }
}

// ---- tests (order matters: the "before unlock" checks run first) --------------------

const { audio } = await import('../src/audio/engine.js');
const { RECIPES, RECIPE_NAMES, makeKit, makeNoiseBuffer, heartbeat, drip } = await import('../src/audio/sfx.js');

test('engine imports in Node without window or AudioContext', () => {
  assert.equal(typeof window, 'undefined');
  assert.equal(typeof audio, 'object');
  for (const fn of ['unlock', 'setVolume', 'getVolume', 'setMuted', 'isMuted', 'play', 'setDread',
    'startMusic', 'stopMusic', 'setMusicMood', 'startAmbience', 'stopAmbience']) {
    assert.equal(typeof audio[fn], 'function', fn);
  }
});

test('every required recipe exists, and feint is literally gaze', () => {
  for (const n of REQUIRED) assert.equal(typeof RECIPES[n], 'function', `missing recipe ${n}`);
  assert.equal(RECIPES.feint, RECIPES.gaze, 'feint must be the same function as gaze');
  assert.deepEqual([...audio.names()].sort(), [...RECIPE_NAMES].sort());
});

test('before unlock everything is a silent no-op', () => {
  assert.equal(audio.isUnlocked(), false);
  for (const n of REQUIRED) audio.play(n, { surface: 'grate', pan: -0.5, intensity: 0.5 });
  audio.play('no_such_sound');
  audio.play('step', null);
  audio.setDread(4); audio.setDread(4); audio.setDread(0);
  audio.startMusic(); audio.startMusic(); audio.setMusicMood('tense'); audio.setMusicMood('bogus');
  audio.stopMusic(); audio.stopMusic();
  audio.startAmbience(); audio.stopAmbience();
  audio.setMuted(true); assert.equal(audio.isMuted(), true);
  audio.setMuted(false); assert.equal(audio.isMuted(), false);
  assert.equal(audio.isUnlocked(), false);
});

test('unlock without WebAudio returns false and does not throw', () => {
  assert.equal(audio.unlock(), false);
  assert.equal(audio.unlock(), false);
  assert.equal(audio.isUnlocked(), false);
});

test('volume set/get clamps to 0..1 and ignores junk', () => {
  for (const bus of ['master', 'sfx', 'music', 'ambience']) {
    audio.setVolume(bus, 0.42); assert.equal(audio.getVolume(bus), 0.42);
    audio.setVolume(bus, 7); assert.equal(audio.getVolume(bus), 1);
    audio.setVolume(bus, -3); assert.equal(audio.getVolume(bus), 0);
    audio.setVolume(bus, 0.5);
    audio.setVolume(bus, NaN); assert.equal(audio.getVolume(bus), 0.5);
    audio.setVolume(bus, 'loud'); assert.equal(audio.getVolume(bus), 0.5);
  }
  audio.setVolume('nope', 0.3);
  assert.equal(audio.getVolume('nope'), 0);
});

test('every recipe builds a valid, bounded graph on a strict fake context', () => {
  const ctx = new FakeAudioContext();
  const buf = makeNoiseBuffer(ctx, 1);
  const runs = [...REQUIRED.filter((n) => n !== 'step').map((n) => [n, {}]),
    ...SURFACES.map((s) => ['step', { surface: s }]), ['step', { surface: 'unknown' }]];
  for (const [name, opts] of runs) {
    for (let rep = 0; rep < 5; rep++) { // recipes are randomised; run a few times
      const before = ctx.stats.sources.length;
      const out = ctx.createGain();
      const k = makeKit(ctx, out, buf, 0.25);
      RECIPES[name](k, { surface: 'concrete', intensity: 1, ...opts });
      const srcs = ctx.stats.sources.slice(before);
      assert.ok(srcs.length > 0, `${name} makes sound`);
      assert.ok(srcs.every((s) => s.started && s.stopped), `${name}: every source started and stopped`);
      assert.ok(k.nodes.length <= 60, `${name}: ${k.nodes.length} nodes is too many`);
      assert.ok(k.end > 0.25 && k.end < 6, `${name}: end ${k.end}`);
      assert.ok(k.nodes.some((n) => n.outs.includes(out)), `${name} reaches its output`);
    }
  }
  const hk = heartbeat(ctx, ctx.createGain(), buf, 1, 0.5);
  const dk = drip(ctx, ctx.createGain(), buf, 1, 0.5);
  assert.ok(hk.end > 1 && dk.end > 1);
});

test('with a (fake) AudioContext: unlock, play all, music, ambience, heartbeat', async () => {
  globalThis.AudioContext = FakeAudioContext;
  try {
    audio.startMusic();              // asked for before unlock: should start on unlock
    assert.equal(audio.unlock(), true);
    assert.equal(audio.unlock(), true, 'repeat unlock is safe');
    const ctx = FakeAudioContext.last;
    assert.equal(audio.isUnlocked(), true);
    const made = ctx.stats.created;
    assert.ok(made > 20, 'music graph and first bar were built on unlock');
    for (const n of REQUIRED) audio.play(n, { surface: 'gravel', pan: 0.4, intensity: 0.7 });
    for (const s of SURFACES) audio.play('step', { surface: s, pan: -2, intensity: 9 });
    assert.ok(ctx.stats.created > made + 100, 'plays built nodes');
    audio.setMusicMood('tense'); audio.setMusicMood('watcher');
    for (let d = 0; d <= 5; d++) audio.setDread(d);
    ctx.currentTime = 3; // let the scheduler see time pass
    await new Promise((r) => setTimeout(r, 300));
    audio.startAmbience(); audio.startAmbience();
    audio.setMuted(true); audio.play('smash'); audio.setMuted(false);
    audio.setDread(0);
    audio.stopMusic(); audio.stopAmbience();
  } finally {
    audio.stopMusic(); audio.stopAmbience(); audio.setDread(0);
    delete globalThis.AudioContext;
  }
});
