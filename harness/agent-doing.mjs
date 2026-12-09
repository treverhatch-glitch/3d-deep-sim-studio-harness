/**
 * harness/agent-doing.mjs — what an agent is doing now, read from its session log (3.5.0).
 * The launcher keeps each claude session's stream-json log. Its newest assistant tool call becomes one plain line
 * ("editing <file>", "running <command>", ...), so no agent has to stop and say it. `npm run agent -- now` still works:
 * its text wins while it is under 10 minutes old.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { scrub } from './secrets.mjs';

const TAIL_BYTES = 64 * 1024;
export const FRESH_NOW_MS = 10 * 60000;
const flat = (v) => String(v ?? '').replace(/\s+/g, ' ').trim();

/** One line for one tool call, or null. */
function lineOfTool(name, input = {}) {
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(name)) return `editing ${flat(input.file_path || input.notebook_path)}`;
  if (name === 'Read') return `reading ${flat(input.file_path)}`;
  if (name === 'Bash') return `running ${flat(input.command).slice(0, 60)}`;
  if (name === 'Grep' || name === 'Glob') return `searching for ${flat(input.pattern)}`;
  return name ? `using ${name}` : null;
}

/** The line for the newest assistant message in a log's text (stream-json lines), or '' when there is none. */
export function doingFromLog(text) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    let e;
    try { e = JSON.parse(lines[i]); } catch { continue; }
    if (e?.type !== 'assistant' || !Array.isArray(e.message?.content)) continue;
    const blocks = e.message.content;
    const tool = [...blocks].reverse().find((b) => b?.type === 'tool_use');
    const said = [...blocks].reverse().find((b) => b?.type === 'text' && flat(b.text));
    // The secret scrub runs on the whole text first, so the cut cannot leave half a token.
    const clean = (v) => scrub(flat(v)).text;
    if (tool) {
      const input = Object.fromEntries(['file_path', 'notebook_path', 'command', 'pattern'].map((k) => [k, clean(tool.input?.[k])]));
      return lineOfTool(tool.name, input);
    }
    if (said) return clean(said.text).slice(0, 80);
  }
  return '';
}

/** The last 64 KB of a file ('' when it cannot be read). */
function tail(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size;
      const buf = Buffer.alloc(Math.min(TAIL_BYTES, size));
      fs.readSync(fd, buf, 0, buf.length, size - buf.length);
      return buf.toString('utf8');
    } finally { fs.closeSync(fd); }
  } catch { return ''; }
}

/**
 * The text to show for a session record: its own `now` when under 10 minutes old, else the line from its log marked
 * "(from the log)", else its older own text. '' when there is neither.
 */
export function nowOf(s, { root = REPO_ROOT, now = Date.now() } = {}) {
  if (!s) return '';
  const own = flat(s.now);
  const at = Date.parse(s.nowAt || '');
  if (own && Number.isFinite(at) && now - at < FRESH_NOW_MS) return own;
  const line = s.log ? doingFromLog(tail(path.resolve(root, s.log))) : '';
  return line ? `${line} (from the log)` : own;
}
