# The Director Console

```
npm run console -- --by Hatch        then open the address it prints
```

One page for the person who directs the studio. It reads the studio's own records each time it looks, and every button runs
the command that has always been there for it, so its rules hold and the record says who decided.

| View | What it shows | What you can do |
|---|---|---|
| New | one sentence and chips for genre, feel, place, look and camera; what they become; four stages | keep a direction, say yes to a stage, open the game |
| Decide | questions, assets with their picture or sound, work held back from landing, work finished past a check, takes that are ready | Approve, Request change, Reject; answer in words |
| Takes | one wish made several ways, the same ten seconds of each playing side by side beside the game as it is today, its rules, size and cost | start a set, pick one, drop all ([TAKES.md](TAKES.md)) |
| Floor | sessions at work, what landed today, builds kept, the last run of each pipeline and what stopped it | |
| Look | each shot of the newest tour against the approved picture | drag from before to after |
| Tune | the running game's numbers as sliders | move them, keep them as a branch with a diff ([TUNING.md](TUNING.md)) |
| Cost | dollars for each of seven days, tokens and dollars by model and by task, budgets | |

- **Request change** sends your words to the role that made it, as a task. **Reject** on an asset ends it: no new round.
- What needs your key or signature (protected files, the Bible) is shown with its command and has no button.
- A source that cannot be read is named at the bottom of the page.

## A new game

Write one sentence. A chip you leave alone is taken from its words; the sheet beside it shows what the game would be. **Keep this
direction** writes `studio/direction.json`. No model reads it: the chips move numbers and colours of a genre kit
(`harness/directions.json`, and `kit.json` of the kit), so the same direction is the same game, and it stands in under a minute.

| Stage | It asks | Your yes opens |
|---|---|---|
| Concept | Is this the game to make? | the first playable (made at once), takes, paid concept pictures |
| Look | Does it look right? | paid models, sprites and sounds |
| Sound | Does it sound right? | paid music |
| Playable | Is it worth building on? | the crew: sessions that build by themselves |

- The policy that wins plays eight seeds, and the game's own, before you see the game. While it loses one, the kit's numbers are eased a
  step, and the page says so. A direction that stays unwinnable is an error, not a game.
- The direction also fills the Style DNA ([STYLE-DNA.md](STYLE-DNA.md)), and with it every picture, model and sound prompt, unless you wrote
  one yourself, and it is told to every take.
- Another direction takes back every yes. So does a Style DNA that changed, for Look and what follows.
- Long work runs beside the page as a job: it says how far it is, **Stop** ends it with every program it started, and it goes on when the
  page is closed. A studio with no `studio/direction.json` has no stages, and nothing waits for one.

## What a button costs

A button that spends says what it will cost first. Takes: the middle one of the last sessions here, or a guess that says so, with a limit
beside it that you can change; at the limit every session is ended. Pictures, models and music: the price you wrote down for the service
(`usdPerCall` in `studio/vault.json`, `perImage` in `studio/prices.json`). With no price written down the button refuses. Takes also shows what
one kept take has cost so far, with those you dropped counted in.

## Who can reach it

It listens on 127.0.0.1 only. The printed address carries a key made at each start; without it the page shows nothing and
does nothing. Requests that come from another site's page, or under another name for this machine, are refused. It does not
start in an agent's session or under an agent's name.

To see it from a phone, use a remote desktop. There is no setting that opens it to the network.
