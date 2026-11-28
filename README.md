# OPTICON

*You are always watched. Maybe.*

A turn-based, grid-based game of hidden movement for 1–7 players, set in Bentham's panopticon.

- **The Watcher** sits in the central tower. They can look anywhere, but only 90° at a time, and the prisoners never know where.
- **Up to six prisoners** try to slip out before dawn.

The game plays like a Stop Thief-style deduction game. Prisoners leave sound clues ("gravel, D-NE"), and the Watcher reasons from them, bluffs with fake gazes, and uses the building itself against them.

## Play
The game is a static web page: vanilla JavaScript ES modules, with no build step and no dependencies.

```sh
node tools/serve.mjs 8000      # or: python3 -m http.server 8000
# open http://127.0.0.1:8000/
```

**Modes**:
- **Escape**: you play the prisoners against an AI Watcher.
- **Watch**: you play the Watcher against AI prisoners.
- **Pass & play**: any mix of humans and AI on one device. A hold-to-continue black screen hides everything between sides.
- **AI demo**.

**Controls**: works with touch, mouse, keyboard and gamepad. Full list under *How to play → Controls*.

**Single-file build**: `node tools/bundle.mjs` writes `dist/opticon.html`, one self-contained file for playtesting.

## Rules
`docs/DESIGN.md` is the source of truth.
- Rules tagged **[owner]** are binding.
- Rules tagged **[inferred]** are open to tuning.

## Art and sound
Everything is generated:
- Tiles, walls, the tower, figures, items, the splash animation and the title lettering are drawn procedurally on canvas.
- Every sound and the music is WebAudio synthesis (`src/audio/`; `tools/audio-preview.html` lets you listen to each one).

There are no image, audio or font files.

## Code map
| Path | What |
|---|---|
| `src/core/` | Deterministic rules: map generation, gaze geometry and shadows, rules engine, charges, and `viewFor(role)`, the only way anything reads hidden state |
| `src/ai/` | Watcher AI (belief grid per prisoner) and prisoner AI (belief over the eye's heading, risk-weighted routes). Both see only their role's view. |
| `src/render/` | Canvas 2.5D renderer and procedural art |
| `src/ui/` | Splash, menus, HUD, focus navigation, responsive layout |
| `src/input/` | One intent layer for keyboard, touch and mouse, and gamepad |
| `src/audio/` | Synth engine, effects recipes, generative score |
| `src/game/controller.js` | Turn flow, AI pacing, undo, pass-and-play gate, presentation cues |

## Tests
```sh
npm test                    # node --test tests/*.test.mjs  (rules, AI, audio)
node tests/balance.mjs 100  # AI-vs-AI balance table
node tests/ui.spec.mjs      # Playwright: splash, gamepad menus, 5 viewports, pass-and-play gate, full demo game
```
