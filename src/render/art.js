// Procedural art: tile textures, wall blocks, items, figures. No image files.
import { T, SURF, ARCHETYPES } from '../core/constants.js';

/** Cheap deterministic per-tile noise in [0,1). */
export function rnd(i, k = 0) {
  let h = (i * 374761393 + k * 668265263) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

export const PALETTE = {
  concrete: ['#2c2f33', '#30343a', '#282b2f'],
  atrium: ['#3a3b3c', '#3e3f40', '#35373a'],
  grate: '#15191d', grateBar: '#3d454d',
  gravel: '#34332e', gravelDot: ['#4b4a42', '#2a2925', '#57554b'],
  puddle: '#121a22', puddleHi: 'rgba(160,190,220,0.25)',
  glass: '#2a3034', glassHi: 'rgba(200,230,255,0.7)',
  cloth: '#4a3a36', clothStripe: '#6b4f45',
  metal: '#2e3236',
  wallTop: ['#51555b', '#5a5e64', '#605a50'], wallSide: ['#1d2024', '#22252a', '#26231e'],
  roof: '#1b1e22', roofLine: '#24282d',
  crateTop: '#5c4a35', crateSide: '#2e2519', crateLine: '#7a6347',
  bars: '#8f949b', door: '#5b4a36', doorEdge: '#7f6a4d', gate: '#6c6f73',
  tower: '#2b2a28', towerRim: '#6a5f4c',
  lit: 'rgba(255, 214, 140, 0.07)', shadow: 'rgba(6, 10, 22, 0.5)',
};

function speckle(ctx, x, y, s, i, colors, n, size) {
  for (let k = 0; k < n; k++) {
    ctx.fillStyle = colors[Math.floor(rnd(i, k * 3) * colors.length)];
    const r = size * (0.5 + rnd(i, k * 3 + 1));
    ctx.fillRect(x + rnd(i, k * 3 + 2) * s, y + rnd(i, k * 3 + 7) * s, r, r);
  }
}

/** Draws one floor tile (no walls). zone: 0 atrium,1 cell,2 spoke,3 corridor,4 yard. */
export function drawFloor(ctx, x, y, s, i, surf, zone, roofed, asRoof) {
  if (asRoof) {
    ctx.fillStyle = PALETTE.roof; ctx.fillRect(x, y, s, s);
    ctx.strokeStyle = PALETTE.roofLine; ctx.lineWidth = Math.max(1, s * 0.04);
    ctx.beginPath(); ctx.moveTo(x, y + s * 0.5); ctx.lineTo(x + s, y + s * 0.5); ctx.stroke();
    if ((i % 2) === 0) { ctx.beginPath(); ctx.moveTo(x + s * 0.5, y); ctx.lineTo(x + s * 0.5, y + s * 0.5); ctx.stroke(); }
    else { ctx.beginPath(); ctx.moveTo(x + s * 0.25, y + s * 0.5); ctx.lineTo(x + s * 0.25, y + s); ctx.stroke(); }
    return;
  }
  const base = zone === 0 ? PALETTE.atrium : PALETTE.concrete;
  ctx.fillStyle = base[Math.floor(rnd(i) * base.length)];
  ctx.fillRect(x, y, s, s);
  switch (surf) {
    case SURF.GRATE: {
      ctx.fillStyle = PALETTE.grate; ctx.fillRect(x + s * 0.08, y + s * 0.08, s * 0.84, s * 0.84);
      ctx.strokeStyle = PALETTE.grateBar; ctx.lineWidth = Math.max(1, s * 0.06);
      for (let k = 1; k < 5; k++) { const yy = y + s * 0.08 + (s * 0.84 * k) / 5; ctx.beginPath(); ctx.moveTo(x + s * 0.1, yy); ctx.lineTo(x + s * 0.9, yy); ctx.stroke(); }
      break;
    }
    case SURF.GRAVEL:
      ctx.fillStyle = PALETTE.gravel; ctx.fillRect(x, y, s, s);
      speckle(ctx, x, y, s, i, PALETTE.gravelDot, 14, s * 0.07);
      break;
    case SURF.PUDDLE: {
      ctx.fillStyle = PALETTE.puddle;
      ctx.beginPath();
      ctx.ellipse(x + s * 0.5, y + s * 0.52, s * (0.34 + rnd(i, 4) * 0.12), s * (0.26 + rnd(i, 5) * 0.1), rnd(i, 6) * 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = PALETTE.puddleHi; ctx.lineWidth = Math.max(1, s * 0.04);
      ctx.beginPath(); ctx.arc(x + s * 0.42, y + s * 0.45, s * 0.12, 3.6, 5.2); ctx.stroke();
      break;
    }
    case SURF.GLASS:
      ctx.fillStyle = PALETTE.glass; ctx.fillRect(x, y, s, s);
      ctx.fillStyle = PALETTE.glassHi;
      for (let k = 0; k < 5; k++) {
        const gx = x + rnd(i, k) * s, gy = y + rnd(i, k + 9) * s, g = s * 0.08;
        ctx.beginPath(); ctx.moveTo(gx, gy - g); ctx.lineTo(gx + g * 0.6, gy); ctx.lineTo(gx, gy + g * 0.4); ctx.closePath(); ctx.fill();
      }
      break;
    case SURF.CLOTH:
      ctx.fillStyle = PALETTE.cloth; ctx.fillRect(x + s * 0.1, y + s * 0.12, s * 0.8, s * 0.76);
      ctx.fillStyle = PALETTE.clothStripe; ctx.fillRect(x + s * 0.1, y + s * 0.3, s * 0.8, s * 0.12);
      ctx.fillStyle = '#8d8077'; ctx.fillRect(x + s * 0.16, y + s * 0.16, s * 0.3, s * 0.12);
      break;
    case SURF.METAL:
      ctx.fillStyle = PALETTE.metal; ctx.fillRect(x, y, s, s);
      break;
    default: {
      // concrete: hairline cracks and stains
      if (rnd(i, 11) < 0.35) {
        ctx.strokeStyle = 'rgba(0,0,0,0.35)'; ctx.lineWidth = Math.max(1, s * 0.03);
        ctx.beginPath(); ctx.moveTo(x + rnd(i, 12) * s, y + rnd(i, 13) * s);
        ctx.lineTo(x + rnd(i, 14) * s, y + rnd(i, 15) * s); ctx.lineTo(x + rnd(i, 16) * s, y + rnd(i, 17) * s); ctx.stroke();
      }
      if (rnd(i, 18) < 0.15) { ctx.fillStyle = 'rgba(0,0,0,0.18)'; ctx.beginPath(); ctx.arc(x + rnd(i, 19) * s, y + rnd(i, 20) * s, s * 0.22, 0, 6.3); ctx.fill(); }
      ctx.strokeStyle = 'rgba(0,0,0,0.25)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
    }
  }
  if (roofed) { ctx.fillStyle = 'rgba(10,14,24,0.38)'; ctx.fillRect(x, y, s, s); }
}

/** A raised block (wall/crate): side face then top face, 2.5D oblique. */
export function drawBlock(ctx, x, y, s, h, i, kind = 'wall') {
  const e = s * 0.26 * h;
  const pal = kind === 'crate' ? null : Math.min(2, Math.max(0, h - 1));
  ctx.fillStyle = kind === 'crate' ? PALETTE.crateSide : PALETTE.wallSide[pal];
  ctx.fillRect(x, y - e + s, s, e);
  ctx.fillStyle = kind === 'crate' ? PALETTE.crateTop : PALETTE.wallTop[pal];
  ctx.fillRect(x, y - e, s, s);
  if (kind === 'crate') {
    ctx.strokeStyle = PALETTE.crateLine; ctx.lineWidth = Math.max(1, s * 0.06);
    ctx.strokeRect(x + s * 0.12, y - e + s * 0.12, s * 0.76, s * 0.76);
    ctx.beginPath(); ctx.moveTo(x + s * 0.12, y - e + s * 0.12); ctx.lineTo(x + s * 0.88, y - e + s * 0.88); ctx.stroke();
  } else {
    ctx.fillStyle = 'rgba(255,255,255,0.04)';
    if (rnd(i, 30) < 0.5) ctx.fillRect(x + s * 0.1, y - e + s * 0.2, s * 0.5, s * 0.08);
    ctx.strokeStyle = 'rgba(0,0,0,0.3)'; ctx.lineWidth = 1; ctx.strokeRect(x + 0.5, y - e + 0.5, s - 1, s - 1);
  }
}

export function drawBars(ctx, x, y, s) {
  ctx.strokeStyle = PALETTE.bars; ctx.lineWidth = Math.max(1, s * 0.07);
  for (let k = 1; k < 4; k++) {
    ctx.beginPath(); ctx.moveTo(x + (s * k) / 4, y + s * 0.05); ctx.lineTo(x + (s * k) / 4, y + s * 0.95); ctx.stroke();
  }
  ctx.beginPath(); ctx.moveTo(x, y + s * 0.15); ctx.lineTo(x + s, y + s * 0.15); ctx.stroke();
}

export function drawPadlock(ctx, cx, cy, s, color = '#e2c27a') {
  ctx.strokeStyle = color; ctx.fillStyle = color; ctx.lineWidth = Math.max(1, s * 0.07);
  ctx.beginPath(); ctx.arc(cx, cy - s * 0.08, s * 0.13, Math.PI, 0); ctx.stroke();
  ctx.fillRect(cx - s * 0.17, cy - s * 0.08, s * 0.34, s * 0.26);
}

/** Item icons, centred at (cx, cy) with size s. */
export function drawItem(ctx, kind, cx, cy, s) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.lineCap = 'round'; ctx.lineJoin = 'round';
  ctx.lineWidth = Math.max(1.2, s * 0.09);
  ctx.fillStyle = 'rgba(243,216,146,0.16)';
  ctx.beginPath(); ctx.arc(0, 0, s * 0.42, 0, 6.3); ctx.fill();
  const gold = '#f3d892', steel = '#c9d1d9';
  switch (kind) {
    case 'lockpick':
      ctx.strokeStyle = steel; ctx.beginPath(); ctx.moveTo(-s * 0.25, s * 0.22); ctx.lineTo(s * 0.18, -s * 0.2); ctx.lineTo(s * 0.26, -s * 0.12); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(-s * 0.22, s * 0.1); ctx.lineTo(s * 0.1, -s * 0.22); ctx.stroke();
      break;
    case 'keycard':
      ctx.fillStyle = '#e8e2d2'; ctx.fillRect(-s * 0.26, -s * 0.17, s * 0.52, s * 0.34);
      ctx.fillStyle = '#b5332b'; ctx.fillRect(-s * 0.26, -s * 0.08, s * 0.52, s * 0.08);
      break;
    case 'softsoles':
      ctx.fillStyle = '#8fa2b4'; ctx.beginPath(); ctx.ellipse(-s * 0.08, 0, s * 0.12, s * 0.26, -0.3, 0, 6.3); ctx.fill();
      ctx.beginPath(); ctx.ellipse(s * 0.14, s * 0.04, s * 0.11, s * 0.24, -0.3, 0, 6.3); ctx.fill();
      break;
    case 'rag':
      ctx.fillStyle = '#b9a58c'; ctx.beginPath(); ctx.moveTo(-s * 0.26, -s * 0.16); ctx.quadraticCurveTo(0, -s * 0.3, s * 0.26, -s * 0.12);
      ctx.lineTo(s * 0.2, s * 0.2); ctx.quadraticCurveTo(0, s * 0.1, -s * 0.22, s * 0.22); ctx.closePath(); ctx.fill();
      break;
    case 'mirror':
      ctx.fillStyle = '#d5ecff'; ctx.beginPath(); ctx.moveTo(0, -s * 0.28); ctx.lineTo(s * 0.18, 0); ctx.lineTo(0, s * 0.28); ctx.lineTo(-s * 0.18, 0); ctx.closePath(); ctx.fill();
      ctx.strokeStyle = '#fff'; ctx.lineWidth = Math.max(1, s * 0.04); ctx.beginPath(); ctx.moveTo(-s * 0.05, -s * 0.12); ctx.lineTo(s * 0.06, -s * 0.02); ctx.stroke();
      break;
    case 'pebbles':
      ctx.fillStyle = '#a19a8c';
      [[-0.12, 0.06, 0.1], [0.1, 0.1, 0.08], [0, -0.1, 0.09]].forEach(([a, b, r]) => { ctx.beginPath(); ctx.arc(a * s, b * s, r * s, 0, 6.3); ctx.fill(); });
      break;
    case 'crowbar':
      ctx.strokeStyle = '#b5413a'; ctx.lineWidth = Math.max(1.5, s * 0.12);
      ctx.beginPath(); ctx.moveTo(-s * 0.2, s * 0.26); ctx.lineTo(s * 0.12, -s * 0.22); ctx.quadraticCurveTo(s * 0.2, -s * 0.32, s * 0.28, -s * 0.2); ctx.stroke();
      break;
    case 'scrap':
      ctx.strokeStyle = '#a7b0b8'; ctx.beginPath(); ctx.moveTo(-s * 0.26, s * 0.1); ctx.lineTo(-s * 0.1, -s * 0.14); ctx.lineTo(0, s * 0.12); ctx.lineTo(s * 0.12, -s * 0.14); ctx.lineTo(s * 0.26, s * 0.08); ctx.stroke();
      break;
    default:
      ctx.fillStyle = gold; ctx.beginPath(); ctx.arc(0, 0, s * 0.12, 0, 6.3); ctx.fill();
  }
  ctx.restore();
}

/** A hooded prisoner figure seen from above at a slight angle. */
export function drawFigure(ctx, cx, cy, s, archetype, opts = {}) {
  const col = ARCHETYPES[archetype]?.color ?? '#bbb';
  ctx.save();
  ctx.globalAlpha = opts.alpha ?? 1;
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath(); ctx.ellipse(cx, cy + s * 0.28, s * 0.3, s * 0.12, 0, 0, 6.3); ctx.fill();
  // cloak
  const g = ctx.createLinearGradient(cx, cy - s * 0.3, cx, cy + s * 0.3);
  g.addColorStop(0, col); g.addColorStop(1, shade(col, -0.45));
  ctx.fillStyle = opts.ghost ? 'rgba(230,235,245,0.5)' : g;
  ctx.beginPath();
  ctx.moveTo(cx, cy - s * 0.34);
  ctx.quadraticCurveTo(cx + s * 0.36, cy - s * 0.05, cx + s * 0.28, cy + s * 0.3);
  ctx.quadraticCurveTo(cx, cy + s * 0.38, cx - s * 0.28, cy + s * 0.3);
  ctx.quadraticCurveTo(cx - s * 0.36, cy - s * 0.05, cx, cy - s * 0.34);
  ctx.fill();
  // hood opening
  ctx.fillStyle = opts.ghost ? 'rgba(20,24,30,0.4)' : 'rgba(8,8,10,0.85)';
  ctx.beginPath(); ctx.ellipse(cx, cy - s * 0.1, s * 0.12, s * 0.1, 0, 0, 6.3); ctx.fill();
  if (!opts.ghost) { ctx.fillStyle = 'rgba(255,240,210,0.8)'; ctx.fillRect(cx - s * 0.06, cy - s * 0.11, s * 0.03, s * 0.025); ctx.fillRect(cx + s * 0.03, cy - s * 0.11, s * 0.03, s * 0.025); }
  ctx.restore();
}

export function shade(hex, amt) {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const f = (c) => Math.max(0, Math.min(255, Math.round(amt < 0 ? c * (1 + amt) : c + (255 - c) * amt)));
  return `rgb(${f(r)},${f(g)},${f(b)})`;
}

export const SURFACE_GLYPH = { concrete: '▫', grate: '#', gravel: '∴', puddle: '≈', glass: '✶', cloth: '~', metal: '◎', door: '⌂', lock: '⚿' };
export const SURFACE_NAME = { concrete: 'concrete', grate: 'metal grate', gravel: 'gravel', puddle: 'puddle', glass: 'broken glass', cloth: 'cloth', metal: 'metal', door: 'door', lock: 'lock' };

export function isWallish(t) { return t === T.WALL || t === T.CRATE || t === T.VENT; }
