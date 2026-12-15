# Roles, skill packs and the role config (W2)

## Five canonical roles

| Role | Card | Does |
|------|------|------|
| producer | `studio/roles/producer.md` | owns the plan and the board; decisions, not code |
| director | `studio/roles/director.md` | guards the Game Bible; says whether work is on course |
| builder | `studio/roles/builder.md` | turns one task into a small, deterministic change |
| verifier | `studio/roles/verifier.md` | reviews, playtests, fun checks; reports, never fixes |
| dispatcher | `studio/roles/dispatcher.md` | the scheduled role (`dispatcher.name` in studio/game.json, docs/HEARTBEAT.md): the Line Producer's passes and `npm run dispatch` |

Every card keeps the never-do rules: protected files, no keys or tokens, lane discipline, no `--no-verify`, no weakened tests.

## Skill packs (`studio/roles/packs/<pack>.md`)

planning, art, assets-3d, audio, balancing, narrative, engine, playtest, review, research. A session loads a pack only
when its task calls for it: by the role alias, by the task's track (`engine:<x>` loads engine, `asset` loads
assets-3d), by its type (review, playtest, balance, study/research) or by its lane paths (`harness/role-packs.mjs`
PACK_RULES). The task brief carries the steps of the task type's skill (`studio/skills/`); the skills index
(`studio/skills/README.md`) is read on demand.

## Legacy names: deprecated aliases for one release

| Legacy name | Canonical role | Packs |
|---|---|---|
| line-producer | dispatcher | |
| planner | producer | planning |
| human | producer | |
| art-director | director | art |
| art, artist | builder | art |
| asset-3d | builder | assets-3d |
| balancer, designer-calibrator | builder | balancing |
| composer, sound-designer | builder | audio |
| narrator | builder | narrative |
| engine-porter | builder | engine |
| reference-scout, rnd | builder | research |
| fun-tester, playtester, qa-playtester | verifier | playtest |
| reviewer | verifier | review |

The alias resolves only where the prompt is built (`harness/role-assembly.mjs`): boards, locks, events, hiring limits,
model tiers and `--role <legacy name>` keep the legacy name. A start under a legacy name writes one `role.alias_used`
note (stderr and an event) naming the canonical role and packs. The legacy files stay; the old text of producer,
director and builder is in `studio/roles/legacy/`.

## The measured cut, and the shadow A/B

The harness measures no tokens, so the cut is in characters: `controllableChars({ role, brief, task })` (the role
files a session is told to read at the start, with its packs; the task's brief `.studio/briefs/<ID>.md`; the task
text). Legacy assembly: the role file of the legacy name plus the skills index the generic launch prompt names, and
today's brief. Compact assembly: the canonical card and its packs, and the compact brief (the canonical card's "Who
you are", at most one closely related lesson, the skill's first steps with a pointer to the rest, practices to 700
characters). Measured by the W2 unit on one task per legacy role: 299,175 characters down to 98,325, a 67% cut. Most
of it is the skills index (about 8,700 characters) no longer read up front. The director falls short (38%: its launch
prompt names `studio/skills/direction.md` in both arms); the producer is at 51%.

One session start in three (a hash of the task id, as harness/routing.mjs holdoutDraw) gets the legacy assembly. Every
start writes a `prompt_arms` row to the stats logbook: `{ agent, task, role, canonical, packs, arm, chars_role,
chars_brief, chars_task }`, beside the session's `sessions` and `job_records` rows.

## Config (studio/game.json)

- `"roles": { "compact": false }`: every start as before (the legacy files, today's brief, no alias note).
- `"roles": { "shadow": false }`: no shadow arm; every start is compact.
- `"dispatcher": { "authority": false }`: `npm run dispatch` does nothing. `requeueAfterMin` (120): how old an
  escalated, unanswered Producer ask is before it is requeued once.
- A key starting with `_` (any depth, for example `_patch_notes`) is a comment. An unknown key warns in
  `npm run preflight` ("this will be an error in the next release"); `"config": { "strict": true }` makes it an error.
  `node harness/game-config-check.mjs` runs the check alone.

## Dispatcher authority (`npm run dispatch`, harness/dispatcher-authority.mjs)

- A backlog task whose newest hand-back facts say 0 changed files and whose done-condition passes on main is closed:
  `task.closed.noop`, and a job record with `verified_outcome: 'noop'`, `files_changed: 0`.
- A proposal (studio/proposed.json) that splits its parent task's lane folder, inside that lane and touching no
  protected file, is promoted (`proposal.accepted`). One touching a protected file stays with the owner or stand-in.
- An unanswered Producer ask, already escalated and older than `requeueAfterMin`, is requeued to the Producer once with
  its age (`ask.requeued`). An ask about permissions, protected files or spending is never touched.
