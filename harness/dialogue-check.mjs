/**
 * harness/dialogue-check.mjs — the dialogue gate's checks (3.8.0, part b), all code, no model.
 *
 * maker (a writer or the narrator) -> normaliser (the two readers: one graph) -> gate (this file) -> second look
 * (a person reads the story) -> record. checkDialogue(root, { files | all }) returns { findings, files, graphs }.
 * FAIL: no start, a missing target, a dead end, a trap, an unknown speaker, a repeated node, an unreadable `if`, a
 * missing voice file. WARN (FAIL when studio/narrative.json says "strict": true): an unreachable node, a variable read
 * and never set or set and never read, a choice that can never be taken, an empty or long line, too many choices, a
 * text key missing from a language table or in a table and unused. NOTE: a line the Yarn reader does not read.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { evalExpr } from './dialogue-expr.mjs';
import { finding } from './dialogue-graph.mjs';
import { loadGraphs } from './dialogue-read.mjs';

export const isDialogueFile = (f) => /\.dialogue\.json$|\.yarn$/.test(f);
const SKIP = new Set(['node_modules', '.git', '.studio', '.lanes', 'dist', 'build', 'export', '__pycache__']);
const slash = (p) => String(p).split(path.sep).join('/').replace(/^\.\//, '');
const readJson = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };

export function readConfig(root) {
  const c = readJson(path.join(root, 'studio', 'narrative.json')) || {};
  return { strict: c.strict === true, lineLimit: Number(c.lineLimit) || 140, maxChoices: Number(c.maxChoices) || 4,
    boxes: c.boxes && typeof c.boxes === 'object' ? c.boxes : {}, entries: Array.isArray(c.entries) ? c.entries : [] };
}

/** Every dialogue file under root: git's list when root is a checkout, else a walk. Sorted, with `/`. */
export function discoverDialogue(root) {
  if (fs.existsSync(path.join(root, '.git'))) {
    const big = { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 };
    const r = spawnSync('git', ['ls-files', '-z', '-co', '--exclude-standard'], { ...big, windowsHide: true });
    if (r.status === 0) return r.stdout.split('\0').filter((f) => f && isDialogueFile(f) && fs.existsSync(path.join(root, f))).sort();
  }
  const out = [];
  const walk = (d) => {
    let ents = [];
    try { ents = fs.readdirSync(path.join(root, d), { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const rel = d ? `${d}/${e.name}` : e.name;
      if (e.isDirectory()) { if (!SKIP.has(e.name)) walk(rel); } else if (isDialogueFile(e.name)) out.push(rel);
    }
  };
  walk('');
  return out.sort();
}

/** The language tables: { lang: { key: text } } and their file names. */
function readTables(root) {
  const dir = path.join(root, 'studio', 'narrative', 'strings');
  const tables = {};
  try {
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.json')) tables[f.slice(0, -5)] = readJson(path.join(dir, f)) || {};
  } catch { /* none */ }
  return tables;
}

const reach = (g, from) => {
  const seen = new Set();
  const todo = from.filter((x) => g.nodes.has(x));
  while (todo.length) {
    const id = todo.pop();
    if (seen.has(id)) continue;
    seen.add(id);
    for (const e of g.nodes.get(id).edges) if (g.nodes.has(e.to)) todo.push(e.to);
  }
  return seen;
};

/** Ids of nodes from which no end can be reached (a dead end or a missing target counts as an end: it is reported on its own). */
export function trapNodes(g) {
  const back = new Map();
  const ok = new Set();
  for (const n of g.nodes.values()) {
    if (n.end || !n.edges.length || n.edges.some((e) => !g.nodes.has(e.to))) ok.add(n.id);
    for (const e of n.edges) { if (!back.has(e.to)) back.set(e.to, []); back.get(e.to).push(n.id); }
  }
  const todo = [...ok];
  while (todo.length) for (const p of back.get(todo.pop()) || []) if (!ok.has(p)) { ok.add(p); todo.push(p); }
  return [...g.nodes.keys()].filter((id) => !ok.has(id));
}

function structure(g, ctx, add) {
  const here = (n) => [n.file, n.id, n.line];
  if (!g.start || !g.nodes.has(g.start)) {
    if (g.kind === 'json' || g.nodes.size) add('FAIL', 'no-start', g.files[0], null, 1, `the start node "${g.start || ''}" does not exist`);
  }
  for (const n of g.nodes.values()) {
    for (const e of n.edges) if (!g.nodes.has(e.to)) add('FAIL', 'missing-target', ...here(n), `leads to "${e.to}", which is not a node`);
    if (!n.end && !n.edges.length) add('FAIL', 'dead-end', ...here(n), 'has no way on and is not marked as an end ("end": true)');
    for (const v of n.lines) {
      if (!v.voice || voiceExists(ctx.root, n.file, v.voice)) continue;
      add('FAIL', 'missing-voice', ...here(n), `the voice file "${v.voice}" does not exist`);
    }
  }
  for (const id of trapNodes(g)) {
    add('FAIL', 'trap', ...here(g.nodes.get(id)), 'is in a part of the story from which no ending can be reached');
  }
  const cast = new Set([...(g.cast || []), ...(ctx.cast || [])]);
  if (g.cast || ctx.cast) {
    for (const n of g.nodes.values()) {
      for (const s of new Set([n.speaker, ...n.lines.map((l) => l.speaker)].filter(Boolean))) {
        if (!cast.has(s)) add('FAIL', 'unknown-speaker', ...here(n), `the speaker "${s}" is not in the cast`);
      }
    }
  }
}

const voiceExists = (root, file, v) => fs.existsSync(path.join(root, path.dirname(file), v)) || fs.existsSync(path.join(root, v));

function warnings(g, ctx, add) {
  const seen = reach(g, g.entries);
  const env = {};
  for (const [k, v] of g.vars) if (v.hasDefault && !v.sets) env[k] = v.def;
  for (const n of g.nodes.values()) {
    const at = [n.file, n.id, n.line];
    if (g.entries.length && !seen.has(n.id)) add('WARN', 'unreachable', ...at, 'nothing leads to it from the start');
    for (const e of n.edges) {
      const r = e.ast ? evalExpr(e.ast, env) : { known: false };
      if (r.known && !r.v) add('WARN', 'dead-choice', ...at, `"${e.cond}" is always false, so the way to "${e.to}" is never open`);
    }
    const cap = ctx.cfg.maxChoices;
    if (n.maxChoices > cap) add('WARN', 'too-many-choices', ...at, `${n.maxChoices} choices at once (the limit is ${cap})`);
    for (const l of n.lines) lineChecks(n, l, ctx, add);
  }
  for (const [name, v] of g.vars) {
    const first = (k) => [...g.nodes.values()].find((n) => n[k].has(name));
    if (v.reads && !v.sets && !v.hasDefault) {
      const n = first('reads');
      add('WARN', 'var-never-set', n.file, n.id, n.line, `"${name}" is read but never set and has no default`);
    }
    if (v.sets && !v.reads) {
      const n = first('sets');
      add('WARN', 'var-never-read', n.file, n.id, n.line, `"${name}" is set but never read`);
    }
  }
}

function lineChecks(n, l, ctx, add) {
  const texts = l.text !== null && l.text !== undefined ? [['', l.text]] : [];
  if (l.key) for (const [lang, t] of Object.entries(ctx.tables)) if (typeof t[l.key] === 'string') texts.push([`${lang}: `, t[l.key]]);
  const has = l.text !== null && l.text !== undefined;
  const empty = (has && !l.text.trim() && !l.key) || (!has && !l.key);
  if (empty) add('WARN', 'empty-line', n.file, n.id, l.line, 'an empty line (no text and no text key)');
  const limit = Number(ctx.cfg.boxes[l.speaker || n.speaker]?.maxChars) || ctx.cfg.lineLimit;
  for (const [tag, t] of texts) {
    if (t.length > limit) add('WARN', 'long-line', n.file, n.id, l.line, `${tag}${t.length} characters (the limit is ${limit})`);
  }
  for (const lang of l.key ? Object.keys(ctx.tables) : []) {
    if (typeof ctx.tables[lang][l.key] === 'string') continue;
    add('WARN', 'missing-key', n.file, n.id, l.line, `the text key "${l.key}" is missing from the ${lang} table`);
  }
}

/** Check files (relative paths) or every dialogue file (all). { findings, files, graphs }; nothing found = empty. */
export function checkDialogue(root, { files = null, all = false } = {}) {
  const cfg = readConfig(root);
  const everything = all || !files || files.some((f) => f.endsWith('.yarn')) ? discoverDialogue(root) : [];
  const want = (all ? everything : (files || everything)).map(slash).filter((f) => isDialogueFile(f) && fs.existsSync(path.join(root, f)));
  if (!want.length) return { findings: [], files: [], graphs: [] };
  const wantSet = new Set(want);
  const load = [...new Set([...want, ...everything.filter((f) => f.endsWith('.yarn'))])];
  const { graphs, findings: read } = loadGraphs(root, load, { entries: cfg.entries });
  const castFile = readJson(path.join(root, 'studio', 'narrative', 'cast.json'));
  const cast = Array.isArray(castFile) ? castFile : Array.isArray(castFile?.speakers) ? castFile.speakers : null;
  const ctx = { root, cfg, cast, tables: readTables(root) };
  const out = read.filter((f) => wantSet.has(f.file));
  const add = (level, check, file, node, line, msg) => { if (wantSet.has(file)) out.push(finding(level, check, file, node, line, msg)); };
  for (const g of graphs) { structure(g, ctx, add); warnings(g, ctx, add); }
  if (Object.keys(ctx.tables).length && all) unusedKeys(root, everything, ctx, out);
  for (const f of out) if (cfg.strict && f.level === 'WARN') f.level = 'FAIL';
  out.sort((a, b) => String(a.file).localeCompare(String(b.file)) || (a.line || 0) - (b.line || 0));
  return { findings: out, files: want, graphs: graphs.filter((g) => g.files.some((f) => wantSet.has(f))) };
}

function unusedKeys(root, everything, ctx, out) {
  const used = new Set();
  for (const g of loadGraphs(root, everything).graphs) {
    for (const n of g.nodes.values()) for (const l of n.lines) if (l.key) used.add(l.key);
  }
  for (const [lang, t] of Object.entries(ctx.tables)) {
    const file = `studio/narrative/strings/${lang}.json`;
    for (const k of Object.keys(t)) {
      const why = `the text key "${k}" in the ${lang} table is used by no line`;
      if (!used.has(k)) out.push(finding('WARN', 'unused-key', file, null, null, why));
    }
  }
}
