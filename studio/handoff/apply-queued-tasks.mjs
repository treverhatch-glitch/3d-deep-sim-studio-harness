#!/usr/bin/env node
// Replays the entries of queued-tasks.json onto the board, once each. Run it right after the merge.
// Default: a dry run that files nothing. --apply files each entry that is not on the board yet, through the
// board's own command (node harness/task.mjs add). A marker "[queued:<dedupeKey>]" at the end of the task's
// title says the entry is filed; a second run finds the marker on the board and files nothing.
// The task's body is not stored: task add has no body flag (its --note is a conductor ruling, which the
// autonomy scorecard counts as an intervention), so only the title and the marker are filed.
//
// Usage: node studio/handoff/apply-queued-tasks.mjs [--apply] [--file <queued-tasks.json>] [--root <studio root>] [--json]
// Exit: 0 nothing refused; 1 the board refused an entry; 2 the file does not validate, or the board cannot be read.

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_FILE = path.join(HERE, 'queued-tasks.json');
const DEFAULT_ROOT = path.resolve(HERE, '..', '..');
const KEY_RE = /^[a-z0-9][a-z0-9:._-]{2,80}$/;
const REPOS = ['G', 'H'];
const PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
const USAGE = 'Usage: node studio/handoff/apply-queued-tasks.mjs [--apply] [--file <queued-tasks.json>] '
  + '[--root <studio root>] [--json]';

function parseArgs(argv) {
  const opts = { apply: false, json: false, file: DEFAULT_FILE, root: DEFAULT_ROOT, help: false, bad: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--file' || a === '--root') {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith('--')) opts.bad.push(`${a} needs a value`);
      else { opts[a.slice(2)] = path.resolve(v); i += 1; }
    } else opts.bad.push(`unknown option ${a}`);
  }
  return opts;
}

// Every problem with the file, or [] when it is fine. Nothing is filed before this passes.
function validate(doc) {
  const problems = [];
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return ['the file is not a JSON object'];
  if (doc.schema !== 1) problems.push(`schema must be 1 (found ${JSON.stringify(doc.schema)})`);
  if (!Array.isArray(doc.tasks)) return [...problems, 'tasks must be an array'];
  const seen = new Set();
  doc.tasks.forEach((t, i) => {
    const at = `tasks[${i}]`;
    if (!t || typeof t !== 'object' || Array.isArray(t)) { problems.push(`${at}: not an object`); return; }
    const key = t.dedupeKey;
    if (typeof key !== 'string' || !KEY_RE.test(key)) {
      problems.push(`${at}: dedupeKey ${JSON.stringify(key)} must match ${KEY_RE}`);
    }
    else if (seen.has(key)) problems.push(`${at}: dedupeKey ${key} is used twice`);
    else seen.add(key);
    const name = typeof key === 'string' ? key : at;
    const title = typeof t.title === 'string' ? t.title.trim() : '';
    if (typeof t.title !== 'string') problems.push(`${name}: title is missing`);
    else if (title.length < 5 || title.length > 140) {
      problems.push(`${name}: title must be 5 to 140 characters (found ${title.length})`);
    }
    else if (/[\r\n]/.test(title)) problems.push(`${name}: title must be one line`);
    if (!REPOS.includes(t.repo)) problems.push(`${name}: repo must be G or H (found ${JSON.stringify(t.repo)})`);
    if (typeof t.track !== 'string' || !t.track.trim()) problems.push(`${name}: track is missing`);
    if (typeof t.body !== 'string' || !t.body.trim()) problems.push(`${name}: body is missing`);
    if (t.priority !== undefined && !PRIORITIES.includes(t.priority)) {
      problems.push(`${name}: priority must be one of ${PRIORITIES.join(', ')} (found ${JSON.stringify(t.priority)})`);
    }
  });
  return problems;
}

function firstLine(s) {
  return String(s || '').split('\n').map((x) => x.trim()).find(Boolean) || '';
}

// The JSON object a harness command prints last: a line starting with "{" through the end of the output.
function jsonFrom(text) {
  const s = String(text || '');
  const at = s.lastIndexOf('\n{');
  const start = s.startsWith('{') ? 0 : at < 0 ? -1 : at + 1;
  if (start < 0) return null;
  try { return JSON.parse(s.slice(start)); } catch { return null; }
}

// Runs the board's own harness command in the root (its harness, its board).
function runTask(root, args) {
  return spawnSync(process.execPath, [path.join(root, 'harness', 'task.mjs'), ...args], {
    cwd: root, windowsHide: true, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

// Marker key -> id of the task carrying it, read from the board's own list (open and done tasks).
function boardMarkers(root) {
  const r = runTask(root, ['list', '--all']);
  const q = r.status === 0 ? jsonFrom(r.stdout) : null;
  if (!q) {
    const why = firstLine(r.stderr) || `exit ${r.status}`;
    return { error: `cannot read the board (harness/task.mjs list --all): ${why}` };
  }
  const found = new Map();
  for (const t of [...(q.inProgress || []), ...(q.backlog || []), ...(q.done || [])]) {
    const re = /\[queued:([^\]]+)\]/g;
    const text = JSON.stringify(t);
    let m = re.exec(text);
    while (m) {
      if (!found.has(m[1])) found.set(m[1], t.id);
      m = re.exec(text);
    }
  }
  return { found };
}

// Files one entry through task add. Returns { id } or { reason }.
function fileEntry(root, t, marker) {
  const args = ['add', `${t.title.trim()} ${marker}`, '--track', t.track.trim(), '--priority', t.priority || 'P1', '--json'];
  const r = runTask(root, args);
  const out = jsonFrom(r.stdout);
  if (out && out.duplicate) return { reason: `the same title is already on the board as ${out.id}` };
  if (r.status === 0 && out && out.id) return { id: out.id };
  if (out && out.queued === false) return { reason: out.reason || 'the board refused it' };
  return { reason: firstLine(r.stderr) || firstLine(r.stdout) || `task add exited ${r.status}` };
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) { console.log(USAGE); process.exit(0); }
  const fail = (problems) => {
    for (const p of problems) console.error(`INVALID: ${p}`);
    console.error(`${problems.length} problem(s): nothing filed.`);
    if (opts.json) console.log(JSON.stringify({ apply: opts.apply, rows: [], queued: 0, skipped: 0, refused: 0, problems }));
    process.exit(2);
  };
  if (opts.bad.length) fail(opts.bad);

  let doc;
  try {
    doc = JSON.parse(fs.readFileSync(opts.file, 'utf8'));
  } catch (err) {
    fail([`cannot read ${opts.file}: ${err.message}`]);
  }
  const problems = validate(doc);
  if (problems.length) fail(problems);

  const board = boardMarkers(opts.root);
  if (board.error) fail([board.error]);

  const rows = [];
  for (const t of doc.tasks) {
    const key = t.dedupeKey;
    const marker = `[queued:${key}]`;
    if (board.found.has(key)) {
      rows.push({ dedupeKey: key, status: 'SKIPPED_EXISTS', id: board.found.get(key) });
    } else if (!opts.apply) {
      rows.push({ dedupeKey: key, status: 'WOULD_QUEUE', title: t.title.trim() });
    } else {
      const r = fileEntry(opts.root, t, marker);
      if (r.id) { rows.push({ dedupeKey: key, status: 'QUEUED', id: r.id }); board.found.set(key, r.id); }
      else rows.push({ dedupeKey: key, status: 'REFUSED', reason: r.reason });
    }
  }

  const count = (s) => rows.filter((r) => r.status === s).length;
  const queued = count('QUEUED');
  const skipped = count('SKIPPED_EXISTS');
  const refused = count('REFUSED');
  const wouldQueue = count('WOULD_QUEUE');
  if (opts.json) {
    console.log(JSON.stringify({ apply: opts.apply, rows, queued, skipped, refused, wouldQueue }));
  } else {
    for (const r of rows) {
      if (r.status === 'QUEUED') console.log(`QUEUED ${r.dedupeKey} -> ${r.id}`);
      else if (r.status === 'WOULD_QUEUE') console.log(`WOULD_QUEUE ${r.dedupeKey}: ${r.title}`);
      else if (r.status === 'SKIPPED_EXISTS') console.log(`SKIPPED_EXISTS ${r.dedupeKey} (${r.id})`);
      else console.log(`REFUSED ${r.dedupeKey}: ${r.reason}`);
    }
    console.log(opts.apply ? `queued ${queued}, skipped ${skipped}, refused ${refused}`
      : `would queue ${wouldQueue}, skipped ${skipped}`);
  }
  process.exit(refused ? 1 : 0);
}

main();
