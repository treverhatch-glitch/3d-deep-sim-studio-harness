#!/usr/bin/env node
/**
 * harness/dispatcher-authority.mjs — what the dispatcher (the scheduled role, harness/dispatcher-watch.mjs) may decide
 * without a person, one pass per scheduled run (`npm run dispatch`; `--dry-run` decides and changes nothing):
 *   a. a proven no-op: a backlog task whose newest hand-back facts say 0 changed files and whose done-condition (task
 *      done-when) passes on main is closed, with a task.closed.noop event and a job_records row (verified_outcome noop);
 *   b. a follow-up proposal (studio/proposed.json) that splits its parent task's lane folder, inside that lane and
 *      touching no protected file, is promoted; one that touches a protected file is left for the owner or stand-in;
 *   c. a Producer ask nobody answered, already escalated and older than dispatcher.requeueAfterMin (120), is requeued
 *      to the Producer once with its age. An ask about permissions, protected files or spending is never touched.
 * studio/game.json `"dispatcher": { "authority": false }` turns all three off. State: .studio/dispatcher-authority.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';

export const DISPATCHER_AGENT = 'dispatcher';
const MIN = 60000;
const CAP = 6;
const OWNER_ASK = new RegExp(['\\b(permission|allow(?:list|ed)?|grant|protected|re-?pin|approv(?:e|al)|sign|keys?|tokens?',
  'credentials?|secrets?|spend(?:ing)?|budget|cost|pay|paid|purchase|buy|price|\\$\\d)'].join('|'), 'i');
const ZERO_CHANGED = /^- Changed files since \S+ \(0\)/m;

/** The dispatcher section of studio/game.json: { on, requeueAfterMin }. */
export function authorityConf(root) {
  const d = readJson(path.join(root, 'studio', 'game.json'), {})?.dispatcher || {};
  const after = Number(d.requeueAfterMin);
  return { on: d.authority !== false, requeueAfterMin: after > 0 ? after : 120 };
}

const slash = (p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '');
const trim = (p) => slash(p).replace(/\/+$/, '');
const under = (p, dir) => trim(p) === trim(dir) || trim(p).startsWith(`${trim(dir)}/`);
const literalHead = (g) => slash(g).split(/[*?[{]/)[0];

/** Is a path (a file, or a folder: everything under it) covered by a protected glob? */
export function touchesProtected(p, globs, globRe) {
  const f = slash(p).replace(/\/+$/, '');
  return globs.some((g) => {
    const re = globRe(g);
    if (re.test(f)) return true;
    const head = literalHead(g);
    if (head && head.startsWith(`${f}/`)) return true;
    const last = slash(g).split('/').pop();
    return Boolean(last && !/[*?]/.test(last) && re.test(`${f}/${last}`));
  });
}

/** The verdict on one proposal: { kind: 'accept' | 'owner' | 'skip', why }. lanes: the parent's lane entries. */
export function splitVerdict(p, { parentLane = [], globs = [], globRe }) {
  const m = p?.meta || {};
  const parent = m.splitOf || m.causedBy || m.fixOf || (Array.isArray(m.after) ? m.after[0] : m.after) || null;
  const paths = String([m.lane, Array.isArray(m.paths) ? m.paths.join(',') : m.paths].filter(Boolean).join(','))
    .split(',').map((x) => x.trim()).filter(Boolean);
  if (!parent || !paths.length) return { kind: 'skip', why: 'not a folder split (no parent task or no paths)' };
  if (paths.some((x) => touchesProtected(x, globs, globRe))) return { kind: 'owner', why: 'it touches a protected file', parent };
  if (!parentLane.length) return { kind: 'skip', why: `${parent} has no lane`, parent };
  const out = paths.filter((x) => !parentLane.some((d) => under(x, d)));
  if (out.length) return { kind: 'skip', why: `outside ${parent}'s lane: ${out.join(', ')}`, parent };
  return { kind: 'accept', why: `splits ${parent}'s lane (${paths.join(', ')})`, parent };
}

/** Is an ask the owner's (permissions, protected files, spending)? kindOf: ask.mjs askKind. */
export const ownerAsk = (text, kindOf = () => 'board') => OWNER_ASK.test(String(text || ''))
  || kindOf({ question: String(text || '') }) !== 'board';

async function realDeps(root) {
  const T = await import('./task.mjs');
  const H = await import('./task-hold.mjs');
  const { doneCheckOf } = await import('./dep-cleanup.mjs');
  const { readProposed, promote } = await import('./proposed.mjs');
  const { protectedGlobs } = await import('./approve.mjs');
  const { globRe } = await import('./merge-lane.mjs');
  const { emitEvent, readRecentEvents } = await import('./event.mjs');
  const { spool } = await import('./stats/spool.mjs');
  const { unansweredAsks } = await import('./ask-escalate.mjs');
  const { askId } = await import('./ask-escalate-pass.mjs');
  const { askKind } = await import('./ask.mjs');
  return {
    queue: () => T.parseNextQueue(),
    handoff: (id) => { try { return fs.readFileSync(path.join(root, 'studio', 'handoffs', `${id}.md`), 'utf8'); } catch { return ''; } },
    doneCheck: (t) => doneCheckOf(t, root),
    close: (id, note) => T.closeOutsideTask(id, note, DISPATCHER_AGENT),
    proposals: () => readProposed().items.filter((i) => !i.promoted && !i.dropped),
    promote: (id) => promote([id], { by: DISPATCHER_AGENT, addTask: T.addTask, env: {} }),
    laneOf: (id) => H.laneList(H.laneOf(id) || ''),
    globs: () => protectedGlobs(),
    globRe,
    emit: (ev) => { try { emitEvent(ev); } catch { /* a record */ } },
    spool: (kind, row) => spool(root, kind, row),
    unanswered: (now) => unansweredAsks(readRecentEvents(20000), now),
    askId,
    escalated: () => readJson(path.join(root, '.studio', 'ask-escalation.json'), {})?.seen || {},
    askKind,
  };
}

/** a. Proven no-ops in the backlog: [{ task, proof }] closed (or would be, act false). */
async function noopPass(D, act) {
  const out = [];
  const q = await D.queue();
  for (const t of q.backlog || []) {
    if (!ZERO_CHANGED.test(String(await D.handoff(t.id) || '').split('Hand-back facts').pop())) continue;
    const r = await D.doneCheck(t);
    if (!r?.ok) continue;
    if (act) {
      await D.close(t.id, `no-op, proven: ${r.proof}`.slice(0, 240));
      D.emit({ type: 'task.closed.noop', agent: DISPATCHER_AGENT, task: t.id, to: 'producer', status: 'ok',
        msg: `${t.id} closed as a proven no-op: its last session changed no file and ${r.proof}`.slice(0, 400),
        meta: { proof: r.proof, files_changed: 0 } });
      D.spool('job_records', { agent: DISPATCHER_AGENT, task: t.id, role: t.role || null, narrative: `no-op: ${r.proof}`.slice(0, 280),
        verified_outcome: 'noop', files_changed: 0 });
    }
    out.push({ task: t.id, proof: r.proof });
  }
  return out;
}

/** b. Folder-split proposals: { accepted: [], owner: [] }. */
async function splitPass(D, act, state) {
  const out = { accepted: [], owner: [] };
  const globs = await D.globs();
  for (const p of await D.proposals()) {
    const parent = p.meta?.splitOf || p.meta?.causedBy || p.meta?.fixOf || [].concat(p.meta?.after || [])[0];
    const v = splitVerdict(p, { parentLane: parent ? await D.laneOf(parent) : [], globs, globRe: D.globRe });
    if (v.kind === 'owner') {
      out.owner.push({ id: p.id, why: v.why });
      if (act && !state.owner[p.id]) {
        state.owner[p.id] = true;
        D.emit({ type: 'proposal.left_for_owner', agent: DISPATCHER_AGENT, to: 'human', status: 'warn',
          msg: `${p.id} stays with the owner or the owner's stand-in: ${v.why}`, meta: { proposal: p.id } });
      }
    }
    if (v.kind !== 'accept') continue;
    if (act) {
      const r = await D.promote(p.id);
      if (!r?.ok || !r.queued?.length) { out.owner.push({ id: p.id, why: `not promoted: ${r?.message || 'refused'}` }); continue; }
      D.emit({ type: 'proposal.accepted', agent: DISPATCHER_AGENT, to: 'producer', msg: `${p.id} accepted: ${v.why}`.slice(0, 400),
        meta: { proposal: p.id, parent: v.parent, queued: r.queued } });
    }
    out.accepted.push({ id: p.id, why: v.why });
  }
  return out;
}

/** c. Escalated Producer asks unanswered past requeueAfterMin: requeued once each, at most CAP a pass. */
async function requeuePass(D, act, state, { now, afterMin }) {
  const out = [];
  const seen = await D.escalated();
  for (const a of await D.unanswered(now)) {
    const id = D.askId(a);
    if (state.requeued[id] || !seen[id] || a.ageMin < afterMin || ownerAsk(a.msg, D.askKind)) continue;
    if (out.length >= CAP) break;
    if (act) {
      state.requeued[id] = new Date(now).toISOString();
      D.emit({ type: 'agent.ask', agent: DISPATCHER_AGENT, to: 'producer', task: a.task || undefined, status: 'warn',
        msg: `Requeued: ${a.agent} asked ${a.ageMin} min ago and nobody answered: "${a.msg}"`.slice(0, 600),
        meta: { ask: id, requeued: true, ageMin: a.ageMin, asker: a.agent } });
      D.emit({ type: 'ask.requeued', agent: DISPATCHER_AGENT, to: 'producer', task: a.task || undefined,
        msg: `${id} requeued to the Producer once (${a.ageMin} min old)`, meta: { ask: id, ageMin: a.ageMin } });
    }
    out.push({ id, ageMin: a.ageMin });
  }
  return out;
}

/** One authority pass: { on, noop, splits, requeued }. Never throws; deps replace the board for tests. */
export async function authorityPass({ root, now = Date.now(), act = true, deps = null } = {}) {
  const conf = authorityConf(root);
  if (!conf.on) return { on: false, why: 'studio/game.json dispatcher.authority is false' };
  try {
    const D = { ...(deps?.noReal ? {} : await realDeps(root)), ...(deps || {}) };
    const file = deps?.stateFile || path.join(root, '.studio', 'dispatcher-authority.json');
    const st = readJson(file, {}) || {};
    const state = { requeued: st.requeued || {}, owner: st.owner || {} };
    const noop = await noopPass(D, act);
    const splits = await splitPass(D, act, state);
    const requeued = await requeuePass(D, act, state, { now, afterMin: conf.requeueAfterMin });
    if (act) { try { writeJson(file, { at: new Date(now).toISOString(), ...state }); } catch { /* the next pass tries again */ } }
    return { on: true, noop, splits, requeued };
  } catch (e) { return { on: true, error: e.message }; }
}

function main() {
  import('./event.mjs')
    .then(({ REPO_ROOT }) => authorityPass({ root: REPO_ROOT, act: !process.argv.includes('--dry-run') }))
    .then((r) => console.log(JSON.stringify(r)))
    .catch((e) => { console.error(`[dispatch] ${e.message}`); process.exitCode = 1; });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
