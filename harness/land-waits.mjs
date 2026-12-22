/**
 * harness/land-waits.mjs — the time limit of an engine land run (and of its compile check), counted in minutes it really
 * ran. The run's own output says what it waits for, one line at a time:
 *   [land-wait] need=12 free=9.8 waited=34/90     free RAM (GB) needed and there, minutes waited of the script's own limit
 *   ... importing ... 120/3400                    any line with the word "importing" (its n/m, when it has them, is a rate)
 * harness/run-limited.mjs, which holds the limit, asks more() when it is up: minutes spent waiting for RAM do not count
 * (at most train.landWait.maxMin), a run under half its usual length is not ended, and a compile check that is still
 * importing gets the time the import's rate asks for (at most importMaxMin). While a run waits, a file in .studio/engine
 * says so (landWaitLines: `train status` and the Studio Status), and harness/ram-hogs.mjs names what holds the memory.
 * compileNoAnswer: a compile check that ran out of time gave no answer; it says nothing about the land script.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { fileURLToPath } from 'node:url';
import { landSettings } from './config-schemas/land.mjs';
import { readJson, writeJson } from './fsafe.mjs';

const MIN = 60000;
const HOGS = fileURLToPath(new URL('./ram-hogs.mjs', import.meta.url));
const HOGS_EVERY_MIN = 5; // the process list is read again this often while a run waits
const STALE_MIN = 10; // a wait whose file was not written for this long is not shown
const min1 = (ms) => Math.round(ms / 6000) / 10;
const num = (x) => (x !== undefined && x !== '' && Number.isFinite(Number(x)) ? Number(x) : null);

/** One "[land-wait]" line: { needGb, freeGb, waitedMin, maxMin } (null: not said), or null for any other line. */
export function parseWaitLine(line) {
  const m = /^\s*\[land-wait\]\s+(.*)$/.exec(String(line ?? ''));
  if (!m) return null;
  const kv = Object.fromEntries(m[1].split(/\s+/).map((t) => t.split('=')).filter((p) => p.length === 2));
  const [w, max] = String(kv.waited ?? '').split('/');
  return { needGb: num(kv.need), freeGb: num(kv.free), waitedMin: num(w), maxMin: num(max) };
}

/** An import's line: { done, total } (null: the line gives no count), or null for any other line. */
export function parseImportLine(line) {
  const s = String(line ?? '');
  if (!/\bimporting\b/i.test(s)) return null;
  const m = /(\d+)\s*(?:\/|\bof\b)\s*(\d+)/.exec(s);
  return m && Number(m[2]) > 0 && Number(m[1]) <= Number(m[2]) ? { done: Number(m[1]), total: Number(m[2]) } : { done: null, total: null };
}

/**
 * The clock of one run, from its lines (pure: every call takes `now`). limitMs: the limit; expectedMin: the usual length of
 * such a run (null: unknown); imports: an import may extend it; cfg: train.landWait. line(text, now): 'wait', 'import' or ''.
 * waitedMs(now): the time spent waiting, from now back by what the line says it waited, never counted twice. more(now): 0
 * when the limit is up, else the ms to wait before asking again.
 */
export function runClock({ t0, limitMs, expectedMin = null, imports = false, cfg = landSettings().landWait }) {
  const floorMs = Math.max(limitMs, expectedMin > 0 ? expectedMin * MIN * 0.5 : 0);
  const w = { ms: 0, to: t0, on: false, since: null, last: null, gap: MIN };
  const im = { n: 0, first: null, at: null, from: null, done: null, total: null, extraMs: 0 };
  const tail = (now) => (w.on ? Math.max(0, Math.min(now - w.to, Math.max(2 * w.gap, 2 * MIN))) : 0);
  const waitedMs = (now) => Math.min(w.ms + tail(now), cfg.maxMin * MIN);
  const onWait = (x, now) => {
    const from = Math.max(w.to, x.waitedMin !== null ? now - x.waitedMin * MIN : w.on ? w.to : now);
    if (w.on) w.gap = Math.max(1, now - w.to); else w.since = Math.min(from, now);
    w.ms += Math.max(0, now - from);
    Object.assign(w, { to: now, on: true, last: x });
  };
  const onImport = (x, now) => {
    im.n += 1; im.at = now; im.first ??= now;
    if (x.done === null) return;
    if (im.from === null || x.done < im.from.done || x.total !== im.total) im.from = { done: x.done, at: now };
    Object.assign(im, { done: x.done, total: x.total });
  };
  /** What an import still needs: from its own rate when it counts, else a quarter of the limit at a time. */
  const importMs = (now) => {
    if (!imports || im.at === null || now - im.at > cfg.importIdleMin * MIN) return 0;
    const did = im.from ? im.done - im.from.done : 0;
    const left = did > 0 ? ((im.total - im.done) * (im.at - im.from.at)) / did * 1.2 : limitMs / 4;
    return Math.min(Math.max(left, limitMs / 20), cfg.importMaxMin * MIN - im.extraMs);
  };
  return {
    line(text, now) {
      const x = parseWaitLine(text);
      if (x) { onWait(x, now); return 'wait'; }
      if (!String(text).trim()) return '';
      if (w.on) { w.ms += tail(now); Object.assign(w, { to: now, on: false }); }
      const i = parseImportLine(text);
      if (i) onImport(i, now);
      return i ? 'import' : '';
    },
    waitedMs,
    more(now) {
      const left = floorMs + im.extraMs - (now - t0 - waitedMs(now));
      if (left > 0) return Math.max(1, Math.ceil(left));
      const add = importMs(now);
      if (!(add >= 1)) return 0;
      im.extraMs += add;
      return Math.ceil(add);
    },
    state: (now) => ({ ...(w.last || {}), waiting: w.on, since: w.since, waitedMin: min1(waitedMs(now)), imports: im.n,
      importExtraMin: min1(im.extraMs) }),
  };
}

export const waitFile = (root, engine, gate = 1) => path.join(root, '.studio', 'engine',
  `${engine}-land-wait${gate > 1 ? `-g${gate}` : ''}.json`);

/**
 * What a land run (or a compile check) hands to run-limited.mjs as `waits`: { file, root, engine, train, imports, cfg,
 * limitMs, expectedMin, hardMs }. only: 'compile' for a compile check; expected: expectedMinutes's of a land run. hardMs:
 * the longest it can take with every allowance, for the limits around the wrapper.
 */
export function landWaitsFor({ root, engine, gate = 1, train = null, only = null, timeoutMin, expected = null }) {
  const cfg = landSettings(readJson(path.join(root, 'studio', 'game.json'), {})).landWait;
  const imports = only === 'compile';
  const limitMs = timeoutMin * MIN;
  const usual = !imports && Number(expected?.n) > 0 && Number(expected.minutes) > 0 ? Number(expected.minutes) : null;
  const hardMs = Math.max(limitMs, (usual || 0) * MIN * 0.5) + (cfg.maxMin + (imports ? cfg.importMaxMin : 0)) * MIN;
  return { file: waitFile(root, engine, gate), root, engine, train, imports, cfg, limitMs, expectedMin: usual, hardMs };
}

const writeState = (file, state) => {
  try { writeJson(file, state); } catch (e) { process.stderr.write(`[land-wait] ${file} could not be written: ${e.message}\n`); }
};

/** Starts ram-hogs.mjs beside the run: it reads the process list, writes it by the wait's file and says the alert when due. */
function lookForHogs(w, pid) {
  const c = spawn(process.execPath, [HOGS, 'note', '--file', w.file, '--root', w.root, '--pid', String(pid || 0)],
    { stdio: 'ignore', windowsHide: true });
  c.on('error', (e) => process.stderr.write(`[land-wait] the process list was not read: ${e.message}\n`));
  c.unref();
}

/**
 * The wrapper's half: feed it the run's output, ask it when the limit is up. w: landWaitsFor's. deps: { now, hogs, write }.
 * { onText(chunk, stream), more(), end() }; end() says how long the run waited and clears the wait's file.
 */
export function startWaits(w, { t0 = Date.now(), pid = null, deps = {} } = {}) {
  const now = deps.now || Date.now;
  const write = deps.write || writeState;
  const hogs = deps.hogs || lookForHogs;
  const clock = runClock({ t0, limitMs: w.limitMs, expectedMin: w.expectedMin, imports: w.imports, cfg: w.cfg });
  const src = {};
  let hogsAt = -Infinity;
  let shown = false;
  const save = (x = {}) => write(w.file, { engine: w.engine, train: w.train, pid, at: now(), ...clock.state(now()), ...x });
  const onLine = (line) => {
    const at = now();
    const kind = clock.line(line, at);
    if (kind === 'wait') {
      save(); shown = true;
      if (at - hogsAt >= HOGS_EVERY_MIN * MIN) { hogsAt = at; hogs(w, pid); }
    } else if (shown && line.trim()) { save(); shown = false; hogsAt = -Infinity; }
  };
  return {
    onText(chunk, stream = 'out') {
      const s = (src[stream] ||= { dec: new StringDecoder('utf8'), carry: '' });
      const lines = (s.carry + (typeof chunk === 'string' ? chunk : s.dec.write(chunk))).split(/\r?\n/);
      s.carry = lines.pop().slice(-65536);
      for (const l of lines) onLine(l);
    },
    more() {
      const ms = clock.more(now());
      const x = clock.state(now());
      if (ms && x.importExtraMin) process.stderr.write(`[land-wait] still importing at its limit: ${x.importExtraMin} min added so far\n`);
      return ms;
    },
    end() {
      const x = clock.state(now());
      if (x.waitedMin >= 1) process.stderr.write(`[land-wait] ${x.waitedMin} min of waiting for RAM were not counted in the time limit\n`);
      if (x.since !== null) save({ waiting: false, ended: true });
    },
  };
}

/**
 * A compile check that gave no answer about the land script: it was refused, stopped by the machine, or ran out of time (a
 * cold import). Said in the log; the train goes on to the land run and still asks for a compile first. false: the script
 * answered something else (it does not know STUDIO_LAND_ONLY=compile). r: the gate's result.
 */
export function compileNoAnswer(r, log = () => {}, id = 'train') {
  const how = r?.timedOut ? 'ran out of time' : r?.status === 'refused' ? 'was refused'
    : r?.status === 'not-run' && r.infra ? 'did not run' : '';
  if (how) log(`[unity-train] ${id}: the compile check ${how} (${r.why}); the land run goes on without it, and compile-first stays on`);
  return Boolean(how);
}

export const hogsFile = (file) => file.replace(/land-wait/, 'land-hogs');
const utc = (ms) => `${new Date(ms).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
export const hogText = (h) => `${h.name} (pid ${h.pid}) ${h.gb} GB${h.start ? ` since ${utc(h.start)}` : ''}`
  + `${h.from ? `, started by ${h.from}` : ''}`;

/** What one wait's file and its process list say: { engine, train, waitedMin, hogs, text }, or null when no run waits. */
export function waitSaid(file, now = Date.now()) {
  const s = readJson(file);
  if (!s?.waiting || !(now - Number(s.at) < STALE_MIN * MIN)) return null;
  const h = readJson(hogsFile(file));
  const hogs = h && h.since === s.since && Array.isArray(h.hogs) ? h.hogs : null;
  const gb = (x) => (x === null || x === undefined ? 'an unknown amount' : `${x} GB`);
  const text = `The land run waits for RAM: it needs ${gb(s.needGb)}, ${gb(s.freeGb)} free, waited ${s.waitedMin}`
    + `${s.maxMin ? ` of ${s.maxMin}` : ''} min (not counted in its time limit). Largest other processes: `
    + `${hogs ? hogs.map(hogText).join('; ') || 'none over 0.1 GB' : h?.why || 'not read yet'}.`;
  return { engine: s.engine, train: s.train, since: s.since, waitedMin: s.waitedMin, hogs: hogs || [], text };
}

/** The wait lines of one engine's land runs, for `train status`. */
export const landWaitLines = (root, engine, now = Date.now()) => [1, 2]
  .map((g) => waitSaid(waitFile(root, engine, g), now)?.text).filter(Boolean);

/** The wait lines of every engine, for the Studio Status. */
export function landWaitSaid(root, now = Date.now()) {
  const dir = path.join(root, '.studio', 'engine');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /-land-wait(-g\d+)?\.json$/.test(n)).sort(); } catch (e) {
    if (e.code !== 'ENOENT') process.stderr.write(`[land-wait] ${dir} could not be listed: ${e.message}\n`);
  }
  return names.map((n) => waitSaid(path.join(dir, n), now)).filter(Boolean).map((x) => `${x.engine}: ${x.text}`);
}
