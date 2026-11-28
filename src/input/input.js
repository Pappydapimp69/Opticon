// One intent layer for keyboard, mouse, touch and gamepad.
// Every device emits onIntent(name, arg). Names:
//   up down left right confirm back skill item prev next ltrig rtrig pause info end
//   tap {x,y} (board pointer), pan {dx,dy}, zoom {factor, x, y}, any (first input of any kind)
// The last device used is mirrored on <body> as .keyboard / .gamepad / .touch / .pointer so
// on-screen hints follow the player's hands.

const listeners = new Set();
export function onIntent(fn) { listeners.add(fn); return () => listeners.delete(fn); }
function emit(name, arg) { for (const fn of [...listeners]) fn(name, arg); }

let device = 'pointer';
export const lastDevice = () => device;
function setDevice(d) {
  if (d === device) return;
  device = d;
  const b = document.body;
  b.classList.remove('keyboard', 'gamepad', 'touch', 'pointer');
  b.classList.add(d);
  emit('device', d);
}

const KEYMAP = {
  ArrowUp: 'up', KeyW: 'up', ArrowDown: 'down', KeyS: 'down', ArrowLeft: 'left', KeyA: 'left', ArrowRight: 'right', KeyD: 'right',
  Enter: 'confirm', Space: 'confirm', KeyF: 'confirm', Escape: 'pause', Backspace: 'back', KeyZ: 'back',
  KeyX: 'skill', KeyI: 'item', KeyQ: 'prev', KeyE: 'next', BracketLeft: 'ltrig', BracketRight: 'rtrig',
  KeyH: 'info', Tab: 'next', KeyT: 'end',
};

const held = new Set();
let attached = false;

export function attachInput(canvas) {
  if (attached) return; attached = true;
  document.body.classList.add('pointer');

  window.addEventListener('keydown', (e) => {
    if (/^F\d+$/.test(e.key)) return; // F-keys pass through to the browser
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    setDevice('keyboard');
    emit('any');
    if (held.has(e.code)) { e.preventDefault(); return; } // ignore auto-repeat
    held.add(e.code);
    if (/^Digit[1-7]$/.test(e.code)) { emit('slot', +e.code.slice(5) - 1); e.preventDefault(); return; }
    const name = KEYMAP[e.code];
    if (name) {
      e.preventDefault();
      if (name === 'next' && e.shiftKey) emit('prev'); else emit(name);
    }
  });
  window.addEventListener('keyup', (e) => held.delete(e.code));
  window.addEventListener('blur', () => held.clear());

  // Pointer & touch on the board canvas: tap, drag to pan, pinch / wheel to zoom.
  const pts = new Map();
  let downAt = null, moved = false, pinch = null;
  canvas.addEventListener('pointerdown', (e) => {
    setDevice(e.pointerType === 'touch' ? 'touch' : 'pointer');
    emit('any');
    canvas.setPointerCapture?.(e.pointerId);
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 1) { downAt = { x: e.clientX, y: e.clientY, t: performance.now() }; moved = false; }
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), cx: (a.x + b.x) / 2, cy: (a.y + b.y) / 2 };
      moved = true;
    }
  });
  canvas.addEventListener('pointermove', (e) => {
    const prev = pts.get(e.pointerId);
    if (!prev) return;
    const cur = { x: e.clientX, y: e.clientY };
    pts.set(e.pointerId, cur);
    if (pts.size === 2 && pinch) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
      if (pinch.d > 0) emit('zoom', { factor: d / pinch.d, x: cx, y: cy });
      emit('pan', { dx: cx - pinch.cx, dy: cy - pinch.cy });
      pinch = { d, cx, cy };
      return;
    }
    if (downAt && Math.hypot(cur.x - downAt.x, cur.y - downAt.y) > 10) moved = true;
    if (moved && pts.size === 1) emit('pan', { dx: cur.x - prev.x, dy: cur.y - prev.y });
  });
  const up = (e) => {
    const had = pts.has(e.pointerId);
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (had && pts.size === 0 && !moved && downAt) emit('tap', { x: e.clientX, y: e.clientY });
    if (pts.size === 0) downAt = null;
  };
  canvas.addEventListener('pointerup', up);
  canvas.addEventListener('pointercancel', (e) => { pts.delete(e.pointerId); pinch = null; downAt = null; });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    emit('zoom', { factor: Math.exp(-e.deltaY * 0.0015), x: e.clientX, y: e.clientY });
  }, { passive: false });
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  window.addEventListener('pointerdown', (e) => { setDevice(e.pointerType === 'touch' ? 'touch' : 'pointer'); emit('any'); }, true);

  requestAnimationFrame(pollPads);
}

// ---------- gamepad ----------
// Follow whichever pad shows activity; edge-triggered buttons; one pulse per
// stick push with hysteresis (fire > 0.6, re-arm < 0.35); D-pad and stick are
// the same directions. Standard mapping indices.
const BTN = { 0: 'confirm', 1: 'back', 2: 'skill', 3: 'item', 4: 'prev', 5: 'next', 6: 'ltrig', 7: 'rtrig',
  8: 'info', 9: 'pause', 12: 'up', 13: 'down', 14: 'left', 15: 'right' };
let activePad = null;
const prevButtons = new Map();
const stickArmed = { x: true, y: true };
let repeatAt = 0, repeatDir = null;

const padDirs = new Map(); // pad index -> held direction 'N'|'E'|'S'|'W'|null (for free-roam walking)
const padSeen = new Set();
function heldDir(p) {
  const b = (i) => !!(p.buttons[i] && (p.buttons[i].pressed || p.buttons[i].value > 0.5));
  if (b(12)) return 'N'; if (b(13)) return 'S'; if (b(14)) return 'W'; if (b(15)) return 'E';
  const [ax = 0, ay = 0] = p.axes;
  if (Math.max(Math.abs(ax), Math.abs(ay)) < 0.5) return null;
  return Math.abs(ax) > Math.abs(ay) ? (ax > 0 ? 'E' : 'W') : (ay > 0 ? 'S' : 'N');
}
/** Every connected pad's held walking direction, for the free-roam day (one pad per prisoner). */
export function padStates() {
  return [...padSeen].sort((a, b) => a - b).map((index) => ({ index, dir: padDirs.get(index) ?? null }));
}
/** Held arrow/WASD keys as a direction (keyboard walking by day). */
export function keyDir() {
  if (held.has('ArrowUp') || held.has('KeyW')) return 'N';
  if (held.has('ArrowDown') || held.has('KeyS')) return 'S';
  if (held.has('ArrowLeft') || held.has('KeyA')) return 'W';
  if (held.has('ArrowRight') || held.has('KeyD')) return 'E';
  return null;
}

function pollPads(t) {
  requestAnimationFrame(pollPads);
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  for (const p of pads) {
    if (!p) continue;
    padDirs.set(p.index, heldDir(p));
    const prev = prevButtons.get(p.index) || [];
    const now = p.buttons.map((b) => b.pressed || b.value > 0.5);
    if (now.some(Boolean) || p.axes.some((a) => Math.abs(a) > 0.6)) padSeen.add(p.index);
    if (now.some((v, i) => v && !prev[i])) emit('padpress', { pad: p.index, buttons: now.map((v, i) => v && !prev[i]) });
    const anyPress = now.some((v, i) => v && !prev[i]);
    const anyAxis = p.axes.some((a) => Math.abs(a) > 0.6);
    if (anyPress || anyAxis) activePad = p.index;
    if (p.index !== activePad) { prevButtons.set(p.index, now); continue; }
    now.forEach((v, i) => {
      if (v && !prev[i]) {
        setDevice('gamepad'); emit('any');
        const name = BTN[i];
        if (name) { emit(name); if (['up', 'down', 'left', 'right'].includes(name)) { repeatDir = name; repeatAt = t + 420; } }
      }
      if (!v && prev[i] && repeatDir === BTN[i]) repeatDir = null;
    });
    // held D-pad repeats slowly (menus and cursor)
    if (repeatDir && t > repeatAt) { emit(repeatDir); repeatAt = t + 150; }
    prevButtons.set(p.index, now);
    const [ax = 0, ay = 0, rx = 0, ry = 0] = p.axes;
    if (stickArmed.x && Math.abs(ax) > 0.6) { stickArmed.x = false; setDevice('gamepad'); emit(ax > 0 ? 'right' : 'left'); }
    if (!stickArmed.x && Math.abs(ax) < 0.35) stickArmed.x = true;
    if (stickArmed.y && Math.abs(ay) > 0.6) { stickArmed.y = false; setDevice('gamepad'); emit(ay > 0 ? 'down' : 'up'); }
    if (!stickArmed.y && Math.abs(ay) < 0.35) stickArmed.y = true;
    if (Math.abs(rx) > 0.2 || Math.abs(ry) > 0.2) emit('pan', { dx: -rx * 9, dy: -ry * 9 });
  }
}

/** Is a gamepad button currently held (for hold-to-confirm)? */
export function isPadHeld(btnIndex) {
  const pads = navigator.getGamepads ? navigator.getGamepads() : [];
  const p = pads && activePad !== null ? pads[activePad] : null;
  return !!(p && p.buttons[btnIndex] && p.buttons[btnIndex].pressed);
}
export const isKeyHeld = (code) => held.has(code);
