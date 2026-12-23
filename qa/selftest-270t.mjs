/**
 * qa/selftest-270t.mjs — 2.70.0 (t): GPU area jobs and Blender out of machine:heavy. Every machine
 * profile is a stub (STUDIO_TEST_MACHINE: with a GPU, without one, or "none" for a failed scan); Blender is a stub
 * program. Nothing here scans the real machine or needs a GPU.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileUrlOf, out, writeInDirOf } from './kit.mjs';

export async function selftest270T({ dir, run, report, tmpRoot }) {
  const u = fileUrlOf(dir);
  const write = writeInDirOf(dir);
  const evFile = path.join(dir, '.studio', 'events-270t.jsonl');
  const base = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: '', STUDIO_HEAVY_SLOTS: '', STUDIO_HEAVY_HELD: '', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '0.03', STUDIO_HEAVY_RAM_WAIT_MIN: '', STUDIO_GATE_PRIORITY: '', STUDIO_LOCK_OWNER: '', STUDIO_GAME: '', STUDIO_TEST_LOADAVG: '0', STUDIO_RAM_FLOOR_GB: '0', STUDIO_TEST_FREEMEM_MB: '', STUDIO_RESERVE_RAM_GB: '', STUDIO_GPU_RESERVE_GB: '', STUDIO_TEST_WORKERS: '', STUDIO_MACHINE_SCAN: '', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_GPU_AREA: '', STUDIO_BLENDER_THREADS: '', STUDIO_CARTRIDGE: '', STUDIO_TEST_MACHINE: '', AGENT_EVENTS_FILE: evFile };
  const machine = (o = {}) => JSON.stringify({ os: 'linux', cores: { logical: o.cores ?? 16 }, ram: { totalGb: o.total ?? 32, freeGb: o.free ?? 18, commitUsedGb: null, commitLimitGb: null }, gpus: o.gpus ?? [{ name: 'Test GPU', vramGb: 12, vramFreeGb: 11, busy: 0.03 }], disk: { freeGb: 100, totalGb: 500 }, power: { onBattery: false }, at: new Date(Date.now() - 60000).toISOString() });
  const noGpu = machine({ gpus: [] });
  let n = 0;
  const probe = (code, env = {}) => {
    const f = path.join(dir, `.probe-270t-${(n += 1)}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, { ...base, ...env });
    const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    try { return { ...JSON.parse(line), _err: String(r.stderr || '').slice(-1500) }; } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const guard = async (name, fn) => { try { await fn(); } catch (e) { report(`${name} (threw)`, false, e.stack || String(e)); } };
  const clearLocks = () => { try { for (const f of fs.readdirSync(path.join(dir, '.studio', 'locks'))) if (/^machine-heavy|^gate-slot/.test(f)) fs.rmSync(path.join(dir, '.studio', 'locks', f), { force: true }); } catch {} };
  // Takes heavy jobs in order inside one process (each with its own env, so none counts as inside another's hold).
  const takes = (jobs) => `import { acquireHeavy } from ${u('harness/heavy.mjs')};
const logs = []; const got = [];
for (const j of ${JSON.stringify(jobs)}) {
  try { const lk = acquireHeavy(process.cwd(), j.label, { ...j, env: { ...process.env, STUDIO_HEAVY_HELD: '' }, log: (m) => logs.push(m) }); got.push({ label: j.label, ok: true, held: lk.held, claim: lk.claim || null }); }
  catch (e) { got.push({ label: j.label, ok: false, code: e.code, msg: e.message }); }
}
console.log(JSON.stringify({ got, logs }));`;
  const J = (x) => String(JSON.stringify(x)).slice(0, 2500);
  // A job that waited for the one slot (not for RAM, the GPU or a cap) and never started.
  const slotWait = (p, label) => p.got?.find((g) => g.label === label)?.code === 'HEAVY_BUSY' && (p.logs || []).some((l) => l.startsWith(`[heavy] ${label} waits for the machine:heavy lock (1 slot`)) && !(p.logs || []).some((l) => l.startsWith(`[heavy] ${label} took`));

  // ================= 1. the GPU area for jobs =================
  await guard('2.70.0 (t, 1)', () => {
    clearLocks();
    const jobs = [{ label: 'full verify', kind: 'verify' }, { label: 'round trip', kind: 'asset-roundtrip' }, { label: 'gpu play', kind: 'gpu-playtest' }, { label: 'graphics tests', kind: 'unity-visual' }, { label: 'second blender', kind: 'blender-preview' }];
    const p = probe(takes(jobs), { STUDIO_TEST_MACHINE: machine({ total: 64, free: 40 }), STUDIO_HEAVY_SLOTS: '1', });
    const [v, rt, bp, uv, b2] = p.got || [];
    const logs = (p.logs || []).join('\n');
    report('2.70.0 (t, 1): with a GPU in the scan and one machine:heavy slot held by a CPU verify, the asset round trip, a playtest and a Unity graphics run take the GPU area (VRAM + a small RAM/CPU claim, area gpu) and start beside it; a second harness Blender job waits ("1 blender job already running", one at a time); each logs which area it took and why (fails on 2.69.0: the round trip and the playtest waited for the one slot, unity-visual was not a kind)',
      v?.ok && rt?.ok && bp?.ok && uv?.ok && rt.claim?.area === 'gpu' && rt.claim.gpuOnly === true && bp.claim?.area === 'gpu' && bp.claim.gpu?.vramGb === 1 && bp.claim.cpuThreads === 1 && uv.claim?.kind === 'unity-visual' && uv.claim.area === 'gpu'
        && b2 && !b2.ok && b2.code === 'HEAVY_BUSY' && /waiting: 1 blender job already running \(max 1; STUDIO_HEAVY_MAX_BLENDER/.test(b2.msg)
        && /round trip took the GPU area: mostly GPU work and the scan shows Test GPU/.test(logs) && /gpu play took the GPU area: mostly GPU work/.test(logs),
      J(p));

    // No GPU in the scan, a failed scan: exactly the 2.69 claims (a slot).
    const want = { 'asset-roundtrip': { ramGb: 1, cpuThreads: 1, gpu: null, gpuOnly: false } };
    const same = (c, k) => c && c.kind === k && c.ramGb === want[k].ramGb && c.cpuThreads === want[k].cpuThreads && JSON.stringify(c.gpu) === JSON.stringify(want[k].gpu) && c.gpuOnly === want[k].gpuOnly && c.area === undefined;
    clearLocks();
    const a = probe(takes([{ label: 'full verify', kind: 'verify' }, { label: 'round trip', kind: 'asset-roundtrip' }]), { STUDIO_TEST_MACHINE: noGpu, STUDIO_HEAVY_SLOTS: '1', });
    clearLocks();
    const b = probe(takes([{ label: 'full verify', kind: 'verify' }, { label: 'round trip', kind: 'asset-roundtrip' }]), { STUDIO_TEST_MACHINE: 'none', STUDIO_HEAVY_SLOTS: '1' });
    clearLocks();
    const c = probe(`import { jobClaim } from ${u('harness/heavy-budget.mjs')};
const p = ${noGpu};
console.log(JSON.stringify({ rt: jobClaim('asset-roundtrip', { profile: p }), none: jobClaim('asset-roundtrip', { profile: null }) }));`, { });
    report('2.70.0 (t, 1): with no GPU in the scan, or a failed scan, the same jobs keep the 2.69 claims and wait for the slot behind the verify (HEAVY_BUSY after "waits for the machine:heavy lock (1 slot"), and the log says why ("took a machine:heavy slot: no GPU in the machine scan" / "no machine scan") (fails on 2.69.0: no line saying which area a job took)',
      a.got?.[0]?.ok && a.got?.[1]?.ok === false && slotWait(a, 'round trip') && b.got?.[0]?.ok && b.got?.[1]?.ok === false && slotWait(b, 'round trip')
        && same(c.rt, 'asset-roundtrip') && same(c.none, 'asset-roundtrip')
        && /a machine:heavy slot: no GPU in the machine scan/.test(c.rt?.areaWhy || '') && /no machine scan/.test(c.none?.areaWhy || ''),
      J({ a, b, c }));

    // STUDIO_GPU_AREA=off; machine-budget.json gpuJobs; VRAM too small.
    clearLocks();
    const e = probe(takes([{ label: 'full verify', kind: 'verify' }, { label: 'round trip', kind: 'asset-roundtrip' }]), { STUDIO_TEST_MACHINE: machine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_GPU_AREA: 'off' });
    clearLocks();
    write('studio/machine-budget.json', JSON.stringify({ gpuJobs: { 'asset-roundtrip': { ramGb: 2.5, vramGb: 3 } } }));
    const f = probe(takes([{ label: 'round trip', kind: 'asset-roundtrip' }]), { STUDIO_TEST_MACHINE: machine() });
    fs.rmSync(path.join(dir, 'studio', 'machine-budget.json'), { force: true });
    clearLocks();
    const g = probe(takes([{ label: 'bake A', kind: 'unity-bake' }, { label: 'preview', kind: 'blender-preview' }]), { STUDIO_TEST_MACHINE: machine({ gpus: [{ name: 'Small GPU', vramGb: 6, vramFreeGb: 5 }] }), STUDIO_HEAVY_SLOTS: '1' });
    clearLocks();
    report('2.70.0 (t, 1): every number is overridable: STUDIO_GPU_AREA=off keeps the round trip in the slot; studio/machine-budget.json "gpuJobs" sets its GPU-area claim (2.5 GB RAM, 3 GB VRAM); a GPU job whose VRAM isn\'t free waits for the GPU ("waiting for the GPU") (fails on 2.69.0: none of these existed)',
      e.got?.[1]?.ok === false && slotWait(e, 'round trip')
        && f.got?.[0]?.ok && f.got[0].claim?.ramGb === 2.5 && f.got[0].claim?.gpu?.vramGb === 3 && f.got[0].claim?.area === 'gpu'
        && g.got?.[0]?.ok && g.got[0].claim?.area === 'gpu' && g.got?.[1]?.ok === false && /waiting for the GPU/.test(g.got[1].msg),
      J({ e, f, g }));
  });

  // ================= 3. Blender out of machine:heavy =================
  await guard('2.70.0 (t, 3)', () => {
    // A stub Blender that records its arguments (blender.cmd on Windows, an executable node script elsewhere).
    const bin = path.join(tmpRoot, `bin-270t-${process.pid}`);
    fs.mkdirSync(bin, { recursive: true });
    const argsLog = path.join(bin, 'args.jsonl');
    fs.writeFileSync(path.join(bin, 'blender.mjs'), `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)) + '\\n');\n`);
    fs.writeFileSync(path.join(bin, 'blender'), `#!/usr/bin/env node\nimport(${JSON.stringify(pathToFileURL(path.join(bin, 'blender.mjs')).href)});\n`);
    fs.chmodSync(path.join(bin, 'blender'), 0o755);
    fs.writeFileSync(path.join(bin, 'blender.cmd'), `@node "%~dp0blender.mjs" %*\r\n`);
    const PATH = `${bin}${path.delimiter}${process.env.PATH || process.env.Path || ''}`;
    const p = probe(`import { acquireHeavy } from ${u('harness/heavy.mjs')};
import { runRoundTrip } from ${u('harness/asset-gate.mjs')};
import * as B from ${u('harness/blender-job.mjs')};
const env = { ...process.env, STUDIO_HEAVY_HELD: '' };
const logs = [];
const verify = acquireHeavy(process.cwd(), 'full verify', { kind: 'verify', env, log: (m) => logs.push(m) });
const cfg = { roundTrip: { command: 'blender -b --factory-startup -P tools/rt.py -- {file}', timeoutMin: 1 } };
const t0 = Date.now();
const r1 = await runRoundTrip(process.cwd(), cfg, ['assets/crate.glb'], { env, log: (m) => logs.push(m) });
const ms = Date.now() - t0;
// One harness Blender job at a time: a preview render holds; the round trip waits and comes back busy.
const prev = acquireHeavy(process.cwd(), 'preview render', { kind: 'blender-preview', env, log: (m) => logs.push(m) });
const r2 = await runRoundTrip(process.cwd(), cfg, ['assets/crate.glb'], { env, log: (m) => logs.push(m) });
prev.release(); verify.release();
const unityKind = B.blenderKind('"C:/Program Files/Unity/Hub/Editor/6000.0/Editor/Unity.exe" -batchmode -quit');
console.log(JSON.stringify({ r1, r2, ms, logs, unityKind,
  w: [B.withBlenderThreads('blender -b --factory-startup -P tools/x.py -- a.glb', 8), B.withBlenderThreads('blender -b scene.blend -t 4 -f 1', 8), B.withBlenderThreads('"C:/Blender 4.2/blender.exe" -b s.blend -a', 6), B.withBlenderThreads('node tools/x.mjs', 8), B.withBlenderThreads('blender -b s.blend', 3)],
  th: [B.blenderThreads({ env: { STUDIO_BLENDER_THREADS: '6' } }), B.blenderThreads({ env: { STUDIO_BLENDER_THREADS: '0' }, profile: { cores: { logical: 28 } } }), B.blenderThreads({ env: {}, profile: { cores: { logical: 2 } } }), B.blenderThreads({ env: {}, profile: { cores: { logical: 12 } } })] }));`, { STUDIO_TEST_MACHINE: machine({ cores: 12 }), STUDIO_HEAVY_SLOTS: '1', PATH, Path: PATH });
    let calls = [];
    try { calls = fs.readFileSync(argsLog, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch {}
    const logs = (p.logs || []).join('\n');
    report('2.70.0 (t, 3): the asset round trip (a stub Blender) runs beside a full verify holding the only slot, in the GPU area ("asset round trip took the GPU area"), with -t <n> from the scan (12 cores / 3 = 4) placed before -P; a second harness Blender job waits (one at a time) and the round trip comes back busy, never on top (fails on 2.69.0: the round trip waited for machine:heavy behind the verify and came back busy)',
      p.r1 && !p.r1.busy && p.r1.ran === 1 && (p.r1.failures || []).length === 0 && /asset round trip took the GPU area/.test(logs) && /Blender render threads: 4/.test(logs)
        && calls.length === 1 && J(calls[0]) === J(['-b', '--factory-startup', '-t', '4', '-P', 'tools/rt.py', '--', 'assets/crate.glb'])
        && p.r2?.busy === true && /1 blender job already running/.test(p.r2.why || ''),
      J({ p, calls }));
    report('2.70.0 (t, 3): -t is added only to Blender commands that set none (before -P/-f/-a/--, else at the end; a quoted Windows path works), STUDIO_BLENDER_THREADS wins, 0 is never used (ignored and said: Blender\'s 0 is every core), the scan default is cores / 3 within 1..8, and a Unity batchmode command claims the Unity cap (fails on 2.69.0: harness/blender-job.mjs did not exist)',
      J(p.w) === J(['blender -b --factory-startup -t 8 -P tools/x.py -- a.glb', 'blender -b scene.blend -t 4 -f 1', '"C:/Blender 4.2/blender.exe" -b s.blend -t 6 -a', 'node tools/x.mjs', 'blender -b s.blend -t 3'])
        && p.th?.[0]?.n === 6 && p.th[1].n === 8 && /ignored \(never 0/.test(p.th[1].why) && p.th[2].n === 1 && p.th[3].n === 4 && p.unityKind === 'unity',
      J(p));
    clearLocks();
    try { fs.rmSync(bin, { recursive: true, force: true }); } catch {}
  });
}
