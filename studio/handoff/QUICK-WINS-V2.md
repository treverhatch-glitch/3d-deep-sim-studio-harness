# Quick Wins v2 (packet of 17 Dec 2026): what shipped, what acts, what waits

Branch `fable/quick-wins-v2`, built from `main` at `ff859de`. Every feature is on by default and has a `false` switch
in `studio/game.json`. No setting of this studio was edited: the ones the owner approved are proposals in
`studio/handoff/proposals/` and `studio/handoff/check-scoping/`.

All diagnosis and every replay fixture come from the studio PC's own logs (copied read-only on 17 Dec, about 17:40
ICT). Numbers marked *modelled* are computed from recorded times; nothing here was measured on a live train.

## 1. Items, in the packet's build order

Effort: S under 100 changed lines, M under 400, L more. "Live" means the train or the daemon calls it now.

| # | Item | What it does now | Live | Effort | Risk on the first live train |
| --- | --- | --- | --- | --- | --- |
| 1 | U-1217h | A chain-breaker in a train holds only the tasks that wait on it; the plan no longer calls itself blocked | yes | S | The Producer note goes quiet about an in-train chain-breaker (`line.chain_gate` still reports it) |
| 1 | N1 | `task add` and the lane pass derive a lane from paths, a test name (git grep) or the system's folder; a lane-less ready task is parked | yes | M | An ambiguous test name gets no lane and says so; the grep on a big repository can take up to 60 s |
| 1 | U-1217l | Start gate, refresh relaunch and picker refuse a task queued for or riding in a train unless the train handed it back | yes | M | A session handed back by a stale lock stays refused while its branch is queued (`train leave` frees it) |
| 2 | H-1216e+ | A restart that only removes lanes carries the parent's green rules parts whose reads miss the removed lanes' files | rules parts: yes. Land-run parts and Play: no (see section 4) | M | The first restart writes carried greens into the rules record and runs one extra chain merge |
| 2 | U-1217b | The compile key is tree, engine version, defines; a missing field is a typed failure and `compile_key_error` | yes | S | Until `compileReuse.versionFile` is set (proposal), every compile check logs `compile_key_error` and nothing is skipped |
| 2 | U-1217m | The land run of a compiled tree gets `run.skipCompile`; a cut run's short echo no longer unlearns the script's hints | yes | S | None known once the version file is set |
| 2 | (a-lite) | Reads lists for the six whole-tree rules parts: ready proposal. One owner part for Slice/Logic: waits for a game-side step | proposals | S | A file left out of a reads list never runs that part again: the list is the safe superset |
| 2 | U-1216a | A lane queued over 24 h is merged with the target in its own folder and compile-checked before boarding; a conflict or compile red hands it back | yes | M | The train makes merge commits on old lane branches; one compile per stale lane (at most 2 per train) before boarding |
| 2 | H-1216d | A lane the by-name narrowing leaves out is held and stays out of the restart | yes | S | A left-out lane is also marked to land alone until it has a new head |
| 2 | LIB-008 | A decision window that runs out with exactly one lane tied to the failing tests by its files holds that lane | yes | S | A lane whose changed file only mentions a failing test's name can be held wrongly |
| 2 | N5 | Candidates rank by priority, then by tasks unblocked, then by wait; a lane that rides alone goes after the priority batch | yes | M | Queue order of stacked lanes can change on every train with a board |
| 3 | N2 | A priority lane (P0/P1 or a listed tag) lets its train go ahead of a due post-land check, at most once in a row | yes | M | The stack can exceed the ladder size by one landing; the batch pick must still take the priority lane (N5) |
| 3 | N10 | Gate 2 is admitted only on measured free RAM and commit headroom, re-read just before it starts; idle with a logged reason otherwise | admission: yes. Use order (check beside a train, media): no | M | Two editors near 31.8 GB: with the recorded figures gate 2 mostly stays idle, as intended |
| 3 | N3 / U-1217k | A non-separable landing is one unit; each red is pinned to a lane, a landing, a gap, the unit or the base; lone lanes keep their prefix | yes | M | Pinning 3 reds over a big stack takes up to 14 by-name runs on the gate PC |
| 3 | N6 | The ladder: start at `maxUnverified`, green +2, pinned 0, unpinned or missed -2, infra 0, cap 20, floor 2; `train ladder` | yes | M | None known; the owner's edit of the start value restarts it |
| 4 | U-1217g | The RAM trace is written after each land run from `[ram]` lines and the sample files | yes | M | No real `[ram]` line was in the logs: a different printed format shows up as "malformed" in the signal, not as data |
| 4 | H-1216c | The train holds its running stage's reserve; only a marked narrowing holds less | yes | M | During a narrowing builders can take the freed RAM; the next land run then waits at its own admission |
| 4 | Producer guard | No new session beside a live land run without measured headroom for it | yes | S | A refused start is retried by the next pass; off Windows only RAM is asked (commit is not a measure there) |
| 5 | N4 | Build and tour run after a red post-land check too; the newest runnable build is always kept and offered with its mark | harness: yes. The game's script building on red itself: no | S+S | Until the script reports its own build, a red check costs one more editor start; a red build stays on disk until replaced |
| 5 | N7 | `npm run job -- <kind>`: one-off heavy runs queued behind land runs, under the heavy lock and measured headroom, detached from any session | yes (kinds need settings) | M | With trains back to back a job can wait long |
| 6 | U-1217n | Every task has a tier (flag or derived); small and normal start on the cheap model, a normal retry and hard on the strong one | yes | M | If the cheap pool's quota is hit, starts fall back to the strong model (said in the route's reason). With model pools on, a list that starts on another tool's pool (the built-in Gemini-first routes) and a retry's list stay as listed: the tier only heads a Claude-first list |
| 6 | U-1217a | The daemon tick ingests the stats spools (1.5 s and 4,000 rows per tick) and writes red categories, tier, size points | yes | M | The first ticks catch up the backlog a slice at a time |
| 6 | U-1217e | A red from a cancelled run is `cancelled`, never `infra_*`; each cancel is one `train_cancelled` | yes | S | None known |
| 6 | N8 | Every red rules part gets a verdict with its test names; a part that ended red before a batch timeout is judged | yes | M | A check that used to pass over a timeout now narrows the red part: extra by-part runs before landing |
| 6 | N9 | Status counts every running builder; dispatcher acts count as beats; the landed line says when the last landing was | yes (chat replies: no, see section 4) | M | Any role starting `engine-` counts as a builder in the status post |
| 6 | item 18 | An automatic-start OFF expires when its reason's task is done, or after 24 h without `--keep` | yes | M | An OFF whose reason text names a done task expires at once |
| 6 | U-1217f | Nothing to change: the game's land script on unity/main `2c4776448` already honours `run.playTier` (lines 679-709) | n/a | none | none |
| - | Decision 9 | `upgrade --merge` lists the local edits it keeps and stops before any commit when an update would overwrite one | yes, from the next upgrade on | M | A false collision stops an upgrade git would have allowed; nothing is changed |

## 2. Signals (one line each in `.studio/events.jsonl`, type `signal.<name>`)

`refused_already_queued`, `parked_laneless`, `auto_lane_resolved`, `restart_reuse`, `compile_key_hit`,
`compile_key_error`, `post_land_preempted`, `bisect_unit_pinned`, `ladder_step`, `gate2_idle_reason`,
`ram_trace_written`, `stage_reserve_gb`, `media_job_queued`, `tier_model_picked`, `stats_tick_rows`,
`train_cancelled`, `rules_red_verdict`, and beyond the packet's list: `stale_lane_rebased`, `left_out_held`,
`lone_overlap_held`, `priority_pick`, `auto_start_expired`, `headroom_guard`.

Find all of one kind: `grep '"signal.restart_reuse"' .studio/events.jsonl`. The facts are under `meta`.

## 3. New keys in `studio/game.json` (all optional)

| Key | Default | `false` (or the value named) gives |
| --- | --- | --- |
| `dispatch.chainScoped` | on | an in-train chain-breaker blocks the plan again |
| `dispatch.autoLane` | on | `task add` keeps only the old path guess |
| `dispatch.parkLaneless` | on | the old lane-less skip |
| `dispatch.refuseQueued` | on | queued or riding tasks can start again |
| `dispatch.headroomGuard` | on | no headroom question at the start gate |
| `engines.<x>.restartReuse` | on | a restart re-runs every part |
| `engines.<x>.compileReuse.versionFile` | unset | (proposal) without it no compile is reused |
| `engines.<x>.batchPriority` | on | the old pick order |
| `engines.<x>.leftOutHold` | on | a left-out lane is not held |
| `engines.<x>.loneOverlapHold` | on | the window ends in the narrowing or the search |
| `engines.<x>.staleLaneHours` | 24 | `false` or 0: no stale step |
| `engines.<x>.twoPhase.maxUnverified` | 1 | range is 1 to 20 (was 1 to 10: a value above 10 fell back to 1 without a word) |
| `engines.<x>.twoPhase.ladder` | `{ on: true, step: 2, cap: 20, min: 2 }` | the fixed size |
| `engines.<x>.twoPhase.baseCheck` | true | the bisect assumes the commit before the stack is green |
| `engines.<x>.twoPhase.preempt`, `maxPreempt`, `preemptTags` | true, 1, `[]` | the due check always runs first |
| `engines.<x>.twoPhase.buildOnRed` | true | no build and no tour after a red check |
| `engines.<x>.ramTrace` | on | no trace write |
| `engines.<x>.reserve.perStage` | true | one reserve for the whole train |
| `engines.<x>.reserve.fallbackGb.{compile,edit,play,build,rules,narrow}` | the full land figure; narrow 4 | n/a |
| `engines.<x>.gate2` (`neededGb` 10, `safetyFloorGb` 4, `smallTrainLanes` 3) | on | gate 2 is never admitted |
| `engines.<x>.cacheDir` | unset | n/a |
| `engines.<x>.builds.keepRunnable`, `builds.exe` | on, any executable | no folder is held for holding a runnable build |
| `engines.<x>.media` `{ tour, cut, post }` | unset | no media job |
| `jobs`, `jobs.<kind>` `{ cmd, needGb, timeoutMin, engine?, after? }` | no kinds | `jobs: false`: nothing is queued or started |
| `routing.tiers` `{ small, normal, normalRetry, hard }` | the studio's cheap and strong pools | today's routes |
| `statsTick` `{ maxMs: 1500, maxRows: 4000, rollupMin: 10 }` | on | no daemon tick (`stats: false` still turns all off) |
| `engines.<x>.autoOffMaxHours` | 24 | 0: an OFF with no end never expires |

## 4. What the logs showed that the packet did not, and what does not act yet

- **The restart that kept 0 parts (20261217-093622).** Only one component of every part's key changed: the hash of
  the loose files. `^Assets/ThirdParty-CCBY/` was added to `rules.focus.ignore` at 08:37 UTC while the parent train ran.
  68 parts logged that the files they read were the same. The removed lanes were not the cause.
- **The parent train (080051) was not green on rules.** Its rules check timed out: 79 parts passed, 2 were red, the
  rest part errored at 2,054 s; its land run was cancelled. "12 land parts, 4,370 tests" is not in the logs.
- **Land-run parts and Play results are not reused.** The harness has no per-part land results and the land script
  takes no keep-parts hint. `restart_reuse` says so (`unrecorded: [land, play]`). It needs the game's script to report
  per-part results and to honour a kept-parts hint (queued task).
- **"The restart finishes in under 25 min" is not provable.** Modelled from recorded part times: 67 of 82 rules parts
  are kept, 15 re-run; the whole-tree long poles (1,247 s and 2,054 s in that run) still re-run until the reads lists
  are applied.
- **Why compile reuse never fired.** The land script prints a short echo at its start and the full one at its end; a
  cancelled run left only the short one, and the record lost every `run.*` name (fixed here). And no engine version
  file is configured (proposal).
- **The red rules part the train walked past (N8).** The Career part ended red; the batch then timed out and a timeout
  "judges no lane", so the red never reached a stop. A part that ended red before the timeout is judged now.
- **Cancelled trains: 101 `infra_testhost` rows over 7 cancelled trains** in the spool (the packet says 29).
- **The 22 hours of "0 of 6 builders" could not be pinned to one line of code.** The plan's order already held the
  unrelated tasks; the starve events mostly name the weekly tool budget and RAM. Watch the first day.
- **A chat reply leaves no event on the PC**, so it cannot count as a dispatcher beat until the chat bridge writes one
  (`meta.by` = the dispatcher) or runs `heartbeat beat`. Train commands and hand-hired builders count now.
- **The bisect lost its lanes at 204105** because a lone lane merged `--no-ff` got no prefix. Fixed; a landing that
  still cannot be told apart records why.
- **One of the three reds of check 064522 predates the stack** (red in run 20261216-201605 on the earlier target): the
  bisect now pins such a red on the base and reverts nothing.
- **Gate 2's use order is a picker only.** Admission guards the existing two-land-runs path; nothing yet runs a
  post-land check or a media job on gate 2 beside a train (queued task). Apply `second-gate.json` only for the
  two-land-runs use until then.
- **Sharding the Play rest over headless processes** (N2, third option) is not built; `post-land/README.md` says what
  it takes.
- **The narrowing marker carries no measured part size**: the reserve during a narrowing is the trace's figure, else 4 GB.
- **The media job's cut step** has two marked placeholders in its proposal (the cinematic arguments, the frame
  pattern): they are not in the logs. The job fails loudly at that step until they are filled in.
- **A lane-less web task that is the only builder work still runs alone** (an older check pins that; parking it would
  leave every builder idle). Engine tasks are always parked.

## 5. Proposals for the owner (protected settings; apply the usual way)

| File | Sets | Why |
| --- | --- | --- |
| `check-scoping/make-proposal.mjs` (writes the proposal) | `engines.unity.rules.shards.reads` for the six whole-tree parts | decision 1 |
| `check-scoping/slice-logic-owner-after-namespace-move.json` | the Slice owner part: only after the game-side namespace move | decision 1 |
| `proposals/compile-reuse.json` | `engines.unity.compileReuse.versionFile` | without it no compile is reused |
| `proposals/second-gate.json` | `engines.unity.gates` (the second gate's folder) | decision 3 |
| `proposals/media-job.json` | `jobs.media`, `engines.unity.media` | N4, N7 (two placeholders to fill) |
| `proposals/dispatcher.json` | `dispatcher.name`, `cronPeriodMin` | the PC raised 5 "offline" alerts after 32 to 41 quiet minutes |

The suspend and resume lane (T-1959) is untouched: no code here reads `pipeline.suspendCmd` or `resumeCmd` beyond what
Wave 2 shipped, no job kind calls those scripts, and everything works with the keys unset and set.

## 6. Taking this update on the PC

- This update changes none of the files that carry uncommitted local edits on the PC: `studio/game.json` (the ladder
  note and `maxUnverified: 8`, the ThirdParty-CCBY ignore, `budget`, `quarantineTrustNames`), the untracked
  `studio/policy.json` and `studio/notes/*`, and `harness/engine-worktree.mjs` (the local `compressCopy` edit, which
  the packet does not list). They stay exactly as they are. `local-edits/README.md` has the three steps to move that
  last one onto the upstream module (`harness/copy-compress.mjs`) after the merge.
- The pre-merge check that names kept and colliding local edits runs from the next upgrade on: this merge is done by
  the guard that is on the PC today.
- After the merge: `node scripts/check-brief-ceilings.mjs --update` and `node scripts/settings-map.mjs`, as for Wave 2.
- Tiers and the PC's own `studio/models.json`: that file lists `claude-opus` first for every size (the 10 Nov note,
  "Opus for most coding at every size"). From this update a small task and the first try of a normal one start on the
  `claude-sonnet` pool's model instead, as U-1217n asks; a retry and a hard task stay on Opus. `"routing.tiers": false`
  in `studio/game.json` gives the 10 Nov behaviour back, and `"routing.tiers": { ... }` names other models.
- Checked on the PC's own tree (a copy of this branch on the PC's base, in the PC's Linux VM): no path this update
  changes is among the PC's uncommitted or untracked files, the bench is 10 of 10, and the quick-wins units pass except
  where the VM's git 2.34 lacks what the train needs (`git merge-tree --write-tree`, `git patch-id --verbatim`): 8
  checks of `qw-wired-m2`, and 1 each of `qw-wired-m6`, `qw-postsched` and `qw-upgrade`. Run the self-test on the PC.

## 7. Checks that changed

Older checks:

- `qa/selftest-c2-clear.mjs` H4-3: the hold kind is `pinned-outside` (was `nobisect`): a red that is also red before
  the stack is pinned outside the landings (N3).
- `qa/selftest-w6-wired.mjs` W6W-3: it pinned an empty engine version matching itself; it now uses a version file and
  also checks that no version means no skip (U-1217b).

Found by the first full run on GitHub and fixed in this branch (each has its check):

- The upgrade guard also runs as a lone copy outside `harness/`: the local-edits check is now loaded as a helper
  (`2.60.0 (#3a)`).
- With model pools on, the tier now heads only a list that starts on a Claude pool, on a first try; the built-in
  Gemini-first routes and every retry list stay as listed (`2.77.0 (n)`, and one more check in `qw-routing`).
- "The newest runnable build" follows the prune's own order, so folders made in the same instant no longer keep an
  extra one (`2.83 builds`).
- On Windows a lane folder under a short path name (`RUNNER~1`) is the same folder as git's long name: a stale lane
  is merged there again (`QW-U1216aw`).
- Not from this work, found on the way: a role's server file was rewritten right after the launch and a new session
  could read it empty (`3.51 (e4)` failed once). It is now written only when it differs.
