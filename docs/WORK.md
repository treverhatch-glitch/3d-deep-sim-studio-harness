# How work gets done and lands

## The board

`studio/NEXT.md` holds the open tasks and `studio/DONE.md` the finished ones; `npm run task` changes them, never an editor. A task has a role, a
priority (P0 first), a kind (`--type`) and usually a lane: the folders it may change. Two tasks with overlapping lanes don't run at once.

```
npm run task -- add "Fix the crane that stops" --type bug --role builder --lane game/harbour/src/crane --why "players lose the save"
npm run task -- after T-12 T-10        T-12 waits until T-10 has landed
npm run task -- hold T-12 --by Robin --why "the design may change"
npm run task -- show T-12              what is known about it: claims, sessions, cost, why it waits
```

A build task needs a signed Game Bible (docs/GAME-BIBLE.md). What "done" means depends on the kind: `node harness/done-check.mjs <ID>` lists it. A bug
needs a test that fails without the fix, checked by running it on the old code. Work that players see needs before-and-after pictures.

## Copies

Everyone who writes code works in a git worktree of their own, `.lanes/<agent>` for the studio's files or `.lanes/engine/<ID>` for the game's project.
`studio/` in a copy is the main checkout's, so there is one board. A copy goes away when its session ends; its commits stay on its branch.

## The merge train

`task done` checks the task, then queues its branch. A train takes what is queued and

1. merges it all in a scratch checkout and runs the checks once, with the main branch's own copy of the checks;
2. lands all of it if they are green: the target moves to exactly the commit that was checked;
3. otherwise tries each half by itself, so that good work lands and the one bad branch goes back to its agent with what failed;
4. blames nobody when the target is red without them. Then nothing lands until it changes.

Two kinds of target use the same train: the studio's own branch (checked by `npm run verify`), and a game's project (checked by its land command, docs/ENGINE.md).

Some work waits for a person: a branch that changes a protected file, weakens a test, moves a recorded game without a good reason, or changes the harness
itself. `npm run status` lists it. `npm run task -- train release <ID> --by <name>` lets it go once its approval is there.

| Command | |
| --- | --- |
| `npm run task -- train` | land what is queued now |
| `npm run task -- train status` | what is queued, what runs, what waits and why |
| `npm run task -- train hold <ID> --by <name> --why "…"` | keep one off |
| `npm run task -- train auto off --by <name>` | no train starts by itself |
| `npm run task -- drain on --by <name>` | running work ends, nothing new starts |

## Reviews

A task can ask for a second opinion: `npm run review -- <ID>` sends its change to a model of another family and keeps the answer in `studio/reviews/`.
With no other family set up, a fresh session of the same one reviews it, and the record says so.

## What a mistake teaches

- `studio/PITFALLS.md`: one-line rules every agent reads. An agent proposes one, the Producer or a person accepts it (`npm run task -- pitfall`). The list
  is short on purpose: every line costs tokens in every session.
- `harness/error-memory.mjs` remembers a check that was red and what fixed it. The next agent that meets the same failure is shown that change.
- `studio/decisions/` holds the decisions people made, and `studio/decisions.jsonl` who approved what.
