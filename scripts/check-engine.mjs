#!/usr/bin/env node
/**
 * scripts/check-engine.mjs — the engine track's gate: run the engine's own headless tests and smoke run.
 *
 *   npm run engine:gate
 *
 * The harness only needs the exit code and the log (and screenshots, if the engine's gate writes any
 * under engine/<game>/captures/). The command comes from engine/<game>/engine.json ("gate"); for Godot,
 * `godot --headless --path engine/<game> --script res://tools/gate.gd`, which should import the
 * project, run the unit tests and play a smoke run that fails on any SCRIPT ERROR (SendIt's tools/gate.sh
 * did exactly this; engine/_godot/tools/gate.gd is the worked one). No engine track: passes with a note. The engine isn't installed:
 * fails with what to install (this gate is optional in studio/gates.json until a track exists).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, emitEvent } from '../harness/event.mjs';
import { readTrack, ENGINES, engineBin, engineCommand, logEngine } from '../harness/engine.mjs';
import { parseCheck, formatBroken } from '../harness/gdscript-parse.mjs';
import { readJson } from '../harness/fsafe.mjs';
import { onPath } from '../harness/helpers.mjs';
import { liveEditorDrift, unityStaticStage } from '../harness/unity-craft.mjs';
import { projectVersion } from '../harness/unity.mjs';
import { runLimitedSync } from '../harness/run-limited.mjs';
import { GATE_LIMIT_MIN } from '../harness/unity-run.mjs';

const t = readTrack();
if (!t) {
  // A Unity game with no track would pass this gate for good, with nothing ever run.
  const g = readJson(path.join(REPO_ROOT, 'studio', 'game.json'), {}) || {};
  const landed = Object.keys(g.engines || {}).filter((x) => g.engines[x]?.land);
  const asked = [g.native, ...landed].find((x) => Object.hasOwn(ENGINES, String(x)));
  if (asked) {
    console.error(`[engine] FAIL studio/game.json says this is a ${ENGINES[asked].label} game, and it has no engine/<game>/engine.json: `
      + `nothing would be checked. New game: npm run new-game <name> -- --engine ${asked}. A project you have: npm run engine -- link ${asked} <its folder>`);
    process.exit(1);
  }
  console.log('[engine] no engine track (npm run engine); nothing to check');
  process.exit(0);
}
// A Unity project's own files first, as text: this needs neither the editor nor .NET, and a failure stops here.
const unityDir = t.engine === 'unity' && t.folder ? path.resolve(REPO_ROOT, t.folder) : null;
if (unityDir && fs.existsSync(path.join(unityDir, 'ProjectSettings'))) {
  const st = unityStaticStage(unityDir, { root: REPO_ROOT });
  for (const n of st.notes) console.log(`[engine] static: ${n}`);
  for (const w of st.warnings) console.error(`[engine] static WARN ${w}`);
  const live = (engineBin('unity').match(/\d+\.\d+\.\d+[abfp]\d+/) || [])[0];
  const drift = live ? liveEditorDrift({ pinned: projectVersion(unityDir), live }) : null;
  if (drift?.level === 'warn') console.error(`[engine] static WARN ${drift.why}`);
  for (const p of st.problems) console.error(`[engine] static FAIL ${p}`);
  if (!st.ok) {
    const agent = process.env.STUDIO_LOCK_OWNER || 'qa';
    emitEvent({ type: 'qa.engine.fail', agent, track: t.track, msg: `${t.label} static checks failed: ${st.problems[0]}`.slice(0, 400) });
    console.error(`[engine] FAIL ${t.label}: ${st.problems.length} static problem(s) in ${t.folder}; the editor was not started`);
    process.exit(1);
  }
}
const cmd = engineCommand(t, 'gate');
// The program the gate runs: the engine (STUDIO_GODOT / godot on the PATH), or whatever engine.json names.
const bin = (cmd.match(/^"([^"]+)"|^(\S+)/) || []).slice(1).find(Boolean) || engineBin(t.engine);
const found = onPath(bin) || fs.existsSync(bin);
if (!found) {
  console.error(`[engine] FAIL ${bin} isn't installed or on the PATH. Install ${ENGINES[t.engine]?.label || t.engine} (headless works), or set ${ENGINES[t.engine]?.env || 'its path'} in .env to the program's full path.`);
  process.exit(1);
}
const start = Date.now();
// Longer than every limit inside the gate, and the whole tree ends with it: a limit that fires first here would call a
// slow first import a failure and leave its editor holding the project.
const minutes = t.engine === 'unity' ? GATE_LIMIT_MIN : 20;
const r = runLimitedSync(cmd, { timeoutMs: minutes * 60000, cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
const out = `${r.stdout || ''}${r.stderr || ''}`;
fs.mkdirSync(path.join(REPO_ROOT, 'qa', 'reports'), { recursive: true });
const logFile = path.join('qa', 'reports', `engine_${Date.now()}.log`);
fs.writeFileSync(path.join(REPO_ROOT, logFile), out);
// Godot's SCRIPT ERROR, Unity's unhandled exceptions, Unreal's script errors: any one fails the gate.
const scriptErrors = (out.match(/SCRIPT ERROR|Unhandled exception|LogScript: Error|Parse Error/gi) || []).length;
// 2.30h (7): a Godot run only loads the scripts its smoke run touches; every .gd must parse on its own too.
let parse = { checked: 0, broken: [] };
// The parse check needs Godot itself (STUDIO_GODOT or godot on the PATH), which may differ from the gate's
// program (a wrapper script). Without one it is skipped with a note; the gate's own run still counts.
const godot = t.engine === 'godot' ? engineBin('godot') : null;
const haveGodot = godot && (fs.existsSync(godot) || onPath(godot));
if (godot && !haveGodot && t.folder && fs.existsSync(path.join(REPO_ROOT, t.folder, 'project.godot'))) console.log(`[engine] note: GDScript parse check skipped: Godot not found (set STUDIO_GODOT)`);
if (haveGodot && t.folder && fs.existsSync(path.join(REPO_ROOT, t.folder, 'project.godot'))) {
  parse = parseCheck(path.join(REPO_ROOT, t.folder), { godot });
  if (parse.error) parse.broken.push({ file: '(godot)', error: parse.error });
  if (parse.broken.length) console.error(`[engine] ${parse.broken.length} GDScript file(s) don't parse:\n${formatBroken(parse)}`);
}
// 2.30h: a Godot gate that only rendered smoke frames checked nothing. When the run reports frames, it must
// also show at least one test script that ran (a "[gate] PASS|FAIL <file>.gd" line or "N test script(s)" with N > 0).
const framesOnly = t.engine === 'godot' && /smoke frames/i.test(out) && !/\[gate\] (?:PASS|FAIL) \S+\.gd/.test(out) && !/\b[1-9]\d* test script\(s\)/.test(out);
if (framesOnly) console.error('[engine] the Godot gate rendered smoke frames but ran no test: frames alone are not a check. Add a test in res://tests/.');
// 2.73.2 (e, B-73): the engine's gate exited 3 with a NOT RUN line (harness/unity.mjs gate: an infrastructure abort,
// free RAM under STUDIO_UNITY_MIN_FREE_GB, machine:heavy busy): nothing was tested, so this gate says "not run", not FAIL.
const notRun = r.status === 3 ? (out.match(/^\[(?:unity|engine-gate|heavy)\] NOT RUN\b[^\n]*/m) || [])[0] : null;
if (notRun) {
  const why = notRun.replace(/^\[[\w-]+\] NOT RUN\s*/, '').slice(0, 300);
  emitEvent({ type: 'qa.engine.not_run', agent: process.env.STUDIO_LOCK_OWNER || 'qa', track: t.track, status: 'warn', msg: `${t.label} gate not run: ${why}` });
  logEngine(`gate NOT RUN: ${why}, log ${logFile}`, process.env.STUDIO_LOCK_OWNER || 'qa');
  console.error(`[engine] NOT RUN ${t.label}: not run: ${why}. Not a failure of the work: run it again later. Log ${logFile}`);
  process.exit(3);
}
const ok = r.status === 0 && scriptErrors === 0 && parse.broken.length === 0 && !framesOnly;
emitEvent({ type: ok ? 'qa.engine.pass' : 'qa.engine.fail', agent: process.env.STUDIO_LOCK_OWNER || 'qa', track: t.track, msg: `${t.label} gate ${ok ? 'passed' : 'failed'} in ${Math.round((Date.now() - start) / 1000)} s${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}` });
logEngine(`gate ${ok ? 'PASS' : 'FAIL'}: exit ${r.status}${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}, log ${logFile}`, process.env.STUDIO_LOCK_OWNER || 'qa');
console[ok ? 'log' : 'error'](`[engine] ${ok ? 'PASS' : 'FAIL'} ${t.label}: exit ${r.status}${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}${framesOnly ? ', frames only (no test ran)' : ''}${parse.checked ? `, ${parse.checked - parse.broken.length}/${parse.checked} GDScript file(s) parse` : ''}. Log ${logFile}`);
process.exit(ok ? 0 : 1);
