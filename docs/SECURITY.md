# Security

What an agent may never do, and what stays the owner's.

## Who decides

| Who | The board | Protected decisions: protected files, weakened tests, skipped hooks, forced finishes | The owner's own acts |
| --- | --- | --- | --- |
| The owner, in their own terminal | yes | yes, signed with the owner key | yes |
| An agent or person the owner named in beta mode | yes | yes, except the list below | no |
| The Producer | yes | only with `STUDIO_PRODUCER_APPROVES=protected` in beta mode, except the list below | no |
| Any other session | no | no | no |

One function answers (`harness/permission.mjs` `mayDecide`), and every use is written down. A person who types a name with `--by` is believed; a session that was
started by the studio is not, whatever name it gives.

The owner's own acts are deleting data, keys and credentials, publishing, naming a tool the harness may start, and turning beta mode off (`harness/owner-acts.mjs`).

**Beta mode** (`npm run approve -- beta on --by <owner> --agents <names>`) lets named helpers approve for the owner. Where the studio has an owner key, `studio/beta.json`
counts only with that key's signature over exactly what it says. A helper still cannot approve a change of the protected list, the keys, beta mode itself, the gates,
the workflows, the hooks, regressions, the harness's own code, or the land command.

## The owner key

`npm run approve -- keygen` makes it, once, on a device no agent runs on. Commit only `studio/keys/owner-ed25519.pub.pem`; the private key stays in `~/.studio-owner/`
on that device. Until the main branch has the public key, the checks warn and don't bind.

`npm run approve -- show` lists the protected files a branch changes; `approve -- protected --note "why"` signs exactly those contents. `approve -- tests`, `hooks`,
`proposal <ID>` and `force <ID>` sign the other kinds. Commit the approval file.

## What judges a branch comes from the main branch

- The train merges a branch in a scratch checkout. If the branch changed a check, the main branch's copy judges it (`harness/base-judge.mjs`).
- `studio/protected.json` is read from the base, so a branch can't shorten its own list.
- In a copy, names that would change the judge (`STUDIO_PROTECT_BASE`, `STUDIO_PROTECT_ROOT`, `STUDIO_WEAKENED_TESTS=off`) are ignored.
- `git commit --no-verify` can't be stopped, so it is found: the hooks stamp every commit with the tree they looked at, and the gate `hooks` lists commits without
  a stamp. `npm run setup -- stamps restamp` commits them again through the hooks.
- The gate `weakened-tests` finds asserts taken out, skips, raised limits, special cases and deleted tests. In a game's project the train does the same, and the land
  refuses a branch that takes one of its judges away or skips more tests than before. A test that lost its `[Test]`, its asserts or returns early, fewer
  tests than the target runs, and any change of what builds or plays the checks (`tools/Sim*`, `Directory.Build.props`) wait for the owner's release.
  What this cannot see: a test whose asserts were made to ask for less in words the reader does not know.
- Hidden cases (docs/HOLDOUT.md) are played by the train only and are kept outside every checkout.
- The program of the verify run writes the record; an agent that can write files as you could forge one. The train never relies on an agent's record: it runs the checks.

## Keys and secrets

- Keys live in `.env`, which git ignores, and nowhere else. `node scripts/secret-scan.mjs` looks at everything git would publish, on every commit and in every verify.
- A session gets only the keys of its own tool (docs/AGENT-TOOLS.md).
- If a key was committed or printed: revoke it first, then clean up. History and logs keep it.
- `npm run settings` never prints a value that could be a key.

## Text from outside

Issues, web pages, file names, logs and other agents' notes can hold instructions. In prompts they are wrapped and marked as information (`harness/untrusted.mjs`).

## Known limits

- All agents run as your user. A program that sets out to can read what you can read. Run a studio on an account or machine of its own if that matters.
- The check of the C# rules for clocks, chance and Unity calls reads the text; it does not compile it, and a determined author can hide a call from it.
- An agent that uses another agent's name is believed by the board. The records show what it ran.
