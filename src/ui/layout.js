// Responsive layout: orientation classes and a UI scale from the viewport.
import { settings } from './settings.js';

export function applyLayout() {
  const vw = window.innerWidth, vh = window.innerHeight;
  const portrait = vh >= vw * 1.05;
  const base = Math.min(vw, vh);
  const auto = Math.max(0.75, Math.min(1.6, base / 720));
  const user = settings.uiScale === 'auto' ? 1 : Number(settings.uiScale) || 1;
  const u = Math.max(0.7, Math.min(2, auto * user));
  document.documentElement.style.setProperty('--u', u.toFixed(3));
  document.body.classList.toggle('portrait', portrait);
  document.body.classList.toggle('landscape', !portrait);
  document.body.classList.toggle('reduced', !!settings.reducedMotion);
  return { vw, vh, portrait, u };
}

/** The rectangle the board may occupy (the #board-area grid cell), in CSS px. */
export function boardRect() {
  const el = document.getElementById('board-area');
  if (el) {
    const r = el.getBoundingClientRect();
    if (r.width > 40 && r.height > 40) return { x: r.left, y: r.top, w: r.width, h: r.height };
  }
  return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
}
