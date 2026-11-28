// In-game HUD (DOM). Rebuilt from the controller's current view on each change.
import { ARCHETYPES, ITEMS, OCTANTS, RINGS } from '../core/constants.js';
import { sectorLabel } from '../core/geometry.js';
import { SURFACE_GLYPH, SURFACE_NAME } from '../render/art.js';
import { skyFor } from '../game/weather.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const pips = (n, max = 3) => `<span class="pips">${Array.from({ length: max }, (_, k) => `<b class="${k < n ? 'on' : ''}"></b>`).join('')}</span>`;
const meter = (n, max, cls = '') => `<span class="meter ${cls}">${Array.from({ length: max }, (_, k) => `<i class="${k < n ? 'on' : ''}"></i>`).join('')}</span>`;
function mpMeter(mp, plan) {
  const used = plan ? Math.min(plan.total, mp) : 0;
  return `<span class="meter mp">${Array.from({ length: Math.max(mp, 4) }, (_, k) => `<i class="${k < mp - used ? 'on' : k < mp ? 'plan' : ''}"></i>`).join('')}</span>`;
}
const g = (pad, kbd) => `${pad ? `<span class="glyph pad-only">${pad}</span>` : ''}${kbd ? `<span class="glyph kbd-only">${kbd}</span>` : ''}`;

export function buildHud(app) {
  const el = document.createElement('div');
  el.id = 'hud';
  el.innerHTML = `
    <div class="top">
      <button class="btn small" data-act="pause" aria-label="Menu">☰ ${g('Start', 'Esc')}</button>
      <div class="phase"></div><div class="round"></div><div class="spacer"></div>
      <div class="esc-count round"></div>
      <button class="btn small" data-act="recenter" aria-label="Fit board">⤢</button>
    </div>
    <div id="board-area"></div>
    <div class="left"></div>
    <div class="panel"></div>`;
  app.appendChild(el);
  return el;
}

export function updateHud(hud, ctrl) {
  const v = ctrl.prevView;
  if (!v) return;
  const role = ctrl.role();
  const top = hud.querySelector('.top');
  const phaseEl = top.querySelector('.phase'), roundEl = top.querySelector('.round'), escEl = top.querySelector('.esc-count');
  const turnP = v.turnPid !== null ? v.prisoners[v.turnPid] : null;
  phaseEl.textContent = v.phase === 'watcher' ? 'Watcher' : v.phase === 'over' ? 'Morning' : `${turnP ? turnP.name : 'Prisoners'}'s move`;
  const sky = skyFor(v.seed, v.round);
  roundEl.textContent = `R${v.round}/${v.dawn} · ${sky.id[0].toUpperCase() + sky.id.slice(1)}`;
  roundEl.title = `Round ${v.round} of ${v.dawn} (dawn ends the night) · ${sky.label}`;
  const escaped = v.prisoners.filter((p) => p.status === 'escaped').length;
  escEl.textContent = `${escaped}/${v.need} out`;
  escEl.title = `${escaped} escaped; ${v.need} must escape to win`;

  const left = hud.querySelector('.left'), panel = hud.querySelector('.panel');
  const al = (v.effects || []).find((e) => e.kind === 'alarm' && e.until >= v.round);
  let banner = hud.querySelector('.alarm-banner');
  if (al) {
    if (!banner) { banner = document.createElement('div'); banner.className = 'alarm-banner'; hud.appendChild(banner); }
    banner.textContent = al.from > v.round ? `SIRENS: from round ${al.from}, every gaze captures` : `SIRENS: every gaze captures (to round ${al.until})`;
  } else if (banner) banner.remove();
  if (role === 'watcher') {
    const clues = clueLane(v, ctrl);
    left.innerHTML = clues;
    panel.innerHTML = watcherPanel(v, ctrl) + (document.body.classList.contains('portrait') ? `<details class="clue-details" ${ctrl.ui.cluesOpen ? 'open' : ''}><summary class="label" data-act="toggleClues">Clues & sightings</summary>${clues}</details>` : '');
  } else {
    left.innerHTML = teamList(v, ctrl);
    panel.innerHTML = prisonerPanel(v, ctrl);
  }
}

function teamList(v, ctrl) {
  return `<div class="label">Prisoners — ${v.need} must escape</div>` + v.prisoners.map((p) => {
    const st = p.status === 'free' ? (p.hunted > 0 ? '<span class="badge hunted">Hunted</span>' : '') : `<span class="status">${p.status === 'escaped' ? `escaped (${esc(p.exitVia)})` : 'in Solitary'}</span>`;
    return `<div class="who-card"><span class="swatch" style="background:${ARCHETYPES[p.archetype].color}"></span>
      <div><div class="name">${p.name}${ctrl.humanPids.has(p.id) ? '' : ' <span class="status">AI</span>'}</div><div class="arch">${ARCHETYPES[p.archetype].name}</div></div>
      <div>${st}</div><div></div><div>${meter(p.dread, 5)}</div><div></div></div>`;
  }).join('');
}

function prisonerPanel(v, ctrl) {
  const pid = v.turnPid;
  const p = pid !== null ? v.prisoners[pid] : null;
  if (v.phase !== 'prisoners' || !p) return `<div class="msg">The tower is turning…</div>${hintLine(ctrl)}`;
  if (!ctrl.humanCanAct()) return `<div class="who-card"><span class="swatch" style="background:${ARCHETYPES[p.archetype].color}"></span><div class="name">${p.name} is moving…</div></div>`;
  const arch = ARCHETYPES[p.archetype];
  const sk = p.skill;
  const plan = ctrl.planView();
  const moveRow = plan ? `<div class="row"><button class="btn primary" data-act="move">${g('A', 'Enter')} Move (${plan.steps.filter((x) => x.ok).length} step${plan.steps.filter((x) => x.ok).length === 1 ? '' : 's'})</button><button class="btn" data-act="clearPlan">Clear route</button>
    ${plan.steps.some((x) => x.noisy) ? '<span class="status" style="color:#ffb4ae">◎ noisy steps</span>' : ''} ${plan.steps.some((x) => x.exposed) ? '<span class="status">◉ exposed to the tower</span>' : ''}</div>` : '';
  const badges = [p.hunted > 0 ? `<span class="badge hunted">Hunted ${p.hunted}</span>` : '', p.panic ? '<span class="badge panic">PANIC</span>' : '', p.holdStill ? '<span class="badge">Holding still</span>' : ''].join(' ');
  const gaits = ['sneak', 'walk', 'run'].map((gt) => `<button class="btn small ${p.gait === gt ? 'on' : ''}" data-act="gait" data-arg="${gt}" ${p.moved ? 'disabled' : ''}>${gt[0].toUpperCase() + gt.slice(1)}</button>`).join('');
  const items = p.items.length ? p.items.map((k) => `<button class="btn small" data-act="item" data-arg="${k}" title="${esc(ITEMS[k].desc)}">${esc(ITEMS[k].name)}</button>`).join('') : '<span class="status">No items (max 2)</span>';
  const inter = ctrl.interactions().map((o, k) => `<button class="btn" data-act="interact" data-arg="${k}">${esc(o.label)}</button>`).join('');
  const skillBtn = `<button class="btn ${sk.charges ? '' : 'disabled'}" data-act="skill" title="${esc(sk.desc)}">${g('X', '')} ${esc(sk.name)}${pips(sk.charges)}${sk.charges < 3 && sk.eta ? ` <span class="eta">${sk.eta}</span>` : ''}</button>`;
  const targeting = ctrl.ui.mode === 'target' ? `<div class="msg">Choose a tile within 5 for the pebble, then ${g('A', 'Enter')} or tap it. ${g('B', 'Esc')} cancels.</div>` : '';
  const choose = ctrl.ui.mode === 'choose' ? `<div class="label">${esc(ctrl.ui.chooseTitle)}</div><div class="actions">${ctrl.ui.choices.map((c, k) => `<button class="btn" data-act="choice" data-arg="${k}" data-nav>${esc(c.label)}</button>`).join('')}<button class="btn" data-act="cancel" data-nav>Cancel</button></div>` : '';
  return `
    <div class="who-card"><span class="swatch" style="background:${arch.color}"></span>
      <div><div class="name">${p.name} · ${arch.name}</div><div class="arch">${esc(arch.blurb)}</div></div><div>${badges}</div>
      <div class="label">Move</div><div>${mpMeter(p.mp, plan)} <span class="eta">${plan ? `${Math.min(plan.total, p.mp)} of ${p.mp} planned` : p.mp}</span></div><div></div>
      <div class="label">Dread</div><div>${meter(p.dread, 5)}</div><div></div>
    </div>
    <div class="row">${gaits} ${g('LB/RB', '')}</div>
    <div class="row"><span class="label">Items</span> ${items}</div>
    ${moveRow}${exitLine(ctrl)}${targeting}${choose}
    <div class="actions">${inter}${skillBtn}
      <button class="btn" data-act="steady" ${p.moved || p.acted ? 'disabled' : ''} title="Calm down: −2 Dread, ends your turn">Steady</button>
      <button class="btn" data-act="undo" ${ctrl.canUndo() ? '' : 'disabled'}>${g('B', 'Z')} Undo</button>
      <button class="btn primary" data-act="end">${g('RT', 'T')} ${ctrl.ui.armedEnd > performance.now() ? 'Confirm end' : 'End turn'}</button>
    </div>
    <div class="msg ${ctrl.ui.msgErr ? 'err' : ''}">${esc(ctrl.ui.msg || '')}</div>
    ${hintLine(ctrl)}`;
}

function exitLine(ctrl) {
  const NEED = { keycard: 'a keycard', smash: 'a window smash', crowbar: 'a crowbar', lock: 'a lock opened (lockpick, keycard, Tinker or Brute)' };
  const on = ctrl.guideOn !== false;
  const gd = on ? ctrl.exitGuide() : null;
  const text = !on ? 'Exit guide off' : gd ? `Nearest exit: <b>${esc(gd.exit.label)}</b>, about ${gd.steps} moves${gd.needs.length ? ` · needs ${gd.needs.map((n) => `${NEED[n.need]} ${n.have ? '✓' : '<span style="color:#ffb4ae">(find one)</span>'}`).join(', ')}` : ' · open'}` : 'No way out from here yet.';
  return `<div class="row"><span class="status" style="color:#9fe0c2">⇡</span><span class="msg" style="flex:1;color:var(--ink)">${text}</span><button class="btn small ${on ? 'on' : ''}" data-act="guide">Guide ${on ? 'on' : 'off'}</button></div>`;
}

function hintLine(ctrl) {
  if (!ctrl.hints) return '';
  return ctrl.role() === 'watcher'
    ? '<div class="msg">Turn up to 90°, commit, then use one skill. Gaze is real; Feint only looks real.</div>'
    : '<div class="msg">Tap a tile or use the arrows to draw a route, then Move. Nothing is spent until you move. Lit floor is exposed; blue shadow is hidden.</div>';
}

function watcherPanel(v, ctrl) {
  const w = v.watcher;
  if (v.phase !== 'watcher' || !ctrl.humanCanAct()) {
    const turnP = v.turnPid !== null ? v.prisoners[v.turnPid] : null;
    return `<div class="msg">Listening… ${turnP ? `${turnP.name} is moving.` : ''}</div>${hintLine(ctrl)}`;
  }
  if (!w.committed) {
    return `
      <div class="label">Heading ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][w.pending]} — you may turn up to 90°</div>
      <div class="row"><button class="btn" data-act="rotate" data-arg="-1">${g('LB', 'Q')} ⟲ 45°</button>
        <button class="btn primary" data-act="commit">${g('A', 'Enter')} Commit</button>
        <button class="btn" data-act="rotate" data-arg="1">⟳ 45° ${g('RB', 'E')}</button></div>
      <div class="status">Your beam reaches every ring: ${RINGS.map((r) => `${r.id} ${r.width}°`).join(' · ')}</div>
      <div class="msg ${ctrl.ui.msgErr ? 'err' : ''}">${esc(ctrl.ui.msg || '')}</div>${hintLine(ctrl)}`;
  }
  const list = Object.values(w.skills).map((s, k) => {
    const sel = ctrl.ui.skill === s.id;
    const grade = s.lastGrade ? ` <span class="eta">${s.lastGrade}</span>` : '';
    return `<button class="btn ${sel ? 'on' : ''} ${s.charges ? '' : 'disabled'}" data-act="wskill" data-arg="${s.id}" title="${esc(s.desc)}">${g('', String(k + 1))}${esc(s.name)}${pips(s.charges)} <span class="eta">${s.charges >= 3 ? '' : esc(s.label)}</span>${grade}</button>`;
  }).join('');
  let opts = '';
  const sk = ctrl.ui.skill;
  if (sk) {
    const def = w.skills[sk];
    if (sk === 'feint') opts += `<div class="row"><span class="label">Side ${g('◀▶', '')}</span><button class="btn small ${ctrl.ui.side < 0 ? 'on' : ''}" data-act="side" data-arg="-1">45° left</button><button class="btn small ${ctrl.ui.side > 0 ? 'on' : ''}" data-act="side" data-arg="1">45° right</button></div>`;
    if (['voice', 'floodlight', 'echo', 'lockdown'].includes(sk)) opts += `<div class="msg">Tap the board or move the cursor to aim: ${esc(ctrl.targetLabel())}</div>`;
    opts = `<div class="msg">${esc(def.desc)}</div>${opts}<div class="row"><button class="btn primary" data-act="cast">${g('A', 'Enter')} ${sk === 'feint' ? 'Cast Feint' : sk === 'gaze' ? 'Cast Gaze' : sk === 'alarm' ? 'Sound the Alarm' : `Use ${esc(def.name)}`}</button><button class="btn" data-act="cancel">${g('B', 'Esc')} Back</button></div>`;
  }
  return `<div class="label">Committed: ${['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][w.heading]}. One skill ${g('X / ▲▼', '1–6')}</div>
    <div class="actions">${list}<button class="btn" data-act="pass">${g('RT', 'T')} Pass</button></div>${opts}
    <div class="msg ${ctrl.ui.msgErr ? 'err' : ''}">${esc(ctrl.ui.msg || '')}</div>`;
}

function clueLane(v, ctrl) {
  const rows = v.prisoners.map((p) => {
    const st = p.status === 'free' ? (p.hunted > 0 ? `<span class="badge hunted">Hunted</span>` : '') : `<span class="status">${p.status === 'escaped' ? 'escaped' : 'in Solitary'}</span>`;
    const clues = v.clues.filter((c) => c.pid === p.id && c.round >= v.round - 2).slice(-6).reverse();
    const chips = clues.map((c) => {
      const age = v.round - c.round;
      const label = c.exact ? `${SURFACE_GLYPH[c.surface] || ''} exact` : `${SURFACE_GLYPH[c.surface] || ''} ${sectorLabel(c.sector)}`;
      return `<span class="chip ${c.exact ? 'exact' : ''} ${age >= 1 ? 'old' : ''} ${ctrl.ui.clueSel === c.id ? 'sel' : ''}" data-act="clue" data-arg="${c.id}" title="${esc(SURFACE_NAME[c.surface] || c.surface)} · round ${c.round}">${esc(label)}</span>`;
    }).join('') || '<span class="status">silence</span>';
    const last = [...v.sightings].reverse().find((s) => s.pid === p.id);
    return `<div class="clue-row"><div><div class="pid" style="color:${ARCHETYPES[p.archetype].color}">${p.name}</div>${st}</div>
      <div><div class="clue-chips">${chips}</div>${last ? `<div class="status">last seen R${last.round}</div>` : ''}</div></div>`;
  }).join('');
  return `<div class="label">What the tower heard</div><div class="clues">${rows}</div>
    <div class="legend">${Object.entries(SURFACE_GLYPH).slice(1, 7).map(([k, gl]) => `<span>${gl} ${SURFACE_NAME[k]}</span>`).join('')}</div>`;
}

export { esc };
