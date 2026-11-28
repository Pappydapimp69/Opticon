// Spatial focus navigation for menus, so every screen works on a gamepad or
// keyboard. Elements opt in with [data-nav]. A [data-slider] element takes
// left/right as nudges instead of moving focus.

let root = null;
let current = null;

export function setFocusRoot(el, initial) {
  root = el;
  current = null;
  const first = initial || (el && el.querySelector('[data-nav][data-default]')) || (el && el.querySelector('[data-nav]'));
  focusEl(first);
}
export const focusRoot = () => root;
export const focused = () => current;

function focusEl(el) {
  if (current) current.classList.remove('focused');
  current = el || null;
  if (current) {
    current.classList.add('focused');
    current.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }
}

function candidates() {
  if (!root) return [];
  return [...root.querySelectorAll('[data-nav]')].filter((e) => !e.disabled && !e.classList.contains('disabled') && e.offsetParent !== null);
}

export function moveFocus(dir) {
  const list = candidates();
  if (!list.length) return false;
  if (!current || !list.includes(current)) { focusEl(list[0]); return true; }
  if (current.dataset.slider !== undefined && (dir === 'left' || dir === 'right')) {
    current.dispatchEvent(new CustomEvent('nudge', { detail: dir === 'left' ? -1 : 1 }));
    return true;
  }
  const a = current.getBoundingClientRect();
  const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
  let best = null, bestScore = Infinity;
  for (const el of list) {
    if (el === current) continue;
    const b = el.getBoundingClientRect();
    const bx = b.left + b.width / 2, by = b.top + b.height / 2;
    const dx = bx - ax, dy = by - ay;
    let main, cross;
    if (dir === 'up') { main = -dy; cross = Math.abs(dx); }
    else if (dir === 'down') { main = dy; cross = Math.abs(dx); }
    else if (dir === 'left') { main = -dx; cross = Math.abs(dy); }
    else { main = dx; cross = Math.abs(dy); }
    if (main <= 2) continue;
    const score = main + cross * 2.2;
    if (score < bestScore) { bestScore = score; best = el; }
  }
  if (!best && (dir === 'down' || dir === 'up')) {
    // wrap vertically
    const sorted = list.slice().sort((p, q) => p.getBoundingClientRect().top - q.getBoundingClientRect().top);
    best = dir === 'down' ? sorted[0] : sorted[sorted.length - 1];
  }
  if (best) focusEl(best);
  return !!best;
}

export function activateFocus() {
  if (!current) return false;
  current.click();
  return true;
}
