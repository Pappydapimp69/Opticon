// Capture all camera views for visual review.
import { createRequire } from "module";
import http from "http";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { chromium, chromiumPath } from "./browser.mjs";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PORT = 8202;
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split("?")[0]);
  if (p === "/") p = "/index.html";
  const file = path.join(ROOT, p);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { "Content-Type": MIME[path.extname(file)] || "application/octet-stream" });
  fs.createReadStream(file).pipe(res);
});

(async () => {
  await new Promise((r) => server.listen(PORT, r));
  const browser = await chromium.launch({
    executablePath: chromiumPath,
    args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--no-sandbox"],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(`http://localhost:${PORT}/index.html`, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
  await page.keyboard.down("Space"); await page.waitForTimeout(750); await page.keyboard.up("Space");
  await page.waitForTimeout(300);
  await page.click('[data-diff="medium"]');
  await page.waitForTimeout(200);
  await page.click("#playWatcher"); // human watcher => watcher view, reveals structure
  await page.waitForTimeout(200);
  await page.hover("#btnStart");
  // Hold until a NEW game exists (not a fixed 750ms): under load the
  // hold can end before Start registers, and the test then reads null.
  await page.evaluate(() => { window.__startMark = window.__opticon?.game || null; });
  await page.mouse.down();
  await page.waitForFunction(() => !!window.__opticon?.game && window.__opticon.game !== window.__startMark, null, { timeout: 20000 });
  await page.mouse.up();
  await page.waitForTimeout(1000);
  await page.evaluate(() => window.__opticon.renderer.skipIntro());

  // Force each view and screenshot.
  for (const view of ["overview", "watcher", "prisoner"]) {
    await page.evaluate((v) => window.__opticon && window.__opticon.renderer.setViewMode(v) || (window.__opticon.viewMode = v), view);
    await page.evaluate((v) => { window.__opticon.viewMode = v; window.__opticon.renderer.setViewMode(v); }, view);
    await page.waitForTimeout(900);
    await page.screenshot({ path: path.join(ROOT, "tests", `view-${view}.png`) });
  }
  console.log("errors:", errors.length, errors.slice(0,5));
  await browser.close();
  server.close();
  // Was exit 0 regardless, so a view that threw on switch still "passed".
  console.log(errors.length ? "\n✗ views failed" : "\n✓ views passed");
  process.exit(errors.length ? 1 : 0);
})().catch((e) => {
  console.error("VIEWS TEST FAILED:", e);
  process.exit(1);
});
