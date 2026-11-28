// runner-coverage.mjs — every test file must actually be run by run-all.sh,
// and no two tests may serve on the same port.
// 13 tests once sat unwired for weeks: a file that never runs never fails.
// Run: node game/tests/runner-coverage.mjs
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const dir = path.dirname(fileURLToPath(import.meta.url));
const HELPERS = new Set(["browser.mjs", "escape.mjs"]); // imported by tests, not tests themselves
const runner = fs.readFileSync(path.join(dir, "run-all.sh"), "utf8");
const missing = fs.readdirSync(dir)
  .filter((f) => f.endsWith(".mjs") && !HELPERS.has(f))
  .filter((f) => !new RegExp(`node tests/${f.replace(".", "\\.")}\\b`).test(runner));

// Every test that serves the game on a fixed port needs its OWN port. Seven
// once shared one with another test: CI runs them one at a time and never
// noticed, but run in parallel (the project's working rule) they failed with
// EADDRINUSE or could load another test's server.
const byPort = new Map();
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".mjs"))) {
  for (const m of fs.readFileSync(path.join(dir, f), "utf8").matchAll(/\bPORT = (\d+)/g)) {
    byPort.set(m[1], [...(byPort.get(m[1]) || []), f]);
  }
}
const shared = [...byPort].filter(([, files]) => files.length > 1).map(([p, files]) => `${p}: ${files.join(", ")}`);

let ok = true;
if (missing.length) {
  console.log("✗ not run by run-all.sh: " + missing.join(", "));
  ok = false;
} else {
  console.log("✓ every test file is wired into run-all.sh");
}
if (shared.length) {
  console.log("✗ tests sharing a server port: " + shared.join("; "));
  ok = false;
} else {
  console.log(`✓ every test server has its own port (${byPort.size} ports)`);
}
process.exit(ok ? 0 : 1);
