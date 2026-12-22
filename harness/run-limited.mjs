/**
 * Run a studio command with a time limit and end the WHOLE tree when the time is up (P-360). spawnSync's timeout ends
 * only the shell on Windows; the compiler or editor below it kept running.
 *   node harness/run-limited.mjs <ms> -- <command...>   exits with the command's code; 124 after the time limit
 *   runLimitedSync(command, { timeoutMs, sample, ...spawnSyncOptions })   a spawnSync that reports a time-out as spawnSync does
 * 2.96 (a): `sample` ({ file, meta, everyMs }, harness/run-cost.mjs runSample) samples the run's tree (run-sampler.mjs,
 * loaded only then). 3.10 (k): with `sample.hang` the output is counted and a hung run is ended (harness/hang.mjs); the
 * result then has `hung`. 3.31 (c): inside a train (STUDIO_TRAIN_CANCEL = "<cancel file>|<train id>") the wrapper looks for that
 * train's cancel file every 2 s and ends its own child's tree at once; the result then has `cancelled`. 3.40 (b): `watch`
 * (harness/land-watch.mjs) reads the run's test log on that tick; a hung test ends the tree the same way (`landHung`).
 * 3.70 (f): in a train its pids go in a record for `train cancel` (pidRecordFile). <ms> 0: no time limit. Built-ins only.
 */
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import os from 'node:os';
import { wholeMs } from './whole-ms.mjs'; import { startWaits } from './land-waits.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const RUN_LIMITED = fileURLToPath(import.meta.url);
const MARK = '[run-limited] ended after';
const HUNG = 125;
const CANCELLED = 122;
const CANCEL_TICK_MS = 2000;
const WATCHED = 123;
const WATCH_MARK = '[land-watch] ended a hung test:';

/** The wrapper's arguments: <ms> [--sample <json>] -- <command>. */
export const limitedArgs = (ms, command, sample = null, cancel = '', watch = null, waits = null) => [RUN_LIMITED, String(Math.max(0, Number(ms) || 0)), ...(sample?.file ? ['--sample', JSON.stringify(sample)] : []), ...(cancel ? ['--cancel', cancel] : []), ...(watch ? ['--watch', JSON.stringify(watch)] : []), ...(waits ? ['--waits', JSON.stringify(waits)] : []), '--', command];

/** 3.70 (f): the pid record of train `id`, beside its cancel file (<engine>-cancel.json -> <engine>-pids-<id>.jsonl). */
export const pidRecordFile = (cancelFile, id) => path.join(path.dirname(cancelFile),
  `${path.basename(cancelFile, '.json').replace(/-cancel$/, '')}-pids-${String(id).replace(/[^\w.-]+/g, '_')}.jsonl`);

/** Append one run's pids to the train's record (records older than 2 days go first). Never throws: the run goes on. */
function notePids(cancelAt, child, at, win) {
  try {
    const f = pidRecordFile(cancelAt[0], cancelAt[1]);
    if (!fs.existsSync(f)) {
      for (const n of fs.readdirSync(path.dirname(f)).filter((x) => /-pids-.*\.jsonl$/.test(x))) {
        const old = path.join(path.dirname(f), n);
        if (Date.now() - fs.statSync(old).mtimeMs > 2 * 86400000) fs.rmSync(old, { force: true });
      }
    }
    const wrapperStart = Math.round(Date.now() - process.uptime() * 1000);
    const rec = { pid: child.pid, start: at, group: win ? null : child.pid, wrapper: process.pid, wrapperStart };
    fs.appendFileSync(f, `${JSON.stringify(rec)}\n`);
  } catch { /* the cancel still has the train's own tree */ }
}

export function runLimitedSync(command, { timeoutMs, sample = null, watch = null, waits = null, ...options } = {}) {
  const cancel = process.env.STUDIO_TRAIN_CANCEL || '';
  if (!(Number(timeoutMs) > 0) && !sample?.file && !cancel && !watch && !waits) return spawnSync(command, { shell: true, ...options, windowsHide: true });
  const { shell, timeout, ...rest } = options;
  const r = spawnSync(process.execPath, limitedArgs(timeoutMs, command, sample, cancel, watch, waits), { ...rest, ...(Number(timeoutMs) > 0 ? { timeout: wholeMs((waits?.hardMs || timeoutMs) + 60000) } : {}), windowsHide: true });
  const hit = (r.status === 124 && (r.stderr == null || String(r.stderr).includes(MARK))) || r.error?.code === 'ETIMEDOUT';
  if (hit) Object.assign(r, { error: Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }), signal: 'SIGTERM', status: null });
  if (r.status === CANCELLED && cancel) r.cancelled = true;
  if (r.status === WATCHED && watch) { try { r.landHung = JSON.parse(String(r.stderr || '').split(WATCH_MARK).pop().split('\n')[0]); } catch { /* not ours */ } }
  if (r.status === HUNG && sample?.file) { const m = hungLine(sample.file); if (m) r.hung = m; }
  return r;
}

/** 3.10 (k): the samples file's end line says the run was ended as hung: { dump, by, why } or null. */
export function hungLine(file) {
  try {
    const t = fs.readFileSync(file, 'utf8').slice(-4096).match(/# end (\{.*\})\s*$/);
    const e = t ? JSON.parse(t[1]) : null;
    return e?.signal === 'hung' ? { dump: e.dump || '', by: e.by || '', why: e.why || '' } : null;
  } catch { return null; }
}

function run(argv) {
  const ms = Number(argv[0]);
  const sep = argv.indexOf('--');
  const command = argv.slice(sep + 1).join(' ');
  const win = process.platform === 'win32';
  let sample = null;
  try { const i = argv.indexOf('--sample'); if (i > 0 && i < sep) sample = JSON.parse(argv[i + 1]); } catch { sample = null; }
  // 3.10 (k): a watched run's output goes through this wrapper, counted, its tail kept for a dump.
  let cancelAt = null;
  try { const i = argv.indexOf('--cancel'); if (i > 0 && i < sep) cancelAt = String(argv[i + 1]).split('|'); } catch { cancelAt = null; }
  let lw = null;
  try { const i = argv.indexOf('--watch'); if (i > 0 && i < sep) lw = JSON.parse(argv[i + 1]); } catch { lw = null; }
  const wi = argv.indexOf('--waits'); const wt = wi > 0 && wi < sep ? JSON.parse(argv[wi + 1]) : null; // land-waits.mjs landWaitsFor
  const t0 = Date.now(); const watched = Boolean(wt || (sample?.file && Number(sample?.hang?.min) > 0));
  const spawnedAt = Date.now();
  const child = spawn(command, { shell: true, stdio: watched ? ['inherit', 'pipe', 'pipe'] : 'inherit', detached: !win, windowsHide: true });
  if (cancelAt?.length === 2 && child.pid) notePids(cancelAt, child, spawnedAt, win);
  let outB = 0; let tail = ''; const waiter = wt ? startWaits(wt, { t0, pid: child.pid }) : null;
  if (watched) for (const o of [process.stdout, process.stderr]) o.on('error', () => {});
  if (watched) for (const [from, to] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) from.on('data', (d) => { outB += d.length; waiter?.onText(d, to === process.stderr ? 'err' : 'out'); tail = (tail + d.toString('utf8')).slice(-65536); to.write(d); });
  const leave = (code) => { try { waiter?.end(); unwatch(); } catch { /* the daemon drops a gone run's record */ } if (!watched) process.exit(code); setTimeout(() => process.exit(code), 3000); process.stdout.write('', () => process.stderr.write('', () => process.exit(code))); };
  // 2.96 (a): a sampler that cannot load or start leaves the run as it was; one that loads after the run ended never starts.
  let sampler = null; let ended = false;
  const due = (end) => () => { const w = waiter?.more() || 0; if (w) timer = setTimeout(due(end), w); else end(); };
  const endSample = (code, signal, more = {}) => { ended = true; try { sampler?.stop({ code, signal, ...more }); } catch { /* the run's result stands */ } sampler = null; };
  // Ends the command's whole tree, then calls `then`. POSIX: the process group, SIGTERM then SIGKILL after 3 s.
  let ending = false;
  let unwatch = () => {};
  const stop = (then, end = { signal: 'ended' }) => {
    ending = true;
    endSample(null, end.signal, end.more);
    if (win) { spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' }); then(); return; }
    try { process.kill(-child.pid, 'SIGTERM'); } catch { /* already gone */ }
    setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } then(); }, 3000);
  };
  let timer = ms > 0 ? setTimeout(due(() => stop(() => { console.error(`${MARK} ${Math.round(ms / 600) / 100} min: the time limit`); leave(124); })), ms) : null;
  // 3.10 (k): the hang watch rides on the sampler's rows; a hung run is ended by the same stop as a time-out.
  const hungStop = (h) => { if (ending) return; clearTimeout(timer); stop(() => { console.error(`[run-limited] ended a hung run: ${h.why}; dump ${h.dump || 'none'}`); leave(HUNG); }, { signal: 'hung', more: h }); };
  // 3.31 (c): the train's cancel file names the train: end this run's tree (taskkill /T /F of its own child on Windows: no list).
  const askedCancel = () => { try { const j = JSON.parse(fs.readFileSync(cancelAt[0], 'utf8').replace(/^\uFEFF/, '')); return [j?.train, j?.id, j?.trainId].map(String).includes(cancelAt[1]); } catch { return false; } };
  // 3.40 (b): the land watch looks on the same tick (every lw.everySec); a hit ends the tree by the same stop. It never cancels the train.
  let look = null; let nextLook = 0;
  const lookMs = lw ? Math.max(100, Number(lw.everySec) * 1000 || 30000) : 0;
  if (lw) import('./land-watch.mjs').then((m) => { look = m.startLook(lw, t0); }).catch(() => {});
  // W5: the run is also recorded for the daemon (harness/daemon-watchers.mjs), which ends it if this wrapper dies.
  if (lw && child.pid) {
    import('./daemon-watchers.mjs').then((m) => {
      if (!ending && !fin) unwatch = m.watchLandRun({ lw, pid: child.pid, ms: wt?.hardMs || ms, t0, cancel: cancelAt });
    }).catch(() => {});
  }
  if (cancelAt?.length === 2 || lw) {
    const tick = setInterval(() => {
      if (ending || fin) return;
      if (cancelAt?.length === 2 && askedCancel()) { clearInterval(tick); clearTimeout(timer); stop(() => { console.error('[run-limited] ended: the train was cancelled'); leave(CANCELLED); }, { signal: 'cancelled' }); return; }
      if (!look || Date.now() < nextLook) return;
      nextLook = Date.now() + lookMs;
      let hit = null; try { hit = look.look(Date.now()); } catch { /* a log being rewritten: the next look */ }
      if (hit) { clearInterval(tick); clearTimeout(timer); stop(() => { console.error(`${WATCH_MARK}${JSON.stringify(hit)}`); leave(WATCHED); }, { signal: 'hung-test' }); }
    }, lw ? Math.min(CANCEL_TICK_MS, lookMs) : CANCEL_TICK_MS);
  }
  if (sample?.file && child.pid) {
    Promise.all([import('./run-sampler.mjs'), import('./hang.mjs').catch(() => null)]).then(([m, hm]) => {
      if (ended) return;
      const meta = { ...(sample.meta || {}), engine: sample.meta?.engine, everyMs: Number(sample.everyMs) || 10000 };
      let watch = null;
      sampler = m.startSampler({ file: sample.file, meta: sample.meta || {}, rootPid: child.pid, everyMs: meta.everyMs, helper: sample.helper || null, outBytes: watched ? () => outB : null, onRow: (row) => watch?.onRow(row) });
      try { if (hm) watch = hm.startWatch({ file: sample.file, meta: { ...meta, ...firstLine(sample.file) }, hang: watched ? sample.hang : null, command, tail: () => tail, end: hungStop }); } catch { watch = null; }
    }).catch(() => {});
  }
  for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { clearTimeout(timer); stop(() => leave(128 + os.constants.signals[sig])); });
  child.on('error', (e) => { endSample(127, null); console.error(`[run-limited] could not run the command: ${e.code || e.message}`); leave(127); });
  let fin = false;
  const done = (code, signal) => { if (ending || fin) return; fin = true; clearTimeout(timer); endSample(code, signal); leave(code ?? 128 + (os.constants.signals[signal] || 1)); };
  // A watched run ends when its output is closed; a grandchild that keeps the pipes open gets 2 s.
  if (watched) { child.on('close', done); child.on('exit', (c, sg) => setTimeout(() => done(c, sg), 2000)); } else child.on('exit', done);
}

/** The samples file's first line (its meta), or {}. */
function firstLine(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').split('\n')[0].slice(2)); } catch { return {}; }
}

if (process.argv[1] && path.resolve(process.argv[1]) === RUN_LIMITED) run(process.argv.slice(2));
