/**
 * harness/ask-escalate-pass.mjs — 3.70 (d): one pass of the unanswered-ask escalation, written so it cannot flood.
 * State (its own file, .studio/ask-escalation.json, never capped by count): { since, seen: { id: time }, stale,
 * posted: [ms], held, moreAt }. With no state file (first run, or a studio from before this version) every ask that is unanswered
 * now is marked seen and ONE summary line is posted; queued escalation notices that would not be posted are removed
 * from the Communicator's queue. After that: an ask is escalated once; one whose task is over, or older than 24 hours when
 * first seen, is only counted; at most 6 notices in any 60 minutes, and the rest are held and summed in one line an hour at most.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeAtomic } from './fsafe.mjs';

const MIN = 60000;
const HOUR = 60 * MIN;
const STALE_H = 24;
const KEEP_DAYS = 7;
const CAP_PER_HOUR = 6;
const KIND = 'ask-unanswered:';
const LIST = '`npm run ask -- list --open`';
export const askId = (a) => `${a.agent}|${a.task || '-'}|${a.ts}`;

/** Is an ask's task over (done or parked; a dropped one has its task.dropped event), by the board files at `root`? */
export function taskOverAt(root) {
  return (task) => {
    if (!task) return false;
    const read = (f) => { try { return fs.readFileSync(path.join(root, 'studio', f), 'utf8'); } catch { return null; } };
    const mark = new RegExp(`\\*\\*${String(task).replace(/[^\w-]/g, '')}\\*\\*`);
    const [next, done] = [read('NEXT.md'), read('DONE.md')];
    if (done && mark.test(done) && !(next && mark.test(next))) return true;
    return Boolean(readJson(path.join(root, 'studio', 'task-holds.json'), {})?.tasks?.[task]?.parked);
  };
}

const ENDED = /^task\.(done|dropped|parked|closed)/;
const overByEvents = (events, a) => events.some((e) => e.task && e.task === a.task && ENDED.test(e.type || '')
  && Date.parse(e.ts || '') >= Date.parse(a.ts));

/** Remove the escalation's own unposted notices that this version would not post (older than 24 h, or past the cap). */
function cleanQueue(root, now) {
  const q = path.join(root, '.studio', 'comm', 'notices.jsonl');
  let lines;
  try { lines = fs.readFileSync(q, 'utf8').split('\n').filter(Boolean); } catch { return 0; }
  const st = readJson(path.join(root, '.studio', 'comm', 'state.json'), {}) || {};
  const sent = new Set([...(st.notices || []), ...Object.keys(st.sent || {})]);
  const rows = lines.map((l) => { try { return { l, n: JSON.parse(l) }; } catch { return { l, n: null }; } });
  const mine = rows.filter((r) => String(r.n?.key || '').startsWith(KIND) && !sent.has(r.n.key));
  const fresh = mine.filter((r) => now - (Date.parse(r.n.at) || 0) < STALE_H * HOUR).slice(-CAP_PER_HOUR);
  const drop = new Set(mine.filter((r) => !fresh.includes(r)));
  if (!drop.size) return 0;
  try { writeAtomic(q, rows.filter((r) => !drop.has(r)).map((r) => `${r.l}\n`).join('')); } catch { return 0; }
  return drop.size;
}

const days = (ms) => Math.max(1, Math.round(ms / (24 * HOUR)));

function firstRun({ asks, now, ctx, state }) {
  const removed = cleanQueue(ctx.root, now);
  for (const a of asks) state.seen[askId(a)] = new Date(now).toISOString();
  const n = asks.length;
  if (!n && !removed) return [];
  const oldest = asks.reduce((m, a) => Math.min(m, Date.parse(a.ts)), now);
  const head = n ? `${n} asks had no answer when escalation was turned on (oldest ${days(now - oldest)} days). ${LIST} shows them.` : '';
  const tail = removed ? ` (removed ${removed} queued old ${removed === 1 ? 'notice' : 'notices'})` : '';
  say(ctx, `${KIND}summary:${now}`, `${head}${tail}`.trim(), { count: n, removed });
  return [];
}

/** One summary line: a notice for the Communicator and an ask.escalated.summary event (meta: the counts). */
function say(ctx, key, text, meta) {
  const line = `${ctx.who}: ${text}`;
  try { ctx.notice({ key, kind: 'alert', text: line }); } catch {}
  const ev = { type: 'ask.escalated.summary', agent: 'harness', to: ctx.who, status: 'warn' };
  try { ctx.emit({ ...ev, msg: line.slice(0, 400), meta }); } catch {}
}

/** The one line that answers an ask: an event to the asker, which counts as an answer. '' for a name no shell should get. */
function answerCommand(a) {
  if (![a.agent, a.task || 'none'].every((x) => /^[\w.-]{1,60}$/.test(x))) return '';
  const on = a.task ? ` --task ${a.task}` : '';
  return ` Answer: \`node harness/event.mjs --type agent.answer --agent <you> --to ${a.agent}${on} --msg "<answer>"\``;
}

function notify(ctx, a, now) {
  const on = a.task ? ` (on ${a.task})` : '';
  const text = `${ctx.who}: ${a.agent} asked the Producer ${a.ageMin} min ago${on} and nobody answered: "${a.msg}"${answerCommand(a)}`;
  try { ctx.notice({ key: `${KIND}${askId(a)}`, kind: 'alert', text }); } catch {}
  const ev = { type: 'ask.escalated', agent: 'harness', to: ctx.who, task: a.task || undefined, status: 'warn' };
  try { ctx.emit({ ...ev, msg: text.slice(0, 400), meta: { asker: a.agent, at: a.ts } }); } catch {}
}

function laterRun({ asks, events, now, ctx, state }) {
  const fresh = [];
  for (const a of asks) {
    const id = askId(a);
    if (state.seen[id]) continue;
    state.seen[id] = new Date(now).toISOString();
    if (now - Date.parse(a.ts) > STALE_H * HOUR) state.stale = (state.stale || 0) + 1;
    else if (!ctx.taskOver(a.task) && !overByEvents(events, a)) fresh.push(a);
  }
  state.posted = (state.posted || []).filter((t) => now - t < HOUR);
  const room = Math.max(0, CAP_PER_HOUR - state.posted.length);
  const out = fresh.slice(0, room);
  for (const a of out) { notify(ctx, a, now); state.posted.push(now); }
  state.held = (state.held || 0) + fresh.length - out.length;
  if (state.held && now - (state.moreAt || 0) >= HOUR) {
    say(ctx, `${KIND}more:${now}`, `and ${state.held} more unanswered asks: ${LIST}`, { held: state.held });
    state.held = 0; state.moreAt = now;
  }
  return out;
}

/** One pass over `asks` (unansweredAsks' rows). ctx: { file, root, who, emit, notice, taskOver }. Returns the asks posted. */
export function escalationPass({ asks, events = [], now, ctx }) {
  const saved = readJson(ctx.file, null);
  const first = !(saved && typeof saved === 'object' && saved.seen);
  const state = first ? { since: new Date(now).toISOString(), seen: {}, stale: 0, posted: [] } : saved;
  const live = asks.filter((a) => now - Date.parse(a.ts) < KEEP_DAYS * 24 * HOUR);
  const out = first ? firstRun({ asks: live, now, ctx, state }) : laterRun({ asks: live, events, now, ctx, state });
  const open = new Set(live.map(askId));
  const old = KEEP_DAYS * 24 * HOUR;
  for (const [id, t] of Object.entries(state.seen)) if (!open.has(id) || now - Date.parse(t) > old) delete state.seen[id];
  try {
    fs.mkdirSync(path.dirname(ctx.file), { recursive: true });
    writeAtomic(ctx.file, `${JSON.stringify(state)}\n`);
  } catch { /* best effort */ }
  return out;
}
