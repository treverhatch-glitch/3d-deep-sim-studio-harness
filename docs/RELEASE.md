# Releases and upgrades

## A newer harness for your studio

```
npm run upgrade                        what is newer and which files of yours it touches; changes nothing
npm run upgrade -- --by <name>         merges it, runs every required check, keeps the state before as a tag
npm run upgrade -- --rollback --by <name>
```

It waits until no agent and no train works. Your game, board, Bible, settings and approvals stay yours. If you changed harness files yourself and they conflict,
it stops and changes nothing. If a check is red on the newer harness, everything goes back.

**From 3.x or an early 4.0.** The rework of December 2026 took out what the loop, the train and the sessions replaced: the browser cartridges, Godot and Unreal, onboarding of
JavaScript games, the old overseer (5.2 has a small one: [RUNNING.md](RUNNING.md)), the line producer, the dispatcher, autonomy levels, delegation, asks, agent pools and the model router, two-phase landing, screenshots after
a landing. Settings that nothing reads any more are named by `npm run settings` and `npm run preflight`; they do no harm. 19 old command names still work for one release, and
`npm run help -- <old name>` says where any of them went. Try the upgrade on a copy of a studio whose game matters to you.

## Releasing this harness

`npm run release` checks: syntax, every required gate with the harness's own suites, that no gate changed a file, the changelog, the lock file.
`npm run release -- 4.1.0 --notes notes.md` does it: one commit through the hooks, the same checks in a fresh clone, a bundle of the old main, a push that is never forced.
`--dry-run` stops before the push.

## Releasing the game

`npm run release -- game --project <folder>` makes the store build and packs it in `dist/storefront/<version>/`.
It uploads nothing. Besides the smoke run and the store pictures, it refuses the package, with the file and the reason, when:

- **A licence does not let something ship.** Every picture, model, sound, film, font and compiled library under `Assets/`
  (not in `Editor` or `Tests` folders), every voice line of the bank and every package needs a recorded licence that the
  asset gate's lists allow. Blocked (NC, ND), unknown and unrecorded ones are refused. Share-alike art needs a person's
  recorded yes, and CC-BY its credit line. Files are matched to the asset ledger by their bytes.
- **A package does not say its licence.** Read it, then name it in `studio/game.json`:
  `"release": { "packageLicences": { "com.someone.kit": "MIT" } }`. Unity's own registry packages are listed under Unity's terms.
- **A development file is in the build:** `steam_appid.txt`. Symbol files (`.pdb`) and logs are left out of the package.
- **A text file holds a path of a user's folder,** such as `/home/<name>/`. The refusal names the file and the line. Binary
  files are not read for paths, and `manifest.json` says how many were skipped.
- **The build is IL2CPP and no `link.xml` keeps the save classes.** The refusal holds the line to add, such as
  `<assembly fullname="Sim" preserve="all"/>`.

`game/THIRD-PARTY-NOTICES.txt` lists all that ships, with its licence and credit. It covers every file that may ship: which
of them the engine leaves out of the build is not in the project's text. Third-party C# source copied into `Assets/` is not
recognised; record it by hand.

The link.xml check reads text only. Making a real IL2CPP build, and saving and loading in it, is a step on the PC. So is a
run from a read-only install folder. Store capsule pictures are a designer's work.

### Before Steam

With `release.steam` set, the package also holds `steam/PREFLIGHT.md` and `steam/AI-DISCLOSURE.md`. The preflight is this
studio's checklist, not Steam's rules. A row is `ok`, `todo` (only a person can do it: it never refuses a package) or `fail`.

```json
"release": { "steam": { "appId": 480, "depotId": 481,
  "cloud": { "quotaMb": 16, "paths": ["studio-saves/*.json", "studio-saves/*.json.bak"] },
  "achievements": ["FIRST_WIN"],
  "gameplayCapture": { "file": "captures/play.mp4", "date": "2026-12-01" },
  "liveAi": "Only for a game that calls a model while it runs: say what guards what it makes" } }
```

A `fail` row refuses the package once `release.steam` has `cloud`, `achievements`, `gameplayCapture` or `liveAi`. With
`appId` and `depotId` alone the rows are only listed, except `ai-disclosure`, which always refuses.

| Row | `ok` when |
|---|---|
| `cloud-save` | the quota is set and the paths cover what the code hands `StudioSaveFile`, backup included |
| `save-round-trip` | a test under `Tests/` saves and loads (read as text, not run) |
| `achievements` | each listed id is there once and the shipped code unlocks it |
| `screenshots` | 5 or more different pictures, 16:9, 1920x1080 or larger, none of a shot with `ui: true` |
| `gameplay-capture` | a person's recording through Steam, under 90 days old; else `todo` |
| `store-art`, `build-review` | always `todo`: a person's work |
| `ai-disclosure` | every made file has recorded terms, and a game that calls a model says its guardrails |

`node harness/ai-disclosure.mjs` prints the text for the content survey on AI. It comes from the asset ledger and the voice
bank, so it does not list what neither records, such as words an agent wrote into the code. Add those by hand.
