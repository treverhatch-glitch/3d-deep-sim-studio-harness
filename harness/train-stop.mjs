/**
 * harness/train-stop.mjs — 3.70 (f, H-18): `train cancel` ends an engine train even when the process list cannot be
 * read. A ladder, each step tried when the one before failed or left something, each said in one line: 1. the process
 * list and the train's tree; 2. the harness's own pid records (the lock's root, run-limited.mjs records, the heavy
 * slot's gate shells), each ended only when its start time read now matches the record, so a reused pid is never
 * killed; 3. Windows: Stop-Process, then a plain terminate; 4. the recorded POSIX process groups (Windows: no job
 * object); 5. only once the train's own process was confirmed: the programs engines.<x>.children names that started
 * after the train began (never by name alone). Then what still runs, by pid and name, and the one command for it.
 * docs/ENGINE-TRACK.md "Cancelling a train when the process list fails". Tests inject every OS call.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pidExists, readStarts, sameProcess, listProcesses, psEnv } from './proc-identity.mjs';
import { killHolderTree, heavyRecords } from './heavy.mjs';
import { pidRecordFile } from './run-limited.mjs';
import { readJson, sleepMs as sleep } from './fsafe.mjs';

const STEP_TIMEOUT_MS = 15000;
const MAX_RECORDS = 200;
const DEFAULT_CHILDREN = { unity: ['testhost'] };
const NAME_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const bare = (n) => String(n || '').replace(/\.exe$/i, '').toLowerCase();
const REUSED = 'its start does not match the record (another program has the number now)';

/** The test-host program names of engine <x>: engines.<x>.children, else the engine's default (Unity: testhost). */
export function childNames(root, engine) {
  const c = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine]?.children;
  const list = Array.isArray(c) ? c : DEFAULT_CHILDREN[engine] || [];
  return [...new Set(list.map((x) => String(x).trim().replace(/\.exe$/i, '')).filter((x) => NAME_RE.test(x)))];
}

/** Get-Process lines "pid|start ms|parent pid|name" as [{ pid, start, ppid, cmd }] (start/ppid null when not given). */
export function psProcsFrom(stdout) {
  const out = [];
  for (const line of String(stdout || '').split(/\r?\n/)) {
    const m = line.trim().match(/^(\d+)\|(\d*)\|(\d*)\|(.+)$/);
    if (!m) continue;
    const num = (x) => (x ? Number(x) : null);
    out.push({ pid: Number(m[1]), start: num(m[2]), ppid: num(m[3]), cmd: m[4].trim().replace(/\.exe$/i, '') });
  }
  return out;
}

/** Windows, no management service: Get-Process by ids or names (Parent only where the PowerShell has it). Throws on failure. */
export function psList({ ids = [], names = [] } = {}) {
  const sel = ids.length ? `-Id ${ids.map(Number).filter((n) => n > 0).join(',')}`
    : `-Name ${names.filter((n) => NAME_RE.test(n)).join(',')}`;
  // No double quotes in the script (proc-identity.mjs winStarts says why).
  const script = [
    `Get-Process ${sel} -ErrorAction SilentlyContinue | ForEach-Object { $s = ''; $p = '';`,
    'try { $s = ([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds() } catch {};',
    'try { if ($_.Parent) { $p = $_.Parent.Id } } catch {};',
    "'{0}|{1}|{2}|{3}' -f $_.Id, $s, $p, $_.ProcessName }",
  ].join(' ');
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
    { env: psEnv(), encoding: 'utf8', timeout: STEP_TIMEOUT_MS, windowsHide: true });
  if (r.error || (r.status !== 0 && !String(r.stdout || '').trim())) throw new Error(r.error?.code || `powershell exit ${r.status}`);
  return psProcsFrom(r.stdout);
}

/** Start times now: the usual read (the management service on Windows), then Get-Process for the pids it could not read. */
function startsTwoWays(pids, platform) {
  const m = readStarts(pids);
  const bad = pids.filter((p) => m.get(p)?.error);
  if (!bad.length || platform !== 'win32') return m;
  try { for (const x of psList({ ids: bad })) if (x.start) m.set(x.pid, { start: x.start, cmd: x.cmd }); } catch (e) {
    for (const p of bad) m.set(p, { error: `${m.get(p).error}; Get-Process: ${String(e?.message || e).slice(0, 40)}` }); // both said
  }
  return m;
}

/** Running, and not a zombie (Linux /proc state Z or X). */
function aliveNow(pid) {
  if (!pidExists(pid)) return false;
  try {
    const st = fs.readFileSync(`/proc/${Number(pid)}/stat`, 'utf8');
    if (/^[ZX]$/.test(st.slice(st.lastIndexOf(')') + 2, st.lastIndexOf(')') + 3))) return false;
  } catch { /* no /proc */ }
  return true;
}

/** The lines of train `id`'s pid record (run-limited.mjs), parsed. */
function recordLines(root, engine, id) {
  let text = '';
  const f = pidRecordFile(path.join(root, '.studio', 'train', `${engine}-cancel.json`), id);
  try { text = fs.readFileSync(f, 'utf8'); } catch { return []; }
  return text.split('\n').map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

/** The train's pid records: [{ pid, identity, what, group? }], the root first. */
export function trainRecords(root, engine, h) {
  const out = [{ pid: Number(h.pid), identity: h.identity || null, what: 'the train' }];
  const add = (pid, identity, what, group = null) => {
    if (!(Number(pid) > 0) || out.some((x) => x.pid === Number(pid)) || out.length >= MAX_RECORDS) return;
    out.push({ pid: Number(pid), identity, what, ...(group ? { group: Number(group) } : {}) });
  };
  for (const x of h.id ? recordLines(root, engine, h.id) : []) {
    add(x.pid, x.start ? { start: Number(x.start) } : null, 'a run the train started', x.group);
    add(x.wrapper, x.wrapperStart ? { start: Number(x.wrapperStart), self: true } : null, 'the wrapper of a run');
  }
  try {
    for (const hr of heavyRecords(root)) {
      if (Number(hr.pid) !== Number(h.pid)) continue;
      for (const [cp, id] of Object.entries(hr.tree?.children || {})) add(cp, id || null, 'a gate shell of its heavy slot');
    }
  } catch { /* no slot records */ }
  return out;
}

const waitGone = (pids, alive, ms) => {
  let left = pids.filter(alive);
  for (const t0 = Date.now(); left.length && Date.now() - t0 < ms; left = left.filter(alive)) sleep(100);
  return left;
};

/** Step 1: today's way, twice. { ok, k } or { ok: false, why }. */
function stepList(h, recs, o) {
  const children = Object.fromEntries(recs.slice(1).filter((r) => r.identity).map((r) => [r.pid, r.identity]));
  const tree = { root: h.pid, groups: [], ...(Object.keys(children).length ? { children } : {}) };
  const holder = { pid: h.pid, identity: h.identity, tree };
  const kOpts = { listProcs: o.listProcs, exec: o.exec, signal: o.signal, platform: o.platform, self: o.self };
  let err = null;
  for (let i = 0; i < 2; i += 1) {
    try { return { ok: true, k: killHolderTree(holder, kOpts) }; } catch (e) { err = e; }
  }
  return { ok: false, why: String(err?.message || err).slice(0, 200) };
}

/** Which live records are the processes on record now (their start read and matching). { confirmed, refused } */
function confirm(recs, o) {
  const live = recs.filter((r) => o.alive(r.pid));
  let starts;
  try { starts = o.starts(live.map((r) => r.pid)); } catch (e) {
    starts = new Map(live.map((r) => [r.pid, { error: String(e?.message || e).slice(0, 80) }]));
  }
  const confirmed = [];
  const refused = [];
  for (const r of live) {
    const cur = starts.get(r.pid) || null;
    const same = r.identity ? sameProcess(r.identity, cur) : null;
    if (same === true) confirmed.push(r);
    else if (same === false) refused.push({ ...r, why: REUSED });
    else refused.push({ ...r, why: r.identity ? `its start could not be read (${cur?.error || 'not listed'})` : 'no start on record' });
  }
  return { confirmed, refused };
}

/** Step 3 (Windows): Stop-Process on what is still running, then TerminateProcess. The pids still running. */
function stepStopProcess(left, o, say) {
  if (o.platform !== 'win32') { say('3. Stop-Process: Windows only'); return left; }
  if (!left.length) { say('3. Stop-Process: not needed (nothing confirmed is still running)'); return left; }
  const cmd = `Stop-Process -Id ${left.join(',')} -Force -ErrorAction SilentlyContinue`;
  o.exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', cmd]);
  const after = waitGone(left, o.alive, o.graceMs);
  for (const p of after) o.signal(p, 'SIGKILL');
  const last = waitGone(after, o.alive, o.graceMs);
  const rest = after.length ? `; TerminateProcess on the rest: ${after.length - last.length} ended` : '';
  say(`3. Stop-Process -Force on ${left.length} still running: ${left.length - after.length} ended${rest}`);
  return last;
}

/** Step 2 (and 3): the confirmed records ended. { confirmed, refused, rootOk, rootWhy, left, by } */
function stepRecords(recs, o, say) {
  const { confirmed, refused } = confirm(recs, o);
  const root = recs[0];
  const rootOk = confirmed.some((r) => r.pid === root.pid);
  const rootWhy = rootOk ? '' : refused.find((r) => r.pid === root.pid)?.why || (o.alive(root.pid) ? 'not confirmed' : 'gone');
  let by = '';
  for (const r of confirmed) {
    if (o.platform !== 'win32') { o.signal(r.pid, 'SIGTERM'); continue; }
    o.exec('taskkill', ['/PID', String(r.pid), '/T', '/F']);
    if (r.pid === root.pid) by = `taskkill /PID ${r.pid} /T /F`;
  }
  let left = waitGone(confirmed.map((r) => r.pid), o.alive, o.graceMs);
  if (left.length && o.platform !== 'win32') { for (const p of left) o.signal(p, 'SIGKILL'); left = waitGone(left, o.alive, o.graceMs); }
  const no = refused.map((r) => `pid ${r.pid} (${r.what}: ${r.why})`).join(', ');
  const how = o.platform === 'win32' ? ' (taskkill /T /F each)' : '';
  say(`2. the pid records: ${recs.length} on record, ${confirmed.length} confirmed by their start time${how}, `
    + `${confirmed.length - left.length} ended${no ? `; not killed: ${no}` : ''}`);
  const rootLeft = left.includes(root.pid);
  left = stepStopProcess(left, o, say);
  if (rootLeft && !left.includes(root.pid)) by = `Stop-Process -Id ${root.pid} -Force`;
  return { confirmed, refused, rootOk, rootWhy, left, by };
}

/** Step 4: the recorded process groups (POSIX). */
function stepGroups(recs, o, say) {
  if (o.platform === 'win32') {
    say('4. a job object: none (Node cannot start a process in a job object of its own); the runs are ended by their pid records (step 2)');
    return;
  }
  const groups = recs.filter((r) => r.group);
  if (!groups.length) { say('4. process groups: none on record'); return; }
  let starts;
  try { starts = o.starts(groups.map((r) => r.group)); } catch { starts = new Map(); }
  let n = 0;
  for (const r of groups) {
    // A group's number is not given to a new process while the group has members: a gone leader leaves only its own.
    if (o.alive(r.group) && sameProcess(r.identity, starts.get(r.group) || null) !== true) continue;
    o.signal(-r.group, 'SIGKILL');
    n += 1;
  }
  say(`4. process groups: ${n} of ${groups.length} recorded group(s) ended (a group whose leader is another program now is left)`);
}

const defaultSignal = (p, sig) => { try { process.kill(p, sig); return true; } catch { return false; } };

/**
 * Step 5: programs named `names` started at or after `since` (ms). Windows: a program whose parent is alive and not one
 * of `known` is someone else's and is left. { killed: [{ pid, name }], left: [{ pid, name }], line }.
 */
export function endByName({ names = [], since = 0, platform = process.platform, listByName = null, signal = defaultSignal, alive = aliveNow,
  known = new Set(), self = process.pid, parentAlive = pidExists, graceMs = 3000 } = {}) {
  const want = new Set(names.map(bare));
  if (!want.size) return { killed: [], left: [], line: 'no test-host names (engines.<x>.children)' };
  if (!(Number(since) > 0)) return { killed: [], left: [], line: 'the train\'s start is not on record, so nothing is ended by name' };
  let rows;
  try { rows = (listByName || ((n) => (platform === 'win32' ? psList({ names: n }) : listProcesses())))([...want]); } catch (e) {
    return { killed: [], left: [], line: `the second listing failed (${String(e?.message || e).slice(0, 120)})` };
  }
  const othersChild = (p) => platform === 'win32' && p.ppid && !known.has(Number(p.ppid)) && parentAlive(Number(p.ppid));
  const mine = rows.filter((p) => want.has(bare(p.cmd)) && Number(p.start) >= since
    && ![self, process.ppid].includes(p.pid) && !p.zombie && !othersChild(p));
  for (const p of mine) signal(p.pid, platform === 'win32' ? 'SIGKILL' : 'SIGTERM');
  let left = waitGone(mine.map((p) => p.pid), alive, graceMs);
  if (left.length && platform !== 'win32') { for (const p of left) signal(p, 'SIGKILL'); left = waitGone(left, alive, graceMs); }
  const nm = (p) => ({ pid: p.pid, name: p.cmd });
  return { killed: mine.filter((p) => !left.includes(p.pid)).map(nm), left: mine.filter((p) => left.includes(p.pid)).map(nm),
    line: `${mine.length} named ${[...want].join(', ')} started after the train began: ${mine.length - left.length} ended` };
}

/** The one command a person can run for what is left. */
export const leftCommand = (left, platform = process.platform) => (!left.length ? '' : platform === 'win32'
  ? `Stop-Process -Id ${left.map((x) => x.pid).join(',')} -Force` : `kill -9 ${left.map((x) => x.pid).join(' ')}`);

function ladderOpts(opts) {
  const platform = opts.platform || process.platform;
  return {
    platform, listProcs: opts.listProcs || listProcesses, signal: opts.signal || defaultSignal, alive: opts.alive || aliveNow,
    exec: opts.exec || ((c, a) => spawnSync(c, a, { stdio: 'ignore', windowsHide: true, timeout: STEP_TIMEOUT_MS })),
    starts: opts.starts || ((ps) => startsTwoWays(ps, platform)), self: opts.self || process.pid,
    graceMs: Number.isFinite(opts.graceMs) ? opts.graceMs : 3000, listByName: opts.listByName || null,
  };
}

/**
 * The ladder for train holder h ({ pid, identity, id, at }). opts (tests): platform, listProcs, exec, signal, starts,
 * alive, listByName, self, graceMs. { killed, survivors, members, rootLive, steps, left, command, error?, fallback? }.
 */
export async function stopTrainLadder(root, engine, h, opts = {}) {
  const o = ladderOpts(opts);
  const steps = [];
  const say = (l) => steps.push(l);
  const recs = trainRecords(root, engine, h);
  const s1 = stepList(h, recs, o);
  const k = s1.k || { killed: [], survivors: [], members: [] };
  const still = k.survivors.length ? `, ${k.survivors.length} still running` : '';
  say(s1.ok ? `1. the process list: ${k.killed.length} of ${k.members.length} process(es) of the tree ended${still}`
    : `1. the process list could not be read (${s1.why}), twice`);
  const res = { killed: [...k.killed], survivors: [...k.survivors], members: [...k.members], rootLive: k.rootLive, steps };
  if (s1.ok && !k.survivors.length) return { ...res, left: [], command: '' };
  const s2 = stepRecords(recs, o, say);
  res.killed.push(...s2.confirmed.map((r) => r.pid).filter((p) => !s2.left.includes(p)));
  stepGroups(recs, o, say);
  let named = { killed: [], left: [], line: 'not run: the train\'s own process was not confirmed, so nothing is ended by name' };
  if (s2.rootOk || (s1.ok && k.rootLive)) {
    const since = Number(h.identity?.start || h.at) || 0;
    named = endByName({ names: childNames(root, engine), since, platform: o.platform, listByName: o.listByName, signal: o.signal,
      alive: o.alive, known: new Set(recs.map((r) => r.pid)), self: o.self, graceMs: o.graceMs });
  }
  say(`5. by program name: ${named.line}`);
  res.killed.push(...named.killed.map((x) => x.pid));
  const left = [...s2.left.map((p) => ({ pid: p, name: recs.find((r) => r.pid === p)?.what || '?' })), ...named.left];
  const notRoot = s2.rootWhy === REUSED ? 'the pid is not the train\'s recorded process' : s2.rootWhy;
  if (!s1.ok && !s2.rootOk && o.alive(h.pid)) res.error = `${s1.why}; taskkill was not run: ${notRoot}`;
  if (!s1.ok && s2.rootOk && s2.by) res.fallback = `${s2.by} (the process list could not be read: ${s1.why})`;
  return { ...res, survivors: s1.ok ? res.survivors.filter((p) => o.alive(p)) : [], left, command: leftCommand(left, o.platform) };
}
