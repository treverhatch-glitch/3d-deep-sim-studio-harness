/**
 * harness/gate-fix.mjs — the "Fix:" line under a red gate: what to do next, so nobody has to work it out from the log. The gate's own
 * "fix" in studio/gates.json comes first, then the check that failed inside it, then the tables here. A safety gate's fix never says
 * to approve: put it back, or hand the task back; only the owner approves.
 */
const GATES = {
  approvals:
    'a file uses an unapproved or unlisted URL (the [approvals] FAIL line): remove it, or ask a person to list and approve it in studio/references/APPROVALS.md',
  assets:
    'a shipped file has no record (or a stale one) in studio/assets/manifest.json, or game code points at references/ or assets/staging/: npm run asset -- add <file> with its source and licence, or stop using it',
  docs: 'a doc names an npm script or a file that is not there, or a setting is read and not described: fix the line shown (node scripts/settings.mjs --write makes the settings page)',
  protected:
    "a protected file (studio/protected.json) changed without the owner's signed approval: put it back (git checkout <base> -- <file>) or hand the task back with a note naming the file and why; only the owner approves",
  secrets:
    'a key-shaped string is in a file or in a commit not on the base branch: remove it, have the key rotated, and ask a person to rewrite the commit that holds it; never paste the key anywhere',
  hooks:
    "a commit since the base has no valid Studio-Hooks stamp (made with --no-verify, or the hooks are not installed): npm run setup -- hooks, then re-commit it with the hooks (in a lane copy: npm run setup -- stamps restamp); exceptions are the owner's call",
  'weakened-tests':
    'a test was weakened since the base (removed assert, skip/only, raised timeout, wider tolerance): put the test back and make the code pass it; a golden change needs a Golden-Reason trailer; anything else, hand the task back for the owner',
  'function-size':
    'a game function or file is over its limit (80 lines a function, 400 lines or 30 KB a file): split the function or file it names',
  engine: "the game's own simulation tests failed: npm run engine -- sim shows them alone; fix the code they test",
  holdout:
    'a held-out case failed at the merge train (the line names only its id and note; the case itself is hidden from builders): the change passes the visible checks but not the intended behaviour, so make the code do what the task really asks (not just what the visible check prints), and do not try to read or guess the case',
  reviewer:
    "a note in studio/reviews/ does not say which model family reviewed and which built (model-family:, implementer-family:), or it is the builder's own: npm run review -- <TASK_ID> writes one that counts",
  'verify-suites':
    'a feature suite failed (the [verify-all] FAIL line names it and its failing check): run it alone with' +
    ' node qa/<suite> and fix the code it tests; never edit a check so it passes',
  pipelines:
    'a domain has a second way to do its work, or a pipeline module nothing reaches (the FAIL line has the rule and the' +
    " file): route the call through the domain's pipeline in studio/pipelines.json; see docs/ENGINE.md",
};

/** The asset checks (harness/asset-gate.mjs, asset-shape.mjs), by name. {file}: the asset. The limits are the owner's. */
const ASSETS = {
  licence:
    'record the file with its source and licence (npm run asset -- add {file} --use game --licence "<licence>" --source "<where from>" --by <person>); a licence off the allow list or a non-commercial / no-derivatives one can\'t ship: replace the asset with an allowed one (the allow/ask/block lists in studio/game.json "assets" are the owner\'s)',
  'licence-ask':
    'a share-alike licence ships only on a game dev\'s yes (tier C): hand the task back with a note naming {file} and its licence; a person (or a Producer/Director/outside agent on a person\'s words) records it with node harness/asset-gate.mjs allow {file} --by <person> --permission "<their words>"; a worker never records it',
  credit:
    'add the credit line the licence asks for to the file\'s row (npm run asset -- add {file} ... --credit "<title> by <author>, <licence>, <link>")',
  triangles:
    "the mesh is over its triangle budget for that LOD: decimate it in a headless Blender script (blender -b --factory-startup -P <script>), name LOD meshes <name>_LOD1, _LOD2, and export again; the budget is studio/game.json assets.triangleBudget (the owner's)",
  texture:
    'the texture is bigger than the budget: downscale it (a headless Blender bake) to studio/game.json assets.textureMaxPx on the longest side and export again',
  scale:
    'the model\'s bounding box is not the size its brief states (or no size is recorded): fix the scale in the Blender script (real metres, applied transforms: bpy.ops.object.transform_apply(scale=True)) and export again, or record the brief\'s size as "size": { "w", "d", "h" } in {file}\'s manifest row or <name>.asset.json; the tolerance is studio/game.json assets.sizeTolerance (the owner\'s)',
  preview:
    'render a preview next to the model ({file} -> <name>.preview.png, or one per view: <name>.preview-front.png, -34, -top at 512 px) with a headless Blender script (blender -b --factory-startup -P <script>), never the GUI',
  roundtrip:
    'the export/re-import command failed on {file}: run the command in studio/game.json assets.roundTrip yourself, fix what its last lines name (scale, missing textures, a broken export) and export again',
  brand:
    "a brand name is in {file}'s name, a glTF node/material/texture name or its manifest row: rename it to a generic name (and remove the brand mark from the model's textures); the brand list is studio/game.json assets.brandNames",
  name: 'rename {file} to letters, digits, . _ - and spaces only (a command line could misread it)',
  'preview-blank':
    "the preview {file} is (almost) one colour: the model isn't in front of the camera. Frame the camera on the model's bounding box in the headless render script (blender -b --factory-startup -P <script>) and render the front, 3/4 and top views again at the fixed size",
  'preview-black':
    "the preview {file} is all black: add a light (or a world colour) and check the camera isn't inside the model, then render again headless",
  'preview-white':
    'the preview {file} is all white: lower the exposure / light strength, or the background is filling the frame because the model is missing; render again headless',
  'preview-magenta':
    'the preview {file} shows the missing-texture magenta: a texture path is broken or not packed. Pack or relink the textures (bpy.ops.file.pack_all()), export the model again and render the previews again',
  'preview-clipped':
    'the model touches the edge of {file}: move the camera back or use the bounding box to frame it with a margin, then render the views again',
  'preview-small':
    'the model is tiny in {file}: check its scale first (real metres, applied transforms; a centimetre export is 100x off), then frame the camera on its bounding box and render again',
  nonfinite:
    'a vertex position or bound of {file} is NaN or infinite: find the broken vertices in the source (a bad modifier or import) and export again',
  dims: "a side of {file} is outside the spec's dimsMeters: fix the units in the script (real metres) or rebuild the mesh at size; the normaliser never stretches",
  axis: 'the axes of {file} are wrong (Z-up, or turned): export glTF Y-up with +Z forward; npm run asset -- make turns a Z-up or turned mesh back',
  pivot:
    'the pivot of {file} is not the bottom centre: move the origin to the bottom centre (y = 0) and apply the transforms, or run npm run asset -- make',
  lods: "a LOD of {file} is missing or over its budget: decimate to the spec's lod<n>MaxTris and name the meshes <id>_LOD1, <id>_LOD2 (npm run asset -- make does it)",
  materials:
    "{file} has more materials than the spec's maxMaterials: merge the duplicates and share one material where you can, then export again",
  sockets:
    "a socket the spec lists is missing from {file} or in the wrong place: add a named empty at the spec's position in the Blender script",
  collider:
    '{file} has no UCX_<id> collider mesh and its spec asks for one: make a convex hull named UCX_<id> (npm run asset -- make does it)',
  clearance: "{file} is bigger than its clearance box: make the mesh smaller (the spec's clearanceBoxMeters is the room it has)",
};
export const assetFix = (check, file = '<file>') =>
  `${(ASSETS[check] || 'read the [asset-gate] FAIL line above and fix that file').replaceAll('{file}', file)}; then node harness/asset-gate.mjs --files ${file} checks it again`;

/** What an editor run can end in (harness/engine-proof.mjs). NOT RUN kinds are the machine's, never the work's. */
export const ENGINE_FIXES = {
  'stale-results':
    "the results file the gate found was written before this run started (or by another run): this run wrote none. Run the gate again and read the editor's log for why it never got to write results (it crashed, was killed, or ran another project); never copy or touch an old results file",
  'no-results':
    "the engine wrote no results file at all: read the editor's log (above) for the first error (compile error, licence, crash, wrong project path) and fix that, then run the gate again",
  'empty-run':
    'the run counted 0 tests: the test assembly or folder wasn\'t found, didn\'t compile, or every test is filtered out. Check the test asmdef/folder and the category filter; a project that truly has no tests for a platform says so with "allowEmpty" in its manifest (studio/game.json engines.unity.allowEmpty, studio/godot-unit.json "allowEmpty"), which is the owner\'s file',
  'compile-error':
    "the scripts don't compile (the file:line errors above): fix them first; tests that ran next to a compile error ran against an older build and prove nothing",
  licence:
    "the editor has no active licence on this machine (2.73.2: the run is NOT RUN, not a FAIL of the tests): activate one in Unity Hub (CI: the UNITY_LICENSE, UNITY_EMAIL and UNITY_PASSWORD secrets); this is a person's step, so hand the task back if you can't",
  aborted:
    'the editor aborted batch mode (the "Aborting batchmode" line names why: a compile error, a missing method, an exception in an editor script, or the machine ran short of memory). With no results written it is NOT RUN (2.73.2: never a red of the tests) and the train tries again later; if it repeats on a quiet machine, the line names a cause in the project: fix that and run the gate again',
  'exit-mismatch':
    "the exit code and the results disagree (a non-zero exit, a kill or a timeout behind green results): read the end of the editor's log for what failed after the tests (a crash on exit, a script error) and fix it; a run that didn't end cleanly is not a pass",
  'test-failed':
    'a test failed (its name and message are above): fix the code it tests, or the test if it is wrong (a weakened test is caught by the weakened-tests gate)',
  'out-of-memory':
    "NOT RUN: the editor ran out of memory, so the tests did not run (not a failure of the work). Wait for other heavy work to end (npm run studio -- heavy status; a web verify's test workers take 7+ GB) and run it again; Unity waits for STUDIO_UNITY_MIN_FREE_GB (12) free before it starts",
  'editor-killed':
    'NOT RUN: the editor was ended from outside before it wrote results (someone stopped it, the machine shut it, or the session ended): run the gate again; nothing in the work is to fix',
  'launch-failed':
    "NOT RUN: the editor could not be started: set STUDIO_UNITY to the editor's full path and check it opens on this machine; this is a machine step, not the work's",
  'ram-floor':
    'NOT RUN: free RAM stayed under the floor a Unity run waits for (STUDIO_UNITY_MIN_FREE_GB, 12, at most 60% of the RAM), so the editor never started: let other heavy work end (npm run studio -- heavy status) and run it again later',
  busy: 'NOT RUN: the machine:heavy lock stayed busy, so the editor never started: run it again when the holder ends (npm run studio -- heavy status)',
  testhost: "NOT RUN: the test host crashed or cut the run short with no failed test: the machine's, run it once more",
  host: 'NOT RUN: the machine ended the run (sleep, resume, a reaper or the OOM killer): run it once more',
};
export const engineFix = (kind) =>
  `${ENGINE_FIXES[kind] || "read the editor's log for the first error and fix that"}; then run the gate again`;

export function gateFix(gate, text = '') {
  const again = `then rerun only this gate: npm run verify -- --only ${gate.id}`;
  const asset = /\[asset-gate\] FAIL ([\w-]+) (\S+)/.exec(text);
  const engine = /\[engine-gate\] (?:FAIL|NOT RUN) ([\w-]+)/.exec(text)?.[1];
  const late =
    /\btimed out\b|\bETIMEDOUT\b/i.test(text) &&
    'it timed out, which is often a busy computer and not a wrong result: npm run studio -- heavy list shows what else runs';
  return `${gate.fix || (asset && assetFix(asset[1], asset[2])) || (ENGINE_FIXES[engine] && engineFix(engine)) || late || GATES[gate.id] || 'read the first error above and fix that'}; ${again}`;
}
