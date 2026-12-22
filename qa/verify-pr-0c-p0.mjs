#!/usr/bin/env node
/**
 * qa/verify-pr-0c-p0.mjs — no train beside a lanes refresh, Play greens a restart keeps, agent messages with receipts,
 * upgrade conflicts that are no edits, tool calls as signs of life, the second engine gate's floors. Real functions, real
 * child processes, temp repos. A check of a call another file must make is SKIP (not run) until that file makes it.
 * Run: node qa/verify-pr-0c-p0.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr-0c-')));
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_)/.test(k)) delete process.env[k];
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
const imp = (rel, base = REPO) => import(pathToFileURL(path.join(base, rel)).href);
const J = JSON.stringify;
let pass = 0; let total = 0; let notRun = 0;
async function check(id, what, fn) {
  total += 1;
  let ok = false; let detail = '';
  try { [ok, detail] = await fn(); } catch (e) { detail = `THREW ${e?.stack || e}`; }
  if (ok) pass += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof detail === 'string' ? detail : J(detail)).slice(0, 1800)}`);
}
/** check, when `file` holds `word` (the wiring is in); else SKIP, said and counted as not run. */
async function wired(file, word, id, what, fn) {
  if (fs.readFileSync(path.join(REPO, file), 'utf8').includes(word)) return check(id, what, fn);
  notRun += 1;
  return console.log(`SKIP ${id}: ${file} does not call ${word} yet (the lead wires it): ${what}`);
}
const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' };
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'core.autocrlf=false', ...a], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...ident } });
  return { ...r, out: String(r.stdout || '').trim() };
};
const put = (f, text = 'x\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (f) => fs.readFileSync(f, 'utf8');
const commit = (dir, msg) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', msg, '--no-verify'); return git(dir, 'rev-parse', 'HEAD').out; };
const HOUR = 3600000;

// ---- 1. INV-0C.1: no train beside an upgrade or its lanes refresh ----
await check('0C-1', 'train auto and runUnityTrain refuse beside a live lanes refresh or upgrade lock, and not once its process is dead', async () => {
  const I = await imp('harness/train-invariants.mjs');
  const { trainAuto } = await imp('harness/train-auto.mjs');
  const { runUnityTrain } = await imp('harness/unity-train.mjs');
  const root = path.join(TMP, 'window');
  put(path.join(root, 'studio', 'game.json'), '{}');
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  const ask = async () => ({ auto: trainAuto(root, {}).on, code: (await runUnityTrain({ root, engine: 'unity', log: () => {} })).code || null });
  I.recordRefresh(root, child.pid);
  const live = await ask();
  child.kill();
  await new Promise((done) => { child.on('exit', done); });
  const dead = await ask();
  let locked;
  await I.withUpgradeLock(root, {}, async () => { locked = await ask(); });
  const no = 'NO_TRAIN_DURING_UPGRADE';
  return [!live.auto && live.code === no && dead.auto && dead.code !== no && !locked.auto && locked.code === no, { live, dead, locked }];
});

// ---- 2. what a restart keeps ----
const T = await imp('harness/train-restart.mjs');
const FOCUS = { smoke: 'Smoke', map: [{ match: '^Assets/(\\w+)/', filter: 'Play.$1' }], ignore: ['^docs/'], view: ['\\.shader$'] };
/** A studio and an engine repo with a lane per folder: lanes.a changes Assets/A/x.cs, and so on. */
function trainRig(name, extra = {}) {
  const root = path.join(TMP, name, 'studio-root'); const repo = path.join(TMP, name, 'engine');
  put(path.join(root, 'studio', 'game.json'), J({ engines: { unity: { cwd: repo, target: 'main', play: { focus: FOCUS }, ...extra } } }));
  put(path.join(repo, 'README.md')); git(repo, 'init', '-q', '-b', 'main');
  const target = commit(repo, 'init');
  const lane = (task, ...files) => {
    git(repo, 'checkout', '-q', '-b', task, 'main');
    for (const f of files) put(path.join(repo, f), `${task}\n`);
    const head = commit(repo, task);
    git(repo, 'checkout', '-q', 'main');
    return { task, head };
  };
  const log = [];
  const o = (lanes) => ({ root, engine: 'unity', repo, target, lanes, log: (m) => log.push(m) });
  const note = (lanes, filter = 'Play.A;Play.B;Smoke', stages = [{ name: 'play', status: 'pass', seconds: 540 }], play = { mode: 'focus', filter }, quarantine) =>
    T.notePlayGreen(root, 'unity', { train: 'P1', target, lanes, run: { stages, play }, quarantine });
  return { root, repo, target, lane, note, log, o, pick: (lanes, filter) => T.playReused(o(lanes), { mode: 'focus', filter, why: 'w' }) };
}
await check('0C-2a', 'a green Play filter the removed lane did not touch is left out of the restart; a touched one and the smoke run', async () => {
  const s = trainRig('play');
  const [a, b, c] = [s.lane('T-1', 'Assets/A/x.cs'), s.lane('T-2', 'Assets/B/x.cs'), s.lane('T-3', 'Assets/B/y.cs')];
  s.note([a, b, c]);
  const r = s.pick([a, b], 'Play.A;Play.B;Smoke');
  const same = s.pick([a, b, c], 'Play.A;Play.B;Smoke');
  return [r.mode === 'focus' && r.filter === 'Play.B;Smoke' && r.kept.join() === 'Play.A' && /train P1/.test(r.why)
    && same.mode === 'skip' && same.filter === '', { r, same }];
});
await check('0C-2b', 'nothing is kept: a file no map entry takes, an added or moved lane, a red Play stage, another target, a changed quarantine, the switch off', async () => {
  const out = {};
  const run = (name, { files = ['Assets/B/y.cs'], extra, stages, before = (x) => x, now, quarantine } = {}) => {
    const s = trainRig(`play-${name}`, extra);
    const [a, b, c] = [s.lane('T-1', 'Assets/A/x.cs'), s.lane('T-2', 'Assets/B/x.cs'), s.lane('T-3', ...files)];
    s.note([a, b, c], undefined, stages, undefined, quarantine);
    const lanes = before([a, b], s) || [a, b];
    out[name] = T.playReused({ ...s.o(lanes), ...(name === 'target' ? { target: a.head } : {}) }, { mode: 'focus', filter: 'Play.A;Smoke', why: 'w' }, now ? { now } : {}).filter;
  };
  run('kept');
  run('unmapped', { files: ['ProjectSettings/x.asset'] });
  run('added', { before: (l, s) => [...l, s.lane('T-9', 'Assets/Z/z.cs')] });
  run('moved', { before: ([a, b], s) => [a, { ...b, head: s.target }] });
  run('red', { stages: [{ name: 'play', status: 'fail', seconds: 9 }] });
  run('target');
  run('off', { extra: { restartReuse: false } });
  run('old', { now: () => Date.now() + 7 * HOUR });
  run('trainQuarantine', { quarantine: ['Play.A.T'] }); // the green run left out a test this one runs
  run('quarantine', { before: (l, s) => {
    const f = path.join(s.root, 'studio', 'game.json'); const j = JSON.parse(read(f));
    j.engines.unity.quarantine = [{ test: 'Play.A.T', by: 'x', why: 'y', at: new Date().toISOString(), until: new Date(Date.now() + HOUR).toISOString() }];
    put(f, J(j)); return l;
  } });
  const { kept, ...rest } = out;
  return [kept === 'Smoke' && Object.values(rest).every((f) => f === 'Play.A;Smoke'), out];
});
await check('0C-2c', 'a restart says one line in the train log and the Studio Status: reason, rules and play kept/total, minutes, parent', async () => {
  const s = trainRig('line');
  const [a, b, c] = [s.lane('T-1', 'Assets/A/x.cs'), s.lane('T-2', 'Assets/B/x.cs'), s.lane('T-3', 'Assets/B/y.cs')];
  const parts = Object.fromEntries(['A', 'B'].map((n) => [`shard|own:${n}|loose:1`, { status: 'pass', filter: `F~${n}`, train: 'P1', seconds: 120 }]));
  put(path.join(s.root, '.studio', 'engine', 'unity-rules.json'), J({ trees: {}, runs: [], parts }));
  const cfg = { shards: { keep: 'reads', filters: [], rest: '' }, focus: { map: ['A', 'B'].map((n) => ({ match: `^Assets/${n}/`, filter: `F~${n}` })) } };
  const at = (id, lanes) => T.restartReuseAt({ ...s.o(lanes), id, tip: s.target, cfg }, { keysAt: () => ({ 'F~A': 'shard|own:A|loose:2', 'F~B': 'shard|own:B|loose:2' }) });
  at('P1', [a, b, c]); s.note([a, b, c]);
  const quiet = s.log.length;
  at('P2', [a, b]);
  const ev = read(process.env.AGENT_EVENTS_FILE).trim().split('\n').map((l) => JSON.parse(l));
  const { truthFacts } = await imp('harness/status-truth.mjs');
  const fact = truthFacts(null, { workers: [], events: ev, now: Date.now() }).restartReuse;
  const stale = truthFacts(null, { workers: [], events: ev, now: Date.now() + 7 * HOUR }).restartReuse;
  // rules: F~A (120 s) kept; play: Play.A (a third of 540 s) kept: 300 s.
  const want = '[restart-reuse] reason=shrink_only rules=1/2 play=1/3 saved=5m (parent=P1)';
  return [quiet === 0 && s.log.filter((l) => l === want).length === 1 && fact === want && stale === '', { log: s.log, fact, stale }];
});

// ---- 3. INV-0C.2: agent tell ----
const A = await imp('harness/agent-tell.mjs').catch((e) => ({ missing: e.message }));
const hook = (root, owner, id) => spawnSync(process.execPath, [path.join(REPO, '.claude', 'hooks', 'inbox-notice.mjs')], {
  cwd: root, encoding: 'utf8', windowsHide: true, input: J({ tool_use_id: id }), env: { ...process.env, CLAUDE_PROJECT_DIR: root, STUDIO_LOCK_OWNER: owner },
});
/** A folder the hook can run in: this harness's modules behind a link, its own .studio. */
function hookRoot(name) {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, '.studio', 'locks'), { recursive: true });
  fs.symlinkSync(path.join(REPO, 'harness'), path.join(root, 'harness'), 'junction');
  return { root, stateDir: path.join(root, '.studio') };
}
const contextOf = (r) => (r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.additionalContext : '');
await check('0C-3a', 'tell -> pending -> the running session\'s next tool call shows it once, marked as information -> receipt -> delivered with its turn', async () => {
  const { root, stateDir } = hookRoot('tell');
  put(path.join(stateDir, 'locks', 'a.lock'), J({ key: 'task:T-7', owner: 'builder-7', expiresAt: new Date(Date.now() + HOUR).toISOString() }));
  const one = A.tellAgent({ to: 'builder-7', text: 'use the\nnew bus', by: 'producer', stateDir, emit: () => {} });
  const two = A.tellAgent({ to: 'T-7', text: 'second', by: 'producer', stateDir, emit: () => {} });
  const before = A.tellStatus(one.msgId, { stateDir });
  const other = hook(root, 'builder-8', 'tu_0');
  const r = hook(root, 'builder-7', 'tu_1');
  const text = contextOf(r);
  const again = hook(root, 'builder-7', 'tu_2');
  const after = A.tellStatus(two.msgId, { stateDir });
  const { outsideUntrusted } = await imp('harness/untrusted.mjs');
  const receipts = read(path.join(stateDir, 'inbox', 'builder-7.receipts.jsonl')).trim().split('\n').map((l) => JSON.parse(l));
  return [one.ok && two.agent === 'builder-7' && one.msgId !== two.msgId && before.status === 'pending' && other.stdout === '' && /\| use the\n\| new bus/.test(text)
    && /\| second/.test(text) && !/new bus|second/.test(outsideUntrusted(text)) && again.stdout === '' && after.status === 'delivered' && after.turn === 'after-tool:tu_1'
    && Date.parse(after.deliveredAt) > 0 && receipts.length === 2 && receipts[0].msgId === one.msgId, { one, two, before, text, err: r.stderr, again: again.stdout, after, receipts }];
});
await check('0C-3b', 'a new session\'s prompt carries the message; the receipt comes only when the session has started', async () => {
  const { stateDir } = hookRoot('tell-start');
  const m = A.tellAgent({ to: 'rnd-1', text: 'hello', by: 'p', stateDir, emit: () => {} });
  const refusedLaunch = A.tellBlock('rnd-1', { stateDir });
  const still = A.tellStatus(m.msgId, { stateDir }).status;
  const block = A.tellBlock('rnd-1', { stateDir });
  const late = A.tellAgent({ to: 'rnd-1', text: 'after the prompt', by: 'p', stateDir, emit: () => {} });
  const n = A.confirmTold('rnd-1', { stateDir });
  const st = A.tellStatus(m.msgId, { stateDir });
  return [/\| hello/.test(refusedLaunch) && still === 'pending' && /\| hello/.test(block) && n === 1 && st.status === 'delivered' && st.turn === 'session-start'
    && A.tellStatus(late.msgId, { stateDir }).status === 'pending', { refusedLaunch, still, n, st }];
});
await check('0C-3c', '12 senders at once: no line is lost or torn, and two hook calls at once deliver each message once', async () => {
  const { root, stateDir } = hookRoot('tell-many');
  const code = `const { tellAgent } = await import(${J(pathToFileURL(path.join(REPO, 'harness', 'agent-tell.mjs')).href)});
for (let i = 0; i < 5; i += 1) if (!tellAgent({ to: 'b-1', text: 'm' + i, by: 'p', stateDir: ${J(stateDir)}, emit: () => {} }).ok) process.exit(1);`;
  const start = (args, input) => new Promise((done) => {
    const c = spawn(process.execPath, args, { windowsHide: true, cwd: root, env: { ...process.env, CLAUDE_PROJECT_DIR: root, STUDIO_LOCK_OWNER: 'b-1' }, stdio: ['pipe', 'pipe', 'inherit'] });
    let out = ''; c.stdout.on('data', (d) => { out += d; }); c.on('exit', (status) => done({ status, out })); c.stdin.end(input || '');
  });
  const sent = await Promise.all(Array.from({ length: 12 }, () => start(['--input-type=module', '-e', code])));
  const box = read(path.join(stateDir, 'inbox', 'b-1.jsonl')).trim().split('\n').map((l) => JSON.parse(l).msgId);
  const h = path.join(REPO, '.claude', 'hooks', 'inbox-notice.mjs');
  const got = (await Promise.all([1, 2].map((i) => start([h], J({ tool_use_id: `t${i}` }))))).map((x) => x.out).join('');
  const once = box.every((id) => got.split(id).length === 2);
  return [sent.every((x) => x.status === 0) && box.length === 60 && new Set(box).size === 60 && once, { statuses: sent.map((x) => x.status), n: box.length, once }];
});
await check('0C-3d', 'refused with a reason: a task nobody holds, a name that is a path, no text; an unknown id has no status', async () => {
  const { stateDir } = hookRoot('tell-no');
  const no = [{ to: 'T-1', text: 'x' }, { to: '../../etc/x', text: 'x' }, { to: 'a.receipts', text: 'x' }, { to: 'b-1', text: '  ' }, { to: 'b-1', text: 'x'.repeat(2001) }]
    .map((o) => A.tellAgent({ ...o, stateDir, emit: () => {} }));
  return [no.every((r) => r.ok === false && r.why) && /nobody holds T-1/.test(no[0].why) && A.tellStatus('M-none', { stateDir }) === null && !fs.existsSync(path.join(stateDir, 'inbox')), no];
});
/** A copy of this harness as its own studio (a git repo, no engine). */
function harnessCopy(name) {
  const S = path.join(TMP, name);
  for (const d of ['harness', 'scripts', 'qa', 'studio', '.claude', 'package.json', 'AGENTS.md', 'AGENTS.lite.md', 'CLAUDE.md']) fs.cpSync(path.join(REPO, d), path.join(S, d), { recursive: true });
  put(path.join(S, '.env'), ''); put(path.join(S, '.gitignore'), '.studio/\n.lanes/\n.env\n');
  put(path.join(S, 'studio', 'game.json'), J({ disk: { minFreeGb: 0 }, watch: { heartbeats: [{ name: 'overseer', staleMin: 20 }] } }));
  git(S, 'init', '-q', '-b', 'main'); git(S, 'config', 'core.autocrlf', 'false');
  commit(S, 'studio');
  return S;
}
await wired('harness/agent.mjs', 'tellCli(', '0C-3e', 'the real CLI: agent tell, tell-status pending, a real launched session gets it in its prompt, tell-status delivered', async () => {
  const S = harnessCopy('cli');
  const seen = path.join(TMP, 'cli-prompt.md');
  put(path.join(TMP, 'session.mjs'), `import fs from 'node:fs'; fs.copyFileSync(${J(path.join(S, '.studio', 'kickoff', 'rnd-1.md'))}, ${J(seen)});`);
  const env = { ...process.env, ...ident, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'), STUDIO_RND_CMD: `"${process.execPath}" "${path.join(TMP, 'session.mjs')}"`,
    STUDIO_TEST_LIVE_MEM: J({ freeGb: 20, commitUsedGb: 1, commitLimitGb: 40 }) };
  const cli = (...a) => spawnSync(process.execPath, ['harness/agent.mjs', ...a], { cwd: S, env, encoding: 'utf8', windowsHide: true, timeout: 90000 });
  const sent = cli('tell', 'rnd-1', 'look at the new bus', '--by', 'Dana');
  const id = sent.stdout.match(/M-[0-9a-f-]+/)?.[0];
  const pending = cli('tell-status', id);
  const run = cli('start', '--role', 'rnd', '--agent', 'rnd-1', '--tool', 'custom', '--by-hand', '--attach');
  const after = cli('tell-status', id);
  const prompt = fs.existsSync(seen) ? read(seen) : '';
  return [sent.status === 0 && pending.status === 3 && /^pending/.test(pending.stdout) && /from Dana/.test(prompt) && /\| look at the new bus/.test(prompt)
    && after.status === 0 && /^delivered to rnd-1: turn session-start, 20/.test(after.stdout),
  { sent: sent.stdout + sent.stderr, pending: pending.stdout, run: (run.stdout + run.stderr).slice(-700), after: after.stdout, prompt: prompt.length }];
});

/** The land script's stand-in: lands nothing; Play is green, the build is red while lane T-3's file is in the merge. */
const LAND = `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gate, log, ...branches] = process.argv.slice(2); const E = process.env;
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.invalid', ...a], { cwd: gate, encoding: 'utf8', windowsHide: true });
const from = git('rev-parse', 'HEAD').stdout.trim();
for (const b of branches) git('merge', '--no-ff', '-q', '-m', 'land ' + b, 'refs/heads/' + b);
const bad = fs.existsSync(gate + '/Assets/B/y.cs');
fs.appendFileSync(log, JSON.stringify({ bad, mode: E.STUDIO_PLAY_MODE, filter: E.STUDIO_PLAY_FILTER ?? null, retry: E.STUDIO_LAND_RETRY ?? null }) + '\\n');
fs.writeFileSync(E.STUDIO_LAND_RESULT, JSON.stringify({ stages: { play: { status: 'pass', seconds: 540 }, build: { status: bad ? 'fail' : 'pass', seconds: 9 } } }));
if (bad) { git('reset', '-q', '--hard', from); console.log('build failed'); process.exit(1); }`;
await wired('harness/unity-train.mjs', 'playReused(', '0C-2d', 'a real train: after a red build its next run without the red lane is told only the Play filters that lane touched', async () => {
  const S = harnessCopy('train');
  const s = trainRig('train-engine');
  const lanes = [s.lane('T-1', 'Assets/A/x.cs'), s.lane('T-2', 'Assets/B/x.cs'), s.lane('T-3', 'Assets/B/y.cs')];
  const gate = path.join(TMP, 'train-gate'); const log = path.join(TMP, 'land.jsonl'); const land = path.join(TMP, 'land.mjs');
  git(s.repo, 'checkout', '-q', '--detach'); git(s.repo, 'worktree', 'add', '-q', gate, 'main');
  put(land, LAND);
  const cfg = { land: `"${process.execPath}" "${land}" "${gate}" "${log}" {branch}`, target: 'main', cwd: s.repo, gateWorktree: gate, timeoutMin: 2, rules: false, play: { focus: FOCUS } };
  put(path.join(S, 'studio', 'game.json'), J({ disk: { minFreeGb: 0 }, engines: { unity: cfg } }));
  put(path.join(S, '.studio', 'train', 'unity-queue.json'), J(lanes.map((l, i) => ({ task: l.task, agent: `b-${i}`, branch: l.task, head: l.head, at: new Date(Date.now() - (9 - i) * 1000).toISOString() }))));
  const probe = path.join(S, 'probe.mjs');
  put(probe, `import { runUnityTrain } from './harness/unity-train.mjs';
const r = await runUnityTrain({ root: process.cwd(), log: (m) => console.log(String(m)), deps: { handBack: () => {} } });
console.log(JSON.stringify({ landed: r.landed, dropped: r.dropped, message: r.message }));`);
  const env = { ...process.env, ...ident, STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'), STUDIO_MACHINE_SCAN: 'off', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_RAM_FLOOR_GB: '0',
    STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_PLAY_MAP_FILL: 'off', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_UNITY_TRAIN_RETRY_MIN: '0' };
  const r = spawnSync(process.execPath, [probe], { cwd: S, env, encoding: 'utf8', windowsHide: true, timeout: 200000 });
  const runs = (fs.existsSync(log) ? read(log).trim().split('\n') : []).map((l) => JSON.parse(l));
  const after = runs.find((x) => !x.bad);
  return [runs[0]?.bad && runs[0].filter === 'Play.A;Play.B;Smoke' && Boolean(after) && !after.filter.includes('Play.A') && /1 of \d Play filter\(s\) kept green/.test(r.stdout),
    { runs, out: (r.stdout + r.stderr).slice(-1400) }];
});

// ---- 4. INV-0C.3: conflicts that are no local edit ----
const L = await imp('harness/upgrade-local-edits.mjs');
/** main and release from one base; the release's history holds each file at v1, v2 and v3. */
function upgradeRig(dir, files) {
  // In the repo too, not only on this suite's calls: the harness's git and these must read a file alike on any machine.
  git(dir, 'config', 'core.autocrlf', 'false');
  const all = (v) => { for (const f of files) put(path.join(dir, f), `${f} ${v}\n`); };
  all('v1'); const base = commit(dir, 'base');
  git(dir, 'checkout', '-q', '-b', 'release');
  all('v2'); commit(dir, 'v2'); all('v3'); const sha = commit(dir, 'v3');
  git(dir, 'checkout', '-q', 'main');
  return { base, sha };
}
/** Conflict rows for a path as a merge writes them ([base, ours, theirs], a commit whose version of it to take, or null). */
function conflictRows(dir, file, revs) {
  const rows = revs.map((rev, i) => rev && `100644 ${git(dir, 'rev-parse', `${rev}:${file}`).out} ${i + 1}\t${file}\n`).filter(Boolean);
  spawnSync('git', ['update-index', '--index-info'], { cwd: dir, windowsHide: true, input: `0 ${'0'.repeat(40)}\t${file}\n${rows.join('')}` });
}
await check('0C-4a', 'a merge conflict takes the update\'s side only where the local file is the merge base\'s version, the update\'s own or a forward copy; genuine edits, a local deletion and a board file stay, and so does everything when git cannot read the history', async () => {
  const dir = path.join(TMP, 'conflict'); fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  const kept = ['deleted.mjs', 'edit [1].mjs', 'pushed.mjs', 'studio/NEXT.md'];
  const { base, sha } = upgradeRig(dir, [...kept, 'base.mjs', 'same.mjs', 'gone.mjs', 'forward.mjs']);
  git(dir, 'checkout', '-q', 'release'); fs.rmSync(path.join(dir, 'gone.mjs')); const rel = commit(dir, 'drop gone');
  git(dir, 'checkout', '-q', 'main');
  for (const f of ['forward.mjs', 'studio/NEXT.md']) put(path.join(dir, f), `${f} v2\n`);
  put(path.join(dir, 'edit [1].mjs'), 'my edit\n'); put(path.join(dir, 'pushed.mjs'), 'my pushed edit\n'); fs.rmSync(path.join(dir, 'deleted.mjs'));
  git(dir, 'update-ref', 'refs/remotes/origin/main', commit(dir, 'studio work')); // the studio's own remote holds its edit
  const m = git(dir, 'merge', '--no-ff', '--no-commit', 'release');
  // A plain merge settles these three by itself; a criss-cross one can leave them in conflict, so the rows are written here.
  conflictRows(dir, 'base.mjs', [base, base, rel]); conflictRows(dir, 'same.mjs', [base, rel, rel]); conflictRows(dir, 'gone.mjs', [base, base, null]);
  const unmerged = () => git(dir, 'diff', '--name-only', '--diff-filter=U', '-z').stdout.split('\0').filter(Boolean).sort();
  const before = unmerged();
  const blind = L.resolveKnownBlobs({ root: dir, sha: rel, files: ['forward.mjs'],
    git: (a, cwd) => (a[0] === 'log' ? { status: 128, stdout: '', stderr: 'fatal' } : git(cwd, ...a)) });
  const r = L.resolveKnownBlobs({ root: dir, sha: rel, files: before, board: ['studio/NEXT.md'] });
  const said = r.lines.join('\n');
  return [m.status !== 0 && before.length === 8 && r.resolved.sort().join() === 'base.mjs,forward.mjs,gone.mjs,same.mjs' && !blind.resolved.length && unmerged().join() === kept.join() && r.left.sort().join() === kept.join()
    && ['base.mjs', 'same.mjs', 'forward.mjs'].every((f) => read(path.join(dir, f)) === `${f} v3\n`) && !fs.existsSync(path.join(dir, 'gone.mjs')) && /my edit/.test(read(path.join(dir, 'edit [1].mjs')))
    && /forward\.mjs: conflict settled.*already an upstream version/.test(said) && r.lines.length === 4 && sha !== rel,
  { before, blind, r, now: unmerged() }];
});
await check('0C-4b', 'an uncommitted file that is the update\'s own version or a forward copy is saved and steps aside; beside an edit, or a forward copy over a commit of the studio\'s own, nothing is touched and only those are named', async () => {
  const dir = path.join(TMP, 'uncommitted'); fs.mkdirSync(dir); git(dir, 'init', '-q', '-b', 'main');
  const { sha } = upgradeRig(dir, ['copy.mjs', 'edit.mjs', 'old.mjs', 'mixed.mjs']);
  git(dir, 'checkout', '-q', 'release'); put(path.join(dir, 'new.mjs'), 'new v3\n'); const rel = commit(dir, 'new');
  git(dir, 'checkout', '-q', 'main'); put(path.join(dir, 'mixed.mjs'), 'my commit\n'); commit(dir, 'mine'); put(path.join(dir, 'mixed.mjs'), 'mixed.mjs v2\n');
  put(path.join(dir, 'copy.mjs'), 'copy.mjs v3\n'); put(path.join(dir, 'new.mjs'), 'new v3\n'); put(path.join(dir, 'edit.mjs'), 'my edit\n'); put(path.join(dir, 'old.mjs'), 'old.mjs v2\n');
  const lines = [];
  const refs = () => git(dir, 'for-each-ref', '--format=%(refname)', 'refs/studio/upgrade-saved').out.split('\n').filter(Boolean);
  const stop = L.localEditsGate({ root: dir, sha: rel, lines });
  const untouched = ['copy.mjs v3', 'old.mjs v2'].every((t) => read(path.join(dir, t.split(' ')[0])) === `${t}\n`) && fs.existsSync(path.join(dir, 'new.mjs')) && !refs().length;
  put(path.join(dir, 'mixed.mjs'), 'mixed.mjs v3\n'); git(dir, 'checkout', '--', 'edit.mjs');
  const go = L.localEditsGate({ root: dir, sha: rel, lines });
  const saved = refs().map((x) => git(dir, 'cat-file', 'blob', x).out);
  git(dir, 'merge', '-q', '--no-edit', 'release');
  const unmerged = git(dir, 'diff', '--name-only', '--diff-filter=U').out; // the studio's own commit, as in any merge
  return [/^2 local edit\(s\).*: edit\.mjs, mixed\.mjs\./.test(stop.stop) && untouched && !go.stop && saved.sort().join() === 'copy.mjs v3,mixed.mjs v3,new v3,old.mjs v2' && unmerged === 'mixed.mjs'
    && ['copy.mjs', 'old.mjs'].every((f) => read(path.join(dir, f)) === `${f} v3\n`) && sha !== rel, { stop, untouched, go, saved, unmerged, lines }];
});
/** A studio whose last update is v2, the release at v3 on top, and the real upgradeMerge in its own process. */
function realUpgrade(name) {
  const S = harnessCopy(name);
  const pkg = JSON.parse(read(path.join(S, 'package.json')));
  const files = ['harness/zz-copy.mjs', 'harness/zz-edit.mjs'];
  const all = (v, list = files) => { for (const f of list) put(path.join(S, f), `export const v = '${v}';\n`); };
  all('v1'); commit(S, 'v1'); all('v2'); commit(S, 'v2, the last update');
  git(S, 'checkout', '-q', '-b', 'release'); all('v3');
  put(path.join(S, 'package.json'), `${J({ ...pkg, version: '99.0.0' })}\n`); commit(S, 'release 99.0.0');
  for (const b of ['revert', 'loose', 'genuine', 'forward']) git(S, 'branch', b, 'main');
  git(S, 'checkout', '-q', 'main');
  // Dana's own shell: what says "an agent runs this" is left out, as in the upgrade self-tests.
  const agentVar = /^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AI_AGENT|ANTHROPIC|INVOCATION_ID$|XPC_SERVICE_NAME$)/i;
  const shell = Object.fromEntries(Object.entries(process.env).filter(([k]) => !agentVar.test(k)));
  const env = { ...shell, ...ident, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'), STUDIO_UPGRADE_REFRESH: 'off', STUDIO_UPGRADE_WATCH_MIN: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_REFILL_WAKE: 'off', STUDIO_OWNER_KEY: path.join(TMP, 'no-key.pem') };
  const probe = path.join(TMP, `${name}-merge.mjs`);
  put(probe, `import { upgradeMerge } from ${J(pathToFileURL(path.join(S, 'harness', 'upgrade-guard.mjs')).href)};
const r = await upgradeMerge({ ref: 'release', by: 'Dana', root: process.cwd() });
console.log(JSON.stringify({ ok: r.ok, commit: r.commit, conflicts: r.conflicts, backup: r.backup, lines: r.lines }));`);
  const merge = () => {
    const r = spawnSync(process.execPath, [probe], { cwd: S, env, encoding: 'utf8', windowsHide: true, timeout: 200000 });
    const l = r.stdout.trim().split('\n').findLast((x) => x.startsWith('{'));
    return l ? JSON.parse(l) : { raw: r.stdout + r.stderr };
  };
  const on = (branch) => { git(S, 'merge', '--abort'); git(S, 'checkout', '-q', '-f', branch); };
  return { S, files, all, merge, on };
}
await check('0C-4c', 'the real upgrade --merge keeps a deliberate revert v2 -> v1 (committed or not) and a genuine edit: it stops and names them; a file that is the update\'s version already does not stop it', async () => {
  const { S, files, all, merge, on } = realUpgrade('upgrade');
  all('v3', files.slice(0, 1));
  const ok = merge();
  const taken = read(path.join(S, files[0]));
  on('revert'); all('v1', files.slice(0, 1)); commit(S, 'back to v1: v2 breaks our game');
  const back = merge();
  const ours = git(S, 'show', `:2:${files[0]}`).out;
  git(S, 'merge', '--abort');
  const kept = read(path.join(S, files[0]));
  on('loose'); all('v1', files.slice(0, 1));
  const loose = merge();
  const looseKept = read(path.join(S, files[0]));
  on('genuine'); all('mine', files.slice(1)); commit(S, 'my edit');
  const stop = merge();
  const named = (r) => /zz-copy\.mjs.*local revert to an earlier upstream version/.test(r.lines?.join('\n'));
  return [ok.ok && /v3/.test(taken) && /zz-copy\.mjs: the uncommitted copy is already an upstream version/.test(ok.lines.join('\n'))
    && !back.ok && back.conflicts?.join() === files[0] && named(back) && /'v1'/.test(ours) && /'v1'/.test(kept)
    && !loose.ok && named(loose) && /'v1'/.test(looseKept)
    && !stop.ok && stop.conflicts?.join() === files[1] && /'mine'/.test(read(path.join(S, files[1]))),
  { ok: { ...ok, lines: ok.lines?.slice(-6) }, taken, back: { ...back, lines: back.lines?.slice(-8) }, ours, kept, loose: loose.lines?.slice(-8), looseKept, stop: { ...stop, lines: stop.lines?.slice(-8) } }];
});

await check('0C-4d', 'a forward copy (merge base v2, the studio committed upstream\'s v3, the update brings v4) is settled to v4 by the real upgrade, said, and the backup branch holds v3', async () => {
  const { S, files, all, merge } = realUpgrade('forward');
  git(S, 'checkout', '-q', 'release'); all('v4'); commit(S, 'v4');
  git(S, 'checkout', '-q', 'forward'); all('v3', files.slice(0, 1)); commit(S, 'the next upstream version, by hand');
  const r = merge();
  const [now, before] = [`HEAD:${files[0]}`, `${r.backup}:${files[0]}`].map((x) => git(S, 'show', x).out);
  return [r.ok && /'v4'/.test(now) && /'v4'/.test(read(path.join(S, files[0]))) && /'v3'/.test(before) && /zz-copy\.mjs: conflict settled.*already an upstream version/.test(r.lines.join('\n')),
    { now, before, r: { ...r, lines: r.lines?.slice(-9) } }];
});

// ---- 5. tool calls are signs of life ----
const D = await imp('harness/dispatcher-watch.mjs');
await check('0C-5a', 'the newest of board event, chat reply and tool call counts; offline only when all are over twice the period old, or the pid is dead', async () => {
  const { activityAt } = await imp('harness/status-truth.mjs');
  const { root, stateDir } = hookRoot('life');
  const now = Date.now(); const period = 30 * 60000; const old = now - 3 * HOUR;
  const state = (o = {}, x = {}) => D.dispatcherState({ activityAt: activityAt({ root, name: 'overseer', boardEventAt: old, discordReplyAt: old, now, ...o }), cronPeriodMs: period, now, ...x });
  const silent = state();
  const chat = state({ discordReplyAt: now - 60000 });
  hook(root, 'overseer', 'tu_1');
  const file = path.join(stateDir, 'heartbeat', 'activity-overseer.json');
  const tool = state();
  const dead = state({}, { pid: 99999999, pidAlive: false });
  put(file, J({ at: new Date(now + 9 * HOUR).toISOString() }));
  const future = state();
  return [silent === 'offline' && chat !== 'offline' && tool !== 'offline' && dead === 'offline' && future === 'offline', { silent, chat, tool, dead, future }];
});
await wired('harness/heartbeat.mjs', 'activityAt(', '0C-5b', 'the watch pass raises no "silent" alert for an agent whose last tool call is recent, and raises it without one', async () => {
  const { heartbeatPass } = await imp('harness/heartbeat.mjs');
  const now = Date.now();
  const go = (name, withTool) => {
    const { root, stateDir } = hookRoot(name);
    put(path.join(root, 'studio', 'game.json'), J({ watch: { heartbeats: [{ name: 'overseer', staleMin: 20 }] } }));
    if (withTool) hook(root, 'overseer', 'tu_1');
    if (withTool !== fs.existsSync(path.join(stateDir, 'heartbeat', 'activity-overseer.json'))) throw new Error('the hook did not write its file');
    const said = [];
    heartbeatPass({ now, root, deps: { events: [{ type: 'x', agent: 'overseer', ts: new Date(now - 3 * HOUR).toISOString() }], emit: (e) => said.push(e.type), notice: () => {} } });
    return said;
  };
  const [busy, silent] = [go('pass-busy', true), go('pass-silent', false)];
  return [!busy.length && silent.includes('studio.heartbeat.stale'), { busy, silent }];
});
await wired('harness/communicator.mjs', 'f.restartReuse', '0C-2e', 'the Studio Status post prints the restart line of the event log', async () => {
  const C = await imp('harness/communicator.mjs');
  const line = '[restart-reuse] reason=shrink_only rules=1/2 play=1/3 saved=5m (parent=P1)';
  const ev = [{ type: 'signal.restart_reuse', msg: line, ts: new Date().toISOString(), meta: {} }];
  const root = path.join(TMP, 'status'); put(path.join(root, 'studio', 'game.json'), '{}'); put(path.join(root, 'studio', 'NEXT.md'), '');
  const text = C.statusText(await C.commFacts({ root, env: {}, deps: { events: ev } }));
  return [text.split('\n').includes(line), text];
});

// ---- 6. the second engine gate ----
await check('0C-6', 'gate 2 starts only with 10 GB of RAM free and disk for its copy, measured now; the machine\'s refusal is its idle reason', async () => {
  const G = await imp('harness/gate-admit.mjs');
  const root = path.join(TMP, 'gate2');
  const dirs = ['g1', 'g2'].map((d) => path.join(root, d));
  for (const d of dirs) put(path.join(d, 'Library', 'a.bin'));
  // Its own need set low, so only the machine's floors can refuse.
  const cfg = { land: 'x', cwd: dirs[0], gateWorktree: dirs[0], cacheDir: 'Library', gate2: { neededGb: 1, safetyFloorGb: 1 }, gates: [{ land: 'y', cwd: dirs[1], gateWorktree: dirs[1] }] };
  const setDisk = (minFreeGb) => put(path.join(root, 'studio', 'game.json'), J({ disk: { minFreeGb }, hardware: { maxParallelUnityGates: 2 }, engines: { unity: cfg } }));
  const free = fs.statfsSync(root); const freeGb = (free.bavail * free.bsize) / 1024 ** 3;
  const said = [];
  const ask = (ram, deps = {}) => G.gate2For(root, 'unity', cfg, { STUDIO_TEST_LIVE_MEM: ram === null ? 'fail' : J({ freeGb: ram, commitUsedGb: 1, commitLimitGb: 60 }) },
    { fresh: true, deps: { trace: null, signal: (n, m) => said.push(m.reason), ...deps } });
  setDisk(0);
  const got = { r9: ask(9.9), r10: ask(10.1), unknown: ask(null) };
  setDisk(Math.ceil(freeGb) - 5); // a warm cache needs the floor alone; a new copy 25 GB over it
  got.warm = ask(20);
  fs.rmSync(path.join(dirs[1], 'Library'), { recursive: true });
  got.fresh = ask(20);
  setDisk(Math.ceil(freeGb) + 5);
  got.full = ask(20);
  got.given = G.gate2Now(root, 'unity', { deps: { cfg, trace: null, signal: () => {}, headroom: { availRamGb: 20, commitHeadroomGb: 20 } } });
  return [!got.r9.admit && got.r9.reason === 'RAM_BELOW_SECOND_GATE_FLOOR' && got.r9.freeRamGb === 9.9 && got.r10.admit && !got.unknown.admit && got.warm.admit
    && got.fresh.reason === 'DISK_BELOW_SECOND_GATE_FLOOR' && !got.full.admit && got.given.admit && said[0] === 'RAM_BELOW_SECOND_GATE_FLOOR', { got, said }];
});

fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
console.log(`PR-0C-P0 verify summary: ${pass}/${total} PASS${notRun ? `, ${notRun} not run` : ''}`);
process.exitCode = pass === total ? 0 : 1;
