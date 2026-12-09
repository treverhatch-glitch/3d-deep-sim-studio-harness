---
name: playthrough
description: Use to play the real game build as a playtester (blue or red) and report what is broken, missing or dull; the harness records and checks every step.
---
### When
- Your task asks you to play the build, start a new game, or reproduce a playthrough finding.

### Steps
1. `npm run playthrough -- start --persona blue --start new --by <you>`: note the run id it prints.
2. Look: `npm run playthrough -- do <id> ui` (and `do <id> shot`).
3. Act with an expectation: `npm run playthrough -- do <id> press --name <button> --expect "<what should happen>"`;
   `do <id> wait --ticks 60` lets time pass. The harness shoots, reads the UI and checks after every step itself.
4. Say what happened: `npm run playthrough -- note <id> "<what you saw>"`.
5. Report: `npm run playthrough -- finding <id> --kind visual|physics|ui|blocker|missing|confusion|exploit|fun
   --sev P0|P1|P2 --title "<what>" --step <n>`.
6. Red only, before a bug: `npm run playthrough -- control <id> --finding <f> --drop <step>`, and
   `npm run playthrough -- parity <id>` for saves.
7. `npm run playthrough -- end <id>`: it saves, quits and files the work. `show <id>` prints the record.

### Never
- Blue: `state`, `act`, `eval`, a speed over 3, or reading `.studio/playthroughs/*/state/`.
- Edit anything under `.studio/playthroughs/`: the chain of hashes shows it.
