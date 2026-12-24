/**
 * harness/train-queue.mjs — who waits to land. One queue file a track: "studio" (the studio's own repository) and one for each
 * engine with a land command. An entry is { task, agent, branch, head, at, note } plus dir (a lane copy) and held / released
 * (harness/lane-release.mjs). A lane that may not land yet keeps its place and is left out: waitWhy says why.
 */
import fs from 'node:fs';
import path from 'node:path';
import { mainRoot } from './main-root.mjs';
import { withLandLock } from './worktree.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { hhmmUtc, parseUntil as parseWhen } from './helpers.mjs';

export const STUDIO = 'studio';
export const TRAIN_DIR = path.join('.studio', 'train');
export const queueFile = (root, track) => path.join(root, TRAIN_DIR, track === STUDIO ? 'queue.json' : `${track}-queue.json`);
export const readQueue = (root = mainRoot(), track = STUDIO) => {
  const q = readJson(queueFile(root, track), []);
  return Array.isArray(q) ? q : [];
};

/** Change a queue under its lock. */
export function editQueue(root, track, fn) {
  return withLandLock(
    root,
    () => {
      const q = readQueue(root, track);
      const r = fn(q);
      writeJson(queueFile(root, track), q);
      return r;
    },
    { name: `${track === STUDIO ? '' : `${track}-`}train-queue`, waitMs: 30000 },
  );
}
export const dequeue = (root, track, task) =>
  editQueue(root, track, (q) => {
    const i = q.findIndex((e) => e.task === task);
    return i >= 0 ? q.splice(i, 1)[0] : null;
  });

/** Every queue there is a file for, the studio's first. */
export function queuedTracks(root = mainRoot()) {
  let names = [];
  try {
    names = fs.readdirSync(path.join(root, TRAIN_DIR)).sort();
  } catch {
    return [];
  }
  const engines = names.map((n) => /^([a-z][a-z0-9-]{1,30})-queue\.json$/.exec(n)?.[1]).filter(Boolean);
  return [...(names.includes('queue.json') ? [STUDIO] : []), ...engines];
}
/** Did the owner release every one of these lanes at the commit it is at? */
export const allReleased = (root, lanes) => lanes.length > 0 && lanes.every((l) => holdsAt(root)[l.task]?.released === l.head);
/** Every waiting lane of every track: [{ ...entry, track }]. */
export const allQueued = (root = mainRoot()) => queuedTracks(root).flatMap((track) => readQueue(root, track).map((e) => ({ ...e, track })));
/** The track a task waits on, or null. */
export const trackOf = (root, task) => allQueued(root).find((e) => e.task === task)?.track || null;

const holdsAt = (root) => readJson(path.join(root, 'studio', 'task-holds.json'))?.tasks || {};
export const clock = (iso) => `${hhmmUtc(Date.parse(iso))} UTC`;

/** Why a task's hold record keeps its queued lane off trains ('' when it does not): a train hold or a time block. */
export function holdWhy(h, now = Date.now()) {
  const t = h?.trainHold;
  if (t && !(t.until && Date.parse(t.until) <= now))
    return `train hold by ${t.by}${t.why ? `: ${t.why}` : ''}${t.until ? ` (until ${clock(t.until)})` : ''}`;
  if (h?.until && Date.parse(h.until) > now) return `blocked until ${clock(h.until)}${h.why ? `: ${h.why}` : ''}`;
  return '';
}
export const hasHold = (root, task) => Boolean(holdsAt(root)[task]?.trainHold);

/** A queue entry that waits for the owner: held, and not released for the head it is at. */
export const heldNow = (e) => Boolean(e?.held) && !(e.released && e.released.head === e.head);

/** Why a waiting lane may not go in a train now, or ''. done: the ids of the tasks that are done. */
export function waitWhy(root, entry, { done = new Set(), riding = new Set() } = {}) {
  if (heldNow(entry))
    return `needs the owner (tier ${entry.held.tier}: ${String(entry.held.why).slice(0, 160)}; npm run task -- train release ${entry.task} --by <name>)`;
  const h = holdsAt(root)[entry.task];
  if (h?.held)
    return `held for landing by ${h.held.by || 'someone'}${h.held.why ? `: ${h.held.why}` : ''} (npm run task -- unhold ${entry.task} --by <name>)`;
  const off = holdWhy(h);
  if (off) return off;
  const after = (h?.after || []).filter((id) => !done.has(id) && !riding.has(id));
  return after.length ? `waits for ${after.join(', ')} (task after)` : '';
}

/** `train hold <ID> --why … [--until <time | 2h | 30m>] --by <name>`; `train release <ID>` lifts it. { ok, message }. */
export async function holdLane(root, { task, why = '', until = null, by = '', env = process.env }) {
  const th = await import('./task-hold.mjs');
  const refused =
    !task || !String(by).trim() || !String(why).trim()
      ? 'Usage: npm run task -- train hold <TASK_ID> --why "<text>" [--until <time | 2h | 30m>] --by <name>.'
      : th.holdRefusal(by, env);
  if (refused) return { ok: false, message: refused };
  const at = until ? parseWhen(until, { now: Date.now() }).ms : null;
  if (until && !(at > Date.now()))
    return { ok: false, message: '--until takes a time in the future (2026-10-22T09:00), or 2h or 30m from now; nothing was changed.' };
  if (!trackOf(root, task)) return { ok: false, message: `${task} is not queued for any train, so nothing was changed.` };
  const rec = {
    by: String(by).trim().slice(0, 60),
    why: String(why).trim().slice(0, 300),
    at: new Date().toISOString(),
    ...(at ? { until: new Date(at).toISOString() } : {}),
  };
  th.setHold(task, { trainHold: rec }, { by: rec.by, msg: `${rec.by} held ${task} off trains: ${rec.why}` });
  return {
    ok: true,
    message: `${task} is held: every train leaves it out and it keeps its place. npm run task -- train release ${task} --by <name> lifts it.`,
  };
}
export async function liftHold(root, { task, by = '', why = '', env = process.env }) {
  const th = await import('./task-hold.mjs');
  const o = await import('./overseer.mjs');
  const hold = holdsAt(root)[task]?.trainHold;
  // "It needs the owner" is meant: no session lifts it but an overseer that was given it, and that one only for some kinds.
  const session =
    hold?.ownerOnly && env.STUDIO_ROLE && !o.isOverseer(env) ? `Refused: ${task} waits for the owner, not for a session.` : '';
  const refused =
    th.holdRefusal(by, env) || session || o.refusal(task, { why, kinds: hold?.ownerOnly ? hold.kinds || [] : null, root, env });
  if (refused) return { ok: false, message: refused };
  // What the owner let go at this commit, the land may take: a judge that changed, a test that is gone.
  const head = hold?.weakening || null;
  th.setHold(task, { trainHold: null, released: head }, { by, msg: `${by} let ${task} back into trains` });
  o.decided('train-release', task, { why, undo: 'revert its commits in the game', root, env });
  return { ok: true, message: `${task} may land again: the next train takes it.` };
}
