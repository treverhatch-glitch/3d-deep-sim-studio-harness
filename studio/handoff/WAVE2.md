# Wave 2 (branch fable/wave2-autonomy): what shipped, what is not wired, and every new key

Written when W7 was committed. The full self-test was not run in the build container (the owner's rule): GitHub
Actions runs it on every push of Draft PR #117. What ran locally per section: the script gates (size, comments,
names, top-level await, docs, event names), that section's own unit(s), 20 to 45 older units, and the bench (10/10).

## Sections

| Section | What it does | Own tests |
| --- | --- | --- |
| W0 | whole-number timeouts; `train decide --restart` keeps the running batch; a cleared hold stays cleared | w0-fixes |
| W1 | the stats logbook (`.studio/stats.db`, or JSONL files): no model call, rotation-safe cursor, gate usage, a command (retired in 4.0) | w1-store, w1-ingest, w1-brief |
| W5 | one infra classifier with one retry; build cleanup; watches owned by the supervisor loop; reclaim before boarding; the asset pipeline (sanitise, de-duplicate, gate); work-copy cache hygiene | w5-infra, w5-builds, w5-watchers, w5-assets, w5-sanitize, w5-wtcache |
| W6 | rules skip with a debt; one compile per tree; slot 2 on commit headroom; instant culprit; pre-verify at hand-in; shaped batches; play tiers; play.focus.auto; stage tuning; the replay model | w6-rules-compile, w6-slot2, w6-culprit, w6-batching, w6-wired |
| W4 | model scores by (task tier, engine); the spend breaker on rolling hour and day windows | w4-routing |
| W2 | five roles with skill packs; legacy names as aliases; a shadow arm; the dispatcher's authority; comment keys | w2-roles |
| W3 | visual budgets on a full capture; golden frames blessed only when nothing is unverified; the walkable reach gate | w3-visual |
| W7 | the size ratchet lowered to today's numbers; three settings-baseline names gone; 18 registry entries | c6-standards |

## Built and tested, but not acting yet

- The resume of a train after a harness exception: the decision function is in; the train does not save its finished stages.
- lane_own, main_red and flaky reds are not written to the logbook: only the four infra categories are. Model scores
  therefore have no lane_own rows to count yet.
- The group pre-verify (a speculative merge of queued lanes that share files): nothing starts it.
- A second GPU editor: the admission rule is tested, nothing asks it.
- run.skipCompile and run.playTier do nothing until the game's land script echoes that it honours them.
- Visual budgets and golden blessing need the game's post-land step to write the capture report.
- Slot 2 is suspended on Windows only with pipeline.suspendCmd and pipeline.resumeCmd set; the reference scripts
  under studio/handoff/pipeline/ were never run on real Windows. Without them slot 2 is ended below the floor.
- The first-call token split is NULL (nothing measures it); `stats brief` prints MISSING TELEMETRY for it.
- lane_results.model, task_tier and size_points are NULL at ingest: the model is joined from sessions, the tier is "any".
- The asset sanitizer is idle until the studio lists rules; the asset gate still does not check audio.
- play.focus.auto is opt-in and reads module manifests from the engine's working folder, not from the batch's tree.
- STUDIO_LAND_SKIP_COMPILE was not added as a plain variable: the settings count may not grow and no name could go.
- The shadow train (harness/train-shadow.mjs) is not retired: nothing in Wave 2 replaces what it compares, and its
  tests may not be deleted. No setting was retired: every one is read by production code.

`queued-tasks.json` holds one task for each of these (keys `fable-wave2:*`).

## The numbers this wave can and cannot give

| Metric | Before | After |
| --- | --- | --- |
| End-to-end train, recorded train 20261215-121705 | 117.6 min (measured) | about 15 min in the replay MODEL with every feature on; no live train was run |
| Trains per day, lanes per day, builder idle minutes | MISSING TELEMETRY | MISSING TELEMETRY (the logbook starts with the first run of this branch) |
| Reds by fail_category | not recorded | infra_* recorded; lane_own, main_red, flaky not yet |
| Peak commit GB, disk low-water GB | MISSING TELEMETRY | sampled once a minute from the first supervisor pass |
| Controllable prompt characters (role + brief + task), one task per legacy role | 299,175 | 98,325 (67% less; the director alone 38% less) |
| Ingest of 100 MB of events | (none) | under 1 s, about 24 MB of memory (SQLite); 5 s, 36 MB (JSONL) |
| Size ratchet: lines of files over the limit / long lines / lines of functions over the limit | 45,295 / 10,051 / 11,596 | 45,187 / 10,010 / 11,542 |
| STUDIO_* settings | 703 | 703 |

The replay model's assumptions are listed by `replayTrain` itself; the two largest are that pre-verify would have
caught the lane that caused the second land round (43 min) and that the rules run was hidden behind the previous
batch's GPU phase (34 min).

## Every new studio/game.json key (all optional; the default is what runs when the key is absent)

| Key | Default | false / what it does |
| --- | --- | --- |
| stats | on | false: no hook, spool, ingest or command writes anything |
| stats.tuning | on | false: no "speed up stage" task is filed |
| engines.<x>.infraRetry | on | false: no retry of a test-host, machine or post-land infra red |
| engines.<x>.builds.cleanup | on | false: no tidy-up at verdicts, train end or disk pressure |
| daemon.watchers | on | false: the supervisor loop owns no watch |
| daemon.reclaim | on | false: no lock or process is reclaimed before boarding |
| dispatcher.watchdog | on | false: the old stale-heartbeat rule |
| dispatcher.name, dispatcher.cronPeriodMin | unset, 30 | names a scheduled dispatcher and its period |
| dispatcher.authority, dispatcher.requeueAfterMin | on, 120 | false: no no-op close, split or requeue |
| assets.textureBudgets | on | false: no embedded-texture rules |
| assets.maxEmbeddedTextureMB, assets.maxDecodedTextureMB, assets.requireCompressedAbove | 64, 512, 2048 | per model |
| assets.dataMaps | {} | false: off; { nameRe, settingsFile, colourRe, linearRe } adds the settings-file check |
| assets.sanitizer | { rules: [] } | false: no command runs |
| assets.dedup | { allowlist: [] } | false: no hashing |
| worktreeCache | on, empty lists | false: no linking, no pruning; sharedPaths, pruneGlobs, activeLockFile |
| engines.<x>.rules.focus.skipIgnoreOnly | on | false: an ignore-only batch runs the rules stage |
| engines.<x>.compileReuse | on | false: run.skipCompile is never sent; { maxAgeH: 6, versionFile } |
| pipeline.slot2 | on | false: the check ahead runs as before, nothing is suspended |
| pipeline.commitFloorGb, vramFloorGb, defaultPeakGb, resumeMarginGb, hysteresisMin, suspendMaxMin | 8, 2, 6, 2, 2, 20 | slot 2's figures |
| pipeline.suspendCmd, pipeline.resumeCmd | null | Windows: argument arrays with {pid} |
| engines.<x>.instantCulprit | on | false: the overseer window and the ties search as before |
| engines.<x>.preVerify | on | false: no pre-verify at hand-in; `queueTests` written "off" also turns the hand-in run off |
| engines.<x>.batchShape, engines.<x>.starveHours | on, 48 | false: plain FIFO |
| engines.<x>.play.focus.auto | unset (off) | { manifests, nameRe, refsRe, testsRe, maxFilterChars: 7000, costCapMin: 3 } |
| engines.<x>.play.tiers, engines.<x>.playTiers | on, unset | false: no tier is sent; playTiers maps a tier to the engine's profile |
| budget.hourlyUsdCap, dailyUsdCap, hourlyTokenCap, dailyTokenCap | uncapped | the breaker's caps |
| budget.softCapRatio, budget.criticalRoles, budget.breaker | 0.8, [], on | false: the breaker never pauses or downgrades |
| routing.dataDriven (studio/policy.json) | on | false: today's routing answer |
| roles.compact, roles.shadow | on, on | false: legacy role text for every start; no shadow arm |
| config.strict | false | true: an unknown key is an error now |
| visual.postLand, visual.autoBless | on, on | false: no visual step; never bless |
| visual.budgets, visual.goldenDir, visual.report | {}, .studio/visual/golden, .studio/gates/{engine}-visual-capture.json | per preset { p95FrameMs, drawCalls, textureVramMB } |
| world.walkableGate | on | false: a world can be done with an unreachable region |

A key that starts with `_` is a comment anywhere in the file.

## Older checks whose text changed in this wave (everything else is new, or fixture setup)

- `qa/selftest-c6-standards.mjs`: the id check accepts the registry growing past AS-26 (it had pinned exactly 26),
  and the gaps check compares the audit with the registry's own open gaps (it had pinned AS-23 to AS-26 as the only ones).
- Fixture setup only: `qa/selftest-2671j.mjs` and `qa/selftest-270v.mjs` set `assets.dedup: false` (their stand-in
  models share identical bytes).

## Bringing it to the PC

`npm run upgrade -- --merge` takes the harness folders as before. `studio/game.json` is the studio's own and is not
touched: every feature above runs on its default without it. The files under `studio/handoff/` (asset-sanitizer,
pipeline, replay) are references for the studio to copy; nothing reads them.
