/**
 * qa/selftest-300m.mjs — 3.00 (m): the first train after an upgrade is a trial (harness/upgrade-trial.mjs), and
 * `npm run page` is one page for the owner (harness/owner-page.mjs).
 * Trial functions run in a child process on a temp folder (a train ends in its own process). The merge, the rollback and
 * `trial clear` run in a git copy of the studio. The page runs in a studio copy with a seeded event log.
 */
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, fileUrlOf as fileUrlRelSOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest300M({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300m-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the child gets a cut-down environment; it needs Windows' own system variables, which any real shell has.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|COMPUTERNAME|OS|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const evFile = path.join(T, 'events.jsonl');
  const evs = eventsFileOf(evFile);
  const u = fileUrlRelSOf(dir);
  let pn = 0;
  const fresh = () => { const r = path.join(T, `root-${++pn}`); fs.mkdirSync(path.join(r, '.studio'), { recursive: true }); return r; };
  const run = (r, code, env = {}) => {
    const f = path.join(T, `probe-${++pn}.mjs`);
    fs.writeFileSync(f, `import * as U from ${u('harness/upgrade-trial.mjs')};\nimport { emitEvent } from ${u('harness/event.mjs')};\nconst root = ${JSON.stringify(r)};\nconst tid = \`20260101-000000-\${process.pid}\`;\nconst done = (type, meta = {}) => emitEvent({ type, agent: 'train', msg: 'done', meta: { train: tid, ...meta } });\n${code}`);
    const x = spawnSync(process.execPath, [f], { windowsHide: true, cwd: r, env: { ...clean, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: r, ...env }, encoding: 'utf8', timeout: 120000 });
    try { fs.rmSync(f, { force: true }); } catch { /* the temp folder goes at the end */ }
    const l = String(x.stdout || '').split('\n').filter((y) => y.startsWith('{')).pop();
    try { return { ...JSON.parse(l), status: x.status }; } catch { return { status: x.status, _raw: out(x).slice(-1500) }; }
  };
  const marker = (r) => { try { return JSON.parse(fs.readFileSync(path.join(r, '.studio', 'upgrade-trial.json'), 'utf8')); } catch { return null; } };
  const notices = (r) => { try { return fs.readFileSync(path.join(r, '.studio', 'comm', 'notices.jsonl'), 'utf8').split('\n').filter(Boolean).length; } catch { return 0; } };
  const count = (re) => evs().filter((e) => re.test(e.type)).length;
  const start = (kinds) => `U.startTrial(root, { from: '2.99.0', to: '3.0.0', backup: 'backup/pre-3.0.0', by: 'Pat', kinds: ${JSON.stringify(kinds)} });`;
  const S = path.join(tmpRoot, `300m-studio-${process.pid}`);

  try {
    // ---- a: a train that ends by itself passes its kind's trial ----
    const ra = fresh();
    const a1 = run(ra, `${start(['web', 'unity'])}
await U.trialRun(root, 'web', async () => { done('task.train.done'); return { ok: true, id: tid, landed: ['T-1'], dropped: [], deferred: [] }; });
console.log(JSON.stringify({ pending: U.readTrial(root).pending, pause: U.trialPause(root, 'web') }));`);
    const passed1 = count(/^upgrade\.trial\.passed$/);
    const a2 = run(ra, `await U.trialRun(root, 'unity', async () => { done('task.train.unity.done'); return { ok: false, id: tid, landed: [], dropped: [{ task: 'T-2' }], deferred: [] }; });
console.log(JSON.stringify({ left: U.readTrial(root) }));`);
    await guard('3.00 (m1) a green web train and a red engine train each pass the trial for their kind: one upgrade.trial.passed event each, the kind leaves the marker, and the marker goes when none is left (fails before this fix: no marker and no event existed)', () => [
      JSON.stringify(a1.pending) === '["unity"]' && a1.pause === '' && passed1 === 1 && a2.left === null && count(/^upgrade\.trial\.passed$/) === 2 && marker(ra) === null, JSON.stringify({ a1, a2, passed1, m: marker(ra) })]);

    // ---- b: a harness error fails it; a cancel, a signal and a refusal do not ----
    const rb = fresh();
    const b1 = run(rb, `${start(['web', 'unity'])}
let caught = '';
try { await U.trialRun(root, 'unity', async () => { throw new Error('Cannot read properties of undefined (reading land)\\n    at run (x.mjs:1:1)'); }); } catch (e) { caught = e.message; }
await U.trialRun(root, 'unity', async () => ({ ok: true })); // no trial left for unity: just runs
console.log(JSON.stringify({ caught, pause: U.trialPause(root, 'unity'), webPause: U.trialPause(root, 'web'), m: U.readTrial(root) }));`);
    const failedEv = evs().filter((e) => e.type === 'upgrade.trial.failed');
    await guard('3.00 (m2) a train that ends by a thrown error fails the trial: the error still reaches the caller, automatic unity starts pause (web does not), and exactly one alert event and one notice go out with the words "the first unity train on 3.0.0 ended with a harness error: Cannot read properties of undefined (reading land). Trains are paused. Roll back: ... trial clear" (fails before this fix: the train just died and starts went on)', () => [
      /^Cannot read/.test(b1.caught) && /harness error \(Cannot read properties of undefined \(reading land\)\)/.test(b1.pause) && b1.webPause === '' && JSON.stringify(b1.m?.pending) === '["web"]'
        && failedEv.length === 1 && /^The first unity train on 3\.0\.0 ended with a harness error: Cannot read properties of undefined \(reading land\)\. Trains are paused\. Roll back: npm run upgrade -- --rollback --by <you>; or carry on: npm run upgrade -- trial clear --by <you>$/.test(failedEv[0].msg) && notices(rb) === 1, JSON.stringify({ b1, failedEv: failedEv.map((e) => e.msg), n: notices(rb) })]);

    const rc = fresh();
    const b2 = run(rc, `${start(['unity'])}
await U.trialRun(root, 'unity', async () => { process.exit(1); });`);
    const rd = fresh();
    const b3 = run(rd, `${start(['unity'])}
await U.trialRun(root, 'unity', async () => { process.exit(130); });`);
    const re = fresh();
    const b4 = run(re, `${start(['web', 'unity'])}
await U.trialRun(root, 'web', async () => { done('task.train.done', { cancelled: true }); return { ok: true, id: tid, cancelled: true, landed: [], dropped: [], deferred: [] }; });
await U.trialRun(root, 'unity', async () => ({ ok: false, id: tid, refused: true, notRun: true, message: 'not enough free memory', landed: [], dropped: [], deferred: [] }));
console.log(JSON.stringify({ m: U.readTrial(root), pause: [U.trialPause(root, 'web'), U.trialPause(root, 'unity')] }));`);
    await guard('3.00 (m3) a crash exit fails the trial and says the exit code; a person\'s Ctrl+C (exit 130), a cancelled train and a memory refusal settle nothing: the kinds stay pending, no pause, no alert (fails before this fix: nothing told a crash from a cancel)', () => [
      marker(rc)?.failed?.unity && /exited \(code 1\) mid-train/.test(marker(rc).failed.unity.error) && marker(rd)?.pending?.[0] === 'unity' && !marker(rd).failed?.unity && JSON.stringify(b4.m?.pending) === '["web","unity"]' && b4.pause.join('') === ''
        && count(/^upgrade\.trial\.failed$/) === 2 && notices(rd) === 0 && notices(re) === 0, JSON.stringify({ b2, b3, b4, mc: marker(rc), md: marker(rd), n: [notices(rc), notices(rd), notices(re)] })]);

    // ---- c: clear resumes, a rollback clears, no marker reads nothing ----
    const none = fresh();
    const c0 = run(none, `console.log(JSON.stringify({ pause: U.trialPause(root, 'web'), lines: U.trialLines(root), ran: await U.trialRun(root, 'web', async () => 7) }));`);
    fs.mkdirSync(S, { recursive: true });
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    const sEnv = { ...clean, ...ident, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-300m.jsonl'), STUDIO_MAIN_ROOT: S, STUDIO_UPGRADE_REFRESH: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-300m-${process.pid}.pem`), CI: '', NODE_OPTIONS: '', npm_lifecycle_event: '' };
    const guardCli = (args) => spawnSync(process.execPath, ['harness/upgrade-guard.mjs', ...args], { windowsHide: true, cwd: S, env: sEnv, encoding: 'utf8', timeout: 240000 });
    const sMarker = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'upgrade-trial.json'), 'utf8')); } catch { return null; } };
    // the upgrade: a branch one version ahead, taken by --merge
    const pkg = JSON.parse(fs.readFileSync(path.join(S, 'package.json'), 'utf8'));
    g(S, 'checkout', '-q', '-b', 'up');
    fs.writeFileSync(path.join(S, 'package.json'), `${JSON.stringify({ ...pkg, version: '9.9.9' }, null, 2)}\n`);
    g(S, 'commit', '-qam', 'harness 9.9.9', '--no-verify');
    g(S, 'checkout', '-q', 'main');
    const merged = guardCli(['--merge', 'up', '--by', 'Pat', '--no-fetch']);
    const m1 = sMarker();
    const shown = guardCli(['trial']);
    await guard('3.00 (m4) `upgrade --merge` writes the trial marker (from, to, the backup branch, who, the kinds waiting) and `upgrade trial` shows it (fails before this fix: no marker)', () => [
      merged.status === 0 && m1?.from === pkg.version && m1.to === '9.9.9' && /^backup\/pre-9\.9\.9/.test(m1.backup || '') && m1.by === 'Pat' && m1.pending.includes('web') && shown.status === 0 && /Upgrade trial: .* -> 9\.9\.9/.test(shown.stdout) && /Waiting for the first train of: web/.test(shown.stdout), JSON.stringify({ merged: out(merged).slice(-800), m1, shown: out(shown) })]);

    // a failed trial in the studio, then `trial clear`
    const pausedRun = spawnSync(process.execPath, ['-e', `import(${fileUrlRelSOf(S)('harness/upgrade-trial.mjs')}).then((U) => { U.settleTrial(${JSON.stringify(S)}, 'web', { error: 'boom' }); console.log(U.trialPause(${JSON.stringify(S)}, 'web')); })`], { windowsHide: true, cwd: S, env: sEnv, encoding: 'utf8', timeout: 60000 });
    const agentTry = spawnSync(process.execPath, ['harness/upgrade-guard.mjs', 'trial', 'clear', '--by', 'Pat'], { windowsHide: true, cwd: S, env: { ...sEnv, STUDIO_LOCK_OWNER: 'builder-a' }, encoding: 'utf8', timeout: 60000 });
    const stillThere = sMarker() !== null;
    const cleared = guardCli(['trial', 'clear', '--by', 'Pat']);
    await guard('3.00 (m5) `trial clear --by <person>` ends the pause (a worker agent is refused and the marker stays); with no marker nothing is read and nothing is paused (fails before this fix: no way to carry on)', () => [
      /harness error \(boom\)/.test(pausedRun.stdout) && agentTry.status !== 0 && stillThere && cleared.status === 0 && /cleared by Pat/.test(cleared.stdout) && sMarker() === null && fs.readFileSync(path.join(S, '.studio', 'events-300m.jsonl'), 'utf8').includes('upgrade.trial.cleared')
        && c0.pause === '' && c0.lines.length === 0 && c0.ran === 7, JSON.stringify({ pausedRun: out(pausedRun), agentTry: out(agentTry), cleared: out(cleared), c0 })]);

    // a rollback clears the marker (merge again on a fresh branch tip, then roll it back)
    g(S, 'checkout', '-q', '-b', 'up2', 'up');
    fs.writeFileSync(path.join(S, 'package.json'), `${JSON.stringify({ ...pkg, version: '9.9.10' }, null, 2)}\n`);
    g(S, 'commit', '-qam', 'harness 9.9.10', '--no-verify');
    g(S, 'checkout', '-q', 'main');
    const merged2 = guardCli(['--merge', 'up2', '--by', 'Pat', '--no-fetch']);
    const hadMarker = sMarker() !== null;
    const back = guardCli(['--rollback', '--by', 'Pat']);
    await guard('3.00 (m6) a rollback of the upgrade clears the trial marker (fails before this fix: the marker stayed and paused trains of a harness no longer there)', () => [
      merged2.status === 0 && hadMarker && back.status === 0 && sMarker() === null, JSON.stringify({ merged2: out(merged2).slice(-600), hadMarker, back: out(back).slice(-600) })]);

    await selftestPage({ guard, S, sEnv, g, out, evs, count, tmpRoot, T, clean, dir, http });
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}

// The page checks come with section 2.
async function selftestPage() {}
