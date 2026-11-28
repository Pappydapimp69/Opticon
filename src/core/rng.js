// Seeded RNG (mulberry32). All simulation randomness goes through here so that
// one seed always replays the same game. Never use Math.random in src/core.

/** @param {number} seed */
export function makeRng(seed) {
  return { s: (seed >>> 0) || 0x9e3779b9 };
}

/** Returns a float in [0, 1) and advances the stream stored in `rng`. */
export function next(rng) {
  let t = (rng.s = (rng.s + 0x6d2b79f5) >>> 0);
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

export function int(rng, lo, hi) {
  return lo + Math.floor(next(rng) * (hi - lo + 1));
}

export function pick(rng, arr) {
  return arr[Math.floor(next(rng) * arr.length)];
}

export function shuffle(rng, arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(next(rng) * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/** Stable string hash, used to derive sub-seeds (e.g. for AI). */
export function hash(str) {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}
