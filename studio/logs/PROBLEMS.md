# Problems and workarounds

One block per problem. **Harness fix?** says whether the harness itself should change (then it goes into
PROPOSALS.md for Hatch). Mark **open** or **fixed**, with the date.

### P-005 — Couldn't read the GPU model through Task Manager · open
- **What happened:** computer use opened Task Manager, but clicks on the GPU page didn't register. The visible label reads "NVIDIA GeForce R…" (cut off).
- **Why:** Task Manager is a protected Windows app, granted at "click" level; it likely ignored clicks from a non-elevated process.
- **Workaround:** ask Hatch for the model, or read it in the NVIDIA app or Settings → System → Display → Advanced display.
- **Harness fix?** No.

### P-009 — HDRP and its setup can't be run or tested from Claude's side · open
- **What happened:** the HDRP switch and every Unity editor step need Unity with a licence; Claude's machine has neither.
- **Workaround:** a one-click set-up script that logs DONE/SKIPPED per setting; Hatch (or a bot on his PC) runs it and
  sends the Console text; CI runs the Windows build once the licence secrets exist.
- **Harness fix?** Later: a bot on Hatch's PC runs `npm run engine:gate` and posts the result.

### P-346 — timing checks fail under load in the online runs · open
- **Evidence:** 16 November, four runs queued at once: "task lane gives each builder its own folder", "the supervisor starts a fresh agent per task", "2.77.0 (p, P9.6)" and "2.69.0 (q, 1)" each failed once and passed on the re-run of the failed job. Each re-run costs about 40 minutes.
- **Workaround:** re-run the failed job and note it on the pull request. Do not queue four runs at once.
- **3.1:** `2771a` (reads its starting count after `train leave` returns) and `299b` b2b (counts the landing train's own rules runs, not the check ahead for the next lane) fixed after one red each online; `299b` was reproduced red on 3.0.0 under CPU load. `277p` "A goes red while B verifies" pinned two of the three true discard reasons; on a slow runner the first train had already landed the rest, and the check now accepts that reason too. The director ping ("starts STUDIO_DIRECTOR_CMD once") read the started Director's mark after a fixed 1.5 s and found none on a slow Windows runner; it now waits for the mark, then the same 1.5 s for a second start. Still open: the tester drive.
- **3.0:** five more wait for the thing itself: "--lanes auto" and "a fresh agent per task" (the two most often red), `277p`, `284u` (a train cancel is now claimed once, a product fix) and `290b` (runs paired by marker files; the fixed stand-in length is gone). Still open: `2771a`, the tester drive, the director ping.
- **2.98:** `290b` "two runs admitted ... their times overlap" failed on Windows in three online runs in a row: the stand-in land run lasted 0.4 s and each step's start-up had grown past it, so two runs started together no longer overlapped. The stand-in now lasts 2.5 s. `277p` "someone moves main" failed once on Linux and passed on a re-run. `284u` "train cancel" got two `cancelled` events once on Windows (the train announced its own cancel before it was ended): a race in the product, open.
- **2.97:** `290b` "the second gate's script moves the target" failed once among 11 units run together on a 2-core machine with other tests running, and passed three times out of three alone.
- **2.96:** the two supervisor-window checks ("two builders without lanes never run at once", "agent names never repeat across supervisor restarts") failed on Windows in the first online run of 2.95 and passed on the re-run; they now wait until one agent is live and then watch a window.
- **2.95:** "with --lanes auto, each lane gets its own agent holding that folder" failed in two of the three online runs of 2.94 (Windows) and passed on the re-run each time.
- **2.94:** seen once more, on main's run after the 2.93 merge, on Windows: "a ping starts STUDIO_DIRECTOR_CMD once, then waits out the cooldown" (starts=0). It passed on the same tree in the pull request's run an hour earlier.
- **2.92:** "task lane gives each builder its own folder" now waits for the thing itself. The same change to "the supervisor starts a fresh agent per task" was withdrawn (the next check, "--lanes auto", then failed 2 runs in 8: only one lane got its agent, even with a 90 s wait; cause not found). Left: that check, `2771a`, the tester drive, `290b` second gate, `277p` "someone moves main", "two builders without lanes", "--lanes auto".
- **2.91:** three were given a hand-shake in place of a clock (`269q`, `2601m`, `277p` B-before-A). Left: the two supervisor-window checks, `2771a`, the tester drive, and two seen under load on 17 November (`290b` second gate, `277p` "someone moves main").

### P-370 — on Windows a train cancel started from a cut-down environment could not read the process list · open (the unit fixed 2.94, before the merge)
- **Evidence:** pull request 96, second online run and its re-run, Windows only: `294a` (g) red twice the same way. `train cancel` said "the process list could not be read: ETIMEDOUT" (the one PowerShell call took over 16 s), so the train was not ended and neither was the check ahead. `284u` runs the same cancel on the same runner and passes: it passes Windows' own system variables through to its helpers (2.84), and `294a` did not.
- **Fix:** `294a` passes them through, as the fifteen engine units since 2.84 do. Nothing in `harness/` changed. The third online run passed with them, every check of `294a` green on Windows.
- **2.96, measured on an online Windows machine:** from a unit started under a bash shell, a PowerShell that calls no cmdlet answers in 0.3 s and a `[wmisearcher]` query in 0.1 s, while `Get-CimInstance Win32_Process` printed nothing in 19 s. `PSModulePath` there begins with a large module folder; a cmdlet from a module makes PowerShell search those folders first, which is the likely cause. No variable was missing.
- **Open:** `harness/proc-identity.mjs` still reads the process list and start times with `Get-CimInstance`. It works from a studio's normal shell. Moving it to `[wmisearcher]` needs a check that both give the same start time to the millisecond, because locks compare it.

### P-373 — git allow-rules for a studio path with a space are not quoted · open (untested)
- **Evidence:** found while writing `295c`: the `git -C <dir> ...` rules a start builds for agy and for Claude hold the lane's path unquoted. Whether the real tools match them against a quoted path is not known. A studio path without spaces is not affected.
- **Workaround:** keep the studio in a path without spaces.

### P-391 — the main tool was marked out for four days from a session that never reached the model · fixed 2.98
- **Evidence:** one output line with all-zero usage marked the tool out until 28 November while other sessions on it ran fine.
- **Fix:** a mark needs a session that reached the model, or a second stop within 15 minutes; the window is the text's own, else 5 hours, a week only when the text says so; the status says what is marked and what is only suspected. `qa/selftest-298f.mjs`. A real limit now costs one extra failed start.

### P-392 — agy could not write in its own engine worktree; the pool started engine tasks as builders · fixed 2.98 (untested on the real tools)
- **Evidence:** an engine porter on agy ended "denied the command, write_file"; `--pool api --task <engine task>` took role `builder` and ended in 30 seconds.
- **Fix:** write rules for a session's lane copy and engine worktree only; five read-only git verbs on the worktree with plain-word arguments; the pool takes the task's role. `qa/selftest-298f.mjs`. The older `log`/`diff` rules still let `--output` through: open.

### P-393 — disk filled with landed lane copies; the size shown was hours old · fixed 2.98 (pruning off until set)
- **Evidence:** free disk fell to 48 GB twice; "lane copies 41.9 GB" stood for ten hours while the folder held 133 GB (a capped walk, cached). A cancelled train left its rules checkouts, 1.3 GB each.
- **Fix:** `disk.pruneUnderGb`: landed, clean, idle copies go, oldest first, each with its reason; the size is measured when shown and carries its age; `train cancel` removes its checkouts. `qa/selftest-298g.mjs`. A train that is killed still leaves them to the 24-hour pass.

### P-394 — a session's record could be read half-written, and its name looked free · fixed 2.98
- **Evidence:** the online run of 2.97 on main, Windows: `293b` "pool" handed a third start the name of a running session. Nine writers rewrote the record in place.
- **Fix:** one atomic writer and one patch helper; a record that exists but cannot be read counts as busy. `qa/selftest-298h.mjs`. Six other modules still read a record with a plain read.

### P-395 — one red lane cost three land runs and up to four and a half hours · fixed 2.99 (how much re-runs is the studio's setting)
- **Evidence:** a live studio, 25 and 26 November, three trains of 171 to 279 minutes. One log: a red land run (52 min); the two failing Edit Mode tests run by name without the suspect, after which the run did all of Play Mode (50 min, landing nothing); then the land run without the lane was "not told the rules are green: the batch changed" and ran the whole rules suite itself (105 min). In another train the failing tests were the red lane's own new tests: the by-name filter matched nothing and the studio's land script ran the whole stage (110 min, cancelled).
- **Fix:** a land group that is part of the checked batch is checked again on its own tree (kept shards reused) and told green; a by-name run gets only the stage its names came from, the names per stage and a time limit (`engines.<x>.byNameMin`, 20); no by-name run when the failing tests are the lane's own new tests. `qa/selftest-299a.mjs`. Shards kept by what they read also count the files no shard takes, so a studio whose art lives outside `rules.ignore` should set `rules.paths`. What a by-name run really runs is the land script's.

### P-396 — an agent's own land run held the only editor slot for two hours · fixed 2.99
- **Evidence:** "held by unity land (<task>) by engine-porter-... (pid ..., for 21 min)", repeated while a three-lane train waited; the lane held only a merge of the target. The porter's role file told porters to run the engine's gate before `task done`.
- **Fix:** an agent's own engine run does not start while the engine train runs or lanes wait, is refused on a lane that adds nothing, and (where a train exists) ends at `engines.<x>.agentLandMin` (45) as "not run". The role file names the quick check. `qa/selftest-299b.mjs`. A run already going is not stopped when a train starts to wait.

### P-397 — the check ahead fixed the next train to the few lanes it had checked · fixed 2.99
- **Evidence:** the overseer kept `rules.ahead` off for two releases: the next train took exactly the checked set and the lanes queued since rode the train after, so batches shrank.
- **Fix:** with shards kept by reads the next train picks its batch the normal way and reuses the shard greens; without them the checked set is taken only when the normal pick is not larger. `qa/selftest-299b.mjs`. No second pass for lanes queued later.

### P-398 — every mixed batch ran the whole Play Mode stage · fixed 2.99
- **Evidence:** "play stage in full: 83 changed path(s) match no play.focus.map entry" on every art train (about 50 minutes each). The brief asked for a map; the map has existed since 2.84. The gap: a path that matched `play.focus.skip` counted as unmapped in a batch with other paths.
- **Fix:** skip paths need no Play Mode of their own; the stage runs the mapped fixtures plus the smoke filter. `engines.<x>.play.times` shows what each fixture and map entry costs. `qa/selftest-299c.mjs`.

### P-399 — a tool the studio had allowed was refused in every session · fixed 2.99 (not confirmed on a real session)
- **Evidence:** `.studio/denials.jsonl`: the command `"C:/Program Files/.../tool.exe" --version` got the key `Bash(Program *)`, "not on the list", four builder sessions in a row. The studio's entry held the path without quotes; a path with a space is typed in quotes, and the tool matches a rule against the text as typed.
- **Fix:** one studio entry gives the quoted spellings for the Bash tool and the call-operator spellings for the PowerShell tool; the unquoted rule is gone; an entry can name roles; a denial's key keeps a quoted program whole; the kickoff names the spelling. `qa/selftest-299d.mjs`. See also P-373.

### P-400 — a tag group waited five days, then three of its four lanes were handed back at once · fixed 2.99
- **Evidence:** tagged 21 November; `tagsWhenIdle` needs an empty untagged queue and the line was never idle. Untagged on 26 November: conflicts with the moved target in two union files and one small JSON file both sides rewrite.
- **Fix:** `tagMaxWaitHours` (24): an overdue group runs next. `queueRetestHours` (6): waiting lanes are tested against a moved target and handed back early. `merge.newer`: a listed JSON file is taken whole from the side with the later date. `qa/selftest-299e.mjs`.

### P-401 — a session handed back a long list with no code; an ask stayed open after the owner had answered by acting · fixed 2.99
- **Evidence:** "too big to finish in what this session had left", no commit. An ask about free disk stayed "waiting for the owner" for days after the disk was cleared.
- **Fix:** the brief shows 8 open items and says one item at a time; the producer is told once to split a list over `task.checklistSplitAt` (8); an ask can carry `--clear-when "disk>=<GB>"`. `qa/selftest-299f.mjs`. An ask made before 2.99 has no condition and stays until it is answered.

### P-402 — 2.99 made the train slower: the check ahead was waited for and then not used · fixed 3.0
- **Evidence:** the studio's event log: landed per day 51 on 2.98, 37 and 24 on 2.99; a green train 67 then 74 minutes with 2.5 lanes; a train with a red lane 124 then 206 minutes. Train log, four times of four: "this train waits for its shard greens ..." then "0 shard green(s) kept by what they read went to train ...". In one train the wait was 63 minutes, and the same shard then ran again for 66. 2.99's `aheadFor` waited whenever the verdict was kept and shards were keyed by reads, without comparing a key.
- **Fix:** the train compares the shard the check ahead may still be running with its own key, waits for that shard only, and otherwise ends the check ahead at once. `qa/selftest-300a.mjs`. A release is judged by the studio's numbers two days later, not by its checks.

### P-403 — the two largest shards ran on every train · fixed 3.0 (needs one setting)
- **Evidence:** twenty rules checks on 2.99: with 36 to 40 of 43 shards kept, 26 to 67 minutes each. The smoke and rest shards were keyed by the whole tree minus `rules.ignore`; `focus.ignore` (folders no rules test reads) was applied only to the loose files of mapped shards. The overseer's local patch `rules.shards.looseRestOnly` took a re-check from 43 shards to 1.
- **Fix:** one rule for every shard's key; `looseRestOnly` folded in; `rules.shards.ignore` (off by default) applies `focus.ignore` to the whole-tree shards; `rules.shards.reads`; the log says which file moved a key. `qa/selftest-300a.mjs`.

### P-404 — trains left nearly empty · fixed 3.0
- **Evidence:** "batch 3 of 22 queued: class skip, cap 8; 19 wait (19 full)"; "batch 1 of 8 queued ... 7 wait"; lanes per train 4,4,6,6,3,6,9,2,4,1,9,1,3,2,1,0,1,1,2,3,1. The batch held one Play Mode class and was fixed at the train's start; a train of 3 left while 11 lanes queued minutes later.
- **Fix:** one batch of every class, oldest first; late boarding until the land run starts; rule-only lanes land first by default. `qa/selftest-300j.mjs`.

### P-405 — engine tasks were given the web game's folders; a split lost its track · fixed 3.0
- **Evidence:** four engine art tasks got the same web files as their lane and all waited on one builder; lanes written in the main checkout's spelling matched nothing in the engine worktree (three hand-backs each); a planner's split dropped `meta.track` and the planner was refused when it set it; the finished parent needed an owner's step.
- **Fix:** the lane of an engine task is guessed and checked in the engine repository's tree; children inherit; a planner sets track and lane on its split's parts only; a split parent closes itself. `qa/selftest-300b.mjs`.

### P-406 — the janitor kept every landed engine lane · fixed 3.0
- **Evidence:** 66 lane copies kept as "N commit(s) not on main" (engine work lands on the engine's target); disk under the floor, builders stopped; 48 removed by hand. Worktrees of done tasks with a one-line leftover edit kept for ever. Status showed 41.9 GB while 133 GB was used.
- **Fix:** landed is judged where the task lands; a small leftover is saved as a patch first; the size counts engine worktrees. `qa/selftest-300c.mjs`.

### P-407 — "known red" and "flaky" records never expired · fixed 3.0
- **Evidence:** a known-red entry ten days old, fixed the day it was written; "red in 3 of 62 land runs" with 35 green runs since. Two tasks filed with nothing to do.
- **Fix:** a known red is cleared by a run that ran its tests green, or by age and runs; flaky rates over the last 20 land runs. `qa/selftest-300d.mjs`.

### P-408 — a train started by a finished task died in every studio without a supervisor · fixed 3.0
- **Evidence:** `node harness/train-daemon.mjs run --wait 0` with a lane queued: exit 13, "Detected unsettled top-level await". `train-pipeline.mjs` imported `train-daemon.mjs`, the running command, dynamically. On main since 2.79; found by the new fresh-studio check on its first run. The import check resolved only helpers of the same file.
- **Fix:** the switch lives in the leaf `harness/train-auto.mjs`; the import check follows a top-level await through the functions it calls, across modules.
- **Two more of the same, found by the wider import check:** the self-triage pass (`harness/self-triage.mjs`), and an agent's own engine land run from the command line (`node harness/unity-gate.mjs --task`), which had died since 2.99 at the empty-lane test. Both command parts now run inside one async function.

### P-409 — a task was parked after five sessions that never started work, all on one tool · fixed 3.0
- **Evidence:** five `agent.session.end` events in a row: "no work on <task>: it never claimed <task> (no task start ran in the session)", 25 to 100 seconds each, all routed to one outside tool. The overseer took the task's lane for the cause.
- **Fix:** before the park the task is started once on another tool; a tool that does this on three tasks in an hour is set aside for 60 minutes. `qa/selftest-300p.mjs`. Check a request's cause against the events before building for it.

### P-410 — a waiting land run kept an old RAM floor, and standby memory did not count · fixed 3.0
- **Evidence:** a land run refused three times over 1 h 45 m ("under the 12 GB floor") after the floor had been tuned down twice; about 5 GB of standby cache not counted.
- **Fix:** the floor is read at every poll; Windows counts free plus standby; one event after two refusals. `qa/selftest-300n.mjs`.

### P-411 — queued lanes blocked new work on their folders · fixed 3.0 (engine lanes)
- **Evidence:** eleven branches queued, no new art task could start on those folders for a train's length. The claims were held from `task done --train` to the session's end, and the overlap advice told the producer to wait for the queued task to close.
- **Fix:** a queued lane frees its claims; a new engine task starts built on it and waits for it. `qa/selftest-300k.mjs`.

### P-412 — the overseer session was dark for two hours and nobody was told · fixed 3.0
- **Evidence:** the overseer's tool signed it out; its loop ended with the session; the owner's messages went unanswered.
- **Fix:** `watch.heartbeats`, one post when a named agent is silent, one when it is back, a catch-up. `qa/selftest-300f.mjs`.

### P-413 — every test passed while the train got slower, and nothing measured the train · fixed 3.1
- **Evidence:** 2.99 passed 374 units and took the studio from 51 landed tasks a day to 37, then 24. 3.0 was built to fix it and again had no number of its own.
- **Fix:** `npm run bench:train` (`scripts/bench-train.mjs`, `docs/BENCH.md`): the real engine train on a made-up busy day with stand-in tests, one release against another. A short profile reports in the online checks.

### P-414 — a focus rules check never used a shard's kept green · fixed 3.1
- **Evidence:** found by the bench on its first runs of 3.0: `focus run: every changed path matches rules.focus.ignore (1): the smoke filter alone`, then the 60 to 70 minute shard ran; `0 shard green(s) of it went to train`. The focus road keyed results by the whole tree. Not seen in the studio on record: its `focus.fullEveryHours: 0` makes every check full, and the full road was right.
- **Fix:** `focusPartKey` in `harness/engine-rules.mjs`; unit `310r`.

### P-415 — a Windows self-test shard hung for over an hour in the first balanced run · open
- **Evidence:** pull request 103, run 46220342673: nine Windows shards took 26 to 38 minutes, `windows-selftest (7)` never finished and its log was lost when the run was cancelled. The shards had just been regrouped by recorded time, so units that never shared a shard now do.
- **So far:** each shard job has a time limit (60 minutes on Linux, 90 on Windows), so a hang ends with its log kept.
- **Next run (46225689813, same units in that shard plus two new ones):** no hang; the shard took 33 minutes. Cause unknown. Units that were in the hung shard and wait on processes: `290b`, `294a`, `2672a`, `279t`, `300h`.

### P-416 — two agents launched together on Windows: one launcher died with EEXIST · fixed 3.1
- **Evidence:** pull request 103, run 46228851571, `windows-selftest (8)`, unit `293b`: "the launcher crashed: Error: EEXIST: file already exists, mkdir ...\\.studio..." A recursive mkdir that loses a race with another process can throw EEXIST on Windows although the folder is there. The supervisor starts several agents in one pass, so this could happen in a studio.
- **Fix:** `raceSafeMkdir` in `harness/fsafe.mjs`, installed on `fs.mkdirSync` when the harness loads: that one case counts as done. Unit `310w`.

### P-417 — the drive filled with 5 GB work copies of paused engine tasks, and the disk line said a third of it · fixed 3.1
- **Evidence:** the studio on record, 29 November: 930 GB drive, 32 GB free; the studio folder 246 GB; 31 engine work copies of open, paused tasks at about 5 GB each (one measured: 5.06 GB). The `machine.disk_low` event said "~47.5 GB ... the janitor can free 0 GB": the figure was the target's tracked file sizes times the number of copies, never a measurement. Builders stopped at the disk floor three times.
- **Fix:** the size is measured ("at least" when the walk is cut short); an idle, clean copy of a paused task may be removed on the janitor's existing roads, with plain `git worktree remove`; the branch is kept and the copy is added back when the task starts again. Unit `310g`.

### P-418 — a test red on the target sent the search after innocent lanes · fixed 3.2
- **Evidence:** the studio on record, 30 November, train 20261130-082007: a test was red on the target itself; blame said "no single branch is tied"; the by-name search ended four times with "target + lane: red; first not green with lane" and handed back four good lanes in 70 minutes until a person cancelled. The target alone was never run; the target-red record stayed empty.
- **Fix:** before any lane is handed back for tests no branch is tied to, they run once by name on the target alone; red there files the fix task, hands back nobody, and `engines.<x>.targetRed` (`stop`, `past`) decides the rest. Unit `320t`. The bench's `targetRedAt` scenario: 5 lanes handed back on 3.1.0, none now.

### P-419 — a test that failed only by its time limit cost a train six hours · fixed 3.2
- **Evidence:** the same studio, train 20261129-163208: one test with a 15-minute wait inside it needs about 43 minutes under train load; every by-name re-run passed; the train went through slices, "6 branches are tied", the untied apart, and was cancelled after 6 hours. The overseer then took a shard out of the config by hand.
- **Fix:** a red whose every failure is a time limit runs those tests once more by name before any slicing or blame (rules check, check ahead, land run); a quarantine list with expiry replaces hand edits. Unit `320t`.

### P-420 — every kept rules shard ran again after a lane was dropped · fixed 3.2 (the cause is inferred)
- **Evidence:** the same studio, train 20261130-004905: 43 shards green, a lane dropped by the land run, then 43 shards run again, 0 kept, "command, inputs or settings changed". The overseer suspected a settings edit; an unrelated setting never enters the key. One file under `rules.inputs` is rewritten by the land run itself (its modified time lies inside a land run).
- **Fix:** `rules.inputsIgnore`; the reason names the folder and file and says when it was rewritten during the train's own land run. Unit `320k`. Confirmed or refuted by that reason text the next time.

### P-421 — after an upgrade no supervisor was running · fixed 3.2
- **Evidence:** the same studio, upgrade to 3.1.0: the fresh supervisor logged "has not ended within 60 s: not starting a second one" and exited; the old one then ended. No trains, no builders, and `studio:status` named a dead pid as taking over.
- **Fix:** the fresh one waits and takes over when the old is gone; the status says "No supervisor is running" for a dead pid; `npm run upgrade -- firstday`. Unit `320s`.

### P-422 — the shared helper module bred near-twins · fixed 3.2
- **Evidence:** 52 files with their own git wrapper, 18 with their own number reader, 17 file walkers, 12 JSON writers; the module's own rule kept a separate export for every body that differed in one token (four number readers, three git wrappers, two sleeps).
- **Fix:** one helper per job; the local copies moved, range by range; the old twins deleted as their last user went. What is left differs on purpose and is listed in the range reports.

### P-423 — checks that waited for a time, or read the test machine, went red online with nothing wrong · fixed 3.2
- **Evidence:** pull request 104. On an 8 GB runner seven checks of `259d`, `260d`, `2672a` and the supervisor-halt check saw "waiting for RAM" before the heavy lock's answer. Run 46450700658, Node 24: `320g` (g1) gave its busy stand-in 13 seconds; the hang watch took 15.7. Run 46458459388, Windows: `293b` read the job event the moment the record said "ended" and found none (inferred: the record was right, the job event was missing from the check's detail; the launcher writes the record first, and the test's reader returns nothing when it meets a half-written line).
- **Fix:** a pinned machine picture for tests (`pinnedMachine()` in `qa/kit.mjs`); the two checks wait for the event itself. No assert changed. The rule for a new check stands: wait for the thing, never for a time, and never read the machine that runs the test.

### P-424 — the Unity template had never compiled in a real editor · fixed 3.2.1
- **Evidence:** run 46467148337, attempt 5, the first online run with a working Unity licence. `Assets/Game/GameDriver.cs`: CS0234, 'CreateInitialState', 'Step', 'Outcome', 'UnitCount' and 'NextUnitCost' "do not exist in the namespace 'Studio.Sim'". The editor ran no test; `unity-real` failed 2 of 3 cases. The stand-in job never compiles the files that need the engine.
- **Fix:** inside `namespace Studio.Game` the bare name `Sim` is the sibling namespace; an alias inside the namespace makes it the class (the driver and the Play Mode controls test).

### P-425 — one "no test matches" turned by-name narrowing off for a whole rules check · fixed 3.2.1
- **Evidence:** the studio on record, train 20261130-144304: a batch red on two tests that two lanes had added; on a tree without those lanes the by-name filter matched nothing, the check read that as a filter that does not fit, and every later step re-ran a whole shard. 104 minutes until the overseer cancelled (its B-170).
- **Fix:** a filter that has run a test once in the check fits; "no test" on a smaller tree then means the tests are not in it, and the tree is not red on them. A filter that matches nothing on the whole batch is still the old case.

### P-426 — a red on a lane's own new tests cost a retry, a hunt and the overseer's hands · fixed 3.3
- **Evidence:** the studio on record, 14 hours on 3.2.0: five engine trains, one landed. Three reds were each on tests a lane of the batch had added or changed (green alone, red in the batch). `task.train.unity.retry` at 2026-11-30T23:11Z ("one more run ... before anyone is blamed") on four Play Mode tests that four lanes owned, then a cancel and four `task.train.hold` by hand. 1.5 to 2.5 hours each; the overseer read the owners off the names in about a minute.
- **Fix:** ownership is asked first on every red (which lanes add or change the file that declares the failing test's class). Unique: the owners are held, handed back with cause `own-tests` (not counted as a failed attempt), keep their place and land alone next time; the rest land in the same train. `ownTestsRed: "hunt"` gives the old steps. Known risk: a lane that only edits a test file another lane breaks is held as the owner; the next red then has no owner left and the hunt takes over (one extra land run).

### P-427 — an input file the land run itself rewrites dropped every rules green, and the 3.2 hint never fired · fixed 3.3
- **Evidence:** the studio's `rules.inputs` holds a folder that is git-ignored; the land run's play tests rewrite three save files in it (modified 2026-12-01T02:30:05Z, inside a land run; the next `engine.rules` check kept 0 of 42 parts, the one after 39). Every check after a land run started from nothing, 37 to 110 minutes. 3.2.0 answered with `rules.inputsIgnore` and a hint by file times: the studio did not set it, and the log holds no `engine.rules_input_written` event.
- **Fix:** a snapshot of the input files' digests before and after the harness's own land run; a file that differs across the pair is recorded and left out of the fingerprint (`rules.inputsWritten: "keep"` turns that off), one warn event per file, a line in `train status`, and it comes back after 20 runs that did not rewrite it. The first discovery still costs one full check. The time-window guess is deleted.

### P-428 — the daily full run started ahead of sixteen waiting lanes · fixed 3.3
- **Evidence:** `task.train.unity.full_land`, 2026-11-30T19:19Z: "runs now: the end of the train ... expect about 228 min", right after the first landing of the day.
- **Fix:** `fullLandWhen`: `"idle"` (empty queue and 30 quiet minutes) or a window `"HH:MM-HH:MM"` in the studio's zone, in which a due run starts at the start of a train if its usual length fits. Overdue pages once and waits. The end-of-train path is deleted. There is no command to start one by hand.

### P-429 — `task start` by hand made no engine worktree, and a disk warning ended a command with "unsettled top-level await" · fixed 3.3
- **Evidence:** the worktree was made only by the session launcher; of 312 engine tasks in the log one was started by hand three times with no `engine.lane` event. The exit 13 reproduced with the disk floor forced: the warning's size estimate reached `await import('./agent.mjs')` in the janitor while `agent.mjs` waited on `task.mjs`.
- **Fix:** `task start` makes the worktree for a task with no branch of its own on an engine with a target; the janitor reads the running sessions itself. Open: `scripts/check-top-level-await.mjs` follows one hop of dynamic imports and does not catch this three-hop cycle.

### P-430 — clean idle engine copies stayed while the disk was under its floor · fixed 3.3
- **Evidence:** the overseer's report: 26 clean idle copies (134 GB) with 38 GB free under a 46.5 GB floor; the default janitor run proposed none.
- **Fix:** under the floor the default run takes engine copies that are done or pushed, clean and not in use, oldest first, until the disk is 5 GB over the floor. The unsaved-work refusal is untouched.

### P-431 — an outside job started twice ran unseen, and builders held by memory had no reason shown · fixed 3.3
- **Evidence:** the overseer's report (two copies of one job for about four hours; builders at 0 to 2 with 34 tasks waiting).
- **Fix:** `heavy start --name` refuses a second live copy by pid identity; `studio:status` and the Studio Status post name the holder of the memory once builders have been held under 2 for 30 minutes with tasks waiting (`supervisor.builders_held`).

### P-432 — the quarantine list had no way into a Unity land script · fixed 3.3
- **Evidence:** the studio's land script reads neither `STUDIO_QUARANTINE` nor its file, so `targetRed: "past"` could not be used and the target was red by itself for about 11 hours.
- **Fix:** `STUDIO_UNITY_QUARANTINE_FILTER` (`!A;!B`), reference snippets, and two real-editor cases: with the negated name the editor ran the other 9 tests green; a positive name and a negation in one filter ran the positive only. The PowerShell snippet runs in no check.

### P-433 — the records could not tie a land run to its train, a hand-back to its cause, or an act to who made it · fixed 3.3
- **Evidence:** the baseline of the overhaul plan: land runs matched to trains by time only; `cause` on 61 of 197 engine hand-backs; 71 of 807 events under the owner's name were an agent's.
- **Fix:** the fields named in the changelog. Not covered: `mode` `full` has no check; a `compile` run writes no `engine.land` event.

### P-434 — parts checked against a few neighbouring units let older checks in four units go red on the integration branch · open (3.3.1's parts ran every unit found by grep; the online run stays the gate)
- **Evidence:** this round. Each part ran its own unit and a handful of neighbours. Together on the integration branch one older check (a Unity task's own branch at `task done`, unit `2601m`) and checks of the blame path in `284t`, `285a` and `299a` were red; a later part's wider run found the first three, not a gate.
- **Workaround:** the online run of the integration branch is the gate; nothing merges without it. A part's brief should name the units to run by grep on what it changes, not by guess.

### P-435 — a lane days behind the target was not named as the owner of its own test; the lanes built on it were · fixed 3.3.1
- **Evidence:** the studio on record, train 20261201-091008, first day on 3.3.0. A batch of six went red on one Play Mode test. The lane that added the test's file was two days behind the target: `git diff <tip> <head>` listed 1,253 paths (its own change is 17) and `laneClasses` read the first 300, so its file was never looked at. Four lanes built on its earlier commits (250 paths by the same measure, 21 to 31 of their own) were named, held, and the train went on with the culprit in. The overseer cancelled after 15 minutes of the next land run.
- **Fix:** a lane's own paths are the merge base to its head (`ownPaths`), in the owner rule, the blame ties, the suspects by name, the focus ties, the compile search and the hand-in compile. Over the cap on its own paths: the red event says `capped` and nobody leaves on ownership. Unit `331a` (a5) is the case as a stand-in train: 10 land runs before, 2 after.
- **Why the checks missed it:** every stand-in lane in the 3.3 units was cut from the target's tip.

### P-436 — `train decide` after the window had closed answered "takes it" and did nothing · fixed 3.3.1
- **Evidence:** twice on the first day (the overseer's B-174 and B-176): decided 7 and 16 minutes after the red with a 5 minute window; no hold was recorded and a restart took the same lanes again. `train status` still read "waiting up to 5 min" 17 minutes after the red, though the window had closed on time (the retry event is exactly 5 minutes after the red).
- **Fix:** the train records its window; `train decide` outside it holds at once and, with `--restart`, ends the train through the same permission check as `train cancel`; the status line is replaced when the window closes; the opening is one Studio Status alert.

### P-437 — a red with 99 failing tests was run again whole · fixed 3.3.1
- **Evidence:** train 20261201-055735: a 117 minute land run, 99 of 147 Play Mode tests failed; the names could not be run by name, so the retry "before anyone is blamed" was the whole batch. The overseer traced 39 failures to one assert in a file only one lane changes, by hand.
- **Fix:** owners also by the file a failure's message or stack names; every failing test counted; no whole-batch retry above `retryMaxFailures`. Not covered: the rules check and the check ahead have no failure text.

### P-438 — a lane marked "alone" cut the batch to one lane · fixed 3.3.1
- **Evidence:** train 20261201-105137: one lane of 26 queued ("stops before T-x, which lands alone"). 3.3.0 marks more lanes alone than before.
- **Fix:** the batch skips an alone lane; it is the next train.

### P-439 — a cancel could not end the train when the process list could not be read · fixed 3.3.1 (the cause of the read failure is unknown)
- **Evidence:** twice within four minutes: "did not end within 30 s of being killed (the process list could not be read: powershell exit 1)"; the overseer ended the tree by hand. The identity read uses the same PowerShell call, so an outside kill had no safe fallback. The train read its cancel file only between steps.
- **Fix:** the run wrapper looks for the train's cancel file every 2 seconds and ends its own child. The reader's first error line is now in the message. Untested on Windows: the wrapper's `taskkill` of its child under a real cancel.

### P-440 — the upgrade's steps after the merge ran on the old release's modules · fixed 3.3.1
- **Evidence:** the upgrade to 3.3.0 from an early 3.2.0 copy: "helpers.mjs does not provide an export named sha1Hex" from the engine-tracks backfill and the upgrade trial; the trial marker was never written (the overseer's B-173).
- **Fix:** `--after-merge` in a fresh process from the merged checkout. An upgrade from an older guard still needs it run by hand once. Not reproduced: the "code-stamp.mjs is missing" line.

### P-441 — the preflight asked a studio to drop a change to its own script · fixed 3.3.1
- **Evidence:** B-173 (3): a script the studio had added under `scripts/`, never shipped by the harness, was listed as a local harness patch.
- **Fix:** a path neither release ships is listed apart as the studio's own, with where such files belong.

### P-442 — a check went red by the hour of the day · fixed 3.3.1
- **Evidence:** `main`'s run after the 3.3.0 merge (46592436193): `3.20 (a1)` of `320d` red on three shards, Linux and Windows, while the same tree had been green an hour earlier. It asked for "none again the same day" at 40 h and 41 h from now; from 07:00 to 07:59 UTC the second is the next day.
- **Fix:** one clock, and the repeat pass inside the same UTC day. Red at 07:32 UTC before, green in the same hour after.

### P-443 — a hung test kept a land run going for 2 h 40 min, and only a person noticed · fixed 3.4
- **Evidence:** a test waited on something that never comes in a headless editor while the game under test sat paused; the log kept growing, so the idle-tree check saw a busy process and only the 240-minute limit would have ended it. It happened twice in a day; the overseer cancelled by hand and wrote a studio script as a stopgap (R-178).
- **Fix:** `engines.<x>.play.watch`: the run wrapper reads the test log on its cancel tick; a test past `testMaxMin` or a `stuck` line whose token stands still ends the land command, not the train; the run is red on that test, cause "hung". Untested on Windows and on a log of hundreds of MB.

### P-444 — a decision in a rules-stage window was not applied, and an old one restarted a train later · fixed 3.4
- **Evidence:** the overseer's B-177 on 3.3.1: the first `train decide` did nothing visible, the second said "hold none", and when the harness had found the culprit itself the old decision restarted the train: nine green lanes ran their rules check again. The held lane was dropped from the queue. The late restart was new in 3.3.1 (the saved window record).
- **Fix:** a rules-stage decision ends the check at once; a decision that reached no current window is stale, with an event, and never applied; a decision's hold keeps the lane queued and clears its "alone" mark when another lane is shown to be the cause.

### P-445 — a run that landed nothing was logged "passed and landed" · fixed 3.4
- **Evidence:** blame probes on 27 November were logged "pass (passed and landed)" with every test stage skipped; a reviewer read them as seven tasks landed on no test. They were probes: the tasks landed later on full runs. A by-name LANDING retry had the same blind spot: a filter that matched nothing counted as green.
- **Fix:** probes say "probe passed (nothing landed)" with `meta.probe`; a by-name landing retry that ran no test is red, and if the script landed anyway the train stops. A probe that matched nothing stays green for the search: there it is the right answer.

### P-446 — the overlap scheduler stopped pairs on noise · fixed 3.4 (the maintainer's own rule)
- **Evidence:** "72.6 min beside ... and 0.7 min alone: 10785% slower": the three "alone" runs were by-name probes, the "beside" runs whole land runs. 145 stopped pairs, 78 of them on runs under 2 minutes, 205 stop events in 33 days on a machine that needs the overlap.
- **Fix:** same scope only, medians, both at least `machine.pairMinMin` minutes; old stops start again once.

### P-447 — other heavy work was let in beside a land run as if it used 8 GB · fixed 3.4
- **Evidence:** the hold said "needs 8 GB" while the kind's own record had a median peak of 15.5 GB and a max of 26.1 on a 31.8 GB machine.
- **Fix:** the hold is the kind's measured p90 once it has 5 runs, never under the floor, capped at RAM less the reserve. What the land command waits for itself is unchanged. In the land results the wait inside the script was small (median 0.1 min, p90 3.1), so the gain is fewer squeezed runs, not earlier starts.

### P-448 — beta mode stayed on when its signature no longer matched · fixed 3.4
- **Evidence:** `readBeta` computed `signed` and did not require it; in a scratch copy a hand-edited beta.json with an added agent still read as on. The studio's protected list had replaced the default one and no longer named studio/beta.json.
- **Fix:** with an owner key, only a valid signature turns it on (`beta.invalid` says when it does not); studio/beta.json, studio/protected.json and the keys are always protected; `--roles none`; a list of what no stand-in decides. No end date, by the owner's choice.

### P-449 — a protected config change landed without a verify of the change · fixed 3.4, with a limit
- **Evidence:** six config proposals ever applied at the studio, five on a stand-in's release; two "landed with 0 verify run(s)": the lane's tree had a record from before, and the config commit came after it.
- **Fix:** the protected part lands only after a verify on the tree with the change applied. Limit: for an `engines.<x>` key of a game in its own engine repo that verify cannot run the engine; it proves the file and the studio's own gates, not the land run.

### P-450 — the weakened-tests check never looked at the engine repo · fixed 3.4 (report-only by default)
- **Evidence:** every git call of harness/test-weakening.mjs runs in the studio checkout; no engine module called it; the land script, the engine track's grader, is a file in the repo the lanes change, with no owner hold. Not known: whether any lane used this.
- **Fix:** the same rules on the lane's own commits at the queue door, plus `weakening.categories` and `ownerPaths`. `weakening.mode: "hold"` is the owner's switch after a week of reports.

### P-451 — two checks passed when nothing ran · fixed 3.4
- **Evidence:** the holdout gate, marked required, printed "PASS no held-out cases" for a folder that does not exist (884 of 919 runs under half a second); "ran nothing" was a warning by default and never fired in 33 days.
- **Fix:** "not run" in the record and the digest (the train still passes); a case with no expectation fails; "ran nothing" is red by default. The two places that use the warning text as a detector are pinned by a check: an outside review proposed removing them, which would have made a silent green.

### P-452 — the prompt told agents to run what the permission check refuses · fixed 3.4
- **Evidence:** 194 denials for a `$` variable the launch prompt itself wrote, 181 of them one role's first command; 782 denials of read-only git in the agent's own engine lane.
- **Fix:** the real name in the per-session part of the prompt; seven read-only verbs in the own lane, with their output-writing options denied. The deny rules were checked with the harness's matcher, not on a live tool.

### P-453 — tasks the environment blocked were launched again · fixed 3.4, in part
- **Evidence:** one task ran 3 sessions in 8 minutes on a missing lane path, another 4 on a missing worktree; the breaker compared free text and tripped 12 times in 33 days; the Producer was woken 96 times for "nothing can start" with only parked, held or train tasks.
- **Fix:** `task pause --cause`; two refused starts for a missing lane or worktree park the task; the same cause twice trips the breaker; no wake for what planning cannot clear. On the log, parking at the first environment note would have parked 23 tasks, 5 of which later finished untouched: so agents are not yet told to pass the flag.

### P-454 — half the "no work" cost was planned refreshes that carried on · fixed 3.4 (the record)
- **Evidence:** 1,254 sessions marked no work, $1,810 recorded; 170 of them ended by a planned refresh before their first commit, $902. The futility check read every earlier session's tokens (497 of 692 flags within ten minutes). The ladder filed 30 harness lessons as game tasks: 5 done.
- **Fix:** a refresh with work in the lane is `continues`; the prompt asks for checkpoint commits; futility reads from its session's start; lessons go to studio/HARNESS-TASKS.md.

### P-455 — most checks ahead were thrown away · open (measured from 3.4)
- **Evidence:** since 25 November, 21 of 36 started checks ahead were ended when their land run went red or was cancelled, after a median of 62.6 minutes (21.4 machine-hours); 4 ended green and were kept. The rules stage is 47% of train time there.
- **Next:** `engine.rules.ahead_missed` counts what the next check would have reused. A week of that decides whether finished shards are kept.

### P-456 — the audit repeated two reviewer claims before checking them · process
- **Evidence:** "a probe that matched nothing counts as pass" was listed as a fault (for a probe it is the right answer), and "sim tests inside the engine in about one minute" went into the plan (full runs took 50 to 151 minutes). Both were corrected the same day, in the addendum, before anything was built.
- **Rule:** a reviewer's number is checked against the log before it enters a plan.

### P-457 — a config change threw away every kept green, and nobody saw it coming · fixed 3.4
- **Evidence:** on 2 December a change to an engine's rules focus settings took the shard map from 42 to 69 shards; the next two rules checks kept 0 of 69 and cost about 50 minutes each. The verify 3.4 runs on an applied config change cannot run the engine, so it would not have seen it either.
- **Fix:** every change to an `engines.<x>` key reports kept shards before and after and the Play Mode mode; from some kept to none is held before the verify, until the proposal says `acceptFullRecheck`. `engine -- config-diff` shows it before queueing. Limit: Play Mode is judged on the target's last commit, an approximation of the last landing.

### P-458 — two queue engines · open (the core runs in shadow from 3.4)
- **Evidence:** harness/train.mjs and harness/unity-train.mjs share 19 non-trivial lines; each has its own batch pick, red search, blame and retry rules, so a fix is written twice or once.
- **Now:** harness/queue-core.mjs answers the live trains' questions in shadow and decides nothing. The same train with the shadow off and on gives the same commits, queue and events (unit 340s), and the suite runs with it on. It covers the engine train's next step (where the core is the live function fed from data, so a match proves the adapter, not a second implementation), the studio train's run-alone pick and its outcome on plain red/green trains. Not covered: either train's batch pick beyond that, holds and tiers, the decide window, cancel, the check ahead, full runs, pins, related-first, the red budget, config proposals.
- **Next:** the owner's rule is a live switch after 5 to 7 clean shadow days. A clean week on today's coverage does not yet justify switching either whole train: the coverage has to grow first, one decision point per release.
- **Also learned:** the studio's log could not be replayed through the core (0 of 6 red engine trains): events carry no failing test names, no step kind, no round lanes and no policy values.

### P-459 — two agent slips in building 3.4 · process
- **Evidence:** one part left out two older units its change touched, so the first online run was red on five checks (the refusals were intended; the checks were moved to a file a stand-in may still approve). Another part's first commit used `--no-verify` and was amended at once through the hooks.
- **Rule:** a part that changes who may decide runs every unit that mentions approvals, beta mode, the proxy or delegation before it reports (214 units here), counted with a strict pattern; and a brief now says "never --no-verify, not even to amend afterwards".

### P-460 — a full rules check ended with its longest part running alone · fixed 3.4
- **Evidence:** at one studio a full check is 42 to 69 parts, 3 at once, in list order; the catch-all part (about 32 minutes) starts last. A schedule model fed with each part's recorded seconds reproduces the real wall time of 38 full checks within 0.2 minutes (median); the same parts started longest first take 7.4 minutes less (median), 14.4 (p90), 330 minutes in the week.
- **Fix:** the parallel runner starts parts by usual time, longest first. The pairing of each part with its own output, which held only because never-started parts came last, now goes by the parts that ran (unit 340u).

### P-461 — a rules re-check ran for 90 minutes under the label "overseer window" · fixed 3.4
- **Evidence:** after a decision in the window the train checked the remaining lanes' rules again; the stage stayed "overseer window" (three times in one day, 89 to 95 minutes each).
- **Fix:** the re-check sets the stage "rules check", and a split check reports parts done and running (unit 340v). Display only.

### P-462 — every rules check ran every part for 37 hours, and nothing named the reason · open (named from 3.4)
- **Evidence:** a studio narrowed `rules.shards.looseRestOnly` so that one folder its test project compiles was owned by no shard. From then on any lane touching it moved every mapped shard's key: 12 checks of 69 parts, 89.6 minutes each (median). The event said `ranBy: {"files it reads": 69}`. Replayed with this harness's `shardKeysAt` on the studio's repo (kept counts equal to the log on 20 of 20 checks): with an owner for that folder, 12 of 13 checks run 3 to 5 parts.
- **Now:** `shards.loose`, a log line and a digest line name such files. Whether they may get an owner is the studio's decision: there, 19 of 137 test classes of that folder run inside other shards by name match, so plain "rest only" would skip them.

### P-463 — the queue door recorded "pass" when half of it had not run · fixed 3.4 (the record)
- **Evidence:** 53 own-tests checks in 3 days: 3 judged everything, 1 refused a lane, 18 "not-run", 31 "pass" with one runner not judged (20: the shared time limit ran out; 9: an engine run is refused while the train runs). Lanes recorded "pass" failed those classes in a land run at least 5 times.
- **Fix:** verdict "partial" with the runner and reason; `doorMissed` on the red; a digest count (unit 340y). **Open:** the time limit is shared by both runners, and a probe cannot run while a train is in a stage that does not use the engine. A week of the new records decides.

### P-464 — a command that takes ten minutes printed one line and looked dead · fixed 3.4
- **Evidence:** an overseer's `task done --train` for a finished lane was ended three times by its caller's shell while the queue door ran; each left no command record, and two paid sessions were launched only to run it. The overseer concluded the command "needs its agent".
- **Fix:** each long door step is announced with its time limit before it starts (unit 340x). Who may hand in for another agent is unchanged.

### P-465 — every rules part became 1.7 times slower in one evening, and no alarm fired · open
- **Evidence:** 44 parts, ratio 1.70 (p10 1.59, p90 1.84) from one check to the next, lasting; 125 machine-minutes became 216 to 240. No landing explains it, CPU load fell, free memory at part start was 10 to 11 GB, the engine's own test stages did not slow. `engine.rules.slow` fires at twice a part's usual time, and the usual time follows.
- **Next:** a step-change line (many parts slower than their own week-old median at once). The cause needs a test on that machine.

### P-466 — a request list was half right, and the brief for one part was wrong · process
- **Evidence:** of 13 requests, the log confirmed 4 as asked; 3 asked for what exists (one fixed five releases earlier, one a setting, one a pass already running); 2 rested on a figure that was a sum of part times read as wall time. One build brief repeated a request's cause before reproducing it; the builder reproduced first, found the cause was different, and stopped.
- **Rule:** a builder reproduces the fault before changing code, and stops when the brief's cause does not reproduce.

### P-467 — the supervisor's disk pass ended with exit 13 on every start since 2.98 · fixed (3.4.0, 340k)
- **Evidence:** `node harness/lane-disk.mjs short` (and `pass`) on a scratch studio: "Detected unsettled top-level await", exit 13. The entry awaited `pruneWhenShort` at top level, and that function awaits a dynamic import of the entry module. A studio had `disk.pruneUnderGb` and `dropQueued` on for ten days: 0 `disk.*` events in four event files, free disk under the line 37.5 of 132.8 recorded hours (minimum 18.3 GB), 27 janitor runs by hand in a week.
- **Why nobody saw it:** the child is detached with its output thrown away and its errors caught; the four units call the function from another entry module; `scripts/check-top-level-await.mjs` follows static imports only.
- **Fix:** the entry runs its verbs from a plain async function; each pass writes its result; a failed pass or a start with no result is `disk.pass_failed`. The pass reports first (`STUDIO_DISK_PASS`), because its removals had never run on a real machine.
- **Rule:** a detached child's unit starts the real entry point as a child process. **Open:** teach the static check a cycle that closes through a dynamic import inside a called function.

### P-468 — three kinds of check depended on the machine they ran on · fixed (two), open (one)
- **Evidence:** `340s` compared two identical trains and failed under load 8 runs of 11 (a padded duration column; a 600-character message cut at a different place for a longer process id). `331e` read 171 of 201 failures: its stand-in land command called `process.exit` right after printing to a pipe (paired runs under load: 5 of 6 failed before, 0 of 6 after; five more units had the same stand-in). `310g` and `310j` fail on a machine with less free disk than the floor (19.5 GB free, floor 20): their dry runs read the real disk.
- **Fix:** the comparison normalises both; the stand-ins set `process.exitCode`. No assertion removed. **Open:** the two disk units should inject the disk reading.

### P-469 — a session's start-up size was recorded nowhere, and nothing checked a session end's cost fields · fixed (3.4.0, 340n, behind STUDIO_SESSION_SCHEMA)
- **Evidence:** 646 raw agent logs had to be read to learn a builder's first call is about 67,600 tokens (n=311).
- **Fix:** `meta.firstCall`; `agent.session.invalid`; two digest lines.

### P-470 — nobody could count how often the overseer steps in · fixed (3.4.0, 340n, behind STUDIO_INTERVENTIONS)
- **Evidence:** A hand count of one week gave 27 a day; the harness's own jobs write under names that look like people and had to be told apart by name.
- **Fix:** `interventions()` and one digest line; the function gives 27.3 on the same week.

### P-471 — every agent session was launched with the machine owner's personal tool servers · fixed (3.4.0, 340r2, behind STUDIO_AGENT_CLEAN)
- **Evidence:** A session's start record listed 273 tools, 242 from servers outside the project, among them a mail and a file-drive connector. No call to one was found in 1,500 logs.
- **Fix:** Strict MCP flags, the connector switch in the session's environment, and the launcher's own check of the start record.

### P-472 — nothing stopped the always-loaded text from growing, and a role brief was cut in silence · fixed (3.4.0, 340o, behind STUDIO_BRIEF_CEILINGS)
- **Evidence:** The builder brief sat at 798 of 800 words with lines already dropped; the writer of the current-task file has no cap.
- **Fix:** Ceilings that only go down; a cut brief says so. **Open:** a cap in the current-task writer.

### P-473 — the hand-in test check judged nothing for most lanes and said the wrong reason · fixed (3.4.0, 340p, behind STUDIO_DOOR_V2)
- **Evidence:** 57 of 88 checks "not-run"; 51 lanes had only classes the by-name runner does not compile; the probe had been revoked for days with one log line; words from comments were taken for classes (a filter on such a word ran 58.8 minutes; three checks said "pass" on other lanes' tests).
- **Fix:** Declared classes, a runner per class, a verdict per class, a daily probe-off notice and `engine probe on`.

### P-474 — a retry by name could land a tree no complete run had tested · fixed (3.4.0, 340j, behind STUDIO_RETRY_SAME_TREE)
- **Evidence:** 13 retries by name in 8 days; the target had moved in all 13 (the land script commits a record of each run).
- **Fix:** Tree equality with the last complete run; a move under rules.ignore alone is forgiven; a lane's head must be the one tested. At least 9 of the 13 would still land by name.

### P-475 — a hold the train placed stayed after the same test was found red on the target alone · fixed (3.4.0, 340j, behind STUDIO_BASE_RED)
- **Evidence:** The train's own-test holds did not record which tests they were for; a person lifted them hours later.
- **Fix:** The hold keeps its tests; a run of the target alone at the current head lifts the holds whose tests are all in its red set.

### P-476 — a Play run lost in its first minutes ran to the end, and its fallout held innocent lanes · fixed (3.4.0, 340s2, behind STUDIO_STORM_GUARD)
- **Evidence:** Two of 52 recorded runs: the tenth failure at minute 2 and minute 11 of 114 and 148 minutes; four lanes held and marked to land alone for another lane's fault; the marks were cleared by editing the queue file.
- **Fix:** A storm ends the run early and red; no own-test holds over 20 failures; `train unalone`.

### P-477 — a task closed while its own done-condition still failed · fixed (3.4.0, 340q and 340v2, behind STUDIO_DONE_GATE and STUDIO_PROVE_TEST)
- **Evidence:** One task closed twice on a landing while the compare it was for still differed; its tests were green both times.
- **Fix:** A done-condition run on the landed tree before the close; at hand-in, a new test class must fail without the lane's other changes.

### P-478 — hand-backs and holds carried no cause · fixed (3.4.0, 340t2, behind STUDIO_FAILURE_CLASS)
- **Evidence:** 470 of 479 hand-backs in a week gave none; sorting them by keywords in the notes put a third in the wrong class.
- **Fix:** Six classes written at the source; `failureClass()` for old logs classes 132 of 138 train holds and drops of that week.

### P-479 — operator basics: a wind-down also stopped trains, a busy log hid the overseer, nothing said that nothing landed · fixed (3.4.0, 340u2 and 340l, behind STUDIO_OPS_BASICS and STUDIO_CLAIM_WIDTH)
- **Evidence:** Nothing landed for about 21 hours unreported; the "silent" notice read only the last 5,000 events; an agent claimed an engine repo's asset root.
- **Fix:** A spin-down in its own record, a usage line, a time-window read, a landing-gap alert, a two-figure land estimate, and a width rule for claims.

### P-480 — a Play Mode probe turned back on had nobody watching it · fixed (3.4.0, 340x2, behind STUDIO_DOOR_V2)
- **Evidence:** A probe was off for three days after one run moved the target; turning it back on meant moving a file by hand and watching the next run.
- **Fix:** `probe on` keeps who and why, puts the probe on trial, and turns it off again by itself when a probe run fails or hangs, with the reason in the record, the decision log and one event. No owner signature.

### P-481 — a red Play Mode run ran on for an hour after its first failure · fixed (3.4.1, 341a, behind STUDIO_EARLY_RED)
- **Evidence:** In 33 red runs the first failing test finished at minute 9 of 73 (medians); 81% of the test minutes came after it. Nothing told anyone until the run ended.
- **Fix:** The first failure is an event at once and ends the run once per train; nothing lands on a stopped run.

### P-482 — a lane was held for owning a failing test, with no run that showed it guilty · fixed (3.4.1, 341b, behind STUDIO_GUILTY_LANE)
- **Evidence:** One red held up to twelve lanes; a by-name retry could land the rest after a lane had left the batch.
- **Fix:** An owner leaves only after a run shows it red alone; the rest land on a complete green run; a red no single lane reproduces gets a named rule.

### P-483 — heavy jobs were admitted on a memory reading up to 15 minutes old and on fixed guesses · fixed (3.4.1, 341c, behind STUDIO_RIG_LIVE)
- **Evidence:** A Play Mode land run peaks at 11.5 GB at the median and near 20 GB in one run of ten; the table said 8.
- **Fix:** A live memory read at admission, needs from recorded peaks, a running Play Mode stage kept whole, land runs at once from what fits.

### P-484 — the Play Mode map could not be filled in · fixed (3.4.1, 341d, behind STUDIO_PLAY_MAP_FILL)
- **Evidence:** 88 map entries, yet Play Mode ran in full in 178 of 228 land runs; the proposer left the filter for a person to guess.
- **Fix:** Proposals with a filter and its evidence, a logged miss, and no focusing while the full run is overdue.

### P-485 — a red full run named nobody, and its tests could pass as already red · fixed (3.4.1, 341e, behind STUDIO_FULL_RED_LANES)
- **Evidence:** The fix task listed failing tests only; a test a landed lane broke could be passed as known red to the next lane.
- **Fix:** The lanes landed since the last green full run are listed; such a test is never already red until a full run is green on it.

### P-486 — long Play Mode tests waited in real time at the fastest speed a player has · fixed (3.4.2, 342f, behind STUDIO_DEV_SPEED)
- **Evidence:** 58 of 234 tests took 72 of 82 minutes, waiting on the game clock at 5x.
- **Fix:** A dev speed for a train's batch run, with the harness's Play Mode time figures scaling by themselves; verdicts that blame a lane, and the full run, stay at normal speed.

### P-487 — the queue core's shadow stopped comparing with STUDIO_GUILTY_LANE on · fixed (3.4.2, 342g)
- **Evidence:** One skip line; the clean-day count for the engine train's step choice would have stopped at switch-on.
- **Fix:** The skip is gone; the core's imports are pure; the docs say what the comparison does not cover.

### P-488 — the by-name check of the target alone became a complete land run · fixed (3.5.0, 350c)
- **Evidence:** With STUDIO_RETRY_SAME_TREE on, a step that lands nothing (the target's own by-name check) was run again as a complete run on the same tree.
- **Fix:** A step that lands nothing stays by name; a unit checks it with the switch on and off.

### P-489 — a merge step that failed for a reason of the machine blamed the git version, and a train sat for 12 hours · fixed (3.5.1, 351f)
- **Evidence:** The union merge's merge-tree did not run (no exit status), the message guessed at the git version, and the train kept its queue with nobody told for 12 hours.
- **Fix:** The merge step runs once more after 2 s; a failure names the exit status, signal, error and free disk and is marked infra; the train writes one merge_failed event and the communicator sends one fix alert.

### P-490 — a failing test was read as a build fault · fixed (3.5.1, 351f)
- **Evidence:** A failed test whose message held a build-fault word (a dotnet error line) was judged an infra fault, not a red.
- **Fix:** The runner's own result is read first: a failed test the output names is a red; the build-fault lines count only when it reported none.

### P-491 — a reused pid was counted as a live run · fixed (3.5.1, 351f)
- **Evidence:** The preflight counted a train or gate run as running when a record's pid was alive, even if another program had taken that pid.
- **Fix:** A record counts only with its recorded start time and a process with that pid that still has it; a record with none is not trusted and the item says how many.

### P-492 — heavy stop said the slot was still held while the killed holder was only ending · fixed (3.5.1, 351f)
- **Evidence:** stopHeavy checked at once after the kill, so a holder still on its way out was reported as still holding.
- **Fix:** It polls up to 5 s for the killed holder to be gone before it says the slot is held.

### P-493 — the asset normaliser tore a subdivided mesh apart, and the checks passed it · fixed (3.6.0, 360b)
- **Evidence:** A real Blender run on a subdivided mesh left its vertices split, and decimation pulled the pieces apart. The gate and the picture checks passed the torn mesh; only the previews showed it.
- **Fix:** The normaliser welds split vertices before it decimates.

### P-494 — an aspect sweep left the game at the last ratio it tried · fixed (3.6.0, 360e)
- **Evidence:** `playthrough sweep` resized the game to 16:9, 21:9 and 16:10 in turn and stopped at the last, so later steps ran at a size nobody chose.
- **Fix:** The sweep reads the size it found and sets that size again at the end; a unit checks it.

### P-495 — a burst in a batch-mode editor had no frame end to wait for · fixed (3.6.0, 360c)
- **Evidence:** The first real editor run failed the bridge's burst test: a batch-mode editor never fires the end of a frame, so the capture could not finish.
- **Fix:** The bridge answers `ok:false` ("no frame end came to capture") after its frame budget, and the test checks that answer, the time and the tick. A real burst needs a run with a display (docs/REAL-RUNS.md).

### P-496 — the save-file start test failed on an error line it did not expect · fixed (3.6.0, 360c)
- **Evidence:** In the same editor run the `StartsFromASaveFile` test failed: the bridge logs an error for a save file that is missing, and the test had not declared it.
- **Fix:** The test declares that error line with `LogAssert.Expect`.

### P-497 — the vault's triangle count included the collider · fixed (3.6.0, 360b)
- **Evidence:** `vault add` read triangles and size with the gate's glTF reader, so the count did not leave out the `UCX_` collider hull as the gate's geometry report does.
- **Fix:** It reads both from the geometry report, which counts LOD0 triangles without the collider.

### P-498 — an engine lane's work copy held the whole art tree · fixed (3.7.0, 370a)
- **Evidence:** At a real studio each builder's work copy measured 8.86 GB (art 6.9 GB, tools 1.7 GB, docs 0.46 GB), and a disk floor starved builders for 6 hours. The copy was full for every role that had no include list.
- **Fix:** A copy leaves out heavy binary files and keeps the lane's folders in full. `--add` brings a file in; its size is listed. A unit checks the commit keeps the left-out files byte for byte.

### P-499 — a crew session loaded the user's plugins and skills, and the cost was not logged · fixed (3.7.0, 370b)
- **Evidence:** The clean-session switch cut only MCP servers. The median first call of a builder was 85,705 tokens before the upgrade and 94,004 after it.
- **Fix:** Each `claude` start gets a per-role settings file with user plugins and personal skills off. The init record is checked after the session, and `meta.loaded` and `agent -- cost` show the cost.

### P-500 — the unanswered-ask escalation flooded the status channel · fixed (3.7.0, 370d)
- **Evidence:** On its first pass it queued 318 old asks, one notice each, and the Communicator posted them for about seven hours (319 `ask.escalated`, 223 posts). The first fix failed: the "sent" marks sit in a map capped at 200 keys, so they rolled off and the posts came back.
- **Fix:** One summary on the first run, skips for finished tasks and old asks, 6 notices an hour, and a state file of its own that is never capped by count. A unit starts from 318 old asks.

### P-501 — a restart ran every rules part again · fixed (3.7.0, 370c)
- **Evidence:** After `train decide --restart` the new train ran all 76 parts (25 minutes) for branches that had passed an hour before. The backstop `rules.shards.freshEveryHours` is written only by a sharded run that reused nothing from another tree; a studio whose full pass comes from landings never runs one, so every focus check refused every green from another tree.
- **Fix:** A focus check refuses only a green from another tree that is older than the limit. The log names the train that earned each kept green.

### P-502 — the leak check warned on a normal order of records · fixed (3.7.0, 370b)
- **Evidence:** 30 of 33 sessions wrote `agent.tools.leak` "not proven clean: its first record (system) came before any init record". A real session writes hook records first and the init record after them.
- **Fix:** The init record is looked for in the first 20 records. A system record before it is normal; only no init record, or a record that is not a system record first, is "not proven clean".

### P-503 — the image provider spoke one request shape and filed no sheet from a JPEG · fixed (3.7.0, 370e)
- **Evidence:** The `vertex` provider sent only `:predict` to a regional host; a Gemini image model answers `:generateContent` on `global` only, so the first try was a 404. It answered JPEG, and the compare sheet decodes PNG only: "not filed for approval: no sheet".
- **Fix:** Both shapes by `target.api`, the `global` host, JPEG to PNG with the first converter present, `--refile`, and one retry without the PNG option on a 400 that names it.

### P-504 — `train cancel` depended on one way of listing processes · fixed (3.7.0, 370f)
- **Evidence:** The cancel failed with "the process list could not be read: Get-CimInstance: Call cancelled; taskkill was not run" under memory pressure. Stopping node by hand left 22 test-host processes running.
- **Fix:** A ladder: pid records checked by start time, `Stop-Process`, process groups, then test hosts that started after the train began. What stays alive is listed with one command, and the exit is non-zero.

### P-505 — a switch was on for two days and could not act · fixed (3.7.0, 370g)
- **Evidence:** Early red was on and never fired, because `engines.<x>.play.watch` was not set. The only message was one line in a gate log.
- **Fix:** An `engine.land.watch_missing` event once per train, a "needs:" line in `settings -- why`, and a line in `status`.

### P-506 — a bundle of settings was built that set nothing · fixed (3.8.0, 380e)
- **Evidence:** Four presets were written. Two of them, `fast` and `local-unity`, had an empty `set`: after 3.5.0 every speed and machine-size switch was already on, so there was nothing left to set. The settings check passed them.
- **Fix:** The two were removed and `strict` was made complete (six switches at their stricter level). The settings check now fails a preset that sets nothing: a bundle that does nothing is not shipped.

### P-507 — the sound maker's trial run put a file outside the repo in the asset ledger · fixed (3.8.0, 380a)
- **Evidence:** A trial run of `audio -- make` with `--out` pointing outside the repo wrote a ledger row for that file. The ledger records repo files only.
- **Fix:** `make` refuses an `--out` (or recipe `out`) that is outside the repo, before it renders, and says why.

### P-508 — a speed-probe check passed before the code existed · fixed (3.8.0, 380d)
- **Evidence:** The unit line "a record from another machine is not compared" passed by default while the probe code did not exist yet, because it only asserted that a name was absent from the output. Nothing was compared at all, so the line proved nothing.
- **Fix:** The line first requires that the same-machine run is compared and a regression is found, and then that the other machine's run is left out of it.

## Older problems (one line each; the full entries are in git history: git log -p -- studio/logs/PROBLEMS.md)

- **P-001** (reopened on purpose 2026-10-31: the owner made the harness and the game's repository public so the online checks run free; they go private again once their checks pass (Hatch decides)): The harness repo is public, and two old public copies exist
- **P-002** (fixed 2026-10-31 (2.47, U-001)): The harness works with one adopted game repo; a studio can have two (web + Unity)
- **P-003** (fixed 2026-10-31): Engine template copy skipped every file on Windows
- **P-004** (fixed 2026-10-31 (2.52, U-003; root cause unproven)): The 2.41 "two greens" selftest failed once on CI timing
- **P-006** (fixed with a workaround): The game's code can't run outside Vite (import.meta.glob)
- **P-007** (fixed): Tests that force random rolls by replacing Math.random stopped working
- **P-008** (fixed 2026-10-31): The public guard's hooks folder switched off Git LFS's hooks
- **P-010** (worked around 2026-10-31 (repo public again, online checks green on #22 to #31); comes back if it goes private without the self-hosted runner): The private harness's online checks won't start (billing)
- **P-011** (fixed with a workaround): The web rules use structuredClone, which an embedded JS engine (Jint) lacks
- **P-012** (fixed 2026-10-31): Unity Hub showed an active Personal licence but no Unity_lic.ulf existed
- **P-013** (fixed in the Unity repo (PR #4, merged 2026-10-31)): GameCI refused to build: "Branch is dirty"
- **P-014** (fixed (in 2.53, PR #22)): Selftest 249 failed once the real logs were merged
- **P-015** (workaround): A URP sample icon shows as changed in every clone
- **P-016** (kept out of the public repo): Unity wrote Hatch's account IDs into ProjectSettings.asset
- **P-017** (fixed (Unity repo PR #8, merged)): Unity CI build killed at start-up (exit 137) after restoring a cached Library
- **P-018** (rebuilt on main): The Unity-port branch was 657 commits behind the game's main
- **P-019** (fixed): main's tests steer Math.random (withSeed, spies), which the rules no longer read
- **P-020** (fixed): Creating a game took one extra Math.random roll, shifting 7 seeded tests
- **P-021** (investigated, fix is a crew task): the game's main has been red on GitHub since at least Oct 17
- **P-022** (fixed in 2.54.0 (PR #27, merged)): The watchdog stopped a 44-minute-old studio for "no task finished in 2 h"
- **P-023** (fixed in 2.54.0 (PR #27, merged)): Planning sessions count as "sessions that ran" for the idle stop
- **P-024** (fixed in 2.54.0 (PR #27, merged)): Two "director-1" sessions started at the same moment
- **P-025** (fixed in 2.54.0 (PR #27, merged)): A docs task was started with a file scope in a folder the game forbids
- **P-026** (fixed in 2.54.0 (PR #27, merged)): The Producer pre-approved Godot tools for a web/Unity game
- **P-027** (fixed in 2.54.0 (PR #27, merged)): The launcher started one more agent in the same pass that stopped the studio
- **P-028** (fixed in 2.55.0 (PR #29, merged)): A stale session record under the same name took a fresh claim away
- **P-029** (caught before it ran): I wrote a force-push into a background merge command
- **P-030** (fixed in 2.55.0 (PR #29, merged) (2026-10-31, opus-1)): `npm run onboard -- --sync --dry-run` applies and commits anyway
- **P-031** (fixed in 2.55.0 (PR #29, merged); tested on Windows 2026-10-31 by grokbot in a fresh clone: Node v24.14.0, commit 3eb0cf2, `EXIT 0`, no "*.tsx" or "No inputs were found" error (2026-10-31, opus-1)): `npm run hub:build` type check fails on Windows (`*.tsx` not expanded)
- **P-032** (fixed in 2.55.0 (PR #29, merged) (2026-10-31, opus-1)): An unchosen pace lets the Director auto-start agents
- **P-033** (fix in T-026 (2026-10-31, opus-1)): Game: `src/branding/Finance.tsx` and `finance.ts` clash on Windows
- **P-034** (fixed 2026-10-31): The Unity folder on Hatch's PC had a pre-merge rules file
- **P-035** (workaround): Screen control can't see the Unity Hub window
- **P-036** (fixed (Unity repo PR #11, PU-21); in-editor run UNTESTED): Unity's replay tests don't play the rules
- **P-037** (fixed in 2.57.0 (PU-16)): An empty lock file makes a task unclaimable
- **P-038** (fixed in 2.57.0 (PU-16; re-run by hand: 10 started, 10 locks, 10 on the board, 5 rounds)): Ten starts at once leave the board wrong
- **P-039** (fixed in 2.57.1 (PU-17 rework; real-Windows PowerShell path proven only by Windows CI)): `agent stop` can kill an unrelated program
- **P-040** (fixed in 2.57.0 (PU-18; re-run by hand with random values)): The secret scan misses the crew's own kind of token
- **P-041** (fixed in 2.57.0 (PU-16)): Lost writes and a stop that fails open (leads, partly re-checked)
- **P-042** (fixed in 2.57.0 (PU-19; wording UNTESTED against a live limit)): Some usage-limit messages aren't recognised
- **P-043** (fixed in 2.58.0 (part B: the land lock retries EPERM/EACCES/EBUSY)): A Windows land-lock selftest flakes with EPERM
- **P-044** (fixed in 2.58.2 (the check waits for the page state; `--only stop-pause --repeat 30` passed 30/30 under load and with refreshes 4.5 s late, where the old logic got 0/10)): The HUD "Stop ends it and hands its task back" check flakes on main
- **P-045** (fixed in 2.57.1 (rework: no process call at launch or in listings; a stop during start-up stops the launcher)): The first PU-17 fix regressed agent sessions on Windows
- **P-046** (fixed in 2.58.0 (PU-33)): A token can still be committed: the commit hook scans the file on disk, not what is staged
- **P-047** (fixed in 2.58.0 (PU-34)): A stale or hand-edited verify record can close a task
- **P-048** (fixed in 2.58.0 (PU-35)): A game's own check settings aren't protected
- **P-049** (fixed in 2.58.0 (PU-36)): Text planted in tasks, notes and pitfalls reaches agents' prompts unmarked
- **P-050** (fixed in 2.58.0 (PU-39)): A silent agent whose process is alive holds its slot and task forever
- **P-051** (fixed in 2.58.0 (PU-40)): A usage limit on a custom-command agent doesn't stop the next launch
- **P-052** (fixed in 2.58.0 (PU-37)): `task done` killed between its two board writes makes the task vanish
- **P-053** (fixed in 2.58.0 (PU-37)): `task done` killed after the board write leaks the claim; nothing recovers it
- **P-054** (fixed in 2.58.0 (PU-37)): A watcher requeue can release a claim made a moment earlier: two agents on one task
- **P-055** (fixed in 2.58.0 (PU-37)): An error in `task start`'s board step leaks the claim (EPERM on Windows)
- **P-056** (fixed in 2.58.0 (PU-38)): A slow but live lock holder loses the lock after 10 s, and an update is lost
- **P-057** (fixed in 2.58.0 (PU-37)): Hand-added board lines in a slightly different format are deleted without a word
- **P-058** (fixed in 2.58.0 (PU-41)): When the events log rolls over (25 MB), readers lose the task history
- **P-059** (fixed in 2.58.0 (PU-41)): `metrics` slows down with the square of the event count
- **P-060** (fixed in 2.58.0 (PU-42)): Temp files left by a killed write pile up outside `.studio/locks`
- **P-061** (fixed in 2.58.0 (part A)): The size-growth done-check measures from the task's start, so merges from main count as the task's growth
- **P-062** (fixed in 2.58.0 (part F; games add *.snap text eol=lf)): On Windows, `verify` rewrote the line endings of a game test snapshot (`*.snap`), dirtying main
- **P-063** (fixed in 2.58.0 (part A: chore type)): Build, toolchain and chore tasks are asked for a regression that fails on the old code
- **P-064** (fixed in 2.58.0 (part F: detached verify; UNTESTED on real Windows)): Claude Code's low-memory guard killed background verify runs four times
- **P-065** (fixed in 2.58.0 (part D: auto-start opt-in)): The hub's watcher started an unwanted Producer session
- **P-066** (fixed in 2.58.1): On Windows the launcher split agent arguments that contain spaces (crew P-036)
- **P-067** (fixed in 2.58.1 (owner runs it once)): agy in headless mode denies its own shell commands (crew P-037)
- **P-068** (fixed in 2.58.2 before release): PU-29's hooks gate would have failed every in-flight lane task after the upgrade
- **P-069** (fixed in 2.58.3): The Producer and Director were refused 62 times: claude's `-p` read as a profile
- **P-070** (fixed in 2.58.3): A person's stop was recorded as a crash and halted the supervisor for 5 hours
- **P-071** (fixed in 2.58.3): Lane agents couldn't read their own role and brief
- **P-072** (fixed in 2.58.3): Claims held by an agent working outside the launcher were handed to new agents
- **P-073** (fixed in 2.58.3): The watchdog ignored an unpark and parked three times at once
- **P-074** (fixed in 2.58.3): Code agents on a task with no lane worked in the main checkout (crew P-039)
- **P-075** (fixed in 2.58.3): Files left on the main checkout blocked unrelated tasks for 3 hours
- **P-076** (fixed in 2.58.3): Done-check fixes from the crew's P-041, P-034 and P-035
- **P-077** (changed in 2.58.3): agy permissions: exact commands only, and a session settings file exists (crew P-037 addendum)
- **P-078** (added in 2.58.3): No coding agent could use the NVIDIA NIM key (crew P-040)
- **P-079** (kickoff note in 2.58.3): Agents lost turns to chained shell commands
- **P-080** (fixed in 2.58.3): Rescues escalated while nothing could pick them up
- **P-081** (fixed in 2.58.4): "Fails before the fix" passed when the old code never ran
- **P-082** (fixed in 2.58.4): A studio game with its own checks left a real cartridge with no gates
- **P-083** (added in 2.58.4): One global tick budget for every cartridge
- **P-084** (fixed in 2.58.5): The hooks gate crashed with ERR_STRING_TOO_LONG (crew report H-7)
- **P-085** (fixed in 2.58.5): `task done` re-ran the game's checks and timed out under load (crew report H-3)
- **P-086** (fixed in 2.58.5): The 2.58.2 upgrade's stash dropped board entries (crew report H-4)
- **P-087** (fixed in 2.58.5 (the key itself is Hatch's to make)): "No owner key" notes didn't say how to make one (crew report H-11)
- **P-088** (fixed in 2.58.5): The weakened-tests seed rule flagged loops over seeds
- **P-089** (fixed in 2.58.5): Crew builders took built-but-unlanded tasks when a claim lapsed (crew report H-5)
- **P-090** (fixed in 2.58.5 (launcher part planned)): A crew builder locked a whole source folder for an hour (crew report H-10)
- **P-091** (fixed in 2.58.5): The lock gate blocked `git merge main` in a lane (crew report H-6)
- **P-092** (fixed in 2.58.5 (per-agent key planned)): A custom tool command got no lane copy and edited the main checkout (crew report H-9)
- **P-093** (fixed in 2.58.5 (untested on real agy)): agy launches failed on Windows: "unexpected argument" (crew report H-2)
- **P-094** (fixed in 2.58.5): `allow agy` wrote 30 rules where 16 were approved (crew report H-2b)
- **P-095** (fixed in 2.58.5): `--tool nim` ran the role's model, and its default was end-of-life (crew report H-1)
- **P-096** (fixed in 2.58.5 (untested against real aider)): `--tool nim` child got no Authorization header (crew report H-8)
- **P-097** (fixed in 2.58.5): A session making its lane copy didn't count against the role's cap
- **P-098** (added in 2.59.0): Serial landing forced rebases and repeated verifies (brief #1)
- **P-099** (fixed in 2.59.0): A fixed 600 s game-check timeout failed under load (brief #2)
- **P-100** (fixed in 2.59.0): A clean rebase invalidated hook stamps (H-13)
- **P-101** (fixed in 2.59.0): Studio-Task listed every task the agent held (H-12)
- **P-102** (fixed in 2.59.0): Bug tasks with no cartridge coverage couldn't close; retitling was the only way out (brief #5)
- **P-103** (fixed in 2.59.0): Lanes ran their own stale copy of the harness (brief #6)
- **P-104** (fixed in 2.59.0): The launcher held too-broad lane locks (brief #8)
- **P-105** (fixed in 2.59.0): Heavy jobs overlapped on one machine (brief #11)
- **P-106** (fixed in 2.59.0): A second full verify ran beside the first (brief #11)
- **P-107** (fixed in 2.59.0): Agents started with almost no free memory (brief #11)
- **P-108** (added in 2.59.0): No supported way to give one agent its own API key (brief #14)
- **P-109** (added in 2.59.0): Clearing a halted supervisor needed the hub token (brief #15)
- **P-110** (added in 2.59.0): No gate for the Unity engine track (brief #16)
- **P-111** (fixed in 2.59.0): Render tasks on a non-Godot game couldn't produce their visual proof
- **P-112** (changed in 2.59.1): Owner-only commands refused agents even with the owner's direct permission
- **P-113** (fixed in 2.60.0): Stale pins blocked parallel lanes (crew 2.60 #1)
- **P-114** (fixed in 2.60.0): A red train guessed its culprit ("the last one waits")
- **P-115** (fixed in 2.60.0): The train handled deferred lanes twice
- **P-116** (fixed in 2.60.0): Barrel import lines conflicted on every landing (crew #2c)
- **P-117** (fixed in 2.60.0): The size rule forced every lane onto one line (crew #2a)
- **P-118** (fixed in 2.60.0): Nobody saw shared-line conflicts coming (crew #2b)
- **P-119** (fixed in 2.60.0): Upgrade commands arrived with the upgrade, and the documented merge was refused (crew #3)
- **P-120** (fixed in 2.60.0): The hooks gate failed on the harness's own unmerged commit (crew #4)
- **P-121** (fixed in 2.60.0): Killing a landing loop left verify and vitest running on Windows (crew #5)
- **P-122** (fixed in 2.60.0): A guessed task id got a lane copy and a stale key (crew #6)
- **P-123** (fixed in 2.60.0): Per-test timeouts tripped under load (crew #6)
- **P-124** (fixed in 2.64.0): A game check's timeout didn't scale on Windows (B-17)
- **P-125** (fixed in 2.64.0): `--tool nim` couldn't find aider in the studio's venv (B-18)
- **P-126** (fixed in 2.64.0): The default NIM model returned 404 for the crew's key (B-19)
- **P-127** (fixed in 2.64.0): aider pulled harness files into its chat and printed terminal warnings (B-20, B-21)
- **P-128** (fixed in 2.64.0): A failed NIM session left no evidence (B-37)
- **P-129** (fixed in 2.64.0): A board-only commit restarted the train's verify (B-29)
- **P-130** (fixed in 2.64.0): The hook-stamp check and restamp judged against different bases (B-30, B-32)
- **P-131** (fixed in 2.64.0): Merging main into a lane asked for a Golden-Reason (B-31)
- **P-132** (fixed in 2.64.0): task done --train named a check the train covers as its reason (B-33)
- **P-133** (fixed in 2.64.0): Unity builds ran outside machine:heavy (B-35)
- **P-134** (fixed in 2.64.0): Owner-reclassified render tasks still needed a visual result (B-38)
- **P-135** (fixed in 2.64.0): Rescue tasks piled up for lanes parked on purpose (B-39)
- **P-136** (fixed in 2.64.0): A lane's edit to studio config landed in main (B-40)
- **P-137** (fixed in 2.64.0): The Unity land gate could land main into itself, guessed its folder, and called exit 3 busy (B-41)
- **P-138** (fixed in 2.64.0): Agent-written lessons reached planning prompts unreviewed
- **P-139** (fixed in 2.64.0): A tier C lane could skip its hold through the old landing path
- **P-140** (fixed in 2.65.0): The crew orchestrator rebuilt lane state, refreshed lanes, wrote status posts and polled logs by hand
- **P-141** (fixed in 2.65.0): A train conflict was found only after its verify started (B-34)
- **P-142** (fixed in 2.65.0): Task order lived in prompts, not in the train
- **P-143** (fixed in 2.65.0): A lane couldn't carry studio config (B-40)
- **P-144** (fixed in 2.65.0): Routine questions waited for the owner
- **P-145** (fixed in 2.65.0): A session that never started, or a lane holding another lane's work, went unnoticed
- **P-146** (fixed in 2.65.0): Any chat author could make a trigger respond
- **P-147** (fixed in 2.65.0): Visual proofs sat at the edge of their noise; a full verify's gates could leave Windows orphans
- **P-148** (fixed in 2.65.1): A game check near its base timeout never printed why, and never got a floor (B-17, 2.65.1 hitlist #1)
- **P-149** (fixed in 2.65.1): `npm run lanes` and the queue disagreed on conflicts
- **P-150** (fixed in 2.65.2): cache writes priced as plain input
- **P-151** (fixed in 2.65.2): scorecard counted cache reads at full weight by default
- **P-152** (fixed in 2.65.2): OpenAI-format cached tokens counted as fresh input or twice
- **P-153** (fixed in 2.65.2): example-sim allowed two entities with one id
- **P-154** (fixed in 2.65.3): a red merge train took over an hour to find the lane that broke it (B-43)
- **P-155** (fixed in 2.65.3): Unity Hub's background `Unity.exe ... serve` counted as an editor outside the lock (B-44)
- **P-156** (fixed in 2.66.0): the scorecard counted landings, not tokens that did work
- **P-157** (fixed in 2.66.0): no generated-input testing
- **P-158** (fixed in 2.66.0): hand-backs lost which files changed; permission denials were never read
- **P-159** (fixed in 2.66.0): gate failures had no next step; about 400 settings, 226 undocumented
- **P-160** (fixed in 2.66.0): a list that silences a check had no guard
- **P-161** (fixed in 2.67.0): a stacked chain that passes only with one more fix was bisected apart
- **P-162** (fixed in 2.67.0): every owner action by an outside agent cost an owner round-trip
- **P-163** (fixed in 2.67.0): `--help` ran the command (B-47)
- **P-164** (fixed in 2.67.0): seeded tests silently on shared Math.random (B-48/B-45)
- **P-165** (fixed in 2.67.0): every lane went stale after an upgrade (B-49); a hold commit restarted a train's verify (B-29)
- **P-166** (fixed in 2.67.0): the scorecard couldn't see the orchestrator; no prices; tiers n/a; a stale halt; UTC days
- **P-167** (fixed in 2.67.1): no checks on asset work at landing, and nothing queued the engine wiring
- **P-168** (fixed in 2.67.1): no single asset flow; the studio's own library was never searched first
- **P-169** (fixed in 2.67.1): fresh Unity copies re-imported Library (~10 min); one flaky Play Mode test turned the gate red; code checks waited behind another lane's editor
- **P-170** (fixed in 2.67.2): a refused verify read as red main (B-50)
- **P-171** (fixed in 2.67.2): `task hold` didn't keep a lane out of a train
- **P-172** (fixed in 2.67.2): sessions ended with no work and were relaunched blindly
- **P-173** (fixed in 2.67.2): the "Regression saved" refusal was vague
- **P-174** (fixed in 2.68.0): the harness didn't know the machine it ran on
- **P-175** (fixed in 2.68.0): the RAM floor never tripped on Windows
- **P-176** (fixed in 2.68.0): heavy work ignored the machine's size
- **P-177** (fixed in 2.68.0): sessions burned with nothing landed; hopeless runs weren't flagged
- **P-178** (fixed in 2.68.0): usage ran out at the wall
- **P-179** (fixed in 2.68.0): temporary files piled up
- **P-180** (fixed in 2.68.0 (and 2.67.1/2.67.2)): a halt was lost when --until came first
- **P-181** (fixed in 2.69.0): a train re-ran a full verify a lane had just passed
- **P-182** (fixed in 2.69.0): slow tests sat on every landing
- **P-183** (fixed in 2.69.0): a red train searched one prefix at a time on an idle machine
- **P-184** (fixed in 2.69.0): trains waited for someone to start them
- **P-185** (fixed in 2.69.0): a flaky test looked like a broken lane
- **P-186** (fixed in 2.69.0): overlapping tasks were found only at merge; the queue ran dry; upgrades waited
- **P-187** (fixed in 2.69.0): overlap advice hid a failed start and kept an expired claim alive
- **P-188** (fixed in 2.70.0): the GPU sat idle while GPU-type jobs queued behind CPU verifies
- **P-189** (fixed in 2.70.0): no playable build after a landing
- **P-190** (fixed in 2.70.0): Unity runs repeated work
- **P-191** (fixed in 2.70.0): asset previews landed with no one looking
- **P-192** (fixed in 2.70.0): lane copies filled the disk unseen
- **P-193** (fixed in 2.71.0): owner decisions had no single record and no autonomous path
- **P-194** (fixed in 2.71.0): status and what's-next were posted by hand
- **P-195** (fixed in 2.71.0): builder briefs drifted from the rules; research had no shape
- **P-196** (fixed in 2.71.0): workarounds of the harness were recorded only in the overseer's notes
- **P-197** (fixed in 2.71.1): a lane could edit the gate runners that judge it
- **P-198** (fixed in 2.71.1): test configs, setup files and .npmrc were open
- **P-199** (fixed in 2.71.1): skipIf(CI), early returns on CI and a proxied expect weren't weakened tests
- **P-200** (fixed in 2.71.1): gate-weakening env overrides worked inside a lane
- **P-201** (fixed in 2.71.1 (partly)): hand-written or dirty-tree verify records were reused
- **P-202** (fixed in 2.71.1): NODE_OPTIONS, git replace and quoted paths fooled the gates
- **P-203** (fixed in 2.71.1): locks, output floods, untracked session costs, no rollback
- **P-204** (fixed in 2.72.0): a red golden said only "hash differs"
- **P-205** (fixed in 2.72.0): every game red was "game"
- **P-206** (fixed in 2.72.0): timeouts under load blamed the lane
- **P-207** (fixed in 2.72.0): standing purity hits drowned new ones; nothing stopped new hits
- **P-208** (fixed in 2.72.0): a game check couldn't prove it can fail
- **P-209** (fixed in 2.72.0): patch loops on the same red
- **P-210** (fixed in 2.72.0): engine gates could pass without proof
- **P-211** (fixed in 2.72.0): contract items went unseen; the same red was re-diagnosed from scratch
- **P-212** (fixed in 2.72.0): game logic was written again per game; CI was one long serial run
- **P-213** (fixed in 2.73.0): no check before or after a big harness update
- **P-214** (fixed in 2.73.0): upgrades made no measurable claims and had no clean "before"
- **P-215** (fixed in 2.73.0): the overseer's stages existed only on paper
- **P-216** (fixed in 2.73.0): a lucky week could suggest L3; autonomous work was reviewed only by choice
- **P-217** (fixed in 2.73.0): every task used the same model tier
- **P-218** (fixed in 2.73.0): a forged record + run log was reused; an author could release its own golden re-record
- **P-219** (fixed in 2.73.1): the crew stopped three times in an hour waiting for owner-only actions
- **P-220** (fixed in 2.73.1): builders were ended mid-verify by the stall watchdog
- **P-221** (fixed in 2.73.1): two same-second deaths halted the studio and its train
- **P-222** (fixed in 2.73.1): an agent name in the studio's .env made the owner's terminal an agent
- **P-223** (fixed in 2.73.1): empty folders in .lanes counted as lanes
- **P-224** (fixed in 2.73.1): restarting the studio took the owner 2.5 h
- **P-225** (fixed in 2.73.1): console windows flashed for every process on Windows
- **P-226** (fixed in 2.73.2): tests failed on time alone when the harness ran many test workers
- **P-227** (fixed in 2.73.2): main red on a check deadlocked every train, the fix included
- **P-228** (fixed in 2.73.2): Unity started short of memory; its abort was recorded as FAIL
- **P-229** (fixed in 2.73.2): a stalled session was "ended" again and again and still listed STALLED
- **P-230** (fixed in 2.73.2): .env changes reached only new processes
- **P-231** (fixed in 2.74.0): the War Room's buttons failed on a refused hub token
- **P-232** (fixed in 2.74.0): the hub kept dropping
- **P-233** (fixed in 2.75.0): the Studio floor was cluttered with cut-off names and agents long gone
- **P-234** (fixed in 2.76.0): every permission step waited on the owner during the beta
- **P-235** (fixed in 2.76.0): nobody kept the line moving or reported it
- **P-236** (fixed in 2.76.0): green lanes dropped, dead trains unrecorded, mixed lanes trained
- **P-237** (fixed in 2.76.0): Gemini builders, stalls, usage and lane copies went wrong for the crew
- **P-238** (fixed in 2.76.0): every check took every core; yes-waits unnamed; divergence missed shared loaders
- **P-239** (fixed in 2.76.1): a trust-note landing left its task open
- **P-240** (fixed in 2.77.0): agy ran Claude, logged 0 tokens, and builders drifted off their task
- **P-241** (fixed in 2.77.0): trains threw away verifies and lanes missed their approvals
- **P-242** (fixed in 2.77.0): no way to use cloud workers or make a lane by hand
- **P-243** (fixed in 2.77.0): engine passes were refused at done and never trained
- **P-244** (fixed in 2.77.0): the War Room was light, long and covered its own content; the Train Room ETA was a guess
- **P-245** (fixed in 2.77.0): lanes waited in line behind one 25-minute verify
- **P-246** (fixed in 2.77.1): the supervisor exited after its first pass (exit 13, "unsettled top-level await")
- **P-247** (fixed in 2.77.1 (partly)): agy builders ended mid-task with exit 0 and the fallback never fired
- **P-248** (fixed in 2.77.1): a beta-mode approval of a config proposal was not applied
- **P-249** (fixed in 2.77.1): an update's own commits failed the hooks gate on main
- **P-250** (fixed in 2.77.1): `train leave` didn't stop the running train's checks
- **P-251** (fixed in 2.77.1): a reused agent name with a leftover lane copy idled for an hour
- **P-252** (fixed in 2.77.1): permission denials were recorded again at every session end
- **P-253** (fixed in 2.77.2): an agent that ended with no commits stalled every launch for 20 minutes
- **P-254** (fixed in 2.77.2): a speculative train still verifying was reported "died silently"
- **P-255** (fixed in 2.77.2): 2.77.1's own commits failed the hooks gate after its merge
- **P-256** (fixed in 2.77.3): beta-mode owner records were "recorded", then ignored
- **P-257** (fixed in 2.77.3): a train sat 35 minutes holding its lock after a "real" verdict
- **P-258** (fixed in 2.77.3): fixed e2e ports collided between verifies and were called flakes
- **P-259** (fixed in 2.77.3): the stall killer stopped a P0 session twice in its first minutes
- **P-260** (fixed in 2.77.3): board state that blocked launches or undid parks
- **P-261** (fixed in 2.78.0): lanes could not be refreshed after a harness upgrade
- **P-262** (fixed in 2.78.0): a timing test failed "alone" under load and finished work was handed back
- **P-263** (fixed in 2.78.1): ready tasks without a lane ran one at a time
- **P-264** (fixed in 2.78.1): agy refused the stream input, and the failover was refused
- **P-265** (fixed in 2.78.1): the owner's hooks approvals never verified on the main checkout
- **P-266** (fixed in 2.78.1): an old train chain-started on the new harness
- **P-267** (fixed in 2.78.1): Unity and game trains starved each other
- **P-268** (fixed in 2.78.1): work that had landed kept tasks open or waiting
- **P-269** (fixed in 2.78.2): trains died with the builder that started them
- **P-270** (fixed in 2.78.2): one red result cost 1–2 hours
- **P-271** (fixed in 2.78.2): green trains were re-verified after unrelated commits to main
- **P-272** (fixed in 2.78.2): quarantined tests ran anyway, and re-checks ran the whole suite
- **P-273** (fixed in 2.78.2): an uncommitted beta approval passed the protected check
- **P-274** (fixed in 2.79.0): every task landed green while the game's first minutes were broken
- **P-275** (fixed in 2.79.0): queued lanes lost their copy at session end (2.78.2 regression)
- **P-276** (fixed in 2.79.0): `train auto off` didn't stop a train
- **P-277** (fixed in 2.79.0): a passing note with the word "protected" re-held a task
- **P-278** (fixed in 2.79.0): a reused PID read as a live record
- **P-279** (fixed in 2.79.0): the owner had to sign by hand in beta mode
- **P-280** (fixed in 2.79.0): asks reposted after they were acted on
- **P-281** (fixed in 2.79.1): Vertex credit couldn't carry builder work
- **P-282** (fixed in 2.79.1): one blocked task froze the whole builder line
- **P-283** (fixed in 2.79.1): an engine land waited 60 min for RAM and was refused
- **P-284** (fixed in 2.79.1): a Golden-Reason line under the subject wasn't a trailer
- **P-285** (fixed in 2.79.2): Vertex builders spent money and did no work
- **P-286** (fixed in 2.80.0): a stale machine scan made a good train red
- **P-287** (fixed in 2.80.0): a lock outlived its owner's session
- **P-288** (fixed in 2.80.0): "everything off" still started paid builders
- **P-289** (fixed in 2.80.0): the train daemon re-ran the same lanes on a red main
- **P-290** (cut in 2.80.0): the War Room was the largest part nobody used
- **P-291** (measured from 2.81.0): nobody could say how well the studio runs, round over round
- **P-292** (fixed in 2.81.0 (record mode)): tasks were relaunched against a blocker that had not changed
- **P-293** (fixed in 2.81.0): the overseer's role was spread over five files, and 2.80 refused its lock release
- **P-294** (fixed in 2.81.0): 71 private copies of "read a JSON file", and almost none skipped a byte-order mark
- **P-295** (fixed in 2.82.0): engine failures that need no editor were found by hour-long land runs
- **P-296** (fixed in 2.82.0): the harness could not see where a land run's time went
- **P-297** (fixed in 2.82.0): a studio whose game is the engine build still paid for the web path
- **P-298** (fixed in 2.82.0 (found by 2.81.0's checks)): the attempt ledger recorded no main tip on Windows
- **P-299** (fixed in 2.82.0 (before release)): the rules check's kept result did not know its git-ignored inputs
- **P-300** (fixed in 2.82.0 (before release)): the porter's own check ran the rules command where its inputs were not
- **P-301** (fixed in 2.83.0): an engine task's session was scored in the wrong repository
- **P-302** (fixed in 2.83.0 (the overseer's B-124)): `npm run engine -- rules` exited 13 without running
- **P-303** (fixed in 2.83.0): the plan reported itself blocked 166 times for two causes
- **P-304** (fixed in 2.83.0): the rules check ran every test for every batch
- **P-305** (fixed in 2.83.0): the engine train blamed by elimination
- **P-306** (fixed in 2.83.0): a task was closed on its studio half
- **P-307** (fixed in 2.83.0 (the overseer's B-127)): the land run's shortcuts could hide a difference between two runtimes for good
- **P-308** (fixed in 2.83.0 (the overseer's B-128)): a landed change to the land script changed nothing
- **P-309** (fixed in 2.83.0 (the overseer's B-126)): a model-pool route overrode every role's own model
- **P-310** (fixed in 2.83.0): the owner was asked in person about removing code
- **P-311** (fixed in 2.83.0): board commands that did something else than asked
- **P-312** (fixed in 2.83.0): landed engine worktrees and old builds filled the disk
- **P-313** (fixed in 2.83.0): watchers that cried wolf
- **P-314** (fixed in 2.84.0): planning sessions were started on a timer, whatever the last one did
- **P-315** (fixed in 2.84.0): a session could make the same-family review fallback apply to itself
- **P-316** (fixed in 2.84.0): the documents cost more to read than the code they describe
- **P-317** (worked around in 2.84.0): the Unity test runner's floating tag cannot activate a Personal licence
- **P-318** (fixed in 2.84.0): the engine train's evidence never saw a crew's results
- **P-319** (mitigated in 2.84.0): The rules check took 12.7 GB on a 17-branch batch
- **P-320** (fixed in 2.84.0): A reviewer planned on another family's model was started with the wrong tool, and two crashes halted the supervisor
- **P-321** (fixed in 2.84.0): The overseer was refused decisions beta mode had given it
- **P-322** (fixed in 2.84.0): A start refused for a full crew put the task to sleep for up to 30 minutes
- **P-323** (fixed in 2.84.0): Every verify ran every gate
- **P-324** (measured again in P-325): 2.83 was projected to raise the engine pass rate and did not
- **P-325** (fixes in 2.85.0, not measured): 2.84 landed nothing without an overseer step
- **P-326** (fixed in 2.85.0): A task waiting in a train queue was handed back for "no running session"
- **P-327** (fixed in 2.85.0): `task done` from the main checkout judged other roles' commits
- **P-328** (fixed in 2.85.0): A game-rules question was refused as the owner's only
- **P-329** (fixed in 2.85.0): The daily full land run was invisible and blamed its branches
- **P-330** (fixed in 2.85.0): The web train's automatic mode stayed off for a week
- **P-331** (lesson): The maintainer's inventory overstated what could be cut
- **P-332** (fixed in 2.86.0, not measured): A running supervisor kept the old code after an upgrade
- **P-333** (fixed in 2.86.0): Hand-written rules map entries never matched
- **P-334** (fixed in 2.86.0, not measured): One listed flaky test cost an engine train 6.5 hours
- **P-335** (fixed in 2.86.0): The 2.85 refresh rule handed off sessions that had done nothing
- **P-336** (caught before release): The dead-code tool's first file list missed a hook
- **P-337** (caught by the online checks): A name defined nowhere, in a branch no new check took
- **P-338** (caught before release): The disk stop used the warning's level and stopped a small test machine
- **P-339** (fixed in 2.86.1): 2.86.0 threw away a daily full run whose land script records every run on the target
- **P-340** (lesson): The maintainer told the owner the harness kept no record of the commands a studio runs
- **P-341** (lesson): Line estimates for shared helpers were 4 to 10 times too high
- **P-342** (fixed 2026-11-16 (2.88)): Reports disagreed on which tasks landed
- **P-343** (fixed 2026-11-16 (2.88)): A file that must load alone was given a shared import
- **P-344** (lesson): A check's failure was hidden by a pipe
- **P-345** (fixed 2026-11-16 (2.90)): The rules check judged nobody for two days and nobody saw it
- **P-347** (fixed 2.90): A rule added after the last local run broke a 2.85 check, and a Windows path
- **P-348** (fixed 2.91): Periodic full runs went ahead of a waiting batch
- **P-349** (fixed 2.91 (needs one setting)): A record commit cost the batch its "rules are green"
- **P-350** (fixed 2.91): The idle stop halted a studio whose work waited on a train
- **P-351** (fixed 2.91): Two stops, and neither resume command named the other
- **P-352** (fixed 2.91 (bounded)): A session reading its task's files was ended as stalled
- **P-353** (process): The maintainer removed test scratch folders while other builds were running
- **P-354** (fixed 2.92): compile clashes were found only when the train started
- **P-355** (fixed 2.92): the check before queueing judged the branch alone
- **P-356** (fixed 2.92): a red compile in the engine's own log sent the search to the wrong branch
- **P-357** (fixed 2.92): a target red by itself was nobody's task
- **P-358** (process): the maintainer planned a tool the harness already had, and gave a wrong setting in a note
- **P-359** (fixed 2.92): a path taken from a URL broke the red-target task on Windows
- **P-360** (fixed 2.93): a compile command that outlived its time limit kept running on Windows
- **P-361** (fixed 2.93): every engine train ran its rules check twice
- **P-362** (fixed 2.93): a rules run started outside the train took the memory a land run needed
- **P-363** (fixed 2.93, 2.98): the API pool and agy could not do engine work (see P-392)
- **P-364** (fixed 2.93): a queued branch could not be held, marked a slice or closed as a duplicate
- **P-365** (process): a cleanup removed a folder that other checkouts linked to
- **P-366** (fixed 2.93): the time-limit wrapper started two processes without the hidden-window option
- **P-367** (fixed 2.94): the next batch waited unchecked through the whole train before it
- **P-368** (fixed 2.94): the scorecards called a closed task "landed"
- **P-369** (fixed 2.94): on Windows the check ahead ended with the train that started it
- **P-371** (fixed 2.95): one full rules run was one process that outgrew the machine
- **P-372** (fixed 2.95): a held, queued branch kept getting new porter sessions
- **P-374** (fixed 2.96): nobody had measured what a land run or a shard takes
- **P-375** (fixed 2.96): a red rules check re-ran the whole suite at every narrowing step
- **P-376** (fixed 2.96): a held lane at the head of the queue set the batch class and took a seat, train after train
- **P-377** (fixed 2.96): a batch above `rules.maxLanes` left the land run without a green, silently
- **P-378** (fixed 2.96): upgrades were merged while a train was running, twice from a branch
- **P-379** (fixed 2.97): a rules green was judged by a lane copy's working files and lost without a word
- **P-380** (fixed 2.97): the union merge refused without saying why
- **P-381** (fixed 2.97): a land run waited for the memory of a stage it skips
- **P-382** (fixed 2.97): a run too short to sample was stored as a peak of 0 GB
- **P-383** (fixed 2.97): a train that waited on a drain ran the old release over the new files; the upgrade merged a stale ref
- **P-384** (fixed 2.97): a lane-live window of 0 still called a lane "in use" for a few milliseconds
- **P-385** (fixed 2.98): the daily full land run could not finish, and ran again at once
- **P-386** (fixed 2.98): rules parts started together built the same output and went red on a locked file
- **P-387** (fixed 2.98): a train went on with the config it read at its start
- **P-388** (fixed 2.98): lanes that change nothing landed, and the first landing closed tasks with work left
- **P-389** (fixed 2.98): one task, one lane: porters sat idle while a slice waited
- **P-390** (fixed 2.98): one slow lane at the head held fourteen quick ones; tagged lanes waited three days
