// Menu-style screens. Each returns a DOM element; buttons carry data-nav so a
// gamepad or keyboard can reach everything.
import { ARCHETYPES, ARCHETYPE_ORDER, ITEMS } from '../core/constants.js';
import { WATCHER_SKILLS, WATCHER_SKILL_ORDER, PRISONER_SKILLS } from '../core/skills.js';
import { settings, saveSettings } from './settings.js';
import { esc } from './hud.js';

const el = (html) => { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; };
const g = (pad, kbd) => `${pad ? `<span class="glyph pad-only">${pad}</span>` : ''}${kbd ? `<span class="glyph kbd-only">${kbd}</span>` : ''}`;

export function menuScreen(on) {
  const s = el(`<div class="screen" data-screen="menu">
    <div class="title">OPTICON</div>
    <div class="subtitle">One eye. Six prisoners. Nobody knows where it is looking.</div>
    <div class="menu-list">
      <button class="btn primary" data-nav data-default data-go="solo-prisoners">Escape <span class="hint">play the Prisoners vs AI</span></button>
      <button class="btn" data-nav data-go="solo-watcher">Watch <span class="hint">play the Watcher vs AI</span></button>
      <button class="btn" data-nav data-go="hotseat">Pass &amp; play <span class="hint">2–7 players, one device</span></button>
      <button class="btn" data-nav data-go="howto">How to play</button>
      <button class="btn" data-nav data-go="settings">Settings</button>
      <button class="btn" data-nav data-go="demo">Watch the AI <span class="hint">demo</span></button>
    </div></div>`);
  s.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) on(b.dataset.go); });
  return s;
}

/** Setup for any mode. cfg is mutated; onStart(cfg) begins the game. */
export function setupScreen(mode, onStart, onBack) {
  const n0 = Math.max(1, Math.min(6, settings.lastCount || 4));
  const cfg = {
    mode, seed: (Date.now() % 1000000) >>> 0, difficulty: settings.difficulty || 'medium',
    watcherHuman: mode === 'solo-watcher' || mode === 'hotseat',
    prisoners: ARCHETYPE_ORDER.slice(0, n0).map((a, k) => ({ archetype: a, human: mode === 'hotseat' || (mode === 'solo-prisoners' && k === 0) })),
  };
  if (mode === 'demo') cfg.prisoners.forEach((p) => (p.human = false));
  const s = el(`<div class="screen" data-screen="setup"><div class="card"></div></div>`);
  const card = s.querySelector('.card');
  const title = { 'solo-prisoners': 'Escape the Opticon', 'solo-watcher': 'Become the Watcher', hotseat: 'Pass & play', demo: 'AI demo' }[mode];
  function render() {
    const n = cfg.prisoners.length;
    card.innerHTML = `<h2>${title}</h2>
      <div class="row between"><span class="label">Prisoners</span>
        <div class="row"><button class="btn small" data-nav data-act="fewer">−</button><b style="min-width:2ch;text-align:center">${n}</b><button class="btn small" data-nav data-act="more">+</button></div></div>
      <div class="status">${Math.ceil(n / 2)} must escape before dawn.</div>
      <div class="seat"><span class="who">Eye</span><span class="row">The Watcher <button class="btn small info" data-nav data-act="info" data-k="-1" aria-label="What the Watcher's skills do">?</button></span>
        <button class="btn small ${cfg.watcherHuman ? 'on' : ''}" data-nav data-act="toggleW" ${mode === 'solo-prisoners' || mode === 'demo' ? 'disabled' : ''}>${cfg.watcherHuman ? 'Human' : 'AI'}</button></div>
      ${cfg.prisoners.map((p, k) => `<div class="seat"><span class="who"><span class="swatch" style="background:${ARCHETYPES[p.archetype].color}"></span>P${k + 1}</span>
        <span class="row" style="flex-wrap:nowrap"><button class="btn small" style="flex:1" data-nav data-act="arch" data-k="${k}">${ARCHETYPES[p.archetype].name} · ${PRISONER_SKILLS[ARCHETYPES[p.archetype].skill].name}</button><button class="btn small info" data-nav data-act="info" data-k="${k}" aria-label="What ${ARCHETYPES[p.archetype].name} does">?</button></span>
        <button class="btn small ${p.human ? 'on' : ''}" data-nav data-act="toggleP" data-k="${k}" ${mode === 'demo' || mode === 'solo-watcher' ? 'disabled' : ''}>${p.human ? 'Human' : 'AI'}</button></div>`).join('')}
      <div class="row between" style="margin-top:10px"><span class="label">AI difficulty</span>
        <div class="row">${['easy', 'medium', 'hard'].map((d) => `<button class="btn small ${cfg.difficulty === d ? 'on' : ''}" data-nav data-act="diff" data-arg="${d}">${d[0].toUpperCase() + d.slice(1)}</button>`).join('')}</div></div>
      <div class="row between"><span class="label">Prison layout</span><button class="btn small" data-nav data-act="seed">#${cfg.seed} ↻</button></div>
      <div class="row end" style="margin-top:12px"><button class="btn" data-nav data-act="back">${g('B', 'Esc')} Back</button>
        <button class="btn primary" data-nav data-default data-act="start">${g('A', 'Enter')} Begin the night</button></div>`;
  }
  render();
  /** Skill pop-up for a seat (k = -1 is the Watcher). Closes on its button, B/Esc, or a tap outside. */
  function showInfo(k, from) {
    let body;
    if (k < 0) {
      body = `<h3>The Watcher</h3><p class="status">Each round: turn up to 90°, commit, then use one skill. Skills bank up to 3 charges.</p>
        ${WATCHER_SKILL_ORDER.map((id) => `<p><b>${WATCHER_SKILLS[id].name}</b> <span class="status">recharge ${WATCHER_SKILLS[id].C}</span><br>${esc(WATCHER_SKILLS[id].desc)}</p>`).join('')}`;
    } else {
      const a = ARCHETYPES[cfg.prisoners[k].archetype], sk = PRISONER_SKILLS[a.skill];
      body = `<h3><span class="swatch" style="background:${a.color}"></span>P${k + 1} · ${a.name}</h3><p class="status">${esc(a.blurb)}</p>
        <p><b>${sk.name}</b> <span class="status">recharges in ${sk.C} turns, banks up to 3</span><br>${esc(sk.desc)}</p>
        <p class="status">Tap the name to try another archetype.</p>`;
    }
    const pop = el(`<div class="popover" role="dialog"><div class="card pop-card">${body}<div class="row end"><button class="btn primary" data-nav data-default data-act="popclose">Got it</button></div></div></div>`);
    const close = () => { pop.remove(); s.dispatchEvent(new CustomEvent('refocus', { detail: from })); };
    pop.addEventListener('click', (e) => { if (e.target === pop || e.target.closest('[data-act="popclose"]')) { e.stopPropagation(); close(); } });
    s.appendChild(pop);
    s.dispatchEvent(new CustomEvent('refocus', { detail: pop.querySelector('[data-act="popclose"]') }));
  }
  s.addEventListener('click', (e) => {
    if (e.target.closest('.popover')) return;
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    const k = +b.dataset.k;
    switch (b.dataset.act) {
      case 'more': if (cfg.prisoners.length < 6) { const used = new Set(cfg.prisoners.map((p) => p.archetype)); cfg.prisoners.push({ archetype: ARCHETYPE_ORDER.find((a) => !used.has(a)) || 'ghost', human: mode === 'hotseat' }); } break;
      case 'fewer': if (cfg.prisoners.length > 1) cfg.prisoners.pop(); break;
      case 'toggleW': cfg.watcherHuman = !cfg.watcherHuman; break;
      case 'toggleP': cfg.prisoners[k].human = !cfg.prisoners[k].human; break;
      case 'arch': { const i = ARCHETYPE_ORDER.indexOf(cfg.prisoners[k].archetype); cfg.prisoners[k].archetype = ARCHETYPE_ORDER[(i + 1) % 6]; break; }
      case 'diff': cfg.difficulty = b.dataset.arg; break;
      case 'seed': cfg.seed = (cfg.seed * 1103515245 + 12345) % 1000000; break;
      case 'info': showInfo(k, b); return;
      case 'back': onBack(); return;
      case 'start':
        if (mode === 'solo-prisoners' && !cfg.prisoners.some((p) => p.human)) cfg.prisoners[0].human = true;
        settings.lastCount = cfg.prisoners.length; settings.difficulty = cfg.difficulty; saveSettings();
        onStart(cfg); return;
    }
    const focusedAct = b.dataset.act, focusedK = b.dataset.k;
    render();
    const again = card.querySelector(`[data-act="${focusedAct}"]${focusedK !== undefined ? `[data-k="${focusedK}"]` : ''}`);
    s.dispatchEvent(new CustomEvent('refocus', { detail: again }));
  });
  return s;
}

export function settingsScreen(audio, onBack, onChange) {
  const s = el(`<div class="screen" data-screen="settings"><div class="card"></div></div>`);
  const card = s.querySelector('.card');
  const vol = (bus, label) => `<div class="row between"><span class="label">${label}</span>
    <div class="slider" data-nav data-slider data-bus="${bus}" tabindex="0" style="width:min(60vw,260px);min-height:var(--tap)"><div class="bar"><div class="fill" style="width:${Math.round((audio.getVolume?.(bus) ?? 0.8) * 100)}%"></div></div><b>${Math.round((audio.getVolume?.(bus) ?? 0.8) * 100)}</b></div></div>`;
  function render() {
    card.innerHTML = `<h2>Settings</h2>
      ${vol('master', 'Volume')}${vol('music', 'Music')}${vol('sfx', 'Effects')}
      <div class="row between"><span class="label">Sound</span><button class="btn small ${audio.isMuted?.() ? '' : 'on'}" data-nav data-act="mute">${audio.isMuted?.() ? 'Muted' : 'On'}</button></div>
      <div class="row between"><span class="label">Interface size</span><div class="row">${['auto', '0.85', '1', '1.2', '1.4'].map((v) => `<button class="btn small ${String(settings.uiScale) === v ? 'on' : ''}" data-nav data-act="scale" data-arg="${v}">${v === 'auto' ? 'Auto' : `${Math.round(v * 100)}%`}</button>`).join('')}</div></div>
      <div class="row between"><span class="label">Reduce motion</span><button class="btn small ${settings.reducedMotion ? 'on' : ''}" data-nav data-act="motion">${settings.reducedMotion ? 'On' : 'Off'}</button></div>
      <div class="row between"><span class="label">Hints</span><button class="btn small ${settings.hints ? 'on' : ''}" data-nav data-act="hints">${settings.hints ? 'On' : 'Off'}</button></div>
      <div class="row end" style="margin-top:12px"><button class="btn primary" data-nav data-default data-act="back">${g('B', 'Esc')} Done</button></div>`;
    card.querySelectorAll('[data-slider]').forEach((sl) => {
      const set = (v) => { audio.setVolume?.(sl.dataset.bus, Math.max(0, Math.min(1, v))); const pct = Math.round((audio.getVolume?.(sl.dataset.bus) ?? v) * 100); sl.querySelector('.fill').style.width = `${pct}%`; sl.querySelector('b').textContent = pct; audio.play?.('ui_move'); };
      sl.addEventListener('nudge', (e) => set((audio.getVolume?.(sl.dataset.bus) ?? 0.8) + e.detail * 0.1));
      sl.addEventListener('pointerdown', (e) => { const r = sl.querySelector('.bar').getBoundingClientRect(); set((e.clientX - r.left) / r.width); });
    });
  }
  render();
  s.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'back') { onBack(); return; }
    if (act === 'mute') audio.setMuted?.(!audio.isMuted?.());
    if (act === 'scale') settings.uiScale = b.dataset.arg;
    if (act === 'motion') settings.reducedMotion = !settings.reducedMotion;
    if (act === 'hints') settings.hints = !settings.hints;
    saveSettings(); onChange?.(); render();
    s.dispatchEvent(new CustomEvent('refocus', { detail: card.querySelector(`[data-act="${act}"]${b.dataset.arg ? `[data-arg="${b.dataset.arg}"]` : ''}`) }));
  });
  return s;
}

const HOWTO = [
  ['The Opticon', `<p>A round prison with one tower in the middle. From the tower, <b>the Watcher</b> can look anywhere — but only 90° at a time, and the prisoners never know which way.</p>
    <p><b>Prisoners</b> win if at least half of them escape before <b>dawn</b> (round 20). The Watcher wins otherwise.</p>
    <p>Exits: the <b>gate</b> (keycard), four <b>outer windows</b> (smash, then climb), the <b>sewer grate</b> (crowbar, 2 turns), the <b>laundry chute</b> (locked).</p>`],
  ['Moving and noise', `<p>Each prisoner has <b>4 movement</b> a turn. Doors, vents, windows and ducking past crates cost extra. Heavy items and high Dread slow you.</p>
    <p><b>Sneak</b> costs double and is quiet except on grates and glass. <b>Walk</b> is loud on grates, gravel, puddles and glass. <b>Run</b> gives +2 movement but every step is heard.</p>
    <p>The tower hears <b>what</b> you stepped on and <b>which sector</b> you were in — like a detective with a scanner. If you are inside its real 90° view, it hears the exact tile.</p>`],
  ['Hiding', `<p>The tower is tall: walls and crates cast a <b>gaze shadow</b> behind them. On the board, <b>blue shadow</b> is hidden from the tower; faintly lit floor is exposed.</p>
    <p>The roofed <b>corridor ring</b> is always hidden. A prisoner <b>lying still on a bunk</b> is hidden too.</p>`],
  ['The Watcher', `<p>Each round, after every prisoner has moved: turn up to 90°, <b>commit</b>, then use <b>one skill</b>.</p>
    <p><b>Gaze</b> is real: it lights your 90° wedge at a depth (Near, Mid, Far). <b>Feint</b> is a bluff 45° to one side — prisoners see a cast exactly like a Gaze and feel exposed, but you see nothing.</p>
    <p>Skills bank up to 3 charges; the 2nd takes twice as long, the 3rd four times. Accurate casts recharge faster — but you only learn how fast a round later.</p>`],
  ['Getting caught', `<p>A real Gaze on an uncovered prisoner: <b>Spotted</b>. The Watcher learns the exact tile, and that prisoner is <b>Hunted</b> for the next 2 Watcher turns.</p>
    <p>Hit again while Hunted: <b>Caught</b>, dragged to <b>Solitary</b> (the cell with the red lock), items dropped.</p>
    <p>A free prisoner can open Solitary with a lockpick (1 turn), a keycard, Quick Pick or Shoulder — freeing everyone inside.</p>`],
  ['Dread', `<p>Every cast you are caught in — real or bluff — adds <b>Dread</b>. So does a Voice naming your sector, or a friend caught nearby.</p>
    <p>Dread 3+: −1 movement. Dread 5: <b>Panic</b> — next turn you can only run. Calm down by ending a turn hidden and still, or with <b>Steady</b>.</p>`],
  ['Skills', `<p><b>Watcher:</b> ${WATCHER_SKILL_ORDER.map((id) => `<b>${WATCHER_SKILLS[id].name}</b> — ${esc(WATCHER_SKILLS[id].desc)}`).join('<br>')}</p>
    <p><b>Prisoners:</b> ${ARCHETYPE_ORDER.map((a) => `<b>${ARCHETYPES[a].name}</b> (${PRISONER_SKILLS[ARCHETYPES[a].skill].name}) — ${esc(PRISONER_SKILLS[ARCHETYPES[a].skill].desc)}`).join('<br>')}</p>`],
  ['Items', `<p>${Object.values(ITEMS).map((it) => `<b>${it.name}</b> — ${esc(it.desc)}`).join('<br>')}</p><p>Carry up to 2. Walk onto an item to pick it up.</p>`],
  ['Controls', `<p><b>Touch:</b> tap a tile to plan a route, tap it again to go. Drag to pan, pinch to zoom. Buttons do the rest.</p>
    <p><b>Gamepad:</b> stick/D-pad move · A confirm · B undo/back · X skill · Y items · LB/RB gait or turn · LT/RT depth · RT end turn · Start menu.</p>
    <p><b>Keyboard:</b> WASD/arrows move · Enter confirm · Z undo · X skill · I items · Q/E gait or turn · [ ] depth · T end turn · 1–6 Watcher skills · Esc menu.</p>
    <p><b>Pass &amp; play:</b> when the device must change hands, a black screen hides everything. Hold the button to continue.</p>`],
];

export function howtoScreen(onBack) {
  let page = 0;
  const s = el(`<div class="screen" data-screen="howto"><div class="card help-page"></div></div>`);
  const card = s.querySelector('.card');
  function render() {
    const [t, body] = HOWTO[page];
    card.innerHTML = `<h2>${t}</h2>${body}
      <div class="dots">${HOWTO.map((_, k) => `<i class="${k === page ? 'on' : ''}"></i>`).join('')}</div>
      <div class="row between" style="margin-top:12px">
        <button class="btn" data-nav data-act="prev" ${page === 0 ? 'disabled' : ''}>◀ Back</button>
        <button class="btn" data-nav data-act="close">${g('B', 'Esc')} Close</button>
        <button class="btn primary" data-nav data-default data-act="next">${page === HOWTO.length - 1 ? 'Done' : 'Next ▶'}</button></div>`;
  }
  render();
  s.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    if (b.dataset.act === 'close' || (b.dataset.act === 'next' && page === HOWTO.length - 1)) { onBack(); return; }
    page += b.dataset.act === 'next' ? 1 : -1;
    render();
    s.dispatchEvent(new CustomEvent('refocus', { detail: card.querySelector(`[data-act="${b.dataset.act}"]`) || undefined }));
  });
  s.pageCount = HOWTO.length;
  return s;
}

export function pauseModal(on) {
  const m = el(`<div class="modal" data-screen="pause"><div class="card" style="width:min(92vw,360px)"><h2>Paused</h2>
    <div class="menu-list" style="width:100%">
      <button class="btn primary" data-nav data-default data-go="resume">Resume</button>
      <button class="btn" data-nav data-go="howto">How to play</button>
      <button class="btn" data-nav data-go="settings">Settings</button>
      <button class="btn danger" data-nav data-go="quit">Quit to menu</button></div></div></div>`);
  m.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) on(b.dataset.go); });
  return m;
}

export function gateScreen(to, onPass) {
  const label = to === 'watcher' ? 'the Watcher' : 'the Prisoners';
  const m = el(`<div class="gate" data-screen="gate"><h2>Pass the device to ${label}</h2>
    <div class="subtitle" style="color:var(--dim)">Everyone else: look away.</div>
    <button class="btn primary hold" data-nav data-default data-act="hold" style="min-width:min(80vw,320px)">Hold to continue ${g('A', 'Space')}<span class="fillbar"></span></button></div>`);
  const btn = m.querySelector('[data-act="hold"]'), bar = m.querySelector('.fillbar');
  let start = 0, raf = 0, done = false;
  const HOLD = 800;
  const tick = () => {
    if (!start) return;
    const k = Math.min(1, (performance.now() - start) / HOLD);
    bar.style.width = `${k * 100}%`;
    if (k >= 1 && !done) { done = true; onPass(); return; }
    raf = requestAnimationFrame(tick);
  };
  const begin = () => { if (!start) { start = performance.now(); raf = requestAnimationFrame(tick); } };
  const cancel = () => { start = 0; cancelAnimationFrame(raf); bar.style.width = '0'; };
  btn.addEventListener('pointerdown', begin);
  ['pointerup', 'pointerleave', 'pointercancel'].forEach((ev) => btn.addEventListener(ev, cancel));
  m.holdBegin = begin; m.holdCancel = cancel;
  return m;
}

export function resultsScreen(view, cfg, on) {
  const won = view.winner;
  const watcherSide = cfg.watcherHuman && !cfg.prisoners.some((p) => p.human);
  const youWon = cfg.mode === 'hotseat' || cfg.mode === 'demo' ? null : watcherSide ? won === 'watcher' : won === 'prisoners';
  const full = view.full;
  const rows = full.prisoners.map((p) => `<div class="row between"><span><span class="swatch" style="background:${ARCHETYPES[p.archetype].color}"></span><b>${p.name}</b> ${ARCHETYPES[p.archetype].name}</span>
    <span class="status">${p.status === 'escaped' ? `escaped via ${esc(p.exitVia)}` : p.status === 'solitary' ? 'in Solitary at dawn' : 'still inside at dawn'}</span></div>`).join('');
  const casts = full.casts.filter((c) => c.real).length, feints = full.casts.filter((c) => !c.real).length;
  const s = el(`<div class="screen" data-screen="results"><div class="card">
    <h2>${won === 'prisoners' ? 'The prisoners are gone' : 'The eye kept them'}</h2>
    <p class="subtitle" style="margin:0">${youWon === null ? '' : youWon ? 'You win.' : 'You lose.'} ${esc(view.endReason || '')}</p>
    <div class="results-list">${rows}</div>
    <div class="status">Rounds: ${full.round} · Real gazes: ${casts} · Feints: ${feints} · Clues heard: ${full.clues.length} · Spotted: ${full.sightings.filter((x) => x.kind === 'spotted').length}</div>
    <div class="row end" style="margin-top:12px"><button class="btn" data-nav data-go="menu">Menu</button>
      <button class="btn" data-nav data-go="reveal">See the board</button>
      <button class="btn primary" data-nav data-default data-go="again">Play again</button></div></div></div>`);
  s.addEventListener('click', (e) => { const b = e.target.closest('[data-go]'); if (b) on(b.dataset.go); });
  return s;
}
