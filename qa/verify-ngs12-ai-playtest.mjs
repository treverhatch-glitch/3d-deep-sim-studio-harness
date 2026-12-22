#!/usr/bin/env node
/**
 * qa/verify-ngs12-ai-playtest.mjs — PR-13: the daily AI playtest plays a promoted build through the playthrough lane. Runs
 * the real program in a copy of the harness against a stand-in game (qa/fixtures/playthrough-bridge.mjs) launched through
 * the heavy lock: a clean run, a game that crashes, a refused launch, the script's rules, and the nightly tick.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { pinnedMachine } from './kit.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;
const results = [];
async function check(id, name, fn) {
  let detail = '';
  try { await fn(); } catch (err) { detail = err?.message || String(err); }
  results.push(!detail);
  if (detail) console.error(`FAIL ${id}: ${name} -> ${detail}`); else console.log(`PASS ${id}: ${name}`);
}
const assert = (cond, msg) => { if (!cond) throw new Error(typeof msg === 'string' ? msg : JSON.stringify(msg)); };
const write = (f, v) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2)); };

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pr13-'));
const dir = path.join(T, 'studio-copy');
const SKIP = /^(\.git|node_modules|\.studio|\.lanes|engine|web|bench)(\/|$)/;
fs.cpSync(ROOT, dir, { recursive: true, filter: (s) => !SKIP.test(path.relative(ROOT, s).split(path.sep).join('/')) });
fs.cpSync(path.join(ROOT, 'qa', 'fixtures', 'studio'), path.join(dir, 'studio'), { recursive: true });

const scene = { build: 'abc1234def', caps: ['ping', 'ui', 'shot', 'dump', 'press', 'wait', 'save', 'perf', 'quit'], counters: { money: 100, buildings: 0 },
  buttons: [{ name: 'expand', rect: [4, 30, 16, 10], image: 'ok', on: { counters: { money: -1, buildings: 1 } } }],
  entities: [{ id: 'cart', kind: 'cart', state: 'moving', pos: [2, 1, 0], vel: [0.1, 0, 0] }] };
write(path.join(T, 'scene.json'), scene);
// The stand-in game: its own log, then the bridge; --die <s> ends it with exit code 7.
write(path.join(T, 'Game Build', 'game.mjs'), `import fs from 'node:fs';
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : ''; };
fs.writeFileSync(arg('--log'), 'game booted\\n' + process.argv.join(' ') + '\\n');
if (Number(arg('--die'))) setTimeout(() => { fs.appendFileSync(arg('--log'), 'Crash!!! signal 11\\n'); process.exit(7); }, Number(arg('--die')) * 1000);
await import(${JSON.stringify(url(ROOT, 'qa/fixtures/playthrough-bridge.mjs'))});
`);
write(path.join(dir, 'studio', 'playthrough.json'), { box: '.studio/pt-box', project: '.', seed: 7, startModes: ['new'], launch: 'unused',
  answerWaitSec: 3, pingWaitSec: 40, saveEvery: 0 });
write(path.join(dir, 'studio', 'daily.json'), [{ cmd: 'press', name: 'expand' }, { cmd: 'wait', ticks: 5 }, { waitSec: 0.5 }]);
const launch = (die = 0) => `node {exe} --box {box} --seed {seed} --start {start} --log {log} --scene ${path.join(T, 'scene.json')} --die ${die}`;
const gameJson = path.join(dir, 'studio', 'game.json');
const base = fs.existsSync(gameJson) ? JSON.parse(fs.readFileSync(gameJson, 'utf8')) : {};
const setGame = (aiPlaytest) => write(gameJson, { ...base, engines: { ...(base.engines || {}),
  unity: { ...(base.engines?.unity || {}), playtest: { dir: path.join(T, 'play'), nightly: true, aiPlaytest } } } });
write(path.join(dir, '.studio', 'engine', 'unity-playtest.json'), { last: { exe: path.join(T, 'Game Build', 'game.mjs'), commit: 'abc1234def', folder: 'x' } });

const env = (extra = {}) => {
  const e = { ...process.env, ...pinnedMachine(), STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 40, commitUsedGb: 10, commitLimitGb: 64 }),
    STUDIO_HEAVY_SLOTS: '0', STUDIO_LOCK_OWNER: 'qa-daily', ...extra };
  for (const k of Object.keys(e)) if (/^GIT_/.test(k) || k === 'STUDIO_MAIN_ROOT') delete e[k];
  return e;
};
const run = (args, extra) => {
  const r = spawnSync(process.execPath, ['harness/ai-playtest.mjs', '--json', ...args], { cwd: dir, encoding: 'utf8', env: env(extra), timeout: 240000, windowsHide: true });
  let j = null;
  try { j = JSON.parse(`${r.stdout}`.trim() || `${r.stderr}`.trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { /* the caller asserts j */ }
  return { code: r.status, j, text: `${r.stdout}${r.stderr}`.slice(-1500) };
};
const jobs = () => { const d = path.join(dir, '.studio', 'heavy', 'jobs'); return fs.existsSync(d) ? fs.readdirSync(d).length : 0; };

try {
  await check('PR13-01', 'a promoted build is played through the playthrough lane: hashed steps, shots, its own log, a report', async () => {
    setGame({ enabled: true, durationMin: 0.12, seed: 3, script: 'studio/daily.json', launch: launch(), uploadDir: path.join(T, 'up') });
    const r = run([]);
    assert(r.code === 0 && r.j?.ok, r.text);
    const rec = path.join(dir, r.j.record);
    const steps = fs.readFileSync(path.join(rec, 'steps.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    const man = JSON.parse(fs.readFileSync(path.join(rec, 'manifest.json'), 'utf8'));
    assert(steps.some((s) => s.cmd === 'press' && s.args.name === 'expand') && steps.every((s) => s.hash && s.shot), steps.slice(0, 2));
    assert(man.chainOk === true && man.ended && man.seed === 3 && jobs() === 1, man);
    const log = fs.readFileSync(path.join(rec, 'game.log'), 'utf8');
    assert(/game booted/.test(log) && !/-batchmode/.test(log), log);
    assert(path.basename(r.j.reportMd).endsWith('-abc1234-playtest-report.md') && /# AI playtest .*PASS/.test(fs.readFileSync(r.j.reportMd, 'utf8')), r.j.reportMd);
    assert(r.j.perf?.summary?.frameMs?.p95 === 18 && r.j.curve.length > 0 && r.j.shots === steps.length, r.j.perf);
    assert(fs.readdirSync(r.j.uploaded).filter((f) => f.endsWith('.png')).length === steps.length, r.j.uploaded);
  });

  await check('PR13-02', 'a game that dies is a failed run with its exit code, the end of its log and a P0 task, long before the time is up', async () => {
    setGame({ enabled: true, durationMin: 5, script: 'studio/daily.json', launch: launch(4) });
    const t0 = Date.now();
    const r = run([]);
    assert(r.code === 1 && r.j && !r.j.ok && /exit code 7/.test(r.j.why.join()), r.text);
    assert(/Crash!!! signal 11/.test(r.j.logTail) && Date.now() - t0 < 120000, { tail: r.j.logTail, ms: Date.now() - t0 });
    const f = r.j.findings.find((x) => x.sev === 'P0');
    assert(f?.task && fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8').includes(f.task), r.j.findings);
  });

  await check('PR13-03', 'too little free RAM, or a figure that cannot be read, starts nothing and says why', async () => {
    setGame({ enabled: true, durationMin: 0.1, launch: launch() });
    const before = jobs();
    const low = run([], { STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 3, commitUsedGb: 10, commitLimitGb: 64 }) });
    assert(low.code === 1 && /free RAM 3 GB is under 6 GB/.test(low.j?.refused || ''), low.text);
    const unknown = run([], { STUDIO_MACHINE_SCAN: 'off' });
    assert(unknown.code === 1 && /availRamGb unknown/.test(unknown.j?.refused || ''), unknown.text);
    assert(jobs() === before, `${jobs() - before} heavy job(s) started`);
    const { admitLaunch } = await import(url(ROOT, 'harness/ai-playtest.mjs'));
    const fits = { guard: () => null, headroom: () => ({ availRamGb: 30, commitHeadroomGb: 30, commitApplies: true }), disk: () => ({ ok: true }) };
    const ask = (o) => admitLaunch({ root: dir, kind: 'gpu-playtest', ...fits, ...o });
    assert(ask({}).ok && !ask({ guard: () => ({ ok: false, why: 'land' }) }).ok && !ask({ disk: () => ({ ok: false, why: 'disk' }) }).ok
      && !ask({ kind: 'no-such-kind' }).ok, 'the land guard, the disk floor and an unknown kind must each refuse');
  });

  await check('PR13-04', 'settings: a launch without {exe} or {log}, a sped-up script or a missing build is refused by name', async () => {
    const refused = (ai, re, args = []) => { setGame(ai); const r = run(args); assert(r.code === 1 && re.test(r.j?.refused || ''), `${re}: ${r.text}`); };
    refused({ enabled: true, launch: 'game {box}' }, /launch .*is not a command with \{exe\}, \{box\} and \{log\}/);
    refused({ enabled: true }, /has no \{exe\}, \{box\}, \{log\}/);
    write(path.join(dir, 'studio', 'fast.json'), [{ cmd: 'speed', x: 4 }]);
    refused({ enabled: true, launch: launch(), script: 'studio/fast.json' }, /runs to its end at 1x/);
    refused({ enabled: true, launch: launch() }, /No promoted build/, ['--exe', path.join(T, 'gone.exe')]);
    const { default: fragment } = await import(url(ROOT, 'harness/config-schemas/playtest.mjs'));
    const of = (a) => fragment.validate({ engines: { unity: { playtest: { aiPlaytest: a } } } });
    assert(!of({ enabled: true, durationMin: 20, launch: launch() }).length && !fragment.validate({}).length, of({ launch: launch() }));
    assert(of({ durationMin: 0, upload: true }).length === 2, of({ durationMin: 0, upload: true }));
  });

  await check('PR13-05', 'the nightly tick starts one program per engine: the AI playtest when it is on, else the promote alone', async () => {
    const probe = path.join(dir, 'probe-nightly.mjs');
    write(probe, `import cp from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
const seen = [];
cp.spawn = (_c, args) => { seen.push(args.map((a) => a.split(/[\\\\/]/).pop())); return { pid: 1, unref() {} }; };
syncBuiltinESMExports();
const { nightlyPlaytests } = await import('./harness/playtest.mjs');
nightlyPlaytests();
console.log(JSON.stringify(seen));
`);
    const tick = (ai) => { setGame(ai); const r = spawnSync(process.execPath, [probe], { cwd: dir, encoding: 'utf8', env: env(), windowsHide: true }); return r.stdout.trim() || r.stderr; };
    assert(tick({ enabled: true, launch: launch() }) === '[["ai-playtest.mjs","--engine","unity","--promote"]]', tick({ enabled: true }));
    assert(tick({ enabled: false }) === '[["playtest.mjs","--engine","unity","--if-moved"]]', tick({ enabled: false }));
  });
} finally {
  try { fs.rmSync(T, { recursive: true, force: true }); } catch (err) { console.error(`the temp folder stays: ${err.message}`); }
}
const passed = results.filter(Boolean).length;
console.log(`\nPR-13 verify summary: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
