# Land contract

The land contract is the versioned list of environment hints the harness sends to a land command, and the echo a land
script prints to say which of them it reads. The table is `harness/land-contract.mjs` (CONTRACT); `contract.json` in this
folder is that table as data, and a test regenerates it and compares.

## The echo line

A land script that reads a hint prints one line in its run's output:

    [land-contract] honours v1: NAME_A, NAME_B

The names are sorted and separated by commas. The harness keeps the last such line (parseEcho), so a run that prints none
changes nothing. A hint that no echo honours is reported as ignored, and a feature that needs the script's part stays
dormant until the script honours its hint.

## Adopting the contract in a new game's land script

1. Copy `echo.sh` (shell) or `echo.ps1` (PowerShell) into the land script. Both start with an empty array of names.
2. Add a name to that array only when the script reads that hint from its environment, and act on the hint there.
3. Keep the echo line at the end of the run, so the harness can record what the script honours. Check the result with
   `node harness/features-doctor.mjs doctor`, which lists the hints the script ignores.

## Asset import

Import presets and post-import compression are the game repository's part, not the harness's. No hint in the table covers
asset import today, so a game repository that needs one adds its row to the table in the same change as the behaviour and
its test, then names it in the echo array. Until such a row exists, the harness sends no asset-import hint at all.
