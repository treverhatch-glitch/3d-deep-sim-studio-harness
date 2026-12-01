# 3.3.0: a red on a lane's own tests ends in minutes (`docs/RELEASE-3.3.0.md`)

Written 2026-12-01, the day 3.2.1 was merged. One thing drives this release: the overseer's twelve requests after
fourteen hours of a real studio on 3.2.0, each checked against that studio's own event log before anything was built.
With it come the measures the baseline of the overhaul plan lacked. Only this page and the one for 3.2.0 are kept;
older release notes are in git history.

## Why

Fourteen hours on 3.2.0: five engine trains, one landed. 3.2 had fixed the red that is no lane's fault. What was left
was the opposite case: three reds were each on tests that a lane of the batch had itself added or changed. Each such
lane was green alone and red in the batch. Each cost 1.5 to 2.5 hours (a retry "before anyone is blamed", then a
search), and each time the overseer read the owners off the failing names in about a minute, cancelled, held those
lanes by hand and restarted. And every rules check after a land run started from nothing.

## What was added, by request

| # | Request | What the harness does now | Default |
| --- | --- | --- | --- |
| R1 | A red hook for the overseer | On every red (land run, rules check, check ahead) ownership is asked first: which lanes of the batch add or change the file that declares the failing test's class. One event `task.train.<x>.red` names tests and owners. Every failing test owned: the owners are held and handed back with cause `own-tests`, the rest land in the same train; no retry, no hunt. Not every test owned: `overseerWindowMin` minutes for `npm run task -- train decide <train> --hold T-a,T-b [--restart] --by <name> --why "..."`, then the steps of 3.2 | `ownTestsRed: "hold"`; window 0 (off) |
| R2 | A lane's own new tests run with the queue at hand-in | `queueTests`: `"edit"` runs the classes of the test files the lane changes, by name, on the target with the lanes queued ahead and this lane; red with the queue and green alone refuses the hand-in and names candidate lanes; red alone refuses it as the lane's own red; any unknown is not judged. `"play"` also runs Play Mode ones through the land script's probe | `"off"` |
| R3 | Alone after one red | A lane held by R1 lands in a run of its own next time; the mark goes when it lands; a new head lifts the hold | On with R1 |
| R4 | Crowded files | A hand-in whose files two or more queued lanes also change says so; `train status` lists files three or more queued lanes change. Nothing is refused or reordered | On |
| R5 | The by-name filter must match (B-170) | In 3.2.1 | - |
| R6 | Quarantine in a Unity land script | `STUDIO_UNITY_QUARANTINE_FILTER` (`!A;!B`) for runs with no filter of their own; quarantined names are left out of the harness's own positive filters; `docs/examples/land-quarantine.md` | On when names are quarantined |
| R7 | The daily full run never jumps the queue | `fullLandWhen`: `"idle"` or a window `"HH:MM-HH:MM"`. It says its usual length before it starts. Overdue pages once and waits | `"idle"` |
| R8 | A restart keeps the rules greens | The cause was a land run rewriting files under a rules input folder. The harness fingerprints the inputs before and after its own land run and leaves out what the run rewrote (`rules.inputsWritten`). A rules check's event counts the parts that ran again by reason | `"ignore"` |
| R9 | Outside jobs are supervised | `npm run heavy -- start --name <name>` refuses a second live copy; named jobs show in `studio:status` and the Studio Status post; a job's cost is read from its log when it ends | - |
| R10 | Two faults | `task start` makes the engine worktree for a task with no branch of its own; the disk warning no longer ends a command with exit 13 | - |
| R11 | Idle copies under the disk floor | The default janitor run removes engine copies that are done or pushed, clean and not in use, oldest first, until the disk is 5 GB over the floor | - |
| R12 | Builders held by memory | Under 2 builders for 30 minutes with tasks waiting: the status names who holds the memory and, when known, until about when | - |

## The measures

The overhaul plan's baseline could not answer three questions from the event log. Now it can.

- Every `engine.land` event carries `train`, `round`, `mode` (`batch`, `by-name`, `target`, `full`) and `tests`.
- Every hand-back carries `cause` (one of `land-red`, `rules`, `compile`, `conflict`, `empty`, `own-tests`, `precheck`,
  `target`, `infra`, `other`) and the lane's `head`.
- Owner-level events (`decision`, `delegation.used`, `beta.use`, `approval.*`, a train cancel, a train hold) carry
  `actor` and `onBehalfOf`; one act written as two events shares `meta.act`.
- `npm run upgrade -- --during-train` needs `--why`, and `upgrade.merged` records it with the trains that ran.
- `npm run baseline -- <folder>` runs the frozen measuring script (`scripts/baseline.py`, SHA-256 `663db319...9076`);
  `scripts/check-event-names.mjs` fails when one of the 39 event names it reads is no longer written.
- The made-up train bench (`scripts/bench-train.mjs`, `docs/BENCH.md`, its online job) is removed: it agreed with its
  author. A replay of recorded days is planned in its place.

## What changes without a setting

1. A red whose failing tests all belong to lanes of the batch holds those lanes at once. Before, the batch was run
   again and searched.
2. The daily full run no longer runs at the end of a train with lanes waiting. A studio whose queue is never empty and
   that names no window gets a page, not a full run.
3. A file under a rules input folder that the land run rewrites is left out of the inputs, with a warn event.
4. Under the disk floor, the default janitor run removes clean engine copies that are done or pushed.
5. `task start` by hand makes the engine worktree.
6. `--during-train` without `--why` is refused.

## Existing checks changed on purpose

- `283b` (the 2.83 blame check), `284t` (two checks), `285a` (one), `299a` (d): where a lane adds the file of the failing test, the lane is now
  "handed back with cause `own-tests`, still queued" and no longer "dropped by evidence". Kept: the names read from the
  results file or the stage report, the run counts, the lanes that land.
- `299a` (e, f, g) test the by-name step itself and set `ownTestsRed: "hunt"`; their assertions are unchanged.
- `283b`, `284h`, `285a`, `286b`, `291a`, `298a`: the full run at the end of a train with lanes waiting is gone.
- `320k` (k8, k9): the guess by file times and its event are gone; an unwatched rewrite is an ordinary changed input.
- `296e`: its `--during-train` call passes `--why`.
- The bench's unit is removed with the bench.

## Proof

- Units `330t` (9 checks), `330k` (7), `330f`, `330j` (6), `330m` (7), `330o` (4), `330l` (6), `330q` (5), `330z` (6).
  `330t` (t1) is the overseer's own acceptance test: 12 lanes, 2 that clash, 2 land runs in all, the other 10 land.
- A real Unity editor online (job `engine-unity-real`): with `-testFilter "!<name>"` the editor was green, ran 9
  tests and not the failing one; with `"<positive>;!<negative>"` it ran the positive only.

## Limits, said plainly

- Nothing here has run at a studio. The stand-ins are stand-ins.
- `queueTests: "play"` has no check. Whether a studio's land script accepts bare class names in the probe is unknown;
  if it does not, the lane is queued as not judged.
- The PowerShell and bash snippets for the quarantine filter run in no check.
- A lane that only edits a test file another lane breaks is held as its owner. The next red has no owner left and the
  search of 3.2 takes over: one extra land run.
- The first land run after the upgrade is still followed by one full rules check, when the rewritten files are found.
- A person who edits a rules input while a land run is going is recorded as the run's write, for 20 runs.
- `scripts/check-top-level-await.mjs` does not catch a cycle through three dynamic imports (the one R10 fixed).
- `engine.land` `mode: "full"` has no check; a compile-only run writes no `engine.land` event.
- Windows: the units ran there only in the online checks.

## Size

This release is bigger, not smaller, and says so. Against 3.2.1:

| | 3.2.1 | 3.3.0 |
| --- | --- | --- |
| `harness/` lines | 90,176 | 90,668 (+492) |
| `harness/`, `qa/` and `scripts/` lines together | 170,577 | 172,537 (+1,960; 1,383 of them checks) |
| Settings | - | 5 new config keys (`ownTestsRed`, `overseerWindowMin`, `fullLandWhen`, `queueTests`, `rules.inputsWritten`), 1 new variable handed to land scripts |
| Commands | - | 2 new (`task -- train decide`, `baseline`), 1 removed (`bench:train`) |

Removed: the bench (498 lines, its 7 profiles, its unit and its online job), the 3.2 guess by file times, the full
run's end-of-train path. The overhaul plan's rule that every phase lowers the four counters starts with its phase 1;
this release is the last one before it and does not meet that rule.

## For a studio taking it

1. Upgrade between trains: `npm run upgrade`, then `npm run upgrade -- firstday` (it lists the three defaults above).
2. Name a quiet window if the queue is rarely empty: `engines.<x>.fullLandWhen: "01:00-06:00"`.
3. For `targetRed: "past"` on Unity, add the snippet of `docs/examples/land-quarantine.md` to the land script.
4. Leave `queueTests` off until a week of `red` events shows how often an own-test red still reaches a land run.
5. `rules.inputsIgnore` entries for files the land run rewrites are no longer needed; they do no harm.
