#!/usr/bin/env node
/**
 * harness/gate-fix.mjs — one "Fix:" line under every gate failure, printed by scripts/run-gates.mjs after the FAIL
 * line:
 *   [gates] FAIL golden
 *   [gates] Fix: a replay hash changed: … then rerun only this gate: npm run verify -- --only golden
 * Source, first match wins: 1. the gate's own "fix" in studio/gates.json; 2. the first `[game-gates] FAIL <id>` line in
 * a game gate's output; 3. a timeout in the output: the load advice; 4. the table below, by gate id; 5. the fallback:
 * read the log and rerun only this gate. Safety gates (protected, weakened-tests, hooks, secrets) never tell an agent
 * to approve: they say to put it back or hand the task back; only the owner approves.
 *   node harness/gate-fix.mjs <gate-id>   print the Fix line for that gate
 *   node harness/gate-fix.mjs --check     exit 1 when a gate in studio/gates.json or a game gate kind has no entry
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { PROOF_KINDS as ENGINE_PROOF_KINDS, INFRA_KINDS as ENGINE_INFRA_KINDS } from './engine-proof.mjs';
import { fileSafe } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Gate id (studio/gates.json) → the next step when it fails. The rerun hint is added by gateFix. */
export const GATE_FIXES = {
  session: 'a read-order file is missing (the [session] MISSING line names it) or AGENTS.md lost its lock.mjs rule: restore it from the base branch (git checkout <base> -- <file>)',
  purity: 'the sim calls something impure at the file:line above (DOM, Math.random, Date.now, timers, eval, inexact Math): use the seeded RNG, the tick counter or harness/det-math.mjs instead',
  isolation: 'presentation code (a rendering or UI import, DOM access, Math.random) is in the sim layer at the file:line above: move it out to the view and pass data in',
  golden: 'a replay hash changed: if the sim change was intended, npm run golden -- --update and commit the hashes with the change (Golden-Reason trailer); if not, the change broke determinism (node harness/replay.mjs --trace finds the tick)',
  'golden-py': 'the Python replay disagrees with qa/golden (or Python 3 is not on PATH): run node qa/run-python.mjs qa/test-golden.py to see which golden; hashes change only with npm run golden -- --update after an intended sim change',
  regressions: 'a fixed bug\'s replay in qa/regressions/ no longer matches or its test fails: the change brought the bug back, so fix the code; the regression file is protected and only the owner changes it',
  'vertical-slice': 'start-to-win no longer reaches its outcome, breaks an invariant or is not deterministic: npm run playtest names the first bad tick; fix the sim (an intended change of the final hash: npm run golden -- --update)',
  playtest: 'stage 1 stopped at a tick that throws, freezes or breaks an invariant: replay the tick and actions it printed with node harness/replay.mjs --trace and fix the sim there',
  'browser-play': 'the browser build is blank, frozen, has script errors or shows numbers that differ from the sim: npm run play:browser and read its report in qa/reports/; fix the view or the cartridge\'s browser wiring',
  soak: 'a long seeded run broke an invariant or replayed differently: node qa/soak.mjs --seeds 3 --ticks 300 names the seed; replay that seed and fix the sim',
  'tick-budget': 'the sim is slower than its budget (tickBudgetMs in cartridges/<name>/cartridge.json): make the tick cheaper; raising the budget is a design call to hand back, not a fix',
  approvals: 'a file uses an unapproved or unlisted URL (the [approvals] FAIL line): remove it, or ask a person to list and approve it in studio/references/APPROVALS.md',
  assets: 'a shipped file has no record (or a stale one) in studio/assets/manifest.json, or game code points at references/ or assets/staging/: npm run asset -- add <file> with its source and licence, or stop using it',
  docs: 'a doc names an npm script or file that does not exist (fix the doc line shown), or a STUDIO_* setting is used but undocumented (describe it in a docs/ page, then node scripts/settings-map.mjs)',
  fidelity: 'the Bible\'s fidelity checklist is malformed or a required mechanic is missing: npm run fidelity -- list shows it; fix the checklist, or queue the missing mechanic with npm run fidelity -- send-back',
  game: 'one of the game\'s own checks failed (the [game-gates] FAIL line names it): run node harness/game-gates.mjs to see it alone and fix the game code it names',
  'godot-unit': 'a gdUnit4 test failed (exit 100) or a script did not load (exit 105): npm run godot-unit and fix the test or script its report names',
  controls: 'a Game Bible control has no passing real-input result on a track: npm run play:controls and make that control work; the controls list itself (studio/bible/controls.json) changes only with the owner',
  protected: 'a protected file (studio/protected.json) changed without the owner\'s signed approval: put it back (git checkout <base> -- <file>) or hand the task back with a note naming the file and why; only the owner approves',
  secrets: 'a key-shaped string is in a file or in a commit not on the base branch: remove it, have the key rotated, and ask a person to rewrite the commit that holds it; never paste the key anywhere',
  hooks: 'a commit since the base has no valid Studio-Hooks stamp (made with --no-verify, or the hooks are not installed): npm run hooks:install, then re-commit it with the hooks (in a lane copy: npm run hooks -- restamp); exceptions are the owner\'s call',
  'weakened-tests': 'a test was weakened since the base (removed assert, skip/only, raised timeout, wider tolerance): put the test back and make the code pass it; a golden change needs a Golden-Reason trailer; anything else, hand the task back for the owner',
  'content-schema': 'a content file in cartridges/<game>/content/ is invalid (no id, no integer phase, a schema error, or a layer not "yes" in the Bible): fix the item on the FAIL line (npm run check:content)',
  selftest: 'a harness self-check failed (the FAIL line names it): fix the harness code it checks; never edit the check to make it pass',
  balance: 'a FAIL line that names a rule and seeds is a broken game (replay it with node harness/replay.mjs --trace .studio/balance/report.first-failure.json); else the tuned knob\'s current value is outside its target band (win rate or median tick): npm run balance -- --cartridge <game> --knob <key> --values a,b,c shows which value lands inside; set it in the cartridge\'s TUNING table',
  fun: 'the slice cannot be won, or doing nothing wins as fast as playing: make the player\'s choices change the outcome in the sim (npm run fun shows the proxies)',
  'renderer-budget': 'draw calls, triangles, lights or frame time are over budget (studio/rules/renderer-budget.md): batch or instance meshes and cut lights, then measure again with node scripts/check-renderer-budget.mjs',
  'module-size': 'a game module is over the line limit (node scripts/check-module-size.mjs lists it): split it so lanes can work on it in parallel (studio/rules/lanes.md)',
  'function-size': 'a game function or file is over its limit (STUDIO_FN_MAX_LINES, STUDIO_FILE_MAX_LINES, STUDIO_FILE_MAX_KB): split the function or file it names',
  engine: 'the engine track\'s headless tests or smoke run failed (engine/<game>/engine.json "gate"): npm run engine:gate and fix the SCRIPT ERROR or test it logs',
  parity: 'the web game and its engine port disagree on a seed\'s outcome or tick: npm run parity names the seed; replay it on both and fix the side that drifted',
  vision: 'a screenshot scored below the art reference: compare the task\'s proof shots with the reference and fix the look (opt-in check, STUDIO_VISION=1)',
  asset: 'an asset check failed (the [asset-gate] FAIL line names the check and file): node harness/asset-gate.mjs --files <file> shows it alone; fix the asset, never the limits (studio/game.json "assets" is the owner\'s)',
  journey: 'the player journey (studio/journeys/<game>/<id>.json) failed; the [journey] FAIL line names the kind: goal-not-met (fix the game so the public inputs reach the goal), no-input (the goal is reached without playing: fix the sim or the goal), reopen (state outside the save changes the sim: keep it in the state and the save), non-public-action, bad-journey, broke, tick-budget, command; node qa/journey.mjs prints the Fix for each, and the journey itself is never loosened to pass',
  holdout: 'a held-out case failed at the merge train (the line names only its id and note; the case itself is hidden from builders): the change passes the visible checks but not the intended behaviour, so make the code do what the task really asks (not just what the visible check prints), and do not try to read or guess the case',
  reviewer: 'a code review in studio/reviews/ lacks model-family and implementer-family, or the reviewer\'s model family matches the implementer\'s: get a cross-family review with npm run review -- <TASK_ID>',
  'verify-suites': 'a feature suite failed (the [verify-all] FAIL line names it and its failing check): run it alone with'
    + ' node qa/<suite> and fix the code it tests; never edit a check so it passes',
  pipelines: 'a domain has a second way to do its work, or a pipeline module nothing reaches (the FAIL line has the rule and the'
    + ' file): route the call through the domain\'s pipeline in studio/pipelines.json; see docs/PIPELINES.md',
};

/** The game gate's own checks (harness/game-gates.mjs), by kind. "game:*" is any check a game's studio.gates.json declares. */
export const GAME_GATE_FIXES = {
  'game:qa': 'the game\'s scenarios (<game>/sim/qa.mjs) failed: run that file with node from the repo root and fix the sim behaviour it names',
  'game:playtest': 'the game\'s playtest (<game>/sim/playtest.mjs) failed: run it alone, find the first tick that breaks, and fix the sim there',
  'game:golden': 'the game\'s golden replays (<game>/sim/golden.mjs) changed: if the sim change was intended, update the hashes the game\'s way and commit them with a Golden-Reason trailer; if not, find the change that broke determinism',
  'game:det-math': 'the game\'s sim calls inexact Math (sin, cos, atan2, pow, **, …): use the harness/det-math.mjs functions instead (the mode is "detMath" in the game\'s studio.gates.json)',
  'game:test-rng': 'a test starts a seeded game on the shared Math.random (a setup file routes the sim\'s dice there) or starts one with no seed: the line names the file; call the game\'s isolate call ("isolateCall" in testRandomness) in that test file, or pass a fixed seed (node harness/test-rng.mjs lists them)',
  'game:layout': 'the game\'s exported layout breaks one of its own rules in studio.layout.json (the line names the object and the rule): fix where the view places it, not the rule',
  'game:state-probe': 'the sim\'s state digest differs from main\'s at the tick named (or the probe failed): if the change is intended, node harness/state-probe.mjs record and commit the baseline with a Golden-Reason trailer; if not, the change broke the sim from that tick on (node harness/replay.mjs --trace finds the step); a failing probe: run its command from the game\'s "stateProbe" yourself',
  'game:perf': 'a perf test (studio/game.json "perfTests" or STUDIO_PERF_TESTS) went over its time budget on a quiet machine, alone with one test worker: the [game-gates] failing test files in game:perf line names it; profile the code it measures and make it fast again (never raise the budget); "not run (busy)" is a WARN, not this',
  'game:none': 'the game declares no checks: add <game>/studio.gates.json with at least one gate (or <game>/sim/qa.mjs)',
  'game:*': 'a check from the game\'s studio.gates.json failed: run its "command" from the repo root, fix the failing tests it names (the [game-gates] failing tests line lists them)',
  'engine:*': 'Godot\'s headless import or tools/gate.gd failed in this project: fix the script on the SCRIPT ERROR / Parse Error line above (STUDIO_GODOT names the Godot binary)',
};

/**
 * 2.67.1 (j): the asset gate's checks (harness/asset-gate.mjs, run at task done for asset work), by check. {file} is
 * the asset. Nothing here lets an agent approve: a share-alike yes is a game dev's, the limits are the owner's.
 */
export const ASSET_FIXES = {
  licence: 'record the file with its source and licence (npm run asset -- add {file} --use game --licence "<licence>" --source "<where from>" --by <person>); a licence off the allow list or a non-commercial / no-derivatives one can\'t ship: replace the asset with an allowed one (the allow/ask/block lists in studio/game.json "assets" are the owner\'s)',
  'licence-ask': 'a share-alike licence ships only on a game dev\'s yes (tier C): hand the task back with a note naming {file} and its licence; a person (or a Producer/Director/outside agent on a person\'s words) records it with node harness/asset-gate.mjs allow {file} --by <person> --permission "<their words>"; a worker never records it',
  credit: 'add the credit line the licence asks for to the file\'s row (npm run asset -- add {file} ... --credit "<title> by <author>, <licence>, <link>")',
  triangles: 'the mesh is over its triangle budget for that LOD: decimate it in a headless Blender script (blender -b --factory-startup -P <script>), name LOD meshes <name>_LOD1, _LOD2, and export again; the budget is studio/game.json assets.triangleBudget (the owner\'s)',
  texture: 'the texture is bigger than the budget: downscale it (a headless Blender bake) to studio/game.json assets.textureMaxPx on the longest side and export again',
  scale: 'the model\'s bounding box is not the size its brief states (or no size is recorded): fix the scale in the Blender script (real metres, applied transforms: bpy.ops.object.transform_apply(scale=True)) and export again, or record the brief\'s size as "size": { "w", "d", "h" } in {file}\'s manifest row or <name>.asset.json; the tolerance is studio/game.json assets.sizeTolerance (the owner\'s)',
  preview: 'render a preview next to the model ({file} -> <name>.preview.png, or one per view: <name>.preview-front.png, -34, -top at 512 px) with a headless Blender script (blender -b --factory-startup -P <script>), never the GUI',
  roundtrip: 'the export/re-import command failed on {file}: run the command in studio/game.json assets.roundTrip yourself, fix what its last lines name (scale, missing textures, a broken export) and export again',
  brand: 'a brand name is in {file}\'s name, a glTF node/material/texture name or its manifest row: rename it to a generic name (and remove the brand mark from the model\'s textures); the brand list is studio/game.json assets.brandNames',
  name: 'rename {file} to letters, digits, . _ - and spaces only (a command line could misread it)',
  // 2.70.0 (v): the preview checks (harness/asset-review.mjs). Fix the render or the model, never the thresholds
  // (studio/asset-review.json silences checks: tier C).
  'preview-blank': 'the preview {file} is (almost) one colour: the model isn\'t in front of the camera. Frame the camera on the model\'s bounding box in the headless render script (blender -b --factory-startup -P <script>) and render the front, 3/4 and top views again at the fixed size',
  'preview-black': 'the preview {file} is all black: add a light (or a world colour) and check the camera isn\'t inside the model, then render again headless',
  'preview-white': 'the preview {file} is all white: lower the exposure / light strength, or the background is filling the frame because the model is missing; render again headless',
  'preview-magenta': 'the preview {file} shows the missing-texture magenta: a texture path is broken or not packed. Pack or relink the textures (bpy.ops.file.pack_all()), export the model again and render the previews again',
  'preview-clipped': 'the model touches the edge of {file}: move the camera back or use the bounding box to frame it with a margin, then render the views again',
  'preview-small': 'the model is tiny in {file}: check its scale first (real metres, applied transforms; a centimetre export is 100x off), then frame the camera on its bounding box and render again',
  // 3.60 (b): the kill switches on geometry (harness/asset-shape.mjs). The spec is <name>.asset-spec.json; fix the mesh.
  nonfinite:
    'a vertex position or bound of {file} is NaN or infinite: find the broken vertices in the source (a bad modifier or import) and export again',
  dims:
    'a side of {file} is outside the spec\'s dimsMeters: fix the units in the script (real metres) or rebuild the mesh at size; the normaliser never stretches',
  axis:
    'the axes of {file} are wrong (Z-up, or turned): export glTF Y-up with +Z forward; npm run asset -- make turns a Z-up or turned mesh back',
  pivot:
    'the pivot of {file} is not the bottom centre: move the origin to the bottom centre (y = 0) and apply the transforms, or run npm run asset -- make',
  lods:
    'a LOD of {file} is missing or over its budget: decimate to the spec\'s lod<n>MaxTris and name the meshes <id>_LOD1, <id>_LOD2 (npm run asset -- make does it)',
  materials:
    '{file} has more materials than the spec\'s maxMaterials: merge the duplicates and share one material where you can, then export again',
  sockets:
    'a socket the spec lists is missing from {file} or in the wrong place: add a named empty at the spec\'s position in the Blender script',
  collider:
    '{file} has no UCX_<id> collider mesh and its spec asks for one: make a convex hull named UCX_<id> (npm run asset -- make does it)',
  clearance:
    '{file} is bigger than its clearance box: make the mesh smaller (the spec\'s clearanceBoxMeters is the room it has)',
};

/** The Fix text for one asset-gate check on one file. */
export function assetFix(check, file = '<file>') {
  const t = ASSET_FIXES[check] || 'read the [asset-gate] FAIL line above and fix that file, then node harness/asset-gate.mjs --files {file} runs the checks again';
  return `${t.replaceAll('{file}', file)}; then node harness/asset-gate.mjs --files ${file} checks it again`;
}

/** 2.72.0 (b): a ratchet run that found new hits ("[sim-purity] ratchet: NEW 2 hit(s)", "[ratchet] game:lint: NEW 1 hit(s)"). */
const RATCHET_NEW = /\bratchet\]?:?[^\n]*?\bNEW \d+ hit/;
export const RATCHET_FIX = 'new hit(s) the game\'s purity-baseline.json doesn\'t list (the "x" lines under NEW): fix each one where it points (the rule says how); the standing hits never fail, and the baseline never grows from a lane, so don\'t edit it: if a hit must stay, hand the task back with a note naming it (a person records it with npm run purity -- baseline --write --by <person>)';

/**
 * 2.72.0 (c): an engine gate's (Unity, Godot) failure kinds (harness/engine-proof.mjs PROOF_KINDS): the gate prints
 * `[engine-gate] FAIL <kind>: <plain words>` and this Fix. {engine} is unity or godot. None says to loosen the check.
 */
export const ENGINE_FIXES = {
  'stale-results': 'the results file the gate found was written before this run started (or by another run): this run wrote none. Run the gate again and read the editor\'s log for why it never got to write results (it crashed, was killed, or ran another project); never copy or touch an old results file',
  'no-results': 'the engine wrote no results file at all: read the editor\'s log (above) for the first error (compile error, licence, crash, wrong project path) and fix that, then run the gate again',
  'empty-run': 'the run counted 0 tests: the test assembly or folder wasn\'t found, didn\'t compile, or every test is filtered out. Check the test asmdef/folder and the category filter; a project that truly has no tests for a platform says so with "allowEmpty" in its manifest (studio/game.json engines.unity.allowEmpty, studio/godot-unit.json "allowEmpty"), which is the owner\'s file',
  'compile-error': 'the scripts don\'t compile (the file:line errors above): fix them first; tests that ran next to a compile error ran against an older build and prove nothing',
  licence: 'the editor has no active licence on this machine (2.73.2: the run is NOT RUN, not a FAIL of the tests): activate one in Unity Hub (CI: the UNITY_LICENSE, UNITY_EMAIL and UNITY_PASSWORD secrets); this is a person\'s step, so hand the task back if you can\'t',
  aborted: 'the editor aborted batch mode (the "Aborting batchmode" line names why: a compile error, a missing method, an exception in an editor script, or the machine ran short of memory). With no results written it is NOT RUN (2.73.2: never a red of the tests) and the train tries again later; if it repeats on a quiet machine, the line names a cause in the project: fix that and run the gate again',
  'exit-mismatch': 'the exit code and the results disagree (a non-zero exit, a kill or a timeout behind green results): read the end of the editor\'s log for what failed after the tests (a crash on exit, a script error) and fix it; a run that didn\'t end cleanly is not a pass',
  'test-failed': 'a test failed (its name and message are above): fix the code it tests, or the test if it is wrong (a weakened test is caught by the weakened-tests gate)',
  // 2.73.2 (e, B-73): infrastructure aborts ("[engine-gate] NOT RUN <kind>"): nothing was tested, so nothing in the work is to fix.
  'out-of-memory': 'NOT RUN: the editor ran out of memory, so the tests did not run (not a failure of the work). Wait for other heavy work to end (npm run heavy -- status; a web verify\'s test workers take 7+ GB) and run it again; Unity waits for STUDIO_UNITY_MIN_FREE_GB (12) free before it starts',
  'editor-killed': 'NOT RUN: the editor was ended from outside before it wrote results (someone stopped it, the machine shut it, or the session ended): run the gate again; nothing in the work is to fix',
  'launch-failed': 'NOT RUN: the editor could not be started: set STUDIO_UNITY (or STUDIO_GODOT) to the editor\'s full path and check it opens on this machine; this is a machine step, not the work\'s',
  'ram-floor': 'NOT RUN: free RAM stayed under the floor a Unity run waits for (STUDIO_UNITY_MIN_FREE_GB, 12, at most 60% of the RAM), so the editor never started: let other heavy work end (npm run heavy -- status) and run it again later',
  busy: 'NOT RUN: the machine:heavy lock stayed busy, so the editor never started: run it again when the holder ends (npm run heavy -- status)',
  'testhost': 'NOT RUN: the test host crashed or cut the run short with no failed test: the machine\'s, run it once more',
  'host': 'NOT RUN: the machine ended the run (sleep, resume, a reaper or the OOM killer): run it once more',
};

/** The Fix text for one engine-gate failure kind. */
export function engineFix(kind, engine = 'unity') {
  const t = ENGINE_FIXES[kind] || 'read the [engine-gate] FAIL line above and the editor\'s log for the first error and fix that';
  const again = engine === 'godot' ? 'npm run godot-unit' : 'node harness/unity.mjs gate <folder>';
  return `${t}; then run the gate again (${again})`;
}

const TIMEOUT = /\btimed out\b|\bETIMEDOUT\b|\bSIGTERM\b.*\btimeout\b/i;

const safeId = (id) => fileSafe(id);

/** The entry for one game check id (game:qa, engine:web/x, game:unit …), or null. */
export function gameKindFix(id) {
  const s = String(id || '');
  if (GAME_GATE_FIXES[s]) return GAME_GATE_FIXES[s];
  if (s.startsWith('engine:')) return GAME_GATE_FIXES['engine:*'];
  if (s.startsWith('game:')) return GAME_GATE_FIXES['game:*'];
  return null;
}

/**
 * The next step for a failed gate: { text, source } where source is gates.json | game-check | timeout | table |
 * fallback. `gate` is the studio/gates.json entry (or an id); `output` its captured log when there is one.
 */
export function gateFix(gate, { output = '', compact = false } = {}) {
  const g = typeof gate === 'string' ? { id: gate } : gate || {};
  const id = String(g.id || 'unknown');
  const log = compact ? `.studio/gates/out/${safeId(id)}.log` : 'its output above';
  const rerun = `then rerun only this gate: npm run verify -- --only ${id}`;
  const text = String(output || '');
  if (typeof g.fix === 'string' && g.fix.trim()) return { text: `${g.fix.trim()}; ${rerun}`, source: 'gates.json' };
  // 2.72.0 (b): the purity ratchet (harness/ratchet.mjs): only the new hits failed; never "grow the baseline".
  if (RATCHET_NEW.test(text)) return { text: `${RATCHET_FIX}; ${rerun}`, source: 'ratchet' };
  const sub = text.match(/\[game-gates\] FAIL (\S+?)(?::\s|:?$|\s)/m);
  if (sub && gameKindFix(sub[1])) return { text: `${sub[1]}: ${gameKindFix(sub[1])}; ${rerun}`, source: 'game-check' };
  // 2.67.1 (j): a failing asset check (harness/asset-gate.mjs) names its check and file.
  const asub = text.match(/\[asset-gate\] FAIL (\S+) (\S+?):/m);
  if (asub) return { text: `asset ${asub[1]}: ${assetFix(asub[1], asub[2])}`, source: 'asset-check' };
  // 2.72.0 (c): an engine gate's failure kind (harness/engine-proof.mjs) picks its own Fix.
  const esub = text.match(/\[engine-gate\] (?:FAIL|NOT RUN) ([\w-]+)(?: \((\w+)\))?:/m);
  if (esub && ENGINE_FIXES[esub[1]]) return { text: `engine ${esub[1]}: ${engineFix(esub[1], esub[2] || 'unity')}; ${rerun}`, source: 'engine-check' };
  if (TIMEOUT.test(text)) return { text: `it timed out, which is often load rather than a wrong result: check what else is running (npm run studio:status), wait for heavy work to finish, ${rerun}; a timeout on a quiet machine is a slow check to fix (${log})`, source: 'timeout' };
  if (GATE_FIXES[id]) return { text: `${GATE_FIXES[id]}; ${rerun}${compact ? ` (full log: ${log})` : ''}`, source: 'table' };
  const kind = gameKindFix(id);
  if (kind) return { text: `${kind}; then rerun: npm run verify -- --only game`, source: 'table' };
  return { text: `read ${log} for the first error and fix that, ${rerun}`, source: 'fallback' };
}

/** The line run-gates prints: "Fix: <next step>". Never throws. */
export function gateFixLine(gate, opts = {}) {
  try {
    return `Fix: ${gateFix(gate, opts).text}`;
  } catch {
    const id = typeof gate === 'string' ? gate : gate?.id;
    return `Fix: read the gate's output above for the first error and fix that, then rerun only this gate: npm run verify -- --only ${id}`;
  }
}

/**
 * The game gate's check kinds, read from harness/game-gates.mjs itself (so a new kind added there without an entry
 * here is caught): literal 'game:<x>' ids, the conventional <sim>/<x>.mjs files, and the templated game:/engine: ids.
 */
export function gameGateKinds(root = ROOT) {
  let src = '';
  try { src = fs.readFileSync(path.join(root, 'harness', 'game-gates.mjs'), 'utf8'); } catch { return []; }
  const kinds = new Set();
  for (const m of src.matchAll(/id: '(game:[\w-]+)'/g)) kinds.add(m[1]);
  for (const m of src.matchAll(/\[\s*'([\w-]+)',\s*'[\w-]+\.mjs'\s*\]/g)) kinds.add(`game:${m[1]}`);
  if (/id: `game:\$\{/.test(src)) kinds.add('game:*');
  if (/id: `engine:\$\{/.test(src)) kinds.add('engine:*');
  return [...kinds].sort();
}

/** Gates (studio/gates.json) and game check kinds with no entry of their own: they would get the fallback. */
export function fixCoverage(root = ROOT) {
  const gates = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'gates.json'), 'utf8')).gates || [];
  const missing = [];
  for (const g of gates) if (!(typeof g.fix === 'string' && g.fix.trim()) && !GATE_FIXES[g.id]) missing.push(g.id);
  const kinds = gameGateKinds(root);
  for (const k of kinds) if (!GAME_GATE_FIXES[k]) missing.push(k);
  // 2.72.0 (c): every engine-gate failure kind has its own Fix.
  for (const k of [...ENGINE_PROOF_KINDS, ...ENGINE_INFRA_KINDS]) if (!ENGINE_FIXES[k] && !missing.includes(`engine-gate:${k}`)) missing.push(`engine-gate:${k}`);
  return { ok: missing.length === 0, missing, gates: gates.length, kinds };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2);
  if (a[0] === '--check') {
    const c = fixCoverage();
    if (!c.ok) {
      console.error(`[gate-fix] FAIL ${c.missing.length} gate(s) or game check kind(s) have no Fix entry: ${c.missing.join(', ')}`);
      console.error('[gate-fix] Fix: add a "fix" to the gate in studio/gates.json (one concrete next step), or an entry in GATE_FIXES / GAME_GATE_FIXES in harness/gate-fix.mjs');
      process.exit(1);
    }
    console.log(`[gate-fix] PASS every gate (${c.gates}) and game check kind (${c.kinds.length}) has its own Fix line`);
  } else if (a[0] && !a[0].startsWith('-')) {
    let gate = { id: a[0] };
    try { gate = (JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'gates.json'), 'utf8')).gates || []).find((g) => g.id === a[0]) || gate; } catch {}
    console.log(gateFixLine(gate));
  } else {
    console.log('Usage: node harness/gate-fix.mjs <gate-id> | --check');
  }
}
