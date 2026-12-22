#!/usr/bin/env node
// PostToolUse hook, three small jobs after a launched session's tool call. Any trouble is one stderr line and exit 0, so
// the hook can never hold a session up; with nothing new it reads no file's content.
//   notice    something was routed to the task this session holds (harness/threads.mjs writes .studio/inbox-notice/<agent>.json):
//             told once, how many follow-ups and the command to read them. Never their text.
//   messages  what `npm run agent -- tell` left for this session, in the marked block, with a receipt (harness/agent-tell.mjs)
//   activity  .studio/heartbeat/activity-<agent>.json, at most once a minute: the session is at work (harness/status-truth.mjs)
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const mtime = (f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs || 0;

function notice(state, name) {
  const file = path.join(state, 'inbox-notice', `${name}.json`);
  const claim = `${file}.claim.${process.pid}.${Date.now()}`;
  try { fs.renameSync(file, claim); } catch { return ''; } // no notice, or another call of this hook took it
  let n;
  try { n = JSON.parse(fs.readFileSync(claim, 'utf8')); } finally { fs.rmSync(claim, { force: true }); }
  const task = /^[A-Z]+-\d+$/.test(String(n.task || '')) ? n.task : null;
  if (!task) return '';
  const count = Math.max(1, Math.min(999, Number(n.n) || 1));
  return `New in ${task}'s inbox: ${count} follow-up(s) routed to your task (a CI or merge-train result, or a message tied to it). Read them: npm run thread -- inbox ${task}`;
}

function activity(state, name) {
  const file = path.join(state, 'heartbeat', `activity-${name}.json`);
  if (!fs.existsSync(state) || Date.now() - mtime(file) < 60000) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(`${file}.${process.pid}.tmp`, `${JSON.stringify({ at: new Date().toISOString() })}\n`);
  fs.renameSync(`${file}.${process.pid}.tmp`, file);
}

let answered = false; // the tool reads one JSON answer: a second line would lose both
function say(additionalContext) {
  if (answered) return;
  answered = true;
  fs.writeSync(1, `${JSON.stringify({ hookSpecificOutput: { hookEventName: 'PostToolUse', additionalContext } })}\n`);
}

/** The session's unread messages after `head` in the one answer a hook may give. Returns whether it answered. */
async function messages({ root, state, owner, head }) {
  const box = path.join(state, 'inbox', `${owner}.jsonl`);
  if (!mtime(box) || mtime(box) < mtime(path.join(state, 'inbox', `${owner}.receipts.jsonl`))) return false;
  const { deliverTold } = await import(pathToFileURL(path.join(root, 'harness', 'agent-tell.mjs')).href);
  let id = '';
  try { id = JSON.parse(fs.readFileSync(0, 'utf8')).tool_use_id || ''; } catch { /* no input: the turn has no id */ }
  const turn = id ? `after-tool:${id}` : 'after-tool';
  return deliverTold({ agent: owner, turn, stateDir: state, show: (text) => say([head, text].filter(Boolean).join('\n\n')) }) > 0;
}

async function main() {
  const owner = String(process.env.STUDIO_LOCK_OWNER || '').trim();
  if (!owner) return;
  const root = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  const state = path.join(root, '.studio');
  const name = owner.replace(/[^\w.-]/g, '_');
  const quietly = async (what, fn) => { try { return await fn(); } catch (e) { process.stderr.write(`[inbox-notice] ${what}: ${e.message}\n`); return ''; } };
  await quietly('activity', () => activity(state, name));
  if (process.env.STUDIO_INBOX_NOTICE === 'off') return;
  const head = await quietly('notice', () => notice(state, name));
  if (!(await quietly('messages', () => messages({ root, state, owner, head }))) && head) say(head);
}

main();
