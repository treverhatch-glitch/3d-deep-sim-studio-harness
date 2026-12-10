/**
 * harness/playthrough-perf-record.mjs — the speed probe's record (docs/PLAYTHROUGH.md "The speed probe"):
 * .studio/perf/<id>/ manifest.json, windows.jsonl (one normalised window a line), chart.png and findings/<fid>/
 * (finding.json and a copy of the chart). The machine's id, the baseline (the newest quiet passing run on the same
 * machine and scenario, at 1x, not forced), findings into board tasks the way a playthrough's are
 * (harness/playthrough-work.mjs matchOpen, taskTitle), and the lines `perf`, `perf show` and `perf compare` print.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { STUDIO_STATE_DIR, REPO_ROOT } from './event.mjs';
import { readJson, writeJson, appendLine } from './fsafe.mjs';
import { stampId, relPosix } from './helpers.mjs';
import { addTask } from './task.mjs';
import { matchOpen, taskTitle } from './playthrough-work.mjs';
import { checkLine } from './playthrough-perf-judge.mjs';

export const perfDir = () => path.join(STUDIO_STATE_DIR, 'perf');
export const recDir = (id) => path.join(perfDir(), String(id));
export const ID_RE = /^pf-[0-9]{8}-[0-9]{6}-[a-z0-9]{3,8}$/;
export const newId = () => `pf-${stampId()}-${crypto.randomBytes(3).toString('hex')}`;
export const readManifest = (id) => (ID_RE.test(String(id || '')) ? readJson(path.join(recDir(id), 'manifest.json'), null) : null);
export const writeManifest = (m) => writeJson(path.join(recDir(m.id), 'manifest.json'), m);
export const appendWindow = (id, w) => appendLine(path.join(recDir(id), 'windows.jsonl'), JSON.stringify(w));

/** This machine's id: a hash of what does not change between runs on it (host, OS, CPU, threads, memory). */
export function machineId() {
  const cpus = os.cpus() || [];
  const parts = [os.hostname(), process.platform, os.arch(), cpus[0]?.model || '', cpus.length, Math.round(os.totalmem() / 2 ** 30)];
  return `m-${crypto.createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 12)}`;
}

/** Every record, newest first. */
export function listRecords() {
  let names = [];
  try { names = fs.readdirSync(perfDir()).filter((x) => ID_RE.test(x)); } catch { return []; }
  return names.map(readManifest).filter(Boolean).sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

/** The run a new one is compared with: the newest quiet passing run on the same machine and scenario, at 1x, not forced. */
export function baselineFor(m) {
  return listRecords().find((r) => r.id !== m.id && r.quiet === true && r.passed === true && r.forced !== true && Number(r.speed) === 1
    && r.machine === m.machine && r.key === m.key) || null;
}

/** The commits between two builds when both are commits this checkout knows, else null. */
export function commitsBetween(a, b) {
  if (![a, b].every((x) => /^[0-9a-f]{7,40}$/i.test(String(x || '')))) return null;
  const r = spawnSync('git', ['log', '--oneline', '-n', '20', `${a}..${b}`], { cwd: REPO_ROOT, encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout).trim().split('\n').filter(Boolean) : null;
}

/** Save the findings and file each as a board task (or match an open one). [{ fid, task, matched?, error? }]. */
export function fileFindings(m, list) {
  const out = [];
  list.forEach((f0, k) => {
    const fid = `f${String(k + 1).padStart(3, '0')}`;
    const dir = path.join(recDir(m.id), 'findings', fid);
    const f = { fid, run: m.id, kind: 'perf', by: 'harness', build: m.build, machine: m.machine, chart: 'chart.png',
      at: new Date().toISOString(), ...f0 };
    fs.mkdirSync(dir, { recursive: true });
    try { fs.copyFileSync(path.join(recDir(m.id), 'chart.png'), path.join(dir, 'chart.png')); } catch { /* no chart: the finding stands */ }
    const same = matchOpen(f);
    let task = same?.id || null; let error = '';
    if (!same) {
      const bundle = relPosix(REPO_ROOT, dir);
      const look = f.next === 'investigate';
      const t = addTask({ title: taskTitle(f, bundle), role: look ? 'playtester' : 'builder', priority: f.sev, agent: 'playthrough',
        meta: { type: look ? 'playtest' : 'bug', promoted: true, origin: 'harness',
          perf: { run: m.id, finding: fid, bundle, atSec: f.atSec ?? null } } });
      task = t?.id || null;
      if (!task) error = t?.message || 'not filed';
    }
    writeJson(path.join(dir, 'finding.json'), { ...f, task, ...(same ? { matched: true } : {}) });
    out.push({ fid, task, matched: Boolean(same), error, title: f.title });
  });
  return out;
}

const given = (v, unit = '') => (v === null || v === undefined ? 'not given' : `${v}${unit}`);
const NO_DISPLAY = '  rendered: false: a batch run with no display. Its frame times are not about the picture: not judged.';

/** What a person reads about a record: the verdict, the numbers, the checks, the worst window, the comparison. */
export function reportLines(m) {
  const s = m.summary || {}; const fm = s.frameMs || {}; const pk = s.peak || {}; const d = s.draw || {};
  const word = { pass: 'PASS', warn: 'WARNING', fail: 'FAIL' }[m.verdict] || String(m.verdict).toUpperCase();
  const lines = [`Perf ${m.id} (${m.scenarioText}, ${m.minutes} min at ${m.speed}x, build ${given(m.build ?? null)},` +
    ` machine ${m.machine}): ${word}`];
  lines.push(m.rendered === false ? NO_DISPLAY : `  rendered: ${given(m.rendered ?? null)}`);
  if (m.speed > 1) lines.push(`  sped up ${m.speed}x (--force): not a frame-rate measure; frame times not judged.`);
  lines.push(m.quiet ? '  quiet: yes' : `  quiet: no (${(m.quietWhy || []).join('; ')}): never used as a baseline`);
  lines.push(`  frames ${given(s.frames)} over ${given(s.seconds, ' s')}, fps ${given(s.fps)}; frame ms mean ${given(fm.mean)},` +
    ` p50 ${given(fm.p50)}, p95 ${given(fm.p95)}, p99 ${given(fm.p99)}, max ${given(fm.max)}`);
  lines.push(`  memory peak: total ${given(pk.totalMb, ' MB')}, managed ${given(pk.managedMb, ' MB')}, gpu ${given(pk.gpuMb, ' MB')};` +
    ` GC allocation per frame ${given(s.gcAllocKbPerFrame, ' KB')}`);
  lines.push(`  draw calls ${given(d.calls)}, batches ${given(d.batches)}, triangles ${given(d.triangles)} (most in a frame)`);
  for (const c of m.checks || []) lines.push(checkLine(c));
  const w = m.worst;
  if (w) {
    const step = w.step ? `, replay to step ${w.step}` : '';
    lines.push(`  worst window: ${given(w.fromSec)} to ${given(w.toSec, ' s')} (${w.wallAt || 'time not known'})${step}:` +
      ` p95 ${given(w.p95, ' ms')}, ${w.hitches ?? 0} hitch(es)`);
  }
  if (!m.baseline) lines.push('  no quiet passing run of this scenario on this machine to compare with');
  else {
    const n = m.regressions?.length || 0;
    lines.push(`  compared with ${m.baseline} (build ${given(m.baselineBuild ?? null)}, this machine):` +
      ` ${n ? `${n} number(s) worse by more than ${m.regressPct}%` : `nothing worse by more than ${m.regressPct}%`}`);
  }
  for (const r of m.regressions || []) lines.push(`    ${r.label}: ${r.was} then ${r.now} (+${r.pct}%)`);
  if (m.chart) lines.push(`  chart: ${m.chart}`);
  for (const f of m.filed || []) {
    const where = f.matched ? `matches open task ${f.task}` : f.task ? `filed as ${f.task}` : `NOT FILED: ${f.error}`;
    lines.push(`  ${f.fid}: ${f.title}: ${where}`);
  }
  return lines;
}

/** `perf compare <a> <b>`: the two runs' numbers side by side. */
export function compareLines(a, b) {
  const A = readManifest(a); const B = readManifest(b);
  if (!A || !B) return { code: 1, lines: [`No perf record ${!A ? a : b}.`] };
  const rows = [['frame ms mean', 'frameMs.mean'], ['frame ms p95', 'frameMs.p95'], ['frame ms p99', 'frameMs.p99'],
    ['frame ms max', 'frameMs.max'], ['hitches per minute', 'hitches.perMin'], ['memory peak MB', 'peak.totalMb'],
    ['growth MB per 10 min', 'growth.mbPer10Min']];
  const get = (m, p) => p.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), m.summary);
  const lines = [`${A.id} (build ${A.build ?? '?'}, ${A.machine}) against ${B.id} (build ${B.build ?? '?'}, ${B.machine})`];
  if (A.machine !== B.machine) lines.push('  Two machines: the numbers are not comparable as a regression.');
  for (const [label, p] of rows) lines.push(`  ${label}: ${given(get(A, p) ?? null)} | ${given(get(B, p) ?? null)}`);
  lines.push(`  start to first answer s: ${given(A.startupSec)} | ${given(B.startupSec)}`);
  return { code: 0, lines };
}
