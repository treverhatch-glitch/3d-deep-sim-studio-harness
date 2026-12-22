/**
 * harness/boot-recovery.mjs — what a studio finds when it comes back after its PC restarted, slept, or its supervisor
 * ended by itself. harness/boot.mjs calls beginRecovery before it clears the locks of dead trains (they name what was
 * landing) and laneLoss after; harness/self-watchdog.mjs calls finishRecovery once the supervisor is heard again.
 * It reads and reports: lane copies, queues and records stay where they are, by name, whatever way the studio's path is
 * spelled. A queue or holds file cut short by the crash is copied to .studio/recovered/<time>/ first, because the next
 * write to it would start from an empty list. The trains and the crew go on by themselves in the supervisor's first pass.
 * Record: .studio/boot-recovery.json { at, reason, from, downSince, trains, lanes, queues, torn, open }.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { agoText, listCut, minutesOf, readTextOrNull } from './helpers.mjs';
import { pidAlive } from './proc-identity.mjs';
import { queueNotice } from './comm-notice.mjs';

const BY = 'boot-recovery';
const RECOVERY_REL = '.studio/boot-recovery.json';
const recordFile = (root) => path.join(root, RECOVERY_REL);
const iso = (ms) => new Date(ms).toISOString();

/** The names in a folder that pass `keep`, sorted; [] when the folder is not there. */
function namesIn(dir, keep) {
  try { return fs.readdirSync(dir, { withFileTypes: true }).filter(keep).map((d) => d.name).sort(); } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
}
const isDir = (d) => d.isDirectory();

/** The studio's lane copies by name: `<agent>` and `engine/<task>`; a train's own scratch copy is no lane. */
function laneNames(root) {
  const own = namesIn(path.join(root, '.lanes'), (d) => isDir(d) && d.name !== 'engine' && !d.name.startsWith('_train-'));
  return [...own, ...namesIn(path.join(root, '.lanes', 'engine'), isDir).map((n) => `engine/${n}`)];
}

/** Each train queue: { file, ok, tasks }. A file that does not parse still gives the task ids its text names. */
function queuesOf(root) {
  const dir = path.join(root, '.studio', 'train');
  return namesIn(dir, (d) => d.isFile() && /^(?:.+-)?queue\.json$/.test(d.name)).map((name) => {
    const q = readJson(path.join(dir, name));
    if (Array.isArray(q)) return { file: `.studio/train/${name}`, ok: true, tasks: q.map((x) => x?.task).filter(Boolean) };
    const text = readTextOrNull(path.join(dir, name)) || '';
    const named = [...text.matchAll(/"task"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
    return { file: `.studio/train/${name}`, ok: false, tasks: [...new Set(named)] };
  });
}

/** Trains that were running when everything ended: their lock is still there and its process is not. */
function deadTrains(root, alive) {
  const dir = path.join(root, '.studio', 'locks');
  return namesIn(dir, (d) => d.isFile() && /^(?:.+-)?train\.lock$/.test(d.name))
    .map((name) => ({ name, h: readJson(path.join(dir, name)) }))
    .filter(({ h }) => Number(h?.pid) > 0 && !alive(h.pid, h.identity))
    .map(({ name, h }) => {
      const lanes = Array.isArray(h.lanes) ? h.lanes.map(String) : [];
      return { lock: name, id: h.id || null, lanes, stage: h.stage || null };
    });
}

/** Copy a file the crash cut short beside the others of this recovery. Returns { file, kept } or { file, failed }. */
function keepTorn(root, rel, now) {
  const to = path.join(root, '.studio', 'recovered', iso(now).replace(/[:.]/g, '-'), path.basename(rel));
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, rel), to);
    return { file: rel, kept: path.relative(root, to).split(path.sep).join('/') };
  } catch (e) { return { file: rel, failed: e.message }; }
}

/** Why the studio is coming back, or null for an ordinary start: { reason, downSince, from }. */
function reasonOf({ status, up, trains, now, bootAt }) {
  const heard = Date.parse(status?.lastLoop || status?.startedAt || '') || 0;
  const died = status?.status === 'running' && !up;
  if (!died && !trains.length) return null;
  const restarted = heard > 0 && bootAt > heard;
  const reason = restarted ? 'the PC was restarted' : died ? 'the supervisor ended by itself' : 'a train ended by itself';
  return { reason, downSince: heard || null, from: restarted ? bootAt : now };
}

/**
 * Before anything is cleared or started: what the crash left, written to RECOVERY_REL. Returns the record, or null on an
 * ordinary start. up: a supervisor runs (boot.mjs runningSupervisor, which also tells a reused pid). deps: { alive(pid,
 * identity), bootAt (ms), emit }.
 */
export function beginRecovery({ root, up = false, now = Date.now(), deps = {} }) {
  const alive = deps.alive || pidAlive;
  const status = readJson(path.join(root, '.studio', 'supervisor.json'));
  const trains = deadTrains(root, alive);
  const why = reasonOf({ status, up, trains, now, bootAt: deps.bootAt ?? now - os.uptime() * 1000 });
  if (!why) return null;
  const queues = queuesOf(root);
  const holds = 'studio/task-holds.json';
  const cut = [...queues.filter((q) => !q.ok).map((q) => q.file),
    ...(fs.existsSync(path.join(root, holds)) && readJson(path.join(root, holds)) === null ? [holds] : [])];
  const rec = { at: iso(now), ...why, trains, lanes: laneNames(root), queues, torn: cut.map((f) => keepTorn(root, f, now)), open: true };
  writeJson(recordFile(root), rec);
  (deps.emit || emitEvent)({ type: 'boot.recovery', agent: BY, to: 'producer', status: 'warn', msg: recoveryText(rec).slice(0, 600),
    meta: { reason: rec.reason, trains, torn: rec.torn } });
  return rec;
}

/** What was found, in one line. */
export function recoveryText(rec) {
  const queued = rec.queues.flatMap((q) => q.tasks);
  const aboard = rec.trains.map((t) => {
    const doing = `train ${t.id || t.lock} was ${t.stage ? `at ${t.stage}` : 'running'}`;
    if (!t.lanes.length) return `${doing} with no lane named`;
    const out = t.lanes.filter((l) => !queued.includes(l));
    const place = out.length ? `not in a queue any more: ${out.join(', ')} (landed, or to be queued again)` : 'all still queued';
    return `${doing} with ${listCut(t.lanes)}, ${place}`;
  });
  const torn = rec.torn.map((t) => `${t.file} was cut short${t.kept ? `: copied to ${t.kept}` : ` and could not be copied (${t.failed})`}`);
  const lost = rec.queues.filter((q) => !q.ok && q.tasks.length).map((q) => `queue these again: ${q.tasks.join(', ')}`);
  const there = `after ${rec.reason}: ${rec.lanes.length} lane copies and ${queued.length} queued lane(s) are there`;
  return [there, ...aboard, ...torn, ...lost].join('; ');
}

/** The lanes and queue entries of the record that are gone now ([] when nothing went). */
export function laneLoss(root, rec) {
  if (!rec) return [];
  const lanes = laneNames(root);
  const queues = queuesOf(root);
  const queued = (file) => queues.find((q) => q.file === file)?.tasks || [];
  return [...rec.lanes.filter((l) => !lanes.includes(l)).map((l) => `lane copy ${l}`),
    ...rec.queues.flatMap((q) => q.tasks.filter((t) => !queued(q.file).includes(t)).map((t) => `${t} in ${q.file}`))];
}

/** The lines for boot's card (harness/boot.mjs). */
export function recoveryLines(root, rec) {
  if (!rec) return [];
  const gone = laneLoss(root, rec);
  return [`  recovery    ${recoveryText(rec)}`, ...(gone.length ? [`    WARN gone since: ${gone.join(', ')}`] : [])];
}

/** The PC slept: the next word from the supervisor closes it (finishRecovery). A record still open stays the one. */
export function noteWake({ root, now, sleptMs }) {
  if (readJson(recordFile(root))?.open) return;
  const slept = { reason: 'the PC slept', from: now, downSince: now - sleptMs };
  writeJson(recordFile(root), { at: iso(now), ...slept, trains: [], lanes: laneNames(root), queues: queuesOf(root), torn: [], open: true });
}

const LATE_MIN = 15;

/** The supervisor has finished a pass since: one Studio Status line, once; also one when it takes too long. The line, or null. */
export function finishRecovery({ root, now = Date.now(), status, deps = {} }) {
  const rec = readJson(recordFile(root));
  if (!rec?.open) return null;
  const minutes = minutesOf(now - rec.from);
  const notice = deps.notice || queueNotice;
  if (!(Date.parse(status?.lastLoop || '') > Date.parse(rec.at)) || !(status.passes > 0)) {
    if (minutes < LATE_MIN || rec.late) return null;
    const line = `Not back yet ${minutes} min after ${rec.reason}: the supervisor has not finished a pass (npm run studio:status).`;
    writeJson(recordFile(root), { ...rec, late: iso(now) });
    notice({ key: `boot-late:${rec.at}`, kind: 'alert', text: line, root });
    return line;
  }
  const line = `Recovered after ${rec.reason} in ${minutes} min.${rec.downSince ? ` It was down ${agoText(now - rec.downSince)}.` : ''}`;
  writeJson(recordFile(root), { ...rec, open: false, recoveredAt: iso(now), line });
  (deps.emit || emitEvent)({ type: 'boot.recovered', agent: BY, to: 'producer', msg: line, meta: { reason: rec.reason, minutes } });
  notice({ key: `boot-recovered:${rec.at}`, text: `${line} Found ${recoveryText(rec)}.`, root });
  return line;
}
