/**
 * harness/dialogue-read.mjs — reads the harness's own `*.dialogue.json` files and Yarn Spinner `*.yarn` files into
 * dialogue graphs (3.8.0, part b). Each JSON file is one graph; every Yarn file given is one graph together (Yarn
 * nodes share one name space). The Yarn syntax is in dialogue-yarn.mjs. Nothing here uses a model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { addEdge, declareVar, finding, graphShape, newGraph, newNode, readCond, setVar } from './dialogue-graph.mjs';
import { readYarn } from './dialogue-yarn.mjs';

export { graphShape };

/** Key lines of a JSON text and its repeated keys: { lines: Map(path -> line), dups: [{ path, key, line }] } (JSON.parse drops repeats). */
export function scanKeys(text) {
  const lines = new Map();
  const dups = [];
  const st = [];
  let line = 1;
  let pend = null;
  const childPath = () => { const t = st[st.length - 1]; return t ? [...t.path, t.type === 'a' ? String(t.n) : pend] : []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line += 1;
    else if (c === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') { if (text[j] === '\\') j += 1; j += 1; }
      let k = j + 1;
      while (/\s/.test(text[k] || '')) k += 1;
      const t = st[st.length - 1];
      if (text[k] === ':' && t && t.type === 'o') {
        const key = text.slice(i + 1, j);
        const at = [...t.path, key].join('/');
        if (t.keys.has(key)) dups.push({ path: at, key, line });
        t.keys.add(key);
        lines.set(at, line);
        pend = key;
      }
      i = j;
    } else if (c === '{' || c === '[') st.push({ type: c === '{' ? 'o' : 'a', keys: new Set(), n: 0, path: childPath() });
    else if (c === '}' || c === ']') st.pop();
    else if (c === ',') { const t = st[st.length - 1]; if (t && t.type === 'a') t.n += 1; }
  }
  return { lines, dups };
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);

function readJsonNode(g, id, n, file, line, found) {
  const node = newNode(id, file, line);
  node.speaker = n.speaker || null;
  const cond = (text, ln) => {
    const c = readCond(g, node, text, false);
    if (c.bad) found.push(finding('FAIL', 'bad-if', file, id, ln, `the condition "${text}" cannot be read: ${c.bad}`));
    return c.ast || null;
  };
  const sets = (obj) => { for (const k of Object.keys(isObj(obj) ? obj : {})) setVar(g, node, k); };
  if (n.text !== undefined || n.textKey) {
    const [speaker, text, key, voice] = [n.speaker || null, n.text ?? null, n.textKey || null, n.voice || null];
    node.lines.push({ kind: 'line', speaker, text, key, voice, line });
  }
  if (n.if !== undefined) cond(String(n.if), line);
  sets(n.set);
  if (typeof n.next === 'string') addEdge(node, n.next, null, line);
  for (const c of Array.isArray(n.choices) ? n.choices : []) {
    node.lines.push({ kind: 'choice', speaker: null, text: c.text ?? null, key: c.textKey || null, voice: null, line });
    addEdge(node, String(c.to), c.if !== undefined ? cond(String(c.if), line) : null, line);
    sets(c.set);
  }
  node.end = n.end === true;
  node.maxChoices = Array.isArray(n.choices) ? n.choices.length : 0;
  return node;
}

function readJson(text, file) {
  const found = [];
  let data;
  try { data = JSON.parse(text); } catch (e) { return { found: [finding('FAIL', 'bad-file', file, null, 1, `not JSON: ${e.message}`)] }; }
  if (!isObj(data) || !isObj(data.nodes)) {
    return { found: [finding('FAIL', 'bad-file', file, null, 1, 'needs an object with a "nodes" object')] };
  }
  const g = newGraph('json', data.id || file, file);
  const { lines, dups } = scanKeys(text);
  g.start = typeof data.start === 'string' ? data.start : null;
  g.entries = g.start ? [g.start] : [];
  g.cast = Array.isArray(data.speakers) ? new Set(data.speakers.map(String)) : null;
  for (const [k, v] of Object.entries(isObj(data.vars) ? data.vars : {})) declareVar(g, k, v);
  for (const d of dups) {
    if (d.path.split('/').length !== 2 || !d.path.startsWith('nodes/')) continue;
    found.push(finding('FAIL', 'duplicate-node', file, d.key, d.line, `two nodes are named "${d.key}"`));
  }
  for (const [id, n] of Object.entries(data.nodes)) {
    if (!isObj(n)) { found.push(finding('FAIL', 'bad-file', file, id, lines.get(`nodes/${id}`), 'a node must be an object')); continue; }
    g.nodes.set(id, readJsonNode(g, id, n, file, lines.get(`nodes/${id}`) || 1, found));
  }
  return { g, found };
}

/** Read files (paths relative to root): { graphs, findings (read-time), notRead }. `entries` = extra Yarn start nodes. */
export function loadGraphs(root, files, { entries = [] } = {}) {
  const graphs = [];
  const findings = [];
  const notRead = [];
  let yarn = null;
  for (const f of files) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, f), 'utf8').replace(/^\uFEFF/, '');
    } catch (e) {
      findings.push(finding('FAIL', 'bad-file', f, null, 1, `cannot read it: ${e.code || e.message}`));
      continue;
    }
    if (f.endsWith('.yarn')) {
      yarn ||= newGraph('yarn', 'yarn', f);
      if (yarn.files[0] !== f) yarn.files.push(f);
      const r = readYarn(text, f, yarn);
      notRead.push(...r.notes);
      findings.push(...r.found);
    } else {
      const r = readJson(text, f);
      findings.push(...r.found);
      if (r.g) graphs.push(r.g);
    }
  }
  if (yarn) {
    for (const e of ['Start', ...entries]) if (yarn.nodes.has(e) && !yarn.entries.includes(e)) yarn.entries.push(e);
    for (const e of entries.filter((x) => !yarn.nodes.has(x))) {
      findings.push(finding('FAIL', 'no-start', yarn.files[0], e, 1, `the entry node "${e}" in studio/narrative.json does not exist`));
    }
    yarn.start = yarn.entries[0] || null;
    graphs.push(yarn);
  }
  return { graphs, findings: [...findings, ...notRead], notRead };
}
