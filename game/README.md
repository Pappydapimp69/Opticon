# Opticon 3D

A browser remake of **Opticon** — an asymmetric game of surveillance and doubt,
inspired by Bentham's Panopticon. One side is the all-seeing **Watcher** in the
central tower; the other is a **Prisoner** sneaking through concentric rings
toward the escape gate. The Watcher never sees prisoners directly — only their
noise and the tiles the light betrays.

> Status: **public beta (`beta-0.x`)**. Single-player vs. AI and 2-player
> hotseat are playable end to end.

## Play

Open `game/index.html` from any static web server (ES modules require `http://`,
not `file://`). Three.js is vendored locally in `game/lib/`, so the game runs
fully offline with no build step and no CDN.

```bash
# from the repo root
cd game && python3 -m http.server 8000
# then open http://localhost:8000/
```

### Modes
- **Prisoner (vs AI Watcher)** — reach the green gate without being caught.
- **Watcher (vs AI Prisoner)** — you never see the prisoner; hunt by inference.
- **2P Hotseat** — pass the device; the prisoner's position is hidden on the
  Watcher's turn.
- **Tutorial** — six short lessons, picked from the menu: Basics (plan,
  commit, end turn, noise, light, camera, escape) · Doors, lights & windows ·
  Using items (every item) · Getting caught (held, Transfer, Shim, Loose) ·
  Guards · Playing the Watcher (aim, bluff, scan, noise, every skill). The eye
  cannot catch you while a lesson teaches; `Esc` / gamepad Back / Skip leaves
  at any time. Never counted in your record.

### Controls
| | Prisoner | Watcher |
|---|---|---|
| Move / act | `WASD` / arrows (≤3 tiles/turn) | — |
| Rotate gaze 90° | — | `Q` / `E` |
| Bluff a direction | — | `1` `2` `3` `4` (N/E/S/W) |
| End turn (Watcher scans) | `Space` / `Enter` | `Space` / `Enter` |
| Cycle camera | `V` / `Tab` | `V` / `Tab` |
| Restart | `R` | `R` |
| Turn / zoom camera | hold `Q`/`E` · `Z`/`X`, drag / scroll / pinch, right stick | drag / scroll / pinch, `Z`/`X`, right stick |

Touch buttons and gamepads (D-pad/stick, A, LB/RB, face buttons) also work.

## Rules in brief
- A **single step is quiet**. Walking **2+ tiles** in a turn (doubling back counts) drops a *noise
  marker* on the tile you started from. **Glass** always makes noise.
- The Watcher can only **rotate 90°/turn** and may **bluff** a second direction
  to spread paranoia. On scanning, a prisoner inside the *true* 90° gaze wedge
  who is **lit or making noise** is **captured**. Making noise (walking 2+
  tiles) only counts where the eye was already looking when its turn began:
  it cannot hear you and turn to catch you in the same breath.
- **Doors** open silently (1 move). **Switches** toggle nearby **lights**
  (dark = safe, lit = exposed). Reach the **gate** in the outer ring to escape.
- **Caught means held**: no bare-handed escape. A Shim or a Flare frees you,
  Forged Transfer papers buy time, a companion beside you frees you.
- **Prisoner skills** (keys 5-7, cooldowns): Sprint (+2 moves, loud), Listen
  (is the eye on your quadrant?), Freeze (stand still; the next scan cannot
  take you).
- Fairness rails: the Watcher never sees prisoners directly; the first round is a
  grace period; you spawn in shadow.

## Architecture
Pure logic is isolated from rendering so it can be tested in Node and reused by
both AIs.

```
game/
  index.html            shell: menu, HUD, touch controls, overlays
  css/style.css
  lib/three.module.js   vendored Three.js r160 (offline, no CDN)
  src/
    map.js              procedural panopticon (tower/moat/rings/props), seedable
    rules.js            pure game state: movement, noise, FoV, gaze capture, win/lose
    pathfind.js         BFS navigation shared by the AIs
    watcherAI.js        Watcher opponent — reasons from public signals only
    prisonerAI.js       Prisoner opponent — BFS toward gate, avoids lit gaze
    render.js           Three.js scene, instanced tiles, cameras, wedges, FoV
    input.js            keyboard + touch + gamepad → intents
    audio.js            WebAudio SFX + ambient drone
    ui.js               DOM HUD / menu / overlays
    tutorial.js         guided first game: one table = each step's text + pass test
    main.js             orchestration + game loop
  tests/                Node logic + headless Chromium checks
```

## Tests
```bash
node game/tests/logic.test.mjs     # pure-logic assertions
node game/tests/balance.mjs 300    # simulate games: both outcomes reachable
node game/tests/smoke.mjs prisoner # headless boot + play, console-error check
node game/tests/wincheck.mjs       # escape end-screen in a real browser
```

`tests/run-all.sh` runs everything (CI runs it on every push via
`.github/workflows/tests.yml`). Headless tests resolve Playwright and Chromium
through `tests/browser.mjs`: `PLAYWRIGHT_PATH` / `CHROMIUM_PATH` override,
otherwise a pre-installed `/opt/pw-browsers` build, otherwise Playwright's own.

## Roadmap beyond beta
- Online multiplayer (the co-op/save-schema question is tracked in Brain T3).
- Multiple prisoners; richer light/shadow; ranked difficulty tuning.
- Level themes and a short campaign.
