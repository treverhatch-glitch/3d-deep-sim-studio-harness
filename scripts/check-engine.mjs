#!/usr/bin/env node
/**
 * scripts/check-engine.mjs — the engine track's gate: run the engine's own headless tests and smoke run.
 *
 *   npm run engine:gate
 *
 * The harness only needs the exit code and the log (and screenshots, if the engine's gate writes any
 * under engine/<game>/captures/). The command comes from engine/<game>/engine.json ("gate"). No engine track: passes with a note. The engine isn't installed:
 * fails with what to install (this gate is optional in studio/gates.json until a track exists).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, emitEvent } from '../harness/event.mjs';
import { readTrack, ENGINES, engineBin, engineCommand, logEngine } from '../harness/engine.mjs';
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
// The program the gate runs: the engine, or whatever engine.json names.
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
// Unhandled exceptions and script errors: any one fails the gate.
const scriptErrors = (out.match(/SCRIPT ERROR|Unhandled exception/gi) || []).length;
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
const ok = r.status === 0 && scriptErrors === 0;
emitEvent({ type: ok ? 'qa.engine.pass' : 'qa.engine.fail', agent: process.env.STUDIO_LOCK_OWNER || 'qa', track: t.track, msg: `${t.label} gate ${ok ? 'passed' : 'failed'} in ${Math.round((Date.now() - start) / 1000)} s${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}` });
logEngine(`gate ${ok ? 'PASS' : 'FAIL'}: exit ${r.status}${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}, log ${logFile}`, process.env.STUDIO_LOCK_OWNER || 'qa');
console[ok ? 'log' : 'error'](`[engine] ${ok ? 'PASS' : 'FAIL'} ${t.label}: exit ${r.status}${scriptErrors ? `, ${scriptErrors} script error(s)` : ''}. Log ${logFile}`);
process.exit(ok ? 0 : 1);
