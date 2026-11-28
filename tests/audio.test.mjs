// Audio checks that run in plain Node, without a browser.
// A strict fake AudioContext stands in for WebAudio: it throws where browsers throw
// (exponential ramps to 0, negative or non-finite times, bad enum values, double start).
import test from 'node:test';
import assert from 'node:assert/strict';

const REQUIRED = [
  'step', 'door_creak', 'door_bars', 'lock_pick', 'unlock', 'smash', 'pry', 'lockdown',
  'gaze', 'feint', 'voice', 'echo', 'floodlight', 'spotted', 'caught', 'escape', 'pickup',
  'drop', 'ui_move', 'ui_select', 'ui_back', 'ui_error', 'turn_start', 'pass_device',
  'dawn', 'splash_eye', 'decoy', 'thunder',
  'alarm_start', 'sent_back', 'sent_back_other', 'spotted_you', 'near_miss',
  'sunrise', 'sunset_bell', 'headcount', 'lights_out', 'vent_scrape', 'missing', 'parcel', 'shakedown',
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
  setValueAtTime(v, t) { checkVal(v, 'setValueAtTime'); checkTime(t, 'setValueAtTime'); this.events++; this.set ??= v; return this; }
  linearRampToValueAtTime(v, t) { checkVal(v, 'linearRamp'); checkTime(t, 'linearRamp'); this.events++; return this; }
  exponentialRampToValueAtTime(v, t) {
    checkVal(v, 'expRamp'); checkTime(t, 'expRamp');
    if (v <= 0) throw new RangeError(`expRamp to non-positive ${v}`);
    this.events++; return this;
  }
  setTargetAtTime(v, t, c) {
    checkVal(v, 'setTarget'); checkTime(t, 'setTarget');
    if (!(c > 0)) throw new RangeError(`setTarget time constant ${c}`);
    this.events++; this.target = v; return this;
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
    ctx.stats.oscs.push(this);
    this.frequency = new FakeParam(440); this.detune = new FakeParam(0);
    enumProp(this, 'type', ['sine', 'square', 'sawtooth', 'triangle'], 'sine');
  }
}
class FakeBufferSource extends FakeSource {
  constructor(ctx) { super(ctx); this.buffer = null; this.loop = false; this.playbackRate = new FakeParam(1); }
  start(t, o) { if (!this.buffer) throw new Error('no buffer'); super.start(t, o); }
}
class FakeGain extends FakeNode { constructor(ctx) { super(ctx); this.gain = new FakeParam(1); ctx.stats.gains.push(this); } }
class FakeBiquad extends FakeNode {
  constructor(ctx) {
    super(ctx);
    ctx.stats.biquads.push(this);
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
    this.stats = { created: 0, sources: [], oscs: [], biquads: [], gains: [] };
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
const { RECIPES, RECIPE_NAMES, makeKit, makeNoiseBuffer, heartbeat, drip, thunderDelay } = await import('../src/audio/sfx.js');

test('engine imports in Node without window or AudioContext', () => {
  assert.equal(typeof window, 'undefined');
  assert.equal(typeof audio, 'object');
  for (const fn of ['unlock', 'setVolume', 'getVolume', 'setMuted', 'isMuted', 'play', 'setDread',
    'startMusic', 'stopMusic', 'setMusicMood', 'startAmbience', 'stopAmbience',
    'startSiren', 'stopSiren', 'isSirenOn', 'thunder', 'setScene', 'getScene', 'setIntensity', 'getIntensity', 'setEnvironment', 'getEnvironment']) {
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
  audio.play('step', { muffle: 0.8, distance: 0.5 });
  assert.equal(audio.thunder({ distance: 0.2, muffle: 0.5 }), 0, 'thunder before unlock plays nothing');
  assert.equal(audio.thunder(), 0);
  audio.setScene('game'); assert.equal(audio.getScene(), 'game');
  audio.setScene('bogus'); assert.equal(audio.getScene(), 'game');
  audio.setScene('day'); assert.equal(audio.getScene(), 'day');
  audio.setScene('menu'); assert.equal(audio.getScene(), 'menu');
  audio.setIntensity(3); assert.equal(audio.getIntensity(), 1);
  audio.setIntensity(-1); assert.equal(audio.getIntensity(), 0);
  audio.setIntensity('x'); assert.equal(audio.getIntensity(), 0);
  audio.setEnvironment({ rain: 0.3 }); assert.deepEqual(audio.getEnvironment(), { rain: 0.3, indoor: 0 });
  audio.setEnvironment({ indoor: 9 }); assert.deepEqual(audio.getEnvironment(), { rain: 0.3, indoor: 1 });
  audio.setEnvironment(null); audio.setEnvironment({ rain: 'wet' });
  assert.deepEqual(audio.getEnvironment(), { rain: 0.3, indoor: 1 });
  audio.setEnvironment({ rain: 1, indoor: 0 });
  audio.startSiren(); audio.startSiren(); assert.equal(audio.isSirenOn(), true);
  audio.stopSiren(); audio.stopSiren(); assert.equal(audio.isSirenOn(), false);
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
      assert.ok(k.end > 0.25 && k.end < 10, `${name}: end ${k.end}`);
      assert.ok(k.nodes.some((n) => n.outs.includes(out)), `${name} reaches its output`);
    }
  }
  for (const distance of [0, 0.5, 1]) {
    const k = makeKit(ctx, ctx.createGain(), buf, 0.1);
    RECIPES.thunder(k, { distance, intensity: 1 });
    const len = k.end - 0.1 - thunderDelay(distance);
    assert.ok(len >= 3 && len <= 6.5, `thunder roll ${len.toFixed(2)} s at distance ${distance}`);
  }
  assert.ok(thunderDelay(0) < thunderDelay(0.5) && thunderDelay(0.5) < thunderDelay(1), 'farther thunder arrives later');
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

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const near = (a, b, tol = 1) => Math.abs(a - b) <= tol;

test('muffle and distance add exactly one lowpass per play, with the right cutoff', () => {
  const ctx = FakeAudioContext.last;
  const firstNewBiquad = (fn) => { const n = ctx.stats.biquads.length; fn(); return ctx.stats.biquads.slice(n); };
  const plain = firstNewBiquad(() => audio.play('step', { surface: 'concrete' }));
  const half = firstNewBiquad(() => audio.play('step', { surface: 'concrete', muffle: 0.5 }));
  const full = firstNewBiquad(() => audio.play('step', { surface: 'concrete', muffle: 1 }));
  const far = firstNewBiquad(() => audio.play('step', { surface: 'concrete', distance: 1 }));
  assert.equal(half.length, plain.length + 1, 'one extra filter when muffled');
  assert.equal(far.length, plain.length + 1, 'one extra filter when distant');
  assert.ok(near(half[0].frequency.value, 16000 * Math.sqrt(450 / 16000)), `muffle 0.5 cutoff ${half[0].frequency.value}`);
  assert.ok(near(full[0].frequency.value, 450), `muffle 1 cutoff ${full[0].frequency.value}`);
  assert.ok(far[0].frequency.value < 16000, 'distance lowers the cutoff');
  assert.equal(half[0].type, 'lowpass');
  assert.ok(audio.thunder({ distance: 0.9, muffle: 0.6 }) > 1.5, 'thunder returns its flash-to-crack delay');
  assert.ok(audio.thunder({ distance: 0 }) < 0.1);
  audio.play('thunder', { distance: 0.5 });
});

test('scene switch, intensity layers, mood tint and environment on a fake context', async () => {
  const ctx = FakeAudioContext.last;
  try {
    audio.setMusicMood('prisoners');
    audio.setIntensity(0);
    audio.startMusic(); audio.startAmbience();
    const o0 = ctx.stats.oscs.length;
    audio.setScene('game');
    const gameOscs = ctx.stats.oscs.slice(o0);
    assert.ok(gameOscs.some((o) => o.type === 'sawtooth' && near(o.frequency.value, 41.2, 0.01)), 'prisoner drone built');
    audio.setScene('game'); // idempotent
    audio.setMusicMood('watcher');
    audio.setMusicMood('prisoners');
    // ramp intensity to max and let the scheduler run with time passing
    audio.setIntensity(1);
    const o1 = ctx.stats.oscs.length;
    for (let i = 0; i < 10; i++) { ctx.currentTime += 1.5; await sleep(260); }
    const later = ctx.stats.oscs.slice(o1);
    assert.ok(later.some((o) => o.type === 'triangle' && (near(o.frequency.set, 415.3) || near(o.frequency.set, 392))), 'alarm layer at intensity 1');
    assert.ok(later.some((o) => o.type === 'sawtooth'), 'tension strings at intensity 1');
    // environment: indoor lowpasses ambience (~600 Hz) and music (~2.5 kHz) in the game scene
    audio.setEnvironment({ rain: 0, indoor: 1 });
    const targets = ctx.stats.biquads.map((b) => b.frequency.target).filter(Number.isFinite);
    assert.ok(targets.some((v) => near(v, 600)), 'ambience bus lowpassed to 600 Hz');
    assert.ok(targets.some((v) => near(v, 2500)), 'music bus lowpassed to 2.5 kHz');
    audio.setEnvironment({ rain: 1, indoor: 1 });
    for (let i = 0; i < 4; i++) { ctx.currentTime += 0.8; await sleep(260); }
    // the menu ignores indoor: both bus filters open again
    const b0 = ctx.stats.biquads.slice(0, 4).filter((b) => near(b.frequency.target ?? 0, 600) || near(b.frequency.target ?? 0, 2500));
    audio.setScene('menu');
    assert.ok(b0.length >= 2 && b0.every((b) => near(b.frequency.target, 18000)), 'menu reopens the indoor filters');
    for (let i = 0; i < 3; i++) { ctx.currentTime += 0.8; await sleep(260); }
  } finally {
    audio.stopMusic(); audio.stopAmbience(); audio.setScene('menu'); audio.setIntensity(0);
  }
});

test('siren: idempotent loop on the sfx bus that ducks the music about 40%', async () => {
  const ctx = FakeAudioContext.last;
  const ducked = () => ctx.stats.gains.filter((g) => g.gain.target === 0.6);
  const n0 = ctx.stats.created;
  audio.startSiren();
  const n1 = ctx.stats.created;
  assert.ok(n1 - n0 >= 8, 'siren graph built');
  assert.ok(ctx.stats.oscs.slice(-3).some((o) => o.type === 'triangle' && o.frequency.value < 1), 'slow wail LFO');
  audio.startSiren();
  assert.equal(ctx.stats.created, n1, 'second startSiren builds nothing');
  const duck = ducked();
  assert.equal(duck.length, 1, 'music duck set to 0.6');
  audio.stopSiren(); audio.stopSiren();
  assert.equal(duck[0].gain.target, 1, 'music restored after the siren');
  assert.equal(audio.isSirenOn(), false);
  audio.startSiren(); audio.stopSiren();
  for (const n of ['alarm_start', 'sent_back', 'sent_back_other', 'spotted_you', 'near_miss']) audio.play(n);
});

test('day scene: warm drone, birds, no tension layers; crossfades like the others', async () => {
  const ctx = FakeAudioContext.last;
  try {
    audio.setEnvironment({ rain: 0, indoor: 0 });
    audio.startMusic(); audio.startAmbience();
    const o0 = ctx.stats.oscs.length;
    audio.setScene('day');
    assert.equal(audio.getScene(), 'day');
    const built = ctx.stats.oscs.slice(o0);
    assert.ok(built.some((o) => o.type === 'sawtooth' && near(o.frequency.value, 65.41, 0.01)), 'warm day drone');
    assert.ok(built.some((o) => o.type === 'sawtooth' && near(o.frequency.value, 65.41 * 1.5, 0.01)), 'open fifth');
    audio.setIntensity(1);
    const o1 = ctx.stats.oscs.length;
    for (let i = 0; i < 12; i++) { ctx.currentTime += 1.5; await sleep(260); }
    const later = ctx.stats.oscs.slice(o1);
    assert.ok(!later.some((o) => o.type === 'triangle' && (near(o.frequency.set, 415.3) || near(o.frequency.set, 392))), 'no alarm layer by day');
    assert.ok(later.some((o) => o.type === 'sine' && o.frequency.set >= 2200 && o.frequency.set <= 4700), 'birds chirp by day');
    audio.setScene('game'); audio.setScene('day'); audio.setScene('menu');
    for (const n of ['sunrise', 'sunset_bell', 'headcount', 'lights_out', 'missing', 'parcel', 'shakedown']) audio.play(n);
    audio.play('vent_scrape', { muffle: 0.7 });
  } finally {
    audio.stopMusic(); audio.stopAmbience(); audio.setScene('menu'); audio.setIntensity(0);
    audio.setEnvironment({ rain: 1, indoor: 0 });
  }
});
