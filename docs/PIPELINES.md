# The seven pipelines

Each studio domain has one canonical pipeline, wired into a gate. A lane that lands without the train (`task done` with no
`--train`) is checked for weakened tests and by the land script, and does not run the lane pipelines yet.
`studio/pipelines.json` lists them, `harness/pipelines/run.mjs` runs them, and
`qa/verify-pipeline-consolidation.mjs` checks the wiring. [UPGRADE-4.0.md](UPGRADE-4.0.md) says what they can refuse.

## The domains

<!-- pipelines:begin, written by node scripts/pipelines-doc.mjs from studio/pipelines.json and the code: do not edit -->
Paths are under `harness/` where they name no other folder. 7 pipelines.

| Domain | Canonical pipeline | Started by | Stages | Parts elsewhere |
|---|---|---|---|---|
| [`asset`](#asset) | `pipelines/asset/core.mjs` | task done: `task.mjs#completeTask` | 9 | 8 |
| [`audio`](#audio) | `pipelines/audio/core.mjs` | task done: `task.mjs#completeTask` | 5 | 8 |
| [`unity-validation`](#unity-validation) | `pipelines/unity-validation/core.mjs` | the engine train: `unity-train.mjs#unityTrainBody` | 14 | 11 |
| [`visual-qa`](#visual-qa) | `pipelines/visual-qa/core.mjs` | the engine train: `unity-train.mjs#close` | 10 | 5 |
| [`config-kickoff`](#config-kickoff) | `pipelines/config-kickoff/core.mjs` | session start: `start-gate.mjs#startGate` | 4 | 0 |
| [`lane-hardware`](#lane-hardware) | `pipelines/lane-hardware/core.mjs` | session start: `start-gate.mjs#startGate` | 8 | 5 |
| [`train-verify`](#train-verify) | `pipelines/train-verify/core.mjs` | the engine train: `engine-rules.mjs#rulesGate` | 5 | 8 |

### asset

Its stages, in order: `select` (`asset-gate.mjs`), `style-lock` (`storyboard.mjs`), `intake` (`asset-intake.mjs`), `class-budgets` (`pipelines/asset/budgets.mjs`), `style` (`pipelines/asset/style.mjs`), `gate` (`asset-gate.mjs`), `evidence` (`pipelines/asset/evidence.mjs`), `catalog` (`pipelines/asset/catalog.mjs`), `outputs` (`pipelines/outputs.mjs`).

Parts that run at another place of the same way: `sanitize-dedup` (`asset-pipeline.mjs`), `budgets` (`asset-budgets.mjs`), `shape` (`asset-shape.mjs`), `sprite-sheet` (`pipelines/asset/sprite-sheet.mjs`), `look-review` (`asset-review.mjs`), `mesh-facts` (`pipelines/asset/mesh-facts.mjs`), `reuse` (`pipelines/asset/library.mjs`), `shared-packages` (`studio-packages.mjs`).

### audio

Its stages, in order: `select` (`audio-gate.mjs`), `voice` (`pipelines/audio/voice/stage.mjs`), `gate` (`audio-gate.mjs`), `capture` (`audio-capture.mjs`), `outputs` (`pipelines/outputs.mjs`).

Parts that run at another place of the same way: `measure` (`audio-measure.mjs`), `voice-script` (`pipelines/audio/voice/script.mjs`), `voice-provider` (`pipelines/audio/voice/providers.mjs`), `voice-local` (`pipelines/audio/voice/local-tts.mjs`), `voice-paid` (`pipelines/audio/voice/elevenlabs.mjs`), `voice-sound` (`pipelines/audio/voice/make.mjs`), `voice-ledger` (`pipelines/audio/voice/manifest-row.mjs`), `lane` (`pipelines/audio/lane.mjs`).

### unity-validation

Its stages, in order: `static` (`unity-craft.mjs`), `csharp` (`pipelines/unity-validation/adapters/unity-csharp-syntax.mjs`), `system-lanes` (`pipelines/lane-hardware/lifecycle.mjs`), `groups` (`pipelines/outputs.mjs`), `art-catalog` (`pipelines/asset/catalog.mjs`), `sound` (`pipelines/audio/lane.mjs`), `play-statics` (`scripts/ut1-baseline.mjs`), `text-assets` (`unity-yaml-lint.mjs`), `saves` (`pipelines/unity-validation/adapters/unity-saves.mjs`), `l10n` (`pipelines/unity-validation/adapters/unity-l10n.mjs`), `release-text` (`pipelines/unity-validation/adapters/unity-release.mjs`), `packages` (`unity-mcp-guard.mjs`), `editor` (`unity-validator-batch.mjs`), `outputs` (`pipelines/outputs.mjs`).

Parts that run at another place of the same way: `ownership` (`scripts/check-system-ownership.mjs`), `purity` (`unity-modularity.mjs`), `compile` (`engine-compile.mjs`), `tests-and-build` (`unity-gate.mjs`), `dimension-rules` (`pipelines/unity-validation/adapters/unity-2d.mjs`), `look-dev` (`pipelines/unity-validation/adapters/unity-lookdev.mjs`), `project-text` (`pipelines/unity-validation/adapters/unity-docs.mjs`), `animation` (`pipelines/unity-validation/adapters/unity-anim.mjs`), `levels` (`pipelines/unity-validation/adapters/unity-level.mjs`), `fonts` (`pipelines/unity-validation/adapters/unity-fonts.mjs`), `import-cache` (`unity-accelerator.mjs`).

### visual-qa

Its stages, in order: `plan` (`pipelines/visual-qa/request.mjs`), `tour` (`unity-capture.mjs`), `shots` (`pipelines/visual-qa/auto-shots.mjs`), `pixels` (`visual-rubric.mjs`), `budgets` (`visual-budgets.mjs`), `bless` (`visual-post.mjs`), `capture` (`pipelines/audio/core.mjs`), `smoke` (`unity-smoke.mjs`), `perf` (`pipelines/visual-qa/perf-budgets.mjs`), `rubric` (`visual-rubric.mjs`).

Parts that run at another place of the same way: `hooks` (`pipelines/visual-qa/adapters/unity-paths.mjs`), `pixels-goldens` (`unity-capture.mjs`), `goldens` (`visual-golden.mjs`), `renderer-proof` (`proof.mjs`), `visual-check` (`visual-check.mjs`).

### config-kickoff

Its stages, in order: `task` (`event.mjs`), `schema` (`config-registry.mjs`), `bible` (`bible-v2.mjs`), `style-lock` (`storyboard.mjs`).

### lane-hardware

Its stages, in order: `profile` (`hardware-profile.mjs`), `disk` (`machine-headroom.mjs`), `ram` (`machine-headroom.mjs`), `stage-reserve` (`stage-reserve.mjs`), `agents` (`hardware-profile.mjs`), `lanes` (`pipelines/lane-hardware/lifecycle.mjs`), `second-gate` (`machine-headroom.mjs`), `budget` (`heavy-budget.mjs`).

Parts that run at another place of the same way: `live-ram` (`machine-headroom.mjs`), `shards` (`pipelines/lane-hardware/sharding.mjs`), `lane-owner` (`pipelines/lane-hardware/classifier.mjs`), `land-builder` (`pipelines/lane-hardware/land-builder.mjs`), `land-peaks` (`land-peaks.mjs`).

### train-verify

Its stages, in order: `names` (`pipelines/train-verify/names.mjs`), `quarantine` (`engine-quarantine.mjs`), `lists` (`rules-red-verdict.mjs`), `judge` (`pipelines/train-verify/core.mjs`), `whole-list` (`pipelines/train-verify/core.mjs`).

Parts that run at another place of the same way: `rules-parts` (`red-verdict.mjs`), `facts` (`pipelines/train-verify/facts.mjs`), `contract` (`pipelines/train-verify/contract.mjs`), `flaky` (`engine-flakes.mjs`), `order-dependent` (`pipelines/train-verify/own-quarantine.mjs`), `main-red-first` (`pipelines/train-verify/main-red.mjs`), `post-land` (`pipelines/train-verify/post-land.mjs`), `records` (`pipelines/train-verify/records.mjs`).
<!-- pipelines:end -->

## Records

A run writes one JSON file, `.studio/records/<domain>/<key>.json`, with the verdict (`pass`, `fail`, `skipped` or
`bypassed`), the failures, every stage's status and reason, who ran it and when. A run that is only a quick check writes
nothing and emits no event. A skip that nobody expected to run is not recorded. A start gate records a refusal, and
repeats of the same refusal are kept quiet for a while. `train-verify` keeps the newest 20 records of a train and 400 in
all.

Each recorded run emits a `pipeline.<domain>` event.

## A forced task done

`asset` and `audio` are the two pipelines of task done. A forced done runs both. A red is waived only with a recorded
force approval:

```
npm run approve -- force <ID> --reason "..."
```

Where no owner key is enforced, the person forcing it and their reason stand in. The record's verdict is then
`bypassed` and keeps the failures, and the event is `pipeline.bypassed` with the approval. With no valid approval the
red stands.

## Adding a stage

1. Put the code in the domain's folder, `harness/pipelines/<domain>/` (engine-specific code goes in its `adapters/`).
2. Add it to the pipeline's stage list in the domain's `core.mjs`: `{ id, run, applies, needs }`. `run` returns
   `{ ok, why, warn, data, outputs }`. `applies` returns `true`, or the reason it is skipped. `needs` lists earlier
   stages.
3. Add the stage to the domain's row in `studio/pipelines.json` and run `node scripts/pipelines-doc.mjs` (it writes the list above): `{ "id", "module", "symbol" }`, plus `"at"` when the
   caller is not the canonical file. Every new file under `harness/pipelines/` has to be named in its row. A declared
   condition on the way (`guards`, `passed`) or an operator tool that changes the `baseline` counts is changed in the
   same edit.
4. Give the probe `qa/pipeline-probes/<domain>.mjs` a bad input the new stage refuses and a good one it passes
   (`qa/pipeline-probes/_example.mjs` shows the shape). A probe runs the real gate caller in a temporary studio with no
   opt-in setting.
5. Run the check below.

## Reading the check

```
node qa/verify-pipeline-consolidation.mjs --strict
```

It needs the `typescript` package (`npm ci`); without it, it checks nothing and exits 2. Exit 0 means no `FAIL` line.
Each line is `PASS`, `FAIL` or `OPEN` with a check id:

| Id | Checks |
|---|---|
| `SELF-...` | the checker notices planted faults in a made-up studio |
| `REGISTRY`, `BASELINE` | the file's shape, and that open rows and conditions did not grow |
| `R1` to `R2` | one canonical per domain, its file there, merged and retired files gone or forwarding |
| `R3`, `R4` | the gate calls its way to the canonical, and every condition on the way is declared |
| `R5`, `R6` | the canonical calls each stage, and every listed module has a caller |
| `R7`, `R8` | a shim only forwards, and no new code judges outside the pipeline |
| `MUT-<domain>` | removing a link or making it opt-in is noticed |
| `R9-<domain>` | the probe: the gate refuses a bad input and lets a good one through |

A row with `"status": "open"` is not wired yet: its findings are `OPEN` lines and fail nothing, except under `--strict`,
where any open row fails (`STRICT`). The last lines give the open rows, the counts and the pass total.
