/**
 * harness/hang.mjs — 3.10 (k): a hung engine run is noticed and ended without a person. A run the harness starts for an
 * engine (a rules shard or command, the compile, an afterLand step; the land run only when engines.<x>.hang.land is set)
 * is HUNG when, for hang.min minutes in a row, its whole process tree used under hang.cpuPct of one core, its output did
 * not grow and no process started or ended in it. The run's own sampler (run-sampler.mjs, in run-limited.mjs's wrapper)
 * carries the watch: a dump first (.studio/engine/<x>-hangs/), then the tree is ended as a timeout ends it, and the
 * caller runs the step once more (retryHung). A second hang is an infrastructure error: "not run", nobody blamed.
 *   npm run engine -- runs                                                  what the harness runs now
 *   npm run engine -- kill-hung --run <id> | --shard <name> --by <name> [--why "..."] [--force]
 * 3.20 (g): each shard of a split is its own run with its own tree, output and idle clock; one that hangs is ended and
 * run once more by itself while its siblings go on, and engine.hang names it (meta.shard).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson } from './fsafe.mjs';
import { emitEvent } from './event.mjs';
import { listProcesses, liveAs, processArgs, psEnv } from './proc-identity.mjs';
import { flagOf, sleepSync } from './helpers.mjs';
import { queueNotice } from './comm-notice.mjs';
import { hungLine } from './run-limited.mjs';

const SELF = fileURLToPath(import.meta.url);
const WATCHED = /^(rules\b|compile$|after-land\b|land\b)/;
const r1 = (x) => Math.round(x * 10) / 10;
const minText = (ms) => `${r1(ms / 60000)} min`;
const stamp = () => new Date().toISOString().replace(/[:.]/g, '-');

/** engines.<x>.hang with defaults: { min: 15, land: 0, cpuPct: 1, retry: 1 }; min (or land) 0 turns the watch off. */
export function hangCfg(root, engine) {
  const h = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.hang;
  const c = h && typeof h === 'object' ? h : {};
  const n = (v, d, lo, hi) => (v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v)) ? Math.min(hi, Math.max(lo, Number(v))) : d);
  return { min: n(c.min, 15, 0, 1440), land: n(c.land, 0, 0, 1440), cpuPct: n(c.cpuPct, 1, 0, 100), retry: Math.round(n(c.retry, 1, 0, 1)) };
}

/** The watch of one kind of run (run-cost.mjs kinds): { min, cpuPct } or null (off, or a kind not watched). */
export function hangOf(root, engine, kind) {
  const c = hangCfg(root, engine);
  const k = String(kind || '');
  const min = /^land\b/.test(k) ? c.land : WATCHED.test(k) ? c.min : 0;
  return min > 0 ? { min, cpuPct: c.cpuPct } : null;
}

/**
 * How long a run has been idle at its newest sample, in ms: samples in a row (no gap over 3 intervals) with a known tree
 * CPU under cpuPct of one core, the same output bytes and the same number of processes. Unknown output or CPU: 0.
 */
export function idleMs(rows, { cores = 1, cpuPct = 1, everyMs = 10000 } = {}) {
  const last = rows[rows.length - 1];
  const quiet = (r) => Number.isFinite(r?.treeCpuPct) && r.treeCpuPct * cores < cpuPct && Number.isFinite(r.outB) && r.procs > 0;
  if (!quiet(last)) return 0;
  let first = last;
  for (let j = rows.length - 2; j >= 0; j -= 1) {
    const r = rows[j];
    if (!quiet(r) || r.outB !== last.outB || r.procs !== last.procs || first.t - r.t > 3 * everyMs) break;
    first = r;
  }
  return last.t - first.t;
}

/** Each process of the tree: { pid, ppid, name, start, cpuSec, memMb }. Linux reads /proc; Windows one WMI query. */
function treeOf(rootPid, rootId) {
  let procs = [];
  try { procs = listProcesses(); } catch { return []; }
  const kids = new Map();
  for (const p of procs) { if (!kids.has(p.ppid)) kids.set(p.ppid, []); kids.get(p.ppid).push(p); }
  const root = procs.find((p) => p.pid === Number(rootPid) && (!rootId?.proc || !p.proc || p.proc === rootId.proc));
  const tree = []; const todo = root ? [root] : [];
  while (todo.length) { const p = todo.shift(); if (tree.includes(p)) continue; tree.push(p); todo.push(...(kids.get(p.pid) || []).filter((c) => !c.start || !p.start || c.start >= p.start - 3000)); }
  const more = new Map();
  if (process.platform === 'linux') {
    for (const p of tree) {
      try { const st = fs.readFileSync(`/proc/${p.pid}/stat`, 'utf8'); const f = st.slice(st.lastIndexOf(')') + 2).split(' '); const rss = fs.readFileSync(`/proc/${p.pid}/status`, 'utf8').match(/^VmRSS:\s+(\d+)/m); more.set(p.pid, { cpuSec: r1((Number(f[11]) + Number(f[12])) / 100), memMb: rss ? Math.round(Number(rss[1]) / 1024) : null }); } catch { /* it ended */ }
    }
  } else if (process.platform === 'win32' && tree.length) {
    const script = `Get-CimInstance Win32_Process -Filter '${tree.map((p) => `ProcessId=${p.pid}`).join(' or ')}' | ForEach-Object { '{0}|{1}|{2}' -f $_.ProcessId, $_.WorkingSetSize, ([double]$_.KernelModeTime + [double]$_.UserModeTime) }`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { env: psEnv(), encoding: 'utf8', timeout: 30000, windowsHide: true });
    for (const l of String(r.stdout || '').split(/\r?\n/)) { const m = l.match(/^(\d+)\|(\d*)\|([\d.]*)$/); if (m) more.set(Number(m[1]), { memMb: m[2] ? Math.round(Number(m[2]) / 1048576) : null, cpuSec: m[3] ? r1(Number(m[3]) / 1e7) : null }); }
  }
  return tree.map((p) => ({ pid: p.pid, ppid: p.ppid, name: p.cmd || '?', start: p.start ? new Date(p.start).toISOString() : '?', ...(more.get(p.pid) || {}) }));
}

/** Write the dump of a run about to be ended; its path, or '' (never throws). Keeps the newest 40 dumps. */
export function writeDump({ file, meta, command = '', rows = [], tail = '', why = '', by = '' }) {
  try {
    const dir = path.join(path.dirname(path.dirname(file)), `${meta.engine || 'engine'}-hangs`);
    fs.mkdirSync(dir, { recursive: true });
    const id = path.basename(file, '.csv');
    const out = path.join(dir, `${stamp()}-${id}.txt`);
    const cores = Number(meta.cores) || 1;
    const lines = [
      `Hung run ${id} (${meta.label || meta.kind || '?'}), ended by ${by || 'the watch'} at ${new Date().toISOString()}`,
      `Why: ${why}`,
      `Command: ${String(command).slice(0, 600)}`,
      `Wrapper pid ${meta.pid}; the run's root pid ${meta.root}, started ${meta.rootId?.start ? new Date(meta.rootId.start).toISOString() : '?'}`,
      '', 'Process tree (pid, parent, name, CPU seconds, memory MB, started):',
      ...treeOf(meta.root, meta.rootId).map((p) => `  ${p.pid}  ${p.ppid}  ${p.name}  ${p.cpuSec ?? '?'}  ${p.memMb ?? '?'}  ${p.start}`),
      '', `Last samples (time, tree CPU % of one core, tree GB, processes, output bytes), every ${Number(meta.everyMs) / 1000} s:`,
      ...rows.slice(-20).map((r) => `  ${new Date(r.t).toISOString()}  ${Number.isFinite(r.treeCpuPct) ? r1(r.treeCpuPct * cores) : '?'}  ${Number.isFinite(r.treeGb) ? Math.round(r.treeGb * 100) / 100 : '?'}  ${r.procs ?? '?'}  ${Number.isFinite(r.outB) ? r.outB : '?'}`),
      '', 'Last 40 output lines:',
      ...String(tail).replace(/\r\n?/g, '\n').trimEnd().split('\n').slice(-40).map((l) => `  ${l.slice(0, 400)}`),
    ];
    fs.writeFileSync(out, `${lines.join('\n')}\n`);
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.txt')).sort().slice(0, -40)) fs.rmSync(path.join(dir, f), { force: true });
    return out;
  } catch { return ''; }
}

/**
 * The wrapper's watch (run-limited.mjs): fed every sample row. Ends the run (end({ dump, by, why })) when it has been idle
 * for hang.min, or when `npm run engine -- kill-hung` asks (<file>.kill) and it is idle for the asked time or forced.
 */
export function startWatch({ file, meta, hang, command, tail, end }) {
  const rows = [];
  const keep = hang ? Math.ceil((hang.min * 60000) / Math.max(200, Number(meta.everyMs) || 10000)) + 8 : 60;
  const opts = { cores: Number(meta.cores) || 1, cpuPct: hang?.cpuPct ?? 1, everyMs: Number(meta.everyMs) || 10000 };
  let done = false;
  const finish = (by, why) => { done = true; end({ dump: writeDump({ file, meta, command, rows, tail: tail(), why, by }), by, why }); };
  return {
    onRow(row) {
      if (done) return;
      rows.push(row); if (rows.length > keep) rows.shift();
      const idle = hang ? idleMs(rows, opts) : 0;
      const ask = readJson(`${file}.kill`, null);
      if (ask) {
        try { fs.rmSync(`${file}.kill`, { force: true }); } catch { /* read once */ }
        if (ask.force || (hang && idle >= Number(ask.needMs))) { finish(`${ask.by} (kill-hung${ask.force ? ' --force' : ''})`, `${ask.force ? 'forced' : `idle for ${minText(idle)}`}: ${ask.why || 'no reason given'}`); return; }
        try { fs.writeFileSync(`${file}.kill-answer`, JSON.stringify({ ok: false, why: hang ? `it is not idle now (idle ${minText(idle)}, ${minText(Number(ask.needMs))} asked)` : 'its output is not watched' })); } catch { /* the asker times out */ }
      }
      if (hang && idle >= hang.min * 60000) finish('the hang watch', `no CPU (under ${hang.cpuPct}% of one core), no new output and no process started or ended for ${minText(idle)} (engines.${meta.engine}.hang)`);
    },
  };
}

const hangsFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-hangs`, 'hangs.jsonl');
const rel = (root, f) => (f ? path.relative(root, f).split(path.sep).join('/') : 'none');

/** One hang of a step: one engine.hang event and a record; the last one (no retry left) also one notice. Never throws. */
export function noteHang({ root, engine, step, shard = '', train = '', hung, attempt = 1, last = false, log = () => {} }) {
  const msg = last
    ? `${engine} ${step}${train ? ` (train ${train})` : ''} hung ${attempt > 1 ? 'again' : ''}: ${hung.why}. Ended; not run: an infrastructure error, nobody is blamed and the lanes keep their place. Dump: ${rel(root, hung.dump)}`
    : `${engine} ${step}${train ? ` (train ${train})` : ''} hung: ${hung.why}. Ended and run once more. Dump: ${rel(root, hung.dump)}`;
  log(`[hang] ${msg}`);
  try {
    fs.mkdirSync(path.dirname(hangsFile(root, engine)), { recursive: true });
    fs.appendFileSync(hangsFile(root, engine), `${JSON.stringify({ at: new Date().toISOString(), engine, step, train, attempt, result: last ? 'not-run' : 'retried', by: hung.by, dump: rel(root, hung.dump) })}\n`);
  } catch { /* the event is the record */ }
  try { emitEvent({ type: 'engine.hang', agent: `${engine}-train`, track: `engine:${engine}`, status: 'warn', msg: msg.slice(0, 600), meta: { engine, step, ...(shard ? { shard } : {}), train, attempt, result: last ? 'not-run' : 'retried', by: hung.by, dump: rel(root, hung.dump) } }); } catch { /* said in the log */ }
  if (last) { try { queueNotice({ key: `hang:${engine}:${train}:${step}`, text: msg, root }); } catch { /* the event stands */ } }
}

/**
 * Run `once` (a runLimitedSync call); while it comes back hung and a retry is left (hang.retry, 1), note it and run it
 * once more. The result; hungOut (the line to say) when the last try hung: the caller ends the step "not run".
 */
export function retryHung(once, { root, engine, step, shard = '', train = '', log = () => {} }) {
  const cfg = hangCfg(root, engine);
  let r = once();
  for (let a = 1; r?.hung; a += 1) {
    const last = a > cfg.retry;
    noteHang({ root, engine, step, shard, train, hung: r.hung, attempt: a, last, log });
    if (last) return Object.assign(r, { hungOut: `${step} hung${a > 1 ? ' twice' : ''} (${r.hung.why})` });
    r = once();
  }
  return r;
}

/** The lines for train status and rules show: the hangs of the last 24 hours, newest first (at most 4). */
export function hangLines(root, engine, now = Date.now()) {
  let recs = [];
  try { recs = fs.readFileSync(hangsFile(root, engine), 'utf8').trim().split('\n').slice(-40).map((l) => JSON.parse(l)); } catch { return []; }
  return recs.filter((x) => now - Date.parse(x.at) < 24 * 3600000).reverse().slice(0, 4)
    .map((x) => `${x.step}${x.train ? ` (train ${x.train})` : ''} at ${String(x.at).slice(11, 16)}: ${x.result === 'retried' ? 'hung, ended and retried' : 'hung again, ended: not run (an infrastructure error, nobody blamed)'}; dump ${x.dump}`);
}

// ---- the verbs ----------------------------------------------------------------------------------------------------

const sampleFiles = (root) => {
  const base = path.join(root, '.studio', 'engine');
  const out = [];
  try { for (const d of fs.readdirSync(base)) if (d.endsWith('-samples')) for (const f of fs.readdirSync(path.join(base, d))) if (f.endsWith('.csv')) out.push(path.join(base, d, f)); } catch { /* none */ }
  return out;
};

/** What the harness runs now for an engine: [{ id, run, idle, needMs, watched, line }]. */
export async function runsNow(root, now = Date.now()) {
  const cost = await import('./run-cost.mjs');
  return cost.liveRuns(root, now).map((x) => {
    const run = cost.readRun(sampleFiles(root).find((f) => path.basename(f, '.csv') === x.id));
    const h = run?.meta?.hang || null;
    const idle = run ? idleMs(run.rows, { cores: Number(run.meta.cores) || 1, cpuPct: h?.cpuPct ?? 1, everyMs: x.everyMs }) : 0;
    const cpu = x.cpuPct === null ? '?' : r1(x.cpuPct * (Number(run?.meta?.cores) || 1));
    return { ...x, run, idle, watched: Boolean(h), line: `${x.id}  ${x.label}: running ${minText(now - x.at)}, CPU ${cpu}% of one core, ${h ? `idle ${minText(idle)} (ended at ${h.min} min idle)` : 'output not watched (hang watch off for this kind)'}` };
  });
}

/**
 * kill-hung: end a run the harness started (its samples file, wrapper and root proven by pid AND start time) when the
 * hang test agrees it is idle for a third of its step's minutes, or with --force by the owner or a stand-in (train
 * cancel's test). The wrapper ends it (dump, the timeout's kill, the step retried once). { ok, code, lines }.
 */
export async function killHung(root, { run = '', shard = '', by = '', why = '', force = false, env = process.env, waitMs = null } = {}) {
  const who = String(by || '').trim();
  let id = String(run || '').trim();
  const say = (ok, code, line, extra = {}) => {
    try { emitEvent({ type: 'engine.kill_hung', agent: who || 'unknown', status: ok ? 'warn' : 'blocked', msg: `kill-hung ${id || '?'} by ${who || '?'}${force ? ' --force' : ''}: ${line}`.slice(0, 600), meta: { run: id, by: who, why: why || null, force, ok, ...extra } }); } catch { /* the line is printed */ }
    return { ok, code, lines: [`[kill-hung] ${line}`] };
  };
  // 3.20 (g): --shard <name> names the one running shard of a split (its own run); two engines running it: say --run.
  if (shard && !id) {
    const cost = await import('./run-cost.mjs');
    const hit = cost.liveRuns(root).filter((x) => x.kind === cost.rulesKind(shard));
    if (hit.length === 1) id = hit[0].id;
    else return say(false, 3, hit.length ? `${hit.length} runs of shard ${shard} are running: say which with --run <id> (npm run engine -- runs)` : `no running shard named ${shard} (npm run engine -- runs lists them): nothing was ended`);
  }
  if (!who || !id) return { ok: false, code: 2, lines: ['[kill-hung] say which run and who: npm run engine -- kill-hung --run <id> | --shard <name> --by <name> [--why "..."] (npm run engine -- runs lists the runs)'] };
  const file = /^[A-Za-z0-9._-]+$/.test(id) ? sampleFiles(root).find((f) => path.basename(f, '.csv') === id) : null;
  const rec = file ? (await import('./run-cost.mjs')).readRun(file) : null;
  if (!rec) return say(false, 3, `${id} is not a run the harness started (npm run engine -- runs lists them): nothing was ended`);
  if (rec.end) return say(false, 3, `${id} has already ended: nothing was ended`);
  const m = rec.meta;
  if (!WATCHED.test(String(m.kind || ''))) return say(false, 3, `${id} is a ${m.kind} run, not one the harness watches (rules, compile, land, afterLand): nothing was ended`);
  const args = processArgs([m.pid])[Number(m.pid)] || '';
  const note = {};
  if (!m.selfId || !m.rootId || !liveAs(m.pid, m.selfId, { strict: true }) || !/run-limited\.mjs/.test(args) || !liveAs(m.root, m.rootId, { strict: true, note })) return say(false, 3, `${id}: its processes could not be proven to be the ones the harness started (pid and start time${note.why ? `; ${note.why}` : ''}): nothing was ended`);
  const h = m.hang || null;
  const everyMs = Number(m.everyMs) || 10000;
  const idle = h ? idleMs(rec.rows, { cores: Number(m.cores) || 1, cpuPct: h.cpuPct, everyMs }) : 0;
  const needMs = h ? Math.max(3 * everyMs, (h.min * 60000) / 3) : Infinity;
  if (force) {
    const may = await (await import('./engine-train-control.mjs')).mayControl({ by: who, env, root, what: 'force-end an engine run' });
    if (!may.ok) return say(false, 3, `${id} was not ended. ${may.why}`);
    try { const bm = await import('./beta-mode.mjs'); const si = bm.standInMay('engine-train', { by: who, env, root }); if (si.ok) bm.recordStandInUse(si, { kind: 'engine-train', msg: `${who} force-ended engine run ${id} in beta mode`, why }); } catch { /* the event is the record */ }
  } else if (idle < needMs) return say(false, 3, `${id} is not idle enough to end: ${h ? `idle ${minText(idle)} of the ${minText(needMs)} needed (a third of engines.${m.engine}.hang's ${h.min} min)` : `its output is not watched (engines.${m.engine}.hang is off for ${m.kind})`}. Only --force by the owner or the owner's stand-in ends a run that is not idle`);
  try { fs.writeFileSync(`${file}.kill`, JSON.stringify({ by: who, why, force, needMs: Number.isFinite(needMs) ? needMs : null, at: Date.now() })); } catch (e) { return say(false, 1, `could not ask the run's wrapper: ${e.message}`); }
  const until = Date.now() + (waitMs ?? 3 * everyMs + 15000);
  while (Date.now() < until) {
    const end = (await import('./run-cost.mjs')).readRun(file)?.end;
    if (end) { const hu = hungLine(file); return hu ? say(true, 0, `${id} ended (${hu.why}); the step runs once more, as after the hang watch. Dump: ${rel(root, hu.dump)}`, { dump: rel(root, hu.dump) }) : say(false, 3, `${id} ended by itself before it was ended`); }
    const ans = readJson(`${file}.kill-answer`, null);
    if (ans) { try { fs.rmSync(`${file}.kill-answer`, { force: true }); } catch { /* read once */ } return say(false, 3, `${id} was not ended: ${ans.why}`); }
    sleepSync(200);
  }
  try { fs.rmSync(`${file}.kill`, { force: true }); } catch { /* it reads nothing then */ }
  return say(false, 3, `${id}: its wrapper did not answer in ${Math.round((waitMs ?? 3 * everyMs + 15000) / 1000)} s: nothing was ended (an alarm only; npm run engine -- runs)`);
}

async function cli(argv) {
  const flag = flagOf(argv);
  const root = (await import('./worktree.mjs')).mainRoot();
  if (argv[0] === 'runs') {
    const list = await runsNow(root);
    console.log(list.length ? list.map((x) => x.line).join('\n') : '[runs] the harness runs nothing for an engine now');
    return 0;
  }
  if (argv[0] === 'kill-hung') {
    const r = await killHung(root, { run: flag('run'), shard: flag('shard'), by: flag('by'), why: flag('why') || '', force: argv.includes('--force') });
    for (const l of r.lines) (r.ok ? console.log : console.error)(l);
    return r.code;
  }
  console.error('usage: npm run engine -- runs | kill-hung --run <id> | --shard <name> --by <name> [--why "..."] [--force]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) cli(process.argv.slice(2)).then((c) => process.exit(c), (e) => { console.error(`[hang] ${e?.message || e}`); process.exit(1); });
