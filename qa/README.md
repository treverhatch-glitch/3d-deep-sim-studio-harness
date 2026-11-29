# Two-Stage Playtest & Closed-Loop QA (`qa/README.md`)

This directory implements a **closed-loop verification harness** synthesizing lessons from **Recursive Game Creator**, **OhMyGame**, **`microsoft/playwright-mcp`**, and **`mhjabreel/uisentinel`**.

---

## 1. Why Direct State Access Beats Pure GUI Clicking (OhMyGame & Recursive Game Creator Critique)

- **The Open-Loop Failure Mode (`OhMyGame` critique)**: Standard multi-agent frameworks generate code and blindly click canvas coordinates without knowing whether simulation entities actually moved, whether `NaN` corrupted the economy, or whether the RNG drifted.
- **The Closed-Loop Solution (`Recursive Game Creator` pattern)**: When launched with `?playtest=1`, the game exposes `window.__sim` (and alias `window.__sim`). Agents and `qa/playtest.mjs` drive ticks deterministically (`step(120)`), inspect the JSON state directly (`getState()`), and verify state hashes before touching the GUI.

---

## 2. Accessibility Tree First, Screenshots Only When Needed

Full-resolution screenshots consume thousands of vision tokens and slow down agent loops. Always follow this order:

1. **Direct Sim State (`window.__sim`)**: Verify `{ seed, tick, hash, entities }` via `qa/browser.adapter.mjs`.
2. **Accessibility Snapshot (`microsoft/playwright-mcp` / `locator('body').ariaSnapshot()`)**: Inspect the semantic DOM tree in ~150 tokens (`qa/visual-check.mjs`).
3. **Layout Bounds Check (`mhjabreel/uisentinel`)**: Detect viewport overflow or overlapping HUD panels programmatically.
4. **Targeted Screenshots**: Capture `.png` screenshots **only** when a layout/visual invariant fails or when recording milestone B-roll for `studio/daily/`.

---

## 3. Commands

```bash
# Stage 1 plays the default cartridge's start-to-win scenario tick by tick; Stage 2 needs a served URL
node qa/playtest.mjs [--cartridge name] [--scenario start-to-win] [--stage 1|2] [--url http://127.0.0.1:5173/?playtest=1]

# Replay a seed and tick, or the exact failure the closed loop recorded (stops on the failing tick)
node harness/replay.mjs --seed 42069 --tick 120 [--cartridge name]
node harness/replay.mjs --trace .studio/last-seed-failure.json

# Closed loop: playtest -> record failing tick + actions -> escalate after 3 failures (never edits code)
node harness/closed-loop.mjs

# Goldens, regressions, slice, soak, and proof that every gate can fail
npm run golden            # npm run golden -- --update after an intended change
node qa/check-regressions.mjs
node qa/vertical-slice.mjs
node qa/soak.mjs --seeds 8 --ticks 600
node qa/selftest.mjs --only <unit ids>

# Player journeys: play a whole game through public inputs, with a no-input control and a fresh-process reopen (docs/JOURNEYS.md)
node qa/journey.mjs [--cartridge name]

# Accessibility-first visual check against a local URL
node qa/visual-check.mjs http://127.0.0.1:5173/?playtest=1
```

## Render tasks: visual proof (`npm run visual`)

A render task (a builder task about graphics, a scene, a model, or one marked `visual: on`) finishes only with
before/after pictures from fixed cameras that are not blank and not unchanged (`harness/visual-proof.mjs`).

- A Godot project: `npm run visual -- capture <T> before|after --godot <project> [--cams a,b]`.
- Any other game (2.59.0): the game's check manifest, `<game root>/studio.gates.json`, names its own capture command,
  `"visual": { "capture": "<your capture command> {out} {cams} {phase}" }`. It writes one `<camera>.png` per camera
  into `{out}`; `npm run visual -- capture <T> before|after [--cams a,b]` runs it. The manifest is a protected file,
  so the owner approves the command once. Placeholders: `{out}`, `{cams}`, `{task}`, `{phase}`.
- Then `npm run visual -- check <T>`. `task done` names the right capture route for the studio's game.
