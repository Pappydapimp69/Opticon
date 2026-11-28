// Player settings, kept per device. Storage can be missing or blocked, so every
// access is guarded and the defaults always work.
const KEY = 'opticon.settings';
const DEFAULTS = { uiScale: 'auto', reducedMotion: false, hints: true, difficulty: 'medium', lastCount: 4 };

function load() {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch { /* storage unavailable */ }
  const reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  return { ...DEFAULTS, reducedMotion: reduced };
}

export const settings = load();

export function saveSettings() {
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* ignore */ }
}
