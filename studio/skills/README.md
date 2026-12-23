# Skills: how each kind of work is finished

`npm run task -- done <ID> --agent <you> --check` checks the last part of each of these by script (`harness/done-check.mjs`); `task start` prints the one that fits.
The kind comes from `task add --type`, else from the first word of the title, else from the role.

| Kind | Skill | Titles |
| --- | --- | --- |
| change, chore | builder.md | anything else; `Chore:`, `Build:`, `CI:` |
| bug | bug.md | `Bug:`, `Fix:` |
| system | system.md | `System:` |
| balance | balance.md | `Balance:` |
| playtest, fun | playtest.md | `Playtest:`, `Fun:` |
| study, research | study.md, research.md | `Study:`, `Research:` |
| review | review.md | `Review:` |
| direction | direction.md | `Director review:` |
| art | art.md | `Art:` |
| docs | docs.md | `Docs:` |

The wrong kind? Say so in a note and pause; a planner sets it. Don't change a title to get past a check.
