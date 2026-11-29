# Work done outside the harness (`task add --kind outside`)

Some work is best done outside the harness: a model built in a 3D tool by the overseer's own background agent, a research
note written by a cloud agent, a review by a person. The harness owns the plumbing for it: a place on the board, a
heartbeat, an inbox, the studio's checks, an approval and the integration task. The doing stays with whoever does it.

## The flow in one page

1. **Queue it.** `npm run task -- add "Crate model" --kind outside --runner 3d-tool --out <folder> --manifest model --for T-120`.
   - `--runner` is free text: whatever the studio calls the tool, agent or person that does the work.
   - `--out` is the folder the runner writes to. It may be outside the repository. A change in it counts as a beat.
   - `--manifest` is the kind of delivery (`model`, `note`, …): it picks the checks and the integration template below.
   - `--for` is the task or feature it is for. A task id there is a task that uses the delivery.
   The item is on the board with the role `outside`. It shows in `task list`, `task show`, the owner page and the
   events like any task. The supervisor never starts a session for it, `task start` and `task next` pass it by, and
   `task done` refuses it, so it never rides a train.
2. **Route it.** The overseer claims it and says who does it:
   `npm run task -- outside claim T-130 --by overseer --runner 3d-tool`. The harness starts nothing.
3. **Beat while it runs.** `npm run task -- outside beat T-130 --note "baking"`, or let the `--out` folder change.
   Silent for longer than `outside.staleMin` (60 minutes): one notice to the claimer (`outside.silent`) and one line in
   the ledger. Nothing is handed back or cancelled. The next beat clears it.
4. **Deliver.** `npm run task -- outside deliver T-130 --from <folder> [--uses T-121,T-122] [--notes notes.md]`.
   The files are copied into `.studio/inbox/T-130/files/` and hashed. `manifest.json` beside them has the kind, each
   file with its size and sha256, the notes file (`notes.md`, `NOTES.md` or `README.md` at the top, or `--notes`), who
   delivered and when, and `uses`: the open tasks that use it. Lane copies see `.studio/` through their link, so a
   builder reads the inbox from its own copy.
5. **Checks.** The kind's checks run on delivery. Their results are in `checks.json` beside the manifest, and each
   check's output in `checks/<name>.log`. A red check makes the item "checks red" and tells the claimer. It does not
   block a person: approval then needs `--despite "<why it is fine>"`. A kind with no checks: none run, and the
   delivery says so.
6. **Approve or reject.** `npm run task -- outside approve T-130 --by <owner> [--note "…"]`, or
   `npm run task -- outside reject T-130 --by <owner> --why "…"` (the runner then delivers again). The record keeps who
   approved which delivery, how (`via`), when, and any `--despite`.
7. **Plug in.** On approval the kind's `integrate` template files the integration task(s). Each one's hand-off
   (`studio/handoffs/<ID>.md`) has the delivery's notes, its file list with hashes and the inbox path. The outside item
   then leaves the board as plugged in. No template: nothing is filed, and the approval says what to add.
8. **Re-deliver.** A second delivery replaces the inbox files. The old manifest stays as `manifest.<n>.json` (and
   `checks.<n>.json`). Every open task in `uses` and every integration task filed gets a note in its brief:
   "re-delivered: changed crate.obj (1a2b3c4 → 5d6e7f8); added …; removed …". An approved item stays approved unless a
   check is red.

`npm run task -- outside list` is the ledger: everything outside, by runner, with who claimed it, the last beat, the
age and the state (queued, claimed, delivered, checks red, waiting approval, approved, plugged in, rejected). The
approvals waiting on the owner come first. The owner page (`npm run page`) shows the same block when there is any
outside work. `outside show <ID>` prints one item with its manifest and checks. Everything is read from files
(`.studio/outside/<ID>.json`, `.studio/inbox/<ID>/`), so nothing is lost when a session ends.

Events: `outside.added`, `outside.claimed`, `outside.silent`, `outside.delivered`, `outside.checked`, `outside.approved`,
`outside.rejected`, `outside.plugged`.

## Who may do what

- **Add, claim, beat, deliver:** anyone but a launched worker session or a worker's name: the overseer, a Producer or
  Director session, or a person.
- **Approve and reject:** the owner, or the owner's stand-in. The owner is a person in their own terminal, an agent under
  the owner's delegation for `outside`, or an agent outside the harness on the owner's direct permission
  (`--by <owner> --permission "<their words or a link>"`): the rule of `harness/decider.mjs`. The stand-in is beta
  mode's named agent or an outside signer (`npm run beta -- status`, the `outside` decision in
  `harness/beta-mode.mjs`), and its use is logged as `beta.use`.
- **Never** a worker session, and never the session that claimed or delivered the item, unless that session is the
  owner's stand-in. So an overseer that routed the work cannot approve it on a relayed yes: the owner does, or the
  overseer does as the stand-in while beta mode is on.

## What the harness does not do

It starts no runner, opens no tool, calls no model and spends nothing. A runner is whoever the overseer says it is.
A delivery is data: it is copied, hashed and handed to the studio's own check commands, never run. Links inside a
delivery are not followed. The harness never changes or deletes the folder it delivered from, and it writes nothing
outside `.studio/inbox/<ID>/` for a delivery.

## How a studio writes a kind

In `studio/game.json` (the owner's file):

```json
{
  "outside": {
    "staleMin": 60,
    "kinds": {
      "model": {
        "checks": [
          { "name": "mesh", "run": "python tools/check_mesh.py {inbox} {manifest}", "timeoutMin": 10 }
        ],
        "integrate": { "title": "Wire in {title}", "role": "builder", "track": "engine:unity", "lane": "Game/Art", "after": ["{for}"] }
      },
      "note": {
        "checks": [{ "name": "sources", "run": "python tools/check_sources.py {inbox}" }]
      }
    }
  }
}
```

- A check exits 0 for green. `{inbox}` is the delivered files' folder, `{manifest}` the manifest. It runs from the
  repository root, with a time limit (`timeoutMin`, 10 by default) that ends its whole process tree.
- `integrate` is one task or a list. Fields: `title`, `role` (builder), `priority` (the item's), `track`, `lane`,
  `after`, and for a studio with a signed Game Bible `phase` and `serves`. `{id}`, `{title}`, `{runner}`, `{kind}`,
  `{for}` and `{inbox}` are filled in.
- A studio that sets nothing still has the outside kind and the ledger. No checks run and no integration task is filed.

A neutral example: a model made in an outside 3D tool is a `model` item; its delivery is the mesh, renders and a
`notes.md` with part names and pivots; the checks look at the mesh; the integration task wires it into `Game/Art` on the
engine track. A research note by a cloud agent is a `note` item; its check makes sure the sources are listed; with no
template, a person files the follow-up by hand.
