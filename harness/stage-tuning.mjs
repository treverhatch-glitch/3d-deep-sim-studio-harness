/**
 * harness/stage-tuning.mjs: stage auto-tuning from the stats logbook. When a train stage's latest duration (the median of
 * its last 3 runs) is more than 30% above its 7-day median, one scoped board task "Speed up stage <name>" is filed with
 * the figures. Spam cap: one tuning task per stage per 7 days, and none while one for the stage is open (a marker
 * "[tuning:<stage>]" in the title, and .studio/stage-tuning.json). Under 5 runs in the 7 days: no task. The supervisor's
 * housekeeping runs it at most once an hour (tuningTick). "stats": { "tuning": false } in studio/game.json: off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { median } from './stats/collect.mjs';

const DAY = 86400000;
const HOUR = 3600000;
export const WINDOW_DAYS = 7;
export const MIN_RUNS = 5;
export const LAST_N = 3;
export const OVER = 0.3;
/** Stages that wait on people, not the machine: never tuned. */
const WAITS = new Set(['deciding', 'overseer window']);

const stateFile = (root) => path.join(root, '.studio', 'stage-tuning.json');
function readState(root) {
  try { const j = JSON.parse(fs.readFileSync(stateFile(root), 'utf8')); return j && typeof j === 'object' ? j : {}; } catch { return {}; }
}
function writeState(root, st) {
  fs.mkdirSync(path.dirname(stateFile(root)), { recursive: true });
  const tmp = `${stateFile(root)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(st, null, 2)}\n`);
  fs.renameSync(tmp, stateFile(root));
}

/** studio/game.json read for the kill-switches: tuning is off with "stats": false or "stats": { "tuning": false }. */
export function tuningOn(cfg = {}) {
  return cfg?.stats !== false && !(cfg?.stats && typeof cfg.stats === 'object' && cfg.stats.tuning === false);
}

/** The marker a tuning task's title ends with: one stage key, letters, digits and . _ - only. */
export const markerOf = (key) => `[tuning:${String(key).replace(/[^A-Za-z0-9._-]+/g, '-')}]`;

/** Is a tuning pass due (none in the last hour)? */
export function tuningDue(root, now = Date.now()) {
  const last = Date.parse(readState(root).lastRun || '');
  return !Number.isFinite(last) || now - last >= HOUR;
}

/**
 * The stages that slowed: [{ key, stage, engine, latest, median, over, runs }], from train_stages rows of the 7 days
 * (seconds known, not skipped). latest is the median of the last 3 runs; over the fraction above the 7-day median.
 */
export function slowStages(rows = [], { now = Date.now() } = {}) {
  const from = now - WINDOW_DAYS * DAY;
  const by = new Map();
  for (const r of rows) {
    const t = Date.parse(r?.ts || '');
    const s = Number(r?.seconds);
    if (!r?.stage || WAITS.has(r.stage) || !Number.isFinite(t) || t < from || t > now || !(s > 0)) continue;
    if (/^skip/i.test(String(r.status || ''))) continue;
    const key = r.engine ? `${r.stage} (${r.engine})` : String(r.stage);
    if (!by.has(key)) by.set(key, { stage: String(r.stage), engine: r.engine || null, runs: [] });
    by.get(key).runs.push({ t, s });
  }
  const outList = [];
  for (const [key, g] of by) {
    if (g.runs.length < MIN_RUNS) continue;
    g.runs.sort((a, b) => a.t - b.t);
    const all = median(g.runs.map((x) => x.s));
    const latest = median(g.runs.slice(-LAST_N).map((x) => x.s));
    if (!(all > 0) || latest <= all * (1 + OVER)) continue;
    outList.push({ key, stage: g.stage, engine: g.engine, latest, median: all, over: latest / all - 1, runs: g.runs.length });
  }
  return outList.sort((a, b) => b.over - a.over || a.key.localeCompare(b.key));
}

const round = (x) => Math.round(x * 10) / 10;

/** The task title for one slowed stage, with the figures and the marker. */
export function tuningTitle(s) {
  const head = `Speed up stage ${s.key}: the last ${LAST_N} runs take ${round(s.latest)} s (median), ${Math.round(s.over * 100)}% above`;
  return `${head} its ${WINDOW_DAYS}-day median of ${round(s.median)} s over ${s.runs} runs ${markerOf(s.key)}`;
}

/** The titles of the open tasks on the board (backlog and in progress); [] when the board cannot be read. */
async function boardTitles() {
  try {
    const q = (await import('./task.mjs')).parseNextQueue();
    return [...(q.inProgress || []), ...(q.backlog || [])].map((t) => String(t.title || ''));
  } catch { return []; }
}

/**
 * One tuning pass: { filed: [{ key, task, title }], held: [{ key, why }], slow } ; files through `addTask` (task.mjs
 * addTask's shape). A stage is held while a task with its marker is open or one was filed in the last 7 days.
 * cfg: studio/game.json (the kill-switch); openTitles: the open board titles (default: read from the board).
 */
export async function tuningPass({ root, now = Date.now(), store, addTask, cfg = {}, openTitles = null } = {}) {
  if (!tuningOn(cfg)) return { off: true, filed: [], held: [], slow: [] };
  const st = readState(root);
  st.stages = st.stages && typeof st.stages === 'object' ? st.stages : {};
  st.lastRun = new Date(now).toISOString();
  const since = new Date(now - WINDOW_DAYS * DAY).toISOString();
  const slow = slowStages(store ? store.rows('train_stages', { since }) : [], { now });
  const filed = [];
  const held = [];
  const titles = slow.length ? (typeof openTitles === 'function' ? await openTitles() : await boardTitles()) : [];
  for (const s of slow) {
    const mark = markerOf(s.key);
    const prev = st.stages[s.key];
    const prevAt = Date.parse(prev?.at || '');
    const open = titles.some((t) => t.includes(mark));
    const recent = Number.isFinite(prevAt) && now - prevAt < WINDOW_DAYS * DAY;
    const why = open ? `a tuning task for ${s.key} is open` : `one was filed at ${prev?.at}`;
    if (open || recent) { held.push({ key: s.key, why }); continue; }
    const title = tuningTitle(s);
    let r = null;
    const meta = { promoted: true, infra: true };
    try { r = await addTask({ title, role: 'builder', priority: 'P2', agent: 'producer', meta }); } catch (e) { r = { error: e.message }; }
    if (!r || r.error) { held.push({ key: s.key, why: `the board refused it: ${r?.message || r?.error || 'no answer'}` }); continue; }
    st.stages[s.key] = { task: r.id || null, at: st.lastRun, latest: s.latest, median: s.median };
    filed.push({ key: s.key, task: r.id || null, title });
  }
  writeState(root, st);
  return { filed, held, slow };
}

/**
 * The supervisor's housekeeping call: at most once an hour, with studio/game.json, the logbook and the board's own add.
 * Never throws; returns the pass, or null when not due or off.
 */
export async function tuningTick({ root = null, now = Date.now() } = {}) {
  try {
    const r = root || (await import('./event.mjs')).REPO_ROOT;
    let cfg = {};
    try { cfg = JSON.parse(fs.readFileSync(path.join(r, 'studio', 'game.json'), 'utf8')) || {}; } catch { cfg = {}; }
    if (!tuningOn(cfg) || !tuningDue(r, now)) return null;
    const store = await (await import('./stats/store.mjs')).openStats(r);
    try {
      const { addTask } = await import('./task.mjs');
      return await tuningPass({ root: r, now, store, addTask, cfg });
    } finally { store.close(); }
  } catch { return null; }
}
