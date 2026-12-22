# The Director Console

```
npm run console -- --by Hatch        then open the address it prints
```

One page for the person who directs the studio. It reads the studio's own records each time it looks, and every button runs
the command that has always been there for it, so its rules hold and the record says who decided.

| View | What it shows | What you can do |
|---|---|---|
| Decide | questions, assets with their picture or sound, work held back from landing, work finished past a check, takes that are ready | Approve, Request change, Reject; answer in words |
| Takes | one wish made several ways, the same shot of each side by side, its rules, size and cost | start a set, pick one, drop all ([TAKES.md](TAKES.md)) |
| Floor | sessions at work, what landed today, builds kept, the last run of each pipeline and what stopped it | |
| Look | each shot of the newest tour against the approved picture | drag from before to after |
| Tune | the running game's numbers as sliders | move them, keep them as a branch with a diff ([TUNING.md](TUNING.md)) |
| Cost | dollars for each of seven days, tokens and dollars by model and by task, budgets | |

- **Request change** sends your words to the role that made it, as a task. **Reject** on an asset ends it: no new round.
- What needs your key or signature (protected files, the Bible) is shown with its command and has no button.
- A source that cannot be read is named at the bottom of the page.

## Who can reach it

It listens on 127.0.0.1 only. The printed address carries a key made at each start; without it the page shows nothing and
does nothing. Requests that come from another site's page, or under another name for this machine, are refused. It does not
start in an agent's session or under an agent's name.

To see it from a phone, use a remote desktop. There is no setting that opens it to the network.
