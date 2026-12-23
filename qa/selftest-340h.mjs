/**
 * qa/selftest-340h.mjs — 3.40 (h): the weakened-tests check at the engine queue door, in the engine repo
 * (harness/engine-weakening.mjs). Scaffolding as qa/selftest-330q.mjs: a stand-in studio, a made-up engine repo, the real
 * queueUnityTask in a child process. The land script is scripts/land.mjs in the engine repo (never run).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340H({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340h-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340h-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  const S = path.join(tmpRoot, `340h-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const setEngines = (engines) => write(S, 'studio/game.json', `${JSON.stringify({ engines }, null, 2)}\n`);
  setEngines({});
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340h.jsonl');
  const trace = path.join(T, 'git-trace.txt');
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-340h-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...env }, encoding: 'utf8', timeout: 120000 });
    try { fs.rmSync(f, { force: true }); } catch { /* swept */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(l), _out: out(r).slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const reset = () => { for (const x of ['train', 'engine', 'comm', 'gates', 'tmp', 'locks']) fs.rmSync(path.join(S, '.studio', x), { recursive: true, force: true, maxRetries: 80, retryDelay: 500 }); fs.rmSync(path.join(S, 'studio', 'task-holds.json'), { force: true }); fs.writeFileSync(evFile, ''); fs.rmSync(trace, { force: true }); };
  const queue = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'train', 'unity-queue.json'), 'utf8')); } catch { return []; } };
  const holds = () => { try { return JSON.parse(fs.readFileSync(path.join(S, 'studio', 'task-holds.json'), 'utf8')).tasks || {}; } catch { return {}; } };
  const Q = (task, branch) => `import { queueUnityTask } from ${u('harness/unity-train.mjs')};
const r = queueUnityTask(process.cwd(), { engine: 'unity', task: ${JSON.stringify(task)}, branch: ${JSON.stringify(branch)}, agent: 'porter-a' });
console.log(JSON.stringify({ ok: r.ok, error: r.error || null, message: r.message }));`;
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const TEST = (extra = '') => `${extra}[Test]\npublic void Works() {\n  Assert.AreEqual(1, 1);\n}\n`;
  const lanes = {
    del: (R) => { g(R, 'rm', '-q', 'Tests/FooTests.cs'); },
    ign: (R) => write(R, 'Tests/FooTests.cs', TEST('[Ignore("later")]\n')),
    cat: (R) => write(R, 'Tests/FooTests.cs', TEST('[Category("Slow")]\n')),
    land: (R) => write(R, 'scripts/land.mjs', '// changed\n'),
    plain: (R) => write(R, 'x.txt', 'plain\n'),
  };
  const engineRepo = () => {
    const R = path.join(T, `repo-${++pn}`);
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main');
    write(R, 'Tests/FooTests.cs', TEST()); write(R, 'Tests/BarTests.cs', TEST()); write(R, 'scripts/land.mjs', '// land\n'); write(R, 'x.txt', 'x\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'start');
    for (const [br, fn] of Object.entries(lanes)) { g(R, 'checkout', '-q', '-B', `feat/${br}`, 'port/main'); fn(R); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); }
    g(R, 'checkout', '-q', 'port/main');
    return R;
  };
  const cfgFor = (R, extra = {}) => ({ land: `node "scripts/land.mjs" {branch}`, target: 'port/main', cwd: fwd(R), timeoutMin: 5, ...extra });
  const wk = () => evs(/^engine\.weakening$/);
  const kinds = (e) => (e.meta?.findings || []).map((f) => f.kind).join();
  const setup = (extra) => { reset(); const R = engineRepo(); setEngines({ unity: cfgFor(R, extra) }); return R; };

  { // h1
    setup();
    const r = probe(Q('T-1', 'feat/del'));
    const e = wk();
    await guard('3.40 (h1) a lane that deletes a test file in the engine repo: one test-deleted finding, the event engine.weakening, the line in the queue message, and the lane is queued and, with no setting (4.0.0), held for the owner (fails before this change: no event)', () => [
      r.ok && e.length === 1 && kinds(e[0]) === 'test-deleted' && e[0].meta.mode === 'hold' && /T-1: 1 weakened test in the engine repo \(held for the owner\)/.test(r.message) && queue().map((x) => x.task).join() === 'T-1' && Boolean(holds()['T-1']?.trainHold),
      J({ r, e: e.map((x) => x.meta), q: queue() })]);
  }
  { // h2
    setup();
    const r = probe(Q('T-2', 'feat/ign'));
    const e = wk();
    await guard('3.40 (h2) a lane that adds [Ignore] to a test: one skip-added finding with file and line, queued (fails before this change: no event)', () => [
      r.ok && e.length === 1 && kinds(e[0]) === 'skip-added' && e[0].meta.findings[0].file === 'Tests/FooTests.cs' && e[0].meta.findings[0].line === 1 && queue().length === 1,
      J({ r, e: e.map((x) => x.meta) })]);
  }
  { // h3
    setup({ weakening: { categories: ['Slow'] } });
    const r = probe(Q('T-3', 'feat/cat'));
    const e = wk();
    const n1 = e.length;
    setup();
    probe(Q('T-3', 'feat/cat'));
    await guard('3.40 (h3) a lane that puts a test in a category from engines.<x>.weakening.categories: one category-added finding; with no categories configured the same lane has none (fails before this change: no event)', () => [
      r.ok && n1 === 1 && kinds(e[0]) === 'category-added' && wk().length === 0, J({ r, e: e.map((x) => x.meta), after: wk().length })]);
  }
  { // h4
    setup();
    const r = probe(Q('T-4', 'feat/land'));
    const e = wk();
    setup({ ownerPaths: ['Tests/Bar*'] });
    probe(Q('T-4', 'feat/land'));
    await guard('3.40 (h4) a lane that changes the land script (the default owner path) gets one owner-path finding; with ownerPaths set to other globs it gets none (fails before this change: no event)', () => [
      r.ok && e.length === 1 && kinds(e[0]) === 'owner-path' && e[0].meta.findings[0].file === 'scripts/land.mjs' && wk().length === 0, J({ r, e: e.map((x) => x.meta), after: wk().length })]);
  }
  { // h5
    setup({ weakening: { mode: 'hold' } });
    const r = probe(Q('T-5', 'feat/del'));
    const h = holds()['T-5']?.trainHold;
    const e = wk();
    await guard('3.40 (h5) mode hold: the lane keeps its place but has a train hold set for the owner (ownerOnly) naming the finding; the event is blocked (fails before this change: no hold)', () => [
      r.ok && h && h.ownerOnly === true && /Tests\/FooTests\.cs:1 test-deleted/.test(h.why) && /needs the owner/.test(h.why) && e.length === 1 && e[0].status === 'blocked' && /held for the owner/.test(r.message),
      J({ r, h, e: e.map((x) => [x.status, x.msg]) })]);
  }
  { // h6
    setup({ weakening: { mode: 'off' } });
    const a = probe(Q('T-6', 'feat/del'));
    const offN = wk().length;
    setup();
    const b = probe(Q('T-6', 'feat/plain'), { GIT_TRACE: trace });
    const tr = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '';
    await guard('3.40 (h6) mode off judges nothing; a lane with no test change in report mode emits no event and runs no -U0 diff (fails before this change: n/a, green; guards the quiet path)', () => [
      a.ok && b.ok && offN === 0 && wk().length === 0 && tr.length > 0 && !/ -U0 /.test(tr), J({ a: a.ok, b: b.ok, offN, n: wk().length, trace: tr.length })]);
  }
  { // h7
    setup();
    probe(Q('T-7', 'feat/del'));
    const r = probe(Q('T-7', 'feat/del'));
    await guard('3.40 (h7) the same head queued twice is judged once: one event, the entry keeps the verdict (fails before this change: no event at all)', () => [
      r.ok && wk().length === 1 && queue().length === 1 && queue()[0].weakening?.n === 1, J({ r, n: wk().length, q: queue() })]);
  }
  { // h8
    reset();
    const R = engineRepo();
    g(R, 'checkout', '-q', 'port/main');
    g(R, 'rm', '-q', 'Tests/BarTests.cs'); write(R, 'Tests/FooTests.cs', TEST('[Ignore("t")]\n')); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'target weakens');
    setEngines({ unity: cfgFor(R) });
    const r = probe(Q('T-8', 'feat/plain'));
    await guard('3.40 (h8) the target gained weakenings after the lane branched: the lane, whose own commits change one plain file, has no finding and no event (merge base, not the two-dot diff)', () => [
      r.ok && wk().length === 0 && queue().length === 1, J({ r, n: wk().length })]);
  }
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept */ }
}
