#!/usr/bin/env node
/**
 * harness/map.mjs — a map of the repo, so an agent reads one short page instead of opening twenty files.
 *    npm run map              write .studio/MAP.md and .studio/MAP.json (a script: no model, no tokens)
 *    npm run map -- --check   exit 1 when the map is older than the code it describes
 *    npm run map -- find <name> [--harness]   where a function, constant or key is, its arguments and line range
 * The game's code by default, with the engine project studio/game.json names (read only); --harness adds the harness.
 * For each code file: the first line of its header comment, size, exports, and which lane and agent hold it. The
 * launcher refreshes the map before an agent starts, when code changed; it is studio state (.studio/), never committed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, STUDIO_STATE_DIR, boardRoot } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';
import { codeFiles, indexFile } from './codeindex.mjs';

export const MAP_MD = path.join(STUDIO_STATE_DIR, 'MAP.md');
export const MAP_JSON = path.join(STUDIO_STATE_DIR, 'MAP.json');
const CODE = /\.(mjs|js|cjs|ts|tsx|jsx|py|gd|cs|gdshader|html|css)$/i;
const SKIP_DIR = new Set([
  'node_modules',
  '.git',
  '.studio',
  '.lanes',
  'dist',
  'build',
  '__pycache__',
  'reports',
  'golden',
  'regressions',
  'fixtures',
  'export',
  'assets',
]);
// Where code lives: the harness, and the game (game/, web/, engine/).
const ROOTS = ['harness', 'qa', 'scripts', 'tools', 'game', 'web', 'engine', 'src'];

function walk(rel, out) {
  const full = path.join(REPO_ROOT, rel);
  if (!fs.existsSync(full)) return;
  for (const e of fs.readdirSync(full, { withFileTypes: true })) {
    const r = `${rel}/${e.name}`;
    if (e.isDirectory()) {
      if (!SKIP_DIR.has(e.name) && !e.name.startsWith('.')) walk(r, out);
    } else if (CODE.test(e.name)) out.push(r);
  }
}

/** The first sentence of a file's header comment: what it is, in the author's words. */
export function purposeOf(text) {
  const head = text.slice(0, 2500);
  const block = head.match(/\/\*\*?([\s\S]*?)\*\//);
  const lines = (block ? block[1] : head.match(/^(?:\s*(?:\/\/|#)[^\n]*\n)+/)?.[0] || '')
    .split('\n')
    .map((l) => l.replace(/^\s*(\*|\/\/|#)\s?/, '').trim())
    .filter((l) => l && !/^!|^eslint|^@/.test(l));
  const first = lines.join(' ').replace(/^[\w./-]+\.(m?js|py|gd|ts)\s*[—–-]\s*/, '');
  return (first.split(/(?<=[.!?])\s/)[0] || '').slice(0, 160);
}
export function exportsOf(text) {
  const names = [...text.matchAll(/^export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|const|let|class)\s+([A-Za-z_$][\w$]*)/gm)].map(
    (m) => m[1],
  );
  const listed = [...text.matchAll(/^export\s*\{([^}]+)\}/gm)].flatMap((m) =>
    m[1]
      .split(',')
      .map((x) =>
        x
          .trim()
          .split(/\s+as\s+/)
          .pop(),
      )
      .filter(Boolean),
  );
  return [...new Set([...names, ...listed])];
}

export function buildMap() {
  const files = [];
  for (const r of ROOTS) walk(r, files);
  let holds = {};
  try {
    holds = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'studio', 'task-holds.json'), 'utf8')).tasks || {};
  } catch {
    // no holds
  }
  const lanes = [
    ...new Set(
      Object.values(holds)
        .map((h) => h.lane)
        .filter(Boolean),
    ),
  ];
  let locks = [];
  try {
    const dir = path.join(STUDIO_STATE_DIR, 'locks');
    locks = fs
      .readdirSync(dir)
      .map((f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')))
      .filter((l) => String(l.key).startsWith('path:'));
  } catch {
    // no locks
  }
  const rows = files.sort().map((f) => {
    const text = fs.readFileSync(path.join(REPO_ROOT, f), 'utf8');
    const lane = lanes.filter((l) => f === l || f.startsWith(`${l}/`)).sort((a, b) => b.length - a.length)[0] || null;
    const held = locks.find((l) => f === l.key.slice(5) || f.startsWith(`${l.key.slice(5)}/`));
    return {
      file: f,
      lines: text.split('\n').length,
      purpose: purposeOf(text),
      exports: /\.(m?js|ts)$/.test(f) ? exportsOf(text).slice(0, 12) : [],
      lane,
      heldBy: held?.owner || null,
    };
  });
  return { at: new Date().toISOString(), files: rows };
}

export function writeMap() {
  const m = buildMap();
  fs.mkdirSync(path.dirname(MAP_JSON), { recursive: true });
  fs.writeFileSync(MAP_JSON, `${JSON.stringify(m, null, 2)}\n`);
  const groups = new Map();
  for (const r of m.files) {
    const top = r.file
      .split('/')
      .slice(0, /^(game|web|engine)\//.test(r.file) ? 2 : 1)
      .join('/');
    if (!groups.has(top)) groups.set(top, []);
    groups.get(top).push(r);
  }
  const L = [
    '# Repo map (`.studio/MAP.md`)',
    '',
    `> Made by \`npm run map\` at ${m.at.slice(0, 16).replace('T', ' ')} UTC. Read this before searching or opening files; the launcher refreshes it when code changes. Files over 300 lines are marked: split them before two people need them.`,
    '',
  ];
  for (const [top, rows] of groups) {
    L.push(`## ${top}/`, '');
    for (const r of rows)
      L.push(
        `- \`${r.file}\` (${r.lines} lines${r.lines > 300 ? ', **big**' : ''}${r.lane ? `, lane ${r.lane}` : ''}${r.heldBy ? `, held by ${r.heldBy}` : ''})${r.purpose ? `: ${r.purpose}` : ''}${r.exports.length ? ` Exports: ${r.exports.join(', ')}.` : ''}`,
      );
    L.push('');
  }
  fs.writeFileSync(MAP_MD, `${L.join('\n')}\n`);
  return { files: m.files.length, at: m.at };
}

/** Is the map older than any code file? */
export function mapStale() {
  if (!fs.existsSync(MAP_JSON)) return true;
  const at = fs.statSync(MAP_JSON).mtimeMs;
  const files = [];
  for (const r of ROOTS) walk(r, files);
  return files.some((f) => fs.statSync(path.join(REPO_ROOT, f)).mtimeMs > at + 1000);
}

/** The engine projects studio/game.json names (engines.<name>.cwd or .folder) that are there: absolute folders. */
export function engineProjects(root = boardRoot()) {
  const engines = Object.values(readJson(path.join(root, 'studio', 'game.json'), {})?.engines || {});
  const dirs = engines.flatMap((e) => [e?.cwd, e?.folder]).filter((d) => typeof d === 'string' && d.trim());
  return [...new Set(dirs.map((d) => path.resolve(root, d)))].filter((d) => fs.existsSync(d));
}

/** The code files a lookup reads: [{ file (as shown), full }]. The harness's own templates come last. */
export function lookupFiles({ harness = false } = {}) {
  const roots = harness ? ROOTS : ROOTS.filter((r) => !['harness', 'qa', 'scripts', 'tools'].includes(r));
  const seen = new Map();
  const add = (full) => {
    if (!seen.has(full)) seen.set(full, slash(path.relative(REPO_ROOT, full)));
  };
  for (const f of codeFiles(REPO_ROOT, roots)) add(path.join(REPO_ROOT, f));
  for (const d of engineProjects()) {
    const holdsUs = !path.relative(d, REPO_ROOT).startsWith('..') && !path.isAbsolute(path.relative(d, REPO_ROOT));
    if (!holdsUs) for (const f of codeFiles(d, [''])) add(path.join(d, f));
  }
  return [...seen]
    .map(([full, file]) => ({ file, full, template: /^(?:engine)\/_/.test(file) }))
    .sort((a, b) => Number(a.template) - Number(b.template));
}

/**
 * Where a name is: functions (with arguments and line range), types and top-level constants, and keys of top-level
 * object literals (TUNING.ghostLungeRange). Case-insensitive; an exact name sorts first; a query with a dot also
 * matches Type.Member. A file that has the word but can't be followed is a last row of kind 'unread', with why.
 */
export async function findName(query, { harness = false } = {}) {
  const q = String(query || '').toLowerCase();
  const word = q.split('.').pop();
  const dotted = word !== q;
  const is = (name, owner) => (dotted && owner ? `${owner}.${name}` : name).toLowerCase().includes(q);
  const exact = (name, owner) =>
    name.toLowerCase() === q || (dotted && Boolean(owner) && `.${owner}.${name}`.toLowerCase().endsWith(`.${q}`));
  const hits = [];
  const unread = [];
  for (const { file, full, template } of lookupFiles({ harness })) {
    const text = fs.readFileSync(full, 'utf8');
    if (!text.toLowerCase().includes(word)) continue;
    const ix = indexFile(file, text);
    if (ix.problem) unread.push({ file, kind: 'unread', name: q, start: ix.problem.line, end: ix.problem.line, why: ix.problem.what });
    const hit = (row, name, owner) => {
      if (is(name, owner)) hits.push({ file, template, ...row, exact: exact(name, owner) });
    };
    for (const fn of ix.functions) hit(fn, fn.name, fn.in);
    for (const n of ix.names) {
      hit({ ...n, keys: n.keys ? n.keys.length : undefined }, n.name, n.in);
      for (const k of n.keys || []) hit({ kind: 'key', name: `${n.name}.${k.name}`, start: k.line, end: k.line }, k.name, n.name);
    }
  }
  const order = (a, b) =>
    Number(b.exact) - Number(a.exact) || Number(a.template) - Number(b.template) || a.file.localeCompare(b.file) || a.start - b.start;
  return [...hits.sort(order).slice(0, 40), ...unread.slice(0, 10)];
}

/** One hit as `map -- find` prints it. */
function hitLine(h) {
  const at = `${h.file}:${h.start}${h.end !== h.start ? `-${h.end}` : ''}  `;
  const name = h.in ? `${h.in}.${h.name}` : h.name;
  if (h.kind === 'unread') return `${at}NOT LISTED: this file has the word, and it can't be followed here (${h.why}): search it`;
  if (h.kind === 'function') return `${at}${name}(${h.params})  ${h.lines} lines`;
  if (h.kind === 'key') return `${at}${name}  (a key)`;
  return `${at}${h.kind} ${name}${h.keys ? `  {${h.keys} keys}` : ''}${h.sig && !h.keys && /field|property|event|const/.test(h.kind) ? `  ${h.sig}` : ''}`;
}

if (isMain(import.meta.url)) {
  if (process.argv[2] === 'find') {
    const q = process.argv[3];
    if (!q) {
      console.error('Usage: npm run map -- find <name> [--harness]');
      process.exit(2);
    }
    let hits;
    try {
      hits = await findName(q, { harness: process.argv.includes('--harness') });
    } catch (err) {
      if (err.code !== 'NO_PARSER') throw err;
      console.error(`map find: ${err.message}`);
      process.exit(1);
    }
    if (!hits.length)
      console.log(
        `Nothing named like "${q}" in the game's code${process.argv.includes('--harness') ? ' or the harness' : ' (--harness looks in the harness too)'}.`,
      );
    for (const h of hits) console.log(hitLine(h));
    process.exit(0);
  }
  if (process.argv.includes('--check')) {
    const stale = mapStale();
    console.log(stale ? 'The map is older than the code: npm run map' : 'The map is up to date.');
    process.exit(stale ? 1 : 0);
  }
  const r = writeMap();
  console.log(`Wrote .studio/MAP.md and .studio/MAP.json (${r.files} files).`);
}
