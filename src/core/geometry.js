// Polar geometry around the tower, gaze wedges, and line of sight.
import { SIZE, CENTER, R, TOWER_H, BANDS, OCTANTS, RING_NAMES } from './constants.js';

export const idx = (x, y) => y * SIZE + x;
export const xy = (i) => [i % SIZE, Math.floor(i / SIZE)];
export const inBounds = (x, y) => x >= 0 && y >= 0 && x < SIZE && y < SIZE;

/** Angle in degrees clockwise from north (up), in [0, 360). */
export function angleOf(x, y) {
  const dx = x - CENTER, dy = y - CENTER;
  let a = (Math.atan2(dx, -dy) * 180) / Math.PI;
  if (a < 0) a += 360;
  return a;
}
export const radiusOf = (x, y) => Math.hypot(x - CENTER, y - CENTER);

export function angDiff(a, b) {
  let d = Math.abs(a - b) % 360;
  return d > 180 ? 360 - d : d;
}

export const octantOf = (x, y) => Math.round(angleOf(x, y) / 45) % 8;

/** Ring index 0..3 (atrium, cells, corridor, yard); 4 = perimeter or beyond. */
export function ringOf(x, y) {
  const r = radiusOf(x, y);
  if (r < R.ATRIUM) return 0;
  if (r < R.CELLS + 0.5) return 1;
  if (r < R.CORRIDOR + 0.5) return 2;
  if (r < R.YARD) return 3;
  return 4;
}

export function sectorOf(x, y) {
  const ring = Math.min(3, ringOf(x, y));
  return ring * 8 + octantOf(x, y);
}
export function sectorLabel(sector) {
  const ring = Math.floor(sector / 8), oct = sector % 8;
  return `${RING_NAMES[ring]}-${OCTANTS[oct]}`;
}

/** Heading h in 0..7 (0 = N, clockwise). Wedge is 90 degrees centred on it. */
export const headingAngle = (h) => (((h % 8) + 8) % 8) * 45;
export function inWedge(x, y, h, halfWidth = 45) {
  if (x === CENTER && y === CENTER) return false;
  return angDiff(angleOf(x, y), headingAngle(h)) <= halfWidth + 1e-9;
}
/** A cast covers a wedge (centre angle in degrees) and a depth band. */
export function inCast(x, y, centerDeg, bandIdx) {
  const r = radiusOf(x, y);
  const b = BANDS[bandIdx];
  if (r < b.r0 || r >= b.r1) return false;
  return angDiff(angleOf(x, y), centerDeg) <= 45 + 1e-9;
}

/**
 * Precomputes, for every tile, the ordered list of tiles a ray from the tower
 * centre passes through before reaching it, with each one's distance.
 */
export function buildRays() {
  const rays = new Array(SIZE * SIZE);
  const cx = CENTER + 0.5, cy = CENTER + 0.5;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const tx = x + 0.5, ty = y + 0.5;
      const dist = Math.hypot(tx - cx, ty - cy);
      const n = Math.ceil(dist * 4);
      const seen = new Set();
      const list = [];
      for (let k = 1; k < n; k++) {
        const px = cx + ((tx - cx) * k) / n, py = cy + ((ty - cy) * k) / n;
        const ix = Math.floor(px), iy = Math.floor(py);
        if (ix === x && iy === y) continue;
        const i = idx(ix, iy);
        if (seen.has(i)) continue;
        seen.add(i);
        if (radiusOf(ix, iy) < R.TOWER) continue; // the tower is the eye
        list.push([i, Math.hypot(ix + 0.5 - cx, iy + 0.5 - cy)]);
      }
      rays[idx(x, y)] = { list, dist };
    }
  }
  return rays;
}

/**
 * True when the tile can be seen from the tower. Walls have 0% see-through:
 * a blocker of height h at distance d hides everything behind it out to
 * h * d / (TOWER_H - h) tiles. Roofed tiles are never visible.
 * @param {(i:number)=>number} heightAt current height of a tile (doors may open)
 */
export function visibleFromTower(map, i, heightAt, floodlit = false) {
  if (map.roof[i]) return false;
  if (floodlit) return true;
  const ray = map.rays[i];
  for (const [b, db] of ray.list) {
    const h = heightAt(b);
    if (h <= 0) continue;
    const shadow = (h * db) / (TOWER_H - h);
    if (ray.dist - db <= shadow + 0.5) return false;
  }
  return true;
}

export const manhattan = (a, b) => {
  const [ax, ay] = xy(a), [bx, by] = xy(b);
  return Math.abs(ax - bx) + Math.abs(ay - by);
};
export const euclid = (a, b) => {
  const [ax, ay] = xy(a), [bx, by] = xy(b);
  return Math.hypot(ax - bx, ay - by);
};
