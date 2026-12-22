/**
 * harness/decision-policy.mjs — what the harness decides by itself, and what becomes a question to the owner.
 * The classes and their levels: harness/config-schemas/autonomy.mjs. The owner's say: studio/policy.json (read through
 * harness/policy-rules.mjs, never written here), studio/game.json autonomy.ownerOnly, and any hold a person set. A class
 * nobody knows, a policy file that does not count and an unreadable one are all the owner's.
 *   routeOf         may this be done now, or is it a question? { act, notify, why }
 *   decide          write the decision down (harness/decisions-log.mjs, with its undo), then do it; or ask the owner
 *   decisionPass    the watchdog's pass: agents' questions are answered or passed on, the owner's answers applied
 *   undoPolicy      `npm run decisions -- revert <id>` for the undo kinds of this file
 * A question goes through harness/ask.mjs. Silence decides one only for a `timeout` class whose action the owner's policy
 * gives to its named agent; ask.mjs applies that deadline, and the pass checks the policy again before it acts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot, emitEvent } from './event.mjs';
import { cut, escapeRe, isObj, readTextOrEmpty } from './helpers.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { queueNotice } from './comm-notice.mjs';
import { logDecision } from './decisions-log.mjs';
import { POLICY_REL, autonomousFor, neverActions, readPolicy } from './policy-rules.mjs';
import { ownerOnlyReadAs } from './owner-acts.mjs';
import { unansweredAsks } from './ask-escalate.mjs';
import { askId } from './ask-escalate-pass.mjs';
import { landings } from './landings.mjs';
import { DECISION_CLASSES, autonomyOf } from './config-schemas/autonomy.mjs';

const DECIDER = 'decision-policy';
const MIN = 60000;
const HOUR = 60 * MIN;
const ASKS_PER_HOUR = 6;
const NOT_A_PERSON = /^(?:decision-policy|watchdog|harness|self-triage|[a-z0-9-]*-?train)$/i;
const POLICY_STATE_REL = '.studio/decision-policy.json';
const stateFile = (root) => path.join(root, POLICY_STATE_REL);
const iso = (ms) => new Date(ms).toISOString();
const revertCommand = (id) => `npm run decisions -- revert ${id} --by <you>`;

/** The class a question is about, the owner's first; null when no class names it (the Producer answers it). */
function classify(text) {
  const t = String(text || '');
  const hit = Object.entries(DECISION_CLASSES).find(([k, c]) => c.rx?.test(t) && !(k === 'delete-work' && ownerOnlyReadAs(t).length));
  return hit ? hit[0] : null;
}

/** A task's line on the board ('' when it is on neither file). */
function boardLine(root, task) {
  if (!task) return '';
  const line = new RegExp(`^.*\\*\\*${escapeRe(task)}\\*\\*.*$`, 'm');
  return ['NEXT.md', 'DONE.md'].map((f) => readTextOrEmpty(path.join(root, 'studio', f)).match(line)?.[0] || '').join(' ').trim();
}

/** Why the owner's own files keep this from the harness, or ''. Unreadable counts as kept. */
function policyWhy(c, cls, root, deps) {
  let p = null;
  try { p = (deps.policy || readPolicy)({ root }); } catch (e) { return `${POLICY_REL} could not be read (${e.message})`; }
  if (!p.counts) return p.doc || fs.existsSync(path.join(root, POLICY_REL)) ? p.why || `${POLICY_REL} does not count` : '';
  const named = [cls, c.action].filter(Boolean).map((w) => new RegExp(`\\b${escapeRe(w)}\\b`, 'i'));
  const never = [...neverActions(p.effective), ...(Array.isArray(p.doc?.never) ? p.doc.never.map(String) : [])];
  const word = never.find((w) => named.some((rx) => rx.test(w)));
  return word ? `${POLICY_REL} says never: ${word}` : '';
}

/** Why a task (or one its question names) is out of reach of any automatic decision, or ''. */
function taskWhy(task, text, conf, root) {
  const about = DECISION_CLASSES['suspend-resume'];
  const ids = [...new Set([task, ...(String(text || '').match(/\b[A-Z]+-\d+\b/g) || [])].filter(Boolean))];
  const lines = ids.map((id) => boardLine(root, id)).join('\n');
  if (about.rx.test(`${lines}\n${text || ''}`)) return `it is about ${about.what}, which the owner releases`;
  const kept = ids.find((id) => conf.ownerOnly.includes(id));
  if (kept) return `studio/game.json autonomy.ownerOnly names ${kept}`;
  if (!task) return '';
  const h = readJson(path.join(root, 'studio', 'task-holds.json'), {})?.tasks?.[task] || {};
  if (h.needsYes) return `${task} waits for a person's yes`;
  if (h.held && !NOT_A_PERSON.test(String(h.held.by || ''))) return `${h.held.by || 'a person'} holds ${task}`;
  return '';
}

/** { act, notify, why }: act true when the harness may do it now; why says what keeps it for the owner. */
function routeOf({ cls, task = null, text = '' }, { root = boardRoot(), deps = {} } = {}) {
  const c = DECISION_CLASSES[cls];
  if (!c) return { act: false, notify: false, why: `no decision class "${cls}"` };
  const conf = autonomyOf(readJson(path.join(root, 'studio', 'game.json'), {}));
  const level = conf.levels[cls];
  const own = level === 'owner' ? `${c.what} is the owner's decision` : '';
  const why = own || taskWhy(task, text, conf, root) || policyWhy(c, cls, root, deps);
  return { act: !why, notify: level === 'notify', why };
}

const say = (ctx, key, text) => {
  try { (ctx.deps.notice || queueNotice)({ key, kind: 'alert', text, root: ctx.root }); } catch (e) {
    console.error(`[${DECIDER}] no Studio Status line: ${e.message}`);
  }
};
const emitOf = (ctx) => ctx.deps.emit || emitEvent;
const tell = (ctx, agent, task, type, msg, meta = {}) => {
  emitOf(ctx)({ type, agent: DECIDER, to: agent, ...(task ? { task } : {}), msg: cut(msg, 600), meta });
};

/** Is this task on a train's queue (its question holds a train up)? */
function onTrain(root, task) {
  if (!task) return false;
  const dir = path.join(root, '.studio', 'train');
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => /^(?:.+-)?queue\.json$/.test(n)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return names.some((n) => { const q = readJson(path.join(dir, n), []); return Array.isArray(q) && q.some((x) => x?.task === task); });
}

/** The deadline of a question { min, agent }, or null: it stays open until a person answers. */
function deadlineOf({ cls, task, text }, ctx) {
  const c = DECISION_CLASSES[cls];
  if (!c?.timeout) return null;
  const conf = autonomyOf(readJson(path.join(ctx.root, 'studio', 'game.json'), {}));
  if (taskWhy(task, text, conf, ctx.root) || policyWhy(c, cls, ctx.root, ctx.deps)) return null;
  const agent = (ctx.deps.policy || readPolicy)({ root: ctx.root }).effective.autonomous.agent;
  const may = (ctx.deps.autonomousFor || autonomousFor)({ action: c.action, by: agent, root: ctx.root });
  return agent && may.ok ? { min: onTrain(ctx.root, task) ? conf.blockingTimeoutMin : conf.ownerTimeoutMin, agent } : null;
}

const askModule = async (ctx) => ctx.deps.ask || import('./ask.mjs');

/** Put a question to the owner, once per class and task while it is open. { asked: id, again?, deadline? } or { failed }. */
export async function askOwner({ cls, task = null, text = '', agent = null, why = '' }, ctx) {
  const c = DECISION_CLASSES[cls] || { what: 'something no class names', advice: 'change nothing' };
  const am = await askModule(ctx);
  const short = cut(text, 200);
  const mine = (a) => a.action?.type === DECIDER && a.action.cls === cls && a.action.task === task;
  const same = am.openAsks().find((a) => mine(a) && (task || a.action.text === short));
  if (same) return { asked: same.id, again: true };
  const d = deadlineOf({ cls, task, text }, ctx);
  const who = agent ? `${agent} asks` : 'The harness asks';
  const r = am.ask({ question: `${who}${task ? ` on ${task}` : ''}: ${cut(text, 380)}`, options: c.timeout ? [c.advice, 'go on'] : [],
    def: d ? c.advice : null, timeout: d ? `${d.min}m` : null, why: `Recommended: ${c.advice}. ${why}`.trim(), by: DECIDER,
    task, now: ctx.now, action: { type: DECIDER, cls, task, agent, text: short, overseer: d?.agent || null, min: d?.min || null } });
  if (!r.ok) return { failed: r.message };
  const wait = r.ask.deadline ? `With no answer in ${d.min} min ${d.agent} decides that (the policy gives it this).`
    : 'It waits for you; the work goes on around it.';
  const answer = `npm run ask -- answer ${r.ask.id} "${c.advice}" --by <you>`;
  say(ctx, `decision-ask:${r.ask.id}`, `${r.ask.id} needs you: ${r.ask.question} Recommended: ${c.advice}. ${wait} Answer: ${answer}`);
  return { asked: r.ask.id, deadline: r.ask.deadline };
}

/**
 * One decision. d: { cls, task, subject, text, agent, why, evidence, undo (decisions-log.mjs kinds), apply() }. It acts only
 * when routeOf allows it, it can be undone and the record is on disk; anything else becomes the owner's question.
 * Returns { done, id, result } | { asked } | { failed, id? }.
 */
export async function decide(d, { root = boardRoot(), now = Date.now(), deps = {} } = {}) {
  const ctx = { root, now, deps };
  const r = routeOf(d, ctx);
  const why = r.why || (d.undo?.kind ? '' : 'it could not be undone');
  if (why) return askOwner({ ...d, text: d.text || d.why, why: `Not decided here: ${why}.` }, ctx);
  const rec = (deps.log || logDecision)({ action: d.cls, subject: d.subject || d.task, by: DECIDER, as: 'harness', why: d.why,
    evidence: d.evidence, undo: d.undo, at: iso(now), root });
  if (!rec) return { failed: 'the decision could not be written down, so nothing was done' };
  let result = null;
  try { result = await d.apply(); } catch (e) { result = { ok: false, why: e.message }; }
  if (result && result.ok === false) {
    const what = `${rec.id} (${d.cls}${d.task ? ` ${d.task}` : ''})`;
    tell(ctx, 'producer', d.task, 'decision.not_applied', `${what} was decided but not done: ${result.why}`, { id: rec.id });
    return { failed: result.why, id: rec.id };
  }
  if (r.notify || d.notice) say(ctx, `decision:${rec.id}`, `${d.notice || d.why}. Undo: ${revertCommand(rec.id)}`);
  return { done: true, id: rec.id, result };
}

/** The standing answers to an agent's own question: { say, evidence } or null when the facts do not carry one. */
function rulingFor(cls, a, ctx, events) {
  if (cls === 'rebase-own-lane') {
    const yes = 'yes: merge the target branch into your own lane and run its checks again; hand it back if a conflict is not yours';
    return { say: yes, evidence: `asked: ${a.msg}` };
  }
  if (cls !== 'answer-landed' || !a.task) return null;
  const hit = landings(events, 'landed').filter((l) => l.task === a.task).pop();
  const said = hit ? `landed ${iso(hit.at).slice(0, 16)} (${hit.kind}${hit.engine ? `, ${hit.engine}` : ''})` : '';
  return said ? { say: `${a.task} has landed: nothing is left to do in it`, evidence: said } : null;
}

/** One agent's question. Returns the action done, or null when the Producer keeps it. */
async function takeAsk(a, ctx, events, mayAsk) {
  const cls = classify(a.msg);
  if (!cls) return null;
  const route = routeOf({ cls, task: a.task, text: a.msg }, ctx);
  if (!route.act) {
    if (!mayAsk) return { later: true };
    const q = await askOwner({ cls, task: a.task, agent: a.agent, text: a.msg, why: route.why }, ctx);
    if (q.failed) return { kind: 'error', msg: `${a.agent}'s question could not be asked: ${q.failed}` };
    const till = 'Do not do it; go on with what does not need it, or hand the task back with a note.';
    const said = `Your question is the owner's (${route.why}): it is ${q.asked}. ${till}`;
    tell(ctx, a.agent, a.task, 'ask.passed_on', said, { ask: q.asked, cls });
    const msg = `${a.agent}'s question went to the owner as ${q.asked} (${route.why})`;
    return { kind: 'owner-ask', task: a.task || undefined, asked: !q.again, msg };
  }
  const ruling = rulingFor(cls, a, ctx, events);
  if (!ruling) return null;
  const r = await decide({ cls, task: a.task, text: a.msg, agent: a.agent, why: `answered ${a.agent}: ${ruling.say}`,
    evidence: ruling.evidence, undo: { kind: 'policy', what: 'ask-owner', cls, task: a.task, agent: a.agent, question: a.msg },
    apply: () => tell(ctx, a.agent, a.task, 'ask.ruled', ruling.say, { cls, asked: a.ts }) }, ctx);
  if (!r.done) return { kind: 'error', msg: r.failed };
  return { kind: 'ruling', task: a.task || undefined, msg: `answered ${a.agent}${a.task ? ` on ${a.task}` : ''}: ${ruling.say} (${r.id})` };
}

/** Apply an answered or timed-out question of this file. Silence acts only while the owner's policy still allows it. */
async function settle(a, ctx) {
  const x = a.action;
  const byTime = a.status === 'decided';
  const hold = x.cls === 'hold-task' && a.answer === DECISION_CLASSES['hold-task'].advice && x.task;
  const d = byTime ? deadlineOf({ cls: x.cls, task: x.task, text: x.text }, ctx) : null;
  if (byTime && !d) {
    const q = await askOwner({ ...x, why: `${a.id} ran out of time, but the policy no longer leaves this to anyone else.` }, ctx);
    return { kind: 'owner-ask', msg: `${a.id} timed out and was not applied: asked again as ${q.asked || q.failed}` };
  }
  const who = byTime ? `decided by ${d.agent} after ${x.min} min owner timeout` : `answered by ${a.answeredBy}`;
  if (x.agent) tell(ctx, x.agent, x.task, 'ask.ruled', `${a.id}, ${who}: ${a.answer}`, { ask: a.id, cls: x.cls });
  if (!hold) return { kind: 'ruling', msg: `${a.id} ${who}: ${a.answer}` };
  const held = readJson(path.join(ctx.root, 'studio', 'task-holds.json'), {})?.tasks?.[x.task]?.held;
  if (held) return { kind: 'ruling', msg: `${a.id} ${who}: ${a.answer}; ${x.task} is held already (by ${held.by || 'someone'})` };
  const { setHold } = ctx.deps.holds || await import('./task-hold.mjs');
  const why = `${who}: ${a.answer} (${a.id})`;
  // What a person answered is recorded as this file's act for them, so that person can take it back with one command.
  const rec = (ctx.deps.log || logDecision)({ action: 'hold', subject: x.task, by: byTime ? d.agent : DECIDER,
    as: byTime ? 'autonomous' : 'harness', why, evidence: a.question, undo: { kind: 'unhold', task: x.task },
    at: iso(ctx.now), root: ctx.root });
  if (!rec) return { kind: 'error', msg: `${a.id}: the decision could not be written down, so nothing was done` };
  setHold(x.task, { held: { by: DECIDER, why, at: iso(ctx.now) } });
  say(ctx, `decision:${rec.id}`, `${x.task} is held, ${why}. Undo: ${revertCommand(rec.id)}`);
  return { kind: 'hold', task: x.task, msg: `held ${x.task}: ${why}` };
}

const list = (v) => (Array.isArray(v) ? v : []);
function readState(root) {
  const s = readJson(stateFile(root), {});
  return { seen: isObj(s?.seen) ? s.seen : {}, settled: list(s?.settled), asked: list(s?.asked) };
}

/**
 * The agents' questions of the last 24 hours nobody has answered: the escalation's own reading of an ask, half an hour
 * ahead, so that it takes the ones that are not late yet. Only a word to the asker, or the Producer's or Director's on that
 * task, is an answer: another agent at work on the same task is not.
 */
function openQuestions(events, now) {
  return events.flatMap((e, i) => {
    const age = e?.type === 'agent.ask' ? now - Date.parse(e.ts || '') : NaN;
    if (!(age >= 0 && age < 24 * HOUR)) return [];
    const lead = (x) => e.task && x.task === e.task && /^(?:producer|director)/i.test(x.agent || '');
    const answers = events.slice(i + 1).filter((x) => x.to === e.agent || lead(x));
    return unansweredAsks([e, ...answers], now + 30 * MIN).filter((a) => a.agent === e.agent && a.ts === e.ts);
  });
}

/**
 * One pass (harness/watchdog.mjs runs it): each agent's question of the last 24 hours is taken once; at most
 * ASKS_PER_HOUR new questions reach the owner in an hour, the rest wait for the next pass. Returns the watchdog's
 * actions [{ kind, task?, msg }]. Never throws.
 */
export async function decisionPass({ root = boardRoot(), now = Date.now(), events = [], deps = {} } = {}) {
  const ctx = { root, now, deps };
  const out = [];
  const st = readState(root);
  try {
    st.asked = st.asked.filter((t) => now - t < HOUR);
    for (const a of openQuestions(events, now)) {
      if (st.seen[askId(a)]) continue;
      const r = await takeAsk(a, ctx, events, st.asked.length < ASKS_PER_HOUR);
      if (!r || r.later) continue;
      st.seen[askId(a)] = iso(now);
      if (r.asked) st.asked.push(now);
      out.push({ kind: r.kind, task: r.task, msg: r.msg });
    }
    for (const a of (await askModule(ctx)).allAsks()) {
      if (a.action?.type !== DECIDER || !['answered', 'decided'].includes(a.status) || st.settled.includes(a.id)) continue;
      st.settled.push(a.id); // before it acts: a step that fails is said once, not tried again on every pass
      out.push(await settle(a, ctx));
    }
    for (const [k, t] of Object.entries(st.seen)) if (now - Date.parse(t) > 48 * HOUR) delete st.seen[k];
  } catch (e) { out.push({ kind: 'error', msg: `decision policy: ${e.message}` }); }
  if (out.length) {
    try { writeJson(stateFile(root), st); } catch (e) {
      out.push({ kind: 'error', msg: `decision policy: its state was not saved (${e.message})` });
    }
  }
  return out;
}

/** Undo what this file's records say: ask the owner after all, or stop the supervisor that was started again. */
export async function undoPolicy(u, { by, root = boardRoot(), now = Date.now(), deps = {} } = {}) {
  const ctx = { root, now, deps };
  if (u?.what === 'stop-supervisor') {
    const f = path.join(root, '.studio', 'supervisor-stop');
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, iso(now));
    return { ok: true, text: 'the supervisor was asked to stop, as npm run studio:stop does; a person starts it again' };
  }
  if (u?.what === 'ask-owner') {
    const why = `${by} took the harness's answer back.`;
    const q = await askOwner({ cls: u.cls, task: u.task, agent: u.agent, text: u.question, why }, ctx);
    if (q.failed) return { ok: false, text: q.failed };
    const back = `${by} took back the harness's answer to your question: wait for ${q.asked}`;
    if (u.agent) tell(ctx, u.agent, u.task, 'ask.passed_on', back, { ask: q.asked });
    return { ok: true, text: `${u.agent || 'the asker'} was told that answer no longer stands; it is the owner's question ${q.asked} now` };
  }
  return { ok: false, text: `no undo "${u?.what}" in harness/decision-policy.mjs` };
}
