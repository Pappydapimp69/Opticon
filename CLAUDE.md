# OPTICON — working rules

A browser game: one Watcher vs 1–6 Prisoners in a panopticon. It is written in vanilla ES modules, with no build step and no dependencies.

## Before you build
- **Rules**: read `docs/DESIGN.md` first.
  - **[owner]** rules are binding. Ask the owner before changing them.
  - **[inferred]** rules may be tuned.
- **Hidden information**: all hidden-information rules go through `src/core/view.js`.
  - UI, audio and AI never read `game.s` directly.
  - Seeing and acting are separate checks (`viewFor` vs `canAct`).
- **Determinism**: `src/core` is deterministic. Use only `src/core/rng.js`, never `Math.random` or `Date.now`.
- **Commits**: when a rule changes, update `docs/DESIGN.md` and the constants in the same commit.

## Tests
- `node --test tests/*.test.mjs`: core rules, fast.
- `node tests/balance.mjs 100`: AI-vs-AI balance. Run it after any rule or number change.
- `node tests/ui.spec.mjs`: browser UI checks with Playwright, using the pre-installed Chromium.
- Run the tests that a change touches. CI runs everything.

## Run
`python3 -m http.server 8000` from the repo root, then open http://localhost:8000/.

## GPTBS
Before planning or editing, use the gptbs skill:
- recall with `--project Opticon`;
- read `read_first`, `watch` and `open`;
- record what was learned before finishing.

GPTBS is the `GPTBS` branch of Pappydapimp69/BS, linked into this environment. If it is missing, attach and clone it (gptbs skill, Step 0). Say so only if that fails.
