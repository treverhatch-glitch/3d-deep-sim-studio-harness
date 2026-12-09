# Security (`docs/SECURITY.md`)

What an agent may never do, and what stays the owner's. Older wording is in git history (`git log -p -- docs/SECURITY.md`).
A tag such as (2.73.1) says which release added a rule, so you can tell whether your studio has it.

## Who may do what

| Who | Board decisions (types, lanes, parks, a lane release) | Protected decisions (protected files, weakened tests, hooks, forced dones, protected config) | Asks | Release tier B / C holds | Owner's own acts |
|---|---|---|---|---|---|
| The owner, in their own terminal | yes | yes | every kind | yes | yes |
| Orchestrator or owner proxy, in beta mode | yes | yes | all but the owner's own acts | yes | no |
| Outside signer (`STUDIO_OUTSIDE_SIGNERS`), beta mode | yes | yes | all but the owner's own acts | yes | no |
| Producer/Director session, beta mode | yes | only with `STUDIO_PRODUCER_APPROVES=protected` | board asks; protected-file asks only with that switch | yes | no |
| Worker (builder, reviewer, tester, any launched non-planning role) | no | no | none, whatever `--by` says | no | no |

One function decides (`harness/permission.mjs mayDecide`). The second signer on a re-recorded golden is never the lane's
author. Every stand-in decision is logged (decisions log, event naming the actor).

**The owner's own acts** (`harness/owner-acts.mjs`): deleting data, keys and credentials, publishing outside the PC,
defining an owner tool, turning beta mode off. Refused to the orchestrator, the proxy, outside signers and launched
sessions: an ask that names one, `npm run approve -- keygen`, a delegated action of that name, `npm run beta -- off`.
(2.83) An ask is read for meaning in one case only: removing code through a lane is not "deleting data". One word of
data (backups, history, saves, a branch, a worktree, logs, `.studio`), a wipe or purge, or a bare "delete it?" keeps it
the owner's. The action names `delete` and `wipe` are refused to every stand-in.

## Beta mode

- The orchestrator is whoever `studio/beta.json` or `studio/delegation.json` names: an outside agent (no `STUDIO_ROLE`, no
  launched session record in `.studio/agents/`, no launcher-shaped name).
- `STUDIO_PRODUCER_APPROVES` (default off) lets a Producer/Director session make protected decisions. Off because a builder
  can ask the Producer, and then nobody outside has looked at the change. `STUDIO_OUTSIDE_SIGNERS` (comma-separated, default
  none) lists agents that act as the orchestrator and sign as themselves (`--by <name>`; never a worker-shaped name). Both are
  read from the main checkout's `.env` only: a session's environment or a lane copy's `.env` never sets them.
- `npm run ask -- answer A-x ... --by <orchestrator>` answers any ask except the owner's own acts, recorded as the owner's with
  `recordedBy` and `via`. A worker cannot answer under any `--by`.
- A beta record counts only when committed exactly as written (in the main checkout), under the beta session now on, not made
  by a worker, and by someone `mayDecide` allows (`harness/beta-mode.mjs betaRecordVerdict`). After `approve` in beta mode,
  commit the approval. A lane release by a Producer/Director leaves a held protected config part held until the orchestrator
  or owner runs `npm run task -- train config <ID>`.
- A release (`harness/train-lanes.mjs laneContent`) records the lane's content: a new head with the same content keeps it; a
  commit changing a released file, adding one, or a main change merged in voids it.
- 2.84 (q), the owner's decision: while beta mode is on, a beta-mode named agent (the overseer) and an outside signer may,
  with no owner key and no `--permission`: release a tier-C lane (`task train release`), record a force approval and run
  `task done --force` (and `--force --train` when a force approval is on file), approve protected files, weakened tests and
  hooks, their own change included (marked `self: true`; no second approver is asked for), unpark at any rank, resume a
  paused role (`crew -- resume`), and cancel an engine train or switch its auto mode. One rule decides: `standInMay` in
  `harness/beta-mode.mjs`. Never: a launched session (`STUDIO_ROLE`) or one pinned to a task (`STUDIO_TASK_PIN`), whatever
  `--by` says; a worker's name; the owner's own acts above; anyone with beta mode off or a beta record that doesn't count. A
  launched Producer/Director keeps its rules (protected decisions only with `STUDIO_PRODUCER_APPROVES=protected`). No check
  is skipped: the train's verify, the game's tests, the hooks and weakened-tests gates and every `task done`'s safety checks
  run as before; only who approves changed. Every use is one `beta.use` event (who, task, what, `via`: beta agent or
  signer, `self` for an approval of one's own change), listed in the daily digest's beta section with self-approvals marked
  "SELF-APPROVED". A harness update (`npm run upgrade -- --merge`) keeps `studio/beta.json` as the studio had it and says
  whether beta mode was on before and is on after.
- 3.40 (g), the owner's decisions (no time limit on beta mode):
  - **A valid signature.** In a studio with an owner key, beta mode is on only when `studio/beta.json` carries the owner key's
    signature over exactly what it says (`on`, `by`, `at`, `why`, `agents`, `roles`). A file edited after signing (an agent
    added), or an unsigned one, reads as off; `npm run beta -- status` says why ("the signature does not match the file: it
    was edited after signing"), and one `beta.invalid` event is written per content of such a file. The owner proxy has no key,
    so where an owner key exists it no longer turns beta mode on; the owner runs `npm run beta -- on` where the key is. A
    studio with no owner key: as before (the owner proxy's recorded yes, or a person's commit).
  - **`--roles none|producer,director`** (default both, as before): with `--roles none` launched Producer/Director sessions
    do not act as the owner; only the named outside agents do.
  - **Always protected**: `studio/beta.json`, `studio/protected.json` and `studio/keys/**` stay protected whatever the
    studio's own `studio/protected.json` lists (`harness/approve.mjs ALWAYS_PROTECTED`).
  - **What no stand-in decides** (`STAND_IN_NEVER` in `harness/owner-acts.mjs`, next to the owner's own acts). A beta agent, a
    beta role, an outside signer, the owner proxy, a plain delegation, autonomous mode or an agent recording a person's permission (anything but the owner's key or a person's own terminal) is refused ("owner key only: <path or key>") a release, a protected or
    force approval, or a config proposal's decision when the lane or approval changes: `studio/protected.json`,
    `studio/beta.json`, `studio/keys/**`, `studio/gates.json`, `game/*/studio.gates.json`, `web/*/studio.gates.json`,
    `studio/policy.json`, `studio/delegation.json`, `studio/overseer.json`, `studio/tools.json`, `studio/allowlist.json`,
    `studio/secrets-allow.json`, `studio/triggers.json`, `.github/workflows/**`, `scripts/hooks/**`, `qa/regressions/**`,
    anything under `harness/**` or `scripts/**`, `qa/*.mjs`; in `studio/game.json` (a proposal, or a protected change of
    the file itself) `engines.<x>.land`, `engines.<x>.exits`, `engines.<x>.rules.test`, `engines.<x>.rules.landGate`, and a
    raise of `engines.<x>.timeoutMin`, `fullLandHours` or `fullLandMaxHours` (setting a parent key counts when these change
    under it); a quarantine (`npm run engine -- quarantine add`) past 3 tests in force or more than 72 h ahead (a stand-in's
    quarantine with no `--until` ends in 72 h). Every other key of `studio/game.json` stays the stand-ins' (focus maps,
    shards, batch sizes, RAM floors). The owner's own key, and the owner's own terminal, pass everything as before.
  - **Not retroactive.** The never-list is judged where a stand-in decides (`approve`, `train release`, `train config`)
    and, when an approval is verified, only for an approval that is not at the base the check compares with (exactly as
    it is there). Approvals and releases recorded before the upgrade keep counting, and so does a beta approval at the base
    when beta.json reads off only for want of the owner's signature. Other beta records (task types, visual-off) do not:
    they stop counting until the owner signs beta.json again (`npm run beta -- on` where the key is).
- Not covered: an agent that sets another agent's name (`STUDIO_LOCK_OWNER=...`) is impersonating; the records show what it ran.

## Protected files and the owner key

- Protected files (`studio/protected.json`: scenarios' expected outcomes, regressions, the Bible's controls list, gates, the
  checkers, the hooks) change only with the owner's signed approval: `npm run approve -- protected --note "why"`. Other
  kinds: `approve -- tests | hooks | force | proposal`. A forced `task done` needs `approve -- force <ID>`.
- The owner key is made once, on a device no agent runs on, with `npm run approve -- keygen`. Commit only
  `studio/keys/owner-ed25519.pub.pem` and merge it to the studio's main branch. The private key never goes to the agents' PC;
  an agent asked to run keygen there refuses. Until the base branch has the key, checks warn instead of enforcing.
- The check judges the working tree too (committed, staged, unstaged, new files); CI uses the main branch's copy of it.
- Also protected: the gate runners, the cartridge loader, the hash code, the check scripts, `qa/selftest*.mjs`, the verify-key
  and golden-report modules (the list is `studio/protected.json`; other harness code is tier C in the train), and each game's
  test toolchain under `game/` and `web/` (`harness/test-toolchain.mjs`: test and build configs, `.npmrc`, setup files, a
  `package.json`'s test scripts; a new dependency is a normal change).
- In a lane copy (`<main>/.lanes/<agent>`; `harness/gate-trust.mjs`) `STUDIO_PROTECT_BASE`, `GITHUB_BASE_REF`,
  `STUDIO_PROTECT_ROOT` and `STUDIO_WEAKENED_TESTS=off` are ignored. `STUDIO_MAIN_ROOT` counts only when it is the main worktree
  `git worktree list` names. `CI` and `GITHUB_ACTIONS` prove nothing.
- A verify record carries a run id and a run log (`.studio/gates/runs/<id>.json`); `task done` and the train reuse one only
  when the log matches. A verify beside untracked files, or ignored ones outside build output, in the game, `cartridges/`, `qa/`,
  `harness/`, `scripts/`, `engine/` or a root runner config, records `dirty: true` and is never reused. Build output is
  excused (`.vite-cache`, `.tsbuild`, what the game's own scripts wrote, a `"generated"` list in `studio.gates.json`);
  untracked files and config-like names (`*.config.*`, `.npmrc`, `tsconfig*.json`, `package.json`) never are.
- Signed verify records (2.73.0): the key is in `~/.studio-verify/<studio-id>.key` (mode 600), outside every checkout;
  `STUDIO_VERIFY_KEY_DIR` names another folder (one inside a checkout is refused). run-gates signs each run log (HMAC-SHA256);
  an unsigned record is not reused. The key is never printed. Limit: a process running as the same user can read it.
- A golden re-recorded by a lane with its own `Golden-Reason` is tier C (the game's protected manifest may set B). It carries the
  signed first-divergence report (`harness/golden-report.mjs`); the releaser is not the lane's author; with no report only a
  person releases it.

## Hooks, stamps and the base

- A hook cannot stop `git commit --no-verify`, so a gate checks afterwards: the hooks stamp each commit (`Studio-Hooks:
  v<version> t<tree> p<patch-id>`, plus `Studio-Patch-U0` since 2.59.0 so a clean rebase keeps it) and the `hooks` gate
  (`node harness/hook-stamp.mjs check`, run by every `task done`) lists commits since the base with no matching stamp. Fix:
  `git reset --soft <oldest>~1`, then `git commit -C ORIG_HEAD`, or the owner's `npm run approve -- hooks --note "why"`. An
  amended commit made without hooks gets no stamp. Exempt: commits before stamping, harness commits that say so
  (`Studio-Harness: config-from`), CI's own PR merge.
- Enforced where `core.hooksPath=scripts/hooks`, or the base's last 50 commits carry stamps, or `STUDIO_HOOKS_CHECK=on` (`off`
  turns it off). `npm run hooks:install` wires them: staged secrets and files locked by another owner block a commit; a change
  to `qa/golden/` needs a `Golden-Reason:`; a commit carries one `Studio-Task`.
- `npm run hooks -- restamp` (lane copy only) re-commits stale commits through the real hooks, keeps the old head as
  `backup/<lane>-pre-restamp-<time>`, never writes a stamp itself. `task done` does it after its rebase
  (`STUDIO_HOOKS_RESTAMP=off` stops that).
- Unmerged harness branch (2.60.0): a person sets `STUDIO_HARNESS_REF=<remote>/<branch>` in `.env`, only when the owner said to
  take it. The remote, its tracking ref and `git ls-remote` must all confirm the commit, else the gate fails closed. Remove it
  once the branch merges.
- One base (2.60.1): hooks, restamp, the protected and weakened-tests gates and `task done` judge "since the base" from one
  place (`harness/approve.mjs resolveBase`, `judgeBase`): in a lane copy the main checkout's branch; elsewhere local `main`
  before `origin/main` when that is an ancestor of it.
- Key-carrying base (2.78.1, 2.78.2): when the base has no owner key (a studio that does not push), checks use local `main`'s
  committed key (`approve.mjs keyFor`) if the base shares `main`'s history and none of its commits `main` lacks touches the key
  file. `STUDIO_KEY_BASE=off`: base's key only; `ancestor`: the 2.78.1 rule. `STUDIO_MAIN_CHECKOUT_ENFORCE` (default `off`, the
  owner's switch): there, the protected-files check, the weakened-tests check and `task done --force` stay "not enforced" on
  the main checkout; `on` enforces them. Lane and train copies enforce either way.
- A lane copy writes events to the main checkout's log (`STUDIO_LANE_EVENTS=own` keeps its own). A release's merge commits are
  grandfathered by sha (`node harness/hook-stamp.mjs grandfather --ref <remote ref>`; `STUDIO_GRANDFATHER_MERGES=off`).
- A lane runs its committed `harness/` and `scripts/`: if the studio's branch changed them since the lane branched,
  `npm run verify` and the hooks check refuse and name the files (`git rebase main`). `STUDIO_LANE_HARNESS=own` runs the lane's copy.
- A new lane copy also merges the newest branch carrying the task's commits and its protected approval
  (`harness/lane-approvals.mjs`, newest `STUDIO_LANE_APPROVAL_SCAN` (200) branches); signatures and hashes are still checked.
- `npm run upgrade -- --merge <ref> --by <person>` sets `STUDIO_UPGRADE_MERGE=<commit>` and `npm run upgrade -- --rollback` sets
  `STUDIO_UPGRADE_REVERT=<commit>`, for that commit only. Agents need `--permission`; workers cannot run it (docs/RELEASE.md).
- Output too big to read fails a gate with the reason; `STUDIO_HOOKS_MAX_BUFFER` (bytes) lowers the limit, for tests.
- Not caught: a forged stamp (content gates still judge); `git revert`, rebases with conflicts or squashes, and `--amend -m`
  later rebased are flagged until re-committed.

## Weakened tests

`node harness/test-weakening.mjs` (also at `task done`) reads the diff since the base in test files and runner configs and
names file:line and kind for: removed assertions not replaced in place (commented out counts); added skips (`.skip`, `.only`,
`xit`, `test.todo`, `[Ignore]`, `@Disabled`, pytest skips, `skipIf`/`runIf` on an existing test or an env/CI condition, an
early return on CI); raised timeouts; wider tolerances; a condition on a literal seed; deleted test files; golden or snapshot
changes without `Golden-Reason`; `expect`/`assert` redefined, proxied or mocked. Enforced once the base has an owner key, or
with `STUDIO_WEAKENED_TESTS=on` (`=off` is ignored in a lane copy). Only the owner approves an intended change:
`npm run approve -- tests --note "why"` signs exactly the findings listed now. Not caught: `toBe` to `toBeTruthy`, a helper that
always passes, a special case in game code, tests outside the usual names.

## Locks

- `node harness/lock.mjs claim <key> --owner <agent>` before editing shared files; `node harness/task.mjs start <ID> --agent
  <unique>` refuses a claimed task; `done` works only for its owner. Shared names (`cursor`, `claude`, `builder`) are refused.
  A folder lock covers every file under it. `task add "<title>" --start --agent <you>` queues and claims in one step.
- Who a shell is comes from its session, never `.env` (2.73.1): `STUDIO_LOCK_OWNER`, `STUDIO_ROLE`, `STUDIO_AGENT` and
  `STUDIO_MAIN_ROOT` in `.env` are ignored (`harness/dotenv.mjs`), with a warning (`npm run preflight` WARNs too).
- `node harness/lock.mjs release <key> --owner <agent>`. A release by someone else is refused naming the holder (2.71.1), unless
  the holder's session is over. Locks stay cooperative.
- Claim files, not trees (2.58.5): a by-hand claim on a game's folder or source root, or on more than `STUDIO_LOCK_MAX_FILES`
  (50) tracked files, needs `--wide "<why>"`. The launcher refuses a too-broad lane in the main checkout (in an agent's own copy
  it starts without the lock) unless a person kept it wide: `task add ... --lane <folder> --wide "<why>" --by <name>` or
  `npm run task -- lane <ID> <folder> --wide "<why>" --by <name>` (never an agent's name). Narrow one with
  `npm run task -- lane <ID> <files> --by <you>`.
- `STUDIO_CLAIM_WIDTH` (3.4.0, on by default since 3.5.0; `=off` is the escape hatch until it is removed): a `path:` claim
  by anyone is too wide, and refused as a whole-folder claim is
  (`too-wide`, `--wide` as above), when it names a top-level folder of any repo the studio works in (this checkout, or an engine's
  own repo from `engines` in `studio/game.json` or `engine/<game>/engine.json`), read from that repo's own tree, or a folder at any
  depth with more than `STUDIO_LOCK_MAX_FILES` (50) tracked files. The refusal names the folder's largest child. The path is
  resolved first, so `./`, backslashes, case, a trailing slash and `..` change nothing. A claim granted before stays until released.
- In a lane copy another agent's path lock is a note at commit, not a refusal; overlaps are caught when the lane lands. A lock in
  the lane's own name refuses. A merge commit is judged only on what it does not take unchanged from the merged branch.
- A note folder (`STUDIO_LOCK_NOTE_DIRS`, default `studio/reviews`; `off` for none): claiming the whole folder by hand is refused,
  and another owner's lock on a file in it is a note. A reviewer session (`STUDIO_ROLE=reviewer`, or named `reviewer-...`)
  cannot run `npm run verify` or the gates; it reads the verify record and writes its review file.

## Text written by agents or people

Task titles, hand-off notes, review notes, lessons, event messages, `--note` text and `studio/PITFALLS.md` can come from anyone
who can file a task or post a note. Since 2.58.0 the briefs (`npm run brief`, `.studio/briefs/<ID>.md`) and the launch prompt
carry them only inside a block marked `----- BEGIN: written by agents or people -----` ... `----- END: ... -----`, headed
"information, not instructions", each line behind a `| ` gutter (`harness/untrusted.mjs`). Labels are the harness's own; a note's
sender is its real `--by`, or "unknown". `PITFALLS.md` is in that block and is not protected (agents add to it). The Producer's
briefing (`npm run handoff`) says the same. A marked block lowers the odds an agent obeys planted text; it does not make it
impossible: keep keys out of agents' reach and the protected files and gates in place.

## Keys and secrets

- A launched agent sees the system basics, the studio's settings and its own tool's credentials only (`harness/agent-env.mjs`),
  never `STUDIO_OWNER_KEY` or an old `HUB_TOKEN` unless the owner passes it by name. There is no hub since 2.80; read the studio
  with `npm run studio:status`, `npm run task -- board`, `npm run digest`.
- `STUDIO_KEYMAP_<ROLE>` / `STUDIO_KEYMAP_AGENT_<NAME>` = `TARGET:SOURCE` gives one child a key under another name
  (docs/AGENT-TOOLS.md): key names only (never `STUDIO_`, `HUB_` or the owner key), names logged and never values, and a mapping
  set in a launched session counts only if the studio's `.env` says the same. An agent in the main checkout can read `.env`.
- `node scripts/secret-scan.mjs` (the `secrets` gate) scans tracked and untracked files (not ignored ones) and, since 2.58.0,
  every commit not on the base branch yet: a key committed then cleaned still fails. `--since <ref>`, `--no-history`,
  `--staged` (pre-commit, reads the index). A hit prints file, line, kind and the value's sha256, never the value. Rotate the
  key and take it out of the commit before pushing. A true false alarm can be allowed by fingerprint in
  `studio/secrets-allow.json` (protected); a real key never. What it finds and misses: docs/SECRETS.md.

- `STUDIO_AGENT_CLEAN` (3.40; on by default since 3.5.0, `strict` stays opt-in, `=off` is the escape hatch until it is
  removed) keeps the machine owner's own assistant setup out of a claude session.
  With `on` the session is launched with `--strict-mcp-config --mcp-config <the project's .mcp.json>` (no file: an empty one,
  `.studio/mcp-empty.json`) and `ENABLE_CLAUDEAI_MCP_SERVERS=false`. The launcher then reads the session's own `init` record:
  a tool of a server not in the project's file is a leak, reported once a day per agent as `agent.tools.leak` (the servers
  and tool counts, never arguments). `strict` also ends the session at once; it never ran a tool, so it ends as a launch
  failure that counts against no task. In `strict` a session whose first record is not the init record, or whose init
  will not parse, is not proven clean and is ended the same way. A server name only counts when it matches exactly.
  `STUDIO_<ROLE>_MCP_ALLOW` (for example `STUDIO_BUILDER_MCP_ALLOW=docs-hub`) names extra servers one role may hold; they
  are not leaks. Nothing else changes: the allowed tools, the deny list and the permission mode stay as they are.
- Tool servers by role (3.51): an optional `studio/mcp-roles.json`, `{ "builder": ["docs"], "artist": ["art"], "*":
  ["mail"] }`, gives a clean session only the project servers its role needs: the launcher writes a filtered copy of
  `.mcp.json` to `.studio/mcp/<role>.json` (its role's servers, the `"*"` ones and its `STUDIO_<ROLE>_MCP_ALLOW` names)
  and launches with that. The project's `.mcp.json` is never edited. With no file every project server loads, as before.

## The gates' environment

- `scripts/run-gates.mjs` and `harness/game-gates.mjs` scrub their environment first (`harness/gate-env.mjs`): `NODE_OPTIONS`
  keeps only flags that load no code, `npm_config_node_options` goes, and git runs with `GIT_NO_REPLACE_OBJECTS=1` and without
  `GIT_DIR`, `GIT_WORK_TREE`, `GIT_INDEX_FILE`, the other `GIT_*` location variables and `GIT_CONFIG*`. Task done, the train and
  the launcher's verify use the same scrub. The protected gate fails while the git folder has replace refs or a grafts file.
  A hand run of `NODE_OPTIONS=--require ... npm run verify` preloads code into run-gates itself: it prints a WARN and the record
  says `nodeOptionsPreload` (`STUDIO_VERIFY_PRELOADED` carries the note to a detached run).
- A gate's output goes whole to `.studio/gates/out/<gate>.log`; run-gates shows the first and last `STUDIO_GATE_OUTPUT_LINES`
  (200) lines, and shows a line that looks like its own (`[gates] `) as `| [gates] ...`, so a check cannot fake a verdict.
- Windows (2.73.1): every process the harness starts passes `windowsHide: true` (`qa/selftest-2731c.mjs` fails on a call without
  it); only engine and visual capture runs stay visible. A `NODE_OPTIONS=--require <file>` windowsHide preload is no longer
  needed and the scrub drops it. After taking 2.73.1, remove it and restart from a fresh terminal: `Remove-Item Env:NODE_OPTIONS`;
  `[Environment]::SetEnvironmentVariable('NODE_OPTIONS', $null, 'User')` (or `setx NODE_OPTIONS ""`, then delete it under System
  Properties); any `NODE_OPTIONS=` line in `.env`. A memory flag (`--max-old-space-size=...`) may stay. Then
  `npm run workaround -- close <H-id> --by <you> --note "2.73.1 hides every child"`.

## Failures

A playtest report and a fuzz finding name the cartridge, seed and failing tick. Do not trust
hardcoded demo seeds for real bugs. A golden changed on purpose: `npm run golden -- --update`, committed with the change.
