# Release 3.7.0: first night

A real studio ran 3.6.0 for its first night, and every part of this release comes from what went wrong or what the owner asked for:
disk, tokens, repeat reds, a train that cannot be cancelled, and checks that said less than the truth. It has run on the harness's own
tests; the real runs still to do are in docs/REAL-RUNS.md.

## Before you upgrade

1. No setting was added and none was taken out. Every new behaviour is on with no setting; the few ways off are keys in a studio
   config file, named below.
2. If you edited a harness file by hand to fix one of these faults, drop that edit before you upgrade: this release replaces the file.
   The known one is `harness/asset-target-providers.mjs` (a local patch for a Gemini image model). The clock line, the effort by size
   and the aider empty-file guard were local patches too; they are now in the harness.
3. Engine lane copies become light when they are next made. A copy that already exists is not changed. A builder that needs a
   left-out file runs `npm run engine -- lane <ID> --add <path>`. `engines.<x>.sparse.light: false` turns light copies off. A role
   already listed in `engines.<x>.sparse.roles` keeps its include list exactly as before.
4. Crew sessions of the `claude` tool start without user plugins and personal skills. A role that needs one gets it in
   `studio/mcp-roles.json` (`"plugins": ["name@marketplace"]`, `"skills": ["name"]`). If a session will not start, set
   `"userSettings": true` for that role there. Plugins the program itself provides (`@builtin`) are left alone. Only a plugin id the
   harness knows is switched off: the keys of `enabledPlugins` in your own settings file and the ids past init records listed.
5. With no `rules.focus.splitMax`, a rules check that is split into parts now runs several parts at once, sized to the machine
   (threads less two, or what free memory allows). A studio that wants one at a time sets `rules.focus.splitMax` to 1. With the
   machine scan off, or free memory unknown, it is still one at a time.
6. The unanswered-ask escalation posts one summary line on its first run, and removes its own queued notices that would be stale.
   It keeps its state in `.studio/ask-escalation.json`. With no unanswered ask and nothing queued, it posts nothing.
7. With the ranker on (`engines.<x>.redRank: "on"`) the train now holds common suspects by itself (at most half the lanes of the red
   batches), and skips a full retry of an unchanged tree when the failed tests cannot run by name, unless every failure is a listed
   flaky test. With the ranker off or in shadow, it only proposes and says so.
8. A task with a size and no effort of its own now gets an effort from its size (1 low, 2 and 3 medium, 4 and 5 high), for the
   `claude` tool. A task's own effort still wins. `studio/task-tune.json` `{ "effortBySize": { "1": "low" } }` changes the table.
9. `target.png: "never"` in `studio/vault.json` sends exactly the request a studio's own patch had proven: no PNG option, and
   nothing else added. Unset, the request asks for PNG first and asks again without the option if the service refuses it.

## 1. Light work copies for engine lanes

- A work copy (`.lanes/engine/<task>`) leaves out files over 256 KB that are not text (pictures, models, sound) and every LFS file.
  Code, scenes, prefabs, every `.meta` file and every small file stay, so the project's folders are whole.
- The folders the task's lane names are there in full, heavy files too: an art task gets its art.
- The copy is made when a session starts on the task, not when it is queued. The janitor's automatic run removes it once the task has
  landed. A copy with a commit that is not on the target, or with uncommitted work, is kept.
- A commit from a light copy keeps the left-out files exactly as they are. `npm run engine -- lane <ID> --add <path>` brings a file
  or folder in; `--full` makes the copy full.
- `npm run lanes` and `npm run engine -- lanes` show each copy as `light` or `full` with its size, and one total line. The
  `engine.lane` event carries `meta.mb` and `meta.light`.
- Config, all optional, under `engines.<x>.sparse`: `light`, `heavyOverKb`, `keep`, `leaveOut`. The train, the land script's gate
  worktree and the rules checkout are not changed: they build the full tree.
- Read docs/ENGINE-TRACK.md, "Light work copies".

## 2. No user plugins or personal skills in a crew session

- Each start of the `claude` tool gets `--settings .studio/settings/<role>.json`: every known plugin id off, every personal skill
  hidden. The project's own skills and the plugins its own settings turn on stay. `--disable-slash-commands` is never used.
- After the session the harness reads the init record. A plugin or skill that still loaded gives one `agent.plugins.leak` and is off
  from the next start. After two leaking starts of a role, `--setting-sources project,local` is added for it.
- `studio/mcp-roles.json` may allow plugins and skills per role (`"*"` for every role) and set `userSettings`: `false` adds the
  fallback from the start, `true` never adds it.
- `agent.session.end` carries `meta.loaded` (counts of tools, skills, plugins, agents and more) beside `meta.firstCall`. The digest
  has one line per role, and `npm run agent -- cost [--role <role>]` prints the table.
- The leak check no longer says "not proven clean" when a hook's record comes before the init record. It says so only when no init
  record is in the first 20 records, or a record that is not a system record comes first.
- Read docs/RUN-UNATTENDED.md.

## 3. Repeat reds

- A test red in two batches in a row, with the target alone not red on it, gives the lanes common to those batches, ranked by
  red-rank's own lane files. One `task.train.<x>.common_suspects` event says them with one command. With `redRank` `"on"` the train
  holds them itself. If the common set is the whole batch, nothing is held and the search starts.
- Every "the target alone is green/red" line says its Play run: full, selected, or by name, with the test count. The
  `engine.red_on_target` event carries `meta.play` and `meta.count`.
- A land run whose Play stage ran in full and completed, green or red, counts as the full run done: the `full_run_overdue` state is
  cleared. Its line says how many minutes a full run adds. Before, only the daily full run cleared it, and that run starts only on
  an empty queue, so a busy studio ran every Play stage in full for good. A full run cut short (no failing test named, or compile
  only) clears nothing. The daily full run keeps its own clock.
- Two older checks say the new rule: `341d` d6 and d-i3 (the lane after a completed full run is selected again; whichever lane
  comes first under the overdue state runs in full).
- Read docs/ENGINE-RED.md, "The same test red again".

## 4. Retries that cannot run by name, and restarts that keep their greens

- Before a retry "re-running only N failed tests", the train checks the tests can run by name here. If not, the line says "these N
  test(s) cannot run by name here (why): the retry is a full Play run, about M min", and the event has `meta.full: true`.
- A restart used to run every rules part again. The cause: the backstop (`rules.shards.freshEveryHours`) is written only by a passing
  sharded run that reused nothing from another tree. A studio whose full pass comes from its landings never runs one, so after 24
  hours every focus check refused every green from another tree, and a restart's batch is another tree. Now it refuses only a green
  from another tree that is older than the limit.
- The log says "kept green from train <id>: N of M parts".

## 5. The ask escalation cannot flood

- On its first run it marks every unanswered ask as seen and posts one summary line. It posts no per-ask notice for them.
- It skips an ask whose task is done, dropped, parked or closed, and an ask older than 24 hours when first seen (counted only).
- At most 6 notices in any 60 minutes. The rest are summed in one line, "and N more unanswered asks".
- An ask is escalated once. The state is its own file, not the Communicator's capped map. A paused task no longer silences its ask.
- The first-day check (`upgrade --firstday`) looks again for up to 5 seconds, and judges a process by alive with the same start time.

## 6. Cancel by a ladder

- `npm run task -- train cancel` tries the process list, then the harness's own pid records (a pid is ended only when its start time
  matches), then `Stop-Process` on Windows, then recorded process groups on Linux and macOS, then the programs named in
  `engines.<x>.children` that started after the train began.
- Nothing is killed by image name alone. What is still alive is listed by pid and name with one command, and the cancel then exits
  non-zero.
- Read docs/ENGINE-TRACK.md, "Cancelling a train when the process list fails".

## 7. The image provider

- `studio/vault.json` `target.api` is `predict` or `generateContent`; unset, a model id starting with `gemini` takes
  `generateContent`. `target.location: "global"` gives the host with no region prefix.
- The request asks for PNG. A JPEG or WebP that arrives is converted with `ffmpeg`, else Blender. With no converter the round is
  kept with `needsPng: true` and the output says what to install.
- `npm run asset -- target <name> --refile [--round <n>]` files the contact sheet of a paid round with no new request and no spend
  line. On a 400 that names the PNG option, one retry without it is sent, and the model is remembered. `target.png` is
  `ask`, `never` or unset.
- Read docs/ART-DEPARTMENT.md, "The visual target".

## 8. Rules parts sized to the machine

- With no `rules.focus.splitMax` (or `"auto"`), the parts at once come from threads and free memory. A set number wins.
- Parts start longest first, by their usual time. A part with no record starts first.
- A part over a third of the check's wall time, or over twice the median part, is a long pole. The log, one
  `engine.rules.long_pole` event and `npm run engine -- rules --plan` name it with a proposed split. The harness never writes the
  game's config.
- Read docs/ENGINE-TRACK.md, "Sizing the rules check to the machine".

## 9. Small truths

- Early red and the storm guard are on but do nothing without `engines.<x>.play.watch`. The event `engine.land.watch_missing`
  (once per train), `npm run settings -- why` and `npm run status` now say so.
- `npm run engine -- speed <n>` says the speed starts at the next land run, and names the land run going on, which keeps its speed.
- A clock line (the session's start time, UTC) ends the first message, after the cached prefix. Effort comes from the task's size
  when it has none. New empty files that aider leaves are removed before the commit.
- The game check runs a crashed test-runner list call once more. A runner's own error is not retried.
- An agent restarted under the same name within one minute gets its work copy. Before, the copy's branch was named to the
  minute, the first one's branch was kept, and the second start was refused ("a branch named ... already exists"). The second
  branch's name now carries the seconds. (This was also the cause of a Windows check that failed now and then online.)
- A failed self-test check prints its first 2,000 and last 4,000 characters and saves the whole detail to a file. The online job
  uploads that folder when it fails.

## 10. Keeping trains fast as the game grows

- docs/SCALING.md: what to measure, what to turn and in what order, when to re-tune, and who does it. It is written from one
  studio's first weeks, with its numbers.

## What a real run has not shown yet

These rows are in docs/REAL-RUNS.md:

- `harness/session-load.mjs`: the real `claude` program with `--settings` and `--setting-sources` on a machine with user plugins.
- `harness/asset-target-providers.mjs`: the folded-in request shapes, JPEG to PNG and `--refile` against the real service.
- `harness/red-repeat.mjs`: common suspects and the retry-by-name check on a real Play Mode stage and on Windows.
- `harness/rules-kept.mjs`: a restart keeping its greens with a real rules command.
- `harness/engine-light.mjs`: a light copy of a real project on Windows, and the editor opening it.
