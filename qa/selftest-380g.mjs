/**
 * qa/selftest-380g.mjs — local patch: two-phase landing in a real Unity train (harness/unity-train.mjs with
 * harness/two-phase.mjs), on a made-up engine repo with a stand-in land script (qa/selftest-286b.mjs's scaffolding).
 * g1 off (no engines.unity.twoPhase): the land script is told nothing new, the train lands as before, no state, no event.
 * g2 on, a script that does not defer (an old one): it is told STUDIO_LAND_ONLY=pre-land, runs everything, lands; nothing
 *    waits for a post-land check and the next train runs none.
 * g3 on, a script that defers the build: three lanes land without the build (one breaks it); the next train, with an
 *    empty queue, runs the build after the landing (STUDIO_LAND_ONLY=post-land, STUDIO_LAND_PROBE=1), bisects to the
 *    breaking lane, reverts it with a revert commit on the target, reopens its task; the train after checks the new tip.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftest380G({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const gEnv = gEnvOf(ident);
  const g = gitUserCrlfOf(gEnv);
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s380g-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-380g-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  // ---- a studio copy ----
  const S = path.join(tmpRoot, `380g-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-380g.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-380g-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 300000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const resetState = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };

  // ---- a made-up engine repo: the target port/main lives in the land script's gate worktree ----
  let rn = 0;
  const engineRepo = (lanes) => {
    const R = path.join(T, `repo-${++rn}`);
    const GW = path.join(T, `gate-${rn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'base.txt', 'base\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    g(R, 'checkout', '-q', '-b', 'dev');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    const heads = {};
    for (const [br, files] of Object.entries(lanes)) {
      g(R, 'checkout', '-q', '-B', br, 'port/main');
      for (const [f, t] of Object.entries(files)) write(R, f, t);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', `${br} work`);
      heads[br] = g(R, 'rev-parse', br).stdout.trim();
      g(R, 'checkout', '-q', 'dev');
    }
    return { R, GW, heads };
  };
  // The stand-in land script. Like land-unity.ps1 it first resets the gate worktree to its branch's head. "build-bad.txt" in
  // the tree fails the build (Build.Win64). STUDIO_LAND_ONLY=pre-land with <ctl>-defer: the build is left for after the
  // landing ("[post-land] deferred build"). STUDIO_LAND_ONLY=post-land: the given commit is checked out as it is, only
  // the build runs, "[post-land] green|red", nothing lands. Each run is recorded.
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
const has = (k) => fs.existsSync(ctl + '-' + k);
git(gw, 'reset', '-q', '--hard', 'HEAD');
const before = git(gw, 'rev-parse', 'HEAD').stdout.trim();
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, before, only: E.STUDIO_LAND_ONLY ?? null, probe: E.STUDIO_LAND_PROBE ?? null, playMode: E.STUDIO_PLAY_MODE ?? null, commit: srcs[0] ? git(gw, 'rev-parse', 'refs/heads/' + srcs[0]).stdout.trim() : null }) + '\\n');
if (E.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
if (E.STUDIO_LAND_ONLY === 'post-land') {
  git(gw, 'checkout', '-q', '--detach', 'refs/heads/' + srcs[0]);
  const red = fs.existsSync(path.join(gw, 'build-bad.txt'));
  git(gw, 'checkout', '-q', 'port/main');
  console.log('[post-land] ' + (red ? 'red' : 'green'));
  if (red) { console.log('  Failed Build.Win64 [3 ms]'); process.exit(1); }
  process.exit(0);
}
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); git(gw, 'reset', '-q', '--hard', before); process.exit(2); } }
if (E.STUDIO_LAND_ONLY === 'compile') { git(gw, 'reset', '-q', '--hard', before); process.exit(0); }
const defer = E.STUDIO_LAND_ONLY === 'pre-land' && has('defer');
if (defer) console.log('[post-land] deferred build');
if (!defer && fs.existsSync(path.join(gw, 'build-bad.txt'))) { git(gw, 'reset', '-q', '--hard', before); console.log('  Failed Build.Win64 [3 ms]'); process.exit(1); }
if (E.STUDIO_LAND_PROBE === '1') { git(gw, 'reset', '-q', '--hard', before); process.exit(0); }
fs.appendFileSync(path.join(gw, 'land-record.txt'), 'PASS\\n'); git(gw, 'add', '-A'); git(gw, 'commit', '-qm', 'land: record');
console.log('landed ' + srcs.join(' '));
`);
  const cfgFor = (E, ctl, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, ...extra });
  const queue = queueUnityOf(S);
  const tipOf = (E) => g(E.R, 'rev-parse', 'port/main').stdout.trim();
  const stateOf = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'engine', 'unity-post-land.json'), 'utf8')); } catch { return null; } };
  const TRAIN = `import { runUnityTrain, unityStatusText } from ${u('harness/unity-train.mjs')};
const handed = []; const reopened = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note) => handed.push({ task: lane.task, note }), reopen: (task, note) => { reopened.push({ task, note }); return true; } } });
console.log(JSON.stringify({ ok: r.ok, runs: r.runs, landed: r.landed, dropped: r.dropped, message: r.message, postLand: r.postLand || false, handed, reopened, logs: logs.filter((l) => /post-land|two-phase|landed \\(|verified/.test(l)), status: unityStatusText(process.cwd(), { engine: 'unity' }) }));`;
  const lanes = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'build-bad.txt': 'breaks the build\n' }, 'feat/c': { 'c.txt': 'c\n' } };

  // ================= g1. off =================
  {
    resetState();
    const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/c': { 'c.txt': 'c\n' } });
    const ctl = path.join(T, 'ctl-off');
    fs.writeFileSync(`${ctl}-defer`, '');
    setEngines({ unity: cfgFor(E, ctl) });
    queue(E, [['T-801', 'feat/a'], ['T-803', 'feat/c']]);
    const r = probe(TRAIN);
    const runs = runsOf(ctl);
    await guard('380g1: two-phase off: the land script is told no STUDIO_LAND_ONLY, the batch lands on one run as before, no post-land state and no post_land event', () => [
      r.landed?.join() === 'T-801,T-803' && runs.length === 1 && runs[0].only === null && runs[0].probe === null && stateOf() === null && evs(/post_land/).length === 0 && !/Two-phase/.test(r.status || ''),
      JSON.stringify({ r, runs })]);
  }

  // ================= g2. on, a land script that does not defer =================
  {
    resetState();
    const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/c': { 'c.txt': 'c\n' } });
    const ctl = path.join(T, 'ctl-old');
    setEngines({ unity: cfgFor(E, ctl, { twoPhase: { on: true, maxUnverified: 1 } }) });
    queue(E, [['T-811', 'feat/a'], ['T-813', 'feat/c']]);
    const r1 = probe(TRAIN);
    const r2 = probe(TRAIN);
    const runs = runsOf(ctl);
    const st = stateOf();
    await guard('380g2: two-phase on with a script that does not defer: told STUDIO_LAND_ONLY=pre-land, it runs every stage and lands; nothing waits for a post-land check and the next train runs none', () => [
      r1.landed?.join() === 'T-811,T-813' && runs.length === 1 && runs[0].only === 'pre-land' && (!st || !(st.entries || []).length) && evs(/post_land/).length === 0 && r2.ok !== false && runsOf(ctl).length === 1,
      JSON.stringify({ r1, r2, runs, st })]);
  }

  // ================= g3. on, the build deferred; one lane breaks it =================
  {
    resetState();
    const E = engineRepo(lanes);
    const ctl = path.join(T, 'ctl-defer');
    fs.writeFileSync(`${ctl}-defer`, '');
    setEngines({ unity: cfgFor(E, ctl, { twoPhase: { on: true, maxUnverified: 1, revert: 'auto' } }) });
    queue(E, [['T-821', 'feat/a'], ['T-822', 'feat/b'], ['T-823', 'feat/c']]);
    const tip0 = tipOf(E);
    const r1 = probe(TRAIN);
    const tip1 = tipOf(E);
    const st1 = stateOf();
    const r2 = probe(TRAIN);
    const tip2 = tipOf(E);
    const st2 = stateOf();
    const r3 = probe(TRAIN);
    const st3 = stateOf();
    const runs = runsOf(ctl);
    const post = runs.filter((x) => x.only === 'post-land');
    const files = (c) => g(E.R, 'ls-tree', '--name-only', c).stdout.trim().split('\n').sort().join(',');
    const parent2 = g(E.R, 'rev-parse', `${tip2}^`).stdout.trim();
    const kinds = evs(/^task\.train\.unity\.post_land$/).map((e) => e.meta?.kind);
    await guard('380g3a: the batch lands on its pre-land run without the build; the landing waits for its post-land check with each lane\'s prefix', () => [
      r1.landed?.join() === 'T-821,T-822,T-823' && runs[0].only === 'pre-land' && tip1 !== tip0 && st1?.entries?.length === 1 && st1.entries[0].deferred.join() === 'build'
        && st1.entries[0].lanes.map((l) => l.task).join() === 'T-821,T-822,T-823' && st1.entries[0].lanes.every((l) => l.prefix && l.before) && /Two-phase landing: 1 landing\(s\) wait/.test(r1.status || ''),
      JSON.stringify({ r1, st1, runs: runs.slice(0, 1) })]);
    await guard('380g3b: the next train (empty queue) runs the build after the landing on the tip and on lane prefixes (post-land, a probe, lands nothing by itself), finds T-822, reverts it with a revert commit (parent: the landed tip) and reopens T-822 naming Build.Win64', () => [
      post.length >= 3 && post.every((x) => x.probe === '1') && post[0].commit === tip1 && tip2 !== tip1 && parent2 === tip1 && !files(tip2).includes('build-bad.txt') && files(tip2).includes('a.txt') && files(tip2).includes('c.txt')
        && r2.reopened?.length === 1 && r2.reopened[0].task === 'T-822' && /Build\.Win64/.test(r2.reopened[0].note) && r2.postLand === true
        && st2?.entries?.length === 1 && st2.entries[0].afterRevert === 'T-822' && st2.entries[0].lanes.map((l) => l.task).join() === 'T-823' && kinds.includes('red') && kinds.includes('reverted'),
      JSON.stringify({ r2, post, tip1, tip2, parent2, st2, kinds })]);
    await guard('380g3c: the train after checks the new tip green after landing; nothing waits and nothing is held', () => [
      st3 && st3.entries.length === 0 && !st3.hold && kinds.concat(evs(/post_land/).map((e) => e.meta?.kind)).includes('verified') && runsOf(ctl).filter((x) => x.only === 'post-land').at(-1)?.commit === tip2,
      JSON.stringify({ r3, st3 })]);
  }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the temp sweep */ }
}
