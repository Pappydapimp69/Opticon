// prisoner-skills.mjs — the Prisoner's own skill row, and custody that holds.
// Drives the real controls in hotseat (one human prisoner, no AI turns to
// race): the skill bar shows Sprint / Listen / Freeze on the Prisoner's turn;
// key 6 Listens and says whether the eye is on your quadrant; key 5 Sprints
// and adds two moves; while held, W/A/S/D plan nothing (planning used to draw
// a path out of the cell that the commit then refused), F explains there is
// no fighting the cuffs; and key 7 Freezes, which ends the turn.
// Run: node game/tests/prisoner-skills.mjs
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, chromiumPath } from "./browser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8329;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css" };
function serve() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end("nf"); return; }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
}
let ok = true;
function check(cond, label) { console.log(cond ? `  ✓ ${label}` : `  ✗ ${label}`); if (!cond) ok = false; }

(async () => {
  const server = serve();
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch({ executablePath: chromiumPath, args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--no-sandbox"] });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await page.keyboard.down("Space"); await page.waitForTimeout(750); await page.keyboard.up("Space");
  await page.waitForTimeout(400);
  await page.click("#playHotseat");
  await page.hover("#btnStart");
  await page.evaluate(() => { window.__startMark = window.__opticon?.game || null; });
  await page.mouse.down();
  await page.waitForFunction(() => !!window.__opticon?.game && window.__opticon.game !== window.__startMark, null, { timeout: 20000 });
  await page.mouse.up();
  await page.evaluate(() => window.__opticon.renderer.skipIntro());
  await page.waitForTimeout(500);

  const state = () => page.evaluate(() => {
    const a = window.__opticon, g = a.game, p = g.prisoners[g.activePrisoner];
    return { turn: g.turn, mp: p.mp, custody: p.custody, staged: a.stagedPath.length, pskills: { ...p.pskills },
      chips: document.querySelectorAll("#skillBar [data-pskill]").length,
      banner: document.getElementById("banner").textContent, hint: document.getElementById("hint").textContent };
  });

  let s = await state();
  check(s.turn === "Prisoner" && s.chips === 3, `the Prisoner's skill row shows Sprint, Listen, Freeze (${s.chips} chips)`);

  await page.keyboard.press("Digit6"); await page.waitForTimeout(250);
  s = await state();
  check(/eye is (ON|NOT on) your quadrant/.test(s.banner), `6 Listens and answers (${JSON.stringify(s.banner)})`);
  check(s.pskills.listen > 0 && s.mp === 3, "listening costs no move and starts its cooldown");

  await page.keyboard.press("Digit5"); await page.waitForTimeout(250);
  s = await state();
  check(s.mp === 5 && s.pskills.sprint > 0, `5 Sprints: two extra moves (${s.mp})`);

  // Custody: planning is refused and F explains.
  await page.evaluate(() => { const g = window.__opticon.game; g.prisoners[g.activePrisoner].custody = 3; window.__opticon.stagedPath = []; });
  for (const k of ["KeyW", "KeyD", "KeyS", "KeyA"]) { await page.keyboard.press(k); await page.waitForTimeout(80); }
  s = await state();
  check(s.staged === 0, `while held, no path can be planned (${s.staged} steps staged)`);
  await page.keyboard.press("KeyF"); await page.waitForTimeout(150);
  s = await state();
  check(/no fighting them/.test(s.hint), `F explains the cuffs hold (${JSON.stringify(s.hint)})`);
  check(s.chips === 3, "the skill row stays visible while held (its chips read as unusable)");

  // Freeze ends the turn (fresh state: free, unmoved, Freeze ready).
  await page.evaluate(() => { const g = window.__opticon.game; const p = g.prisoners[g.activePrisoner]; p.custody = 0; p.stepsThisTurn = 0; });
  await page.keyboard.press("Digit7"); await page.waitForTimeout(400);
  const after = await page.evaluate(() => ({ turn: window.__opticon.game.turn, frozen: window.__opticon.game.prisoners[0].frozen }));
  check(after.turn === "Watcher" && after.frozen, `7 Freezes and ends the turn (turn ${after.turn}, frozen ${after.frozen})`);

  check(errors.length === 0, `no console errors (${errors.length} found)`);
  errors.slice(0, 5).forEach((e) => console.log("    •", e));
  await browser.close(); server.close();
  console.log(ok ? "\n✓ prisoner-skills passed" : "\n✗ prisoner-skills failed");
  process.exit(ok ? 0 : 1);
})();
