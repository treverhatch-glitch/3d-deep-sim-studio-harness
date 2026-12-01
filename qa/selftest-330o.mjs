/**
 * qa/selftest-330o.mjs — 3.30 (o): outside agents are supervised (`heavy start --name`: one live copy per name, by the
 * pid and its start identity; the named job in jobs and in the status line; a cost when it ends) and the status says
 * who holds the memory when builders are held under 2 for over 30 minutes. Probes run in a child with a pinned machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, guardCap3000Of, out, pinnedMachine } from './kit.mjs';

export async function selftest330O({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const S = path.join(tmpRoot, `s330o-${process.pid}`);
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  const u = (f) => fileUrlOf(dir)(`harness/${f}`);
  const probe = path.join(S, 'probe.mjs');
  fs.writeFileSync(probe, `
import fs from 'node:fs'; import path from 'node:path'; import { spawn } from 'node:child_process';
const J = await import(${u('heavy-jobs.mjs')});
const B = await import(${u('heavy-budget.mjs')});
const P = await import(${u('proc-identity.mjs')});
const S = process.env.STUDIO_MAIN_ROOT; const jd = path.join(S, '.studio', 'heavy', 'jobs'); const ld = path.join(S, '.studio', 'heavy', 'logs');
fs.mkdirSync(jd, { recursive: true }); fs.mkdirSync(ld, { recursive: true });
const rec = (o) => fs.writeFileSync(path.join(jd, o.id + '.json'), JSON.stringify({ kind: 'art', label: 'x', command: 'x', ...o }));
const stopFile = path.join(S, 'stop');
const child = spawn(process.execPath, ['-e', "const fs=require('fs');setInterval(()=>{if(fs.existsSync(process.argv[1]))process.exit(0)},50)", stopFile], { windowsHide: true, stdio: 'ignore' });
const gone = new Promise((r) => child.on('exit', r));
fs.writeFileSync(path.join(ld, 'hj-aaaa01.log'), '{"type":"assistant","text":"still working"}\\n');
rec({ id: 'hj-aaaa01', name: 'art-1', at: Date.now() - 7 * 60000, pid: child.pid, identity: P.spawnedIdentity(child.pid, 'node'), log: '.studio/heavy/logs/hj-aaaa01.log' });
const o = {};
const cmd = [process.execPath, '-e', '0'];
const start = (name) => J.startJob(S, { heavyPath: ${JSON.stringify(path.join(dir, 'harness', 'heavy.mjs'))}, pre: [], cmd, kind: 'art', name });
o.second = start('art-1');
o.other = start(null); o.otherId = o.other.id;
o.line = J.namedJobsLine(S, []);
fs.writeFileSync(stopFile, '1'); await gone;
o.lost = J.jobsList(S, []).find((j) => j.id === 'hj-aaaa01')?.state; o.lineGone = J.namedJobsLine(S, []);
o.third = start('art-1'); if (o.third.id) o.thirdEnd = await J.waitJob(S, o.third.id, { timeoutMin: 3, pollMs: 100 });
fs.writeFileSync(path.join(ld, 'hj-bbbb01.log'), '{"total_cost_usd":0.1}\\n{"type":"result","total_cost_usd":0.42}\\n');
rec({ id: 'hj-bbbb01', name: 'art-2', at: Date.now() - 60000, pid: 7, log: '.studio/heavy/logs/hj-bbbb01.log', end: { code: 0, at: new Date().toISOString() } });
const ended = J.jobsList(S, []).find((j) => j.id === 'hj-bbbb01'); o.cost = ended?.costUsd; o.text = J.jobsText([ended]);
// the builders-held line
const prof = { os: 'linux', ram: { totalGb: 16, freeGb: 10 }, cores: { logical: 8 } };
const holders = [{ pid: 1, at: Date.now() - 20 * 60000, label: 'a land', claim: { kind: 'land', engine: 'eng', ramGb: 12.5 } }, { pid: 2, at: Date.now(), label: 'verify', claim: { kind: 'verify', ramGb: 1 } }];
const ramCap = B.sessionCap({ configured: 4, profile: prof, holders, root: S, env: { ...process.env, STUDIO_RESERVE_RAM_GB: '2' } });
const ev = []; const st = {}; const now = Date.now(); const a = { ramCap, holders, waiting: 5, root: S, emit: (e) => ev.push(e) };
o.cap = ramCap.cap; o.early = J.ramHeldPass(st, { ...a, now }) || J.ramHeldPass(st, { ...a, now: now + 29 * 60000 });
o.held = J.ramHeldPass(st, { ...a, now: now + 31 * 60000 }); J.ramHeldPass(st, { ...a, now: now + 40 * 60000 });
o.events = ev.length; o.evType = ev[0]?.type; o.stateLine = st.ramHeld?.line;
J.ramHeldPass(st, { ...a, ramCap: { cap: 4, why: '' }, now: now + 50 * 60000 }); o.cleared = !st.ramHeld;
console.log(JSON.stringify(o));
`);
  const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, encoding: 'utf8', timeout: 240000, env: { ...process.env, ...pinnedMachine(), STUDIO_MAIN_ROOT: S, STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', AGENT_EVENTS_FILE: path.join(S, '.studio', 'ev.jsonl') } });
  let o = {};
  try { o = JSON.parse(String(r.stdout).split('\n').filter((x) => x.startsWith('{')).pop()); } catch { o = { _raw: out(r).slice(-1500) }; }
  const J = JSON.stringify(o);
  await guard('3.30 (o1) a second start of a live named job is refused, naming the running one (id, pid, since); another name or none is allowed, and a start after the first ended is allowed and runs to its end (fails before the change: no --name, no refusal)', () => [
    /hj-aaaa01/.test(o.second?.refused || '') && /pid \d+/.test(o.second?.refused || '') && !o.other?.refused && o.otherId && !o.third?.refused && o.thirdEnd?.code === 0, J]);
  await guard('3.30 (o2) a job whose pid is gone is lost, not running, though its log\'s last line says it works; its name may start again (fails before the change: the name was not read)', () => [o.lost === 'lost' && o.lineGone === '' && !o.third?.refused, J]);
  await guard('3.30 (o3) the status line names the running job, its kind and minutes; an ended job lists the last total_cost_usd of its log (fails before the change: no namedJobsLine, no cost)', () => [/^Heavy jobs: art-1 \(art, [67] min\)/.test(o.line || '') && o.cost === 0.42 && /cost \$0\.42/.test(o.text || ''), J]);
  await guard('3.30 (o4) builders held under 2 for 31 min with tasks waiting: the line names the land run from the budget\'s records, its GB and the usual end; none under 30 min; one event per episode; the episode ends when the cap lifts (fails before the change: no line, no event)', () => [o.cap < 2 && !o.early && /land run holds 12.5 GB/.test(o.held || '') && /for 40 min/.test(o.stateLine || '') && o.events === 1 && o.evType === 'supervisor.builders_held' && o.cleared, J]);
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* swept */ }
}
