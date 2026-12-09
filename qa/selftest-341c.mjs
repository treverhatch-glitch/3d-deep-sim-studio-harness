/**
 * qa/selftest-341c.mjs — 3.41 (c): hardware-aware scheduling under STUDIO_RIG_LIVE. Memory read live at admission (a
 * memory-only probe; a failed one falls back to the scan and says so), every kind sized by its own recorded peaks once it
 * has 3, the engine line sized by what fits (never past the gate copies), a running Play Mode land run kept whole, and
 * the Play Mode stage's headroom on engine.land. Every machine and every live reading is a stub (STUDIO_TEST_MACHINE,
 * STUDIO_TEST_LIVE_MEM); the land command is a stand-in script. Nothing reads the real machine's memory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { eventsOf, fileUrlOf, guardCap3000Of, out, writeInDirOf } from './kit.mjs';

export async function selftest341C({ dir, run, report }) {
  const u = fileUrlOf(dir);
  const write = writeInDirOf(dir);
  const guard = guardCap3000Of(report);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const evFile = path.join(dir, '.studio', 'events-341c.jsonl');
  const evs = eventsOf(evFile);
  const base = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_MAIN_ROOT: dir, STUDIO_HEAVY_SLOTS: '6', STUDIO_HEAVY_HELD: '', STUDIO_HEAVY_POLL_MS: '50', STUDIO_HEAVY_WAIT_MIN: '0.02', STUDIO_HEAVY_RAM_WAIT_MIN: '', STUDIO_GATE_PRIORITY: '', STUDIO_LOCK_OWNER: '', STUDIO_GAME: '', STUDIO_TEST_LOADAVG: '0', STUDIO_RAM_FLOOR_GB: '0', STUDIO_TEST_FREEMEM_MB: '', STUDIO_RESERVE_RAM_GB: '', STUDIO_TEST_WORKERS: '', STUDIO_MACHINE_SCAN: '', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_TRAIN_RESERVE: 'off', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_ENGINE_SLOTS: '', STUDIO_ENGINE_TRAIN_RESERVE: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_RIG_LIVE: 'off', STUDIO_TEST_LIVE_MEM: '', STUDIO_TEST_MACHINE: '', STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_PLAY_MODE: '', AGENT_EVENTS_FILE: evFile };
  const ON = { STUDIO_RIG_LIVE: 'on' };
  const machine = (o = {}) => JSON.stringify({ os: 'linux', cores: { logical: o.cores ?? 16 }, ram: { totalGb: o.total ?? 32, freeGb: o.free ?? 18, commitUsedGb: null, commitLimitGb: null }, gpus: [], disk: { freeGb: 500, totalGb: 1000 }, power: { onBattery: false }, at: new Date(Date.now() - 60000).toISOString() });
  const live = (free) => (free === 'fail' ? 'fail' : JSON.stringify({ freeGb: free }));
  let n = 0;
  const probe = (code, env = {}) => {
    const f = path.join(dir, `.probe-341c-${(n += 1)}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, { ...base, ...env });
    const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    try { return { ...JSON.parse(line), _err: String(r.stderr || '').slice(-1200) }; } catch { return { _raw: out(r).slice(-2400) }; }
  };
  const clearLocks = () => { try { for (const f of fs.readdirSync(path.join(dir, '.studio', 'locks'))) if (/^machine-heavy/.test(f)) fs.rmSync(path.join(dir, '.studio', 'locks', f), { force: true }); } catch {} };
  const reset = () => { clearLocks(); for (const x of ['.studio/heavy-peaks.json', '.studio/engine-ram.json', '.studio/engine', '.studio/gates', '.studio/machine-history.jsonl', 'land-ran.txt', 'heavy-ran.txt']) fs.rmSync(path.join(dir, x), { recursive: true, force: true }); fs.writeFileSync(evFile, ''); };
  const studio = (game) => { write('studio/game.json', `${JSON.stringify(game, null, 2)}\n`); write('studio/mode.json', `${JSON.stringify({ enginePush: { on: false } })}\n`); };
  // Takes heavy jobs in order inside one process; each holds its slot. rec: the slot's lock record.
  const takes = (jobs, pre = '') => `import fs from 'node:fs'; import path from 'node:path';
import { acquireHeavy } from ${u('harness/heavy.mjs')};
${pre}
const logs = []; const got = [];
for (const j of ${JSON.stringify(jobs)}) {
  if (j.endRun) { fs.appendFileSync(globalThis.RUN_FILE, '# end ' + JSON.stringify({ at: Date.now(), code: 0, rows: 1 }) + '\\n'); continue; }
  try { const lk = acquireHeavy(process.cwd(), j.label, { ...j, env: { ...process.env, STUDIO_HEAVY_HELD: '' }, log: (m) => logs.push(m) }); let rec = null; try { rec = JSON.parse(fs.readFileSync(path.join(process.cwd(), '.studio', 'locks', lk.held), 'utf8')); } catch {} got.push({ label: j.label, ok: true, claim: lk.claim, rec }); if (j.release) lk.release(); }
  catch (e) { got.push({ label: j.label, ok: false, code: e.code, area: e.area || null, msg: e.message }); }
}
console.log(JSON.stringify({ got, logs }));`;
  const runOf = (engine, kind, peaks) => peaks.map((gb, i) => ({ id: `r${i}`, at: Date.now() - (10 - i) * 3600000, gb, cpu: 40, minutes: 30, when: 'end', code: 0, scope: 'whole' }));
  const ramStore = (o) => write('.studio/engine-ram.json', `${JSON.stringify(Object.fromEntries(Object.entries(o).map(([engine, kinds]) => [engine, { kinds: Object.fromEntries(Object.entries(kinds).map(([k, p]) => [k, runOf(engine, k, p)])), seen: ['r0', 'r1', 'r2', 'r3', 'r4'], pairs: {} }])), null, 2)}\n`);

  // ================= c1: memory read live at admission =================
  await guard('3.41 (c1): STUDIO_RIG_LIVE: the scan says 20 GB free but a live read says 3: a 4 GB heavy job waits (HEAVY_BUSY, RAM); a stale low scan (3) with a live 20 is admitted, its slot record says mem.src "live"; a failing probe falls back to the scan (never "plenty"), the record says mem.src "scan" and why; machine.mjs memNow reads memory only, bounded, and a timed-out Windows probe is an error', async () => {
    reset(); studio({});
    const job = [{ label: 'job', kind: 'heavy' }];
    const a = probe(takes(job), { ...ON, STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(3) }); clearLocks();
    const b = probe(takes(job), { ...ON, STUDIO_TEST_MACHINE: machine({ free: 3 }), STUDIO_TEST_LIVE_MEM: live(20) }); clearLocks();
    const c = probe(takes(job), { ...ON, STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: 'fail' }); clearLocks();
    const m = probe(`import { memNow } from ${u('harness/machine.mjs')};
const calls = [];
const lin = memNow({ env: {}, platform: 'linux', read: () => 'MemTotal: 33554432 kB\\nMemAvailable: 8388608 kB\\nCommitted_AS: 1 kB\\nCommitLimit: 2 kB\\n' });
const winOk = memNow({ env: {}, platform: 'win32', run: (cmd, args, o) => { calls.push({ cmd, script: args[args.length - 1], timeoutMs: o.timeoutMs }); return { ok: true, stdout: JSON.stringify({ os: { totalKb: 33554432, freeKb: 4194304 }, mem: { committed: 30 * 1024 ** 3, limit: 32 * 1024 ** 3, available: 6 * 1024 ** 3 } }) }; } });
const winSlow = memNow({ env: {}, platform: 'win32', run: () => ({ ok: false, why: 'powershell.exe timed out after 3000 ms' }) });
console.log(JSON.stringify({ lin, winOk, winSlow, calls }));`, {});
    const ga = a.got?.[0]; const gb = b.got?.[0]; const gc = c.got?.[0]; const call = m.calls?.[0] || {};
    return [ga && !ga.ok && ga.code === 'HEAVY_BUSY' && /waiting for RAM/.test(ga.msg)
      && gb?.ok && gb.rec?.mem?.src === 'live'
      && gc?.ok && gc.rec?.mem?.src === 'scan' && /probe/.test(gc.rec?.mem?.why || '')
      && m.lin?.ram?.freeGb === 8 && m.winOk?.ram?.freeGb === 6 && m.winOk?.ram?.commitLimitGb === 32 && m.winOk?.ram?.commitUsedGb === 30 && /timed out/.test(m.winSlow?.error || '')
      && !/Win32_Processor|Win32_VideoController|PerfProc_Process/.test(call.script || '') && /PerfOS_Memory/.test(call.script || '') && call.timeoutMs > 0 && call.timeoutMs <= 15000,
    J({ a, b, c, m })];
  });

  // ================= c2: measured needs, one rule =================
  await guard('3.41 (c2): STUDIO_RIG_LIVE: a harness kind with 3+ recorded peaks is sized by them above its table figure (unity 10/11/12 -> 12 GB, not 8) and below it (browser-playtest 2/2.5/3 -> 3 GB, not 5); with 2 records under it it keeps the table (art-bake 4/4 -> 6); a studio kind set at 10 GB with peaks 4/5/6 -> 6 GB; an engine land with 1 passed run under its table keeps the table (16, not 7.5), with 3 runs it is the measured 8.5', async () => {
    reset(); studio({ engines: { unreal: { land: 'node x.mjs' } }, machine: { kinds: { bake2: { ramGb: 10 } } } });
    write('.studio/heavy-peaks.json', JSON.stringify({ unity: [10, 11, 12].map((gb) => ({ gb })), 'browser-playtest': [2, 2.5, 3].map((gb) => ({ gb })), 'art-bake': [4, 4].map((gb) => ({ gb })), bake2: [4, 5, 6].map((gb) => ({ gb })) }));
    const jobs = [{ label: 'u', kind: 'unity', release: true }, { label: 'b', kind: 'browser-playtest', release: true }, { label: 'a', kind: 'art-bake', release: true }];
    const pre = `import { kindNeed } from ${u('harness/heavy-kinds.mjs')}; import { engineFloor } from ${u('harness/engine-tracks.mjs')};
const root = process.cwd(); const ramF = path.join(root, '.studio', 'engine-ram.json');
const store = (peaks) => fs.writeFileSync(ramF, JSON.stringify({ unreal: { kinds: { 'land with-rules': peaks.map((gb, i) => ({ id: 'r' + i, at: Date.now() - 1000 * (9 - i), gb, cpu: 40, minutes: 30, when: 'end', code: 0, scope: 'whole' })) }, seen: ['r0', 'r1', 'r2'], pairs: {} } }));
store([6]); const one = engineFloor('unreal', { root, kind: 'land with-rules' }).gb;
store([6, 6.5, 7]); const three = engineFloor('unreal', { root, kind: 'land with-rules' }).gb;
globalThis.EXTRA = { studio: kindNeed(root, 'bake2').ramGb, one, three };`;
    const code = takes(jobs, pre).replace('console.log(JSON.stringify({ got, logs }));', 'console.log(JSON.stringify({ got, logs, extra: globalThis.EXTRA }));');
    const on = probe(code, { ...ON, STUDIO_TEST_MACHINE: machine({ total: 64, free: 60 }), STUDIO_TEST_LIVE_MEM: live(60) }); clearLocks();
    const off = probe(code, { STUDIO_TEST_MACHINE: machine({ total: 64, free: 60 }) }); clearLocks();
    const ram = (p, l) => p.got?.find((g) => g.label === l)?.claim?.ramGb;
    return [ram(on, 'u') === 12 && ram(on, 'b') === 3 && ram(on, 'a') === 6 && on.extra?.studio === 6 && on.extra?.one === 16 && on.extra?.three === 8.5
      && on.got?.find((g) => g.label === 'u')?.claim?.ramSrc === 'measured'
      && ram(off, 'u') === 8 && ram(off, 'b') === 5 && ram(off, 'a') === 6 && off.extra?.studio === 10 && off.extra?.one === 7.5 && off.extra?.three === 8.5,
    J({ on, off })];
  });

  // ================= c3: the engine line from the machine =================
  const twoGates = (extra = {}) => ({ engines: { godot: { land: 'node x.mjs', gates: [{ land: 'node x.mjs', gateWorktree: 'gate2' }], ...extra } } });
  const lands = [{ label: 'land 1', kind: 'heavy', ramGb: 3, engine: 'godot' }, { label: 'land 2', kind: 'heavy', ramGb: 3, engine: 'godot' }];
  const parallelPreOf = (engine) => `import { parallelNow } from ${u('harness/unity-train.mjs')};
globalThis.EXTRA = { slots: parallelNow(process.cwd(), '${engine}', JSON.parse(fs.readFileSync(path.join(process.cwd(), 'studio', 'game.json'), 'utf8')).engines['${engine}'], process.env).admit?.slots };`;
  const parallelPre = parallelPreOf('godot');
  // A Unity-type engine: its land runs take the "unity" kind (one editor at a time by default).
  const unityGates = (n) => ({ engines: { unity: { land: 'node x.mjs', ...(n === 2 ? { gates: [{ land: 'node x.mjs', gateWorktree: 'gate2' }] } : {}) } } });
  const uLands = [{ label: 'unity land 1', kind: 'unity', engine: 'unity' }, { label: 'unity land 2', kind: 'unity', engine: 'unity' }];
  const uPre = parallelPreOf('unity');
  const withExtra = (code) => code.replace('console.log(JSON.stringify({ got, logs }));', 'console.log(JSON.stringify({ got, logs, extra: globalThis.EXTRA }));');
  const big = { STUDIO_TEST_MACHINE: machine({ total: 128, cores: 64, free: 110 }), STUDIO_TEST_LIVE_MEM: live(110) };
  const small = { STUDIO_TEST_MACHINE: machine({ total: 32, cores: 28, free: 20 }), STUDIO_TEST_LIVE_MEM: live(20) };
  await guard('3.41 (c3): STUDIO_RIG_LIVE: a 128 GB, 64-thread stand-in with a second gate admits two engine land runs (need 11.5 GB measured) with no setting and parallelNow counts 2; the 32 GB stand-in with 20 GB headroom admits one (the second waits: the engine line is full); STUDIO_ENGINE_SLOTS=1 on the big one still gives one', async () => {
    reset(); studio(twoGates()); ramStore({ godot: { 'land with-rules': [9, 9.5, 10] } });
    const bigOn = probe(withExtra(takes(lands, parallelPre)), { ...ON, ...big }); clearLocks();
    const smallOn = probe(withExtra(takes(lands, parallelPre)), { ...ON, ...small }); clearLocks();
    const bigSet = probe(withExtra(takes(lands, parallelPre)), { ...ON, ...big, STUDIO_ENGINE_SLOTS: '1' }); clearLocks();
    const ok = (p) => (p.got || []).map((g) => g.ok);
    return [J(ok(bigOn)) === '[true,true]' && bigOn.extra?.slots === 2
      && J(ok(smallOn)) === '[true,false]' && /engine line is full/.test(smallOn.got?.[1]?.msg || '') && smallOn.extra?.slots === 1
      && J(ok(bigSet)) === '[true,false]' && bigSet.extra?.slots === 1,
    J({ bigOn, smallOn, bigSet })];
  });

  // ================= c3u: the one-editor cap for Unity land runs follows the gate copies =================
  await guard('3.41 (c3u): STUDIO_RIG_LIVE: a Unity-type engine on the 128 GB stand-in with two gate copies admits two land runs with no setting (parallelNow 2); with one gate copy, one; on the 32 GB stand-in with two copies and 20 GB headroom, one; STUDIO_HEAVY_MAX_UNITY=1 on the big one, one; a builder\'s own Unity editor still never runs beside a land run, either way round', async () => {
    reset(); ramStore({ unity: { 'land with-rules': [9, 9.5, 10] } });
    const ok = (p) => J((p.got || []).map((g) => g.ok));
    studio(unityGates(2));
    const big2 = probe(withExtra(takes(uLands, uPre)), { ...ON, ...big }); clearLocks();
    const small2 = probe(withExtra(takes(uLands, uPre)), { ...ON, ...small }); clearLocks();
    const bigMax1 = probe(withExtra(takes(uLands, uPre)), { ...ON, ...big, STUDIO_HEAVY_MAX_UNITY: '1' }); clearLocks();
    const landThenEditor = probe(takes([uLands[0], { label: 'builder editor', kind: 'unity' }]), { ...ON, ...big }); clearLocks();
    const editorThenLand = probe(takes([{ label: 'builder editor', kind: 'unity' }, uLands[0]]), { ...ON, ...big }); clearLocks();
    studio(unityGates(1));
    const big1 = probe(withExtra(takes(uLands, uPre)), { ...ON, ...big }); clearLocks();
    return [ok(big2) === '[true,true]' && big2.extra?.slots === 2
      && ok(big1) === '[true,false]' && big1.extra?.slots === 1
      && ok(small2) === '[true,false]' && small2.extra?.slots === 1
      && ok(bigMax1) === '[true,false]' && /max 1/.test(bigMax1.got?.[1]?.msg || '') && bigMax1.extra?.slots === 1
      && ok(landThenEditor) === '[true,false]' && ok(editorThenLand) === '[true,false]',
    J(Object.fromEntries(Object.entries({ big2, big1, small2, bigMax1, landThenEditor, editorThenLand }).map(([k, p]) => [k, { ok: ok(p), slots: p.extra?.slots, raw: String(p._raw || p._err || '').slice(-200) }])))];
  });

  // ================= c4: a running Play Mode stage kept whole =================
  // A live sampled land run of a Play Mode kind (pid: the probe itself), 5.5 GB now, measured peak 11.5 GB: 6 GB to come.
  const playRun = `const runDir = path.join(process.cwd(), '.studio', 'engine', 'unity-samples'); fs.mkdirSync(runDir, { recursive: true });
globalThis.RUN_FILE = path.join(runDir, Date.now() + '-' + process.pid + '-1-land.csv');
fs.writeFileSync(globalThis.RUN_FILE, '# ' + JSON.stringify({ v: 1, kind: 'land with-rules play-full', engine: 'unity', scope: 'whole', label: 'unity land', pid: process.pid, ppid: 1, root: process.pid, at: Date.now() - 600000, everyMs: 10000, cores: 16, platform: 'linux' }) + '\\nt,availGb,commitUsedGb,commitLimitGb,cpuPct,treeGb,treeCpuPct,procs,outB\\n' + (Date.now() - 5000) + ',14,,,20,5.5,100,3,0\\n');`;
  const playStudio = () => { reset(); studio({ engines: { unity: { land: 'node x.mjs' } } }); ramStore({ unity: { 'land with-rules play-full': [11, 11.5, 11.2] } }); };
  const playMachine = { STUDIO_TEST_MACHINE: machine({ total: 32, cores: 16, free: 14 }), STUDIO_TEST_LIVE_MEM: live(14) };
  const sessionPre = `import { sessionCap, machineProfile } from ${u('harness/heavy-budget.mjs')}; import { playGrowGb } from ${u('harness/heavy-jobs.mjs')};
const prof = machineProfile(process.cwd(), { env: process.env });
let grow = 0; try { grow = playGrowGb(process.cwd(), { env: process.env }); } catch {}
const sc = sessionCap({ configured: 60, profile: prof, holders: [], env: process.env, root: process.cwd(), heavyRoot: process.cwd(), landGrowGb: grow });
globalThis.EXTRA = { cap: sc.cap, why: sc.why, grow };`;
  await guard('3.41 (c4): STUDIO_RIG_LIVE: while a Play Mode land run still has 6 GB of its measured need to come, a builder verify that fits the raw headroom (14 GB free, 4 kept back) but not headroom minus that remainder waits (HEAVY_BUSY, the land run named); once the run ends it starts; the session cap counts the same 6 GB', async () => {
    playStudio();
    const jobs = [{ label: 'builder verify', kind: 'verify' }, { endRun: true }, { label: 'builder verify again', kind: 'verify' }];
    const p = probe(withExtra(takes(jobs, `${playRun}\n${sessionPre}`)), { ...ON, ...playMachine }); clearLocks();
    const [first, second] = p.got || [];
    return [first && !first.ok && first.code === 'HEAVY_BUSY' && /Play Mode/.test(first.msg) && /land/.test(first.msg) && second?.ok
      && p.extra?.grow === 6 && p.extra?.cap === 36 && /Play Mode/.test(p.extra?.why || ''),
    J(p)];
  });

  // ================= c5: engine.land carries the Play Mode stage's headroom =================
  // The stand-in land script: compile 1 s, then the Play Mode stage, during which "the supervisor" writes two samples.
  write('land-stand.mjs', `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync('land-ran.txt', 'ran');
Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1300);
const h = path.join(process.env.STUDIO_MAIN_ROOT, '.studio', 'machine-history.jsonl');
fs.appendFileSync(h, JSON.stringify({ at: new Date().toISOString(), ram: [23, 32] }) + '\\n');
fs.appendFileSync(h, JSON.stringify({ at: new Date().toISOString(), ram: [28.5, 32] }) + '\\n');
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ stages: [{ name: 'compile', status: 'pass', seconds: 1 }, { name: 'play', status: 'pass', seconds: 120 }] }));
`);
  const landStudio = () => { reset(); studio({ engines: { godot: { land: 'node land-stand.mjs' } }, machine: { sample: false } }); };
  const gateRun = (env) => { const r = run(dir, 'node harness/unity-gate.mjs --json --engine godot --branch b1', { ...base, STUDIO_PLAY_MODE: 'full', ...env }); const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop(); try { return JSON.parse(line); } catch { return { _raw: out(r).slice(-1500) }; } };
  const landEv = () => evs().filter((e) => e.type === 'engine.land').pop() || null;
  await guard('3.41 (c5): STUDIO_RIG_LIVE: the engine.land event of a Play Mode land run carries ram { startHeadroomGb, minHeadroomGb, samples } for the Play Mode stage, from the supervisor\'s samples in that stage (9 GB, then 3.5 GB) and the live read', async () => {
    landStudio();
    const r = gateRun({ ...ON, STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(14) });
    const e = landEv();
    const ram = e?.meta?.ram;
    return [r.status === 'pass' && ram && ram.startHeadroomGb === 9 && ram.minHeadroomGb === 3.5 && ram.samples === 2, J({ r, e })];
  });

  // ================= c-off: the switch off is exactly today =================
  await guard('3.41 (c-off): STUDIO_RIG_LIVE off: the scan alone decides (scan 20/live 3 admitted, scan 3/live 20 waits), no mem field on the slot record, the table sizes, one engine land on the 128 GB stand-in (a Unity one too, with two gate copies), a verify starts beside a Play Mode land run, and engine.land has no ram field', async () => {
    reset(); studio({});
    const job = [{ label: 'job', kind: 'heavy' }];
    const a = probe(takes(job), { STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(3) }); clearLocks();
    const b = probe(takes(job), { STUDIO_TEST_MACHINE: machine({ free: 3 }), STUDIO_TEST_LIVE_MEM: live(20) }); clearLocks();
    reset(); studio(twoGates()); ramStore({ godot: { 'land with-rules': [9, 9.5, 10] } });
    const c3 = probe(withExtra(takes(lands, parallelPre)), big); clearLocks();
    reset(); studio(unityGates(2)); ramStore({ unity: { 'land with-rules': [9, 9.5, 10] } });
    const c3u = probe(withExtra(takes(uLands, uPre)), big); clearLocks();
    playStudio();
    const c4 = probe(takes([{ label: 'builder verify', kind: 'verify' }], playRun), playMachine); clearLocks();
    landStudio();
    const g = gateRun({ STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(14) });
    const e = landEv();
    const ga = a.got?.[0]; const gb = b.got?.[0];
    return [ga?.ok && ga.rec && !('mem' in ga.rec) && ga.claim?.ramGb === 4 && !('ramSrc' in (ga.claim || {})) && gb && !gb.ok && gb.code === 'HEAVY_BUSY'
      && J((c3.got || []).map((x) => x.ok)) === '[true,false]' && c3.extra?.slots === 1
      && J((c3u.got || []).map((x) => x.ok)) === '[true,false]' && /max 1/.test(c3u.got?.[1]?.msg || '') && c3u.extra?.slots === 1
      && c4.got?.[0]?.ok
      && g.status === 'pass' && e && !('ram' in (e.meta || {})),
    J({ a, b, c3, c3u, c4, g, e })];
  });

  // ================= c-i1: waiting for RAM is never a pass, a skip or a done =================
  await guard('3.41 (c-i1): STUDIO_RIG_LIVE with a live read of 1 GB: the land run waits for RAM and is refused (exit 3), the land command never ran, its gate record and engine.land say refused/warn (never pass, skipped or blocked), no task is blamed; a heavy run that waits for RAM exits 3 NOT RUN and its command never ran', async () => {
    landStudio();
    const r = gateRun({ ...ON, STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(1) });
    const e = landEv();
    const gatesDir = path.join(dir, '.studio', 'gates');
    const recs = (() => { try { return fs.readdirSync(gatesDir).filter((f) => f.endsWith('.json') && !/stages/.test(f)).map((f) => JSON.parse(fs.readFileSync(path.join(gatesDir, f), 'utf8'))); } catch { return []; } })();
    const ranLand = fs.existsSync(path.join(dir, 'land-ran.txt'));
    write('heavy-job.mjs', "import fs from 'node:fs'; fs.writeFileSync('heavy-ran.txt', 'x');\n");
    const h = run(dir, 'node harness/heavy.mjs run --kind heavy --label "a check" -- node heavy-job.mjs', { ...base, ...ON, STUDIO_TEST_MACHINE: machine({ free: 20 }), STUDIO_TEST_LIVE_MEM: live(1) });
    const ranHeavy = fs.existsSync(path.join(dir, 'heavy-ran.txt'));
    const blamed = evs().filter((x) => x.status === 'blocked' || /^task\.train\./.test(x.type) || (x.type === 'job.done' && x.status === 'ok'));
    return [r.status === 'refused' && r.ok === false && r.code === 3 && !ranLand && recs.length > 0 && recs.every((x) => x.status === 'refused' && x.ok === false)
      && e?.status === 'warn' && e.meta?.status === 'refused' && !blamed.length
      && h.status === 3 && /NOT RUN/.test(out(h)) && !ranHeavy,
    J({ r, e, recs, ranLand, h: out(h).slice(-600), blamed })];
  });

  // ================= c-i2: never more at once than the switch-off path when memory is short =================
  await guard('3.41 (c-i2): STUDIO_RIG_LIVE never admits more 6 GB art bakes at once than the switch-off path on the same scan when memory is short: a grid of true (live) free 3..12 GB, a scan that is right or stale-high (30 GB), a probe that works or fails, and a peak record missing or above the table', async () => {
    reset(); studio({});
    const cells = [];
    for (const truth of [3, 8, 12]) for (const scan of [truth, 30]) for (const probeOk of [true, false]) for (const peaks of ['missing', 'higher']) cells.push({ truth, scan, probeOk, peaks });
    const code = `import fs from 'node:fs'; import path from 'node:path';
import { acquireHeavy } from ${u('harness/heavy.mjs')};
const root = process.cwd(); const out = [];
const m = (free) => JSON.stringify({ os: 'linux', cores: { logical: 16 }, ram: { totalGb: 32, freeGb: free, commitUsedGb: null, commitLimitGb: null }, gpus: [], disk: { freeGb: 500, totalGb: 1000 }, at: new Date(Date.now() - 60000).toISOString() });
const clear = () => { try { for (const f of fs.readdirSync(path.join(root, '.studio', 'locks'))) if (/^machine-heavy/.test(f)) fs.rmSync(path.join(root, '.studio', 'locks', f), { force: true }); } catch {} };
const count = (env) => { clear(); const held = []; for (let i = 0; i < 8; i += 1) { try { held.push(acquireHeavy(root, 'job ' + i, { kind: 'art-bake', env: { ...process.env, STUDIO_HEAVY_HELD: '', STUDIO_HEAVY_WAIT_MIN: '0.002', ...env }, log: () => {} })); } catch { break; } } for (const h of held) h.release(); return held.length; };
for (const c of ${JSON.stringify(cells)}) {
  const peaksF = path.join(root, '.studio', 'heavy-peaks.json');
  if (c.peaks === 'higher') fs.writeFileSync(peaksF, JSON.stringify({ 'art-bake': [7, 8, 9].map((gb) => ({ gb })) })); else fs.rmSync(peaksF, { force: true });
  const on = count({ STUDIO_RIG_LIVE: 'on', STUDIO_TEST_MACHINE: m(c.scan), STUDIO_TEST_LIVE_MEM: c.probeOk ? JSON.stringify({ freeGb: c.truth }) : 'fail' });
  const off = count({ STUDIO_RIG_LIVE: 'off', STUDIO_TEST_MACHINE: m(c.scan), STUDIO_TEST_LIVE_MEM: '' });
  out.push({ ...c, on, off });
}
console.log(JSON.stringify({ out }));`;
    const p = probe(code, { STUDIO_HEAVY_POLL_MS: '10' }); clearLocks();
    const bad = (p.out || []).filter((c) => c.on > c.off);
    // The grid must have bitten: with a stale-high scan and a working probe the live read admits fewer.
    const bit = (p.out || []).some((c) => c.scan === 30 && c.probeOk && c.on < c.off);
    return [(p.out || []).length === cells.length && !bad.length && bit, J({ bad, p })];
  });

  // ================= c-i3: never more land runs than gate copies =================
  await guard('3.41 (c-i3): STUDIO_RIG_LIVE: whatever the machine (16 to 1024 GB, 8 to 256 threads, any headroom), for a Godot-type and a Unity-type engine, the engine line and parallelNow never exceed the gate copies that exist (one gate: 1; two gates: at most 2), with one gate two land runs at once stay refused, and three Unity land runs on the 1024 GB stand-in admit no more than the copies', async () => {
    reset(); ramStore({ godot: { 'land with-rules': [1, 1, 1] }, unity: { 'land with-rules': [1, 1, 1] } });
    const res = [];
    for (const engine of ['godot', 'unity']) for (const gates of [1, 2]) {
      studio({ engines: { [engine]: { land: 'node x.mjs', ...(gates === 2 ? { gates: [{ land: 'node x.mjs', gateWorktree: 'gate2' }] } : {}) } } });
      const code = `import fs from 'node:fs'; import path from 'node:path';
import { engineSlotsAt } from ${u('harness/heavy.mjs')}; import { parallelNow } from ${u('harness/unity-train.mjs')};
const cfg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'studio', 'game.json'), 'utf8')).engines['${engine}']; const out = [];
for (const total of [16, 64, 256, 1024]) for (const cores of [8, 256]) {
  const env = { ...process.env, STUDIO_TEST_MACHINE: JSON.stringify({ os: 'linux', cores: { logical: cores }, ram: { totalGb: total, freeGb: total - 1 }, gpus: [], at: new Date().toISOString() }), STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: total - 1 }) };
  const pn = parallelNow(process.cwd(), '${engine}', cfg, env);
  out.push({ total, cores, line: engineSlotsAt(process.cwd(), env, { engine: '${engine}' }), slots: pn.admit?.slots, ok: pn.ok });
}
console.log(JSON.stringify({ out }));`;
      const p = probe(code, ON);
      const taken = engine === 'unity' ? probe(takes([1, 2, 3].map((i) => ({ label: `unity land ${i}`, kind: 'unity', engine: 'unity' }))), { ...ON, STUDIO_TEST_MACHINE: machine({ total: 1024, cores: 256, free: 1000 }), STUDIO_TEST_LIVE_MEM: live(1000) }) : null;
      clearLocks();
      res.push({ engine, gates, out: p.out || [], raw: p._raw || p._err, admitted: taken ? (taken.got || []).filter((g) => g.ok).length : null });
    }
    const fine = res.every((r) => r.out.length === 8 && r.out.every((x) => x.line >= 1 && x.line <= r.gates && x.slots <= r.gates && (r.gates === 2 || x.ok === false)) && (r.admitted === null || (r.admitted >= 1 && r.admitted <= r.gates)));
    const scaled = res.filter((r) => r.gates === 2).every((r) => r.out.some((x) => x.line === 2 && x.slots === 2)) && res.find((r) => r.engine === 'unity' && r.gates === 2)?.admitted === 2;
    return [fine && scaled, J(res)];
  });
}
