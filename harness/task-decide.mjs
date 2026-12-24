/**
 * harness/task-decide.mjs — the board's small moves (`npm run task -- after | lane | hold | park | yes | answer | drop | top …`): what a
 * planner, a person or the overseer says about a waiting task. no(message, code) refuses, as harness/task.mjs does.
 */
import { addNote, dropTask, moveToDone, parseNextQueue, reorderTask } from './board.mjs';
import { actor, emitEvent } from './event.mjs';
import { parseUntil } from './helpers.mjs';
import { decided, isOverseer, refusal } from './overseer.mjs';
import { holdRefusal, laneOf, laneRefusal, readHolds, setHold, unparkRefusal, waitsFor } from './task-hold.mjs';

const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const ids = (v) =>
  String(v || '')
    .split(/[,\s]+/)
    .filter(Boolean);

/** A question to a person, answered: it is done, and what waited for it reads the answer in its brief. */
function answer({ id, by, why, t, text, no }) {
  if (!text) no(`npm run task -- answer ${id} "<the decision>" --by <name>`, 2);
  if (t.role !== 'human') no(`${id} is no question to a person: npm run task -- note ${id} "…"`);
  const refused = holdRefusal(by);
  if (refused) no(refused);
  addNote(id, by, `Decided: ${text}${why ? ` Because: ${why}` : ''}`);
  moveToDone(id, `${text} (decided by ${by})`);
  return `${id} is answered. What waited for it may start and reads the answer.`;
}

const UNDO = { unpark: 'park', yes: 'drop', answer: 'reopen', drop: 'add' };
export function decide(cmd, flags, no) {
  const id = flags._[1];
  const by = str(flags.by) || actor();
  const why = str(flags.why) || str(flags.reason);
  const q = parseNextQueue();
  const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === id);
  if (!t) no(`${id || 'That'} is not on the board.`);
  if (!(cmd in UNDO)) return move(cmd, { id, by, why, q, flags }, no);
  const refused = refusal(id, { why, budget: cmd === 'unpark' && Boolean(readHolds()[id]?.parked?.budget) });
  if (refused) no(refused);
  const text = str(flags._[2]);
  const said = cmd === 'answer' ? answer({ id, by, why, t, text, no }) : move(cmd, { id, by, why, q, flags }, no);
  decided(cmd, id, { why: text ? `${text} (${why})` : why, undo: `npm run task -- ${UNDO[cmd]} ${cmd === 'drop' ? `"${t.title}"` : id}` });
  return said;
}

/** The move itself. */
function move(cmd, { id, by, why, q, flags }, no) {
  const needWhy = () => {
    if (!why) no(`Say why: npm run task -- ${cmd} ${id} --by <name> --why "…"`, 2);
  };
  const allowed = (refusal1) => {
    if (refusal1) no(refusal1);
  };
  if (cmd === 'after') {
    const list = flags._[2] === 'none' ? [] : ids(flags._.slice(2).join(','));
    if (!flags._[2]) no(`${id} waits for ${readHolds()[id]?.after?.join(', ') || 'nothing'}.`, 0);
    const bad = list.filter((x) => x === id || ![...q.inProgress, ...q.backlog, ...q.done].some((y) => y.id === x));
    if (bad.length) no(`Not on the board: ${bad.join(', ')}`);
    const round = list.find((x) => waitsFor(x, id));
    if (round) no(`${round} waits for ${id} already: neither could ever start.`);
    setHold(
      id,
      { after: list.length ? [...new Set([...(readHolds()[id]?.after || []), ...list])] : null },
      { by, msg: `${id} waits for ${list.join(', ') || 'nothing now'}` },
    );
    return `${id} waits for ${readHolds()[id]?.after?.join(', ') || 'nothing'}.`;
  }
  if (cmd === 'lane') {
    allowed(laneRefusal(by, process.env, { task: id }));
    const lane = flags._[2] === 'none' ? null : flags._[2];
    if (lane === undefined) no(`${id}'s lane: ${laneOf(id) || 'none'}`, 0);
    setHold(id, { lane }, { by, msg: `${id}'s lane is ${lane || 'none'}` });
    return `${id}'s lane is ${lane || 'none'}.`;
  }
  if (cmd === 'hold') {
    needWhy();
    allowed(holdRefusal(by));
    setHold(id, { held: { by, why, at: new Date().toISOString() } }, { by, msg: `${by} holds ${id}: ${why}` });
    return `${id} is held: no train takes it and its claim clock stands still. npm run task -- unhold ${id} --by <name>`;
  }
  if (cmd === 'unhold') {
    if (isOverseer()) no(`Refused: ${readHolds()[id]?.held?.by || 'somebody'} holds ${id}; the overseer does not lift that.`);
    allowed(holdRefusal(by));
    setHold(id, { held: null }, { by, msg: `${by} let ${id} go` });
    return `${id} is no longer held.`;
  }
  if (cmd === 'park') {
    needWhy();
    allowed(holdRefusal(by));
    const until = flags.until ? (/^T-\d+$/.test(flags.until) ? flags.until : new Date(parseUntil(flags.until).ms).toISOString()) : null;
    setHold(
      id,
      { parked: { by, why, at: new Date().toISOString(), ...(until ? { until } : {}) } },
      { by, msg: `${by} parked ${id}: ${why}` },
    );
    return `${id} is parked: nobody starts it${until ? ` until ${until}` : ''}.`;
  }
  if (cmd === 'unpark') {
    allowed(unparkRefusal(id, { by }));
    setHold(id, { parked: null });
    emitEvent({ type: 'task.unparked', agent: by, task: id, msg: `${by} unparked ${id}` });
    return `${id} may be started again.`;
  }
  if (cmd === 'yes') {
    allowed(holdRefusal(by));
    if (!readHolds()[id]?.needsYes) no(`${id} waits for nobody's yes.`);
    setHold(id, { needsYes: null }, { by, msg: `${by} agreed to ${id}` });
    return `${id} may be started.`;
  }
  if (cmd === 'drop') {
    const r = dropTask(id, { by, why });
    return r.ok ? r.message : no(r.message);
  }
  const before = cmd === 'before' ? flags._[2] : null;
  return reorderTask(id, { before, by, priority: str(flags.priority) || null })
    ? `${id} is ${before ? `before ${before}` : 'on top'}.`
    : no(`${id}${before ? ` or ${before}` : ''} is not waiting.`);
}
