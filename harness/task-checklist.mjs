/**
 * harness/task-checklist.mjs — 2.98 (c): a task's checklist, and the one answer to "does this landing close the task?".
 *   npm run task -- checklist <ID> add "<item>" ... | done "<item>" | skip "<item>" --why "…" | list
 *   npm run task -- add "<title>" --checklist-file <file>        (one item a line)
 *   npm run task -- split <ID> --every <n> --by <name>            child tasks from the open items, n a child
 *   npm run task -- split <ID> --plan <file.json> --by <name>     parts with lanes that cannot collide (split-plan.mjs)
 * The list lives in the task's holds (studio/task-holds.json "checklist"; a lane's studio/ is main's). While an item is
 * open, or a part of a split is not done, every landing of the task is a slice: it goes back to ready.
 * 2.99 (f): a session's brief shows the first 8 open items; a task over studio/game.json task.checklistSplitAt (8, 0 = off)
 * open items is told to the producer once (adviseSplit); a hand-back with no commit and no item done says so (idleLine).
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot, emitEvent, readRecentEvents } from './event.mjs';
import { splitSettings } from './config-schemas/split.mjs';
import { readJson } from './fsafe.mjs';
import { laneEntries, laneRefusal, plannerSplits, readHolds, setHold, updateHolds } from './task-hold.mjs';

const MARK = { done: '[x]', skipped: '[-]', split: '[>]' };
export const itemsOf = (id, holds = readHolds()) => (Array.isArray(holds[id]?.checklist) ? holds[id].checklist : []);
export const openItems = (items) => items.filter((i) => i.state === 'open');

/** "7 of 12 done" (a skipped or split item is not open), or '' when the task has no list. */
export function progress(items) {
  if (!items.length) return '';
  const skipped = items.filter((i) => i.state === 'skipped').length;
  return `${items.length - openItems(items).length} of ${items.length} done${skipped ? ` (${skipped} skipped)` : ''}`;
}
export const itemLines = (items) => items.map((i) => `${MARK[i.state] || '[ ]'} ${i.text}${i.state === 'skipped' ? ` (skipped: ${i.why})` : i.state === 'split' ? ` (in ${i.to})` : ''}`);

/** The items of a checklist file: one a line; blank lines and a leading "-" or "- [ ]" are dropped. */
export const readItemsFile = (file) => fs.readFileSync(file, 'utf8').split(/\r?\n/).map((l) => l.replace(/^\s*[-*]\s*(\[[ xX]\]\s*)?/, '').trim()).filter(Boolean);

/**
 * add | done | skip one or more items of a task's list. { ok, items, message }. An item is named by its words (case and
 * spaces ignored) or its number in `list`. skip needs a reason (5+ characters).
 */
export function changeChecklist(id, verb, texts, { why = '', by = 'agent', now = new Date().toISOString() } = {}) {
  const words = texts.map((t) => String(t).trim().slice(0, 200)).filter(Boolean);
  if (!words.length) return { ok: false, message: `Name the item: npm run task -- checklist ${id} ${verb} "<item>".` };
  if (verb === 'skip' && String(why).trim().length < 5) return { ok: false, message: `A skipped item needs a reason: npm run task -- checklist ${id} skip "<item>" --why "<why it is not needed>". Nothing was changed.` };
  const key = (s) => String(s).toLowerCase().replace(/\s+/g, ' ').trim();
  return updateHolds((all) => {
    const items = [...itemsOf(id, all)];
    const said = [];
    for (const w of words) {
      if (verb === 'add') { if (!items.some((i) => key(i.text) === key(w))) { items.push({ text: w, state: 'open', by, at: now }); said.push(w); } continue; }
      const i = /^\d+$/.test(w) ? Number(w) - 1 : items.findIndex((x) => key(x.text) === key(w));
      if (!items[i]) return { ok: false, message: `${id} has no checklist item "${w}". Its open items: ${openItems(items).map((x) => `"${x.text}"`).join(', ') || 'none'}. Nothing was changed.` };
      if (items[i].state !== 'open') return { ok: false, message: `"${items[i].text}" is not open (${items[i].state}${items[i].to ? ` in ${items[i].to}` : ''}). Nothing was changed.` };
      items[i] = { ...items[i], state: verb === 'skip' ? 'skipped' : 'done', by, at: now, ...(verb === 'skip' ? { why: String(why).trim().slice(0, 300) } : {}) };
      said.push(items[i].text);
    }
    all[id] = { ...(all[id] || {}), checklist: items };
    return { ok: true, items, message: `${id}: ${verb === 'add' ? `added ${said.length} item(s)` : `${verb === 'skip' ? 'skipped' : 'done'}: ${said.join('; ')}`}. Checklist ${progress(items)}.` };
  });
}

/**
 * Why a landing of this task does not close it (it is a slice), or null when it closes: a --final mark closes it; open
 * checklist items, parts of a split that are not done (`done`: the board's done ids) or the slice mark keep it open.
 */
export function landingKeepsOpen(id, { holds = readHolds(), done = new Set() } = {}) {
  const h = holds[id] || {};
  if (h.final) return null;
  const open = openItems(itemsOf(id, holds)).length;
  if (open) return `${open} checklist item(s) are still open`;
  const parts = (h.split?.children || []).filter((c) => !done.has(c));
  if (parts.length) return `its parts ${parts.join(', ')} are not done yet`;
  return h.slice ? 'it was queued as a slice' : null;
}

/** The note a --final close carries: the items still open, or ''. */
export function finalNote(id, holds = readHolds()) {
  const open = openItems(itemsOf(id, holds));
  return holds[id]?.final && open.length ? `closed with ${open.length} checklist item(s) open: ${open.map((i) => i.text).join('; ')}`.slice(0, 400) : '';
}

/** The open items in groups of `every` (task split). */
export const splitGroups = (items, every) => { const o = openItems(items); const g = []; for (let i = 0; i < o.length; i += every) g.push(o.slice(i, i + every)); return g; };

/** The open items a brief shows: the first `n`, then the count of the rest. */
export function briefItems(id, items, n = 8) {
  const o = openItems(items);
  return [...o.slice(0, n).map((i) => `[ ] ${i.text}`), ...(o.length > n ? [`... and ${o.length - n} more open (npm run task -- checklist ${id} list)`] : [])];
}

/** studio/game.json task.checklistSplitAt: 8 when unset; 0 turns the advice off. */
export function checklistSplitAt(root = boardRoot()) {
  const n = Number(readJson(path.join(root, 'studio', 'game.json'), null)?.task?.checklistSplitAt);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 8;
}

/** "T-x has 23 open items: split it (...)" when the task has more open items than checklistSplitAt, else ''. */
export function splitLine(id, holds = readHolds(), at = checklistSplitAt()) {
  const n = openItems(itemsOf(id, holds)).length;
  return at > 0 && n > at ? `${id} has ${n} open items: split it (\`npm run task -- split ${id} --every ${at}\`)` : '';
}

/** Tell the producer once for each open count (an event); never splits by itself. Returns the line or ''. */
export function adviseSplit(id, { emit = emitEvent } = {}) {
  const holds = readHolds();
  const line = splitLine(id, holds);
  const n = openItems(itemsOf(id, holds)).length;
  if (!line || holds[id]?.splitAdvised === n) return '';
  setHold(id, { splitAdvised: n });
  emit({ type: 'task.split_advised', agent: 'harness', task: id, to: 'producer', status: 'warn', msg: line, meta: { open: n } });
  return line;
}

/** The hand-back line for a session that left no commit and marked no item (since `sinceMs`), or ''. */
export function idleLine(id, { commits, sinceMs, holds = readHolds() } = {}) {
  const items = itemsOf(id, holds);
  const first = openItems(items)[0];
  if (!first || Number(commits) !== 0 || items.some((i) => i.state === 'done' && Date.parse(i.at) >= sinceMs)) return '';
  return `This session left no commit and marked no checklist item. The next one starts with the first open item ("${first.text.slice(0, 80)}"), not with the whole list.`;
}

const bullets = (list) => list.map((x) => `- ${x}`);
/**
 * What a part (or the integrator) of a planned split reads of its contract, for the marked block of its brief: { label,
 * text }, or null for any other task. The parent's hold keeps the contract once; the label is the harness's own words.
 */
export function splitBrief(id, holds = readHolds()) {
  const parent = Object.keys(holds).find((p) => holds[p].split?.plan && (holds[p].split.children || []).includes(id));
  const rec = holds[parent]?.split.plan;
  const me = rec?.parts.find((p) => p.id === id);
  if (!me && (!rec || rec.integrator?.id !== id)) return null;
  const agreed = ['What the parts agree on:', rec.interface, ''];
  const fixed = 'The interface is fixed; if it is wrong, pause with a note.';
  const say = (p) => `${p.id} (part ${p.no}): ${p.title}. Paths: ${p.scope.join(', ')}. Done: ${p.done}`;
  if (!me) {
    return { label: `${id} joins the parts of ${parent}: do its checklist, then prove the whole. ${fixed}`,
      text: [...agreed, 'The parts:', ...bullets(rec.parts.map(say)), '', `Proof of the whole: ${rec.integrator.proof}`].join('\n') };
  }
  const to = rec.integrator?.id;
  const ask = to ? `A change outside your paths goes to ${to}: npm run task -- checklist ${to} add "<file>: <change>". ` : '';
  return { label: `${id} is part ${me.no} of ${rec.parts.length} of ${parent}. ${ask}${fixed}`,
    text: [...agreed, `Your part: ${me.title}`, `Your paths: ${me.scope.join(', ')}`, `Done when: ${me.done}`,
      ...(me.wiring.length ? ['', `Left to ${to}, not yours to edit:`, ...bullets(me.wiring)] : []),
      ...(me.notes?.length ? ['', 'Notes from the check of the plan:', ...bullets(me.notes)] : []),
      '', 'The other parts:', ...bullets(rec.parts.filter((p) => p !== me).map(say))].join('\n') };
}

/** The parent as the board has it now: { task, from (what a part takes from it), lane } or { why } (it cannot be split). */
function splitParent(id, board) {
  const q = board.parseNextQueue();
  if (q.inProgress.some((t) => t.id === id)) {
    return { why: `${id} is in progress and holds these folders. Pause it first (npm run task -- pause ${id} --note "…").` };
  }
  const task = q.backlog.find((t) => t.id === id);
  const open = new Set([...q.inProgress, ...q.backlog].map((t) => t.id));
  const parts = (readHolds()[id]?.split?.children || []).filter((c) => open.has(c));
  if (parts.length) return { why: `${id} is already split into ${parts.join(', ')}. Drop those first (npm run task -- drop).` };
  const from = task && board.splitChild(id);
  return from ? { task, from, lane: laneEntries(from.lane || '') } : { why: `${id} is not an open task.` };
}

/** What parts are added with: the parent's track and Bible answers, never its lane or branch; whole: the integrator's. */
function partMeta(id, { from }) {
  const own = readRecentEvents(20000).filter((e) => e.type === 'task.added' && e.task === id).pop()?.meta || {};
  const keep = (...keys) => Object.fromEntries(keys.filter((k) => own[k] !== undefined).map((k) => [k, own[k]]));
  const base = { promoted: true, splitOf: id, ...(from.track ? { track: from.track } : {}),
    ...keep('phase', 'serves', 'prototype', 'infra', 'notLayer') };
  return { base, whole: { ...base, ...keep('visualCheck', 'refs', 'anchors') } };
}

/** Adds one part to the board: its id; throws with the reason when it was not added. */
function addPart({ id, parent, by, notes }, board, { title, own, after = [], meta }) {
  const c = board.addTask({ title: `${id} ${title}`.slice(0, 200), role: parent.task.role, priority: parent.from.priority, agent: by,
    meta: { ...meta, lane: own.lanes.join(','), scope: own.scope.join(','), ...(after.length ? { after } : {}) } });
  if (!c?.id || c.error || c.proposed || c.duplicate) {
    throw new Error(`"${title.slice(0, 60)}" was not added: ${c?.message || c?.warnings?.[0] || 'no task id'}`);
  }
  for (const w of c.warnings || []) notes.add(w);
  if (c.needsYes) notes.add(`${c.id} waits for a person's yes before it starts (npm run task -- yes ${c.id})`);
  return c.id;
}

/** Drops the parts already made and puts the parent's hold back as it was: the ids that could not be dropped. */
function undoParts(id, made, was, board, { by, why }) {
  const left = [...made].reverse().filter((m) => !board.dropTask(m, { by, why: `The split of ${id} stopped half way: ${why}` }).ok);
  updateHolds((all) => {
    for (const m of made.filter((x) => !left.includes(x))) delete all[m];
    const { split: _split, ...rest } = all[id] || {};
    const split = left.length ? { ...was, children: [...new Set([...(was?.children || []), ...left])] } : was;
    all[id] = { ...rest, ...(split ? { split } : {}) };
    if (!Object.keys(all[id]).length) delete all[id];
  });
  return left;
}

/** Writes the contract on the parent: the parts, the check of the plan, and its open items as the integrator's. */
function recordSplit({ id, plan, check, by, proof }, { ids, joined, moved, was }, planCheck) {
  const parts = plan.parts.map((p) => ({ no: p.no, id: ids.get(p.no), title: p.title, scope: p.scope, done: p.done,
    after: p.after.map((a) => ids.get(a)), wiring: p.wiring.map((w) => w.text), notes: check.partNotes[p.no] || [] }));
  const integrator = joined ? { id: joined, scope: plan.integrator.scope, proof } : null;
  const children = [...new Set([...(was?.children || []), ...parts.map((p) => p.id), ...(joined ? [joined] : [])])];
  updateHolds((all) => {
    const h = all[id] || {};
    if (joined && h.doneWhen) all[joined] = { ...(all[joined] || {}), doneWhen: h.doneWhen };
    const goes = (i) => joined && i.state === 'open' && moved.includes(i.text);
    const checklist = itemsOf(id, all).map((i) => (goes(i) ? { ...i, state: 'split', to: joined, by } : i));
    all[id] = { ...h, ...(checklist.length ? { checklist } : {}), planCheck,
      split: { children, by, at: planCheck.at, plan: { hash: check.hash, interface: plan.interface, parts, integrator } } };
  });
}

/** Makes every part, then the integrator, or none: { ids, integrator, notes } or { why, left }. */
function makeParts(job, board, P) {
  const { id, parent, plan, check, by, proof } = job;
  const was = readHolds()[id]?.split || null;
  const meta = partMeta(id, parent);
  const ids = new Map();
  const notes = new Set();
  let joined = null;
  try {
    for (const no of P.partOrder(plan.parts)) {
      const p = plan.parts[no - 1];
      const title = `part ${no} of ${plan.parts.length}: ${p.title}`;
      ids.set(no, addPart({ ...job, notes }, board, { title, own: p, after: p.after.map((a) => ids.get(a)), meta: meta.base }));
    }
    const moved = plan.integrator ? openItems(itemsOf(id)).map((i) => i.text) : [];
    if (plan.integrator) {
      const title = `integrator: ${parent.task.title}`;
      joined = addPart({ ...job, notes }, board, { title, own: plan.integrator, after: [...ids.values()], meta: meta.whole });
      const more = [...check.integratorItems, ...moved];
      const listed = changeChecklist(joined, 'add', P.integratorItems(plan, { more, proof: `Prove ${id} as a whole: ${proof}` }), { by });
      if (!listed.ok) throw new Error(listed.message);
    }
    recordSplit(job, { ids, joined, moved, was }, P.planCheckRecord(check, { by, at: new Date().toISOString() }));
    return { ids: plan.parts.map((p) => ids.get(p.no)), integrator: joined, notes: [...notes] };
  } catch (err) {
    return { why: err.message, left: undoParts(id, [...ids.values(), ...(joined ? [joined] : [])], was, board, { by, why: err.message }) };
  }
}

/** Refuses a split: every reason on stderr, one event, exit code 1. */
function refuseSplit(id, by, reasons, end = 'Nothing was created.') {
  console.error([`${id} was not split:`, ...bullets(reasons), end].join('\n'));
  const msg = `${id} was not split by its plan: ${reasons.join('; ')}`.slice(0, 600);
  emitEvent({ type: 'task.refused', agent: by, task: id, status: 'blocked', msg });
  return 1;
}

/** What the parent's own "done" asks, in words: its done-condition and what its type of task needs. */
function proofOf(id, task, board) {
  const cmd = readHolds()[id]?.doneWhen?.cmd;
  return `${cmd ? `\`${cmd}\` exits 0; ` : ''}${board.doneMeans?.(task) || 'its own done check passes'}`;
}

/** Says what was made: notes on stderr, the event, and one line. The exit code 0. */
function splitMade(id, by, { ids, integrator, notes }, check) {
  for (const n of notes) console.error(`note: ${n}`);
  const last = integrator ? `; ${integrator} joins them and starts last` : '';
  emitEvent({ type: 'task.split', agent: by, task: id, to: 'producer', msg: `${by} split ${id} by a plan into ${ids.join(', ')}${last}`,
    meta: { children: [...ids, ...(integrator ? [integrator] : [])], integrator, plan: check.hash, planCheck: check.status } });
  const said = `Plan check: ${check.status}${check.why ? ` (${check.why})` : ''}.`;
  console.log(`${id} is split into ${ids.join(', ')}, each with its own folders${last}. ${said} ${id} closes by itself when all are done.`);
  return 0;
}

/**
 * `task split <ID> --plan <file.json> --by <name>`: the exit code. board: { parseNextQueue, addTask, dropTask, splitChild,
 * withBoard, doneMeans, checkPlan? } (harness/task.mjs; checkPlan: harness/split-plan.mjs runPlanCheck). doneMeans(task) is
 * handed in: done-check.mjs imports task.mjs, and `train slice --off` loads this file while task.mjs waits. The parts are
 * made under the board lock, so no session starts one before all of them exist.
 */
export async function splitPlanCli(id, flags, board) {
  const by = typeof flags.by === 'string' ? flags.by.trim() : '';
  if (!id || !by || typeof flags.plan !== 'string' || flags.every !== undefined) {
    console.error('Usage: npm run task -- split <TASK_ID> --plan <file.json> --by <name>   (or --every <n>, not both)');
    return 2;
  }
  // A plan sets lanes, so whoever may not set a task's lane may not split by one; the planner given this split may.
  const no = plannerSplits() === id ? null : laneRefusal(by);
  if (no) return refuseSplit(id, by, [no]);
  // Loaded here, not at the top: plan-waves.mjs, which it reads, awaits task.mjs. Nothing it reads may import task.mjs.
  const P = await import('./split-plan.mjs');
  const { plan, problems } = P.readPlanFile(path.resolve(flags.plan));
  const settings = splitSettings(readJson(path.join(boardRoot(), 'studio', 'game.json'), null));
  const judge = () => {
    const parent = splitParent(id, board);
    const engine = /^engine:/.test(parent.from?.track || '');
    return { parent, engine, bad: parent.why ? [parent.why] : plan ? P.judgePlan(plan, { lane: parent.lane, engine, ...settings }) : [] };
  };
  const { parent, engine, bad } = judge();
  if (problems.length || bad.length) return refuseSplit(id, by, [...problems, ...bad]);
  const input = { id, task: parent.task, lane: parent.lane, engine, plan, hash: P.planHash(plan), by };
  const check = await P.runPlanCheck(input, board.checkPlan);
  if (!check.go) {
    setHold(id, { planCheck: P.planCheckRecord(check, { by, at: new Date().toISOString() }) });
    return refuseSplit(id, by, [`plan check: ${check.status}${check.why ? ` (${check.why})` : ''}`, ...check.blockers]);
  }
  const proof = proofOf(id, parent.task, board);
  const out = board.withBoard(() => {
    const now = judge(); // the board may have moved while the plan was checked
    return now.bad.length ? { why: now.bad.join('; '), left: [] } : makeParts({ id, parent: now.parent, plan, check, by, proof }, board, P);
  });
  if (!out.why) return splitMade(id, by, out, check);
  return refuseSplit(id, by, [out.why], out.left.length ? `These parts could not be taken back: ${out.left.join(', ')}.`
    : 'Every part already made was dropped: nothing is left of this split.');
}
