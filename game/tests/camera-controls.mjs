// camera-controls.mjs — keyboard and gamepad players need a camera too.
// Drag and scroll/pinch turned and zoomed the view, but only for a mouse or a
// touchscreen. Q/E (held) now turn the camera around the prisoner and Z/X
// zoom, capped under the ~60 deg/s motion-sickness peak; and because every
// prisoner direction is screen-relative, "up" must still walk up the screen
// AFTER the camera has turned (opticon#E42: test off the identity pose).
// Run: node game/tests/camera-controls.mjs
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, chromiumPath } from "./browser.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8328;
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
  await page.click("#playHotseat"); // one human prisoner, no AI turns to race
  await page.hover("#btnStart");
  await page.evaluate(() => { window.__startMark = window.__opticon?.game || null; });
  await page.mouse.down();
  await page.waitForFunction(() => !!window.__opticon?.game && window.__opticon.game !== window.__startMark, null, { timeout: 20000 });
  await page.mouse.up();
  await page.evaluate(() => window.__opticon.renderer.skipIntro());
  await page.waitForTimeout(500);

  const orbit = () => page.evaluate(() => ({ ...window.__opticon.renderer.orbit, view: window.__opticon.viewMode }));
  const o0 = await orbit();
  check(o0.view === "prisoner", `starts on the prisoner camera (got ${o0.view})`);

  // Hold E for about 1.8s: turn well past 90 degrees, off the default pose.
  const t0 = Date.now();
  await page.keyboard.down("KeyE"); await page.waitForTimeout(1800); await page.keyboard.up("KeyE");
  const secs = (Date.now() - t0) / 1000;
  const o1 = await orbit();
  const turned = Math.abs(o1.az - o0.az);
  const degPerSec = (turned * 180 / Math.PI) / secs;
  // Headless Chromium renders few frames and the game caps each frame's step,
  // so the amount turned in wall time is low here; that it turns is the point.
  check(turned > 0.25, `holding E turns the camera (${(turned * 180 / Math.PI).toFixed(0)} degrees)`);
  check(degPerSec <= 60, `turning stays under 60 deg/s (${degPerSec.toFixed(0)})`);

  await page.keyboard.down("KeyZ"); await page.waitForTimeout(500); await page.keyboard.up("KeyZ");
  const o2 = await orbit();
  check(o2.dist < o1.dist, `holding Z zooms in (${o1.dist.toFixed(1)} -> ${o2.dist.toFixed(1)})`);
  await page.keyboard.down("KeyX"); await page.waitForTimeout(900); await page.keyboard.up("KeyX");
  const o3 = await orbit();
  check(o3.dist > o2.dist, `holding X zooms out (${o2.dist.toFixed(1)} -> ${o3.dist.toFixed(1)})`);

  // After the turn, W must still go UP the screen. Stage one step (no commit,
  // so neither the turn nor the camera moves), then project the prisoner's
  // tile and the staged tile through the SAME camera at the same moment.
  await page.waitForTimeout(800);
  const stagedDelta = () => page.evaluate(async () => {
    const a = window.__opticon, r = a.renderer, p = a.game.prisoners[a.game.activePrisoner];
    const step = a.stagedPath[0];
    if (!step) return null;
    const THREE = await import("./lib/three.module.js");
    r.camera.updateMatrixWorld();
    const from = new THREE.Vector3(r.worldX(p.x), 0, r.worldZ(p.y)).project(r.camera);
    const to = new THREE.Vector3(r.worldX(step.x), 0, r.worldZ(step.y)).project(r.camera);
    return { x: to.x - from.x, y: to.y - from.y };
  });
  const keys = [["KeyW", "KeyS", "up", (d) => d.y > Math.abs(d.x)], ["KeyD", "KeyA", "right", (d) => d.x > Math.abs(d.y)],
                ["KeyS", "KeyW", "down", (d) => -d.y > Math.abs(d.x)], ["KeyA", "KeyD", "left", (d) => -d.x > Math.abs(d.y)]];
  let tested = 0;
  for (const [key, undo, name, good] of keys) {
    await page.keyboard.press(key);
    await page.waitForTimeout(120);
    const d = await stagedDelta();
    if (d) {
      tested++;
      check(good(d), `after turning the camera, ${key} still steps ${name} on screen`);
      await page.keyboard.press(undo); // the opposite key un-stages the step
      await page.waitForTimeout(120);
    }
  }
  check(tested >= 2, `at least two directions were open to test (${tested})`);

  check(errors.length === 0, `no console errors (${errors.length} found)`);
  errors.slice(0, 5).forEach((e) => console.log("    •", e));
  await browser.close(); server.close();
  console.log(ok ? "\n✓ camera-controls passed" : "\n✗ camera-controls failed");
  process.exit(ok ? 0 : 1);
})();
