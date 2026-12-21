/**
 * harness/train-hold.mjs — 3.20 (h): hold a queued lane off trains without stopping its builders.
 *   npm run task -- train hold <ID> --why "…" [--until <ISO | 2h | 30m>] --by <name> [--engine <x>]
 *   npm run task -- train release <ID> --by <name>
 * The hold is holds[<ID>].trainHold in studio/task-holds.json. Every pick reads it (holdWhy): the lane keeps its place
 * in the queue and takes no seat. A time block (`task block --until <time>`) keeps a queued lane off trains the same way.
 * Events: task.train.hold, task.train.release, task.train.hold_lifted (--until passed). After a person's cancel the
 * automatic start of an engine train waits engines.<x>.cancelGapMin (default 2) minutes (cancelGap).
 * 3.30: npm run task -- train decide <train> --hold T-a,T-b [--restart] --by <name> --why "…" [--engine <x>]: the
 * overseer's answer in a running train's window (engines.<x>.overseerWindowMin), one `decision` event; waitDecision.
 * 3.31: after the window `train decide` holds at once; --restart cancels and starts one new train. 3.40: stale decisions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson, writeJson, sleepMs, withFileLock } from './fsafe.mjs';
import { hhmmUtc, parseUntil as parseWhen, stormGuardOn } from './helpers.mjs';
import { signal as emitSignal } from './signals.mjs';

const holdsAt = (root) => readJson(path.join(root, 'studio', 'task-holds.json'))?.tasks || {};
export const clock = (iso) => `${hhmmUtc(Date.parse(iso))} UTC`;

/** Why a task's hold record keeps its queued lane off trains ('' when it does not): a train hold or a time block. */
export function holdWhy(h, now = Date.now()) {
  const t = h?.trainHold;
  if (t && !(t.until && Date.parse(t.until) <= now)) return `train hold by ${t.by}${t.why ? `: ${t.why}` : ''}${t.until ? ` (until ${clock(t.until)})` : ''}`;
  if (h?.until && Date.parse(h.until) > now) return `blocked until ${clock(h.until)}${h.why ? `: ${h.why}` : ''}`;
  return '';
}
export const heldAt = (root, task, now = Date.now()) => holdWhy(holdsAt(root)[task], now);

/** `2h`, `30m` (from now) or a time in the future: an ISO string, else null. */
export const parseUntil = (v, now = Date.now()) => { const p = parseWhen(v, { now }); return p.ms > now ? new Date(p.ms).toISOString() : null; };

/** Where the task is queued: 'web' or an engine name (the one asked for, else the first queue that has it). */
function queuedOn(root, task, engine) {
  const dir = path.join(root, '.studio', 'train');
  const has = (f) => { const q = readJson(path.join(dir, f)); return Array.isArray(q) && q.some((e) => e?.task === task); };
  if (engine) return has(`${engine}-queue.json`) ? engine : null;
  let names = [];
  try { names = fs.readdirSync(dir).sort(); } catch { /* none */ }
  if (has('queue.json')) return 'web';
  return names.map((n) => /^([a-z][a-z0-9-]{1,30})-queue\.json$/.exec(n)?.[1]).find((e) => e && has(`${e}-queue.json`)) || null;
}

async function mayHold(by, env) {
  const { holdRefusal } = await import('./task-hold.mjs');
  const r = holdRefusal(by, env);
  return r ? r.replace('hold a lane', 'hold a lane off trains').replace('holds lanes', 'holds lanes off trains') : '';
}

/** `train hold`: { ok, message }. */
export async function holdLane(root, { task, engine = null, why = '', until = null, by = '', env = process.env, now = Date.now() } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  const reason = String(why || '').trim().slice(0, 300);
  if (!task || !who || !reason) return { ok: false, message: 'Usage: npm run task -- train hold <TASK_ID> --why "<text>" [--until <time | 2h | 30m>] --by <name> [--engine <x>].' };
  const refused = await mayHold(who, env);
  if (refused) return { ok: false, message: refused };
  const stamp = until === null || until === undefined || until === true ? null : parseUntil(until, now);
  if (until !== null && until !== undefined && !stamp) return { ok: false, message: '--until takes a time in the future (2026-10-22T09:00), or 2h or 30m from now; nothing was changed.' };
  const where = queuedOn(root, task, engine);
  if (!where) return { ok: false, message: `${task} is not queued for ${engine ? `the ${engine} train` : 'any train'}, so nothing was changed (npm run task -- train status lists the queue).` };
  const { setHold } = await import('./task-hold.mjs');
  setHold(task, { trainHold: { by: who, why: reason, at: new Date(now).toISOString(), engine: where, ...(stamp ? { until: stamp } : {}) } });
  const msg = `${who} held ${task} off the ${where} train${stamp ? ` until ${clock(stamp)}` : ''}: ${reason}`;
  try { emitEvent({ type: 'task.train.hold', agent: who, task, to: 'producer', status: 'warn', msg, meta: { engine: where, until: stamp, why: reason, ...(await import('./beta-mode.mjs')).whoActed(who, { env, root }) } }); } catch { /* the hold stands */ }
  return { ok: true, message: `${task} is held: every ${where} train leaves it out, it keeps its place in the queue and its builders may still work on it${stamp ? `; it lifts by itself at ${clock(stamp)}` : ''}. npm run task -- train release ${task} --by <name> lifts it.` };
}

/** True when the task carries a train hold (live or run out), for the `train release` command. */
export const hasHold = (root, task) => Boolean(holdsAt(root)[task]?.trainHold);

/** `train release`: { ok, message }. */
export async function releaseLane(root, { task, by = '', env = process.env } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  if (!task || !who) return { ok: false, message: 'Usage: npm run task -- train release <TASK_ID> --by <name>.' };
  const t = holdsAt(root)[task]?.trainHold;
  // 3.40 (t): an owner-only hold (a weakened test in an engine repo) is released by the owner's key or a person's own terminal.
  if (t?.ownerOnly) {
    const tr = await import('./train.mjs');
    const stand = tr.standInReleases(root, { by: who, env });
    const refusal = stand ? `Refused: ${(await import('./owner-acts.mjs')).standInNeverWhy(`weakened tests in the engine repo: ${t.first || 'held for the owner'}`)}.` : tr.releaseRefusal({ by: who, permission: '', env });
    if (refusal) return { ok: false, message: `${refusal} Nothing was released.` };
  }
  const refused = await mayHold(who, env);
  if (refused) return { ok: false, message: refused };
  if (!t) return { ok: false, message: `${task} has no train hold, so nothing was changed.` };
  const { setHold } = await import('./task-hold.mjs');
  setHold(task, { trainHold: null });
  // 3.40 (a): a decision's hold released as wrong takes its "land alone" mark with it (unless the lane was queued alone).
  if (t.ownRed?.decided && !t.ownRed.alone) { try { (await import('./unity-train.mjs')).clearAlone(root, task, t.engine || 'unity'); } catch { /* the hold is released */ } }
  try { emitEvent({ type: 'task.train.release', agent: who, task, to: 'producer', status: 'ok', msg: `${who} released ${task} from its train hold (set by ${t.by}${t.why ? `: ${t.why}` : ''}): the next train takes it`, meta: { engine: t.engine || null } }); } catch { /* the release stands */ }
  return { ok: true, message: `${task} is released: the next train takes it.` };
}

/** 5.1.5: a land-alone mark lasts this long after it is set, unless the caller gives its own expiry. */
export const ALONE_HOURS = 48;

/** 5.1.5: the aloneUntil ISO time for a mark set at `now`: the caller's own `until` when it parses, else ALONE_HOURS later. */
export function aloneExpiry(now = Date.now(), until = null) {
  const own = until ? Date.parse(until) : NaN;
  return new Date(Number.isFinite(own) ? own : now + ALONE_HOURS * 3600000).toISOString();
}

/** 5.1.5: a land-alone mark has expired: aloneUntil is past, or its set time (aloneAt, else the hold's at) is over ALONE_HOURS old. */
export function aloneStale(mark, now = Date.now()) {
  if (!mark) return false;
  if (mark.aloneUntil) return Date.parse(mark.aloneUntil) <= now;
  const at = Date.parse(mark.aloneAt || mark.at || '');
  return Number.isFinite(at) && now - at > ALONE_HOURS * 3600000;
}

/** 5.1.5: the `train status` line for a stale mark ('' for one that is not stale). */
export function aloneLine(mark, now = Date.now()) {
  if (!aloneStale(mark, now)) return '';
  const at = Date.parse(mark.aloneAt || mark.at || '');
  const until = mark.aloneUntil ? Date.parse(mark.aloneUntil) : at + ALONE_HOURS * 3600000;
  const ago = Number.isFinite(at) ? `${Math.round((now - at) / 3600000)} h ago` : 'at an unknown time';
  const cmd = `npm run task -- train unalone ${mark.task || '<TASK_ID>'} --by <name> --why "<text>"`;
  return `land-alone mark is stale (set by ${mark.aloneBy || 'a person'} ${ago}, expired ${clock(new Date(until).toISOString())}): ${cmd}`;
}

/**
 * 3.40 (s2) `train unalone`: takes back a land-alone mark the train set (the queue entry's aloneBy 'train'), never a
 * person's (--alone, the task's record, a decision) nor a hold. A person's own terminal or the owner's stand-in only.
 */
export async function unaloneLane(root, { task, engine = 'unity', by = '', why = '', env = process.env, now = Date.now() } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  const reason = String(why || '').trim().slice(0, 300);
  if (!stormGuardOn(env)) return { ok: false, message: 'train unalone needs STUDIO_STORM_GUARD (it is off); nothing was changed.' };
  if (!task || !who || !reason) return { ok: false, message: 'Usage: npm run task -- train unalone <TASK_ID> --by <name> --why "<text>" [--engine <x>].' };
  if (String(env.STUDIO_TASK_PIN || '').trim()) return { ok: false, message: 'Refused: a session pinned to a task is an agent. Only a person in their own terminal, or the owner\'s stand-in, takes back a train\'s land-alone mark; nothing was changed.' };
  const tr = await import('./train.mjs');
  const no = tr.standInReleases(root, { by: who, env }) ? '' : tr.releaseRefusal({ by: who, permission: '', env });
  if (no) return { ok: false, message: `${no.replace(/\s*Landing a tier-C.*$/s, '')} Only a person in their own terminal, or the owner's stand-in, takes back a train's land-alone mark; nothing was changed.` };
  const ut = await import('./unity-train.mjs');
  const e = ut.readUnityQueue(root, engine).find((x) => x.task === task);
  if (!e?.alone) return { ok: false, message: `${task} is ${e ? 'not marked to land alone' : `not queued for the ${engine} train`}, so nothing was changed.` };
  // 5.1.5: the train's own marks, and any mark whose expiry has passed (whoever set it), may be taken back.
  const at = holdsAt(root)[task]?.trainHold?.at;
  const stale = aloneStale({ ...e, at }, now);
  if (e.aloneBy !== 'train' && !stale) {
    return { ok: false, message: `${task}'s land-alone mark was not set by the train and has not expired `
      + '(a person\'s --alone, the task\'s own record, a decision, or a mark that does not record who set it): '
      + 'train unalone takes back the train\'s own marks and expired ones; nothing was changed.' };
  }
  if (!ut.clearAlone(root, task, engine, (x) => x.aloneBy === 'train' || aloneStale({ ...x, at }, now))) {
    return { ok: false, message: `${task}'s land-alone mark could not be cleared; nothing was changed.` };
  }
  try {
    const dl = await import('./decisions-log.mjs');
    const evidence = `the ${engine} train's land-alone mark taken back (${stale ? 'expired' : 'the train\'s own'}); holds untouched`;
    dl.logDecision({ action: 'train unalone', subject: task, by: who, as: dl.asCaller(null, env), why: reason, evidence, root });
  } catch { /* the queue is the record */ }
  return { ok: true, message: `${task} no longer lands alone: the next ${engine} train may batch it${heldAt(root, task) ? ` once its hold is lifted (${heldAt(root, task)})` : ''}.` };
}

/** Clear the holds whose --until has passed, one task.train.hold_lifted event each. Returns the tasks. */
export async function liftExpired(root, now = Date.now()) {
  const due = Object.entries(holdsAt(root)).filter(([, h]) => h?.trainHold?.until && Date.parse(h.trainHold.until) <= now);
  if (!due.length) return [];
  const { setHold } = await import('./task-hold.mjs');
  for (const [task, h] of due) {
    setHold(task, { trainHold: null });
    try { emitEvent({ type: 'task.train.hold_lifted', agent: 'train', task, to: 'producer', status: 'ok', msg: `${task}: the train hold by ${h.trainHold.by} ran out at ${clock(h.trainHold.until)}; the next train takes it`, meta: { engine: h.trainHold.engine || null } }); } catch { /* lifted */ }
  }
  return due.map(([t]) => t);
}

/** After a person's cancel, the automatic start waits cancelGapMin: { until, by } while it does, else null. */
export function cancelGap(root, engine, cfg = {}, now = Date.now()) {
  const c = readJson(path.join(root, '.studio', 'train', `${engine}-cancel.json`));
  const gap = Number(cfg?.cancelGapMin ?? 2);
  const at = Date.parse(c?.at || '');
  if (!Number.isFinite(at) || !Number.isFinite(gap) || gap <= 0 || at + gap * 60000 <= now) return null;
  return { until: new Date(at + gap * 60000).toISOString(), by: c.by || 'a person' };
}
export const cancelGapWhy = (g) => `auto-start waits until ${clock(g.until)} after the cancel by ${g.by}; a person's train start is not held`;

// ---- 3.30: the overseer's decision in a red train's window ----
const decideFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-decide.json`);

const windowFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-window.json`);
const cancelFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-cancel.json`);
export const ackFile = (root, engine) => path.join(root, '.studio', 'train', `${engine}-ack.json`);

/** Post an overseer heartbeat `ack` extending an open decision window by `extendMin` minutes (LIB-008). */
export function ackOverseerWindow(root, { engine = 'unity', train, by = 'overseer', extendMin = 12, now = Date.now() } = {}) {
  const rec = { train, by, extendMin: Math.max(0.001, Number(extendMin) || 12), at: new Date(now).toISOString(), consumed: false };
  decideLock(root, () => writeJson(ackFile(root, engine), rec));
  return rec;
}
const decideLock = (root, fn) => withFileLock('train-decide', fn, { dir: path.join(root, '.studio', 'locks') });
const cancelledFor = (root, engine, train) => {
  const c = readJson(cancelFile(root, engine));
  return c && (!c.train || c.train === train) ? c : null;
};

/** 3.31: the open window of `train`: { train, until, tests } while its `until` has not passed, else null (no file, or one a dead train left). */
export function windowOpen(root, engine, train, now = Date.now()) {
  const w = readJson(windowFile(root, engine));
  return w?.train === train && Date.parse(w.until) > now ? w : null;
}

/**
 * 3.40 (a): a decision for `train` that was never taken lapses once the train moves past its window: marked stale (never
 * applied later), one task.train.<x>.decision_stale event naming who decided and why it lapsed. The decision, or null.
 */
export function staleDecision(root, engine, train, why) {
  const d = decideLock(root, () => {
    const cur = readJson(decideFile(root, engine));
    if (cur?.train !== train || cur.taken || cur.stale) return null;
    writeJson(decideFile(root, engine), { ...cur, stale: { at: new Date().toISOString(), why } });
    return cur;
  });
  if (!d) return null;
  try { emitEvent({ type: `task.train.${engine}.decision_stale`, agent: d.by, to: 'producer', status: 'warn', msg: `train ${train}: ${d.by}'s decision (hold ${d.hold.join(', ')}${d.restart ? ', restart' : ''}) was not applied and never will be: ${why}`, meta: { train, by: d.by, hold: d.hold, restart: Boolean(d.restart), why } }); } catch { /* the file says it */ }
  return d;
}

/**
 * The running train polls the decision file (1 s) until `minutes` pass; a decision for `train` not yet taken is taken. The
 * window record (its tests and lanes) stands meanwhile. 3.40 (a): one left from an earlier window, or one that names no lane
 * of this window, is stale, not taken; so is one that comes in as the window closes.
 */
export function waitDecision(root, engine, train, minutes, tests = [], lanes = [], { maxExtendMin = 60, pollMs = 1000 } = {}) {
  const start = Date.now();
  let end = start + minutes * 60000;
  const hardEnd = start + (minutes + Math.max(0, maxExtendMin)) * 60000;
  decideLock(root, () => {
    staleDecision(root, engine, train, 'it was made in an earlier window, which the train had passed');
    writeJson(windowFile(root, engine), { train, until: new Date(end).toISOString(), tests, lanes });
  });
  try {
    for (;;) {
      const c = cancelledFor(root, engine, train);
      if (c) return { cancelled: true, by: c.by || 'a person', why: c.why || '', train: c.train || train };
      const hit = decideLock(root, () => {
        const ack = readJson(ackFile(root, engine));
        if (ack && ack.train === train && !ack.consumed) {
          const baseMs = Date.parse(ack.at || '') || Date.now();
          const next = Math.min(hardEnd, Math.max(end, baseMs + (Number(ack.extendMin) || minutes) * 60000));
          if (next > end) {
            end = next;
            writeJson(windowFile(root, engine), { train, until: new Date(end).toISOString(), tests, lanes, extendedBy: ack.by || 'overseer' });
          }
          writeJson(ackFile(root, engine), { ...ack, consumed: true });
        }
        const d = readJson(decideFile(root, engine));
        if (d?.train === train && !d.taken && !d.stale) {
          if (lanes.length && !d.hold.some((t) => lanes.includes(t))) {
            staleDecision(root, engine, train, `it names no lane of this window (${lanes.join(', ')})`);
          } else {
            writeJson(decideFile(root, engine), { ...d, taken: new Date().toISOString() });
            return d;
          }
        }
        return null;
      });
      if (hit) return hit;
      if (Date.now() >= end) return null;
      sleepMs(Math.min(pollMs, Math.max(10, end - Date.now())));
    }
  } finally {
    decideLock(root, () => {
      try { fs.rmSync(windowFile(root, engine), { force: true }); } catch { /* until has passed anyway */ }
      try { fs.rmSync(ackFile(root, engine), { force: true }); } catch {}
      staleDecision(root, engine, train, 'it came in as the window closed');
    });
  }
}

/** `train decide`: { ok, message }. In the window the train takes it; after it, this does the work (hold, and with --restart the cancel and a new train). */
export async function decideTrain(root, { train, hold = [], restart = false, by = '', why = '', engine = 'unity', env = process.env } = {}) {
  const who = String(by || '').trim().slice(0, 60);
  const reason = String(why || '').trim().slice(0, 300);
  const ids = [...new Set(hold.map((x) => String(x).trim()).filter(Boolean))];
  if (!train || !ids.length || !who || !reason) return { ok: false, message: 'Usage: npm run task -- train decide <train id> --hold T-a,T-b [--restart] --by <name> --why "<text>" [--engine <x>].' };
  const refused = await mayHold(who, env);
  if (refused) return { ok: false, message: refused };
  const ut = await import('./unity-train.mjs');
  const run = ut.runningUnityTrain(root, engine);
  const inRun = run?.id === train ? run.lanes || [] : [];
  const log = async (evidence) => { try { const dl = await import('./decisions-log.mjs'); dl.logDecision({ action: 'train decide', subject: train, by: who, as: dl.asCaller(null, env), why: reason, evidence: `${evidence} (${engine} train)`, root }); } catch { /* the file or the hold is the decision */ } };
  const winRes = decideLock(root, () => {
    const w = windowOpen(root, engine, train);
    if (!w || run?.id !== train) return null;
    // 3.40 (a): the window's own batch (a lane an earlier decision held has left it).
    const inWin = Array.isArray(w.lanes) && w.lanes.length ? w.lanes : inRun;
    const out = ids.filter((t) => !inWin.includes(t));
    if (out.length) return { err: `${out.join(', ')} ${out.length === 1 ? 'is' : 'are'} not in the batch of train ${train}'s open window (${inWin.join(', ') || 'no lane'}): a lane an earlier decision held has left it already, so nothing was decided.` };
    writeJson(decideFile(root, engine), { train, engine, hold: ids, restart: Boolean(restart), by: who, why: reason, at: new Date().toISOString() });
    return { ok: true };
  });
  if (winRes?.err) return { ok: false, message: winRes.err };
  if (winRes?.ok) {
    await log(`hold ${ids.join(', ')}${restart ? '; restart' : ''}`);
    return { ok: true, message: `Train ${train} takes it at its next look (within a second while it waits): ${ids.join(', ')} held off trains and landing alone next time; ${restart ? 'the train ends and the rest start at once in a new train' : 'the rest go on in this train'}.` };
  }
  // The window is closed (or never opened): nothing waits for this answer, so do it now.
  if (run && run.id !== train) return { ok: false, message: `No ${engine} train ${train} is running (${run.id} is), so nothing was decided.` };
  const bad = ids.filter((t) => !inRun.includes(t) && !queuedOn(root, t, engine));
  if (bad.length) return { ok: false, message: `${bad.join(', ')} ${bad.length === 1 ? 'is' : 'are'} neither in train ${train} nor queued for the ${engine} train, so nothing was decided.` };
  if (restart && run) {
    const may = await (await import('./engine-train-control.mjs')).mayControl({ by: who, env, root, what: `cancel the ${engine} train` });
    if (!may.ok) return { ok: false, message: `Not decided: --restart ends the train, and ${may.why}` };
  }
  const heads = new Map((ut.readUnityQueue(root, engine) || []).map((e) => [e.task, e.head]));
  for (const t of ids) ut.holdOwnLane(root, engine, t, { why: `held by ${who}'s decision (train decide): ${reason}`, head: heads.get(t) || null, train, decided: who });
  await log(`hold ${ids.join(', ')}${restart ? '; restart' : ''}; applied at once (window closed)`);
  const held = `${ids.join(', ')} held off trains and marked to land alone${ids.some((t) => !inRun.includes(t)) && run ? ` (${ids.filter((t) => !inRun.includes(t)).join(', ')} queued, not in train ${train})` : ''}`;
  const after = 'the window had closed, so nothing waited for the answer';
  if (!run) return { ok: true, message: `${held}: ${after}; no ${engine} train is running, so nothing was ended and the next train leaves them out.` };
  if (!restart) return { ok: true, message: `${held}: ${after}. Train ${train} goes on with these lanes as it is running; the hold applies from the next train. --restart ends it and starts a new train without them.` };
  const c = await (await import('./engine-train-control.mjs')).cancelEngineTrain(root, { engine, by: who, why: `train decide --restart: ${reason}`, env });
  if (!c.ok) return { ok: false, message: `${held}, but train ${train} was NOT ended: ${c.message}` };
  const left = (await import('./train-restart.mjs')).restartBatch({ running: inRun, held: restartHeld({ root, running: inRun, held: ids }), queued: inRun.filter((t) => queuedOn(root, t, engine)) });
  const st = (await import('./line-producer.mjs')).startEngineTrain(root, engine, env, null, left);
  return { ok: true, message: `${held}: ${after}. Train ${train} is cancelled and one new ${engine} train (pid ${st.pid}) takes the rest without them.` };
}

/** The lanes a restart leaves out: `held` plus every lane of the running batch that carries a live hold (a left-out lane too). */
export function restartHeld({ root, running = [], held = [], now = Date.now() } = {}) {
  return [...new Set([...held, ...running.filter((t) => heldAt(root, t, now))])];
}

/**
 * A lane the narrowing left out goes on the same hold as a lane whose own tests are red (holdOwnLane: held off trains,
 * landing alone next time), so a restart cannot take it back. lanes: [{ task, head }]. deps.hold(task, opts) returns ''
 * or why it failed; deps.signal records `left_out_held`. { held: [task], failed: [{ task, why }] }; a held lane is skipped.
 */
export async function holdLeftOut(root, engine, { train = null, lanes = [], why = '', now = Date.now() } = {}, deps = {}) {
  const hold = deps.hold || (async (...a) => (await import('./unity-train.mjs')).holdOwnLane(root, engine, ...a));
  const say = deps.signal || emitSignal;
  const out = { held: [], failed: [] };
  for (const l of lanes) {
    if (heldAt(root, l.task, now)) continue;
    const reason = `left out by the narrowing of train ${train}${why ? `: ${why}` : ''}`;
    const bad = await hold(l.task, { why: reason, head: l.head || null, train });
    if (bad) { out.failed.push({ task: l.task, why: String(bad) }); continue; }
    out.held.push(l.task);
    say('left_out_held', { engine, train, task: l.task, why: reason }, { task: l.task });
  }
  return out;
}

/** The last decision, for `train status` (12 h). */
export function decideLine(root, engine, now = Date.now()) {
  const d = readJson(decideFile(root, engine));
  if (!d?.at || now - Date.parse(d.at) > 12 * 3600000) return '';
  return `Overseer decision on train ${d.train} (${clock(d.at)}, by ${d.by}): hold ${d.hold.join(', ')}${d.restart ? ', restart' : ''}: ${d.why}; ${d.stale ? `STALE, never applied: ${d.stale.why}` : d.taken ? `taken at ${clock(d.taken)}` : 'not taken yet'}.`;
}
