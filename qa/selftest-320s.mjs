/**
 * qa/selftest-320s.mjs — 3.20 (s): a supervisor handover never leaves zero supervisors; the status says so plainly when
 * none runs; `npm run upgrade -- firstday` rows. Stand-in processes wait for a stop file (no signals: Windows safe).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileUrlOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest320S({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320s-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const u = fileUrlOf(dir);
  const env = { ...process.env, NODE_OPTIONS: '' };
  for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) env[k] = '';
  const run = (args) => spawnSync(process.execPath, args, { windowsHide: true, cwd: dir, env, encoding: 'utf8', timeout: 240000 });
  let pn = 0;
  const probe = (code) => {
    const f = path.join(T, `probe-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = run([f]);
    try { return JSON.parse(String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  // A stand-in process that lives until its stop file appears.
  const standIn = (name) => {
    const stop = path.join(T, `${name}.stop`);
    const c = spawn(process.execPath, ['-e', 'const f=process.argv[1];const t=setInterval(()=>{if(require("fs").existsSync(f)){clearInterval(t)}},50)', stop], { windowsHide: true, stdio: 'ignore' });
    return { pid: c.pid, end: () => fs.writeFileSync(stop, '1'), ended: new Promise((r) => c.on('exit', r)) };
  };
  const sup = path.join(dir, '.studio', 'supervisor.json');
  const keep = fs.existsSync(sup) ? fs.readFileSync(sup, 'utf8') : null;

  try {
    // The stand-in is the probe's own child: a zombie of this process would stay "alive" while the probe blocks it.
    const slow = probe(`import { waitHandover } from ${u('harness/code-stamp.mjs')};
import { pidAlive } from ${u('harness/proc-identity.mjs')};
import fs from 'node:fs'; import { spawn } from 'node:child_process';
const stop = ${JSON.stringify(path.join(T, 'old.stop'))};
const old = spawn(process.execPath, ['-e', 'const f=process.argv[1];const t=setInterval(()=>{if(require("fs").existsSync(f)){clearInterval(t)}},50)', stop], { stdio: 'ignore' });
const pid = old.pid; let told = 0; let returned = false;
const w = waitHandover(pid, { alive: (p) => pidAlive(p, null, { eperm: false }), limitMs: 400, stepMs: 20, maxStepMs: 100, onLong: () => { told += 1; } }).then(() => { returned = true; });
const wait = async (f) => { for (let i = 0; i < 3000 && !f(); i += 1) await new Promise((r) => setTimeout(r, 20)); };
await wait(() => told > 0);
await new Promise((r) => setTimeout(r, 300));
const stillWaiting = !returned && told === 1;
fs.writeFileSync(stop, '1');
await w;
console.log(JSON.stringify({ stillWaiting, told, returned }));`);
    await guard('3.20 (s1) a fresh supervisor whose predecessor is slow to end warns once after the limit, goes on waiting (does not give up and leave zero supervisors) and starts when the old one is gone (fails before the fix: it exited after 60 s)', () => [
      slow.stillWaiting === true && slow.told === 1 && slow.returned === true, JSON.stringify(slow)]);

    const src = fs.readFileSync(path.join(dir, 'harness', 'supervisor.mjs'), 'utf8');
    await guard('3.20 (s2) the supervisor start uses the handover wait with STUDIO_SUPERVISOR_HANDOVER_MIN, a warn event and a notice, and no longer exits after 60 s', () => [
      /waitHandover\(afterPid/.test(src) && /STUDIO_SUPERVISOR_HANDOVER_MIN/.test(src) && /supervisor\.handover_slow/.test(src) && !/not starting a second one/.test(src), 'wiring missing']);

    fs.mkdirSync(path.dirname(sup), { recursive: true });
    fs.writeFileSync(sup, `${JSON.stringify({ pid: 2147483000, status: 'stopped', stopReason: 'new harness code: a fresh supervisor (pid 2147483001) takes over', startedAt: '2026-01-01T00:00:00.000Z', sessions: 0, tasksDone: 0 })}\n`);
    const st = run(['harness/supervisor.mjs', 'status']);
    await guard('3.20 (s3) studio:status says "No supervisor is running" with the start command when the recorded pid is dead, whatever the last reason (fails before the fix: "Not running ... a fresh supervisor takes over")', () => [
      /^No supervisor is running/.test(out(st)) && /npm run studio:start/.test(out(st)) && !/^Not running/.test(out(st)), out(st).slice(0, 400)]);

    // firstday on this stand-in studio
    fs.rmSync(sup, { force: true });
    const rowsOf = (live) => probe(`import { firstDay } from ${u('harness/upgrade-firstday.mjs')};
import { codeStamp } from ${u('harness/code-stamp.mjs')};
import fs from 'node:fs'; import path from 'node:path';
const root = ${JSON.stringify(dir)};
${live ? `fs.mkdirSync(path.join(root, '.studio'), { recursive: true }); fs.writeFileSync(path.join(root, '.studio', 'supervisor.json'), JSON.stringify({ pid: ${live}, status: 'running', code: codeStamp({ root, fresh: true }), startedAt: new Date().toISOString() }));` : ''}
fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
const gj = path.join(root, 'studio', 'game.json'); const had = fs.existsSync(gj) ? fs.readFileSync(gj, 'utf8') : null;
const j = had ? JSON.parse(had) : {}; j.engines = { ...(j.engines || {}), probe: { quickCheck: 'node --version', quickCheckTimeoutMin: 1 }, nocmd: { quickCheck: 'definitely-not-a-program-320s' } };
fs.writeFileSync(gj, JSON.stringify(j));
const rows = await firstDay({ root, quick: true, tmp: ${JSON.stringify(T)} });
if (had === null) fs.rmSync(gj, { force: true }); else fs.writeFileSync(gj, had);
console.log(JSON.stringify({ rows: rows.map((r) => [r.id, r.status, r.detail]), left: fs.readdirSync(${JSON.stringify(T)}).filter((n) => n.startsWith('studio-firstday-')) }));`);
    const none = rowsOf(0);
    const alive = standIn('sup');
    const withSup = rowsOf(alive.pid);
    alive.end(); await alive.ended;
    const row = (r, id) => (r.rows || []).find((x) => x[0] === id);
    await guard('3.20 (s4) firstday: no supervisor FAILs, a live one on this code PASSes', () => [
      row(none, 'supervisor')?.[1] === 'FAIL' && row(withSup, 'supervisor')?.[1] === 'PASS', JSON.stringify({ a: row(none, 'supervisor'), b: row(withSup, 'supervisor') })]);
    await guard(`3.20 (s5) firstday ends a stand-in process tree on this OS (${process.platform}) through the run-limited wrapper, and leaves no scratch folder`, () => [
      row(withSup, 'hang-watch')?.[1] === 'PASS' && withSup.left?.length === 0, JSON.stringify({ r: row(withSup, 'hang-watch'), left: withSup.left })]);
    await guard('3.20 (s6) firstday: a compile command that exists is INFO under --quick (not started), one that does not exist FAILs, copies and the changed defaults are INFO rows', () => [
      row(withSup, 'compile-probe')?.[1] === 'INFO' && row(withSup, 'compile-nocmd')?.[1] === 'FAIL' && row(withSup, 'copies')?.[1] === 'INFO' && (withSup.rows || []).filter((x) => /^default-/.test(x[0])).length >= 3, JSON.stringify(withSup.rows || withSup)]);
  } finally {
    if (keep !== null) fs.writeFileSync(sup, keep); else fs.rmSync(sup, { force: true });
    try { fs.rmSync(T, { recursive: true, force: true }); } catch { /* temp */ }
  }
}
