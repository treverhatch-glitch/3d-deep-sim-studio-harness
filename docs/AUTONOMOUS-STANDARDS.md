# Autonomous standards

The standing checklist of everything the harness does by itself, bound to the event that fires it, so the next game inherits every standard behaviour.
To add an entry, add the entry in the same change as the behaviour and its test; bump registryVersion.

| ID | Name | Trigger event | Code location | Status | Evidence |
| --- | --- | --- | --- | --- | --- |
| AS-01 | every session start passes one gate | agent.start | harness/start-gate.mjs#startGate | autonomous | selftest:c2-gate |
| AS-02 | a red a lane owns goes to its owner's proof with no person | task.train.red | harness/engine-steps.mjs#stepInput | autonomous | selftest:c2-marks |
| AS-03 | a red on the target is quarantined for 48 hours with a fix task | engine.target.red | harness/engine-quarantine.mjs#quarantineTargetRed | autonomous | selftest:c2-marks |
| AS-04 | the pre-land playthrough hands a broken lane back before any long stage | train.land.start | harness/two-phase.mjs#preLandStep | autonomous | selftest:c3-playgate |
| AS-05 | a red after landing is reverted by a checked revert, its dependants with it | train.post_land.red | harness/two-phase.mjs#twoPhaseTick | autonomous | selftest:c3-gate |
| AS-06 | a hung land run is ended by the train's own watch and started once more | train.land.look | harness/land-hang.mjs#hangLook | autonomous | selftest:c3-hang |
| AS-07 | the machine's failures get exactly one retry, then stop labelled infrastructure | train.land.not_run | harness/land-hang.mjs#hangStep | autonomous | selftest:c3-hang |
| AS-08 | an aider-driven builder on an engine track works in its engine lane with exact-case paths | agent.start | harness/lane-paths.mjs#sessionDirFor | autonomous | selftest:c3-lane |
| AS-09 | a second Play half is admitted by the machine's room at every land run | train.land.start | harness/machine-headroom.mjs#secondStageAdmit | autonomous | selftest:c4-headroom |
| AS-10 | no new builder session under 8 GB of commit headroom | supervisor.pass | harness/machine-headroom.mjs#sessionsAllowed | autonomous | selftest:c4-headroom |
| AS-11 | the test runner is told when to recycle its process | train.land.start | harness/test-recycle.mjs#recycleDefaults | autonomous | selftest:c4-plans |
| AS-12 | a .NET stage leaves no build server behind | rules.stage.end | harness/compile-residue.mjs#endResidue | autonomous | selftest:c4-residue |
| AS-13 | a failing test nobody owns is suspected of the lanes whose footprint holds it | task.train.red | harness/lane-groups.mjs#footprintOwners | autonomous | selftest:c4-plans |
| AS-14 | the janitor prunes under a floor from the measured worktree | supervisor.pass | harness/janitor-pressure.mjs#janitorPass | autonomous | selftest:c4-janitor |
| AS-15 | a mechanical after link is cleared and an already-done task closed on a proof | line.pass | harness/dep-cleanup.mjs#cleanupPass | autonomous | selftest:c4-depclean |
| AS-16 | every brief carries the standard practice that fits the task | brief.written | harness/dev-practices.mjs#briefPracticeSection | autonomous | selftest:c4-practices |
| AS-17 | a changed path no map entry takes runs the smoke set and is recorded for the map | train.land.start | harness/engine-rules.mjs#playSelection | autonomous | selftest:310i |
| AS-18 | the warm editor comes on when the land script says it honours it | train.land.start | harness/land-contract.mjs#contractHonours | autonomous | selftest:c6-doctor |
| AS-19 | the land script's contract echo is kept and ignored hints are reported | train.land.end | harness/land-contract.mjs#recordEcho | autonomous | selftest:c6-doctor |
| AS-20 | the features doctor audits the 14 features and this registry | digest.daily | harness/features-doctor.mjs#doctorScan | autonomous | selftest:c6-doctor |
| AS-21 | tests wait in game time on a fixed, seeded tick | train.land.start | harness/game-clock.mjs#clockHints | autonomous | selftest:c5-clock |
| AS-22 | the graphics split takes every graphics category the project uses | engine.gate.start | harness/unity.mjs#graphicsSplit | autonomous | selftest:c4-graphics |
| AS-23 | a hashed result store lets unchanged tests be skipped on a sampled proof | train.landing | harness/play-cartridge.mjs#recordHook | P0_gap | selftest:c6-cartridge |
| AS-24 | classes over five minutes are queued for a split | rules.times.recorded | harness/shard-times.mjs#overLimit | P0_gap | selftest:c4-shards |
| AS-25 | the post-land build and the after-land tour never overlap | train.post_land.start | harness/heavy-budget.mjs#GPU_CLAIM | P0_gap | selftest:c4-residue |
| AS-26 | graphics are compressed right after import | asset.imported | templates/land-contract/README.md#asset-import | P0_gap | - |
| AS-27 | the logbook takes in events and spools with no model call | stats.ingest | harness/stats/ingest.mjs#ingest | autonomous | selftest:w1-ingest |
| AS-28 | an infrastructure red is retried once alone and never counts against a lane | train.red | harness/infra-red.mjs#classifyRed | autonomous | selftest:w5-infra |
| AS-29 | build folders are tidied at every post-land verdict, failed ones first | train.post_land | harness/build-cleanup.mjs#afterVerdict | autonomous | selftest:w5-builds |
| AS-30 | locks of dead processes are reclaimed before a train boards | train.start | harness/daemon-watchers.mjs#reclaimBeforeBoarding | autonomous | selftest:w5-watchers |
| AS-31 | assets are sanitised, checked for duplicates and gated at hand-in | task.done | harness/asset-pipeline.mjs#assetPipeline | autonomous | selftest:w5-sanitize |
| AS-32 | orphaned work-copy engine caches go under disk pressure | supervisor.pass | harness/worktree-cache.mjs#pruneOrphanCaches | autonomous | selftest:w5-wtcache |
| AS-33 | an ignore-only batch skips the rules stage and owes a full run | train.rules | harness/rules-skip.mjs#rulesSkip | autonomous | selftest:w6-rules-compile |
| AS-34 | slot 2 is admitted on commit headroom and suspended below the floor | train.land.start | harness/machine-headroom.mjs#canAdmitSlot2 | autonomous | selftest:w6-slot2 |
| AS-35 | a red one lane alone is tied to opens no overseer window | train.red | harness/culprit.mjs#instantCulprit | autonomous | selftest:w6-culprit |
| AS-36 | batches are shaped by cost and no lane waits past the starvation cap | train.start | harness/batch-shape.mjs#shapeBatch | autonomous | selftest:w6-batching |
| AS-37 | routine work goes to the cheapest model that holds the land floor | agent.start | harness/model-score.mjs#pickModel | autonomous | selftest:w4-routing |
| AS-38 | spend past the hourly or daily cap pauses non-critical starts with one alert | agent.start | harness/spend-breaker.mjs#evalSpendBreaker | autonomous | selftest:w4-routing |
| AS-39 | legacy role names resolve to five roles and their packs | agent.start | harness/role-packs.mjs#roleFor | autonomous | selftest:w2-roles |
| AS-40 | the dispatcher closes proven no-ops and requeues a timed-out ask once | supervisor.pass | harness/dispatcher-authority.mjs#authorityPass | autonomous | selftest:w2-roles |
| AS-41 | golden frames are blessed only when no landing is unverified | train.post_land | harness/visual-post.mjs#postLandVisual | autonomous | selftest:w3-visual |
| AS-42 | a world is done only when every walkable node is reachable | task.done | harness/walkable-gate.mjs#checkWalkable | autonomous | selftest:w3-visual |
| AS-43 | a train resumes after a harness exception from its last finished stage | train.error | harness/infra-red.mjs#resumePlan | P0_gap | selftest:w5-infra |
| AS-44 | lanes that share files are merged speculatively while they wait | task.queued | harness/pre-verify.mjs#preVerifyGroup | P0_gap | selftest:w6-culprit |

## Gaps

- AS-23 a hashed result store lets unchanged tests be skipped on a sampled proof: the store, certificate, sample and soundness rule are built and tested; no runner gives per-test keys (code closure and traced assets) yet, so nothing is recorded or skipped: the engine-side key export is game-repository work (studio/handoff)
- AS-24 classes over five minutes are queued for a split: the list and the queue entries are produced on demand (node harness/rules-times.mjs over --json); filing them from the daily digest is not wired
- AS-25 the post-land build and the after-land tour never overlap: the exclusive group machine:gpu exists and a tour takes it (npm run heavy -- --kind after-land-tour); the post-land build still runs under the engine's own exclusive claim, because a job kind belongs to one group
- AS-26 graphics are compressed right after import: import presets live in the game repository: delivered as a handoff, not harness code
- AS-43 a train resumes after a harness exception from its last finished stage: the train does not save its finished stages on an exception yet: the decision function and its test are in
- AS-44 lanes that share files are merged speculatively while they wait: the detached group check is not started by the train or the hand-in yet
