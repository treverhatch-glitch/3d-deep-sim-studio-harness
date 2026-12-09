/**
 * qa/selftest-300n.mjs — 3.00 (n): the RAM floor reads the truth, and the train says where it is.
 * A waiting land run reads the tuned floor again at every poll; on Windows the memory the system can hand over (free plus
 * standby) counts, both figures are said, and the commit headroom still refuses; two memory refusals of one run send one
 * machine.ram.short event; `train status` names the finished stages, the stage now, the expected finish and the shard
 * a rules check waits for. Scaffolding: a made-up studio root with only .studio files; every memory reading is injected.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest300N({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const R = path.join(tmpRoot, `300n-root-${process.pid}`);
  const u = fileUrlOf(dir);
  const events = path.join(R, '.studio', 'events-300n.jsonl');
  // 3.50 (c): STUDIO_OPS_BASICS off: the status text's land estimate as before the switch (unit 340u2 covers the honest estimate with it on).
  // STUDIO_RIG_LIVE off: the memory figures are the test's stand-in scan, not the machine's live reading (units 341c and 342g cover live admission).
  const base = { ...clean, STUDIO_OPS_BASICS: 'off', STUDIO_RIG_LIVE: 'off', STUDIO_MAIN_ROOT: R, AGENT_EVENTS_FILE: events, STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_CPU_PROBE: 'off', CI: '', NODE_OPTIONS: '' };
  const wr = (rel, text) => { const f = path.join(R, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
  let pn = 0;
  const probe = (code, env = {}) => {
    const f = path.join(R, `.probe-300n-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: R, env: { ...base, ...env }, encoding: 'utf8', timeout: 120000 });
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2000) }; }
  };
  const shorts = () => { try { return fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)).filter((e) => e.type === 'machine.ram.short'); } catch { return []; } };
  // A Windows machine as the scan writes it: 32 GB, `free` is AvailableBytes (standby included), commit as given.
  const PROFILE = `const profile = (freeGb, used = 20) => ({ os: 'win32', at: new Date().toISOString(), cores: { logical: 28, physical: 14 }, ram: { totalGb: 32, freeGb, commitUsedGb: used, commitLimitGb: 60 }, gpus: [], processes: Array.from({ length: 7 }, (_, i) => ({ name: 'proc' + (i + 1), mb: 7000 - i * 500, cpu: 1 })), errors: {} });`;
  const TAKE = `import { acquireHeavy } from ${u('harness/heavy.mjs')};
${PROFILE}
const take = (label, o) => { const logs = []; try { const lk = acquireHeavy(process.cwd(), label, { kind: 'heavy', ramGb: 0.5, minFreeGb: 12, waitMin: 0.005, log: (m) => logs.push(m), freemem: () => 8.3 * 1024 ** 3, ...o }); lk.release(); return { ok: true, logs }; } catch (e) { return { ok: false, msg: String(e.message), logs }; } };`;

  try {
    fs.mkdirSync(R, { recursive: true });
    // ---- a) the tune is lowered while a run waits ----
    wr('studio/engine/unity-tune.json', JSON.stringify({ values: { 'ram-floor': 4 }, log: [] }));
    const A = probe(`import fs from 'node:fs';
import { acquireHeavy } from ${u('harness/heavy.mjs')};
import { landHeavyOpts } from ${u('harness/unity-gate.mjs')};
const env = { ...process.env };
const { hroot, heavyOpts } = await landHeavyOpts('unity', { env });
const logs = [];
let calls = 0;
const freemem = () => { if (++calls === 4) fs.writeFileSync('studio/engine/unity-tune.json', JSON.stringify({ values: { 'ram-floor': 2 }, log: [] })); return 3 * 1024 ** 3; };
let ok = false; let msg = '';
try { const lk = acquireHeavy(hroot, 'land probe', { ...heavyOpts, env, freemem, waitMin: 0.1, log: (m) => logs.push(m) }); ok = true; lk.release(); } catch (e) { msg = String(e.message); }
console.log(JSON.stringify({ ok, msg, logs, calls }));`);
    await guard('3.00 (n1) a land run that waits for memory reads the tuned ram-floor at every poll: the tune lowered from 4 to 2 GB while it waits, the next poll uses it and the run starts (fails before this fix: the floor was read once, the run kept quoting 4 GB until it gave up)', () => [
      A.ok === true && (A.logs || []).some((l) => /waits for memory: free RAM is 3 GB, under the 4 GB/.test(l)) && (A.logs || []).some((l) => /free RAM 3 GB, over the 2 GB/.test(l)), JSON.stringify(A).slice(0, 900)]);

    // ---- b) free under the floor, available over it ----
    const B1 = probe(`${TAKE}
console.log(JSON.stringify(take('standby run', { machine: profile(13.1) })));`);
    await guard('3.00 (n2) free 8.3 GB with 13.1 GB available (standby counted) is over a 12 GB floor: the run is admitted and the line says both figures (fails before this fix: refused at 8.3 GB)', () => [
      B1.ok === true && (B1.logs || []).some((l) => /free RAM 8\.3 GB, 13\.1 GB with standby, over the 12 GB/.test(l)), JSON.stringify(B1).slice(0, 900)]);
    const B2 = probe(`${TAKE}
console.log(JSON.stringify(take('short run', { machine: profile(9) })));`);
    await guard('3.00 (n3) free 8.3 GB and 9 GB with standby are both under the 12 GB floor: the run is refused as not run, and the message shows both figures', () => [
      B2.ok === false && /NOT RUN short run: free RAM is 8\.3 GB, 9 GB with standby, under the 12 GB/.test(B2.msg || ''), JSON.stringify(B2).slice(0, 900)]);

    // ---- f) the commit headroom still refuses ----
    const F = probe(`${TAKE}
console.log(JSON.stringify(take('commit run', { machine: profile(13.1, 55) })));`);
    await guard('3.00 (n4) with 5 GB of commit headroom (55 of 60 GB committed) the run is refused although 13.1 GB are available: the commit test stays, and the line names it', () => [
      F.ok === false && /NOT RUN commit run: free RAM is 5 GB \(commit headroom; 13\.1 GB available\), under the 12 GB/.test(F.msg || ''), JSON.stringify(F).slice(0, 900)]);

    // ---- c) two refusals: one event ----
    const C = probe(`${TAKE}
const r = [1, 2, 3].map(() => take('again run', { machine: profile(9) }).ok);
console.log(JSON.stringify({ r }));`);
    const evs = shorts();
    await guard('3.00 (n5) the second refusal of one run for memory sends one machine.ram.short event with the floor, both figures and the five biggest processes; the first sends none and a third sends no second', () => [
      C.r?.every((x) => x === false) && evs.length === 1 && /again run was refused twice for memory: free 8\.3 GB, 9 GB with standby, floor 12 GB; biggest: proc1 7000 MB, proc2 6500 MB, proc3 6000 MB, proc4 5500 MB, proc5 5000 MB$/.test(evs[0].msg || '') && evs[0].to === 'producer', JSON.stringify({ C, evs: evs.map((e) => e.msg) }).slice(0, 900)]);

    // ---- d) the status of a running train ----
    const now = Date.now();
    const STATUS = (stage, stages, extra = '') => `import fs from 'node:fs';
import { selfIdentity } from ${u('harness/proc-identity.mjs')};
import { unityStatusText } from ${u('harness/unity-train.mjs')};
fs.mkdirSync('.studio/locks', { recursive: true });
fs.writeFileSync('.studio/locks/unity-train.lock', JSON.stringify({ pid: process.pid, identity: selfIdentity(), at: ${now - 90 * 60000}, id: 't1', by: 'op', lanes: ['T-1', 'T-2'], stage: ${JSON.stringify(stage)}, stages: ${JSON.stringify(stages)}, now: 'busy' }));
${extra}
console.log(JSON.stringify({ text: unityStatusText(process.cwd(), { engine: 'unity' }) }));`;
    const min = (m) => m * 60000;
    wr('.studio/engine/durations.json', JSON.stringify({ unity: [80, 90, 70].map((m) => ({ kind: 'land', ms: min(m), status: 'pass', at: new Date(now).toISOString() })) }));
    const D = probe(STATUS({ name: 'land', at: now - min(14) }, [{ name: 'boarding', ms: min(2) }, { name: 'compile', ms: min(6) }, { name: 'rules check', ms: min(61) }, { name: 'land', ms: min(9), detail: 'edit 4 min, play 5 min' }]));
    await guard('3.00 (n6) train status of a running train lists the finished stages with their minutes (and a land round\'s own stages), the stage now with its time so far, and an expected finish from the median of the recorded land runs (fails before this fix: only a free-text "now:")', () => [
      /Finished stages: boarding 2 min, compile 6 min, rules check 61 min, land round 1 9 min \(edit 4 min, play 5 min\)\./.test(D.text || '') && /Stage now: land round 2, 14 min so far\./.test(D.text || '')
        && /Expected finish: about \d\d:\d\d UTC \(about (65|66|67) min\), from the median of the last 3 land run\(s\)\./.test(D.text || ''), (D.text || D._raw || '').slice(0, 900)]);
    fs.rmSync(path.join(R, '.studio', 'engine', 'durations.json'), { force: true });
    const D2 = probe(STATUS({ name: 'land', at: now - min(14) }, []));
    await guard('3.00 (n7) with no land run recorded the status says "no record yet" and gives no time', () => [
      /Expected finish: no record yet of a land run of this engine\./.test(D2.text || '') && !/Expected finish: about/.test(D2.text || ''), (D2.text || D2._raw || '').slice(0, 900)]);

    // ---- e) a rules check names the slowest running shard ----
    wr('.studio/engine/unity-rules.json', JSON.stringify({ trees: {}, runs: [], partStats: { ShardA: { seconds: 65 * 60, at: new Date(now).toISOString() }, ShardB: { seconds: 20 * 60, at: new Date(now).toISOString() } } }));
    const E = probe(STATUS({ name: 'rules check', at: now - min(25) }, [{ name: 'boarding', ms: min(2) }], `for (const [n, k, ago] of [['a', 'rules ShardA', 22], ['b', 'rules ShardB', 5]]) {
  const at = ${now} - ago * 60000;
  fs.mkdirSync('.studio/engine/unity-samples', { recursive: true });
  fs.writeFileSync('.studio/engine/unity-samples/' + n + '.csv', '# ' + JSON.stringify({ v: 1, kind: k, engine: 'unity', pid: process.pid, at, everyMs: 10000 }) + '\\nt,availGb,commitUsedGb,commitLimitGb,cpuPct,treeGb,treeCpuPct,procs\\n' + at + ',20,,,40,3,5,3\\n');
}`));
    await guard('3.00 (n8) during a rules check the status names the slowest shard still running with its usual time ("Waiting for ShardA: 22 of about 65 min") and not the faster one', () => [
      /Waiting for ShardA: 22 of about 65 min\./.test(E.text || '') && !/Waiting for ShardB/.test(E.text || '') && /Stage now: rules check, 25 min so far\./.test(E.text || ''), (E.text || E._raw || '').slice(0, 900)]);
  } finally {
    try { fs.rmSync(R, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
