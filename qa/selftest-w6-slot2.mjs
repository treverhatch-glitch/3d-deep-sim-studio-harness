// Self-test for pipeline slot 2 (unit w6-slot2): canAdmitSlot2 (machine-headroom.mjs) and the controller (harness/slot2.mjs).
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const sleep = (ms) => new Promise((r) => { setTimeout(r, ms); });
const MIN = 60000;

export async function selftest({ dir, report, tmpRoot }) {
  const H = await import(pathToFileURL(path.join(dir, 'harness', 'machine-headroom.mjs')).href);
  const S = await import(pathToFileURL(path.join(dir, 'harness', 'slot2.mjs')).href);
  const SP = await import(pathToFileURL(path.join(dir, 'harness', 'stats', 'spool.mjs')).href);
  const engine = 'eng';
  const newRoot = (name, pipeline = {}) => {
    const r = path.join(tmpRoot, name);
    fs.mkdirSync(path.join(r, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(r, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ pipeline }));
    return r;
  };
  const setState = (r, st) => fs.writeFileSync(path.join(r, '.studio', 'engine', `${engine}-slot2.json`), JSON.stringify(st));
  const spoolRows = (r) => { try { return fs.readFileSync(path.join(SP.spoolDir(r), 'spool-slot2.jsonl'), 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const hr = (gb, extra = {}) => ({ commitHeadroomGb: gb, availRamGb: 30, gpuFreeGb: null, missing: [], ...extra });
  const t0 = 1700000000000;

  // A stand-in child: appends a line to a counter file every 100 ms.
  const counterJs = path.join(tmpRoot, 'counter.mjs');
  fs.writeFileSync(counterJs, "import fs from 'node:fs';\nsetInterval(() => fs.appendFileSync(process.argv[2], 'x\\n'), 100);\n");
  const markJs = path.join(tmpRoot, 'mark.mjs');
  fs.writeFileSync(markJs, "import fs from 'node:fs';\nfs.appendFileSync(process.argv[2], `${process.argv[3]} ${process.argv[4]}\\n`);\n");
  const count = (f) => { try { return fs.readFileSync(f, 'utf8').length; } catch { return 0; } };
  const children = [];
  const startChild = (name) => {
    const f = path.join(tmpRoot, `${name}.txt`);
    const c = spawn(process.execPath, [counterJs, f], { stdio: 'ignore', windowsHide: true });
    children.push(c);
    return { c, f };
  };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const cmdCfg = (marker) => ({ suspendCmd: [process.execPath, markJs, marker, 'suspend', '{pid}'], resumeCmd: [process.execPath, markJs, marker, 'resume', '{pid}'] });

  try {
    // W6-3: admitted at 20 GB, suspended at 5 GB (not killed), not resumed after under 2 min at 12 GB, resumed after 2 min.
    {
      const win = process.platform === 'win32';
      const marker = path.join(tmpRoot, 'w63-marker.txt');
      const r = newRoot('w63', win ? cmdCfg(marker) : {});
      const { c, f } = startChild('w63');
      await sleep(300);
      setState(r, { pid: c.pid, tasks: ['A'] });
      const logs = [];
      let ended = 0;
      const tick = (at, gb) => S.slot2Tick({ root: r, engine, now: t0 + at, deps: { headroom: hr(gb), peak: null, log: (m) => logs.push(m), end: async () => { ended++; } } });
      const a1 = await tick(0, 20);
      report('W6-3: commit free 20 GB: slot 2 is admitted', a1.action === 'started', JSON.stringify(a1));
      const a2 = await tick(MIN, 5);
      const c1 = count(f); await sleep(500); const c2 = count(f);
      report('W6-3: commit free 5 GB: slot 2 is suspended, not killed', a2.action === 'suspended' && alive(c.pid) && ended === 0, JSON.stringify(a2));
      if (!win) report('W6-3: suspended, the child\'s counter stops', c1 === c2 && c1 > 0, `${c1} -> ${c2}`);
      else report('W6-3: on Windows the configured suspendCmd ran with the pid (the real suspension is not exercised on Windows)', fs.readFileSync(marker, 'utf8').includes(`suspend ${c.pid}`), '');
      const a3 = await tick(2 * MIN, 5);
      const a4 = await tick(3 * MIN, 12);
      const a5 = await tick(4 * MIN + 59000, 12);
      const c3 = count(f); await sleep(300); const c4 = count(f);
      report('W6-3: 12 GB for under 2 minutes: still not resumed', a3.action === 'waiting' && a4.action === 'waiting' && a5.action === 'waiting' && (win || c3 === c4), `${a3.action} ${a4.action} ${a5.action} ${c3}->${c4}`);
      const a6 = await tick(5 * MIN, 12);
      const c5 = count(f); await sleep(500); const c6 = count(f);
      report('W6-3: 12 GB held for 2 minutes: resumed', a6.action === 'resumed', JSON.stringify(a6));
      if (!win) report('W6-3: resumed, the child\'s counter goes on', c6 > c5, `${c5} -> ${c6}`);
      else report('W6-3: on Windows the configured resumeCmd ran with the pid', fs.readFileSync(marker, 'utf8').includes(`resume ${c.pid}`), '');
      report('W6-3: the suspension was one log line and one slot2 row', logs.filter((l) => /suspended/.test(l)).length === 1 && spoolRows(r).filter((x) => x.action === 'suspended').length === 1, logs.join('\n'));
      // Suspended past suspendMaxMin: ended, its work left to the next train.
      await tick(6 * MIN, 5);
      const a7 = await tick(6 * MIN + 20 * MIN, 5);
      report('W6-3: suspended for suspendMaxMin: ended and logged', a7.action === 'ended' && ended === 1 && logs.some((l) => /left to the next train/.test(l)), JSON.stringify(a7));
    }

    // W6-3: the Windows path with stand-in commands (any system): both commands run with the child's pid.
    {
      const marker = path.join(tmpRoot, 'win-marker.txt');
      const r = newRoot('wincmd', cmdCfg(marker));
      const sig = [];
      setState(r, { pid: 4242, tasks: ['A'], started: true });
      const deps = (gb) => ({ headroom: hr(gb), peak: null, alive: () => true, platform: 'win32', signal: (p, s) => sig.push(s), log: () => {}, end: async () => {} });
      const s1 = await S.slot2Tick({ root: r, engine, now: t0, deps: deps(5) });
      await S.slot2Tick({ root: r, engine, now: t0 + MIN, deps: deps(12) });
      const s2 = await S.slot2Tick({ root: r, engine, now: t0 + 3 * MIN, deps: deps(12) });
      const m = fs.readFileSync(marker, 'utf8');
      report('W6-3: Windows: suspendCmd and resumeCmd stand-ins ran with "{pid}" replaced (no real suspension exercised)', s1.action === 'suspended' && s2.action === 'resumed' && m.includes('suspend 4242') && m.includes('resume 4242') && !sig.length, m);
      const r2 = newRoot('wincmd-none');
      setState(r2, { pid: 4243, tasks: ['A'], started: true });
      const logs = [];
      let ended = 0;
      const d2 = { headroom: hr(5), peak: null, alive: () => true, platform: 'win32', log: (l) => logs.push(l), end: async () => { ended++; } };
      const e1 = await S.slot2Tick({ root: r2, engine, now: t0, deps: d2 });
      report('W6-3: Windows with no suspendCmd: slot 2 is ended instead, and says so once', e1.action === 'ended' && ended === 1 && logs.filter((l) => /no pipeline\.suspendCmd/.test(l)).length === 1, logs.join('\n'));
    }

    // Admission table (canAdmitSlot2).
    const floors = S.pipelineCfg(tmpRoot, {});
    const low = H.canAdmitSlot2({ headroom: hr(10), p95PeakGb: 6, now: t0, floors });
    report('W6-slot2: commit free under floor + p95: refused with the figures in why', !low.admit && /10 GB/.test(low.why) && /8 GB/.test(low.why) && /6 GB/.test(low.why), low.why);
    const cpu = H.canAdmitSlot2({ headroom: hr(20, { gpuFreeGb: 3 }), p95PeakGb: 4, now: t0, floors });
    const gpu = H.canAdmitSlot2({ headroom: hr(20, { gpuFreeGb: 3 }), p95PeakGb: 4, gpu: true, now: t0, floors });
    report('W6-slot2: VRAM short: the CPU slot is admitted, a second GPU editor is refused', cpu.admit && !gpu.admit && /VRAM 3 GB/.test(gpu.why), `${cpu.why} | ${gpu.why}`);
    const gl = H.canAdmitSlot2({ headroom: hr(20, { gpuFreeGb: 20 }), p95PeakGb: 4, gpu: true, gpuLocked: true, now: t0, floors });
    const gok = H.canAdmitSlot2({ headroom: hr(20, { gpuFreeGb: 20 }), p95PeakGb: 4, gpu: true, gpuLocked: false, now: t0, floors });
    report('W6-slot2: GPU lock held: the GPU editor is refused (free: admitted)', !gl.admit && /GPU lock/.test(gl.why) && gok.admit, gl.why);
    const def = H.canAdmitSlot2({ headroom: hr(20), p95PeakGb: null, now: t0, floors });
    const meas = H.canAdmitSlot2({ headroom: hr(20), p95PeakGb: 3, now: t0, floors });
    report('W6-slot2: no logbook rows: the default peak is used and the result says "default"', def.figures.peakSource === 'default' && def.figures.peakGb === 6 && /default/.test(def.why) && meas.figures.peakSource === 'logbook', def.why);
    let st = H.canAdmitSlot2({ headroom: hr(5), now: t0, floors }).state;
    const h1 = H.canAdmitSlot2({ headroom: hr(20), now: t0 + MIN, floors, state: st }); st = h1.state;
    const h2 = H.canAdmitSlot2({ headroom: hr(20), now: t0 + 2 * MIN + 59000, floors, state: st }); st = h2.state;
    const h3 = H.canAdmitSlot2({ headroom: hr(20), now: t0 + 3 * MIN, floors, state: st });
    const br = H.canAdmitSlot2({ headroom: hr(5), now: t0 + 2 * MIN, floors, state: h1.state });
    const h4 = H.canAdmitSlot2({ headroom: hr(20), now: t0 + 3 * MIN, floors, state: br.state });
    report('W6-slot2: hysteresis: after a refusal, admitted only after 2 minutes held without a break', !h1.admit && !h2.admit && h3.admit && !h4.admit, `${h1.why} | ${h3.why} | ${h4.why}`);
    const miss = H.canAdmitSlot2({ headroom: { commitHeadroomGb: null, availRamGb: 20 }, now: t0, floors });
    report('W6-slot2: commit charge unknown: available RAM is the basis and why says so', miss.admit && /commit charge unknown/.test(miss.why), miss.why);

    // pipeline.slot2 false: never admitted, nothing suspended.
    {
      const r = newRoot('off', { slot2: false });
      setState(r, { pid: 4244, tasks: ['A'], started: true });
      const sig = [];
      const st0 = await S.slot2Start({ root: r, engine, deps: { headroom: hr(40), peak: null, log: () => {} } });
      const tk = await S.slot2Tick({ root: r, engine, now: t0, deps: { headroom: hr(1), peak: null, alive: () => true, signal: (p, s) => sig.push(s), log: () => {} } });
      report('W6-slot2: pipeline.slot2 false: never admitted and nothing suspended', !st0.started && st0.off && tk.action === 'off' && !sig.length && S.slot2Begin({ root: r, engine, pid: 4244 }) === null, JSON.stringify({ st0, tk }));
    }

    // Every refusal: one log line and one row in the slot2 spool.
    {
      const r = newRoot('rows');
      const logs = [];
      const deps = (gb) => ({ headroom: hr(gb), peak: null, log: (l) => logs.push(l) });
      const x1 = await S.slot2Admit({ root: r, engine, now: t0, deps: deps(5) });
      const x2 = await S.slot2Admit({ root: r, engine, now: t0 + MIN, deps: deps(20) });
      const x3 = await S.slot2Admit({ root: r, engine, now: t0 + 3 * MIN, deps: deps(20) });
      const rows = spoolRows(r);
      report('W6-slot2: every refusal wrote one log line and one slot2 row with its figures', !x1.admit && !x2.admit && x3.admit && rows.length === 2 && logs.length === 2 && rows[0].commit_free_gb === 5 && rows[0].p95_peak_gb === 6 && rows.every((x) => x.action === 'refused'), JSON.stringify(rows));
      const wt = path.join(r, 'wt');
      fs.mkdirSync(path.join(r, 'Lib', 'shared'), { recursive: true });
      fs.mkdirSync(wt, { recursive: true });
      fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ pipeline: {}, worktreeCache: { sharedPaths: ['Lib/shared'] } }));
      const s = await S.slot2Start({ root: r, engine, worktree: wt, batch: ['A'], now: t0 + 4 * MIN, deps: deps(20) });
      let linked = false;
      try { linked = fs.lstatSync(path.join(wt, 'Lib', 'shared')).isSymbolicLink(); } catch { linked = false; }
      report('W6-slot2: slot2Start seeds the work copy\'s shared caches, then admits', s.started && linked && s.peakSource === 'default', JSON.stringify(s));
    }

    // The p95 peak from the logbook: the commit rise during past runs of the stage.
    {
      const iso = (ms) => new Date(t0 + ms).toISOString();
      const stages = [1, 2, 3].map((k) => ({ stage: 'rules check', ts: iso(k * 10 * MIN + 5 * MIN), seconds: 300 }));
      const res = [];
      for (const k of [1, 2, 3]) { res.push({ ts: iso(k * 10 * MIN), commit_used_gb: 20 }); res.push({ ts: iso(k * 10 * MIN + 3 * MIN), commit_used_gb: 20 + k }); }
      const store = { rows: (t) => (t === 'train_stages' ? stages : t === 'resources' ? res : []) };
      const empty = { rows: () => [] };
      report('W6-slot2: the logbook p95 is the commit rise during the stage\'s runs; none: null', S.stagePeakGb(store) === 3 && S.stagePeakGb(empty) === null, String(S.stagePeakGb(store)));
    }
  } finally {
    for (const c of children) { try { process.kill(c.pid, 'SIGCONT'); } catch { /* gone */ } try { c.kill('SIGKILL'); } catch { /* gone */ } }
  }
}
