# The seven pipelines

Each studio domain has one canonical pipeline, wired into a gate that a task or landing cannot skip.
`studio/pipelines.json` lists them, `harness/pipelines/run.mjs` runs them, and
`qa/verify-pipeline-consolidation.mjs` checks the wiring. [UPGRADE-4.0.md](UPGRADE-4.0.md) says what they can refuse.

## The domains

All paths in the table are under `harness/`.

| Domain | Canonical pipeline | Gate that calls it | Stages | Record key |
|---|---|---|---|---|
| `asset` | `pipelines/asset/core.mjs` | task done: `task.mjs` `completeTask` | select, style-lock, intake, class-budgets, gate, sanitize-dedup, budgets, shape, evidence, look-review, mesh-facts | task |
| `audio` | `pipelines/audio/core.mjs` | task done: `done-gates.mjs` `gatesAtDone` | select, voice, gate, measure, capture, and the voice steps | task |
| `unity-validation` | `pipelines/unity-validation/core.mjs` | each lane in the Unity train: `lane-checks.mjs` `runLaneChecks` | static, play-statics, text-assets, editor, ownership, purity, compile, tests-and-build, dimension-rules, look-dev, project-text, animation, levels | task, else `lane` |
| `visual-qa` | `pipelines/visual-qa/core.mjs` | after a landing: `after-land.mjs` | plan, tour, pixels, budgets, bless, capture, smoke, rubric | train |
| `config-kickoff` | `pipelines/config-kickoff/core.mjs` | session start: `start-gate.mjs` | task, schema, bible, style-lock | task, else `role-<role>` |
| `lane-hardware` | `pipelines/lane-hardware/core.mjs` | session start: `start-gate.mjs` (heavy jobs and a second gate ask it too) | profile, disk, ram, live-ram, stage-reserve, second-gate, budget, agents, lanes, shards, lane-owner | kind and task |
| `train-verify` | `pipelines/train-verify/core.mjs` | a red run in the engine train: `engine-rules.mjs` | names, quarantine, lists, rules-parts | train (else engine) and stage |

The `stages` list of a row names each part of the domain and its module. Some parts, such as `compile` or `shards`, run
where the train or the planner calls them, not inside the runner's chain. The row's `at` field says where.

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
3. Add the stage to the domain's row in `studio/pipelines.json`: `{ "id", "module", "symbol" }`, plus `"at"` when the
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
