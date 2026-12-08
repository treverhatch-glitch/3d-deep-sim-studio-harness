/**
 * qa/selftest-340k.mjs — 3.40 (k): the supervisor's disk pass runs. Its entry point (`node harness/lane-disk.mjs short|pass`)
 * used to end with exit 13 (an unsettled top-level await: the entry awaited a module that imports the entry back), so the
 * pass never did anything. Now it ends, records its result, says when it fails, and (STUDIO_DISK_PASS, default report)
 * judges without removing until the owner sets it to on. Real child processes on throwaway studios; scaffolding as
 * qa/selftest-298g.mjs and qa/selftest-310j.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, eventTypesOf, fileUrlOf as fileUrlRelSOf, fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340K({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340k-${process.pid}`);
  fs.mkdirSync(path.join(T, 'jtmp'), { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off',
    STUDIO_LANE_LIVE_MIN: '0', STUDIO_JANITOR_TMPDIR: path.join(T, 'jtmp'), STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340k-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };

  const S = path.join(tmpRoot, `340k-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'engine'), { recursive: true });
  const R = path.join(T, 'engine-repo');
  // free disk is always "short": the line is far above any real disk
  const LINE = 1000000;
  const setGame = (o = {}, eng = null) => write(S, 'studio/game.json', `${JSON.stringify({ ...(eng ? { engines: { unity: { target: 'port/main', cwd: fwd(R), ...eng } } } : {}), disk: { pruneUnderGb: LINE, idleHours: 1, queuedIdleMin: 30 }, ...o }, null, 2)}\n`);
  setGame();
  const OLD = { ...process.env, ...ident, GIT_COMMITTER_DATE: '2020-01-01T00:00:00Z', GIT_AUTHOR_DATE: '2020-01-01T00:00:00Z' };
  const old = (cwd, ...a) => spawnSync('git', a, { cwd, windowsHide: true, env: OLD, encoding: 'utf8' });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); old(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340k.jsonl');
  const envOf = (extra = {}) => ({ ...base, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, ...extra });
  const evs = eventTypesOf(eventsFileOf(evFile));
  const u = fileUrlRelSOf(S);
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(S, `.probe-340k-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env: { ...envOf(), ...env }, encoding: 'utf8', timeout: 240000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  // THE REAL ENTRY POINT, as the supervisor starts it (minus detaching), with its output kept so a failure is readable
  const entry = (verb, env = {}) => spawnSync(process.execPath, ['harness/lane-disk.mjs', verb], { windowsHide: true, cwd: S, env: envOf(env), encoding: 'utf8', timeout: 240000 });
  const rec = () => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio', 'lanes', 'short-pass.json'), 'utf8')); } catch { return {}; } };
  const lane = (a) => path.join(S, '.lanes', a);
  const make = (a, h) => {
    probe(`import { createLaneCopy } from ${u('harness/worktree.mjs')}; createLaneCopy(${JSON.stringify(a)}, { task: null }); console.log('{}');`);
    const t = (Date.now() - h * 3600000) / 1000; fs.utimesSync(lane(a), t, t);
    write(S, `.studio/agents/${a}.json`, JSON.stringify({ agent: a, role: 'builder', task: null, status: 'done' }));
  };
  const landed = (...agents) => fs.appendFileSync(evFile, agents.map((a) => `${JSON.stringify({ type: 'lane.merged', agent: a, at: new Date().toISOString() })}\n`).join(''));
  const wt = (t) => path.join(S, '.lanes', 'engine', t);
  const br = (t) => `unity/${t.toLowerCase()}`;

  try {
    // ================= k1 / k2: the real entry points end, and act =================
    make('l-safe', 5); landed('l-safe');
    // ---- k3 first (the default is report): nothing is removed, one event names the copy ----
    const r3 = entry('short');
    const e3 = evs(/^disk\.report$/);
    const rec3 = rec();
    const r3b = entry('short');
    await guard('3.40 (k3) with no STUDIO_DISK_PASS the real entry exits 0, the copy is still there, one disk.report names it with its bytes, the record says mode "report" and would 1, and a second pass inside the hour emits no second event (fails before this fix: exit 13, no event)', () => [
      r3.status === 0 && r3b.status === 0 && fs.existsSync(lane('l-safe')) && e3.length === 1 && /l-safe/.test(e3[0].msg) && /STUDIO_DISK_PASS=on makes it act/.test(e3[0].msg) && e3[0].meta?.would?.[0]?.bytes > 0 && /l-safe/.test(e3[0].meta?.would?.[0]?.what || '')
        && rec3.mode === 'report' && rec3.ok === true && rec3.would === 1 && rec3.removed === 0 && Boolean(rec3.ended) && evs(/^disk\.report$/).length === 1 && evs(/^disk\.pruned$/).length === 0, JSON.stringify({ s: [r3.status, r3b.status], err: out(r3).slice(-300), e3: e3.length, rec3 })]);

    // ---- k1: on ----
    const r1 = entry('short', { STUDIO_DISK_PASS: 'on' });
    const rec1 = rec();
    await guard('3.40 (k1) with STUDIO_DISK_PASS=on the real entry (node harness/lane-disk.mjs short) exits 0, removes the landed idle clean copy, emits disk.pruned, and the record says ok (fails before this fix: exit 13, the copy still there, no event)', () => [
      r1.status === 0 && !fs.existsSync(lane('l-safe')) && evs(/^disk\.pruned$/).length === 1 && rec1.ok === true && rec1.mode === 'on' && rec1.removed === 1 && rec1.bytes > 0, JSON.stringify({ s: r1.status, err: out(r1).slice(-300), rec1 })]);

    // ---- k2: the lane pass verb ----
    const r2 = entry('pass');
    let rep2 = null; try { rep2 = JSON.parse(fs.readFileSync(path.join(S, '.studio', 'lanes', 'disk.json'), 'utf8')); } catch { /* none */ }
    await guard('3.40 (k2) the real entry with the verb "pass" exits 0 and its disk report is written (fails before this fix: exit 13)', () => [r2.status === 0 && Boolean(rep2?.at), JSON.stringify({ s: r2.status, err: out(r2).slice(-300), rep2: Boolean(rep2) })]);

    // ---- k4: off ----
    make('l-off', 5); landed('l-off');
    fs.rmSync(path.join(S, '.studio', 'lanes', 'short-pass.json'), { force: true });
    const off = probe(`import { shortPass } from ${u('harness/lane-disk.mjs')}; const r = await shortPass({ root: process.cwd(), inline: true, freeGb: () => 1 }); console.log(JSON.stringify(r));`, { STUDIO_DISK_PASS: 'off' });
    await guard('3.40 (k4) with STUDIO_DISK_PASS=off shortPass starts nothing: ran false, no record, the copy stays', () => [off.ran === false && /off/.test(off.why || '') && !fs.existsSync(path.join(S, '.studio', 'lanes', 'short-pass.json')) && fs.existsSync(lane('l-off')), JSON.stringify(off)]);
    fs.rmSync(lane('l-off'), { recursive: true, force: true }); g(S, 'worktree', 'prune');

    // ---- k5: a start with no result ----
    const SP = `import { shortPass } from ${u('harness/lane-disk.mjs')}; const r = await shortPass({ root: process.cwd(), inline: true, freeGb: () => 5000000 }); console.log(JSON.stringify(r));`;
    write(S, '.studio/lanes/short-pass.json', JSON.stringify({ at: new Date(Date.now() - 31 * 60000).toISOString() }));
    const before5 = evs(/^disk\.pass_failed$/).length;
    probe(SP); const one = evs(/^disk\.pass_failed$/);
    probe(SP);
    await guard('3.40 (k5) a start record 31 minutes old with no result: the next shortPass emits one disk.pass_failed ("left no result"), a second call the same day does not', () => [
      one.length === before5 + 1 && /left no result/.test(one[one.length - 1].msg) && evs(/^disk\.pass_failed$/).length === before5 + 1, JSON.stringify({ before5, n: evs(/^disk\.pass_failed$/).length })]);

    // ---- k6: a removal that throws ----
    for (const [n, h] of [['l-s1', 9], ['l-s2', 8]]) make(n, h);
    landed('l-s1', 'l-s2');
    const six = probe(`import { pruneWhenShort } from ${u('harness/janitor.mjs')}; import { removeLaneCopy } from ${u('harness/worktree.mjs')}; import { emitEvent } from ${u('harness/event.mjs')};
let free = 40; let n = 0; const emit = (e) => { emitEvent(e); if (e.type === 'disk.pruned') free += 5000000; };
const remove = (a, o) => { if (n++ === 0) throw new Error('boom: in use'); return removeLaneCopy(a, o); };
const r = await pruneWhenShort({ root: process.cwd(), freeGb: () => free, emit, remove });
console.log(JSON.stringify({ removed: r.removed.map((x) => x.what), kept: r.kept }));`);
    const kw = (six.kept || []).find((k) => k.what === '.lanes/l-s1')?.why || '';
    await guard('3.40 (k6) the first candidate\'s removal throws: it is kept with the error as its reason, the pass goes on and removes the second (fails before this fix: the throw ended the pass)', () => [
      six.removed?.join() === '.lanes/l-s2' && /boom: in use/.test(kw) && fs.existsSync(lane('l-s1')) && !fs.existsSync(lane('l-s2')), JSON.stringify(six)]);
    fs.rmSync(lane('l-s1'), { recursive: true, force: true }); g(S, 'worktree', 'prune');

    // ---- k7: a short disk with nothing to remove is said once an hour, not on every pass ----
    make('l-k7', 5); write(lane('l-k7'), 'wip.txt', 'half done\n');
    const SEVEN = (min) => `import { pruneWhenShort } from ${u('harness/janitor.mjs')}; import { emitEvent } from ${u('harness/event.mjs')};
const r = await pruneWhenShort({ root: process.cwd(), freeGb: () => 40, emit: emitEvent, now: Date.now() + ${min} * 60000 });
console.log(JSON.stringify({ removed: r.removed.length, kept: r.kept.length }));`;
    fs.rmSync(path.join(S, '.studio', 'lanes', 'short-said.json'), { force: true });
    const s0 = evs(/^disk\.short$/).length;
    const a7 = probe(SEVEN(0)); const s1 = evs(/^disk\.short$/).length;
    probe(SEVEN(10)); probe(SEVEN(20)); const s2 = evs(/^disk\.short$/).length;
    probe(SEVEN(61)); const s3 = evs(/^disk\.short$/).length;
    await guard('3.40 (k7) a short disk where every copy is kept: the pass says disk.short once, is quiet on the passes 10 and 20 minutes later, and says it again after an hour (fails before this fix: one event on every pass, and each wakes whoever watches alerts)', () => [
      a7.removed === 0 && a7.kept >= 1 && s1 === s0 + 1 && s2 === s1 && s3 === s2 + 1 && fs.existsSync(lane('l-k7')), JSON.stringify({ a7, s0, s1, s2, s3 })]);
    fs.rmSync(lane('l-k7'), { recursive: true, force: true }); g(S, 'worktree', 'prune');

    // ================= k-i1 (adversarial): the pass never removes work =================
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'base.txt', 'line\n'); g(R, 'add', '-A'); old(R, 'commit', '-qm', 'start');
    setGame({}, { dropQueued: true });
    // (a) uncommitted file  (b) HEAD only this copy holds  (c) claimed  (d) a queued lane's engine copy used 5 minutes ago
    for (const a of ['l-dirty', 'l-orphan', 'l-claimed']) make(a, 5);
    write(lane('l-dirty'), 'docs/wip.md', 'half done\n');
    g(lane('l-orphan'), 'checkout', '-q', '--detach'); write(lane('l-orphan'), 'only-here.txt', 'unique work\n'); g(lane('l-orphan'), 'add', '-A'); g(lane('l-orphan'), 'commit', '-qm', 'only this copy has me');
    const orphanHead = g(lane('l-orphan'), 'rev-parse', 'HEAD').stdout.trim();
    write(S, '.studio/locks/path_k.lock', JSON.stringify({ key: 'path:k', owner: 'l-claimed', expiresAt: new Date(Date.now() + 3600000).toISOString() }));
    g(R, 'worktree', 'add', '-q', '-b', br('Q-1'), wt('Q-1'), 'port/main');
    write(wt('Q-1'), 'work-Q-1.txt', 'work\n'); g(wt('Q-1'), 'add', '-A'); g(wt('Q-1'), 'commit', '-qm', 'Q-1 work');
    const tip = g(wt('Q-1'), 'rev-parse', 'HEAD').stdout.trim();
    const fresh = new Date(Date.now() - 5 * 60000); fs.utimesSync(wt('Q-1'), fresh, fresh);
    write(S, 'studio/NEXT.md', '# Next\n- [ ] **Q-1** open\n');
    write(S, '.studio/engine/tasks.json', JSON.stringify({ 'Q-1': { engine: 'unity', track: 'engine:unity', branch: br('Q-1') } }));
    write(S, '.studio/train/unity-queue.json', JSON.stringify([{ task: 'Q-1', agent: 'porter-1', branch: br('Q-1'), head: tip, at: new Date().toISOString() }]));
    landed('l-dirty', 'l-orphan', 'l-claimed');
    const five = () => {
      make('l-safe2', 5); landed('l-safe2');
      return ['l-dirty', 'l-orphan', 'l-claimed'].every((a) => fs.existsSync(lane(a))) && fs.existsSync(wt('Q-1'));
    };
    const intact = () => fs.readFileSync(path.join(lane('l-dirty'), 'docs', 'wip.md'), 'utf8') === 'half done\n'
      && g(lane('l-orphan'), 'rev-parse', 'HEAD').stdout.trim() === orphanHead && fs.existsSync(path.join(lane('l-orphan'), 'only-here.txt'))
      && fs.existsSync(path.join(wt('Q-1'), 'work-Q-1.txt')) && g(R, 'rev-parse', br('Q-1')).stdout.trim() === tip;
    const pre = five();
    const ron = entry('short', { STUDIO_DISK_PASS: 'on' });
    const afterOn = ['l-dirty', 'l-orphan', 'l-claimed'].every((a) => fs.existsSync(lane(a))) && fs.existsSync(wt('Q-1')) && intact();
    const safeGone = !fs.existsSync(lane('l-safe2'));
    const keptOn = rec();
    make('l-safe3', 5); landed('l-safe3');
    const rdef = entry('short');
    const afterDef = fs.existsSync(lane('l-safe3')) && ['l-dirty', 'l-orphan', 'l-claimed'].every((a) => fs.existsSync(lane(a))) && fs.existsSync(wt('Q-1')) && intact();
    await guard('3.40 (k-i1) STUDIO_DISK_PASS=on, disk short, through the real entry: a copy with an uncommitted file, a copy whose HEAD only it holds, a claimed copy and a queued lane\'s copy used 5 minutes ago are all still there with their files intact, and the one safe copy beside them is gone; with no STUDIO_DISK_PASS all five are still there', () => [
      pre && ron.status === 0 && afterOn && safeGone && keptOn.ok === true && rdef.status === 0 && afterDef && rec().mode === 'report', JSON.stringify({ pre, on: ron.status, err: out(ron).slice(-300), afterOn, safeGone, keptOn, afterDef, def: rdef.status })]);
  } finally {
    try { g(R, 'worktree', 'remove', '--force', wt('Q-1')); } catch { /* gone */ }
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
    try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
