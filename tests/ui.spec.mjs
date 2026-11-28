// Browser UI checks with Playwright on Chromium. Run: node tests/ui.spec.mjs [--shots DIR]
// Uses the pre-installed browser (PLAYWRIGHT_CHROMIUM or Playwright's own).
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { serve } from '../tools/serve.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const shotsArg = process.argv.indexOf('--shots');
const SHOTS = shotsArg > 0 ? process.argv[shotsArg + 1] : null;
if (SHOTS) mkdirSync(SHOTS, { recursive: true });

let failures = 0;
const check = (ok, msg) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`); if (!ok) failures++; };

const server = await serve(0);
const base = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM || undefined });

async function open(viewport, { pad = false, query = '' } = {}) {
  const ctx = await browser.newContext({ viewport, deviceScaleFactor: 1, hasTouch: viewport.width < 900 });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  if (pad) {
    await page.addInitScript((count) => {
      const mk = (index) => ({ index, id: `Test pad ${index}`, connected: true, mapping: 'standard', axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0 })) });
      const pads = Array.from({ length: count }, (_, k) => mk(k));
      window.__pad = pads[0]; window.__pads = pads;
      navigator.getGamepads = () => pads;
    }, pad === true ? 1 : pad);
  }
  await page.goto(base + query);
  return { page, ctx, errors };
}
async function padPress(page, i) {
  await page.evaluate((i) => { window.__pad.buttons[i] = { pressed: true, value: 1 }; }, i);
  await page.waitForTimeout(80);
  await page.evaluate((i) => { window.__pad.buttons[i] = { pressed: false, value: 0 }; }, i);
  await page.waitForTimeout(120);
}
const mode = (page) => page.evaluate(() => window.__opticon.mode);
/** Through the day: press Ready in the cell, then again at headcount, until lights out. */
async function skipDay(page) {
  for (let k = 0; k < 40; k++) {
    const st = await page.evaluate(() => window.__opticon.ctrl.game.s.stage);
    if (st === 'night') return true;
    const b = await page.$('[data-act="ready"]:not([disabled])');
    if (b) await b.click().catch(() => {});
    await page.waitForTimeout(250);
  }
  return false;
}
async function layoutOk(page, label) {
  const r = await page.evaluate(() => {
    const over = document.scrollingElement.scrollWidth > window.innerWidth + 1;
    const offscreen = [...document.querySelectorAll('#app .btn')].filter((b) => b.offsetParent !== null).filter((b) => {
      const q = b.getBoundingClientRect();
      return q.right > window.innerWidth + 1 || q.left < -1;
    }).length;
    const small = [...document.querySelectorAll('#app .btn')].filter((b) => b.offsetParent !== null)
      .map((b) => b.getBoundingClientRect()).filter((q) => q.height > 0 && Math.min(q.height, q.width) < 40).length;
    return { over, offscreen, small };
  });
  check(!r.over && r.offscreen === 0, `${label}: no horizontal overflow (offscreen buttons: ${r.offscreen})`);
  check(r.small === 0, `${label}: every visible button is at least 40px (small: ${r.small})`);
}

// 1. Splash waits for input; input reaches the menu without clicking through it.
{
  const { page, ctx, errors } = await open({ width: 390, height: 844 });
  await page.waitForTimeout(7000);
  check(await mode(page) === 'splash', 'splash does not auto-advance after 7 s');
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  check(await mode(page) === 'menu', 'one key press opens the menu and does not also activate a menu item');
  check(errors.length === 0, `no console errors on splash/menu ${errors.join(' | ')}`);
  await ctx.close();
}

// 2. Gamepad reaches the menus.
{
  const { page, ctx, errors } = await open({ width: 1280, height: 720 }, { pad: true });
  await page.waitForTimeout(500);
  await padPress(page, 0);
  await page.waitForTimeout(400);
  check(await mode(page) === 'menu', 'gamepad A leaves the splash');
  await padPress(page, 13); // down
  await padPress(page, 0); // A
  await page.waitForTimeout(200);
  const screen = await page.evaluate(() => document.querySelector('[data-screen]')?.dataset.screen);
  check(screen === 'setup', `gamepad down + A opens the second menu item (got ${screen})`);
  const title = await page.evaluate(() => document.querySelector('.card h2')?.textContent);
  check(title === 'Become the Watcher', `second item is the Watcher setup (${title})`);
  await padPress(page, 1); // B
  await page.waitForTimeout(200);
  check(await mode(page) === 'menu', 'gamepad B goes back to the menu');
  for (const i of [13, 13, 13]) await padPress(page, i);
  await padPress(page, 0); // How to play
  await page.waitForTimeout(150);
  const how = await page.evaluate(() => document.querySelector('[data-screen]')?.dataset.screen);
  check(how === 'howto', `gamepad reaches How to play (${how})`);
  await padPress(page, 1);
  check(errors.length === 0, `no console errors with gamepad ${errors.join(' | ')}`);
  await ctx.close();
}

// 3. Layout at phone, tablet and desktop sizes, portrait and landscape.
const VIEWPORTS = [[390, 844], [844, 390], [768, 1024], [1920, 1080], [2560, 1440]];
for (const [w, h] of VIEWPORTS) {
  const { page, ctx, errors } = await open({ width: w, height: h });
  await page.waitForTimeout(300);
  await page.keyboard.press('Enter');
  await page.waitForTimeout(400);
  await layoutOk(page, `${w}x${h} menu`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/menu-${w}x${h}.png` });
  await page.click('[data-go="solo-prisoners"]');
  await page.waitForTimeout(200);
  await layoutOk(page, `${w}x${h} setup`);
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => window.__opticon.mode === 'game' && window.__opticon.ctrl);
  await page.waitForTimeout(1200);
  await layoutOk(page, `${w}x${h} game`);
  const area = await page.evaluate(() => { const r = document.getElementById('board-area').getBoundingClientRect(); return { w: r.width, h: r.height }; });
  check(Math.min(area.w, area.h) >= Math.min(w, h) * 0.4, `${w}x${h}: board area is usable (${Math.round(area.w)}x${Math.round(area.h)})`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/game-${w}x${h}.png` });
  check(errors.length === 0, `${w}x${h}: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}

// 4. Pass-and-play: the gate hides the Watcher's view until the hold completes.
{
  const { page, ctx, errors } = await open({ width: 844, height: 390 }, { query: '?dayspeed=20' });
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.click('[data-go="hotseat"]');
  for (let k = 0; k < 3; k++) await page.click('[data-act="fewer"]');
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => window.__opticon.ctrl);
  await page.waitForTimeout(300);
  check(await skipDay(page), 'pass-and-play: Ready twice takes the day to lights out');
  await page.waitForTimeout(300);
  const lo = await page.evaluate(() => ({ gate: !!window.__opticon.gate, to: window.__opticon.ctrl.gate?.to }));
  check(lo.gate && lo.to === 'prisoners', `at lights out the screen goes black before parcels are unwrapped (${JSON.stringify(lo)})`);
  await page.keyboard.down('Space'); await page.waitForTimeout(1100); await page.keyboard.up('Space');
  await page.waitForTimeout(300);
  await page.click('[data-act="end"]'); await page.click('[data-act="end"]');
  await page.waitForTimeout(500);
  const g = await page.evaluate(() => ({ gate: !!window.__opticon.gate, shown: window.__opticon.ctrl.displayed, skills: !!document.querySelector('[data-act="wskill"],[data-act="commit"]') }));
  check(g.gate && g.shown === 'prisoners' && !g.skills, `gate is up and the Watcher view is not shown yet (${JSON.stringify(g)})`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/gate.png` });
  await page.keyboard.down('Space'); await page.waitForTimeout(1100); await page.keyboard.up('Space');
  await page.waitForTimeout(300);
  const after = await page.evaluate(() => ({ gate: !!window.__opticon.gate, shown: window.__opticon.ctrl.displayed }));
  check(!after.gate && after.shown === 'watcher', `holding Space passes the device to the Watcher (${JSON.stringify(after)})`);
  await page.keyboard.press('Enter'); // commit
  await page.waitForTimeout(150);
  await page.keyboard.press('Digit1'); // Gaze
  await page.waitForTimeout(150);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/watcher.png` });
  await page.keyboard.press('Enter'); // cast
  await page.waitForTimeout(600);
  const back = await page.evaluate(() => ({ gate: !!window.__opticon.gate, phase: window.__opticon.ctrl.prevView.phase }));
  check(back.gate, `after the Watcher acts, the gate goes up again (${JSON.stringify(back)})`);
  check(errors.length === 0, `hotseat: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}

// 5. A full AI-vs-AI game reaches the results screen with no errors.
{
  const { page, ctx, errors } = await open({ width: 1280, height: 800 }, { query: '?fast' });
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.click('[data-go="demo"]');
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => document.querySelector('[data-screen="results"]'), null, { timeout: 120000 }).catch(() => {});
  const done = await page.evaluate(() => !!document.querySelector('[data-screen="results"]'));
  check(done, 'demo game reaches the results screen');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/results.png` });
  check(errors.length === 0, `demo: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}

// 6. Owner requests: dark map, large tiles, skill pop-ups, routes that cost nothing until confirmed.
{
  const { page, ctx, errors } = await open({ width: 390, height: 844 }, { query: '?dayspeed=20' });
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.click('[data-go="solo-prisoners"]');
  await page.click('[data-act="info"][data-k="0"]');
  await page.waitForTimeout(150);
  const pop = await page.evaluate(() => document.querySelector('.popover')?.textContent || '');
  check(/Hold Still/.test(pop) && /casts treat you as covered/.test(pop), 'setup: the ? button pops up what the skill does');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/skill-popup.png` });
  await page.keyboard.press('Escape'); await page.waitForTimeout(150);
  const after = await page.evaluate(() => ({ pop: !!document.querySelector('.popover'), screen: document.querySelector('[data-screen]')?.dataset.screen }));
  check(!after.pop && after.screen === 'setup', `Esc closes the pop-up and stays on setup (${JSON.stringify(after)})`);
  for (let k = 0; k < 3; k++) await page.click('[data-act="fewer"]');
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => window.__opticon.ctrl);
  check(await skipDay(page), 'solo: the day ends with Ready and lights out follows');
  await page.waitForTimeout(2200);
  const ts = await page.evaluate(() => window.__opticon.renderer.ts());
  check(ts >= 36, `tiles are large on a phone (${ts.toFixed(1)}px)`);
  const lum = await page.evaluate(() => {
    const c = document.getElementById('board'), g = c.getContext('2d');
    const r = document.getElementById('board-area').getBoundingClientRect(), d = window.devicePixelRatio || 1;
    const img = g.getImageData(Math.round(r.left * d), Math.round(r.top * d), Math.round(r.width * d), Math.round(r.height * d)).data;
    let sum = 0, n = 0; for (let i = 0; i < img.length; i += 64) { sum += 0.2126 * img[i] + 0.7152 * img[i + 1] + 0.0722 * img[i + 2]; n++; }
    return sum / n;
  });
  check(lum < 45, `the map is mostly dark (mean brightness ${lum.toFixed(1)} of 255)`);
  const before = await page.evaluate(() => { const p = window.__opticon.ctrl.me(); return { tile: p.tile, mp: p.mp }; });
  let planned = 0;
  for (const key of ['ArrowUp', 'ArrowRight', 'ArrowDown', 'ArrowLeft']) {
    await page.keyboard.press(key); await page.waitForTimeout(60);
    planned = await page.evaluate(() => window.__opticon.ctrl.ui.plan.length);
    if (planned) break;
  }
  const mid = await page.evaluate(() => { const p = window.__opticon.ctrl.me(); return { tile: p.tile, mp: p.mp, plan: window.__opticon.ctrl.ui.plan.length, btn: !!document.querySelector('[data-act="move"]') }; });
  check(mid.plan === 1 && mid.tile === before.tile && mid.mp === before.mp && mid.btn, `an arrow draws a route without moving or spending (${JSON.stringify(mid)})`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/route.png` });
  await page.click('[data-act="move"]'); await page.waitForTimeout(200);
  const done = await page.evaluate(() => { const p = window.__opticon.ctrl.me(); return { tile: p.tile, mp: p.mp, plan: window.__opticon.ctrl.ui.plan.length }; });
  check(done.tile !== before.tile && done.mp < before.mp && done.plan === 0, `Move walks the route and only then spends movement (${JSON.stringify(done)})`);
  check(errors.length === 0, `owner requests: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}

// 7. The day: tap to walk, two gamepads at once, Shakedown at headcount, lights out to the night HUD.
{
  const { page, ctx, errors } = await open({ width: 1280, height: 800 }, { pad: 2, query: '?dayspeed=6' });
  await page.waitForTimeout(400);
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.click('[data-go="hotseat"]');
  await page.click('[data-act="fewer"]'); await page.click('[data-act="fewer"]'); // 2 prisoners
  await page.click('[data-act="toggleW"]'); // Watcher AI
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => window.__opticon.ctrl?.game.s.stage === 'day');
  await page.waitForTimeout(400);
  const plan = await page.evaluate(() => {
    const c = window.__opticon.ctrl;
    return [0, 1].map((pid) => { const p = c.game.s.prisoners[pid]; const door = c.game.map.cells.find((x) => x.bunk === p.home).door; const path = c.dayPath(pid, door); return { pid, from: p.tile, dir: path ? c.dirBetween(p.tile, path[0]) : null }; });
  });
  const BTN = { N: 12, S: 13, W: 14, E: 15 };
  await page.evaluate((plan) => { for (const pl of plan) if (pl.dir) window.__pads[pl.pid].buttons[{ N: 12, S: 13, W: 14, E: 15 }[pl.dir]] = { pressed: true, value: 1 }; }, plan);
  await page.waitForTimeout(1200);
  await page.evaluate(() => { for (const p of window.__pads) for (const b of p.buttons) { b.pressed = false; b.value = 0; } });
  const moved = await page.evaluate((plan) => plan.map((pl) => window.__opticon.ctrl.game.s.prisoners[pl.pid].tile !== pl.from), plan);
  check(moved[0] && moved[1], `two gamepads walk two prisoners at the same time (${JSON.stringify(moved)})`);
  // tap to walk: tap the selected prisoner's bunk
  const tgt = await page.evaluate(() => { const S = window.__opticon, p = S.ctrl.game.s.prisoners[S.ctrl.ui.daySel], o = S.renderer.origin(); const x = p.home % 85, y = Math.floor(p.home / 85); return { x: o.ox + (x + 0.5) * o.ts, y: o.oy + (y + 0.5) * o.ts }; });
  await page.mouse.click(tgt.x, tgt.y);
  await page.waitForTimeout(1500);
  const home = await page.evaluate(() => { const c = window.__opticon.ctrl, p = c.game.s.prisoners[c.ui.daySel]; return p.tile === p.home; });
  check(home, 'tapping a tile by day walks the prisoner there');
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/day-2pads.png` });
  check(errors.length === 0, `day: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}
{
  const { page, ctx, errors } = await open({ width: 1280, height: 800 }, { query: '?dayspeed=16' });
  await page.keyboard.press('Enter'); await page.waitForTimeout(400);
  await page.click('[data-go="solo-watcher"]');
  await page.click('[data-act="start"]');
  await page.waitForFunction(() => window.__opticon.ctrl?.game.s.stage === 'headcount', null, { timeout: 30000 }).catch(() => {});
  const btn = await page.$('[data-act="shakedown"]');
  check(!!btn, 'Watcher: at headcount the Shakedown picker appears');
  if (btn) { await page.locator('[data-act="shakedown"]').first().click({ timeout: 5000 }).catch(() => {}); await page.waitForTimeout(150); }
  const sd = await page.evaluate(() => window.__opticon.ctrl.game.s.shakedown);
  check(!!sd, `the Shakedown searches a cell (${JSON.stringify(sd)})`);
  await page.waitForFunction(() => window.__opticon.ctrl?.game.s.stage === 'night', null, { timeout: 30000 }).catch(() => {});
  await page.waitForTimeout(400);
  const night = await page.evaluate(() => ({ stage: window.__opticon.ctrl.game.s.stage, hunt: window.__opticon.ctrl.game.s.hunt, quiet: /Quiet/.test(document.querySelector('#hud .round')?.textContent || '') }));
  check(night.stage === 'night' && !night.hunt && night.quiet, `lights out reaches the quiet night HUD (${JSON.stringify(night)})`);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/lights-out.png` });
  check(errors.length === 0, `watcher day: no console errors ${errors.join(' | ')}`);
  await ctx.close();
}

await browser.close();
server.close();
console.log(failures ? `\n${failures} check(s) failed` : '\nall UI checks passed');
process.exit(failures ? 1 : 0);
