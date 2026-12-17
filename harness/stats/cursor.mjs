/**
 * harness/stats/cursor.mjs — rotation-safe incremental reading of append-only JSONL files (the event log and the stats
 * spools). A file's identity is sha1(first line).slice(0, 16), so a live file renamed by rotation keeps its cursor and
 * is never read twice, and a new live file starts at 0. Files are read in 1 MB chunks, never whole; a last line with no
 * newline yet is left for the next run. Each chunk's lines and the cursor move are handed over in one store transaction.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { boardRoot, rolledEventFiles } from '../event.mjs';

export const CHUNK_BYTES = 1024 * 1024;
// The read buffer of the last drain, taken by the next one of the same size: four files cost one buffer, not four.
let spare = null;

/** The event log of `root` as the harness writes it: AGENT_EVENTS_FILE (relative to the board's checkout) or .studio/events.jsonl. */
export function eventLogOf(root, env = process.env) {
  const board = boardRoot(root);
  return env.AGENT_EVENTS_FILE ? path.resolve(board, env.AGENT_EVENTS_FILE) : path.join(board, '.studio', 'events.jsonl');
}

/** The event files to drain, oldest first: rotated `events-<stamp>.jsonl` files in name order, then the live file. */
export function eventFiles(root, env = process.env) {
  const live = eventLogOf(root, env);
  return [...rolledEventFiles(live)].reverse().concat(fs.existsSync(live) ? [live] : []);
}

/** The identity of a file: sha1 of its first whole line, 16 hex characters; null while it has no whole line. */
export function fileIdentity(file) {
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return null; }
  try {
    const parts = [];
    const buf = Buffer.allocUnsafe(64 * 1024);
    let pos = 0;
    for (;;) {
      const n = fs.readSync(fd, buf, 0, buf.length, pos);
      if (n <= 0) return null;
      const nl = buf.subarray(0, n).indexOf(10);
      if (nl !== -1) { parts.push(Buffer.from(buf.subarray(0, nl))); break; }
      parts.push(Buffer.from(buf.subarray(0, n)));
      pos += n;
    }
    return createHash('sha1').update(Buffer.concat(parts)).digest('hex').slice(0, 16);
  } finally { fs.closeSync(fd); }
}

/**
 * Reads `file` from its stored cursor to its last whole line. onLines(lines) gets each chunk's lines (strings) inside a
 * store transaction that also moves the cursor past them. keep(buf, start, end), when given, picks lines before they
 * are decoded (an unmapped line costs no string); one read buffer is reused (no 1 MB strings). stop(): asked before
 * each chunk and after each line; true ends the drain, cursor past the last line applied. { id, lines, from, to, stopped }.
 */
export function drainFile(store, file, onLines, { chunkBytes = CHUNK_BYTES, keep = null, stop = null } = {}) {
  const id = fileIdentity(file);
  if (!id) return { id: null, lines: 0, from: 0, to: 0 };
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch { return { id, lines: 0, from: 0, to: 0 }; }
  const name = path.basename(file);
  let count = 0;
  let buf = null;
  try {
    const size = fs.fstatSync(fd).size;
    const from = Math.min(store.cursor(id), size);
    let pos = from;
    buf = spare?.length === chunkBytes ? spare : Buffer.allocUnsafe(chunkBytes);
    spare = null;
    let held = 0;
    while (pos + held < size) {
      if (held === buf.length) { const bigger = Buffer.allocUnsafe(buf.length * 2); buf.copy(bigger, 0, 0, held); buf = bigger; }
      const n = fs.readSync(fd, buf, held, Math.min(buf.length - held, size - pos - held), pos + held);
      if (n <= 0) break;
      const len = held + n;
      const last = buf.lastIndexOf(10, len - 1);
      if (last === -1) { held = len; continue; }
      const lines = [];
      const ends = [];
      for (let s0 = 0; s0 < last;) {
        const e = buf.indexOf(10, s0);
        if (e > s0 && (!keep || keep(buf, s0, e))) { lines.push(buf.toString('utf8', s0, e)); ends.push(pos + e + 1); }
        s0 = e + 1;
      }
      if (stop && stop()) return { id, lines: count, from, to: pos, stopped: true };
      const setAt = (offset) => store.setCursor(id, { name, offset, size });
      const cut = stop ? applyUntil(store, lines, ends, onLines, stop, setAt) : lines.length;
      const to = cut < lines.length ? ends[cut - 1] : pos + last + 1;
      count += cut;
      if (!stop) store.transaction(() => { if (lines.length) onLines(lines); store.setCursor(id, { name, offset: to, size }); });
      else setAt(to);
      if (cut < lines.length) return { id, lines: count, from, to, stopped: true };
      buf.copy(buf, 0, last + 1, len);
      held = len - last - 1;
      pos += last + 1;
    }
    return { id, lines: count, from, to: pos, stopped: false };
  } finally { if (buf?.length === chunkBytes) spare = buf; fs.closeSync(fd); }
}

/** Applies lines one at a time until stop() says so, then moves the cursor past the last one: one transaction. */
function applyUntil(store, lines, ends, onLines, stop, setAt) {
  let i = 0;
  store.transaction(() => {
    while (i < lines.length) {
      onLines([lines[i]]);
      i += 1;
      if (stop()) break;
    }
    if (i) setAt(ends[i - 1]);
  });
  return i;
}
