# Roles

Five canonical roles. Specialist know-how is in skill packs (`packs/<pack>.md`), loaded only when a task calls for one
(its role alias, its track or its lane paths: `harness/role-packs.mjs`). See docs/ROLES.md.

| Role | File | One-line description |
|------|------|----------------------|
| Producer | producer.md | Owns the plan and the board; decisions, not code |
| Director | director.md | Guards the Game Bible; says whether work is on course |
| Builder | builder.md | Turns a task into a small, deterministic change |
| Verifier | verifier.md | Reviews, playtests and fun checks; reports, never fixes |
| Dispatcher | dispatcher.md | The scheduled role: launches, routes, unblocks, `npm run dispatch` |

The legacy role names (line-producer.md, engine-porter.md, reviewer.md, sound-designer.md, …) are deprecated aliases
for one release: each resolves to a canonical role and packs. Their files stay as they were, and the old text of the
three canonical names is in `legacy/`, because one session start in three reads them (the shadow arm of the A/B).

Agents should read the role card their launch prompt names before acting in that role.
