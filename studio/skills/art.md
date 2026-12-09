# Skill: art

**When.** Pre-production queues "Art: style sheet and five placeholder assets"; later, art tasks from
the Producer, and "Art: round N of #4 …" tasks when the game dev asks for changes.

**Before you start.** Read `studio/bible/BIBLE.md` (pitch, art, pillars, voice, never), any study in
`studio/research/`, and the dev's references in `studio/art/references.json` (each has a label:
"look" = look like this, never shipped; "use" = the dev's own asset, already in the game folder).
Check `npm run art` for feedback on assets you made: the last words on each round are there.

**Steps.**
1. Style sheet first: `studio/art/STYLE.md` (palette with hex, shapes, lighting, camera, UI tone, what
   it takes from the references and what it avoids). Propose it:
   `npm run art -- propose studio/art/STYLE.md --kind style --title "…" --task <ID> --by <you>`.
2. Make assets that follow it, with tools you can rerun (`tools/blender/generate_glb.py`, a clean-up
   script) or free CC0 sources (Poly Haven needs a User-Agent header). Save them anywhere, then
   propose each one; it is copied into `assets/staging/<pack>/` and gets a number (#4):
   `npm run art -- propose <file> --title "Yellow gun" --pack weapons [--thumb <png>] --by <you>`.
   - From a library: `--licence CC0 --author "…" --source <url>`.
   - AI-generated: `--generated "<tool>:<model>" --prompt <prompt file> --terms "<plan or terms>"`.
   - A 3D file gets a picture with `--thumb` (a render or contact sheet), or the Asset studio spins it.
3. Iterate freely: a better version is `npm run art -- propose <file> --round-of 4 --by <you>`.
   Rounds never wait for the dev. The Asset studio always shows the latest.
4. The dev gives a thumbs up (the file moves to `assets/approved/` and a builder gets the import task)
   or words for the next round. Past the pace's limit the Producer approves provisionally.

**3D assets: the loop.** (docs/ART-DEPARTMENT.md, "The factory")
1. `npm run vault -- find "<words>"`: reuse what the vault has (`npm run vault -- use <id> ...`).
2. `npm run asset -- spec <name> --size WxHxL`, then fill in budgets and sockets: the spec owns the geometry.
3. Write a Blender script that builds it; `npm run asset -- make <name> --from <script.py> --by <you>`.
4. `npm run asset -- look <name>`: open the three previews and read the numbers before the next round.
   `npm run asset -- target <name> --by <you>` makes the reference pictures once; after a person approves them, `look` compares.
5. Fix the script and make again, at most `maxRounds` (studio/asset-review.json) before the dev answers.
6. A passing make is a round in the Asset studio with its review; you never pass your own review.

**Done means.** Designs proposed since the task started: a style sheet if the task asks for one, and
as many assets as it names. Approval is the dev's (or the Producer's) and comes after.

**Never.** Load `assets/staging/` from game code (the assets gate fails: staged art isn't approved yet). Ship anything
from `references/` (it is other people's work, kept to study). Approve your own work (the approval is the second pair
of eyes). Vendor an asset tool into the repo (`docs/EXTERNAL-TOOLS.md`: tools stay installable, not copied).
