/**
 * harness/dialogue-yarn.mjs — reads Yarn Spinner `.yarn` text into the dialogue graph (3.8.0, part b).
 * Syntax read, from https://docs.yarnspinner.dev/write-yarn-scripts/scripting-fundamentals/ (pages lines-nodes-and-options,
 * options, jumps, detour, logic-and-variables, flow-control, commands, once): `title:` headers, `---` and `===`,
 * `Speaker: text`, `->` options nested by indent, `<<jump>>`, `<<detour>>`, `<<set>>`, `<<declare>>`, `<<if>>` blocks
 * and a trailing `<<if>>`, `<<stop>>`, `<<wait>>`, `<<once>>` (a block that may be skipped), `#line:id` keys.
 * Not read, said as "not read: <the line>": other commands, line groups (`=>`), a computed jump, a function in a condition.
 */
import { addEdge, declareVar, finding, newNode, readCond, readVar, setVar } from './dialogue-graph.mjs';
import { parseExpr } from './dialogue-expr.mjs';

const CMD = /^<<\s*(\w+)\s*(.*?)\s*>>$/;
const TAIL_IF = /\s*<<\s*if\s+(.*?)\s*>>\s*$/;
const TAG = /\s+#([\w.:-]+)\s*$/;
const SPEAKER = /^([A-Za-z_][\w'-]*):\s+(.*)$/;
const NODE_NAME = /^[A-Za-z][A-Za-z0-9_]*$/;

/** Split the file into nodes: [{ title, line, body: [{ n, indent, text }] }], plus notes for what is outside any node. */
function splitNodes(text, file, notes) {
  const nodes = [];
  let cur = null;
  let state = 'out';
  text.replace(/\r\n/g, '\n').split('\n').forEach((raw, i) => {
    const n = i + 1;
    const t = raw.trim();
    if (state === 'out') {
      if (!t || t.startsWith('//')) return;
      if (/^---\s*$/.test(t)) { notes.push(finding('NOTE', 'not-read', file, null, n, `not read: ${t} (a body with no header)`)); return; }
      cur = { title: null, line: n, body: [], headers: 0 };
      nodes.push(cur);
      state = 'head';
    }
    if (state === 'head') {
      if (/^---\s*$/.test(t)) { state = 'body'; return; }
      const m = /^([\w-]+):\s*(.*)$/.exec(t);
      if (m && m[1] === 'title') cur.title = m[2].trim();
      else if (!m && t) notes.push(finding('NOTE', 'not-read', file, cur.title, n, `not read: ${t}`));
      return;
    }
    if (/^===\s*$/.test(t)) { state = 'out'; return; }
    if (!t || t.startsWith('//')) return;
    cur.body.push({ n, indent: raw.match(/^[ \t]*/)[0].replace(/\t/g, '    ').length, text: t });
  });
  return nodes;
}

/** A line's text with its tags and trailing `<<if>>` taken off: { text, key, cond, speaker }. */
function readText(raw) {
  let s = raw;
  let key = null;
  let cond = null;
  for (let again = true; again;) {
    again = false;
    const t = TAG.exec(s);
    if (t) { if (t[1].startsWith('line:')) key = t[1].slice(5); s = s.slice(0, t.index); again = true; }
    const c = TAIL_IF.exec(s);
    if (c) { cond = c[1]; s = s.slice(0, c.index); again = true; }
  }
  const sp = SPEAKER.exec(s);
  return { text: (sp ? sp[2] : s).trim(), key, cond, speaker: sp ? sp[1] : null };
}

const and = (a, b) => (!a ? b : !b ? a : { k: 'bin', op: '&&', a, b });
const not = (a) => ({ k: 'un', op: '!', a });

/** One `<<command>>` line: a flow statement, or null (a variable change, a wait, or not read and noted). */
function readCommand(g, node, it, m, note) {
  const [, name, arg] = m;
  if (name === 'jump' || name === 'detour') {
    if (!NODE_NAME.test(arg)) { note(it, 'the target is not a plain node name'); return null; }
    return { type: name, to: arg, n: it.n };
  }
  if (name === 'stop') return { type: 'stop' };
  if (name === 'wait') return null;
  if (name === 'declare' || name === 'set') {
    const d = /^\$(\w+)\s*(?:=|to|\+=|-=|\*=|\/=)\s*(.*)$/.exec(arg);
    const val = d ? parseExpr(d[2], { yarn: true }) : null;
    if (!d || !val.ok) { note(it); return null; }
    for (const v of val.vars) readVar(g, node, v);
    if (name === 'declare') declareVar(g, d[1], val.ast.k === 'un' && val.ast.op === '-' ? -val.ast.a.v : val.ast.v);
    else setVar(g, node, d[1]);
    return null;
  }
  note(it);
  return null;
}

/** Reads one node's body: fills the node's lines, variables and edges. */
function readBody(g, node, body, file, notes) {
  let p = 0;
  const note = (it, why) => notes.push(finding('NOTE', 'not-read', file, node.id, it.n, `not read: ${it.text}${why ? ` (${why})` : ''}`));
  const cond = (it, text) => {
    const c = readCond(g, node, text, true);
    if (c.bad) { note(it, `condition: ${c.bad}`); return null; }
    return c.ast;
  };
  const interp = (s) => { for (const m of s.matchAll(/\{\s*\$(\w+)/g)) readVar(g, node, m[1]); };
  const addLine = (kind, it, r) => {
    interp(r.text);
    node.lines.push({ kind, speaker: r.speaker, text: r.text, key: r.key, voice: null, line: it.n });
  };

  function seq(stop) {
    const out = [];
    while (p < body.length && !stop(body[p])) {
      const it = body[p];
      const m = CMD.exec(it.text);
      if (m && /^(if|once)$/.test(m[1])) { out.push(ifBlock(it, m)); continue; }
      if (it.text.startsWith('->')) { out.push(options(it)); continue; }
      p += 1;
      if (it.text.startsWith('=>')) { note(it, 'line groups'); continue; }
      if (m) { const s = readCommand(g, node, it, m, note); if (s) out.push(s); continue; }
      if (/^<<\s*(elseif|else|endif|endonce)\b/.test(it.text)) { note(it, 'no matching <<if>>'); continue; }
      const r = readText(it.text);
      if (r.cond) cond(it, r.cond);
      addLine('line', it, r);
      if (!node.speaker && r.speaker) node.speaker = r.speaker;
    }
    return out;
  }

  function ifBlock(first, m) {
    const branches = [];
    let it = first;
    let mm = m;
    for (;;) {
      p += 1;
      const c = mm[1] === 'else' || mm[1] === 'once' ? null : cond(it, mm[2]);
      branches.push({ cond: c, isElse: mm[1] === 'else', body: seq((x) => /^<<\s*(elseif|else|endif|endonce)\b/.test(x.text)) });
      it = body[p];
      mm = it && CMD.exec(it.text);
      if (!mm || mm[1] === 'endif' || mm[1] === 'endonce') { p += 1; break; }
      if (mm[1] !== 'elseif' && mm[1] !== 'else') break;
    }
    return { type: 'if', branches, hasElse: branches.some((b) => b.isElse) };
  }

  function options(first) {
    const opts = [];
    while (p < body.length && body[p].indent === first.indent && body[p].text.startsWith('->')) {
      const it = body[p];
      p += 1;
      const r = readText(it.text.slice(2).trim());
      const c = r.cond ? cond(it, r.cond) : null;
      addLine('choice', it, r);
      opts.push({ cond: c, body: seq((x) => x.indent <= it.indent) });
    }
    node.maxChoices = Math.max(node.maxChoices, opts.length);
    return { type: 'opts', opts };
  }

  const stmts = seq(() => false);
  const out = { ends: false };
  const edge = (to, ast, line) => addEdge(node, to, ast, line);
  node.end = flow(stmts, null, edge, out) || out.ends;
}

/** Walks the statements: adds each jump as an edge; true when the end of `stmts` can be reached. */
function flow(stmts, cond, edge, out) {
  for (const s of stmts) {
    if (s.type === 'jump') { edge(s.to, cond, s.n); return false; }
    if (s.type === 'detour') edge(s.to, cond, s.n);
    else if (s.type === 'stop') { out.ends = true; return false; }
    else if (s.type === 'if') {
      let any = !s.hasElse;
      const prior = [];
      for (const b of s.branches) {
        let c = cond;
        for (const q of prior) c = and(c, not(q));
        if (b.cond) { c = and(c, b.cond); prior.push(b.cond); }
        if (flow(b.body, c, edge, out)) any = true;
      }
      if (!any) return false;
    } else if (s.type === 'opts') {
      let any = !s.opts.length;
      for (const o of s.opts) if (flow(o.body, and(cond, o.cond), edge, out)) any = true;
      if (!any) return false;
    }
  }
  return true;
}

/** Read one `.yarn` file's nodes into graph `g`; returns the notes ("not read") and findings of the reading. */
export function readYarn(text, file, g) {
  const notes = [];
  const found = [];
  const nodes = splitNodes(text, file, notes);
  let first = true;
  for (const n of nodes) {
    if (!n.title) { found.push(finding('FAIL', 'bad-file', file, null, n.line, 'a node with no title: header')); continue; }
    if (g.nodes.has(n.title)) {
      found.push(finding('FAIL', 'duplicate-node', file, n.title, n.line, `two nodes are titled "${n.title}"`));
      continue;
    }
    const node = newNode(n.title, file, n.line);
    g.nodes.set(n.title, node);
    readBody(g, node, n.body, file, notes);
    if (first) g.entries.push(n.title);
    first = false;
  }
  if (!nodes.length) found.push(finding('FAIL', 'no-start', file, null, 1, 'the file has no node'));
  return { notes, found };
}
