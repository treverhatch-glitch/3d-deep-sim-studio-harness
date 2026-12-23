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
- Then each take is filmed: ten seconds of the same seed, played by the policy, and the game as it is today beside them. The console plays
  them in step, with one bar for the moment. See "Seconds, not minutes" below. A project with no `StudioClip.cs` (made before 5.1) is built
  and photographed as before. Without Unity's build module the takes are there with no clip, and the reason is shown.
- **Pick** lands the winner through every gate of the land script. Only when it has landed are the other takes taken away, folders and
  branches; a winner that a gate refuses leaves every take where it was, and `show` says what refused it. Only a person can pick or
  drop. `--no-land` keeps the winner's branch, lands nothing and takes nothing away.
- A take marked green was judged by the rules that are committed, not by rules it changed: one that changes what judges it says so.

Three takes cost three sessions, and a set has a limit: `--max-usd` (5 dollars a take when you do not say). When its sessions
together reach it, all of them are ended; what they had made by then can still be picked. The daily token cap and the spend budgets are asked before they start, and
stopping the studio ends them within ten seconds. If the runner itself is killed, the next `takes` command ends the sessions it left. A session ends after 90 minutes. What each cost is in the studio's record.

## Seconds, not minutes

The editor builds one player of a game (a development player) and it is kept in `.studio/dev-player/`. What a take changes most is laid beside
that player, and Unity is not started:

- numbers, colours and levels: the files in `Assets/Game/Resources`, read from the take's folder;
- rules: `Assets/Sim`, compiled by .NET in a second or two into the player's own `Sim.dll`.

A change to anything else (the view, a model, a package) builds a new player first. By hand:
`node harness/engines/unity/dev-player.mjs clip engine/<name> <folder> --seed 7`. In CI, on a machine with no graphics card, a changed rule was a
new ten-second clip after 10 to 13 seconds (`node scripts/clip-smoke.mjs`).
