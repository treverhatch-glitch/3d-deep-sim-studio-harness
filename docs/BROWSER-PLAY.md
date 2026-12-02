# Playing the game in the browser

Every sim gate can be green while the game in the browser is blank, frozen, or shows the wrong
numbers. `npm run play:browser` (the required `browser-play` gate) catches that.

## What it does

1. Opens the game's browser build in Chromium (`--use-angle=metal` on macOS; pointer lock is stood in
   for, so games that capture the mouse still get input headless).
2. Fails on script errors or a missing file, a blank canvas, or a clock that doesn't move.
3. Plays the cartridge's scenario (start-to-win) with **real key presses and clicks**: the scenario's
   policy picks the action from the live state, and the cartridge says which input performs it.
4. Reads `window.__sim` (the sim) and `window.__view()` (what the page shows) in the same instant,
   every step, and fails on any mismatch, or when the camera is inside geometry.
5. Requires the expected outcome in time, then runs the browser regressions in
   `qa/regressions/browser/` on the live page.
6. Saves start, middle and end screenshots and a report in `qa/reports/`.

## What a cartridge declares (qa.mjs)

```js
export const browser = {
  page: 'web/my-game/index.html',     // served from this repo; or url: 'http://127.0.0.1:5173/'
  query: 'playtest=1&speed=2',
  scenario: 'start-to-win',
  maxMs: 40000,
  input: (action) => (action.type === 'build' ? { key: 'b' } : action.type === 'select' ? { click: '#slot-1' } : null),
  wiring: (state, view) => (view.hud.gold !== state.gold ? [`HUD gold ${view.hud.gold}, sim ${state.gold}`] : []),
  // Every button, key and clickable spot, and what it must do. Each is tried before the play; one that
  // does nothing fails (CONTROL-DEAD). `when` waits until it's fair to try (enough gold to build).
  controls: [
    { name: 'pad 10 builds there', mouse: [612, 344], when: (s) => s.gold >= 50, expect: (a, b) => b.pads[10] && !a.pads[10] },
    { name: 'empty space buys nothing', mouse: [20, 20], expect: (a, b) => b.buildings.length === a.buildings.length },
  ],
};
```

List every control. Solar Outpost's pads overlapped, and a click on empty space bought a building. Every
gate was green, and a person found both in a minute; a `controls` list finds them on every run. The gate
also notes the pace: when a perfect player wins in under 5% of the Bible's play length, the report says
the game may be too fast to read (a note, not a failure).

The page, with `?playtest=1`, sets `window.__sim = { getState }` and `window.__view = () => ({ hud: {…},
drawn, camera: { inside } })`, read from the page itself (the DOM, the scene graph), never copied from
the sim, or a wiring bug can't show. `web/example-sim/` is a small working example.

A bundled game (Vite, Webpack…) declares where its build goes instead of `page`:

```js
export const browser = { dist: 'game/my-game/dist', build: 'npm --prefix game/my-game run build', query: 'playtest=1', /* input, wiring, … */ };
```

The gate runs the build, serves `dist/` and plays that, so it never sees agents' half-saved files the
way a dev server would; the same build is saved for `npm run play` and the Arcade.

`PLAYTEST_URL` or `--url` points the gate at your own dev server instead. A cartridge with no
`browser` passes with a note. Without Chromium the template game is skipped; a real game fails,
because skipping is how "green but broken" ships.

## Fun probes and sim features (2.30b)
`export const browser = { probes: ['move', 'sprint', 'jump', 'aim', 'camera'], keys: { forward: 'w', right: 'd', sprint: 'Shift', jump: 'Space' }, aim: (view) => ({ move: [x, y] }), features: { crane: { key: 'c', expect: (before, after) => after.crane.up !== before.crane.up } } }` and `export const simFeatures = ['jump', 'crane']`.
The probes read `window.__view()`: `player { x, y, z }`, `camera { forward: [x, z], inside }`, `crosshair { target }`, `hits { last, count }`. Findings: FUN-PROBE (a probe failed), PROBE-UNWIRED (the view lacks the fields), SIM-ONLY (a sim feature with no input bound, or no visible change). A gameplay task closes only with every probe passing after its last change and a clip (`npm run clip`).

## When it fails before playing

- **A renderer with no contract fails.** A game with a `game/<name>/` or `web/<name>/` folder whose qa.mjs
  declares no `browser` fails with BROWSER-CONTRACT-MISSING. A sim-only game, or the template, skips.
- **A dead `PLAYTEST_URL` is skipped.** When `PLAYTEST_URL` in `.env` doesn't answer, the check plays the
  cartridge's own page or build and prints a note. Clear it unless you mean to play a dev server.
- **Finding a browser.** Order: `PLAYWRIGHT_CHROMIUM`, Playwright's own browser (`npx playwright install
  chromium`), then the installed Chrome or Edge (Windows and macOS included).

## The GPU in the browser (2.70.0, opt-in, UNVERIFIED)

Headless Chromium renders WebGL on the CPU (SwiftShader) unless told otherwise: browser playtests kept the CPU busy
while the GPU idled. `STUDIO_BROWSER_GPU=on|off|auto` (default `off`; `auto` = on when the machine scan shows a GPU)
adds the platform's flags in `qa/chromium.mjs`: Windows `--enable-gpu --use-angle=d3d11`, macOS `--use-angle=metal`,
Linux `--enable-gpu --use-gl=angle`. **UNVERIFIED** on the crew's PC: nobody has seen yet that these give a hardware
renderer there, so it stays opt-in. With it on, a browser playtest takes the GPU area (docs/WORK-ORGANIZATION.md).

- The run's report records the renderer the page actually got (`renderer`: WebGL `UNMASKED_RENDERER` through the
  debug extension when available). Flags on but SwiftShader or llvmpipe in use: the report and the log say "GPU flags
  on but CPU renderer in use" once.
- A renderer change shifts pixels. The visual proof's captures record their renderer (`<side>.renderer.json` beside the folder: a
  capture through `qa/chromium.mjs` writes it via `STUDIO_RENDERER_FILE`, else the GPU setting alone). Two "before"
  captures on different renderers re-baseline the noise with a note (judged against the minimum, as with no second
  capture) instead of failing "too noisy"; before and after on different renderers is never a pass: the check names
  both and asks for a new before. `capture after` runs with the GPU setting its before was taken with. The tolerance
  is never loosened.

## Renderer work and bugs

Tasks carry the part of the game they touch: `npm run task -- add "…" --part sim|renderer|both`.

- Renderer or both: done needs screenshots with a line each (`npm run proof -- add`) and a check by
  someone other than the builder (`npm run proof -- check … --verdict matches|wrong`), against the
  images and the approved art reference. The screenshots are copied to `studio/proof/<task>/`.
- A renderer bug closes with a browser regression, `qa/regressions/browser/<task>.mjs`, that a
  passing `npm run play:browser` ran after the fix (`studio/skills/bug.md`).

## The studio game's own build, and what replaces the stage-1 playtest

`studio/game.json` may carry a `"tester"` object (`{ "build", "dist", "page"?, "url"? }`; the key keeps its name from the removed web game tester, 3.4.0): the build the landing snapshot makes after a merge (`harness/landing-build.mjs`). If a studio's game has its own build or its own checks (its `studio.gates.json`, or `<sim>/qa.mjs`), the template cartridge's stage-1 playtest no longer runs for each task; the done-check's playtest rows and the `playtest` gate say "replaced by the game's own checks". A template studio (no game, or a cartridge game) keeps it. A tester run's `summary.json` no longer meets a playtest row.

| Setting | Default | What |
|---|---|---|
| `STUDIO_VISUAL_GATE` | (unset) | `off`: a render task needs no visual result. `on`: it always does. Unset: it does, unless the game has its own folder and no capture command (`"visual": { "capture" }` in its `studio.gates.json`, or a Godot project): then the gate is off and `task done` says so (2.79.1). |
| `STUDIO_HEARTBEAT_EVENT_MIN` | `10` | Minutes between a session's `agent.heartbeat` events (the beat itself, and `lastBeat`, stay every `STUDIO_HEARTBEAT_SEC`); `0`: every beat. |
