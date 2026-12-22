#!/usr/bin/env node
/**
 * harness/dep-cleanup.mjs — the Line Producer's safe cleanup of stale waits and already-done parks (cleanupPass).
 *   a. An "after" link goes only when the harness added it for lane overlap (a task.hold event with meta.stack
 *      'shared-sim'), the gate is queued in a train, the two lanes no longer overlap, and the gate's diff shares no
 *      declared name, tag or word with the waiter. Any other link stays, with its reason.
 *   b. A parked task whose note says it is already done (already ported/landed/on main, nothing to do) is closed as
 *      done only when its done-condition (task done-when) passes on main. A string search of the code is no proof.
 *   c. Any open task whose work is on the target already is closed with the commit that carries it (harness/auto-close.mjs).
 * Each decision is one event (task.after.auto_removed, task.closed.already_done). Kept links are only returned.
 * At most once every 15 minutes (.studio/dep-cleanup.json). Board changes go through the board's own functions.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR, emitEvent, readRecentEvents } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { readHolds, setHold, heldForLanding, laneOf, laneList, lanesClash, inAnyTrain } from './task-hold.mjs';
import { mainRoot } from './worktree.mjs';
import { git, short8 } from './helpers.mjs';
import { engineRepo } from './engine-tracks.mjs';

export const CLEANUP_AGENT = 'line-producer';
export const CLEANUP_EVERY_MIN = 15;
export const ALREADY_DONE_PHRASES = ['already done', 'already ported', 'already landed', 'already on main', 'nothing to do'];
export const NO_PROOF = 'no done-condition or test proof can be run for it: a person decides';
const cleanupStateFile = () => path.join(STUDIO_STATE_DIR, 'dep-cleanup.json');
const short = (s, n) => String(s ?? '').replace(/\s+/g, ' ').slice(0, n);

/** Runs one fact; a throw or a null answer is a missing fact (the caller keeps the link). */
const fact = (name, fn) => {
  try { const v = fn(); return v === undefined ? { missing: `${name} gave no answer` } : { v }; }
  catch (e) { return { missing: `${name} failed (${e.message})` }; }
};

/**
 * Whether one after link may go. remove is true only when all four facts hold: the gate is in a train, the link is the
 * lane check's (deps.linkOrigin kind 'mechanical'), the lanes no longer overlap, and no shared name is found.
 */
export function afterLinkVerdict({ waiter, gate, deps = {} } = {}) {
  const keep = (why) => ({ remove: false, why, evidence: [] });
  // null is a real answer for the train check (not in a train); every other fact must have the right type.
  const train = fact('the train check', () => deps.inTrain(gate.id));
  if (train.missing) return keep(`the gate's train state is unknown: ${train.missing}`);
  if (!train.v) return keep(`${gate.id} is not waiting in a train`);
  const origin = fact('the link origin', () => deps.linkOrigin(waiter.id, gate.id));
  if (origin.missing || typeof origin.v?.kind !== 'string') {
    return keep(`the link's origin is unknown: ${origin.missing || 'no kind'}`);
  }
  if (origin.v.kind === 'unknown') return keep('the board does not record that the lane check added this link, so it stays');
  if (origin.v.kind !== 'mechanical') return keep(`the link was added by ${origin.v.by || 'someone'}, not by the lane check`);
  const lanes = fact('the lane check', () => deps.lanesOverlap(waiter, gate));
  if (lanes.missing || typeof lanes.v !== 'boolean') {
    return keep(`the lanes could not be compared: ${lanes.missing || 'not a yes or no'}`);
  }
  if (lanes.v) return keep(`${waiter.id} and ${gate.id} still share lanes`);
  const names = fact('the shared-name check', () => deps.sharedNames(waiter, gate));
  if (names.missing || !Array.isArray(names.v)) {
    return keep(`the shared names could not be checked: ${names.missing || 'not a list'}`);
  }
  if (names.v.length) {
    return keep(`a possible semantic dependency: ${gate.id} shares ${names.v.slice(0, 5).join(', ')} with ${waiter.id}`);
  }
  return {
    remove: true,
    why: `${gate.id} is queued in a train and ${waiter.id} waits only for a lane overlap that is gone`,
    evidence: [`in a train: ${train.v.why || 'yes'}`, 'added by the lane check (shared sim code)',
      'lanes no longer overlap', 'no shared declared name, tag or word'],
  };
}

/** Whether a parked task may close as already done: its note says so AND deps.doneCheck gives a proof on main. */
export async function alreadyDoneVerdict({ task = {}, deps = {} } = {}) {
  const note = String(task.note ?? [task.parked?.why, task.parked?.note].filter(Boolean).join(' '));
  const candidate = ALREADY_DONE_PHRASES.some((p) => note.toLowerCase().includes(p));
  if (!candidate) return { close: false, candidate: false, why: 'the park note does not say it is already done', evidence: [] };
  const r = await fact('the done-condition check', () => deps.doneCheck(task));
  if (r.missing) return { close: false, candidate: true, why: `${NO_PROOF} (${r.missing})`, evidence: [] };
  if (!r.v?.ok || !r.v.proof) return { close: false, candidate: true, why: r.v?.why || NO_PROOF, evidence: [] };
  return {
    close: true, candidate: true, why: 'parked as already done, and its done-condition passes on main',
    proof: r.v.proof, evidence: [r.v.proof],
  };
}

// Declared names and tag-like strings a diff adds.
const DECL = [
  /\b(?:class|struct|interface|enum|trait|type|function|def|fn)\s+([A-Za-z_$][\w$]*)/g,
  /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[=:]/g,
];
const QUOTED = /["'`]([A-Za-z][\w.:/-]{2,60})["'`]/g;
const isTag = (s) => /[:./-]|[a-z][A-Z]/.test(s);

/**
 * The declared names, and tag-like strings, that the added lines of a gate's diff share with the waiter's title, brief
 * and lane file basenames. Any hit is a possible semantic dependency. Pure: no git, no board.
 */
export function sharedNamesFrom({ addedLines = [], waiter = {} } = {}) {
  const names = new Map();
  for (const line of addedLines) {
    const text = String(line).replace(/^\+/, '');
    for (const re of DECL) for (const m of text.matchAll(re)) names.set(m[1].toLowerCase(), m[1]);
    for (const m of text.matchAll(QUOTED)) if (isTag(m[1])) names.set(m[1].toLowerCase(), m[1]);
  }
  const lanes = (waiter.lanes || []).map((l) => path.basename(String(l)).replace(/\.[a-z]+$/i, ''));
  const wordText = `${waiter.title || ''} ${waiter.brief || ''} ${lanes.join(' ')}`.toLowerCase();
  const words = new Set(wordText.split(/[^a-z0-9_$]+/).filter(Boolean));
  return [...names].filter(([k]) => k.length >= 3 && (words.has(k) || (isTag(k) && wordText.includes(k)))).map(([, v]) => v);
}

/** The git half of sharedNames: the lines a branch adds over its merge base with HEAD, checked against the waiter. */
export function sharedNamesIn({ repo, branch, waiter = {} } = {}) {
  const mb = git(repo, 'merge-base', branch, 'HEAD');
  if (mb.status !== 0 || !mb.stdout.trim()) throw new Error(`no merge base for ${branch}`);
  const d = git(repo, 'diff', '--unified=0', `${mb.stdout.trim()}..${branch}`);
  if (d.status !== 0) throw new Error(`no diff for ${branch}`);
  const addedLines = d.stdout.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++'));
  return sharedNamesFrom({ addedLines, waiter });
}

/** The train record of a gate: the train's queue entry (branch, head) and its engine; null when it is in no train. */
function trainRecordOf(id) {
  const tr = inAnyTrain(id);
  if (tr) return tr;
  const web = readJson(path.join(STUDIO_STATE_DIR, 'train', 'queue.json'), []);
  const e = Array.isArray(web) ? web.find((x) => x?.task === id) : null;
  return e ? { engine: null, branch: e.branch || null, head: e.head || null } : null;
}

function waiterText(w, dir = STUDIO_STATE_DIR) {
  let brief = '';
  try { brief = fs.readFileSync(path.join(dir, 'briefs', `${w.id}.md`), 'utf8'); } catch { /* no brief */ }
  return { title: w.title || '', brief, lanes: laneList(laneOf(w.id)) };
}

/** Default inTrain: the gate is queued for a train (not held by a person). { why } or null. */
export function inTrainOf(gateId) {
  const h = heldForLanding(gateId);
  return h?.via === 'train' ? h : null;
}

/** Default linkOrigin: the newest task.hold event that put the gate in the waiter's list says who added it. */
export function linkOriginOf(waiterId, gateId, events = readRecentEvents(20000)) {
  const re = new RegExp(`\\b${String(gateId).replace(/[^\w-]/g, '')}\\b`);
  const hit = events.filter((e) => e.type === 'task.hold' && e.task === waiterId
    && ((Array.isArray(e.meta?.after) && e.meta.after.includes(gateId)) || re.test(e.msg || ''))).pop();
  if (!hit) return { kind: 'unknown' };
  if (hit.meta?.stack === 'shared-sim') return { kind: 'mechanical' };
  return { kind: 'person', by: hit.agent || 'someone' };
}

/** Default lanesOverlap: a missing lane is the whole game, so it overlaps. */
export function lanesOverlapOf(waiter, gate, events = readRecentEvents(20000)) {
  const a = laneOf(waiter.id, events);
  const b = laneOf(gate.id, events);
  if (!a || !b) return true;
  return lanesClash(a, b);
}

/** Default sharedNames: the gate's train branch against the waiter (throws when the branch is not on record). */
export function sharedNamesOf(waiter, gate, root = mainRoot()) {
  const tr = trainRecordOf(gate.id);
  if (!tr?.branch) throw new Error(`${gate.id}'s branch is not on the train record`);
  const repo = tr.engine ? engineRepo(tr.engine, { root }) : root;
  if (!repo) throw new Error(`no repository for the ${tr.engine} train`);
  return sharedNamesIn({ repo, branch: tr.branch, waiter: waiterText(waiter) });
}

/**
 * Default doneCheck: the task's done-condition (task done-when) run on main's HEAD, the board's own check. No
 * done-condition: no proof. The task's own commits are not judged (done-check.mjs judges those, not main).
 */
export async function doneCheckOf(task, root = mainRoot()) {
  const cmd = readHolds()[task.id]?.doneWhen?.cmd;
  if (!cmd) return { ok: false, why: NO_PROOF };
  const head = git(root, 'rev-parse', 'HEAD').stdout.trim();
  if (!head) return { ok: false, why: NO_PROOF };
  const { runDoneCondition } = await import('./done-check.mjs');
  const r = runDoneCondition(cmd, { repo: root, head, root });
  if (r.couldNotRun) return { ok: false, why: r.why };
  if (!r.ok) return { ok: false, why: `the done-condition failed on main: ${r.why}` };
  return { ok: true, proof: `"${cmd}" exited 0 on main at ${short8(head)}` };
}

/**
 * One cleanup pass. act false computes the verdicts and changes nothing; act true applies them and emits one event per
 * decision. Returns { removed, closed, kept, throttled }; never throws. At most once every 15 minutes when acting.
 */
export async function cleanupPass({ root = mainRoot(), now = Date.now(), deps = {}, act = true } = {}) {
  const out = { removed: [], closed: [], kept: [], throttled: false };
  const T = await import('./task.mjs');
  const D = {
    inTrain: inTrainOf,
    linkOrigin: (w, g) => linkOriginOf(w, g),
    lanesOverlap: (w, g) => lanesOverlapOf(w, g),
    sharedNames: (w, g) => sharedNamesOf(w, g, root),
    doneCheck: (t) => doneCheckOf(t, root),
    queue: () => T.parseNextQueue(),
    holds: () => readHolds(),
    clearAfter: (id, gate) => {
      const next = (readHolds()[id]?.after || []).filter((x) => x !== gate);
      setHold(id, { after: next.length ? next : null }, { by: CLEANUP_AGENT });
    },
    closeTask: (id, note) => { T.closeOutsideTask(id, note, CLEANUP_AGENT); setHold(id, { parked: null }); },
    emit: (ev) => { try { emitEvent(ev); } catch { /* a record, never a blocker */ } },
    stateFile: cleanupStateFile(),
    ...deps,
  };
  const st = readJson(D.stateFile, {}) || {};
  const last = Date.parse(st.at || '');
  if (act && Number.isFinite(last) && now - last < CLEANUP_EVERY_MIN * 60000) return { ...out, throttled: true };
  const q = await D.queue();
  const holds = await D.holds();
  const open = [...q.inProgress, ...q.backlog];
  const doneIds = new Set(q.done.map((t) => t.id));
  const byId = new Map([...open, ...q.done].map((t) => [t.id, t]));
  for (const w of open) {
    for (const gid of holds[w.id]?.after || []) {
      const gate = byId.get(gid);
      if (!gate || doneIds.has(gid)) continue; // not on the board, or no longer waiting
      const v = afterLinkVerdict({ waiter: w, gate, deps: D });
      if (!v.remove) { out.kept.push({ task: w.id, gate: gid, why: v.why }); continue; }
      const proof = v.evidence.join('; ');
      try {
        if (act) {
          await D.clearAfter(w.id, gid);
          D.emit({ type: 'task.after.auto_removed', agent: CLEANUP_AGENT, task: w.id, to: 'producer', status: 'ok',
            msg: short(`${w.id} no longer waits for ${gid}: ${v.why}`, 300), meta: { gate: gid, why: v.why, proof } });
        }
        out.removed.push({ task: w.id, gate: gid, why: v.why, evidence: v.evidence });
      } catch (e) { out.kept.push({ task: w.id, gate: gid, why: `could not apply the removal: ${e.message}` }); }
    }
    const p = holds[w.id]?.parked;
    if (!p) continue;
    const pv = await alreadyDoneVerdict({ task: { id: w.id, title: w.title, parked: p }, deps: D });
    if (!pv.close) { if (pv.candidate) out.kept.push({ task: w.id, gate: null, why: pv.why }); continue; }
    try {
      if (act) {
        await D.closeTask(w.id, short(`already done on main: ${pv.proof}`, 240));
        D.emit({ type: 'task.closed.already_done', agent: CLEANUP_AGENT, task: w.id, to: 'producer', status: 'ok',
          msg: short(`${w.id} closed as already done: ${pv.proof}`, 300), meta: { gate: null, why: pv.why, proof: pv.proof } });
      }
      out.closed.push({ task: w.id, why: pv.why, proof: pv.proof });
    } catch (e) { out.kept.push({ task: w.id, gate: null, why: `could not close it: ${e.message}` }); }
  }
  if (act) writeJson(D.stateFile, { at: new Date(now).toISOString(), removed: out.removed.length, closed: out.closed.length });
  return out;
}

/** The cleanup pass for the Line Producer's status: the pass's slim result, or { error } when it throws; never throws. */
export async function depCleanStatus({ now, act, deps = {} } = {}) {
  try {
    const d = await cleanupPass({ now, act, deps });
    if (act !== false && !d.throttled) {
      const pass = deps.landed || (await import('./auto-close.mjs')).landedPass;
      const r = await pass({ root: mainRoot(), by: CLEANUP_AGENT });
      d.closed.push(...r.closed.map((x) => ({ task: x.task, why: x.why, proof: x.commit })));
      d.kept.push(...r.kept.map((x) => ({ task: x.task, gate: null, why: `landed, still open: ${x.why}` })));
    }
    return d && !d.error
      ? { removed: d.removed, closed: d.closed, kept: d.kept.slice(0, 20), throttled: d.throttled }
      : d;
  } catch (e) { return { error: e.message }; }
}
