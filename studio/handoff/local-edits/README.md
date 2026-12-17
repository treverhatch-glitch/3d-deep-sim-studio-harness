# Local edits on the studio PC

These live on the PC and are not in git. `npm run upgrade -- --merge <ref> --by <name>` keeps them as they are and
says so before it changes anything (`harness/upgrade-local-edits.mjs`).

| File | What the edit is |
| --- | --- |
| `studio/game.json` (tracked, uncommitted) | `engines.unity.twoPhase.maxUnverified: 8` with its `_patch_1217_ladder` note; `"^Assets/ThirdParty-CCBY/"` in `engines.unity.rules.focus.ignore`; `budget: { hourlyUsdCap: 50, dailyUsdCap: 300 }`; `quarantineTrustNames: true` |
| `studio/policy.json` (untracked) | `{"routing":{"dataDriven":false}}` |
| `studio/notes/*` (untracked) | the owner's and Producer's notes |
| `harness/engine-worktree.mjs` (tracked, uncommitted) | a local `compressCopy` function plus its `spawn` import and one call in `addEngineWorktree` |
| some scripts (untracked) | local helpers |

## This update touches none of them

The update adds `harness/copy-compress.mjs` and `harness/upgrade-local-edits.mjs`, and changes `harness/upgrade-guard.mjs`
and `docs/RELEASE.md`. It does not change `harness/engine-worktree.mjs`, `studio/game.json`, `studio/policy.json` or
`studio/notes/*`, so the merge leaves each of them byte for byte as it is. The merge output lists the kept edits.
If a later update does change a file with an uncommitted edit, the upgrade stops first and names it.

## Moving the PC from its local function to the upstream module

`harness/copy-compress.mjs` holds the same function (`compressCopy(dir, cfg)`), with two differences: a launch that
throws or emits `error` is logged to stderr and listed in the result's `failed`, and a folder that is absolute, uses `..`
or resolves outside the copy is refused and listed in `refused`. Do these after the merge:

1. Check the patch fits the PC's file: `git apply --check studio/handoff/local-edits/engine-worktree-compress.patch`.
2. Apply it: `git apply studio/handoff/local-edits/engine-worktree-compress.patch`. It deletes the local function and the
   `spawn` import and imports `compressCopy` from `./copy-compress.mjs`. The call in `addEngineWorktree` stays as it is.
3. Run `node --check harness/engine-worktree.mjs`, then commit the file (`git diff` is now empty for it) so the next update
   sees no local edit there.
