#!/usr/bin/env node
// Weighted landing score (Patch, 2026-11-05, Hatch's ask): a landed task's difficulty points, from what it changed.
// Usage: node scripts/landing-score.mjs [--since 2026-11-01] [--t0 2026-11-05T08:02:00Z] [--md out.md]
//
// Points per task (1-8):
//   base by code lines changed (game/harness source; not tests, goldens, replays, regressions, studio/, docs):
//     0-30 -> 1, 31-120 -> 2, 121-350 -> 3, 351-800 -> 4, 801+ -> 5
//   +1 if it touches shared sim code (game/hatchfield/src/game/sim.ts, negotiationBridge, career/, economy/)
//   +1 if it adds real test coverage (>= 40 test lines)
//   +1 if it re-pins goldens/regressions or a protected file (owner-reviewed behaviour change)
//   test-only / flake fixes (<= 5 code lines) cap at 2; docs/studio-only tasks score 0.5.
// Each train "land T-x" commit's change is first-parent^..commit.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const args = process.argv.slice(2);
const flag = (n, d) => { const i = args.indexOf(n); return i >= 0 ? args[i + 1] : d; };
const since = flag('--since', '2026-11-01');
const t0 = flag('--t0', null);
const mdOut = flag('--md', null);
const git = (...a) => spawnSync('git', a, { encoding: 'utf8', maxBuffer: 64 << 20 }).stdout;

// Landings come from the harness's own events (task.train.landed / task.train.done "landed T-a, T-b"), because a
// fast-forward landing leaves no "train ...: land T-x" commit on main's first-parent line.
const evFile = process.env.LANDING_EVENTS || '.studio/events.jsonl';
const lands = [];
const seen = new Set();
// 2.79 rotates .studio/events.jsonl into .studio/events-<ts>.jsonl: read the rotated files first, then the live one.
const evFiles = process.env.LANDING_EVENTS ? [evFile] : [...fs.readdirSync('.studio').filter((f) => /^events-.*\.jsonl$/.test(f)).sort().map((f) => `.studio/${f}`), evFile];
for (const line of evFiles.flatMap((f) => fs.readFileSync(f, 'utf8').split(/\r?\n/))) {
  const unity = line.includes('"task.train.unity.landed"');
  if (!unity && !line.includes('"task.train.landed"')) continue; // EVENT_LINE_LOOP
  let e; try { e = JSON.parse(line); } catch { continue; }
  if (Date.parse(e.ts) < Date.parse(since)) continue;
  // Unity trains: count only the lanes that actually landed (meta.lanes), never IDs quoted in the message.
  const ids = unity ? (Array.isArray(e.meta?.lanes) ? e.meta.lanes : []) : (String(e.msg || '').split('):').pop().match(/T-\d+/g) || []);
  for (const task of ids) {
    if (seen.has(task)) continue; seen.add(task);
    lands.push({ at: e.ts, train: (e.meta && e.meta.train) || String(e.msg).split(':')[0], task });
  }
}
const isTest = (f) => /\.(test|spec|e2e\.test|perf\.test)\.[tj]sx?$/.test(f) || /\/tests?\//.test(f);
const isData = (f) => /^qa\/(golden|regressions)\//.test(f) || /\/replays\//.test(f) || /tests\/sim\/.*\.json$/.test(f);
const isNotes = (f) => /^studio\//.test(f) || /^docs\//.test(f) || /\.md$/.test(f);
const shared = (f) => /src\/game\/sim\.ts$|negotiationBridge\.ts$|src\/career\/|src\/economy\//.test(f);
const protectedLike = (f) => /^qa\/(golden|regressions)\//.test(f) || /qa\.mjs$|studio\.gates\.json$|vite\.config\.ts$/.test(f);

function score(l) {
  // every non-merge commit on main tagged for this task (Studio-Task trailer or a "T-x:" subject)
  const out = git('log', 'main', '--no-merges', '--format=', '--numstat', '-E', `--grep=^Studio-Task: ${l.task}$|^${l.task}[: ]`);
  let code = 0, test = 0, files = 0, sharedHit = false, pinned = false, notesOnly = true;
  for (const row of out.split('\n').filter(Boolean)) {
    const [a, d, f] = row.split('\t');
    const n = (Number(a) || 0) + (Number(d) || 0);
    files++;
    if (!isNotes(f)) notesOnly = false;
    if (protectedLike(f)) pinned = true;
    if (isData(f) || isNotes(f)) continue;
    if (isTest(f)) test += n; else { code += n; if (shared(f)) sharedHit = true; }
  }
  if (notesOnly) return { ...l, code, test, files, pts: 0.5, why: 'docs/studio only' };
  let pts = code <= 30 ? 1 : code <= 120 ? 2 : code <= 350 ? 3 : code <= 800 ? 4 : 5;
  const why = [`${code} code lines`];
  if (sharedHit) { pts++; why.push('shared sim'); }
  if (test >= 40) { pts++; why.push(`${test} test lines`); }
  if (pinned) { pts++; why.push('re-pins goldens/protected'); }
  if (code <= 5 && test > 0) { pts = Math.min(pts, 2); why.push('test-only fix (cap 2)'); }
  return { ...l, code, test, files, pts, why: why.join(', ') };
}

const rows = lands.map(score);
const byDay = {};
for (const r of rows) {
  const d = new Date(Date.parse(r.at) + 7 * 3600000).toISOString().slice(0, 10); // Hatch's local day (UTC+7)
  byDay[d] ||= { trains: new Set(), tasks: 0, pts: 0 };
  byDay[d].trains.add(r.train); byDay[d].tasks++; byDay[d].pts += r.pts;
}
const lines = [];
lines.push('| day | trains | tasks | points | points/task |', '|---|---|---|---|---|');
for (const [d, v] of Object.entries(byDay).sort()) lines.push(`| ${d} | ${v.trains.size} | ${v.tasks} | ${v.pts} | ${(v.pts / v.tasks).toFixed(1)} |`);
if (t0) {
  const since0 = rows.filter((r) => Date.parse(r.at) >= Date.parse(t0));
  const hrs = (Date.now() - Date.parse(t0)) / 3600000;
  const pts = since0.reduce((s, r) => s + r.pts, 0);
  lines.push('', `Since T0 ${t0}: ${since0.length} tasks, ${pts} points in ${hrs.toFixed(1)} h = ${(pts / hrs).toFixed(2)} points/h`);
  lines.push('', '| task | points | why |', '|---|---|---|');
  for (const r of since0) lines.push(`| ${r.task} | ${r.pts} | ${r.why} |`);
}
const text = lines.join('\n');
console.log(text);
if (mdOut) fs.writeFileSync(mdOut, `# Weighted landing score\n\nGenerated ${new Date().toISOString()} by scripts/landing-score.mjs (points 1-8 per task; see the script header).\n\n${text}\n`);
