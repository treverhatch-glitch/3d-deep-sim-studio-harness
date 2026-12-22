# Token savers (2.30g)

Six changes that cut what agents re-read, plus a Godot unit gate. None of them caps anyone's use.

## 1. Cache-friendly prompt order
The launcher builds every kickoff in two parts, split by `<!-- stable-prefix-end -->`:
- **Stable** (first): the role kickoff, the rules, the map tip, the skills line and the game's pitfalls. It names the agent and model only as `$STUDIO_LOCK_OWNER` and `$STUDIO_AGENT_MODEL` (the launcher sets both), so every session of a role starts with the same bytes and Claude reads them from the prompt cache.
- **Volatile** (last, under "## This session"): the agent's name and model, the task, the lane, the repo copy, the refresh rule, how long the last verify took, and any note.

The Director and Producer ask Claude Code for the 1-hour cache (`ENABLE_PROMPT_CACHING_1H=1`, `CLAUDE_CODE_PROMPT_CACHE_TTL=1h`; Claude Code 2.1.108 or later, older versions ignore it). `STUDIO_LONG_CACHE=off` turns it off.

A launched session's SessionStart hook now prints one fixed line, because its old output (the current task, the queue) was added to the context before the kickoff and changed on every launch.

**Check it:** each launch writes the prefix hash to `.studio/prefix-ledger.jsonl`; a changed prefix for a role emits `prompt.prefix.changed`. `npm run prefix` prints each role's stability. Each `agent.session.end` now carries `cacheWrite`, `cacheHitRate` and `prefixHash` from Claude's own usage lines.

## 2. Old tool results in long sessions
The harness starts Claude only through the Claude Code CLI (`claude -p --output-format stream-json`); it never calls the Messages API itself. Anthropic's server-side context editing (clearing old tool results) is an API option, so the harness cannot switch it on. What it does instead:
- long command output is trimmed before the agent reads it (hook below), so old results are small to begin with;
- the session cap (2.29.2) still refreshes a session at 40 turns or 120k tokens and carries the work forward in a hand-back note.
Claude Code's own auto-compaction still applies inside a session.

## 3. Skills that load on demand
`.claude/skills/` holds `unity-prefab-scene-edit`, `unity-urp-2d-25d-3d`, `unity-utf-test`, `unity-asmdef-lane`, `web-build-deploy`, `playthrough`, `vfx` and `producer-playbook`. Claude Code shows only their names and one-line descriptions until a task needs one. The Producer's items 12 to 20 moved from its kickoff into `producer-playbook`, so its kickoff is shorter. Other tools are told to open a skill's SKILL.md when the task matches.

## 4. Claude Code hooks (`.claude/settings.json`)
- `trim-output.mjs` (PostToolUse, Bash and PowerShell): output over 120 lines or 12k characters is cut to the first and last failure lines (with one line of context), every compiler error and the last 40 lines. The full text is kept in `.studio/trimmed/`. `STUDIO_TRIM=off` or `STUDIO_TRIM_LINES=<n>`.
- `guard-paths.mjs` (PreToolUse, also for both shells): reads of `node_modules`, `build`, `dist`, `.godot`, `.import` and Unity's `Library` are denied, with `npm run map -- find <name>` as the alternative; a package's own source, `Library/PackageCache/<package>/...`, may be read. Running a build is not blocked. A command that names a file with keys (`.env`, the owner's and the studio's keys) is refused, however it is written: a second line, a subshell, `node -e`, `type`, `Get-Content` (`harness/shell-reads.mjs`). `STUDIO_GUARD_PATHS=off`.
- `stop-gate.mjs` (Stop): a launched agent can't end its turn while the files it changed fail `harness/stop-checks.mjs`: Unity YAML, guids and `.meta` files, C# syntax, purity of the C# and JavaScript sims, JavaScript syntax. They read text, take about a second, and also look at the agent's engine worktree. The gates run at hand-off, not here. It never runs in a person's session and never loops. `STUDIO_STOP_GATE=off`. A check that doesn't end within the hook's budget (`STUDIO_STOP_GATE_MS`, 8 s at most) is skipped and logged in `.studio/stop-gate-skips.jsonl`; `gates.strictStopGate: true` in `studio/game.json` holds the end instead.
- Every hook is started as a program with arguments, not through a shell, so they work on Windows with and without Git Bash.

## 5. Token norms per task type
A task type's normal token use and the sessions far above it (2.83: the separate `token-norms` command was cut): `npm run tokens` has the per-session numbers and `npm run score` the cost per landed task.

## 6. Verdict notes
A playtest verdict with words (`npm run verdict`) is also saved to `studio/memory/verdict-notes.jsonl`; `npm run verdict-note -- add --verdict ❌ --on T-12 --by <you> --comment "…"` adds one by hand. A task's brief shows up to 3 related notes under "Notes from the dev's verdicts (context, not rules)".

## 7. Godot unit gate (gdUnit4)
Opt-in per game in `studio/godot-unit.json` (pinned: gdUnit4 v6.2.2, Godot 4.7.2; `GODOT_BIN` overrides the binary). The `godot-unit` gate is a fast (lite) gate: it runs `addons/gdUnit4/runtest.sh` headless when a file under the project's `sim`, `scripts` or `test_gdunit` changed. Exit 0 passes; 100 (failures) and 105 (script error) block. The failing tests from the JUnit XML go into the task's brief and the HUD. It skips cleanly when a game hasn't opted in or has no Godot project. Builders who change sim rules add or update a test in the same task (`gdunit-run` skill).

## 8. Ceilings on the always-loaded text (`STUDIO_BRIEF_CEILINGS`, on by default since 3.5.0)
Every session of a role starts with the same text: `CLAUDE.md` and what it imports, `AGENTS.md` and `AGENTS.lite.md`, `studio/PITFALLS.md`, the role's file in `studio/roles/`, the launch prompt's fixed part, and the builder's generated brief. `studio/brief-ceilings.json` records words and bytes for each, and `node scripts/check-brief-ceilings.mjs` (also run by the docs gate) fails when one is over its ceiling or when an always-loaded file has no ceiling, so text moved into a new file is still caught. `--update` lowers ceilings to the current size. It never raises or adds one: that is a hand edit, and the check prints the change it refused. With the switch off the check prints one line and exits 0.

`STUDIO_BRIEF_CEILINGS=off` is the escape hatch until it is removed. With the switch on, a builder brief that `harness/role-brief.mjs` had to cut by dropping rule lines ends with a line saying how many were left out and where the full text is, and emits one `brief.over_ceiling` event (warn: role, words, ceiling, lines dropped) per role per day. The cut itself, and every launch, are unchanged.

## 9. Briefs, splits and the map

- **Map.** `npm run map -- find <name>` gives the file, line range and arguments in one call. It reads C# too: types, methods, properties,
  events and fields.
- **Evidence in the brief.** Some briefs carry an "Evidence" section with the lines themselves: the newest red, the functions the task names,
  signatures, callers and last verdicts. `brief.evidenceWords` (default 900; 0 for none, else 150 to 5000) caps it. `brief.evidenceShare`
  (default 0.5) is the share of tasks that get it.
- **Split by plan.** `npm run task -- split <ID> --plan <file.json>`. The plan file:

```json
{ "interface": "what the parts agree on: names, shapes, files",
  "parts": [{ "title": "", "scope": ["<glob>"], "after": [], "done": "what is seen or tested", "wiring": ["<shared file>: <what must change>"] }],
  "integrator": { "scope": ["<glob>"] } }
```

- **Refused** when a part has no title, scope or done; a scope leaves the parent's lane; parts wait for each other; two parts that can run
  together hold the same file; wiring is not covered by the integrator's scope; or there are more than `split.maxParts` (6) parts.
  `split.requireIntegrator` (`true`) also refuses a plan without the part that joins the others.
- **Plan check.** With `split.check` `"auto"` (default) a model reads the plan against the code first. With a real blocker no part is made.
  A second "fix" goes on, with its blockers on the integrator's checklist. `"off"` asks nothing.

## 10. Done reports and proof debt

A build task of size `done.reportFromSize` (default 3) or more closes with a done report. The harness records changed files and gates.
You give what is not done, not proven and risky:

```
node harness/done-report.mjs write <ID> [--not-done "…"] [--unproven "unity: …"] [--risk "…"]
node harness/done-report.mjs debt [--json]
node harness/done-report.mjs close <PD-id> --by <name> --reason "<why it counts as proven>"
```

At the close, unproven items and checks that did not run go to `studio/proof-debt.json`. A person closes them.
