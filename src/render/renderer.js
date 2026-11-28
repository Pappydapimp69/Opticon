// Board renderer. Draws only from a role's view (never game.s).
import { T, SIZE, CENTER, RINGS, R, OCTANTS, RING_NAMES } from '../core/constants.js';
import { xy, idx, visibleFromTower, sectorOf, beamHalf } from '../core/geometry.js';
import { drawFloor, drawBlock, drawBars, drawPadlock, drawItem, drawFigure, PALETTE, rnd, SURFACE_GLYPH } from './art.js';

const TEX = 36; // static-layer pixels per tile (before DPR)
const RING_R = [RINGS[0].r0, ...RINGS.slice(0, -1).map((r) => r.r1), R.OUTER_YARD + 0.1]; // drawn ring edges
const EDGE = RING_R.at(-1);
const deg2rad = (d) => (d * Math.PI) / 180;

export class Renderer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.area = { x: 0, y: 0, w: 300, h: 300 };
    this.zoom = 1; this.panX = 0; this.panY = 0; this.follow = null; this.overview = false;
    this.static = null; this.staticKey = '';
    this.visKey = ''; this.vis = null;
    this.tokens = new Map(); // pid -> {x, y}
    this.rain = [];
    this.reduced = false;
    this.rainLevel = 1; this.rainNow = 1; this.flash = null;
    this.resize();
  }

  resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.dpr = dpr;
    const w = window.innerWidth, h = window.innerHeight;
    this.canvas.width = Math.round(w * dpr); this.canvas.height = Math.round(h * dpr);
    this.vw = w; this.vh = h;
  }
  setArea(r) { this.area = { x: r.x, y: r.y, w: Math.max(50, r.width ?? r.w), h: Math.max(50, r.height ?? r.h) }; }
  /** Zoom that makes tiles comfortably large (about 38px on phones, more on big screens). */
  closeZoom() {
    const fit = Math.min(this.area.w, this.area.h) / (SIZE + 0.6);
    const target = Math.max(38, Math.min(this.vw, this.vh) / 22);
    return Math.max(1, Math.min(9, target / fit));
  }
  resetCamera(mode = 'close') {
    this.zoom = mode === 'fit' ? 1 : this.closeZoom();
    this.panX = 0; this.panY = 0; this.follow = null;
    this.overview = mode === 'fit';
  }
  toggleOverview() {
    const keep = this.follow;
    this.resetCamera(this.overview ? 'close' : 'fit');
    if (!this.overview && keep !== null && keep !== undefined) this.centerOn(keep, false);
  }
  pan(dx, dy) { this.follow = null; this.panX += dx; this.panY += dy; this.clampPan(); }
  zoomBy(f, x, y) {
    const before = this.toBoard(x, y);
    this.zoom = Math.max(1, Math.min(10, this.zoom * f));
    this.overview = this.zoom <= 1.01;
    const ts = this.ts();
    const ox0 = this.area.x + this.area.w / 2 - (SIZE / 2) * ts;
    const oy0 = this.area.y + this.area.h / 2 - (SIZE / 2) * ts;
    this.panX = x - before.x * ts - ox0; this.panY = y - before.y * ts - oy0;
    this.follow = null;
    this.clampPan();
  }
  clampPan() {
    const ts = this.ts(), half = (SIZE * ts) / 2;
    const mx = Math.max(0, half - this.area.w / 2 + ts * 2), my = Math.max(0, half - this.area.h / 2 + ts * 2);
    this.panX = Math.max(-mx, Math.min(mx, this.panX)); this.panY = Math.max(-my, Math.min(my, this.panY));
  }
  ts() { return (Math.min(this.area.w, this.area.h) / (SIZE + 0.6)) * this.zoom; }
  origin() {
    const ts = this.ts();
    return { ox: this.area.x + this.area.w / 2 - (SIZE / 2) * ts + this.panX, oy: this.area.y + this.area.h / 2 - (SIZE / 2) * ts + this.panY, ts };
  }
  toBoard(cx, cy) { const { ox, oy, ts } = this.origin(); return { x: (cx - ox) / ts, y: (cy - oy) / ts }; }
  tileAt(cx, cy) {
    const b = this.toBoard(cx, cy);
    const x = Math.floor(b.x), y = Math.floor(b.y);
    return x >= 0 && y >= 0 && x < SIZE && y < SIZE ? idx(x, y) : -1;
  }
  /** Glide the camera so `tile` is centred (no-op in the full-board overview). */
  centerOn(tile, smooth = true) {
    if (tile < 0 || tile === undefined || tile === null) return;
    this.follow = tile;
    if (!smooth) { this.stepCamera(1); }
  }
  stepCamera(k = 0.15) {
    if (this.follow === null || this.follow === undefined || this.overview) return;
    const [x, y] = xy(this.follow);
    const ts = this.ts();
    const tx = -((x + 0.5 - SIZE / 2) * ts), ty = -((y + 0.5 - SIZE / 2) * ts);
    const ox = this.panX, oy = this.panY;
    this.panX = tx; this.panY = ty; this.clampPan();
    const cx = this.panX, cy = this.panY;
    this.panX = ox + (cx - ox) * k; this.panY = oy + (cy - oy) * k;
  }

  // ---------- static layer ----------
  buildStatic(map, role) {
    const key = `${map.seed}:${role}`;
    if (this.staticKey === key) return;
    this.staticKey = key;
    const s = TEX * Math.min(this.dpr, 2);
    const c = this.static || document.createElement('canvas');
    c.width = c.height = SIZE * s;
    const g = c.getContext('2d');
    g.fillStyle = '#05070a'; g.fillRect(0, 0, c.width, c.height);
    const asRoof = role === 'watcher';
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const i = idx(x, y), t = map.type[i];
      if (t === T.OUTSIDE || t === T.TOWER) continue;
      const px = x * s, py = y * s;
      const floorLike = ![T.WALL, T.CRATE].includes(t);
      if (floorLike || t === T.CRATE) {
        const surf = t === T.BUNK ? 'cloth' : t === T.FLOOR || t === T.CRATE ? map.surf[i] : 'concrete';
        drawFloor(g, px, py, s, i, t === T.CRATE ? 'concrete' : surf, map.zone[i], map.roof[i] && !asRoof, asRoof && map.roof[i]);
      }
      if (t === T.BARS) drawBars(g, px, py, s);
      if (t === T.VENT) { g.fillStyle = '#111417'; g.fillRect(px + s * 0.15, py + s * 0.15, s * 0.7, s * 0.7); g.strokeStyle = '#4a525b'; g.lineWidth = s * 0.05;
        for (let k = 1; k < 4; k++) { g.beginPath(); g.moveTo(px + s * 0.2, py + s * (0.15 + 0.175 * k)); g.lineTo(px + s * 0.8, py + s * (0.15 + 0.175 * k)); g.stroke(); } }
    }
    // blocks, drawn top-to-bottom so nearer rows overlap
    for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
      const i = idx(x, y), t = map.type[i];
      if (t === T.WALL) drawBlock(g, x * s, y * s, s, Math.max(1, map.height[i]), i, 'wall');
      else if (t === T.CRATE) drawBlock(g, x * s, y * s, s, 1, i, 'crate');
    }
    // the tower
    const cx = (CENTER + 0.5) * s, cy = (CENTER + 0.5) * s, r = (R.TOWER - 0.1) * s;
    const tg = g.createRadialGradient(cx - r * 0.3, cy - r * 0.4, r * 0.2, cx, cy, r);
    tg.addColorStop(0, '#4a4641'); tg.addColorStop(1, '#1b1a18');
    g.fillStyle = 'rgba(0,0,0,0.5)'; g.beginPath(); g.arc(cx + s * 0.3, cy + s * 0.5, r * 1.05, 0, 6.3); g.fill();
    g.fillStyle = tg; g.beginPath(); g.arc(cx, cy, r, 0, 6.3); g.fill();
    g.strokeStyle = PALETTE.towerRim; g.lineWidth = s * 0.12; g.beginPath(); g.arc(cx, cy, r * 0.96, 0, 6.3); g.stroke();
    g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = s * 0.05;
    for (let k = 0; k < 16; k++) { const a = (k / 16) * Math.PI * 2; g.beginPath(); g.moveTo(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55); g.lineTo(cx + Math.cos(a) * r * 0.92, cy + Math.sin(a) * r * 0.92); g.stroke(); }
    this.static = c;
    this.staticScale = s;
  }

  // ---------- visibility (public: architecture + door state) ----------
  visibility(view) {
    const key = JSON.stringify([view.seed, Object.entries(view.doors).filter(([, d]) => d.open).map(([k]) => k), Object.keys(view.windows), (view.effects || []).filter((e) => e.kind === 'floodlight' && e.until >= view.round).map((e) => e.sector)]);
    if (key === this.visKey) return this.vis;
    const map = view.map;
    const hAt = (b) => (view.doors[b]?.open ? 0 : map.type[b] === T.WINDOW && view.windows[b] ? 0 : map.height[b]);
    const flood = new Set((view.effects || []).filter((e) => e.kind === 'floodlight' && e.until >= view.round).map((e) => e.sector));
    const vis = new Uint8Array(SIZE * SIZE);
    for (let i = 0; i < vis.length; i++) {
      const t = map.type[i];
      if (t === T.OUTSIDE || t === T.TOWER || t === T.WALL || t === T.CRATE) continue;
      const [x, y] = xy(i);
      vis[i] = visibleFromTower(map, i, hAt, flood.has(sectorOf(x, y))) ? 1 : 0;
    }
    this.visKey = key; this.vis = vis;
    return vis;
  }

  // ---------- frame ----------
  draw(f) {
    const { view, role, ui = {}, t = performance.now() } = f;
    const ctx = this.ctx, dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#05070a'; ctx.fillRect(0, 0, this.vw, this.vh);
    if (!view) return;
    const map = view.map;
    this.buildStatic(map, role === 'watcher' ? 'watcher' : 'prisoners');
    this.stepCamera();
    let sx = 0, sy = 0;
    if (this.shakeAt) {
      const dt = t - this.shakeAt.t0;
      if (dt < 450) { const a = (1 - dt / 450) * 14 * this.shakeAt.power; sx = Math.sin(dt / 17) * a; sy = Math.cos(dt / 23) * a; }
      else this.shakeAt = null;
    }
    this.panX += sx; this.panY += sy;
    const { ox, oy, ts } = this.origin();
    this.panX -= sx; this.panY -= sy;
    const P = (tx, ty) => [ox + tx * ts, oy + ty * ts];
    const tc = (i) => { const [x, y] = xy(i); return [ox + (x + 0.5) * ts, oy + (y + 0.5) * ts]; };
    const [tcx, tcy] = P(CENTER + 0.5, CENTER + 0.5);

    // soft ambient glow from the tower behind everything
    const amb = ctx.createRadialGradient(tcx, tcy, ts * 3, tcx, tcy, ts * R.OUTER_YARD * 1.1);
    amb.addColorStop(0, 'rgba(60,48,28,0.55)'); amb.addColorStop(1, 'rgba(5,7,10,0)');
    ctx.fillStyle = amb; ctx.fillRect(0, 0, this.vw, this.vh);

    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(this.static, ox, oy, SIZE * ts, SIZE * ts);

    // light & shadow: what the tower can see is faintly lit, the rest falls into blue shadow
    const vis = this.visibility(view);
    for (let i = 0; i < vis.length; i++) {
      const tt = map.type[i];
      if (tt === T.OUTSIDE || tt === T.TOWER || tt === T.WALL || tt === T.CRATE) continue;
      if (role === 'watcher' && map.roof[i]) continue;
      const [x, y] = xy(i);
      ctx.fillStyle = vis[i] ? PALETTE.lit : PALETTE.shadow;
      ctx.fillRect(ox + x * ts, oy + y * ts, ts + 0.5, ts + 0.5);
    }

    this.drawFeatures(ctx, view, role, ox, oy, ts, t);
    if (role !== 'watcher' && view.floorItems) for (const it of view.floorItems) { const [cx, cy] = tc(it.tile); drawItem(ctx, it.kind, cx, cy, ts * 0.9); }

    // effects visible to this role
    for (const e of view.effects || []) {
      if (e.until < view.round) continue;
      if (e.kind === 'floodlight') this.fillSector(ctx, e.sector, 'rgba(255,236,170,0.10)', tcx, tcy, ts, 'rgba(255,236,170,0.5)');
      if (e.kind === 'echo' && role === 'watcher') this.fillOctant(ctx, e.octant, 'rgba(121,172,208,0.08)', tcx, tcy, ts);
    }

    if (ui.region) { ctx.fillStyle = ui.regionColor || 'rgba(243,216,146,0.16)'; for (const i of ui.region) { const [x, y] = xy(i); ctx.fillRect(ox + x * ts, oy + y * ts, ts, ts); } }
    if (ui.candidates) {
      ctx.strokeStyle = 'rgba(243,216,146,0.9)'; ctx.lineWidth = Math.max(1, ts * 0.08);
      for (const i of ui.candidates) { const [x, y] = xy(i); ctx.strokeRect(ox + x * ts + ts * 0.15, oy + y * ts + ts * 0.15, ts * 0.7, ts * 0.7); }
    }

    const dayish = view.stage === 'day' || view.stage === 'headcount';
    if (view.parcels?.length) for (const pc of view.parcels) this.drawParcel(ctx, ...tc(pc.tile), ts, t);
    if (role !== 'watcher' || dayish) this.drawPrisoners(ctx, view, ui, tc, ts, t, role);
    if (dayish && ui.daySel !== undefined && view.prisoners[ui.daySel]) {
      const [x, y] = tc(view.prisoners[ui.daySel].tile);
      ctx.strokeStyle = '#f3d892'; ctx.lineWidth = Math.max(2, ts * 0.1);
      ctx.beginPath(); ctx.arc(x, y + ts * 0.05, ts * 0.6, 0, 6.3); ctx.stroke();
    }
    if (dayish && ui.dayPath?.length) {
      ctx.save(); ctx.setLineDash([ts * 0.15, ts * 0.2]); ctx.strokeStyle = 'rgba(243,216,146,0.85)'; ctx.lineWidth = Math.max(2, ts * 0.1);
      ctx.beginPath(); ctx.moveTo(...tc(ui.dayPath[0].from)); for (const i of ui.dayPath[0].tiles) ctx.lineTo(...tc(i)); ctx.stroke(); ctx.restore();
    }

    // Day is sunlit; at headcount dusk falls; after lights out everything sits in darkness except what some light reaches.
    if (view.stage === 'day') this.drawSunlight(ctx, t);
    else this.drawDarkness(ctx, view, role, ui, tc, ts, t, tcx, tcy, view.stage === 'headcount' ? 0.42 : this.lightsOutRamp(t));
    if (dayish && !this.reduced) this.drawWedge(ctx, tcx, tcy, ts, (t / 60) % 360, 'rgba(255,240,200,0.05)', 'rgba(255,240,200,0.25)', true); // the harmless daytime drill
    if (role === 'watcher' && view.bedChecks && !dayish) this.drawBedChecks(ctx, view, tc, ts);
    if (role === 'watcher' && view.stashes?.length && !dayish) for (const i of view.stashes) this.drawParcel(ctx, ...tc(i), ts, t, true);
    if (role !== 'watcher' && view.floorItems) this.drawItemGlints(ctx, view, tc, ts, t);
    this.drawDoorMarks(ctx, view, tc, ts);
    if (ui.guide) this.drawGuide(ctx, ui.guide, tc, ts, t);
    if (ui.exits) this.drawExits(ctx, ui.exits, tc, ts, t);
    if (role === 'watcher') this.drawWatcherIntel(ctx, view, ui, tc, ts, t);

    // the eye's wedge preview (watcher only) and cast animations
    if (role === 'watcher' && ui.wedge) this.drawWedge(ctx, tcx, tcy, ts, ui.wedge.deg, 'rgba(243,216,146,0.10)', 'rgba(243,216,146,0.55)', ui.wedge.dash);
    if (role === 'watcher' && ui.feint) this.drawWedge(ctx, tcx, tcy, ts, ui.feint.deg, 'rgba(121,172,208,0.12)', 'rgba(121,172,208,0.7)', true);
    for (const b of ui.beams || []) this.drawBeam(ctx, tcx, tcy, ts, b, t);
    if (ui.lastCasts) for (const c of ui.lastCasts) this.drawWedge(ctx, tcx, tcy, ts, c.centerDeg, 'rgba(255,220,150,0.035)', 'rgba(255,220,150,0.22)', true);

    this.drawEye(ctx, tcx, tcy, ts, role, view, ui, t);
    if (ui.plan) this.drawPlan(ctx, ui.plan, tc, ts, t);
    if (ui.cursor >= 0 && ui.cursor !== undefined) {
      const [x, y] = xy(ui.cursor);
      const pulse = 0.6 + 0.4 * Math.sin(t / 180);
      ctx.strokeStyle = `rgba(243,216,146,${pulse})`; ctx.lineWidth = Math.max(1.5, ts * 0.1);
      ctx.strokeRect(ox + x * ts + 1, oy + y * ts + 1, ts - 2, ts - 2);
    }
    if (ui.marks) for (const m of ui.marks) {
      const [cx, cy] = tc(m.tile);
      ctx.fillStyle = m.color || 'rgba(243,216,146,0.9)'; ctx.font = `700 ${Math.max(9, ts * 0.5)}px system-ui`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(m.text, cx, cy);
    }

    if (ui.exits) this.drawExitArrows(ctx, ui.exits, tc, ts);
    this.drawCompass(ctx, tcx, tcy, ts, role);
    if (!this.reduced) this.drawRain(ctx, t);
  }

  /** Lamp positions: spoke doorways and the yard, fixed per map (decor only). */
  lamps(map) {
    if (this.lampKey === map.seed) return this.lampList;
    const out = [];
    for (const [k, d] of Object.entries(map.doors)) if (d.kind === 'spoke' || d.kind === 'gate') out.push({ tile: +k, r: 2.6 });
    for (let q = 0; q < 8; q++) {
      for (const rr of [(RINGS[2].r0 + RINGS[2].r1) / 2, (RINGS[4].r0 + R.OUTER_YARD) / 2]) {
        const a = deg2rad(22.5 + 45 * q + (rr > RINGS[3].r0 ? 22.5 : 0)), x = Math.round(CENTER + Math.sin(a) * rr), y = Math.round(CENTER - Math.cos(a) * rr);
        const i = idx(x, y);
        if (map.type[i] === T.FLOOR) out.push({ tile: i, r: 2.6 });
      }
    }
    this.lampKey = map.seed; this.lampList = out;
    return out;
  }

  /** 0..1: lights going out block by block (4 clunks), 1 = full night. */
  lightsOutRamp(t) {
    if (!this.lightsOutAt) return 1;
    const k = Math.floor((t - this.lightsOutAt) / 350) + 1;
    return Math.max(0.15, Math.min(1, k / 4));
  }
  drawSunlight(ctx, t) {
    ctx.save();
    ctx.globalCompositeOperation = 'soft-light';
    ctx.fillStyle = 'rgba(255,236,190,0.35)'; ctx.fillRect(0, 0, this.vw, this.vh);
    ctx.restore();
  }
  /** A paper parcel tied with string (contents unknown). */
  drawParcel(ctx, x, y, ts, t, ghost = false) {
    ctx.save();
    ctx.globalAlpha = ghost ? 0.55 : 1;
    ctx.fillStyle = 'rgba(0,0,0,0.35)'; ctx.fillRect(x - ts * 0.26, y - ts * 0.12, ts * 0.56, ts * 0.42);
    ctx.fillStyle = '#b48a5a'; ctx.fillRect(x - ts * 0.3, y - ts * 0.2, ts * 0.56, ts * 0.4);
    ctx.strokeStyle = '#5a3d22'; ctx.lineWidth = Math.max(1, ts * 0.05);
    ctx.beginPath(); ctx.moveTo(x - ts * 0.02, y - ts * 0.2); ctx.lineTo(x - ts * 0.02, y + ts * 0.2); ctx.moveTo(x - ts * 0.3, y); ctx.lineTo(x + ts * 0.26, y); ctx.stroke();
    if (ghost) { ctx.fillStyle = '#f3d892'; ctx.font = `800 ${Math.max(8, ts * 0.35)}px system-ui`; ctx.textAlign = 'center'; ctx.fillText('?', x, y - ts * 0.35); }
    ctx.restore();
  }
  /** The Watcher's last bed check: who was in bed, whose bed was empty. */
  drawBedChecks(ctx, view, tc, ts) {
    const last = new Map();
    for (const b of view.bedChecks) for (const c of b.cells) last.set(c.pid, { ...c, round: b.round });
    for (const [pid, c] of last) {
      const p = view.prisoners[pid];
      if (!p || p.home === undefined) continue;
      const [x, y] = tc(p.home);
      ctx.font = `800 ${Math.max(8, ts * 0.3)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const label = c.present ? `in bed · R${c.round}` : `EMPTY · R${c.round}`;
      const w = ctx.measureText(label).width + 8;
      ctx.fillStyle = 'rgba(6,8,11,0.8)'; ctx.fillRect(x - w / 2, y + ts * 0.45, w, ts * 0.42);
      ctx.fillStyle = c.present ? '#9fe0c2' : '#ff8f86'; ctx.fillText(label, x, y + ts * 0.66);
    }
  }

  drawDarkness(ctx, view, role, ui, tc, ts, t, tcx, tcy, strength = 1) {
    const dpr = this.dpr;
    const c = this.darkCanvas || (this.darkCanvas = document.createElement('canvas'));
    if (c.width !== this.canvas.width || c.height !== this.canvas.height) { c.width = this.canvas.width; c.height = this.canvas.height; }
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0); g.globalCompositeOperation = 'source-over';
    g.clearRect(0, 0, c.width, c.height);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const fe = this.flashEnv(t);
    g.fillStyle = `rgba(2,4,8,${(role === 'watcher' ? 0.78 : 0.86) * (1 - 0.45 * fe) * strength})`;
    g.fillRect(0, 0, this.vw, this.vh);
    g.globalCompositeOperation = 'destination-out';
    const hole = (x, y, r, a = 1) => {
      const grd = g.createRadialGradient(x, y, 0, x, y, r);
      grd.addColorStop(0, `rgba(0,0,0,${a})`); grd.addColorStop(0.55, `rgba(0,0,0,${a * 0.75})`); grd.addColorStop(1, 'rgba(0,0,0,0)');
      g.fillStyle = grd; g.beginPath(); g.arc(x, y, r, 0, 6.3); g.fill();
    };
    hole(tcx, tcy, ts * (R.ATRIUM + (role === 'watcher' ? 2 : 1)), 0.95);
    for (const l of this.lamps(view.map)) {
      const [x, y] = tc(l.tile);
      const fl = 0.85 + 0.15 * Math.sin(t / 230 + l.tile) * Math.sin(t / 510 + l.tile * 3);
      hole(x, y, ts * l.r * fl, 0.8);
    }
    if (role !== 'watcher') {
      for (const p of view.prisoners) {
        if (p.status !== 'free') continue;
        const pos = this.tokens.get(p.id);
        const [x, y] = pos ? [pos.x, pos.y] : tc(p.tile);
        hole(x, y, ts * (view.turnPid === p.id ? 4.4 : 3.3), 0.95);
      }
    } else {
      for (const cl of view.clues) if (cl.exact && cl.round >= view.round - 1) { const [x, y] = tc(cl.tile); hole(x, y, ts * 1.6, 0.7); }
    }
    for (const e of view.effects || []) {
      if (e.kind !== 'floodlight' || e.until < view.round) continue;
      const sr = this.sectorRange(e.sector);
      this.annularPath(g, tcx, tcy, ts, sr.a0, sr.a1, sr.r0, sr.r1); g.fillStyle = 'rgba(0,0,0,0.85)'; g.fill();
    }
    for (const b of ui.beams || []) {
      const k = (t - b.t0) / b.dur;
      if (k <= 0 || k >= 1) continue;
      const fade = k < 0.7 ? Math.min(1, k * 3) : 1 - (k - 0.7) / 0.3;
      this.beamPath(g, tcx, tcy, ts, b.centerDeg, Math.min(1, k * 3));
      g.fillStyle = `rgba(0,0,0,${0.9 * fade})`; g.fill();
    }
    if (ui.plan) for (const st of ui.plan.steps) { const [x, y] = tc(st.tile); hole(x, y, ts * 1.2, 0.6); }
    if (fe > 0.02) this.windowShafts(g, view.map, tc, ts, fe, 'cut');
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(c, 0, 0); ctx.restore();
    if (fe > 0.02) { ctx.save(); ctx.globalCompositeOperation = 'lighter'; this.windowShafts(ctx, view.map, tc, ts, fe, 'light'); ctx.restore(); }
  }

  /** Lightning: a quick double strike envelope (0..1). */
  flashEnv(t) {
    const f = this.flash;
    if (!f || this.reduced) return 0;
    const dt = t - f.t0;
    if (dt < 0 || dt > 900) return 0;
    const a = Math.exp(-dt / 110), b = dt > 170 ? 0.75 * Math.exp(-(dt - 170) / 160) : 0;
    return Math.min(1, (a + b) * f.power);
  }
  strike(t, power = 1) { this.flash = { t0: t, power }; }
  shake(t, power = 1) { this.shakeAt = { t0: t, power }; }

  /** Light falling in through every window, spreading toward the tower. */
  windowShafts(g, map, tc, ts, fe, mode) {
    for (let i = 0; i < map.type.length; i++) {
      if (map.type[i] !== T.WINDOW && map.type[i] !== T.GATE) continue;
      const [wx, wy] = tc(i);
      const [cx, cy] = tc(CENTER * SIZE + CENTER);
      let dx = cx - wx, dy = cy - wy; const len = Math.hypot(dx, dy) || 1; dx /= len; dy /= len;
      const px = -dy, py = dx, L = ts * (map.perimWindows.includes(i) ? 7.5 : 5), w0 = ts * 0.45, w1 = ts * 1.8;
      g.beginPath();
      g.moveTo(wx + px * w0, wy + py * w0); g.lineTo(wx - px * w0, wy - py * w0);
      g.lineTo(wx + dx * L - px * w1, wy + dy * L - py * w1); g.lineTo(wx + dx * L + px * w1, wy + dy * L + py * w1); g.closePath();
      const grd = g.createLinearGradient(wx, wy, wx + dx * L, wy + dy * L);
      if (mode === 'cut') { grd.addColorStop(0, `rgba(0,0,0,${0.95 * fe})`); grd.addColorStop(1, 'rgba(0,0,0,0)'); }
      else { grd.addColorStop(0, `rgba(205,225,255,${0.55 * fe})`); grd.addColorStop(1, 'rgba(205,225,255,0)'); }
      g.fillStyle = grd; g.fill();
    }
  }

  /** Doors stay readable in the dark: a coloured frame by state. */
  drawDoorMarks(ctx, view, tc, ts) {
    const map = view.map;
    for (const [k, d] of Object.entries(view.doors)) {
      const i = +k, tt = map.type[i];
      if (tt === T.SEWER || tt === T.GATE || tt === T.CHUTE) continue; // exits get their own beacon
      const [x, y] = tc(i);
      const sealed = d.sealedUntil >= view.round;
      const col = sealed ? '#e0574f' : d.locked ? '#e2c27a' : d.open ? '#7fc8a9' : '#c99a5b';
      const cell = tt === T.BARDOOR;
      ctx.save();
      ctx.strokeStyle = col; ctx.globalAlpha = cell && !d.locked && !sealed ? 0.55 : 0.95;
      ctx.lineWidth = Math.max(1.5, ts * (cell ? 0.06 : 0.1));
      const r = ts * 0.44;
      ctx.beginPath(); ctx.rect(x - r, y - r, r * 2, r * 2); ctx.stroke();
      if (!cell || d.locked) {
        ctx.fillStyle = col; ctx.globalAlpha = 1;
        if (d.locked) drawPadlock(ctx, x, y, ts * 0.9, col);
        else if (!d.open) { ctx.beginPath(); ctx.arc(x + ts * 0.18, y, Math.max(1.5, ts * 0.06), 0, 6.3); ctx.fill(); }
      }
      ctx.restore();
    }
    for (let i = 0; i < map.type.length; i++) {
      if (map.type[i] !== T.WINDOW || map.perimWindows.includes(i)) continue;
      const [x, y] = tc(i);
      ctx.strokeStyle = view.windows[i] ? 'rgba(127,200,169,0.9)' : 'rgba(127,170,210,0.9)'; ctx.lineWidth = Math.max(1.5, ts * 0.08);
      ctx.setLineDash([ts * 0.12, ts * 0.08]); ctx.strokeRect(x - ts * 0.42, y - ts * 0.42, ts * 0.84, ts * 0.84); ctx.setLineDash([]);
    }
  }

  /** Exit beacons with a label of what each one needs. */
  drawExits(ctx, exits, tc, ts, t) {
    const NEED = { keycard: 'keycard', smash: 'smash it', crowbar: 'crowbar', lock: 'locked' };
    for (const e of exits) {
      const [x, y] = tc(e.tile);
      const pulse = 0.5 + 0.5 * Math.sin(t / 380 + e.tile);
      const open = !e.need;
      const col = open ? '#7fc8a9' : '#f3d892';
      ctx.save();
      const g = ctx.createRadialGradient(x, y, 0, x, y, ts * 1.6);
      g.addColorStop(0, open ? `rgba(127,200,169,${0.45 + 0.25 * pulse})` : `rgba(243,216,146,${0.3 + 0.2 * pulse})`); g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, ts * 1.6, 0, 6.3); ctx.fill();
      ctx.strokeStyle = col; ctx.lineWidth = Math.max(2, ts * 0.1);
      ctx.beginPath(); ctx.arc(x, y, ts * (0.48 + 0.08 * pulse), 0, 6.3); ctx.stroke();
      ctx.fillStyle = col;
      ctx.beginPath(); ctx.moveTo(x, y - ts * 0.26); ctx.lineTo(x + ts * 0.2, y); ctx.lineTo(x + ts * 0.07, y); ctx.lineTo(x + ts * 0.07, y + ts * 0.24);
      ctx.lineTo(x - ts * 0.07, y + ts * 0.24); ctx.lineTo(x - ts * 0.07, y); ctx.lineTo(x - ts * 0.2, y); ctx.closePath(); ctx.fill();
      if (ts >= 14) {
        const label = `EXIT · ${e.label}${e.need ? ` (${NEED[e.need]})` : ''}`;
        ctx.font = `700 ${Math.max(10, Math.min(15, ts * 0.34))}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const w = ctx.measureText(label).width + 10, ly = y - ts * 0.95;
        ctx.fillStyle = 'rgba(6,8,11,0.85)'; ctx.fillRect(x - w / 2, ly - 9, w, 18);
        ctx.fillStyle = open ? '#9fe0c2' : '#f3d892'; ctx.fillText(label, x, ly + 0.5);
      }
      ctx.restore();
    }
  }

  /** When zoomed in, arrows at the board edge point toward exits that are off screen. */
  drawExitArrows(ctx, exits, tc, ts) {
    const a = this.area, pad = 22;
    const cx = a.x + a.w / 2, cy = a.y + a.h / 2;
    const placed = [];
    for (const e of exits) {
      const [x, y] = tc(e.tile);
      if (x >= a.x && x <= a.x + a.w && y >= a.y && y <= a.y + a.h) continue;
      const dx = x - cx, dy = y - cy;
      const k = Math.min((a.w / 2 - pad) / Math.abs(dx || 1e-6), (a.h / 2 - pad) / Math.abs(dy || 1e-6));
      const ax = cx + dx * k, ay = cy + dy * k, ang = Math.atan2(dy, dx);
      ctx.save(); ctx.translate(ax, ay); ctx.rotate(ang);
      ctx.fillStyle = e.need ? 'rgba(243,216,146,0.9)' : 'rgba(127,200,169,0.95)';
      ctx.beginPath(); ctx.moveTo(12, 0); ctx.lineTo(-8, -9); ctx.lineTo(-4, 0); ctx.lineTo(-8, 9); ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.font = '700 11px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(e.label).width + 8;
      const lx = ax - Math.cos(ang) * 22;
      let ly = ay - Math.sin(ang) * 22;
      while (placed.some((q) => Math.abs(q.x - lx) < (q.w + w) / 2 && Math.abs(q.y - ly) < 17)) ly += ly < cy ? 18 : -18;
      placed.push({ x: lx, y: ly, w });
      ctx.fillStyle = 'rgba(6,8,11,0.8)'; ctx.fillRect(lx - w / 2, ly - 8, w, 16);
      ctx.fillStyle = e.need ? '#f3d892' : '#9fe0c2'; ctx.fillText(e.label, lx, ly);
    }
  }

  /** A faint dotted route from the active prisoner to the nearest exit. */
  drawGuide(ctx, guide, tc, ts, t) {
    if (!guide.tiles.length) return;
    const pts = [tc(guide.from), ...guide.tiles.map((i) => tc(i))];
    ctx.save();
    ctx.strokeStyle = 'rgba(127,200,169,0.6)'; ctx.lineWidth = Math.max(1.5, ts * 0.07);
    ctx.setLineDash([ts * 0.12, ts * 0.22]); ctx.lineDashOffset = -t / 60; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(...pts[0]); for (const q of pts.slice(1)) ctx.lineTo(...q); ctx.stroke();
    ctx.restore();
  }

  /** Items keep a faint glint in the dark so they can be found. */
  drawItemGlints(ctx, view, tc, ts, t) {
    for (const it of view.floorItems) {
      const [x, y] = tc(it.tile);
      const a = 0.25 + 0.25 * Math.sin(t / 400 + it.tile);
      ctx.fillStyle = `rgba(243,216,146,${a})`;
      ctx.beginPath(); ctx.arc(x, y, Math.max(1.5, ts * 0.08), 0, 6.3); ctx.fill();
    }
  }

  /** The planned route: a line, noisy steps ringed, exposed steps marked, cost at the end. */
  drawPlan(ctx, plan, tc, ts, t) {
    if (!plan.steps.length) return;
    const pts = [tc(plan.from), ...plan.steps.map((s) => tc(s.tile))];
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    for (let k = 1; k < pts.length; k++) {
      const st = plan.steps[k - 1];
      ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = Math.max(3, ts * 0.22);
      ctx.beginPath(); ctx.moveTo(...pts[k - 1]); ctx.lineTo(...pts[k]); ctx.stroke();
      ctx.strokeStyle = st.ok ? 'rgba(243,216,146,0.95)' : 'rgba(224,87,79,0.95)'; ctx.lineWidth = Math.max(2, ts * 0.12);
      if (!st.ok) ctx.setLineDash([ts * 0.2, ts * 0.15]);
      ctx.beginPath(); ctx.moveTo(...pts[k - 1]); ctx.lineTo(...pts[k]); ctx.stroke();
      ctx.setLineDash([]);
    }
    plan.steps.forEach((st, k) => {
      const [x, y] = pts[k + 1];
      if (st.noisy) {
        const q = ((t / 700) + k * 0.13) % 1;
        ctx.strokeStyle = `rgba(224,87,79,${0.9 * (1 - q)})`; ctx.lineWidth = Math.max(1, ts * 0.05);
        ctx.beginPath(); ctx.arc(x, y, ts * (0.2 + q * 0.35), 0, 6.3); ctx.stroke();
      }
      if (st.exposed) { ctx.fillStyle = 'rgba(255,240,200,0.95)'; ctx.beginPath(); ctx.ellipse(x, y, ts * 0.16, ts * 0.09, 0, 0, 6.3); ctx.fill(); ctx.fillStyle = '#111'; ctx.beginPath(); ctx.arc(x, y, ts * 0.05, 0, 6.3); ctx.fill(); }
    });
    const last = plan.steps.at(-1), [ex, ey] = pts.at(-1);
    ctx.fillStyle = last.ok ? '#f3d892' : '#e0574f';
    ctx.beginPath(); ctx.arc(ex, ey, ts * 0.3, 0, 6.3); ctx.fill();
    ctx.fillStyle = '#14100a'; ctx.font = `800 ${Math.max(9, ts * 0.32)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(`${last.cost}`, ex, ey + 1);
    ctx.restore();
  }

  drawFeatures(ctx, view, role, ox, oy, ts, t) {
    const map = view.map;
    for (const [k, d] of Object.entries(view.doors)) {
      const i = +k, [x, y] = xy(i), px = ox + x * ts, py = oy + y * ts, tt = map.type[i];
      const sealed = d.sealedUntil >= view.round;
      if (tt === T.SEWER) {
        ctx.fillStyle = d.open ? '#000' : '#30363c'; ctx.beginPath(); ctx.arc(px + ts / 2, py + ts / 2, ts * 0.42, 0, 6.3); ctx.fill();
        if (!d.open) { ctx.strokeStyle = '#59626b'; ctx.lineWidth = ts * 0.06; for (let q = -2; q <= 2; q++) { ctx.beginPath(); ctx.moveTo(px + ts * (0.5 + q * 0.14), py + ts * 0.14); ctx.lineTo(px + ts * (0.5 + q * 0.14), py + ts * 0.86); ctx.stroke(); } }
        continue;
      }
      if (tt === T.BARDOOR || tt === T.SOLDOOR) {
        if (!d.open) drawBars(ctx, px, py, ts);
        if (tt === T.SOLDOOR) { ctx.fillStyle = 'rgba(224,87,79,0.2)'; ctx.fillRect(px, py, ts, ts); }
      } else if (tt === T.CHUTE) {
        ctx.fillStyle = d.open || !d.locked ? '#0b0b0b' : '#4b4e52'; ctx.fillRect(px + ts * 0.12, py + ts * 0.12, ts * 0.76, ts * 0.76);
        ctx.strokeStyle = '#8a8f94'; ctx.lineWidth = ts * 0.05; ctx.strokeRect(px + ts * 0.12, py + ts * 0.12, ts * 0.76, ts * 0.76);
      } else if (tt === T.GATE) {
        ctx.fillStyle = PALETTE.gate; ctx.fillRect(px, py - ts * 0.6, ts, ts * 1.4);
        ctx.strokeStyle = '#2b2d30'; ctx.lineWidth = ts * 0.08;
        for (let q = 1; q < 4; q++) { ctx.beginPath(); ctx.moveTo(px + (ts * q) / 4, py - ts * 0.55); ctx.lineTo(px + (ts * q) / 4, py + ts * 0.75); ctx.stroke(); }
        if (!d.locked) { ctx.fillStyle = 'rgba(127,200,169,0.35)'; ctx.fillRect(px, py - ts * 0.6, ts, ts * 1.4); }
      } else if (tt === T.DOOR) {
        if (d.open) { ctx.fillStyle = PALETTE.door; ctx.fillRect(px, py, ts * 0.18, ts); }
        else {
          const e = ts * 0.26 * Math.max(1, map.height[i]);
          ctx.fillStyle = '#2a2219'; ctx.fillRect(px, py - e + ts, ts, e);
          ctx.fillStyle = PALETTE.door; ctx.fillRect(px, py - e, ts, ts);
          ctx.strokeStyle = PALETTE.doorEdge; ctx.lineWidth = Math.max(1, ts * 0.06); ctx.strokeRect(px + ts * 0.1, py - e + ts * 0.1, ts * 0.8, ts * 0.8);
        }
      }
      if (d.locked && tt !== T.SEWER) drawPadlock(ctx, px + ts / 2, py + ts / 2 - (tt === T.DOOR && !d.open ? ts * 0.26 * map.height[i] : 0), ts, tt === T.SOLDOOR ? '#ff8f86' : '#e2c27a');
      if (sealed) {
        ctx.save(); ctx.beginPath(); ctx.rect(px, py - ts * 0.4, ts, ts * 1.4); ctx.clip();
        ctx.strokeStyle = 'rgba(224,87,79,0.85)'; ctx.lineWidth = ts * 0.12;
        for (let q = -2; q < 4; q++) { ctx.beginPath(); ctx.moveTo(px + q * ts * 0.4, py + ts); ctx.lineTo(px + q * ts * 0.4 + ts, py - ts * 0.4); ctx.stroke(); }
        ctx.restore();
      }
    }
    // windows (intact / smashed)
    for (let i = 0; i < map.type.length; i++) {
      if (map.type[i] !== T.WINDOW) continue;
      const [x, y] = xy(i), px = ox + x * ts, py = oy + y * ts;
      const e = ts * 0.26 * Math.max(1, map.height[i]);
      ctx.fillStyle = PALETTE.wallSide[1]; ctx.fillRect(px, py - e + ts, ts, e);
      ctx.fillStyle = PALETTE.wallTop[1]; ctx.fillRect(px, py - e, ts, ts);
      if (view.windows[i]) {
        ctx.fillStyle = '#06080b'; ctx.fillRect(px + ts * 0.15, py - e + ts * 0.15, ts * 0.7, ts * 0.7);
        ctx.fillStyle = PALETTE.glassHi; for (let k = 0; k < 4; k++) { const gx = px + rnd(i, k) * ts, gy = py - e + rnd(i, k + 5) * ts; ctx.fillRect(gx, gy, ts * 0.08, ts * 0.04); }
      } else {
        const g = ctx.createLinearGradient(px, py - e, px + ts, py - e + ts);
        g.addColorStop(0, '#7fa6c6'); g.addColorStop(1, '#2c4a63');
        ctx.fillStyle = g; ctx.fillRect(px + ts * 0.15, py - e + ts * 0.15, ts * 0.7, ts * 0.7);
        ctx.strokeStyle = 'rgba(255,255,255,0.5)'; ctx.lineWidth = Math.max(1, ts * 0.04);
        ctx.beginPath(); ctx.moveTo(px + ts * 0.25, py - e + ts * 0.6); ctx.lineTo(px + ts * 0.55, py - e + ts * 0.25); ctx.stroke();
      }
    }
  }

  annularPath(ctx, cx, cy, ts, a0, a1, r0, r1) {
    // angles in our convention (deg clockwise from north) -> canvas radians
    const c0 = deg2rad(a0 - 90), c1 = deg2rad(a1 - 90);
    ctx.beginPath();
    ctx.arc(cx, cy, r1 * ts, c0, c1);
    ctx.arc(cx, cy, r0 * ts, c1, c0, true);
    ctx.closePath();
  }
  /** The tapered beam: one stepped arc per ring, 90/80/70/60/45 degrees wide (scaled by `grow`). */
  beamPath(ctx, cx, cy, ts, deg, grow = 1) {
    ctx.beginPath();
    for (let k = 0; k < RINGS.length; k++) {
      const half = beamHalf(k) * grow, r0 = RING_R[k], r1 = RING_R[k + 1];
      const c0 = deg2rad(deg - half - 90), c1 = deg2rad(deg + half - 90);
      ctx.moveTo(cx + Math.cos(c0) * r0 * ts, cy + Math.sin(c0) * r0 * ts);
      ctx.arc(cx, cy, r1 * ts, c0, c1);
      ctx.arc(cx, cy, r0 * ts, c1, c0, true);
      ctx.closePath();
    }
  }
  drawWedge(ctx, cx, cy, ts, deg, fill, stroke, dash) {
    this.beamPath(ctx, cx, cy, ts, deg);
    ctx.fillStyle = fill; ctx.fill();
    ctx.save(); if (dash) ctx.setLineDash([ts * 0.4, ts * 0.3]);
    ctx.strokeStyle = stroke; ctx.lineWidth = Math.max(1, ts * 0.07); ctx.stroke(); ctx.restore();
  }
  drawBeam(ctx, cx, cy, ts, b, t) {
    const k = Math.max(0, Math.min(1, (t - b.t0) / b.dur));
    if (k <= 0 || k >= 1) return;
    const grow = Math.min(1, k * 3), fade = k < 0.7 ? 1 : 1 - (k - 0.7) / 0.3;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g = ctx.createRadialGradient(cx, cy, RING_R[0] * ts, cx, cy, EDGE * ts);
    g.addColorStop(0, `rgba(255,232,170,${0.42 * fade})`); g.addColorStop(1, `rgba(255,214,140,${0.12 * fade})`);
    this.beamPath(ctx, cx, cy, ts, b.centerDeg, grow);
    ctx.fillStyle = g; ctx.fill();
    for (let q = 0; q < 40; q++) {
      const r = RING_R[0] + rnd(q, 7 + (b.seed || 1)) * (EDGE - RING_R[0]);
      const ring = Math.max(0, RING_R.findIndex((x) => x > r) - 1);
      const a = b.centerDeg + (rnd(q, b.seed || 1) - 0.5) * 2 * beamHalf(ring) * grow;
      const x = cx + Math.sin(deg2rad(a)) * r * ts, y = cy - Math.cos(deg2rad(a)) * r * ts;
      ctx.fillStyle = `rgba(255,240,200,${0.5 * fade * rnd(q, 3)})`; ctx.fillRect(x, y + Math.sin(t / 300 + q) * ts * 0.1, 1.5, 1.5);
    }
    ctx.restore();
  }
  sectorRange(sector) {
    const ring = Math.floor(sector / 8), oct = sector % 8;
    return { a0: oct * 45 - 22.5, a1: oct * 45 + 22.5, r0: RING_R[ring], r1: RING_R[ring + 1] };
  }
  fillSector(ctx, sector, fill, cx, cy, ts, stroke) {
    const s = this.sectorRange(sector);
    this.annularPath(ctx, cx, cy, ts, s.a0, s.a1, s.r0, s.r1);
    ctx.fillStyle = fill; ctx.fill();
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = Math.max(1, ts * 0.05); ctx.stroke(); }
  }
  fillOctant(ctx, oct, fill, cx, cy, ts, stroke) {
    this.annularPath(ctx, cx, cy, ts, oct * 45 - 22.5, oct * 45 + 22.5, RING_R[0], EDGE);
    ctx.fillStyle = fill; ctx.fill();
    if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = Math.max(1, ts * 0.06); ctx.stroke(); }
  }
  sectorCentroid(sector, cx, cy, ts) {
    const s = this.sectorRange(sector);
    const a = deg2rad((s.a0 + s.a1) / 2), r = (s.r0 + s.r1) / 2;
    return [cx + Math.sin(a) * r * ts, cy - Math.cos(a) * r * ts];
  }

  drawWatcherIntel(ctx, view, ui, tc, ts, t) {
    const { ox, oy } = this.origin();
    const cx = ox + (CENTER + 0.5) * ts, cy = oy + (CENTER + 0.5) * ts;
    const round = view.round;
    // sector-only clues: outline the sector, list who
    const bySector = new Map();
    for (const c of view.clues) {
      const age = round - c.round - (view.phase === 'watcher' ? 0 : 1);
      if (age > 2) continue;
      if (c.exact) continue;
      const k = c.sector;
      if (!bySector.has(k)) bySector.set(k, []);
      bySector.get(k).push({ ...c, age });
    }
    for (const [sec, list] of bySector) {
      const fresh = Math.min(...list.map((c) => c.age));
      this.fillSector(ctx, sec, `rgba(243,216,146,${fresh === 0 ? 0.08 : 0.04})`, cx, cy, ts, `rgba(243,216,146,${fresh === 0 ? 0.45 : 0.2})`);
      const [sx, sy] = this.sectorCentroid(sec, cx, cy, ts);
      const label = [...new Set(list.map((c) => `P${c.pid + 1}${SURFACE_GLYPH[c.surface] || ''}`))].join(' ');
      ctx.font = `700 ${Math.max(9, ts * 0.42)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const w = ctx.measureText(label).width + ts * 0.5;
      ctx.fillStyle = 'rgba(8,10,13,0.8)'; ctx.fillRect(sx - w / 2, sy - ts * 0.35, w, ts * 0.7);
      ctx.fillStyle = fresh === 0 ? '#f3d892' : '#a99a74'; ctx.fillText(label, sx, sy);
    }
    // exact clues
    for (const c of view.clues) {
      if (!c.exact) continue;
      const age = round - c.round - (view.phase === 'watcher' ? 0 : 1);
      if (age > 2) continue;
      const [x, y] = tc(c.tile);
      const a = age <= 0 ? 1 : age === 1 ? 0.6 : 0.3;
      ctx.strokeStyle = `rgba(243,216,146,${a})`; ctx.lineWidth = Math.max(1, ts * 0.07);
      const pr = ts * (0.35 + 0.1 * Math.sin(t / 250));
      ctx.beginPath(); ctx.arc(x, y, pr, 0, 6.3); ctx.stroke();
      ctx.fillStyle = `rgba(243,216,146,${a})`; ctx.font = `700 ${Math.max(8, ts * 0.38)}px system-ui`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(`P${c.pid + 1}`, x, y);
    }
    // last known positions: newest sighting per prisoner
    const last = new Map();
    for (const s of view.sightings) last.set(s.pid, s);
    for (const [pid, s] of last) {
      const p = view.prisoners[pid];
      if (p.status !== 'free') continue;
      const [x, y] = tc(s.tile);
      drawFigure(ctx, x, y, ts * 1.1, p.archetype, { ghost: true, alpha: Math.max(0.25, 1 - (round - s.round) * 0.2) });
      ctx.fillStyle = '#ffb4ae'; ctx.font = `700 ${Math.max(8, ts * 0.34)}px system-ui`; ctx.textAlign = 'center';
      ctx.fillText(`P${pid + 1} · R${s.round}`, x, y - ts * 0.6);
    }
    for (const p of view.prisoners) if (p.status === 'solitary' && p.tile !== null) { const [x, y] = tc(p.tile); drawFigure(ctx, x, y, ts, p.archetype, { alpha: 0.7 }); }
  }

  drawPrisoners(ctx, view, ui, tc, ts, t, role) {
    // own noise ripples from the current round (so prisoners feel their footsteps)
    for (const n of view.noises || []) {
      if (n.round !== view.round || view.phase !== 'prisoners') continue;
      const [x, y] = tc(n.tile);
      const k = ((t / 900) + (n.tile % 7) / 7) % 1;
      ctx.strokeStyle = n.decoy ? `rgba(197,143,214,${1 - k})` : `rgba(224,87,79,${0.8 * (1 - k)})`;
      ctx.lineWidth = Math.max(1, ts * 0.05);
      ctx.beginPath(); ctx.arc(x, y, ts * (0.3 + k * 0.9), 0, 6.3); ctx.stroke();
    }
    for (const p of view.prisoners) {
      if (p.status === 'escaped') continue;
      const target = tc(p.tile);
      let pos = this.tokens.get(p.id);
      if (!pos || ui.snapTokens) pos = { x: target[0], y: target[1] };
      pos.x += (target[0] - pos.x) * 0.3; pos.y += (target[1] - pos.y) * 0.3;
      this.tokens.set(p.id, pos);
      const cur = view.turnPid === p.id && view.phase === 'prisoners';
      if (cur) {
        ctx.strokeStyle = `rgba(243,216,146,${0.55 + 0.45 * Math.sin(t / 200)})`; ctx.lineWidth = Math.max(1.5, ts * 0.09);
        ctx.beginPath(); ctx.arc(pos.x, pos.y + ts * 0.05, ts * 0.52, 0, 6.3); ctx.stroke();
      }
      if (p.hunted > 0 && p.status === 'free') {
        ctx.strokeStyle = `rgba(224,87,79,${0.6 + 0.4 * Math.sin(t / 120)})`; ctx.lineWidth = Math.max(1.5, ts * 0.08);
        ctx.setLineDash([ts * 0.2, ts * 0.12]); ctx.beginPath(); ctx.arc(pos.x, pos.y + ts * 0.05, ts * 0.62, 0, 6.3); ctx.stroke(); ctx.setLineDash([]);
      }
      drawFigure(ctx, pos.x, pos.y, ts * 1.05, p.archetype, { alpha: p.status === 'solitary' ? 0.6 : 1 });
      ctx.font = `700 ${Math.max(8, ts * 0.36)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(0,0,0,0.7)'; ctx.fillText(p.name, pos.x + 1, pos.y - ts * 0.58 + 1);
      ctx.fillStyle = '#efe7d6'; ctx.fillText(p.name, pos.x, pos.y - ts * 0.58);
    }
    // Spotted / caught markers this and last round
    for (const s of view.sightings) {
      if (s.round < view.round - 1) continue;
      const [x, y] = tc(s.tile);
      ctx.strokeStyle = 'rgba(224,87,79,0.8)'; ctx.lineWidth = Math.max(1, ts * 0.06);
      ctx.beginPath(); ctx.moveTo(x - ts * 0.3, y - ts * 0.3); ctx.lineTo(x + ts * 0.3, y + ts * 0.3); ctx.moveTo(x + ts * 0.3, y - ts * 0.3); ctx.lineTo(x - ts * 0.3, y + ts * 0.3); ctx.stroke();
    }
  }

  drawEye(ctx, cx, cy, ts, role, view, ui, t) {
    // The lens glows; prisoners never see which way it faces (shuttered blinds all round).
    const r = ts * R.TOWER * 0.55;
    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, r * 1.8);
    const flicker = 0.85 + 0.15 * Math.sin(t / 700) * Math.sin(t / 1300);
    glow.addColorStop(0, `rgba(255,226,160,${0.55 * flicker})`); glow.addColorStop(1, 'rgba(255,200,120,0)');
    ctx.fillStyle = glow; ctx.beginPath(); ctx.arc(cx, cy, r * 1.8, 0, 6.3); ctx.fill();
    ctx.fillStyle = '#16130f'; ctx.beginPath(); ctx.arc(cx, cy, r, 0, 6.3); ctx.fill();
    // blinds
    ctx.strokeStyle = 'rgba(255,220,150,0.5)'; ctx.lineWidth = Math.max(1, ts * 0.05);
    for (let k = 0; k < 24; k++) {
      const a = (k / 24) * Math.PI * 2 + t / 9000;
      ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r * 0.55, cy + Math.sin(a) * r * 0.55); ctx.lineTo(cx + Math.cos(a) * r * 0.95, cy + Math.sin(a) * r * 0.95); ctx.stroke();
    }
    if (role === 'watcher' && view.watcher) {
      const h = (ui.wedge ? ui.wedge.deg : (view.watcher.pending ?? view.watcher.heading) * 45);
      const a = deg2rad(h - 90);
      ctx.fillStyle = '#f3d892'; ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r * 1.05, cy + Math.sin(a) * r * 1.05);
      ctx.lineTo(cx + Math.cos(a + 0.5) * r * 0.5, cy + Math.sin(a + 0.5) * r * 0.5);
      ctx.lineTo(cx + Math.cos(a - 0.5) * r * 0.5, cy + Math.sin(a - 0.5) * r * 0.5); ctx.closePath(); ctx.fill();
    }
    // lookout readings (prisoners): the two possible headings, faint arrows
    if (role !== 'watcher' && view.lookouts) {
      const lr = view.lookouts.filter((l) => l.round >= view.round - 1).at(-1);
      if (lr) for (const h of lr.headings) {
        const a = deg2rad(h * 45 - 90);
        ctx.strokeStyle = 'rgba(226,211,107,0.8)'; ctx.lineWidth = Math.max(1, ts * 0.1);
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r * 1.2, cy + Math.sin(a) * r * 1.2); ctx.lineTo(cx + Math.cos(a) * r * 2.2, cy + Math.sin(a) * r * 2.2); ctx.stroke();
      }
    }
    ctx.fillStyle = '#fff4d6'; ctx.beginPath(); ctx.arc(cx, cy, r * 0.32 * flicker, 0, 6.3); ctx.fill();
    ctx.fillStyle = '#0a0806'; ctx.beginPath(); ctx.arc(cx, cy, r * 0.13, 0, 6.3); ctx.fill();
  }

  drawCompass(ctx, cx, cy, ts, role) {
    ctx.font = `700 ${Math.max(9, ts * 0.5)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = 'rgba(201,165,90,0.7)';
    const labels = ['N', 'E', 'S', 'W'];
    labels.forEach((l, k) => { const a = deg2rad(k * 90 - 90); ctx.fillText(l, cx + Math.cos(a) * (EDGE + 0.9) * ts, cy + Math.sin(a) * (EDGE + 0.9) * ts); });
    if (role === 'watcher') {
      ctx.font = `600 ${Math.max(8, ts * 0.36)}px system-ui`; ctx.fillStyle = 'rgba(201,165,90,0.45)';
      for (let ring = 0; ring < RINGS.length; ring++) {
        const r = (RING_R[ring] + RING_R[ring + 1]) / 2;
        const a = deg2rad(22.5 - 90 + 2);
        ctx.fillText(RING_NAMES[ring], cx + Math.cos(a) * r * ts, cy + Math.sin(a) * r * ts);
      }
    }
  }

  drawRain(ctx, t) {
    if (this.rain.length === 0) for (let k = 0; k < 150; k++) this.rain.push({ x: Math.random(), y: Math.random(), v: 0.6 + Math.random() * 0.8 });
    this.rainNow += (this.rainLevel - this.rainNow) * 0.02;
    const n = Math.round(this.rain.length * this.rainNow);
    if (n <= 0) return;
    ctx.strokeStyle = `rgba(170,190,215,${0.08 + 0.08 * this.rainNow})`; ctx.lineWidth = 1;
    ctx.beginPath();
    for (const d of this.rain.slice(0, n)) {
      const y = ((d.y + (t / 1000) * d.v) % 1) * this.vh;
      const x = ((d.x + (t / 9000) * d.v) % 1) * this.vw;
      ctx.moveTo(x, y); ctx.lineTo(x - 3, y + 12 * d.v);
    }
    ctx.stroke();
  }
}

export { OCTANTS };
