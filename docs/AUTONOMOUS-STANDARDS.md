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

## Gaps

- AS-23 a hashed result store lets unchanged tests be skipped on a sampled proof: the store, certificate, sample and soundness rule are built and tested; no runner gives per-test keys (code closure and traced assets) yet, so nothing is recorded or skipped: the engine-side key export is game-repository work (studio/handoff)
- AS-24 classes over five minutes are queued for a split: the list and the queue entries are produced on demand (node harness/rules-times.mjs over --json); filing them from the daily digest is not wired
- AS-25 the post-land build and the after-land tour never overlap: the exclusive group machine:gpu exists and a tour takes it (npm run heavy -- --kind after-land-tour); the post-land build still runs under the engine's own exclusive claim, because a job kind belongs to one group
- AS-26 graphics are compressed right after import: import presets live in the game repository: delivered as a handoff, not harness code
