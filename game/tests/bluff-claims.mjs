// bluff-claims.mjs — A bluff has to reach the player it is aimed at.
// For a long time the Watcher's claims lived only in the event log, which is
// no longer drawn, and the claim wedge rendered only for the Watcher, so a
// human Prisoner never saw a bluff at all (GPTBS pitfall: removing a HUD
// surface removed every mechanic that only reached players through it).
// Drives the real hotseat path: the Watcher bluffs and double-bluffs with the
// keys, hands the device over, and the Prisoner must then see BOTH claims, as
// claims, and never the true facing; and hear the skills the whole yard
// would notice (dispatched guards), which also lived only in the log.
// Run: node game/tests/bluff-claims.mjs
import { createRequire } from "module";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, chromiumPath } from "./browser.mjs";

const require = createRequire(import.meta.url);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8237;

const MIME = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css" };

function serve() {
  return http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]);
    if (p === "/") p = "/index.html";
    const file = path.join(ROOT, p);
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end("nf"); return;
    }
    res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
    fs.createReadStream(file).pipe(res);
  });
}

let ok = true;
function check(cond, label) {
  console.log(cond ? `  ✓ ${label}` : `  ✗ ${label}`);
  if (!cond) ok = false;
}

(async () => {
  const server = serve();
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch({
    executablePath: chromiumPath,
    args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--no-sandbox"],
  });
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push("PAGEERROR: " + e.message));

  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(400);
  await page.keyboard.down("Space"); await page.waitForTimeout(750); await page.keyboard.up("Space");
  await page.waitForTimeout(500);
  await page.click("#playHotseat");
  await page.waitForTimeout(200);
  await page.hover("#btnStart");
  await page.mouse.down();
  await page.waitForFunction(() => !!window.__opticon?.game, null, { timeout: 20000 });
  await page.mouse.up();
  await page.waitForTimeout(300);
  await page.evaluate(() => window.__opticon.renderer.skipIntro());

  const DIRS = ["North", "East", "South", "West"];
  const state = () => page.evaluate(() => {
    const a = window.__opticon, r = a.renderer;
    return {
      turn: a.game.turn,
      facing: a.game.watcher.facing,
      text: document.getElementById("facingLabel").textContent.trim(),
      shown: !document.getElementById("gazeStat").classList.contains("hidden"),
      gaze: r.gazeMesh.visible,
      bluff1: r.bluffMesh.visible,
      bluff2: r.bluff2Mesh.visible,
      passHidden: document.getElementById("passDevice").classList.contains("hidden"),
    };
  });

  // Prisoner ends their first turn without moving, then hands over.
  check((await state()).text === "?" || !(await state()).shown, "before any bluff the Prisoner sees no claim");
  await page.keyboard.press("Space");
  await page.waitForTimeout(250);
  await page.keyboard.press("KeyQ"); // confirm the pass screen
  await page.waitForTimeout(300);
  let s = await state();
  check(s.turn === "Watcher" && s.passHidden, "the Watcher now holds the device");

  // Bluff two directions that are NOT the true facing, through the keys.
  const others = [0, 1, 2, 3].filter((d) => d !== s.facing);
  const [c1, c2] = [others[0], others[1]];
  await page.keyboard.press(`Digit${c1 + 1}`);
  await page.waitForTimeout(150);
  await page.keyboard.press("Digit5"); // arm Double Bluff
  await page.waitForTimeout(150);
  await page.keyboard.press(`Digit${c2 + 1}`);
  await page.waitForTimeout(150);
  const live = await page.evaluate(() => [window.__opticon.game.watcher.bluff, window.__opticon.game.watcher.bluff2]);
  check(live[0] === c1 && live[1] === c2, `the Watcher's keys set both claims (got ${JSON.stringify(live)})`);

  // And a skill the whole yard would notice: dispatch guards with the keys.
  await page.keyboard.press("Digit9");
  await page.waitForTimeout(150);
  await page.keyboard.press(`Digit${c1 + 1}`);
  await page.waitForTimeout(150);
  const dispatched = await page.evaluate(() => window.__opticon.game.watcher.guards.length);
  check(dispatched > 0, `the Watcher's keys dispatched guards (${dispatched} on the board)`);

  await page.keyboard.press("Space"); // scan & end
  await page.waitForTimeout(300);
  const over = await page.evaluate(() => window.__opticon.game.status !== "playing");
  if (over) {
    console.log("  (game ended on the scan — cannot check the Prisoner's view)");
  } else {
    await page.keyboard.press("KeyQ"); // pass back to the Prisoner
    await page.waitForTimeout(500);
    s = await state();
    check(s.turn === "Prisoner" && s.passHidden, "the Prisoner holds the device again");
    check(s.shown, "the Gaze readout is shown to the Prisoner once there is a claim");
    check(s.text.includes(`claims ${DIRS[c1]} + ${DIRS[c2]}`), `it names both claims (got ${JSON.stringify(s.text)})`);
    check(!s.text.includes(DIRS[s.facing]), `it never names the true facing, ${DIRS[s.facing]} (got ${JSON.stringify(s.text)})`);
    check(s.bluff1 && s.bluff2, `both claim wedges are drawn for the Prisoner (got ${s.bluff1}, ${s.bluff2})`);
    check(!s.gaze, "the true gaze wedge stays hidden from the Prisoner");
    const banner = await page.evaluate(() => ({ text: document.getElementById("banner").textContent, shown: document.getElementById("banner").classList.contains("show") }));
    check(banner.shown && banner.text.includes(`Guards dispatched to the ${DIRS[c1]} quadrant`),
      `the Prisoner is told guards were dispatched (banner ${JSON.stringify(banner.text)})`);
    // Every camera: the claim is the decision, so it must not hide on cycling.
    await page.keyboard.press("KeyV");
    await page.waitForTimeout(400);
    const s2 = await state();
    check(s2.bluff1 && !s2.gaze, "after changing camera: claims still drawn, true gaze still hidden");
  }

  check(errors.length === 0, `no console errors (${errors.length} found)`);
  errors.slice(0, 10).forEach((e) => console.log("    •", e));
  await browser.close();
  server.close();
  console.log(ok ? "\n✓ bluff-claims passed" : "\n✗ bluff-claims failed");
  process.exit(ok ? 0 : 1);
})();
