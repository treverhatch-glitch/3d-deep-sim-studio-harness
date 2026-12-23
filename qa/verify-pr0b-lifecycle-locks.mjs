#!/usr/bin/env node
/**
 * qa/verify-pr0b-lifecycle-locks.mjs — Wave 2 PR-0B (C-25, C-27, C-32 editor-service) regression suite.
 * Run: node qa/verify-pr0b-lifecycle-locks.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const u = (root, rel) => pathToFileURL(path.join(root, rel)).href;
const fwd = (p) => String(p).replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ident = {
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
const git = (cwd, ...args) => spawnSync('git', ['-c', 'core.autocrlf=false', ...args], {
  cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...ident },
});

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr0b-'));
const results = [];
const spawnedPids = [];

async function check(id, fn) {
  try {
    const r = await fn();
    results.push({ id, ok: Boolean(r?.ok), detail: r?.detail || '' });
  } catch (err) {
    results.push({ id, ok: false, detail: `THREW: ${err?.stack || err?.message || err}` });
  }
}

function copyMiniStudio(dest) {
  fs.mkdirSync(dest, { recursive: true });
  for (const d of ['harness', 'scripts', 'qa']) {
    fs.cpSync(path.join(REPO, d), path.join(dest, d), { recursive: true });
  }
  fs.copyFileSync(path.join(REPO, 'package.json'), path.join(dest, 'package.json'));
  fs.mkdirSync(path.join(dest, 'studio'), { recursive: true });
  fs.mkdirSync(path.join(dest, '.studio', 'locks'), { recursive: true });
}

/** Spawn a child that holds `lockName` in `lockDir` for `holdMs`, creating `marker` while held. */
async function holdMutex(lockDir, lockName, marker, holdMs) {
  fs.mkdirSync(lockDir, { recursive: true });
  const fsafeUrl = u(REPO, 'harness/fsafe.mjs');
  const script = `import fs from 'node:fs';
import { withFileLock, sleepMs } from ${JSON.stringify(fsafeUrl)};
withFileLock(${JSON.stringify(lockName)}, () => {
  fs.writeFileSync(${JSON.stringify(marker)}, 'held');
  try { sleepMs(${holdMs}); } finally { try { fs.rmSync(${JSON.stringify(marker)}, { force: true }); } catch {} }
}, { dir: ${JSON.stringify(lockDir)}, timeoutMs: 5000 });
`;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    stdio: 'ignore', windowsHide: true,
  });
  if (child.pid) spawnedPids.push(child.pid);
  const t0 = Date.now();
  while (!fs.existsSync(marker) && Date.now() - t0 < 8000) await sleep(15);
  return { child, done: new Promise((r) => child.on('exit', () => r())) };
}

function cleanChildEnv(extra = {}) {
  const clean = {};
  if (process.platform === 'win32') {
    for (const k of Object.keys(process.env)) {
      if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramFiles\(x86\)|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) {
        clean[k] = process.env[k];
      }
    }
  } else {
    Object.assign(clean, process.env);
  }
  for (const k of Object.keys(clean)) {
    if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  }
  return { ...clean, ...ident, ...extra };
}

try {
  // 1. PR0B-C25-localEdits: localEditsGate fails closed when git status or git diff errors
  await check('PR0B-C25-localEdits', async () => {
    const { localEditsGate } = await import(u(REPO, 'harness/upgrade-local-edits.mjs'));
    const lines1 = [];
    const r1 = localEditsGate({
      root: tmp, sha: 'HEAD', lines: lines1,
      git: () => ({ status: 128, stdout: '', stderr: 'fatal: Unable to create index.lock: File exists.' }),
    });
    let step = 0;
    const lines2 = [];
    const r2 = localEditsGate({
      root: tmp, sha: 'HEAD', lines: lines2,
      git: () => {
        step += 1;
        if (step === 1) return { status: 0, stdout: '', stderr: '' };
        if (step === 2) return { status: 0, stdout: 'abc123\n', stderr: '' };
        return { status: 128, stdout: '', stderr: 'fatal: bad revision' };
      },
    });
    const ok = typeof r1.stop === 'string' && r1.stop.length > 0 && /index\.lock|git status failed/i.test(r1.stop)
      && typeof r2.stop === 'string' && r2.stop.length > 0 && /bad revision|git diff failed/i.test(r2.stop);
    return { ok, detail: JSON.stringify({ stop1: r1.stop || null, stop2: r2.stop || null }) };
  });

  // 2. PR0B-C25-upgradeGuard-pid: runningTrains verifies process identity (reused PID ignored)
  await check('PR0B-C25-upgradeGuard-pid', async () => {
    const { runningTrains } = await import(u(REPO, 'harness/upgrade-guard.mjs'));
    const root = path.join(tmp, 'ug-pid');
    const locks = path.join(root, '.studio', 'locks');
    fs.mkdirSync(locks, { recursive: true });
    // Live PID (ours) with mismatched start identity -> must NOT be treated as a live train
    fs.writeFileSync(path.join(locks, 'unity-train.lock'), JSON.stringify({
      id: 'tr-reused', pid: process.pid, at: Date.now(), by: 'old',
      identity: { start: 1000, proc: 'wrong-proc-tag' },
    }));
    const reused = runningTrains(root);
    // Live PID without mismatched identity -> MUST still be detected
    fs.writeFileSync(path.join(locks, 'unity-train.lock'), JSON.stringify({
      id: 'tr-live', pid: process.pid, at: Date.now(), by: 'live',
    }));
    const live = runningTrains(root);
    const ok = reused.length === 0 && live.length === 1 && live[0].id === 'tr-live';
    return { ok, detail: JSON.stringify({ reused, live }) };
  });

  // 3. PR0B-C25-upgradeGuard-locks: upgradeMerge and runRefreshBackground take withFileLock('upgrade')
  await check('PR0B-C25-upgradeGuard-locks', async () => {
    const { upgradeMerge, runRefreshBackground } = await import(u(REPO, 'harness/upgrade-guard.mjs'));
    const root = path.join(tmp, 'ug-locks');
    fs.mkdirSync(path.join(root, 'harness'), { recursive: true });
    fs.mkdirSync(path.join(root, '.studio', 'locks'), { recursive: true });
    fs.copyFileSync(path.join(REPO, 'harness', 'fsafe.mjs'), path.join(root, 'harness', 'fsafe.mjs'));
    fs.copyFileSync(path.join(REPO, 'harness', 'helpers.mjs'), path.join(root, 'harness', 'helpers.mjs'));
    fs.copyFileSync(path.join(REPO, 'harness', 'proc-identity.mjs'), path.join(root, 'harness', 'proc-identity.mjs'));
    fs.copyFileSync(path.join(REPO, 'harness', 'permission.mjs'), path.join(root, 'harness', 'permission.mjs'));
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 't', version: '1.0.0' }));
    git(root, 'init', '-q', '-b', 'main');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'init', '--no-verify');
    const locksDir = path.join(root, '.studio', 'locks');

    // (a) runRefreshBackground must wait on upgrade.mutex
    const marker1 = path.join(tmp, 'ug-m1');
    const h1 = await holdMutex(locksDir, 'upgrade', marker1, 450);
    const probeScript = path.join(tmp, 'ug-refresh-probe.mjs');
    fs.writeFileSync(probeScript, `import fs from 'node:fs'; console.log(JSON.stringify({ markerPresent: fs.existsSync(${JSON.stringify(marker1)}) }));\n`);
    const t0 = Date.now();
    const rr = runRefreshBackground(root, [probeScript], cleanChildEnv({ STUDIO_UPGRADE_REFRESH_WAIT_S: '10' }));
    const msRefresh = Date.now() - t0;
    await h1.done;
    let parsed = {};
    try { parsed = JSON.parse(String(rr.stdout || '').trim().split('\n').pop()); } catch {}

    // (b) upgradeMerge must wait on upgrade.mutex (hold longer than git startup)
    const marker2 = path.join(tmp, 'ug-m2');
    const h2 = await holdMutex(locksDir, 'upgrade', marker2, 2000);
    const t1 = Date.now();
    const um = await upgradeMerge({ ref: 'HEAD', by: 'Dana', root, env: cleanChildEnv() });
    const msMerge = Date.now() - t1;
    const marker2After = fs.existsSync(marker2);
    await h2.done;

    const ok = parsed.markerPresent === false && msRefresh >= 300
      && um.ok === true && marker2After === false && msMerge >= 1800;
    return { ok, detail: JSON.stringify({ parsed, msRefresh, umOk: um.ok, marker2After, msMerge }) };
  });

  // 4. PR0B-C25-lanes: 0 process.kill in lanes.mjs (Retraction 2); refreshLane + recordRefresh locks & writeAtomic
  await check('PR0B-C25-lanes', async () => {
    const src = fs.readFileSync(path.join(REPO, 'harness', 'lanes.mjs'), 'utf8');
    const noKill = !/\bprocess\.kill\b/.test(src);
    const noRawRename = !/fs\.renameSync/.test(src);

    const S = path.join(tmp, 'lanes-studio');
    copyMiniStudio(S);
    fs.writeFileSync(path.join(S, 'README.md'), 'hi\n');
    git(S, 'init', '-q', '-b', 'main');
    git(S, 'add', '-A');
    git(S, 'commit', '-qm', 'init', '--no-verify');
    const laneDir = path.join(S, '.lanes', 'bld-1');
    fs.mkdirSync(path.dirname(laneDir), { recursive: true });
    git(S, 'worktree', 'add', '-q', '-b', 'lane/bld-1', laneDir, 'main');
    const locksDir = path.join(S, '.studio', 'locks');

    // (a) refreshLane waits on lane-refresh-<fileSafe(name)> (hold longer than node+git startup)
    const mLane = path.join(tmp, 'lanes-m1');
    const hLane = await holdMutex(locksDir, 'lane-refresh-T-901', mLane, 2500);
    const t0 = Date.now();
    const probe1 = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { refreshLane } from ${JSON.stringify(u(S, 'harness/lanes.mjs'))};
      const r = await refreshLane(${JSON.stringify(S)}, { task: 'T-901', agent: 'bld-1', branch: 'lane/bld-1', dir: ${JSON.stringify(laneDir)} }, { by: 'Dana', tests: false, busyOk: true });
      console.log(JSON.stringify({ status: r.status, markerAfter: fs.existsSync(${JSON.stringify(mLane)}) }));
    `], { cwd: S, encoding: 'utf8', windowsHide: true, env: cleanChildEnv({ STUDIO_MAIN_ROOT: S }) });
    const msLane = Date.now() - t0;
    await hLane.done;
    const p1 = (() => { try { return JSON.parse(String(probe1.stdout || '').trim().split('\n').pop()); } catch { return { raw: probe1.stderr }; } })();

    // (b) recordRefresh waits on lanes-refresh-log
    const mLog = path.join(tmp, 'lanes-m2');
    const hLog = await holdMutex(locksDir, 'lanes-refresh-log', mLog, 2500);
    const t1 = Date.now();
    const probe2 = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import { refreshLane, readRefreshes } from ${JSON.stringify(u(S, 'harness/lanes.mjs'))};
      const r = await refreshLane(${JSON.stringify(S)}, { task: 'T-901', agent: 'bld-1', branch: 'lane/bld-1', dir: ${JSON.stringify(laneDir)} }, { by: 'Dana', tests: false, busyOk: true });
      console.log(JSON.stringify({ status: r.status, markerAfter: fs.existsSync(${JSON.stringify(mLog)}), rec: Boolean(readRefreshes(${JSON.stringify(S)})['T-901']) }));
    `], { cwd: S, encoding: 'utf8', windowsHide: true, env: cleanChildEnv({ STUDIO_MAIN_ROOT: S }) });
    const msLog = Date.now() - t1;
    await hLog.done;
    const p2 = (() => { try { return JSON.parse(String(probe2.stdout || '').trim().split('\n').pop()); } catch { return { raw: probe2.stderr }; } })();

    const ok = noKill && noRawRename
      && p1.status === 'ok' && p1.markerAfter === false && msLane >= 2200
      && p2.status === 'ok' && p2.markerAfter === false && p2.rec === true && msLog >= 2200;
    return { ok, detail: JSON.stringify({ noKill, noRawRename, p1, msLane, p2, msLog }) };
  });

  // 5. PR0B-C27-fsafe: writeAtomic writes in place by default and throws EATOMIC when strict; withFileLock holds across an async fn
  await check('PR0B-C27-fsafe', async () => {
    const { writeAtomic, withFileLock } = await import(u(REPO, 'harness/fsafe.mjs'));
    const dir = path.join(tmp, 'fsafe');
    fs.mkdirSync(dir, { recursive: true });
    const f = path.join(dir, 'state.json');
    fs.writeFileSync(f, '{"v":1}');
    const failRename = () => { throw Object.assign(new Error('busy'), { code: 'EPERM' }); };

    // (a) default: writes in place and returns 'direct'
    let warned = 0;
    const onWarn = () => { warned += 1; };
    const modeDirect = writeAtomic(f, '{"v":2}', { rename: failRename, retryable: () => true, delays: [1], warn: onWarn });
    const directText = fs.readFileSync(f, 'utf8');

    // (b) strict: true throws EATOMIC, warns, and preserves the file
    let errCode = null;
    try { writeAtomic(f, '{"v":3}', { rename: failRename, retryable: () => true, delays: [1, 1], strict: true, warn: onWarn }); }
    catch (e) { errCode = e?.code || 'ERR'; }
    const preserved = fs.readFileSync(f, 'utf8');

    // (c) withFileLock holds lock across async fn and releases via moveAside (no raw rmSync of key in release)
    const ldir = path.join(dir, 'locks');
    let heldMidAsync = false;
    await withFileLock('async-hold', async () => {
      await sleep(60);
      heldMidAsync = fs.existsSync(path.join(ldir, 'async-hold.mutex'));
    }, { dir: ldir });
    const releasedAfterAsync = !fs.existsSync(path.join(ldir, 'async-hold.mutex'));

    // (d) stolen lock during body -> ELOCKLOST and new holder's token preserved; release uses moveAside
    let lostCode = null;
    const stolenTok = JSON.stringify({ pid: process.pid + 1, host: 'other', at: Date.now() });
    try {
      withFileLock('steal-check', () => {
        fs.writeFileSync(path.join(ldir, 'steal-check.mutex'), stolenTok);
      }, { dir: ldir });
    } catch (e) { lostCode = e?.code || 'ERR'; }
    const stolenKept = fs.readFileSync(path.join(ldir, 'steal-check.mutex'), 'utf8') === stolenTok;
    const ok = modeDirect === 'direct' && directText === '{"v":2}' && errCode === 'EATOMIC' && preserved === '{"v":2}' && warned === 2
      && heldMidAsync === true && releasedAfterAsync === true && lostCode === 'ELOCKLOST' && stolenKept === true;
    return {
      ok,
      detail: JSON.stringify({ modeDirect, directText, errCode, preserved, warned, heldMidAsync, releasedAfterAsync, lostCode, stolenKept }),
    };
  });

  // PR0B-C27-asyncExclusion: a second caller in this process is refused while an async holder awaits; a nested one re-enters
  await check('PR0B-C27-asyncExclusion', async () => {
    const { withFileLock } = await import(u(REPO, 'harness/fsafe.mjs'));
    const dir = path.join(tmp, 'async-excl');
    let nested = false;
    let entered = false;
    let other = null;
    const first = withFileLock('one', async () => {
      await sleep(80);
      nested = withFileLock('one', () => true, { dir });
    }, { dir });
    await sleep(20);
    try { await withFileLock('one', async () => { entered = true; }, { dir }); } catch (e) { other = e.code; }
    await first;
    const after = withFileLock('one', () => true, { dir });
    const ok = other === 'ELOCKBUSY' && !entered && nested === true && after === true;
    return { ok, detail: JSON.stringify({ other, entered, nested, after }) };
  });

  // PR0B-C27-lockedRefresh: a refresh result survives a lost lock (with a warning); a second refresh is refused
  await check('PR0B-C27-lockedRefresh', async () => {
    const { lockedRefresh } = await import(u(REPO, 'harness/lane-refresh-lock.mjs'));
    const root = path.join(tmp, 'locked-refresh');
    const events = [];
    const opts = { refuse: (why) => ({ status: 'refused', why }), emit: (e) => events.push(e) };
    const lost = await lockedRefresh(root, 'T-1', opts, async () => {
      await sleep(10);
      fs.writeFileSync(path.join(root, '.studio', 'locks', 'lane-refresh-T-1.mutex'), '{"pid":1,"host":"other","at":1}');
      return { status: 'ok' };
    });
    fs.rmSync(path.join(root, '.studio', 'locks', 'lane-refresh-T-1.mutex'), { force: true });
    let second = null;
    await lockedRefresh(root, 'T-2', opts, async () => {
      second = await lockedRefresh(root, 'T-2', { ...opts }, async () => ({ status: 'nested' }));
      return { status: 'ok' };
    });
    const first = lockedRefresh(root, 'T-3', opts, async () => { await sleep(50); return { status: 'ok' }; });
    const busy = await lockedRefresh(root, 'T-3', opts, async () => ({ status: 'ran' }));
    await first;
    const ok = lost.status === 'ok' && events.length === 1 && events[0].type === 'lanes.refresh.lock_lost'
      && second?.status === 'nested' && busy.status === 'refused';
    return { ok, detail: JSON.stringify({ lost, events: events.map((e) => e.type), second, busy: busy.status }) };
  });

  // PR0B-C27-lockUpgrade: a claim held under the old case-preserved file name still blocks and is released
  await check('PR0B-C27-lockUpgrade', async () => {
    const S = path.join(tmp, 'lock-upgrade');
    copyMiniStudio(S);
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import fs from 'node:fs';
      import path from 'node:path';
      import { createHash } from 'node:crypto';
      import { claim, status, release } from ${JSON.stringify(u(S, 'harness/lock.mjs'))};
      const key = 'path:Assets/Old.cs';
      const file = path.join(${JSON.stringify(path.join(S, '.studio', 'locks'))},
        key.replace(/[^a-zA-Z0-9._-]/g, '_') + '.' + createHash('sha1').update(key).digest('hex').slice(0, 10) + '.lock');
      const expiresAt = new Date(Date.now() + 600000).toISOString();
      fs.writeFileSync(file, JSON.stringify({ key, owner: 'old-owner-1', expiresAt }));
      const seen = status(key);
      const other = claim(key, 'new-owner-1');
      const rel = release(key, 'old-owner-1');
      const next = claim(key, 'new-owner-1');
      console.log(JSON.stringify({ seen: seen.locked, other: other.ok, released: rel.released, next: next.ok }));
    `], { cwd: S, encoding: 'utf8', windowsHide: true, env: cleanChildEnv({ STUDIO_MAIN_ROOT: S }) });
    const j = (() => { try { return JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch { return { raw: `${r.stdout}${r.stderr}` }; } })();
    const ok = j.seen === true && j.other === false && j.released === true && j.next === true;
    return { ok, detail: JSON.stringify(j) };
  });

  // 6. PR0B-C27-lockCase: lockPath folds case for path: keys so status() is case-insensitive
  await check('PR0B-C27-lockCase', async () => {
    const S = path.join(tmp, 'lock-case');
    copyMiniStudio(S);
    git(S, 'init', '-q', '-b', 'main');
    git(S, 'add', '-A');
    git(S, 'commit', '-qm', 'init', '--no-verify');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { claim, status, release } from ${JSON.stringify(u(S, 'harness/lock.mjs'))};
      const c = claim('path:Assets/Game/CaseTest.cs', 'builder-case1');
      const stUpper = status('path:Assets/Game/CaseTest.cs');
      const stLower = status('path:assets/game/casetest.cs');
      const rel = release('path:assets/game/casetest.cs', 'builder-case1');
      const stAfter = status('path:Assets/Game/CaseTest.cs');
      console.log(JSON.stringify({ okClaim: c.ok, upper: stUpper.locked, lower: stLower.locked, owner: stLower.lock?.owner || null, released: rel.released, after: stAfter.locked }));
    `], { cwd: S, encoding: 'utf8', windowsHide: true, env: cleanChildEnv({ STUDIO_MAIN_ROOT: S }) });
    const j = (() => { try { return JSON.parse(String(r.stdout || '').trim().split('\n').pop()); } catch { return { raw: `${r.stdout}${r.stderr}` }; } })();
    const ok = j.okClaim === true && j.upper === true && j.lower === true && j.owner === 'builder-case1' && j.released === true && j.after === false;
    return { ok, detail: JSON.stringify(j) };
  });

  // 7. PR0B-C27-heavyThrottle: killHolderTree throttles listProcs on win32
  await check('PR0B-C27-heavyThrottle', async () => {
    const { killHolderTree } = await import(u(REPO, 'harness/heavy.mjs'));
    const t0 = Date.now() - 60000;
    const holder = { pid: 100, identity: { start: t0 }, tree: { root: 100, groups: [], children: { 200: { start: t0 + 1000, cmd: 'cmd.exe' } } } };
    const startWall = Date.now();
    let calls = 0;
    const listProcs = () => {
      calls += 1;
      // Survivor stays alive for 1600ms, then disappears
      if (Date.now() - startWall < 1600) {
        return [{ pid: 300, ppid: 200, start: t0 + 2000, cmd: 'node.exe' }];
      }
      return [];
    };
    const res = killHolderTree(holder, {
      listProcs, exec: () => ({ status: 0 }), platform: 'win32', graceMs: 400, self: 999,
    });
    const ok = calls <= 8 && res.killed.length === 1 && res.survivors.length === 0;
    return { ok, detail: JSON.stringify({ calls, killed: res.killed, survivors: res.survivors }) };
  });

  // 8. PR0B-C27-gateSpawn: the real streamGate captures the whole output of a real short child
  await check('PR0B-C27-gateSpawn', async () => {
    const { runGateCommand } = await import(u(REPO, 'harness/gate-spawn.mjs'));
    const script = path.join(tmp, 'gate-child.mjs');
    fs.writeFileSync(script, `for (let i = 0; i < 2000; i += 1) console.log('line ' + i);\nconsole.error('LAST_ON_STDERR');\n`);
    const chunks = [];
    const r = await runGateCommand(`"${process.execPath}" "${script}"`, {
      cwd: tmp, outFile: path.join(tmp, 'gate.log'), onData: (t) => chunks.push(t),
    });
    const text = chunks.join('');
    const lines = text.split('\n').filter((l) => l.startsWith('line ')).length;
    const ok = r.status === 0 && lines === 2000 && text.includes('line 1999') && text.includes('LAST_ON_STDERR');
    return { ok, detail: JSON.stringify({ status: r.status, lines, bytes: text.length }) };
  });

  // 9. PR0B-C32-editorService: a well check editor stays open over git checkout -f and checks the new commit (audit A7: it
  // used to be ended, so each check paid a cold start); one that is unconfirmed or cannot be stopped refuses the checkout
  await check('PR0B-C32-editorService', async () => {
    const S = path.join(tmp, 'es-studio');
    copyMiniStudio(S);
    const R = path.join(tmp, 'es-repo');
    fs.mkdirSync(R, { recursive: true });
    git(R, 'init', '-q', '-b', 'port/main');
    fs.mkdirSync(path.join(R, 'Assets'), { recursive: true });
    fs.writeFileSync(path.join(R, 'Assets', 'Game.cs'), 'class Game {}\n');
    fs.writeFileSync(path.join(R, '.gitignore'), 'Temp/\n.fake-editor*\n');
    git(R, 'add', '-A');
    git(R, 'commit', '-qm', 'base');
    git(R, 'checkout', '-q', '-b', 'feat/a');
    fs.writeFileSync(path.join(R, 'Assets', 'A.cs'), 'class A {}\n');
    git(R, 'add', '-A');
    git(R, 'commit', '-qm', 'a');
    const headA = git(R, 'rev-parse', 'feat/a').stdout.trim();
    git(R, 'checkout', '-q', '-b', 'feat/b', 'port/main');
    fs.writeFileSync(path.join(R, 'Assets', 'B.cs'), 'class B {}\n');
    git(R, 'add', '-A');
    git(R, 'commit', '-qm', 'b');
    const headB = git(R, 'rev-parse', 'feat/b').stdout.trim();
    git(R, 'checkout', '-q', 'port/main');

    const fakeEditor = path.join(S, 'qa', 'fixtures', 'fake-editor.mjs');
    const fast = { heartbeatSec: 0.1, requestTimeoutMin: 0.1, startTimeoutMin: 0.2, graceSec: 0.5, recycleAfter: 20, recycleMin: 240 };
    fs.writeFileSync(path.join(S, 'studio', 'game.json'), JSON.stringify({
      engines: { unity: { cwd: fwd(R), target: 'port/main', service: { check: true, ...fast } } },
    }, null, 2));
    git(S, 'init', '-q', '-b', 'main');
    git(S, 'add', '-A');
    git(S, 'commit', '-qm', 'studio', '--no-verify');

    const env = cleanChildEnv({
      STUDIO_MAIN_ROOT: S,
      STUDIO_UNITY: fakeEditor,
      AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'),
    });

    const treeDir = path.join(S, '.studio', 'editor-service', 'unity-tree');
    const runProbe = (code) => {
      const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], {
        cwd: S, encoding: 'utf8', windowsHide: true, env, timeout: 60000,
      });
      const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
      try { return JSON.parse(line); } catch { return { raw: `${r.stdout}${r.stderr}`.slice(-1000) }; }
    };

    try {
      // Pass 1: checks out feat/a and starts fake check editor (pid1)
      const p1 = runProbe(`
        import { enqueueCheck, editorServicePass } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-service.mjs'))};
        import { readInstance } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-client.mjs'))};
        enqueueCheck(${JSON.stringify(S)}, { engine: 'unity', lane: 'b1', branch: 'feat/a' });
        const r = await editorServicePass({ root: ${JSON.stringify(S)} });
        const rec = readInstance(${JSON.stringify(S)}, 'unity', 'check');
        console.log(JSON.stringify({ ok: r.engines?.[0]?.result?.ok, pid1: rec?.pid || null }));
      `);
      if (p1.pid1) spawnedPids.push(p1.pid1);

      // Pass 2: switches to feat/b (different commit) -> the same editor, still alive, answers for the new commit
      const p2 = runProbe(`
        import { enqueueCheck, editorServicePass } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-service.mjs'))};
        import { readInstance } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-client.mjs'))};
        enqueueCheck(${JSON.stringify(S)}, { engine: 'unity', lane: 'b2', branch: 'feat/b' });
        const r = await editorServicePass({ root: ${JSON.stringify(S)} });
        const rec = readInstance(${JSON.stringify(S)}, 'unity', 'check');
        console.log(JSON.stringify({ ok: r.engines?.[0]?.result?.ok, pid2: rec?.pid || null }));
      `);
      if (p2.pid2) spawnedPids.push(p2.pid2);
      const pid1StillAlive = (() => {
        if (!p1.pid1) return false;
        // A zombie (no parent reaps it) still answers kill(pid, 0): on Linux its state in /proc says it is gone.
        if (process.platform === 'linux') {
          try { return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${p1.pid1}/stat`, 'utf8')); } catch (e) { return e.code !== 'ENOENT'; }
        }
        try { process.kill(p1.pid1, 0); return true; } catch (e) { return e.code === 'EPERM'; }
      })();
      const headAfterP2 = git(treeDir, 'rev-parse', 'HEAD').stdout.trim();

      // Pass 3: stop pid2, then point check record at a live decoy PID with no identity/heartbeat so stopEditor refuses as unconfirmed -> must REFUSE checkout (HEAD stays headB)
      const sf = path.join(S, '.studio', 'editor-service', 'unity.json');
      const savedCheck = { ...JSON.parse(fs.readFileSync(sf, 'utf8')).instances.check };
      runProbe(`import { stopEditor } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-client.mjs'))}; await stopEditor('unity', { root: ${JSON.stringify(S)}, instance: 'check' }); console.log('{}');`);
      const decoy = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
      if (decoy.pid) spawnedPids.push(decoy.pid);
      await sleep(150);
      const sv = JSON.parse(fs.readFileSync(sf, 'utf8'));
      sv.instances.check = { ...savedCheck, pid: decoy.pid, identity: {} };
      fs.writeFileSync(sf, JSON.stringify(sv));
      const hbFile = path.join(treeDir, 'Temp', 'StudioService', 'heartbeat.json');
      try { fs.rmSync(hbFile, { force: true }); } catch {}
      const p3 = runProbe(`
        import { enqueueCheck, editorServicePass } from ${JSON.stringify(u(S, 'harness/engines/unity/editor-service.mjs'))};
        enqueueCheck(${JSON.stringify(S)}, { engine: 'unity', lane: 'b3', branch: 'feat/a' });
        const r = await editorServicePass({ root: ${JSON.stringify(S)} });
        console.log(JSON.stringify({ ok: r.engines?.[0]?.result?.ok, why: r.engines?.[0]?.result?.why || '' }));
      `);
      const headAfterP3 = git(treeDir, 'rev-parse', 'HEAD').stdout.trim();
      try { decoy.kill('SIGKILL'); } catch {}

      const ok = p1.ok === true && Boolean(p1.pid1)
        && p2.ok === true && p2.pid2 === p1.pid1 && pid1StillAlive === true && headAfterP2 === headB
        && p3.ok === false && headAfterP3 === headB && headA !== headB;
      return { ok, detail: JSON.stringify({ p1, p2, pid1StillAlive, headAfterP2: headAfterP2.slice(0, 8), headB: headB.slice(0, 8), p3, headAfterP3: headAfterP3.slice(0, 8) }) };
    } finally {
      // Kill any fake editor left on treeDir
      try {
        const starts = fs.readFileSync(path.join(treeDir, '.fake-editor-starts'), 'utf8').split('\n').filter(Boolean).map(Number);
        for (const p of starts) { try { process.kill(p, 'SIGKILL'); } catch {} }
      } catch {}
    }
  });
} finally {
  for (const pid of spawnedPids) { try { process.kill(pid, 'SIGKILL'); } catch {} }
  try { fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6, retryDelay: 200 }); } catch {}
}

let fail = 0;
for (const r of results) {
  console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`);
  if (!r.ok) fail += 1;
}
console.log(`\nPR-0B verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
