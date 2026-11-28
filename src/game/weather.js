// Night weather, seeded per game so every viewer (and both sides in
// pass-and-play) sees the same sky. Presentation only: weather never changes
// the rules. Each round the sky drifts one step between clear, drizzle, rain
// and storm. Only storms bring lightning.
import { hash } from '../core/rng.js';
import { SIZE, ZONE } from '../core/constants.js';

export const SKIES = [
  { id: 'clear', label: 'Clear night', rain: 0 },
  { id: 'drizzle', label: 'Drizzle', rain: 0.3 },
  { id: 'rain', label: 'Rain', rain: 0.65 },
  { id: 'storm', label: 'Storm', rain: 1 },
];

/** Sky state for a round (1-based). Deterministic in (seed, round). */
export function skyFor(seed, round) {
  let k = hash(`${seed}:sky0`) % 3; // start clear, drizzle or rain
  for (let r = 2; r <= round; r++) {
    const u = (hash(`${seed}:sky:${r}`) % 1000) / 1000;
    if (u < 0.31) k = Math.max(0, k - 1);
    else if (u > 0.64) k = Math.min(3, k + 1);
  }
  return SKIES[k];
}

/** How "inside" a listener is at a tile, for muffling rain and music (0 open sky .. 1 enclosed). */
export function indoorAt(map, tile, role) {
  if (role === 'watcher') return 0.75; // inside the tower's glass lantern
  if (tile === null || tile === undefined || tile < 0) return 0.3;
  if (map.roof[tile]) return 1;
  switch (map.zone[tile]) {
    case ZONE.CELL: return 0.55;
    case ZONE.SPOKE: return 0.45;
    case ZONE.ATRIUM: return 0.25; // under the tower
    default: return 0;             // courtyards and yards: open sky
  }
}

/** Wall muffling between two tiles (0 clear .. 1 heavily muffled) and distance (0..1). */
export function occlusion(map, doors, windows, a, b) {
  const S = SIZE;
  let x0 = a % S, y0 = Math.floor(a / S);
  const x1 = b % S, y1 = Math.floor(b / S);
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  let err = dx + dy, walls = 0, guard = 80;
  while (!(x0 === x1 && y0 === y1) && guard--) {
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
    const i = y0 * S + x0;
    if (i === b) break;
    if (doors[i]?.open || windows[i]) continue;
    const h = map.height[i];
    if (h > 0) walls += h >= 2 ? 1 : 0.5;
  }
  const roofed = map.roof[b] && !map.roof[a] ? 0.25 : 0;
  const dist = Math.min(1, Math.hypot(x1 - (a % S), y1 - Math.floor(a / S)) / (SIZE * 0.75));
  return { muffle: Math.min(1, walls * 0.28 + roofed), distance: dist };
}
