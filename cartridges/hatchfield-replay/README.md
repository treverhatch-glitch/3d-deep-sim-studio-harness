# hatchfield-replay

The harness's handle on Hatchfield's real sim (game/hatchfield/src). index.mjs is a thin shim. The sim is bundled by
game/hatchfield/tools/replay/cartridge-loader.mjs from tools/replay/cartridge-entry.ts. Read the comments in those
files for the state envelope, the digest and the tuning.

## Building future bundles (owner, 2026-11-01)

The step-7 bundle was written against an older main, and merging it (c51630b) meant resolving four conflicts by hand.
To avoid that next time:

- Build every bundle on the studio's **current main**. Merge or rebase onto main before you hand it over, never onto
  an old branch point.
- Import the headless switch from **`src/game/headless.ts`** (T-087: `goHeadless()` / `leaveHeadless()` / `HEADLESS`).
  Don't add a second switch: src/core/headless.ts is gone.
- Set auto-pause per game with **`Game.autoPauseOff`** (T-086), as tools/replay/replay.ts and cartridge-entry.ts
  do. Don't use the shared `AUTO_PAUSE` switches.
- sim.ts edits must come to net 0 lines, with no line shifts.

## BUG-P2-08 fails-before pin

The fix commit 26611cf (replay branch) is still in main's history through the merge's second parent, but main runs
the fix from merge c51630b, which folded it into sim.ts. Prove it on main with:

- **Before:** `node qa/fails-before.mjs qa/regressions/BUG-P2-08-belt-refund.json 0d2dc61` must PASS ("the old code
  ends in a different state"). 0d2dc61 is the latest commit in main's history that has this cartridge but not the fix.
  Main's own first parent, 11ff399, can't be used for this replay: the cartridge doesn't exist there yet, so the
  harness reports an ERROR. On 11ff399's code, src/game/beltRefund.test.ts fails with "expected +0 to be 360".
- **After:** `node qa/fails-before.mjs qa/regressions/BUG-P2-08-belt-refund.json c51630b` must report "passes on
  c51630b too", and `node qa/check-regressions.mjs` must PASS.
