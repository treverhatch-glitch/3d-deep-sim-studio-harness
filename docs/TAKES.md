# Takes

One wish, several versions of it at once, and you pick.

```
npm run takes -- start "the moth can dash through a gap" --by Hatch          three takes, or --count 2 to 5
npm run takes -- show TK-1                                                   or the Takes view of npm run console
npm run takes -- pick TK-1 b --by Hatch
```

- Each take is a session of its own, in a worktree of the game's repository, off the same commit. They work at the same time.
  Each gets a different direction (the plainest, the most memorable, the most choice), or yours with `--direction "…"`.
- When a session ends, its work is committed and its rules are played with .NET: the recorded games are made again, the
  start-to-win player plays, and nobody plays for a while. A take whose rules are red stays, marked red.
- Then each take is built and photographed: the same seed, the same shot list, so a difference between two pictures is a
  difference between two takes. That needs Unity with its Windows build module and a graphics card. Without them the takes are
  there with no pictures, and the reason is shown.
- **Pick** lands the winner through every gate of the land script and removes the other takes, folders and branches. Only a
  person can pick or drop. `--no-land` keeps the winner's branch and lands nothing.
- A winner that a gate refuses is not lost: its branch stays, and `show` says what refused it.

Three takes cost three sessions, and a set has a limit: `--max-usd` (5 dollars a take when you do not say). When its sessions
together reach it, all of them are ended; what they had made by then can still be picked. The daily token cap and the spend budgets are asked before they start, and stopping the
studio ends them within ten seconds. A session ends after 90 minutes. What each cost is in the studio's record.
