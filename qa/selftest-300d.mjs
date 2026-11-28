/**
 * qa/selftest-300d.mjs — 3.00 (d): a "known red" record clears when a later run ran its tests green (or by age when no run
 * can say), stays when they were red again, and never clears on a run that did not run them. The flake record keeps a window
 * of the last 20 land runs: three old reds and twenty greens list nothing; the 3.0-and-older shape is migrated.
 * The modules run in a child process on a temp folder (harness/engine-target-red.mjs, harness/engine-flakes.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest300D({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300d-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the child gets a cut-down environment; it needs Windows' own system variables, which any real shell has.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const evFile = path.join(T, 'events.jsonl');
  const u = fileUrlRelSOf(dir);
  const evs = eventsFileOf(evFile);
  let pn = 0;
  const DAY = 86400000;
  const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();
  // one fresh root per scenario
  const fresh = () => { const r = path.join(T, `root-${++pn}`); fs.mkdirSync(path.join(r, '.studio', 'engine'), { recursive: true }); fs.mkdirSync(path.join(r, '.studio', 'train'), { recursive: true }); return r; };
  const putRed = (r, reds) => fs.writeFileSync(path.join(r, '.studio', 'engine', 'unity-target-red.json'), JSON.stringify({ reds }));
  const redsOf = (r) => { try { return JSON.parse(fs.readFileSync(path.join(r, '.studio', 'engine', 'unity-target-red.json'), 'utf8')).reds; } catch { return []; } };
  const entry = (o = {}) => ({ key: 'A\nB\nC', task: 'T-1', at: iso(10), source: 'full-land', tests: ['A', 'B', 'C'], ...o });
  const probe = (r, code) => {
    const f = path.join(T, `probe-${++pn}.mjs`);
    fs.writeFileSync(f, `import * as R from ${u('harness/engine-target-red.mjs')};\nimport * as F from ${u('harness/engine-flakes.mjs')};\nconst root = ${JSON.stringify(r)};\n${code}`);
    const x = spawnSync(process.execPath, [f], { windowsHide: true, cwd: r, env: { ...clean, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: r }, encoding: 'utf8', timeout: 120000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the temp folder goes at the end */ }
    const l = String(x.stdout || '').split('\n').filter((y) => y.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(x).slice(-1500) }; }
  };
  const seen = (r, o) => probe(r, `console.log(JSON.stringify({ gone: R.targetRedSeen(root, 'unity', ${JSON.stringify(o)}) }));`);
  const line = (r) => probe(r, `console.log(JSON.stringify({ l: R.targetRedLine(root, 'unity') }));`).l;

  try {
    await guard('3.00 (d1) a known red is cleared when a later full land run passed, with one event that says why (fails before this fix: only a green of the same source cleared it, and the full-run source was off)', async () => {
      const r = fresh(); putRed(r, [entry({ source: 'rules' })]);
      const x = seen(r, { source: 'the full land run', green: true, all: true });
      const ev = evs().filter((e) => /target_red_cleared/.test(e.type) && e.task === 'T-1');
      return [x.gone?.length === 1 && redsOf(r).length === 0 && ev.length === 1 && /ran and passed/.test(ev[0].meta?.reason || ''), JSON.stringify({ x, left: redsOf(r), ev: ev.length })];
    });
    await guard('3.00 (d2) a by-name land run that ran every test of the entry clears it; one that ran only some does not (fails before this fix: no road read test names)', async () => {
      const r = fresh(); putRed(r, [entry()]);
      const a = seen(r, { source: 'a land run', green: true, ran: ['A', 'B'] });
      const keptAfterSome = redsOf(r).length === 1;
      const b = seen(r, { source: 'a land run', green: true, ran: ['A', 'B', 'C', 'D'] });
      return [a.gone?.length === 0 && keptAfterSome && b.gone?.length === 1 && redsOf(r).length === 0, JSON.stringify({ a, b })];
    });
    await guard('3.00 (d3) an entry whose tests were red again stays, with its new date (fails before this fix: no date of the last red)', async () => {
      const r = fresh(); putRed(r, [entry({ runs: 3 })]);
      const x = seen(r, { source: 'a land run', green: false, red: ['B', 'Z'] });
      const e = redsOf(r)[0];
      return [x.gone?.length === 0 && e && Date.now() - Date.parse(e.redAt) < 60000 && e.runs === 0, JSON.stringify({ x, e })];
    });
    await guard('3.00 (d4) by age: not cleared before 7 days or before 5 land runs, cleared after both with "not red in N runs since <date>"; engines.<x>.knownRedDays changes the days (fails before this fix: a stale entry stayed for ever)', async () => {
      const r = fresh(); putRed(r, [entry({ at: iso(10), runs: 3 })]);
      const four = seen(r, { source: 'a land run', red: ['Z'] }); // runs 4: too few
      const fewDays = fresh(); putRed(fewDays, [entry({ at: iso(2), runs: 9 })]);
      const young = seen(fewDays, { source: 'a land run', red: ['Z'] }); // 2 days: too young
      const five = seen(r, { source: 'a land run', red: ['Z'] }); // runs 5, 10 days
      const wide = fresh(); putRed(wide, [entry({ at: iso(10), runs: 9 })]);
      const long = seen(wide, { source: 'a land run', red: ['Z'], days: 30 });
      const ev = evs().filter((e) => /target_red_cleared/.test(e.type) && /not red in 5 runs since/.test(e.meta?.reason || ''));
      return [four.gone.length === 0 && young.gone.length === 0 && redsOf(fewDays).length === 1 && five.gone.length === 1 && /^not red in 5 runs since \d{4}-\d\d-\d\d$/.test(five.gone[0].reason) && long.gone.length === 0 && ev.length === 1, JSON.stringify({ four, young, five, long })];
    });
    await guard('3.00 (d5) the status line shows the entry\'s age and source (fails before this fix: only the task and the start time)', async () => {
      const r = fresh(); putRed(r, [entry({ at: iso(9), source: 'full-land' })]);
      const l = line(r);
      return [/Target red: T-1 \(3 test\(s\), from full-land, 9 day\(s\) old/.test(l || ''), String(l)];
    });
    await guard('3.00 (d6) flaky tests: 3 reds then 20 green runs list nothing; 1 red in the last 20 lists the test with its last-red date (fails before this fix: "red in 3 of 62 land runs" for ever)', async () => {
      const r = fresh();
      const x = probe(r, `const cfg = { flakyTests: ['G/T'] }; const red = { status: 'red', failures: ['G/T'] }; const ok = { status: 'pass', full: true };
for (let i = 0; i < 3; i++) F.noteFlakes(root, 'unity', { cfg, r: red });
const withReds = F.flakeLines(root, 'unity');
for (let i = 0; i < 20; i++) F.noteFlakes(root, 'unity', { cfg, r: ok });
const after = F.flakeLines(root, 'unity');
F.noteFlakes(root, 'unity', { cfg, r: red });
for (let i = 0; i < 5; i++) F.noteFlakes(root, 'unity', { cfg, r: ok });
console.log(JSON.stringify({ withReds, after, one: F.flakeLines(root, 'unity') }));`);
      const d = F_date(new Date());
      return [x.withReds?.length === 1 && x.after?.length === 0 && x.one?.length === 1 && new RegExp(`G/T red in 1 of the last 20 land runs \\(last red ${d}\\)`).test(x.one[0]), JSON.stringify(x)];
    });
    await guard('3.00 (d7) the old flake file shape is read as a window: a red inside 7 days is kept, an older one is dropped, and the probe record survives (fails before this fix: the totals were shown as they were)', async () => {
      const r = fresh();
      fs.writeFileSync(path.join(r, '.studio', 'train', 'unity-flakes.json'), JSON.stringify({ tests: { 'G/New': { runs: 62, reds: 3, lastRed: iso(2), at: iso(2), probeRed: { at: iso(2), target: 'abc' } }, 'G/Old': { runs: 62, reds: 3, lastRed: iso(5 + 5), at: iso(10) } }, told: { k: iso(1) } }));
      const x = probe(r, `const cfg = { flakyTests: ['G/New', 'G/Old'] };
const before = F.flakeLines(root, 'unity');
F.noteFlakes(root, 'unity', { cfg, r: { status: 'pass', full: true } });
const rec = F.readFlakes(root, 'unity');
console.log(JSON.stringify({ before, after: F.flakeLines(root, 'unity'), probe: rec.tests['G/New']?.probeRed?.target, told: Object.keys(rec.told), oldWin: rec.tests['G/Old']?.w?.length ?? 0 }));`);
      const onDisk = JSON.parse(fs.readFileSync(path.join(r, '.studio', 'train', 'unity-flakes.json'), 'utf8')).tests['G/New'];
      return [x.before?.length === 1 && /^G\/New red in 1 of the last 1 land runs/.test(x.before[0]) && x.after?.length === 1 && /1 of the last 2 land runs/.test(x.after[0]) && x.probe === 'abc' && x.told?.[0] === 'k' && x.oldWin === 1 && onDisk.runs === undefined && onDisk.reds === undefined, JSON.stringify({ x, onDisk })];
    });
    await guard('3.00 (d8) what must not happen: an entry is never cleared by a run that did not run its tests (a focus run with no names, a red run that did not name them, a run with no tests) or that was red on them (fails before this fix: a green of the same source cleared every entry)', async () => {
      const r = fresh(); putRed(r, [entry(), entry({ task: 'T-2', key: 'k', tests: [] })]);
      const a = seen(r, { source: 'a land run', green: true, ran: [] }); // green, ran nothing by name, not full
      const b = seen(r, { source: 'a land run', green: false, all: true, ran: ['A', 'B', 'C'] }); // not green
      const c = seen(r, { source: 'the rules check', green: true, ran: ['A'], red: ['C'], count: false });
      const d = seen(r, { source: 'a land run', green: true, all: false, ran: ['A', 'B', 'C'], red: ['A'] }); // red on one of them
      const e = redsOf(r);
      return [a.gone.length === 0 && b.gone.length === 0 && c.gone.length === 0 && d.gone.length === 0 && e.length === 2 && e.find((x) => x.task === 'T-1').tests.length === 3, JSON.stringify({ a, b, c, d, e })];
    });
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep takes it */ }
  }
}

const F_date = (d) => `${d.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getUTCMonth()]}`;
