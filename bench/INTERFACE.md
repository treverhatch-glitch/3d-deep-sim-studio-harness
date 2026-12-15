# bench/ — the immutable grader (SPEC v3.2, section 3)

Locked at commit C1 by the annotated tag `fable-bench-1215`, whose message holds the SHA-256 of `MANIFEST.sha256`. Nothing under `bench/` changes after C1 (I3).

## Files

- `run.mjs` — the runner. Offline, deterministic, virtual time only. Imports no harness code.
- `adapter.mjs` — the only file that imports harness code. One replay function per case.
- `frozen/cases.json` — the ten cases: `id`, `commit` (the commit that must turn it green), `source`, `data` (a path under `frozen/`), `expected`, `limits`.
- `frozen/<case>/` — recorded results and lane diffs copied from the studio's logs. Never synthesized. Each has a `scenario.json` that says, file by file, what is a record and what is scaffold.
- `frozen/studio/` — the board of a throwaway studio (the harness's own `qa/fixtures/studio` at `4054a779`). Scaffold.
- `MANIFEST.sha256` — `<sha256>  <path>` for every file under `bench/` except itself and `out/`.
- `.gitattributes` — `* -text`, so a Windows checkout hashes the same bytes. `.gitignore` — `out/`.
- `out/result.json` — written by a run; not tracked, not in the manifest.

## Commands and exit codes

| Command | Meaning | Exit |
|---|---|---|
| `node bench/run.mjs` | grade B1..B8 | 0 all pass, 1 any fail |
| `node bench/run.mjs --cases B1,B2` | grade a subset (per-commit gate) | 0 each passes, 1 any fail |
| `node bench/run.mjs --verify-manifest` | files against the manifest, manifest against the tag | 0, or 70 |
| `node bench/run.mjs --write-manifest` | C1 authoring; refused once the tag exists | 0, or 70 |
| `node bench/run.mjs --unverified` | run with no manifest check; never a grade | 71 |

Every grading run checks the manifest first and stops with 70 on any mismatch. 64 is a usage error.

## A case passes when

1. `actual` equals `expected` (compared with keys sorted), and
2. every counter named in `limits` is a number at or under its limit.

A case fails closed with a named `actual` when something is missing: `NOT_IN_CASES_JSON`, `UNRECOVERABLE: <path>`, `NO_EXPECTED`, `NO_FROZEN_DATA`, `NO_ADAPTER`, `ERROR: MISSING_SYMBOL <file>#<export>`.

## Per-case result

`expected`, `actual`, `humanCommands` (steps that in production need a person or Patch), `wastedRounds`, `virtualMinutesFirstRedToDecision`, `llmCalls`, `exit`. A counter the case does not measure is `null`.

## Adapter contract

```js
// bench/adapter.mjs
export const cases = {
  B4a: async ({ def, dataDir, clock, root }) => ({ actual, humanCommands, wastedRounds, virtualMinutesFirstRedToDecision, llmCalls }),
};
```

- `root` is the tree under test (the worktree that `bench/` is overlaid on). Reach harness code only through `need(root, 'harness/x.mjs', 'name')`.
- `clock.advance(minutes, why)` is the only way time moves; use the recorded duration of each step the harness chose to run. `Date.now()` reads the virtual clock while a case runs.
- No network, no Unity, no randomness without a fixed seed.
- A case may run the tree under test in a throwaway studio: a temp folder holding a copy of `harness/`, `scripts/`, `qa/` and `package.json`, the frozen board, and its own git checkout. Every command there gets a fixed environment: the grader's own `STUDIO_*`, `AGENT_*`, `GIT_*` and vendor names are dropped, and the machine is pinned (`STUDIO_TEST_MACHINE=none`), so the result does not depend on the grader's PC. Nothing in a result may name the temp folder.
- A case that expects zero of something also proves its fixture can produce one (`fixtureCanStart`), so a broken fixture cannot pass.

## Red replay (B1, B2, B3)

`frozen/<case>/truth.json` holds one red train: `lanes`, `tests` (short key to full name), `facts` (every run history made, each with its event ids; `facts[0]` is the first red), the recorded `owners` and `ties`, the recorded production inputs (`production.cfg`, `.env`, `.state`) and per-kind `durations`.

The replay calls the tree's own `nextStep` (harness/engine-steps.mjs) in a loop:

1. `owners` step: answered with the recorded owners. If the tree then waits for a person, those minutes are charged.
2. `ties` step: answered with the recorded ties; none recorded is `stop: "UNKNOWN_TIES"`.
3. A run (`land`, `retry`, `probe`, `owner-alone`, `known-red`, `without`, `apart`, `bisect`, `confirm`, `repeat`): answered only by a recorded fact of the same kind and the same lane set, each fact used once. Its minutes are charged: a by-name proof (`probe`, `owner-alone`) its per-kind recorded duration, any other run its own recorded minutes. Every run that is not a by-name proof is a wasted round. A fact history cut short ends the replay with `stop: "RECORD_ENDS"`.
4. A run with no recorded fact is the frontier: the replay stops there and reports what the run is. It is the decision only when it is an owner's lane alone by name (`owner-proof`) or the land past quarantined tests (`quarantine`); anything else is `unknown-run`.
5. A step that is not a run ends the replay: `own`/`handback` is `eject`, `wait-target` is `wait-for-person` (one human command).

Nothing is inferred: not from a larger lane set to a smaller one, not from another train.

### What a later commit may provide (optional exports, used only when production calls them)

| Export | Caller that must contain `name(` | Until it exists the adapter uses |
|---|---|---|
| `harness/engine-steps.mjs#stepInput({ cfg, env, lanes, results, ties, owners, hold, state })` returns `nextStep`'s input | `harness/<engine>-train.mjs` | a labelled replica of 3.8.0's inline input (unity-train.mjs:2514) |
| `harness/engine-steps.mjs#redWaitMin({ cfg, env, owners, tests, lanes })` returns minutes to wait for a person | `harness/<engine>-train.mjs` | a labelled replica of 3.8.0 (unity-train.mjs:1487-1491) |
| `harness/engine-quarantine.mjs#quarantineTargetRed({ root, engine, tests, train, now })` returns `{ ok }` after storing the quarantine | `harness/<engine>-train.mjs` | nothing: without it a `quarantine` decision fails with `MISSING_SYMBOL` |

`state` is `{ stageRetried, targetChecked, nameCut, targetRed, stageRetryOn, probeHonoured, quarantineAck, ownCap }`. An export that production does not call is refused (`CONTRACT …`), so a function written only for the grader cannot pass.

A stored quarantine is read back with the tree's `activeQuarantine(root, engine, now)` in a throwaway studio: every test must be in force with `until` at most 48 h after `now`, and carry a task id that is on the board (`studio/NEXT.md`).

## B5 to B8

| Case | Frozen data | What the adapter calls in the tree | Passes when |
|---|---|---|---|
| B5 | `B5/replay.json`: the focus config, 13 landing merges with their changed files, the Play test classes | `harness/engine-rules.mjs#playSelection({ changed, cfg })` (exists in 3.8.0); it must keep returning `{ mode: "full" \| "focus" \| other, filter }` | the mean share of test classes selected over the 13 merges is at most 0.70, and no merge leaves out a Play test class it changes itself |
| B6 | `B6/evidence.json`: per-feature tallies from the land logs, the names the land script reads, no `[land-contract]` echo | `harness/features-doctor.mjs#doctorScan({ engine, features, scriptReads, contractEcho })` returns `{ rows: [{ n, status, evidence }], ignored: [hint] }`; `harness/land-contract.mjs#contractHints({ engine })` returns the hints the harness sends | 14 rows with a status and evidence; the six verdicts the evidence decides; every hint in the table is reported ignored when nothing is echoed; the table holds the hints the script never reads |
| B7 | `B7/trains.json`: 11 landed trains with their recorded stage minutes | `harness/two-phase.mjs#preLandStep({ cfg, done, lanes })` returns `{ stage }`, `{ step: "land" }` or `{ step: "eject", lanes, byName }`; `harness/<engine>-train.mjs` must call it | see `B7/scenario.json` |
| B8 | `B8/fixture.json` (scaffold) | `harness/play-cartridge.mjs#sampleOf({ certified, seed, rate })` and `#trainVerdict({ certified, sample, rerun })` returning `{ verdict: "run-all" \| "skip", invalidate, skip }` | see `B8/scenario.json` |

A case may return extra numbers (for example `meanSelectedShare`); the runner reports them under `measured` and never grades them.

## Case to commit

C2: B1, B2, B3, B4a, B4b, B4c. C3: B7. C5: B5. C6: B6, B8 (the commit plan of the 2026-12-15 continuation spec). On the Gate-0 baseline the run must exit non-zero with at least B1 and B4 failing (3.5).
