# After a red: who leaves the batch, and on what evidence (3.4.1)

An engine train runs a batch of lanes. When the land run is red, the train decides who leaves the batch and who still
lands. This page lists every way it does that, with the evidence the code has at that point, and compares the list
with the owner's rule. The switch `STUDIO_GUILTY_LANE` (on by default since 3.5.0; `=off` is the escape hatch)
closes the gaps the list shows.

The owner's rule, in four sentences:

1. The culprit is identified by a run (the failing tests run with a lane alone, or without it), not by suspicion.
2. Only it leaves; the others continue in the same train.
3. The others land only after a complete green run of the tree without it.
4. A red that no single lane reproduces is named flaky or a combination by a written rule, with an event; never a
   pass that nobody can see.

## The table, as the code is without the switch

`steps` is `harness/engine-steps.mjs`, `train` is `harness/unity-train.mjs`, `rules` is `harness/engine-rules.mjs`.
"Proves" means a run showed the lane red with it, or green without it. "Suggests" means no run did.

| How a lane leaves, or how a red batch still lands | Evidence at that point | Proves or suggests | Rule |
| --- | --- | --- | --- |
| Merge conflict: the merge names the lane; handed back (steps:65) | the merge itself | proves (not a test red) | meets |
| Own-test hold: lanes owning a failing test are held and land alone next time (steps:71-76, train:2416, train:1426) | the lane's diff adds or changes the failing test's file, or a file its stack names | suggests | does not meet (1), (2) |
| Own-test hold in the rules check (rules:2228, train:1552, train:1563) | the same ownership | suggests | does not meet (1), (2) |
| A person's hold (`train decide`, steps:74) | a person's decision | a person's call | not judged here (unchanged) |
| Retry by name after a red, pass lands (steps:86, :87, :90; train:2548-2556) | the same tree red once, the failing tests green by name | flaky, named by the `flaky` or `test.timeout_flake` event | meets (4) in the first round; does not meet (3) in a round after a lane left: the lanes left land by name |
| Known-red run, pass lands (steps:96, :102) | the target is red on those tests | target's red, not a lane's | meets (target rule) |
| Target alone red: every lane waits, nobody blamed (steps:97, :103, train:2422) | a by-name run of the target with no branch | proves the target | meets (unchanged) |
| Without the suspect, by name green: suspect handed back, the rest start a new round (steps:116, train:2423) | green WITHOUT it | proves; the next round is a complete run | meets (1), (2), (3) |
| Without the suspect, complete run green: the rest land, suspect handed back (steps:116; train:2469 turns a by-name step complete when the failing tests are the suspect's own new tests) | green without it; but when the tests exist only in the suspect, "green without it" ran none of them | proves, except for the suspect's own new tests: then suggests | does not meet (1) in that case |
| Apart: untied lanes green, they land; tied go on (steps:117) | complete green run of the untied | nobody leaves | meets |
| One lane left in the round, red: handed back (steps:119) | red with it alone on the target | proves | meets |
| Compile error in files only some lanes change: handed back (steps:123) | the compiler names files only they change | suggests (no run; may be several) | does not meet (1), (2) (unchanged: no by-name run exists for a compile red) |
| Bisect capped: every lane of the red range handed back (steps:140) | the range is red; no lane alone | suggests (several) | does not meet (1), (2): the cap's own fallback (unchanged) |
| Bisect: the culprit red alone, handed back (steps:148, :152) | red WITH it alone on the target | proves | meets (1), (2); the next round is complete: (3) |
| Bisect: the culprit green alone: no one is handed back, rounds split (steps:147, train:2419) | the red prefix, the lane alone green | no single lane reproduces | does not meet (4): a `bisect` event, no rule named, no repeat of the set |
| A run with no result (error, timeout): every lane stays queued (train:2558) | none | nobody blamed | meets |
| Held after the pick (train:1451), deferred (train:1465) | not tested in this batch | not a red | not judged here |
| The rules check: suspects confirmed red with, green without (rules:2303); the red prefix's last lane (rules:2314) | runs | proves | meets |

Every hand-back and every own-test hold ends its round; the next round starts with a complete land run
(`nextStep` with no results). So (3) holds for the first run after a lane leaves; it fails only when that run is red
and a retry by name lands it.

## Verdict per sentence, without the switch

1. Does not meet: own-test holds (land and rules stage) and "green without" on the suspect's own new tests.
2. Does not meet: an own-test hold can take several lanes off one red (the fallout case).
3. Meets for the first run after a lane leaves; does not meet when that run is red and a retry by name lands it.
4. Partly: a retry's pass has its `flaky` event; a culprit green alone has a `bisect` event with no rule and no repeat.

## With `STUDIO_GUILTY_LANE` on (the default since 3.5.0)

- Ownership is a suspicion. Before anyone is held, each owner's failing tests run by name with that owner alone on the
  target (step `owner-alone`). The first owner red alone is held as before (own-test, lands alone next time); the
  others stay. Owners green alone stay, and the search goes on as before: the blame suspect without it, then the
  bisect, each a run. More owners than `STUDIO_ENGINE_BISECT_MAX`, or a red that names no test the land script can run
  by name: the hold as today, and a `blame` event with `rule: capped` (or `no-names`) says so.
- The rules check holds no lane on ownership (a person's decision still holds); its own runs decide.
- "Without the suspect" proves nothing when the failing tests exist only in the suspect: the step is skipped and the
  bisect goes on (no complete run without it lands the others).
- After any lane left the batch in this train, a retry that would land by name is a complete land run (the same path
  as `STUDIO_RETRY_SAME_TREE`, its `retry_complete` event names `STUDIO_GUILTY_LANE`).
- No single lane reproduces (the bisect's last lane is green alone), the written rule:
  - the smallest red set (the bisect's red prefix) is run again by name if no run since the first one was red;
  - red again: `combination`. The lane queued last in that set is handed back, named with the others in a `blame`
    event with `rule: combination`; the others go on and land only on a complete green run;
  - green: `flaky`. A `flaky` event with `rule: flaky` names the tests and the lanes; nobody is handed back; the
    lanes start a new round, so they land only on a complete green run;
  - red on the target alone: the wait for the target, unchanged.
- The train's `done` event gains `blame: { proven, suspected, byNameRuns }`: lanes that left on a run's proof, lanes
  that left on suspicion (an own-test hold past the cap, a compile tie, a capped bisect, a combination's pick), and the
  by-name runs of the train.

## The red ranker (3.5.1)

When the land run is red and the file rules tie no single lane to it (no suspect, the lanes not split apart), a cheap
model can rank the lanes from the failing tests, the log's failing lines, each lane's task title and changed file names
(`harness/red-rank.mjs`). It asks through the harness's own model route (`route.mjs`, role `red-ranker`, the default
chain); what agents and tests wrote goes to it as marked, untrusted material.

- `engines.<x>.redRank` in `studio/game.json`: `"shadow"` (the default), `"on"`, `"off"`.
- Shadow: it is asked, its ranking and pick go to `.studio/red-rank.jsonl` and a `red_rank` event; the plan is the one
  without it. At the train's end a `red_rank_end` event and row say whether its top pick was a lane the train proved.
- On: a clear pick (score at least 0.6 and 0.15 over the next) becomes the suspect, tried first. It is never more than
  a suspect: the check of the target alone still runs first; then the batch without it; green without it is not
  proof, so it runs alone. Red alone hands it back (proof: alone). Green alone takes the rule above: the red set
  again by name; red is a combination (it goes back), green is flaky and the lanes start a new round. Red without it:
  the usual search, and nobody leaves on the pick. One order for both: `engine-steps.mjs` `rankedStep`.
- No call when a suspect or a split exists, when no failing test is named, or with `"off"`. An answer that names a
  lane twice or a lane not in the batch, no clear top, or a route failure: no pick, the usual search goes on.

## The same test red again, and what judged the target (3.7.0)

`harness/red-repeat.mjs`; the record is `.studio/train/<x>-reds.json`.

- **Common suspects.** Each red batch is noted (its lanes and failing tests). When one test is red in two batches in a
  row (two trains, or two rounds of one train) and the target alone is not red on it, the lanes that were in every
  one of those batches are the common suspects. They are ranked by red-rank's own lane files: a lane that changes
  files in the test's folder, its assembly's folder (`.asmdef`), a folder its failure names or a `play.focus.map`
  entry whose filter takes the test comes first. One `task.train.<x>.common_suspects` event says them with ONE
  command (`train decide <train> --hold A,B,D --restart`: the rest land, the held ones are tested alone next). With
  `redRank` `"on"` the train holds them itself and goes on. At most half the lanes of those batches (rounded up) are
  held at once; when the common set is the whole batch nothing is held and the search starts.
- **What judged the target.** Every "the target alone is green/red" line says its Play run: "on a full Play run of
  240 test(s)", "on a selected Play run of 40 test(s)" or "on 3 test(s) by name" (a script that ran more tests than
  it was named is not a by-name run). The `target_alone` event and `engine.red_on_target` carry `meta.play` and
  `meta.count`.
- **A retry that cannot run by name.** Before "one more run ... re-running only N failed tests", the train checks the
  names can run by name here (safe names, the Play Mode probe on, no by-name run cut this train, a test stage, full
  names). If not, the line says "these N test(s) cannot run by name here (why): the retry is a full Play run, about M
  min" and the `retry` event has `meta.full: true`. With `redRank` `"on"` that full retry of an unchanged tree is
  skipped for the search, unless every failure is a listed flaky test.
- **full_run_overdue.** Its line says how many minutes a full Play stage adds over a selected one (the last of each on
  record, `.studio/engine/<x>-play-kinds.json`). A land run whose Play stage ran in full and completed, green or red
  naming its tests, counts as the full run done: the Play Mode selection comes back.
