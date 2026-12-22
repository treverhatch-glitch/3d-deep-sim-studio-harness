# Release 4.0: proof run on the owner's PC

Why this order: the cheap checks that are most likely to fail come first. Stop at the first red and report it.

4.0 was built with no Unity editor, no C# compiler and no Windows machine. All 72 C# files under `engine/_unity/` parse; none has been compiled.
Nothing below has been run on Windows or in Unity. What each check refuses is in [UPGRADE-4.0.md](UPGRADE-4.0.md).

**Use PowerShell, from the studio folder.** Keep one window open, because later steps reuse `$S`, `$G` and `$L`.
**For every failure, send back:** the step number, the command, the first 20 error lines and the log file.

## 1. Update and install
```powershell
$S="C:\Users\HatchTag\studio-hatchfield"; $G="C:\Users\HatchTag\hatchfield-unity-harness"; $L="C:\Users\HatchTag\v4-proof"
New-Item -ItemType Directory -Force $L; cd $S
git switch main; git pull --ff-only
npm ci 2>&1 | Tee-Object "$L\01-npm-ci.log"
```
- **Pass:** the pull brings in 4.0 and `npm ci` ends with no error. Node must be 22.3 or later.
- **Version mismatch:** your editor is 6000.6.7f1 and git pins 6000.3.26f1. Opening the game with 6000.6 rewrites `ProjectVersion.txt`,
  the package lock and project settings. Install 6000.3.26f1 beside it, or use only a throwaway copy. Never open a lane or main checkout in 6000.6.
- **How the harness says it:** `npm run engine:gate` prints `[engine] static WARN the project is pinned to ... and the installed editor is ...`.
  Separately, `STUDIO_UNITY_PIN=6000.3` (in `.env`) fails a project whose own version file has left 6000.3.
- Point `STUDIO_UNITY` in `.env` at `C:\Program Files\Unity\Hub\Editor\6000.3.26f1\Editor\Unity.exe`.

## 2. First real proof: compile the C#

The new C# is in the studio's template, not automatically in your game. Compile a throwaway copy of the template.
```powershell
robocopy "$S\engine\_unity" "$L\template" /E
$U="C:\Program Files\Unity\Hub\Editor\6000.3.26f1\Editor\Unity.exe"
$p=Start-Process $U -ArgumentList "-batchmode -nographics -quit -projectPath $L\template -logFile $L\02-compile.log" -Wait -PassThru; $p.ExitCode
Select-String -Path "$L\02-compile.log" -Pattern "error CS" | Select-Object -First 20
```
- **Pass:** exit code 0 and no `error CS` line. The template ships `.cs` files without `.meta` files; Unity creates them on first import.
- This covers the validators (`IStudioValidator`), the editor service's `validate-batch`, `StudioSaveFile`, `StudioReleaseBuild`,
  `StudioAssetCatalogValidator`, `DialogueVoiceBank`, the animation and level validators, and the `SHIP_BUILD` block in `StudioBridge`.
- **A compile error here is quite possible. It is the single most useful thing you can report.** Send the `error CS` lines and `02-compile.log`.
- The `SHIP_BUILD` branch itself is only compiled by the store build in step 9.

## 3. Check `studio/game.json`
```powershell
node harness/game-config-check.mjs 2>&1 | Tee-Object "$L\03-config.log"
node harness/config-registry.mjs
```
- **Pass:** exit code 0 (`$LASTEXITCODE`). `npm run preflight` runs the same check.
- **Unknown key:** nothing in the harness reads it (often a typo). It is a warning, or an error with `"config": { "strict": true }`.
- **Two owners:** two config fragments claim the same key. That is a harness fault, not yours. Do not edit around it; send the output.
- A refused value or bad JSON holds build sessions (`config_invalid`, `config_unreadable`). Fix the value before going on.

## 4. Feature suites and the pipeline check
```powershell
node scripts/verify-all.mjs 2>&1 | Tee-Object "$L\04-suites.log"
node qa/verify-pipeline-consolidation.mjs --strict 2>&1 | Tee-Object "$L\04-pipelines.log"
```
- **Pass:** exit code 0 for both, with no `FAIL` line. The cloud result was 54 of 54 suites and 110 of 110 checks, on Linux only.
- Read the "not run" total: it is not a pass. Exit 2 from the second command means `typescript` is missing (run `npm ci`).
- **If it fails:** send each `FAIL` line and the log. Rerun one suite with `node scripts/verify-all.mjs --only <name>`.

## 5. Full self-test in four shards
```powershell
foreach ($i in 1..4) {
  node qa/selftest.mjs --shard $i/4 --balance qa/selftest-timing-windows.json --timing 2>&1 | Tee-Object "$L\05-shard$i.log"
  "shard $i exit $LASTEXITCODE" }
```
- **Pass:** all four exit 0. One shard alone is not the self-test. Run them one at a time with nothing heavy beside them.
- **If it fails:** send the first `FAIL` lines and that shard's log.

## 6. Live Unity gates through the harness, cheapest first

Run these on a throwaway clone of the game (`git clone $G "$L\game"`), with the pinned editor. Close any editor that has it open.
```powershell
npm run engine:sim -- "$L\game" 2>&1 | Tee-Object "$L\06a-sim.log"
node harness/unity.mjs gate "$L\game" --platform EditMode 2>&1 | Tee-Object "$L\06b-edit.log"
node harness/unity.mjs gate "$L\game" --platform PlayMode 2>&1 | Tee-Object "$L\06c-play.log"
npm run engine:gate 2>&1 | Tee-Object "$L\06d-gate.log"
npm run check:engine-train 2>&1 | Tee-Object "$L\06e-train.log"
npm run engine:build -- "$L\game" 2>&1 | Tee-Object "$L\06f-build.log"
```
- **Pass:** each exits 0. `engine:sim` needs the .NET 8 SDK and no editor. The build prints `[unity] PASS ... build:` and the folder.
- `engine:gate` checks the project your engine track is linked to (`npm run engine` shows it), not the clone.
- `check:engine-train` is a **Godot** check. Without `STUDIO_GODOT` it prints `SKIPPED`, and that proves nothing about Unity.
- **Exit 3** means busy or `NOT RUN` (licence, memory, no results). It is not a failure of the code; free the machine and run it again.
- **If it fails:** send the first `FAIL` lines, the step's log and any Unity log path it names. `engine:gate` also writes `qa\reports\engine_*.log`.

## 7. Editor service and one `validate-batch`

First, a cold batch run with no service. Then start the service on the same throwaway copy and run it again.
```powershell
node harness/unity-validator-batch.mjs --dir "$L\template" 2>&1 | Tee-Object "$L\07-cold.log"
npm run editor -- start --project "$L\template"
npm run editor -- status
npm run editor -- request ping
node harness/unity-validator-batch.mjs --dir "$L\template" 2>&1 | Tee-Object "$L\07-warm.log"
npm run editor -- stop
```
- **Pass:** `status` shows healthy and `ping` is ok. The cold run says `via: headless`, the second `via: warm`, both `ran: true`.
  Each validator gives the same `ok` and `problems` both times.
- A validator that finds a real problem in the template is a finding, not a broken service. Report it too.
- Use the batch script above, not `request validate-batch`: the CLI's `request` passes no report file, which the editor requires.
- `request` exit 3 means no healthy editor. **If it fails:** send both outputs and Unity's `Editor.log` (`$env:LOCALAPPDATA\Unity\Editor`).

## 8. Shared PackageCache, on one lane only

It is off by default because no real import has run with it. In `studio/game.json`, merge this into your existing Unity entry:
```json
"engines": { "unity": { "cache": { "dedupPackageCache": true } } }
```
- The setting covers the whole Unity engine, so make sure only one lane is active while it is on.
- **Pass:** that lane imports, compiles and passes its tests, and `node harness/game-config-check.mjs` stays green.
- **Turn it off:** set it to `false`. If the lane still misbehaves, delete that lane copy's `Library` folder and let Unity import again.
- **If it fails:** send the `[unity-cache-dedup]` lines and the Unity log. Leave it off.

## 9. One real land, then a release package

Pick one small task that changes an asset, a sound and a visible Unity thing. Work and land it the normal way.
```powershell
npm run task -- start <ID> --agent <you>
npm run task -- done <ID> --agent <you> --check
npm run verify
npm run task -- done <ID> --agent <you>
Get-ChildItem -Recurse .studio\records
```
- A Unity lane queues for the engine train (`task done --train --branch <branch>`); wait for the train to land it.
- **Pass:** the task lands, and `.studio/records/<domain>/` holds `pass` records for `asset`, `audio`, `unity-validation`, `visual-qa`,
  `config-kickoff` and `lane-hardware`. A `skipped` or `bypassed` verdict is not proof.
- `train-verify` records only after a red train run, so a green land leaves none. Its own proof is step 4.
- `visual-qa` runs after the landing and needs `engines.unity.builds.dir` set. It raises an alert and files fix tasks; it holds nothing.
- **If it fails:** send the refusal text and the matching `.studio\records\<domain>\<key>.json`.

Then package a release from a real built exe, and verify it.
```powershell
node harness/release-package.mjs --project "$L\game" --json 2>&1 | Tee-Object "$L\09-package.log"
node harness/release-package.mjs --verify <package folder>
```
- **Pass:** `dist\storefront\<version>\` holds `game\`, `screenshots\`, `manifest.json` and `SHA256SUMS`, and `--verify` is ok. Nothing is uploaded.
- **The dev bridge must be compiled out:** the packer requires `SHIP_BUILD`, no cheat define, and no dev door in the code. A refusal here matters.
- **If it fails:** send `09-package.log`. A failed package leaves nothing behind.

## 10. Long and Windows-only checks, last
```powershell
npm run machine -- --json | Tee-Object "$L\10-machine.json"
npm run playthrough -- perf --minutes 20 2>&1 | Tee-Object "$L\10-soak.log"
```
- **Soak:** `perf` is the speed probe run for 20 minutes on a quiet machine. A 20-minute `--soak` playtest by an agent (command to confirm).
  Pass: a quiet run with a passing verdict. Send `.studio\perf\<id>\manifest.json` if it fails. The budget tests have not run on real hardware.
- **Hardware:** check the scan shows your real cores, RAM and graphics card. Then start a session and read `.studio\hardware-profile.json`
  (command to confirm). Send both files if the figures or ceilings are wrong.
- **`.cmd` shim:** run `.\setup.cmd`; also start one agent whose CLI is an npm `.cmd` shim (command to confirm). Pass: no quoting or "not found" error.
- **Junctions:** from a normal, non-admin window, make one and remove it. Then check a lane copy's `studio` folder is a junction.
```powershell
cmd /c mklink /J "$L\junction-test" "$S\studio"
cmd /c rmdir "$L\junction-test"
```
## Owner only

- Set the GitHub repo back to private.
- Push the tag `fable-bench-1215` from this PC.
- Task T-1959 stays with you to release.
- Approve the protected files the sprint changed for test contracts. Look first, then sign: `npm run approve -- show`,
  then `npm run approve -- protected --note "why"`.
