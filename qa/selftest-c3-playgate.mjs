/**
 * qa/selftest-c3-playgate.mjs — the pre-land playthrough of an engine train (harness/unity-train.mjs playGate0 and the call in
 * landGroup; harness/two-phase.mjs playthroughOf, preLandStep, playthroughSays, runPlaythrough), in a real train on a made-up
 * engine repo with a stand-in land script and a stand-in playthrough script (380g's scaffolding).
 * c1 green: the batch is played once, before the land run, on a branch holding both lanes, told the playthrough's env; both land;
 *    an ok playthrough event; no temporary -play- ref is left.
 * c2 red, lane named: the named lane is handed back; the others land; the land run never sees boot-bad.txt; 2 or 3 plays.
 * c3 red, no lane named: the batch, then each lane alone; the one red alone is handed back; the others land.
 * c4 one lane alone, red, no names: handed back after one play; the land run never runs.
 * c5 no verdict (the playthrough is cut at its minutes): the lanes land; a warn playthrough event.
 * c6 not configured: no playthrough run, no playthrough event, one land run as in 380g's g1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, queueUnityOf, readJsonlTrimmed, readRunsJsonl as runsOf, writeIn as write } from './kit.mjs';

export async function selftestC3PlayGate({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `sc3-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_ENGINE_KILLED_RETRY_SEC: '0', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-c3-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  // ---- a studio copy ----
  const S = path.join(tmpRoot, `c3-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-c3.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlOf(S);
  let pn = 0;
  const probe = (code) => {
    const f = path.join(S, `.probe-c3-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: envOf(), encoding: 'utf8', timeout: 300000 });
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
  // The stand-in land script: merges the given branches on the gate worktree, records each run (<ctl>-runs.jsonl) and a
  // sequence line (<ctl>-seq). It does not look at the tree: the playthrough is the check under test.
  const landStub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(landStub, `import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const E = process.env;
const git = (cwd, ...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
git(gw, 'reset', '-q', '--hard', 'HEAD');
const before = git(gw, 'rev-parse', 'HEAD').stdout.trim();
fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, before, only: E.STUDIO_LAND_ONLY ?? null, probe: E.STUDIO_LAND_PROBE ?? null }) + '\\n');
fs.appendFileSync(ctl + '-seq', 'land\\n');
for (const s of srcs) { const m = git(gw, 'merge', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s); if (m.status !== 0) { git(gw, 'merge', '--abort'); git(gw, 'reset', '-q', '--hard', before); process.exit(2); } }
fs.appendFileSync(path.join(gw, 'land-record.txt'), 'PASS\\n'); git(gw, 'add', '-A'); git(gw, 'commit', '-qm', 'land: record');
console.log('landed ' + srcs.join(' '));
`);
  // The stand-in playthrough script: records each run (<ctl>-play.jsonl: its env and the sorted top-level files of the branch
  // it is given) and a sequence line; red when the branch holds boot-bad.txt. A lane is named only when <ctl>-name exists.
  const playStub = path.join(T, 'play-stub.mjs');
  fs.writeFileSync(playStub, `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [R, ctl, branch] = process.argv.slice(2);
const E = process.env;
const files = spawnSync('git', ['ls-tree', '--name-only', branch], { cwd: R, encoding: 'utf8' }).stdout.trim().split('\\n').filter(Boolean).sort();
fs.appendFileSync(ctl + '-play.jsonl', JSON.stringify({ branch, lanes: (() => { try { return JSON.parse(E.STUDIO_ENGINE_TUNE).run.lanes.join(','); } catch { return null; } })(), only: E.STUDIO_LAND_ONLY ?? null, probe: E.STUDIO_LAND_PROBE ?? null, files }) + '\\n');
fs.appendFileSync(ctl + '-seq', 'play\\n');
if (!files.includes('boot-bad.txt')) process.exit(0);
console.log('[playthrough] FAIL boots to the menu');
if (fs.existsSync(ctl + '-name')) console.log('[playthrough] lane ' + fs.readFileSync(ctl + '-name', 'utf8').trim());
process.exit(1);
`);
  // A playthrough that cannot finish in its minutes: it sleeps 5 s (cut at 0.02 min, about 1.2 s).
  const sleepStub = path.join(T, 'sleep-stub.mjs');
  fs.writeFileSync(sleepStub, 'setTimeout(() => {}, 5000);\n');
  const cfgFor = (E, ctl, extra = {}) => ({ land: `node "${fwd(landStub)}" "${fwd(E.GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(E.R), gateWorktree: fwd(E.GW), timeoutMin: 5, rules: false, ...extra });
  const ptOf = (E, ctl) => ({ preLand: { playthrough: { command: `node "${fwd(playStub)}" "${fwd(E.R)}" "${fwd(ctl)}" {branch}`, minutes: 1 } } });
  const queue = queueUnityOf(S);
  const tipOf = (E) => g(E.R, 'rev-parse', 'port/main').stdout.trim();
  const filesOf = (E, ref) => g(E.R, 'ls-tree', '--name-only', ref).stdout.trim().split('\n').filter(Boolean).sort();
  const playOf = (ctl) => readJsonlTrimmed(`${ctl}-play.jsonl`);
  const seqOf = (ctl) => { try { return fs.readFileSync(`${ctl}-seq`, 'utf8').trim().split('\n'); } catch { return []; } };
  const landedBadOf = (E, runs) => runs.some((x) => x.srcs.some((b) => filesOf(E, b).includes('boot-bad.txt')));
  const TRAIN = `import { runUnityTrain, unityStatusText } from ${u('harness/unity-train.mjs')};
const handed = []; const logs = [];
const r = await runUnityTrain({ root: process.cwd(), log: (m) => logs.push(String(m)), deps: { handBack: (lane, note) => handed.push({ task: lane.task, note }), reopen: () => true } });
console.log(JSON.stringify({ ok: r.ok, runs: r.runs, landed: r.landed, dropped: r.dropped, message: r.message, handed, status: unityStatusText(process.cwd(), { engine: 'unity' }) }));`;
  const lanes3 = { 'feat/a': { 'a.txt': 'a\n' }, 'feat/b': { 'boot-bad.txt': 'boots to a black screen\n' }, 'feat/c': { 'c.txt': 'c\n' } };
  const playEv = () => evs(/^task\.train\.unity\.playthrough$/);

  // ================= c1. green =================
  {
    resetState();
    const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/c': { 'c.txt': 'c\n' } });
    const ctl = path.join(T, 'ctl-green');
    setEngines({ unity: cfgFor(E, ctl, ptOf(E, ctl)) });
    queue(E, [['T-801', 'feat/a'], ['T-803', 'feat/c']]);
    const r = probe(TRAIN);
    const play = playOf(ctl); const runs = runsOf(ctl); const seq = seqOf(ctl);
    await guard('C3 playgate 1 green: the batch is played once, before the land run, on a branch holding both lanes, told STUDIO_LAND_ONLY=playthrough, STUDIO_LAND_PROBE=1 and its lanes (run.lanes in STUDIO_ENGINE_TUNE); both land; an ok playthrough event; no -play- ref is left', () => [
      play.length === 1 && play[0].lanes === 'T-801,T-803' && play[0].only === 'playthrough' && play[0].probe === '1' && /-play-batch$/.test(play[0].branch)
        && play[0].files.includes('base.txt') && play[0].files.includes('a.txt') && play[0].files.includes('c.txt')
        && seq.join() === 'play,land' && runs.length === 1 && runs[0].only === null && (r.landed || []).join() === 'T-801,T-803'
        && playEv().some((e) => e.status === 'ok') && !/-play-/.test(g(E.R, 'for-each-ref', '--format=%(refname)').stdout),
      JSON.stringify({ r, play, runs, seq })]);
  }

  // ================= c2. red, one lane named by its line =================
  {
    resetState();
    const E = engineRepo(lanes3);
    const ctl = path.join(T, 'ctl-named');
    fs.writeFileSync(`${ctl}-name`, 'T-822\n');
    setEngines({ unity: cfgFor(E, ctl, ptOf(E, ctl)) });
    queue(E, [['T-821', 'feat/a'], ['T-822', 'feat/b'], ['T-823', 'feat/c']]);
    const r = probe(TRAIN);
    const play = playOf(ctl); const runs = runsOf(ctl);
    await guard('C3 playgate 2 red, lane named: the named lane is handed back with a playthrough note; the other two land; no land run sees boot-bad.txt; the playthrough ran 2 or 3 times', () => [
      (r.handed || []).length === 1 && r.handed[0].task === 'T-822' && /playthrough/.test(r.handed[0].note)
        && (r.landed || []).join() === 'T-821,T-823' && runs.length >= 1 && !landedBadOf(E, runs)
        && play[0].lanes === 'T-821,T-822,T-823' && play[0].files.includes('boot-bad.txt') && play.length >= 2 && play.length <= 3
        && filesOf(E, 'port/main').includes('a.txt') && filesOf(E, 'port/main').includes('c.txt') && !filesOf(E, 'port/main').includes('boot-bad.txt'),
      JSON.stringify({ r, play, runs })]);
  }

  // ================= c3. red, no lane named: each lane alone =================
  {
    resetState();
    const E = engineRepo(lanes3);
    const ctl = path.join(T, 'ctl-unnamed');
    setEngines({ unity: cfgFor(E, ctl, ptOf(E, ctl)) });
    queue(E, [['T-821', 'feat/a'], ['T-822', 'feat/b'], ['T-823', 'feat/c']]);
    const r = probe(TRAIN);
    const play = playOf(ctl); const runs = runsOf(ctl);
    const singles = play.filter((p) => !p.lanes.includes(','));
    await guard('C3 playgate 3 red, no lane named: the batch is played first, then each lane alone (three single-lane runs); the lane red alone is handed back; the other two land', () => [
      play[0].lanes === 'T-821,T-822,T-823' && singles.length === 3 && singles.map((p) => p.lanes).sort().join() === 'T-821,T-822,T-823'
        && (r.handed || []).length === 1 && r.handed[0].task === 'T-822' && /playthrough/.test(r.handed[0].note)
        && (r.landed || []).join() === 'T-821,T-823' && !landedBadOf(E, runs) && !filesOf(E, 'port/main').includes('boot-bad.txt'),
      JSON.stringify({ r, play, runs })]);
  }

  // ================= c4. one lane alone, red, no names =================
  {
    resetState();
    const E = engineRepo({ 'feat/b': { 'boot-bad.txt': 'boots to a black screen\n' } });
    const ctl = path.join(T, 'ctl-alone');
    setEngines({ unity: cfgFor(E, ctl, ptOf(E, ctl)) });
    queue(E, [['T-831', 'feat/b']]);
    const r = probe(TRAIN);
    const play = playOf(ctl);
    await guard('C3 playgate 4 one lane alone, red, no names: handed back after ONE playthrough run; the land command never runs', () => [
      play.length === 1 && (r.handed || []).length === 1 && r.handed[0].task === 'T-831' && /playthrough/.test(r.handed[0].note)
        && runsOf(ctl).length === 0 && !(r.landed || []).length,
      JSON.stringify({ r, play, runs: runsOf(ctl) })]);
  }

  // ================= c5. no verdict: the playthrough is cut =================
  {
    resetState();
    const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/c': { 'c.txt': 'c\n' } });
    const ctl = path.join(T, 'ctl-cut');
    setEngines({ unity: cfgFor(E, ctl, { preLand: { playthrough: { command: `node "${fwd(sleepStub)}"`, minutes: 0.02 } } }) });
    queue(E, [['T-841', 'feat/a'], ['T-843', 'feat/c']]);
    const r = probe(TRAIN);
    await guard('C3 playgate 5 no verdict: a playthrough cut at its minutes gives no verdict; the lanes still land; a warn playthrough event', () => [
      (r.landed || []).join() === 'T-841,T-843' && runsOf(ctl).length === 1 && (r.handed || []).length === 0
        && playEv().some((e) => e.status === 'warn'),
      JSON.stringify({ r, events: playEv() })]);
  }

  // ================= c6. not configured =================
  {
    resetState();
    const E = engineRepo({ 'feat/a': { 'a.txt': 'a\n' }, 'feat/c': { 'c.txt': 'c\n' } });
    const ctl = path.join(T, 'ctl-off');
    setEngines({ unity: cfgFor(E, ctl) });
    queue(E, [['T-851', 'feat/a'], ['T-853', 'feat/c']]);
    const r = probe(TRAIN);
    const runs = runsOf(ctl);
    await guard('C3 playgate 6 not configured: no preLand key, so no playthrough run and no playthrough event; one land run as in 380g g1', () => [
      (r.landed || []).join() === 'T-851,T-853' && runs.length === 1 && runs[0].only === null && playOf(ctl).length === 0 && playEv().length === 0,
      JSON.stringify({ r, runs })]);
  }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the temp sweep */ }
}
