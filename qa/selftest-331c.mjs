/**
 * qa/selftest-331c.mjs — 3.31 (c): a lane marked "alone" does not cut the batch (it is skipped and is the next train by
 * itself), and `train cancel` ends the train on Windows when the process list cannot be read (taskkill /PID /T /F after an
 * identity check). Stand-ins: queues as plain arrays; a made-up lock held by a sleeping process, the list reader and
 * taskkill injected. The real taskkill is not run here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest331C({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2500);
  const { selectBatch } = await import(JSON.parse(fileUrlRelSOf(dir)('harness/engine-train-control.mjs')));
  const lane = (task, more = {}) => ({ task, branch: `feat/${task}`, head: 'h', ...more });
  const ids = (r) => (r.lanes || []).map((l) => l.task).join(',');
  const opts = { isVision: () => false };

  // c1: the studio's queue: 1 ordinary, 1 alone, 8 ordinary (cap 16)
  {
    const q = [lane('O1'), lane('A', { alone: true }), ...[2, 3, 4, 5, 6, 7, 8, 9].map((n) => lane(`O${n}`))];
    const r1 = selectBatch(q, { ...opts, batchMax: 16 });
    const q2 = [lane('A', { alone: true }), lane('N1')];
    const r2 = selectBatch(q2, { ...opts, batchMax: 16 });
    guard('3.31 (c1) an alone lane behind an ordinary one does not cut the batch: 1 ordinary, 1 alone, 8 ordinary (cap 16) is a batch of the 9 ordinary lanes, the batch text says the alone lane lands alone in the next train, and the next train (that lane first, a lane handed in meanwhile behind it) takes it by itself (fails before: the batch was one lane, "stops before")', () => [
      ids(r1) === 'O1,O2,O3,O4,O5,O6,O7,O8,O9' && /A lands alone in the next train/.test(r1.why) && !/stops before/.test(r1.why) && r1.waiting === 1 && ids(r2) === 'A' && r2.alone === 'A',
      J({ r1: [ids(r1), r1.why], r2: [ids(r2), r2.why] })]);
  }
  // c2: an alone lane at the head goes first, by itself
  {
    const r = selectBatch([lane('A', { alone: true }), lane('O1'), lane('O2')], opts);
    guard('3.31 (c2) an alone lane at the head of the queue is taken by itself, as before', () => [ids(r) === 'A' && r.alone === 'A' && r.waiting === 2 && /A lands alone/.test(r.why), J([ids(r), r.why])]);
  }
  // c3: two alone lanes are two trains in queue order; no ordinary lane passes either twice
  {
    let q = [lane('O1'), lane('A1', { alone: true }), lane('O2'), lane('A2', { alone: true }), lane('O3')];
    const trains = [];
    const passed = {};
    for (let i = 0; i < 5 && q.length; i += 1) {
      const r = selectBatch(q, { ...opts, batchMax: 2 });
      trains.push(ids(r));
      const took = new Set(r.lanes.map((l) => l.task));
      for (const l of q) if (l.alone && !took.has(l.task) && r.lanes.some((x) => !x.alone)) passed[l.task] = (passed[l.task] || 0) + 1;
      q = q.filter((l) => !took.has(l.task));
    }
    guard('3.31 (c3) two alone lanes are two trains, each by itself, in queue order, and a batch passes each of them at most once, also under a cap of 2 (queue O1 A1 O2 A2 O3: O1+O2, A1, A2, O3)', () => [
      trains.join(' | ') === 'O1,O2 | A1 | A2 | O3' && Object.values(passed).every((n) => n <= 1),
      J({ trains, passed })]);
  }

  // ---- c4..c6: train cancel when the process list cannot be read ----
  const T = path.join(tmpRoot, `s331c-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|PSModulePath|OS|COMPUTERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(T, 'studio');
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes)$/.test(src) });
  for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio', 'locks'), { recursive: true });
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const env = { ...clean, ...ident, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-331c.jsonl'), STUDIO_MAIN_ROOT: S, STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_OWNER_KEY: path.join(T, 'no-key.pem'), CI: '', NODE_OPTIONS: '' };
  const lockF = path.join(S, '.studio', 'locks', 'unity-train.lock');
  const u = fileUrlRelSOf(S);
  let n = 0;
  // mode: 'fail' (list reader throws), 'badid' (list reader throws, the recorded start is another process's), 'ok' (list readable).
  const run = async (mode) => {
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { windowsHide: true, stdio: 'ignore' });
    try {
      const code = `import fs from 'node:fs';
import { cancelEngineTrain, trainProcessLive } from ${u('harness/engine-train-control.mjs')};
import { readStarts, spawnedIdentity } from ${u('harness/proc-identity.mjs')};
const pid = ${sleeper.pid};
let id = null; for (let i = 0; i < 50 && !(id = spawnedIdentity(pid)); i += 1) await new Promise((r) => setTimeout(r, 100));
const mode = ${JSON.stringify(mode)};
if (mode === 'noid') id = { start: Number(id?.start || Date.now()) };
if (mode === 'badid') id = { start: Number(id?.start || Date.now()) + 3600000 };
fs.writeFileSync(${JSON.stringify(lockF)}, JSON.stringify({ id: 'tr-1', pid, identity: id, at: Date.now(), lanes: [] }));
const calls = [];
const real = (await import(${u('harness/proc-identity.mjs')})).listProcesses;
const reads = { n: 0 };
const killOpts = { platform: mode === 'ok' ? process.platform : 'win32', ...(mode === 'noid' ? { starts: (ps) => new Map(ps.map((p) => [p, { error: 'powershell exit 1' }])) } : {}), exec: (cmd, args) => { calls.push([cmd, ...args].join(' ')); if (mode === 'fail') { try { process.kill(pid); } catch {} } return { status: 0 }; },
  listProcs: () => { reads.n += 1; if (mode === 'ok') return real(); throw new Error('powershell exit 1: access denied'); } };
const r = await cancelEngineTrain(process.cwd(), { engine: 'unity', by: 'overseer', waitMs: 1500, killOpts });
const alive = trainProcessLive(pid, null);
console.log(JSON.stringify({ ok: r.ok, msg: String(r.message).slice(0, 700), calls, reads: reads.n, lock: fs.existsSync(${JSON.stringify(lockF)}), alive }));
`;
      const f = path.join(S, `.probe-331c-${++n}.mjs`);
      fs.writeFileSync(f, code);
      const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, env, encoding: 'utf8', timeout: 120000 });
      const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
      try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; }
    } finally { try { sleeper.kill(); } catch {} fs.rmSync(lockF, { force: true }); }
  };
  const c4 = await run('fail');
  guard('3.31 (c4) the process list cannot be read (twice): the cancel runs taskkill /PID <pid> /T /F for the train, the train ends, the lock is released and the message names the fallback (fails before: "did not end within 30 s ... the process list could not be read", lock kept, nothing killed)', () => [
    c4.ok === true && c4.calls?.length === 1 && /^taskkill \/PID \d+ \/T \/F$/.test(c4.calls[0]) && c4.reads === 2 && c4.lock === false && /taskkill/.test(c4.msg) && c4.alive === false, J(c4)]);
  const c5 = await run('badid');
  guard('3.31 (c5) the process list cannot be read and the pid\'s start does not match the train\'s record: nothing is killed, the lock stays, and the message gives the exact command for a person', () => [
    c5.ok === false && c5.calls?.length === 0 && c5.alive === true && c5.lock === true && /taskkill \/PID \d+ \/T \/F/.test(c5.msg) && /process list could not be read: powershell exit 1: access denied/.test(c5.msg), J(c5)]);
  const c7 = await run('noid');
  guard('3.31 (c7) the process list AND the start read both fail (PowerShell down): no identity is confirmed, so nothing is killed, the lock stays, and the message says the train reads the cancel file only between steps and ends itself when its step ends, with the manual command (fails before: "left as they are", no word on the cancel file\'s look)', () => [
    c7.ok === false && c7.calls?.length === 0 && c7.alive === true && c7.lock === true && /between steps/.test(c7.msg) && /ends itself when the step it is in ends/.test(c7.msg) && /taskkill \/PID \d+ \/T \/F/.test(c7.msg), J(c7)]);
  const c6 = await run('ok');
  guard('3.31 (c6) the process list is readable: today\'s path, unchanged (the tree is ended through the list, no taskkill fallback, the lock released)', () => [
    c6.ok === true && c6.calls?.length === 0 && c6.lock === false && c6.alive === false, J(c6)]);
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
