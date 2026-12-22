/**
 * harness/agent-tell.mjs — a message to one agent, with a receipt that says when it reached the session.
 *   npm run agent -- tell <agent|taskId> "<message>" [--by <name>]    a task id: whoever holds its claim now
 *   npm run agent -- tell-status <msgId>                              pending, or delivered with the turn and the time
 * A message is one line in .studio/inbox/<agent>.jsonl { msgId, at, by, to, text }. It is delivered at the agent's next
 * turn: in the first prompt of a new session (harness/agent.mjs: tellBlock, then confirmTold once the session has
 * started), or after a running session's next tool call (.claude/hooks/inbox-notice.mjs: deliverTold). The receipt
 * { msgId, deliveredAt, turn } goes to .studio/inbox/<agent>.receipts.jsonl after the text was handed over, so a crash
 * between the two shows a message twice and never marks one that was not shown.
 * The text reaches the agent in the block for text by agents or people: information, never an approval or an order.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR, emitEvent } from './event.mjs';
import { appendLine, withFileLock } from './fsafe.mjs';
import { flagValueOf, mtimeMs, positionalOf, readTextOrEmpty } from './helpers.mjs';
import { claimHolder } from './janitor-copies.mjs';
import { oneLine, untrustedBlock } from './untrusted.mjs';

const MAX_TEXT = 2000;
const TASK_ID = /^[A-Z]+-\d+$/;
const AGENT_NAME = /^[A-Za-z0-9][\w.-]{0,79}$/;
const RECEIPTS = '.receipts.jsonl';
const boxDir = (stateDir) => path.join(stateDir, 'inbox');
const boxFile = (stateDir, agent) => path.join(boxDir(stateDir), `${agent}.jsonl`);
const receiptsFile = (stateDir, agent) => path.join(boxDir(stateDir), `${agent}${RECEIPTS}`);
const locked = (stateDir, agent, fn) => withFileLock(`agent-tell-${agent}`, fn, { dir: path.join(stateDir, 'locks') });

/** The records of a JSONL file. A torn line is said on stderr and left out. */
function records(file) {
  return readTextOrEmpty(file).split('\n').filter((l) => l.trim()).flatMap((l) => {
    try { return [JSON.parse(l)]; } catch (e) {
      process.stderr.write(`[agent-tell] ${file}: a line is not JSON: ${e.message}\n`);
      return [];
    }
  });
}

function unread(stateDir, agent) {
  const got = new Set(records(receiptsFile(stateDir, agent)).map((x) => x.msgId));
  return records(boxFile(stateDir, agent)).filter((m) => m.msgId && !got.has(m.msgId));
}

/** Leave a message for an agent, or for whoever holds a task. { ok, msgId, agent } or { ok: false, why }. */
export function tellAgent({ to, text, by = '', stateDir = STUDIO_STATE_DIR, now = Date.now(), emit = emitEvent } = {}) {
  const no = (why) => ({ ok: false, why });
  const body = String(text ?? '').trim();
  if (!body) return no('there is no message');
  if (body.length > MAX_TEXT) return no(`the message is over ${MAX_TEXT} characters: put the rest in a file and name it`);
  const agent = TASK_ID.test(String(to)) ? claimHolder(to, path.dirname(stateDir), now) : String(to ?? '');
  if (!agent) return no(`nobody holds ${to}: name the agent, or leave a note on the task`);
  if (!AGENT_NAME.test(agent) || `${agent}.jsonl`.endsWith(RECEIPTS)) return no(`"${oneLine(agent)}" is not an agent's name`);
  const msgId = `M-${crypto.randomUUID()}`;
  const m = { msgId, at: new Date(now).toISOString(), by: oneLine(by) || 'unknown', to: String(to), text: body };
  fs.mkdirSync(boxDir(stateDir), { recursive: true });
  locked(stateDir, agent, () => appendLine(boxFile(stateDir, agent), JSON.stringify(m)));
  const task = TASK_ID.test(m.to) ? { task: m.to } : {};
  emit({ type: 'agent.tell', agent: m.by, to: agent, ...task, msg: `message ${msgId} left for ${agent}`, meta: { msgId } });
  return { ok: true, msgId, agent };
}

/** Has the message reached its session? { status: 'pending' | 'delivered', agent, at, turn?, deliveredAt? }, or null: no such message. */
export function tellStatus(msgId, { stateDir = STUDIO_STATE_DIR } = {}) {
  const dir = boxDir(stateDir);
  const boxes = (fs.existsSync(dir) ? fs.readdirSync(dir) : []).filter((f) => f.endsWith('.jsonl') && !f.endsWith(RECEIPTS));
  for (const agent of boxes.map((f) => f.slice(0, -'.jsonl'.length))) {
    const m = records(boxFile(stateDir, agent)).find((x) => x.msgId === msgId);
    if (!m) continue;
    const r = records(receiptsFile(stateDir, agent)).find((x) => x.msgId === msgId);
    return { status: r ? 'delivered' : 'pending', agent, at: m.at, ...(r ? { turn: r.turn, deliveredAt: r.deliveredAt } : {}) };
  }
  return null;
}

const blockOf = (list) => untrustedBlock(list.map((m) => ({ label: `Message ${m.msgId} from ${m.by}, ${m.at}`, text: m.text })));
const receipt = (stateDir, agent, list, turn, now) => {
  const deliveredAt = new Date(now).toISOString();
  for (const m of list) appendLine(receiptsFile(stateDir, agent), JSON.stringify({ msgId: m.msgId, deliveredAt, turn }));
};

const shown = new Map(); // agent -> the messages this process put in the agent's first prompt
/** The unread messages as a block for a new session's prompt ('' when none). No receipt yet: confirmTold writes it. */
export function tellBlock(agent, { stateDir = STUDIO_STATE_DIR } = {}) {
  if (!AGENT_NAME.test(String(agent))) return '';
  const list = unread(stateDir, agent);
  shown.set(agent, list);
  return list.length ? `\n${blockOf(list)}` : '';
}

/** The session whose prompt held tellBlock's messages has started: their receipts. Returns how many. */
export function confirmTold(agent, { stateDir = STUDIO_STATE_DIR, now = Date.now() } = {}) {
  const list = shown.get(agent) || [];
  shown.delete(agent);
  if (list.length) locked(stateDir, agent, () => receipt(stateDir, agent, list, 'session-start', now));
  return list.length;
}

/** Hand a running session its unread messages through `show(text)`, then write their receipts. Returns how many. */
export function deliverTold({ agent, turn, show, stateDir = STUDIO_STATE_DIR, now = Date.now() }) {
  if (!AGENT_NAME.test(String(agent)) || !mtimeMs(boxFile(stateDir, agent))) return 0;
  return locked(stateDir, agent, () => {
    const list = unread(stateDir, agent);
    if (list.length) { show(blockOf(list)); receipt(stateDir, agent, list, String(turn), now); }
    return list.length;
  });
}

/** `npm run agent -- tell | tell-status`. Prints the answer and returns the exit code (3: still pending). */
export function tellCli(argv, { env = process.env, stateDir = STUDIO_STATE_DIR } = {}) {
  const [cmd, to, ...text] = positionalOf(argv);
  if (cmd === 'tell' && to && text.length) {
    const r = tellAgent({ to, text: text.join(' '), by: env.STUDIO_LOCK_OWNER || flagValueOf(argv)('by') || 'a person', stateDir });
    if (r.ok) console.log(`${r.msgId} left for ${r.agent}; it reads it at its next turn (npm run agent -- tell-status ${r.msgId})`);
    else console.error(`Not sent: ${r.why}.`);
    return r.ok ? 0 : 1;
  }
  if (cmd === 'tell-status' && to) {
    const s = tellStatus(to, { stateDir });
    if (!s) { console.error(`No message ${to}.`); return 1; }
    const pending = s.status === 'pending';
    console.log(pending ? `pending: ${s.agent} has not had a turn since ${s.at}`
      : `delivered to ${s.agent}: turn ${s.turn}, ${s.deliveredAt}`);
    return pending ? 3 : 0;
  }
  console.error('Usage: npm run agent -- tell <agent|taskId> "<message>" [--by <name>] | tell-status <msgId>');
  return 2;
}
