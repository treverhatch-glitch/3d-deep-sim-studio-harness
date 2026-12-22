# Future deployment notes

Ideas the owner has approved for later. Nothing here is scheduled, built or tested: an entry becomes work only when
the owner schedules it. Each entry says its status, where it came from, who logged it and when.

## FD-01 — Post-Launch Player-Feedback Ingestion Loop

- Status: FUTURE — not scheduled (do not implement in the v4.0 Tuesday sprint)
- Source: Owner directive, 21 Dec 2026 (Fable Master Build Plan v4.0, Section 7)
- Logged by: Fable (lead engineering agent, v4.0 sprint)
- Logged date: 22 Dec 2026
- Prerequisite: a studio game released on Steam or itch with live community channels; the V4-12 release pipeline landed
- Summary: periodically read player feedback from Steam reviews, the game's Discord feedback and bug channels, and
  X mentions; turn every item into one common record; group and de-duplicate recurring balance, fun, crash and
  content-gap signals; draft prioritised backlog tasks that wait for the owner's approval.

### Purpose

After a game ships, show what real players report about balance, fun, crashes and missing content, and turn those
signals into a prioritised improvement backlog the owner approves, so post-launch work follows measured player
evidence.

### Stages (outline for when it is scheduled)

1. Ingestion, read-only and incremental: Steam reviews for the game's App ID (text, positive or negative, playtime at
   review, language, time), the community Discord's feedback and bug channels (a read-only bot the owner grants), and
   X mentions of the game's title or handle. A cursor per source (last-seen id or time) is kept in a local state file,
   so no item is read twice.
2. Normalisation: every item becomes `{ source, sourceId, gameId, postedAt, locale, text, sentimentHint, playtimeMin?,
   buildVersion? }`. Personal handles and ids are cut to the least needed to de-duplicate; no credential is stored in
   the repository.
3. Clustering and de-duplication: records are grouped into recurring signals by topic, with exact and near duplicates
   merged across sources. Each cluster gets one category: balance, fun, crash, content-gap or other.
4. Prioritisation: a cluster's score is mention count × recency × severity (crash clusters weigh most), with
   representative quotes and counts attached.
5. Draft backlog tasks: title, category, score, evidence count, sample quotes and a suggested owner system lane go to
   a review queue (for example `studio/feedback/pending-tasks.json`).
6. Owner approval: a draft reaches the task board only after the owner approves it. Rejected clusters are recorded so
   they are not proposed again unchanged.

### Invariants a future build must keep

- INV-FD01.1 Read-only sources: it never posts, replies, reacts or edits anything on Steam, Discord or X.
- INV-FD01.2 No autonomous changes: no live game change, patch or publish happens without the owner's approval of
  the matching draft task.
- INV-FD01.3 Incremental and idempotent: a second run over the same window makes no duplicate record or draft task.
- INV-FD01.4 Secrets isolation: API tokens and bot credentials are never committed or written into feedback records.
- INV-FD01.5 Cost control: model-based clustering is optional and budgeted; a deterministic grouping with no model is
  the default (standing decision D11: model review is for the final judge only).
- INV-FD01.6 Guardrails: settings live in `studio/game.json` with no new environment variable name (G1); regression
  tests are standalone verify scripts under `qa/` (G2).

### Acceptance criteria for when it is scheduled

- A fixture set of sample Steam, Discord and X records gives the expected clusters and categories, duplicates merged.
- A second run over the same fixtures creates no new record or draft task.
- No draft task reaches the task board without an approval record.
- Network stand-ins confirm that no write or post call goes to any source.
