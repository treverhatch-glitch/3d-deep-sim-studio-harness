/**
 * harness/focus-evidence.mjs — the "Evidence" section of a task's brief (harness/focus.mjs): the lines themselves, not
 * pointers to them, because a map plus line ranges once cost more than reading the file (harness/codeindex.mjs). In order:
 *   1 the newest red of the task, with the code round its frame   2 the functions the task names, whole under 40 lines
 *   3 the signatures of the rest of its scope   4 who calls the named functions   5 the last verdict of each pipeline
 * It holds at most brief.evidenceWords words, cut from the end, and says what was cut. A share of the tasks
 * (brief.evidenceShare, by a hash of the task id) gets it; both arms go into the stats row prompt_arms (packs "evidence").
 * Everything read from a file is in the marked block of harness/untrusted.mjs, with its file, lines and commit.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR, boardRoot } from './event.mjs';
import { codeFiles, indexFile, NO_PARSER } from './codeindex.mjs';
import { engineProjects, lookupFiles } from './map.mjs';
import { stripCs } from './cs-strip.mjs';
import { latestFacts, readGateLog } from './handback-facts.mjs';
import { readJson } from './fsafe.mjs';
import { git, slash, wordCount, fileSafe } from './helpers.mjs';
import { untrustedBlock } from './untrusted.mjs';
import { DOMAINS, readRecord } from './pipelines/run.mjs';
import { briefEvidence } from './config-schemas/brief.mjs';
import { spool } from './stats/spool.mjs';

const WHOLE = 40; // a named function under this many lines is shown whole
const ROUND = 5; // lines before and after a frame
const NAMED = 5; // named functions at most
const CALLERS = 8;
const SCOPE_FILES = 40;
const LINE = 200; // characters of one line shown
const BIG = 1024 * 1024; // bytes of a file that is not read
const RECORDS = 40;
const CODE = /\.(?:m?js|cjs|jsx|tsx?|gd|cs)$/i;

/** 'evidence' | 'none' | null (the section is off): a task's arm, the same for the same id. */
export function evidenceArm(taskId, conf) {
  if (!conf.words || !taskId) return null;
  const draw = parseInt(crypto.createHash('sha256').update(`brief-evidence|${taskId}`).digest('hex').slice(0, 13), 16) / 2 ** 52;
  return draw < conf.share ? 'evidence' : 'none';
}
const evidenceConf = () => briefEvidence(readJson(path.join(boardRoot(), 'studio', 'game.json'), {}));

/** The files of one brief, each read, indexed and dated once. */
function reader() {
  const kept = new Map();
  const roots = [REPO_ROOT, ...engineProjects()];
  const file = (full) => {
    if (kept.has(full)) return kept.get(full);
    let f = null;
    const st = fs.statSync(full, { throwIfNoEntry: false });
    if (st?.isFile() && st.size <= BIG) {
      const text = fs.readFileSync(full, 'utf8').replace(/\r\n?/g, '\n');
      f = { full, shown: slash(path.relative(REPO_ROOT, full)), text, lines: text.split('\n') };
    }
    kept.set(full, f);
    return f;
  };
  const index = (f) => {
    if (f.index) return f.index;
    try { f.index = indexFile(f.full, f.text); } catch (err) {
      if (err.message !== NO_PARSER) throw err;
      f.index = { functions: [], names: [], problem: { line: 1, what: err.message } };
    }
    return f.index;
  };
  const commit = (f) => {
    if (f.commit) return f.commit;
    const dir = path.dirname(f.full);
    const sha = git(dir, 'rev-parse', '--short', 'HEAD');
    const dirty = sha.status === 0 && git(dir, 'status', '--porcelain', '--', f.full).stdout.trim();
    f.commit = sha.status === 0 ? `commit ${sha.stdout.trim()}${dirty ? ' with uncommitted changes' : ''}` : 'no commit';
    return f.commit;
  };
  return { roots, file, index, commit };
}

/** Lines from-to of a file as shown: { label, lines }. An HTML comment stays readable (untrusted.mjs drops them). */
function excerpt(rd, f, { from, to, what }) {
  const [a, b] = [Math.max(1, from), Math.min(f.lines.length, to)];
  return { label: `${what}: ${f.shown} lines ${a}-${b}, read at ${rd.commit(f)}`, lines: f.lines.slice(a - 1, b).map(shownLine) };
}
const shownLine = (l) => (l.length > LINE ? `${l.slice(0, LINE)}…` : l).replace(/<!--/g, '<! --');

const FRAMES = [/\bin ([^\n]+?):line (\d+)/g, /([^\s()"']+\.\w+)\((\d+),\d+\)/g, /((?:[A-Za-z]:)?[\w./\\@~-]+\.\w+):(\d+)/g];

/** The first place a red's text names that is a code file here: { f, line }. Another machine's path is found by its tail. */
function frameIn(rd, text) {
  const found = FRAMES.flatMap((re) => [...String(text).matchAll(re)]).sort((a, b) => a.index - b.index);
  for (const [, named, line] of found.slice(0, 60)) {
    const parts = slash(named.replace(/^(?:file|res):\/\//, '')).split('/').filter((p) => p && p !== '.');
    if (!CODE.test(named) || parts.includes('..') || parts.includes('node_modules')) continue;
    for (let i = 0; i < parts.length; i += 1) {
      const f = rd.roots.map((r) => path.join(r, ...parts.slice(i))).map(rd.file).find(Boolean);
      if (f && Number(line) <= f.lines.length) return { f, line: Number(line) };
    }
  }
  return null;
}

/** The newest red kept for a task: { at, said, test, text } from a refused task done, a train's hand-back or its notes. */
function newestRed(taskId, handoff) {
  const all = [];
  const refused = readJson(path.join(STUDIO_STATE_DIR, 'handback-facts', `${fileSafe(taskId)}.json`), null);
  if (refused?.text) {
    const g = readGateLog(refused.text);
    const gate = g.failGate || refused.gates?.find((x) => !x.ok)?.id || 'unknown';
    all.push({ at: refused.at, by: `refused task done, gate ${gate}`, said: g.failLine || '', text: refused.text,
      test: g.subIds?.find((x) => x !== gate) || '' });
  }
  const trains = path.join(STUDIO_STATE_DIR, 'train');
  for (const n of fs.existsSync(trains) ? fs.readdirSync(trains).filter((x) => x.endsWith('-handbacks.json')) : []) {
    const h = readJson(path.join(trains, n), {})?.[taskId];
    const said = h?.reason || '';
    if (h) all.push({ at: h.at, by: `handed back by train ${h.train || 'unknown'}`, test: h.tests?.[0] || '', said, text: said });
  }
  const best = all.sort((a, b) => (Date.parse(b.at) || 0) - (Date.parse(a.at) || 0))[0];
  if (best) return best;
  const facts = latestFacts(handoff)?.block || '';
  const of = (k) => facts.match(new RegExp(`^- ${k}[^:]*: (.+)$`, 'm'))?.[1] || '';
  const said = of('Failure signature');
  return said ? { at: '', by: 'the newest hand-back facts', test: of('Failing sub-ids').split(', ')[0], said, text: facts } : null;
}

/** Every function called `name` (or Type.name) in the files: [{ f, fn }]. */
function functionsNamed(rd, files, name) {
  const [leaf, owner] = [name.split('.').pop(), name.split('.').slice(0, -1).pop()];
  const has = files.filter((f) => f.text.includes(leaf));
  return has.flatMap((f) => rd.index(f).functions.filter((fn) => fn.name === leaf && (!owner || !fn.in || fn.in.split('.').pop() === owner))
    .map((fn) => ({ f, fn })));
}

/** The red: what failed, what it said, and the code at its frame (else at the test it names). */
function redParts(rd, { red, code }) {
  if (!red) return [];
  const said = [red.test ? `test: ${red.test}` : '', red.said ? `message: ${red.said}` : ''].filter(Boolean).map(shownLine);
  const parts = [{ what: 'the red', label: `Newest red of this task (${red.by}${red.at ? `, ${red.at}` : ''})`, lines: said }];
  let at = frameIn(rd, red.text);
  if (!at && red.test) {
    const test = red.test.replace(/\(.*$/, '').split(/[.:/\s]/).filter(Boolean).pop() || '';
    const hit = /^\w{3,}$/.test(test) ? functionsNamed(rd, code(), test)[0] : null;
    if (hit) at = { f: hit.f, line: hit.fn.start };
  }
  if (at) {
    const what = `Code round the frame, line ${at.line}`;
    const code10 = excerpt(rd, at.f, { from: at.line - ROUND, to: at.line + ROUND, what });
    parts.push({ what: `the code at ${at.f.shown}:${at.line}`, ...code10, f: at.f, from: at.line - ROUND, to: at.line + ROUND });
  }
  return parts;
}

const IDENT = /`([A-Za-z_][\w.]*)(?:\(\))?`|([A-Za-z_]\w*(?:\.[A-Za-z_]\w*)*)(\(\)?)?/g;
/** The identifiers a task's words name: { sure: written as code, maybe: any word that could be a function here }. */
export function namesIn(text) {
  const sure = new Set();
  const maybe = new Set();
  for (const [, tick, word, call] of String(text || '').matchAll(IDENT)) {
    const w = tick || word;
    if (CODE.test(w)) continue;
    if (tick || call || /[a-z\d][A-Z]|\w_\w|\w\.\w/.test(w)) sure.add(w);
    else if (w.length >= 4) maybe.add(w);
  }
  return { sure: [...sure], maybe: [...maybe] };
}

/** The functions the task names, in its scope first: [{ f, fn }]. */
function namedFunctions(rd, { words, scope, code }) {
  const { sure, maybe } = namesIn(words);
  const out = [];
  const add = (list) => { for (const x of list) if (out.length < NAMED && !out.some((o) => o.fn === x.fn)) out.push(x); };
  for (const w of sure) {
    const here = functionsNamed(rd, scope, w);
    add((here.length ? here : functionsNamed(rd, code(), w)).slice(0, 2));
  }
  for (const w of maybe) add(functionsNamed(rd, scope, w).slice(0, 1));
  return out;
}
const plainSig = (x) => `${x.name}${x.params === undefined ? '' : `(${x.params})`}`;
const sigOf = (x) => (x.kind === 'serialized field' ? `serialized field ${x.sig}` : x.sig || plainSig(x));

/** The named functions. One the code of `above` already holds is not shown twice. */
function namedParts(rd, named, above) {
  return named.map(({ f, fn }) => {
    const what = `${fn.in ? `${fn.in}.` : ''}${fn.name}`;
    if (above.some((p) => p.f === f && p.from <= fn.start && p.to >= fn.end)) {
      const label = `Function ${what}, whole: ${f.shown} lines ${fn.start}-${fn.end}`;
      return { what, label, lines: ['it is in the code round the frame above'] };
    }
    if (fn.lines < WHOLE) return { what, ...excerpt(rd, f, { from: fn.start, to: fn.end, what: `Function ${what}, whole` }) };
    const at = `${f.shown} lines ${fn.start}-${fn.end}, read at ${rd.commit(f)}`;
    return { what, label: `Function ${what}, its declaration only (${fn.lines} lines): ${at}`, lines: [shownLine(sigOf(fn))] };
  });
}

/** The declarations of each scope file, without the functions already shown. */
function signatureParts(rd, scope, named) {
  return scope.map((f) => {
    const ix = rd.index(f);
    const shown = (x) => x.kind === 'field' || x.kind === 'const' || named.some((n) => n.fn === x);
    const rows = [...ix.names, ...ix.functions].filter((x) => !shown(x))
      .filter((x) => !x.key).sort((a, b) => a.start - b.start);
    const lines = ix.problem ? [`not listed: line ${ix.problem.line}: ${ix.problem.what}`]
      : rows.map((x) => shownLine(`${x.end > x.start ? `${x.start}-${x.end}` : x.start} ${sigOf(x)}`));
    return { what: `signatures of ${f.shown}`, lines,
      label: `Signatures in scope: ${f.shown}, ${f.lines.length} lines, read at ${rd.commit(f)}` };
  }).filter((p) => p.lines.length);
}

/** Where the named functions are called: file:line and the line, at most 8 in all. */
function callerParts(rd, named, code) {
  const lines = [];
  const commits = new Set();
  for (const name of new Set(named.map((n) => n.fn.name).filter((n) => /^\w+$/.test(n)))) {
    const call = new RegExp(`(?<![\\w$])${name}\\s*(?:<[^<>()]*>)?\\s*\\(`);
    for (const f of code()) {
      if (lines.length >= CALLERS) break;
      if (!f.text.includes(name)) continue;
      const own = rd.index(f).functions.filter((x) => x.name === name);
      const src = /\.cs$/i.test(f.full) ? stripCs(f.text).split('\n') : f.lines.map((l) => (/^\s*(?:\/?\*|\/\/|#)/.test(l) ? '' : l));
      src.forEach((l, i) => {
        if (lines.length >= CALLERS || !call.test(l) || own.some((x) => i + 1 >= x.start && i + 1 <= x.end)) return;
        lines.push(shownLine(`${f.shown}:${i + 1} ${f.lines[i].trim()}`));
        commits.add(rd.commit(f));
      });
    }
  }
  const shown = lines.length >= CALLERS ? `the first ${CALLERS}` : `${lines.length}`;
  const label = `Callers of the functions above, ${shown}, read at ${[...commits].join(' and ')}`;
  return lines.length ? [{ what: 'the callers', label, lines }] : [];
}

/** The last record of each pipeline that is about this task, or about a file of its scope. */
function verdictParts(taskId, shown) {
  const lines = [];
  const near = (p) => shown.some((s) => s === p || s.endsWith(`/${p}`) || p.endsWith(`/${s}`));
  for (const domain of DOMAINS) {
    const dir = path.join(STUDIO_STATE_DIR, 'records', domain);
    if (!fs.existsSync(dir)) continue;
    const keys = fs.readdirSync(dir).filter((n) => n.endsWith('.json'))
      .map((n) => ({ key: n.slice(0, -5), at: fs.statSync(path.join(dir, n), { throwIfNoEntry: false })?.mtimeMs || 0 }))
      .sort((a, b) => b.at - a.at).slice(0, RECORDS).map((x) => x.key);
    if (fs.existsSync(path.join(dir, `${taskId}.json`)) && !keys.includes(taskId)) keys.push(taskId);
    const last = keys.map((k) => readRecord(domain, k)).filter((r) => r && !r.unreadable)
      .find((r) => r.key === taskId || (r.outputs || []).some((o) => (o.paths || []).some(near)));
    if (!last) continue;
    const why = (last.failures || []).map((x) => `${x.stage}: ${x.why}`).join('; ').replace(/\s+/g, ' ');
    lines.push(shownLine(`${domain}: ${last.verdict} for ${last.key} at ${last.at}${why ? `: ${why}` : ''}`));
  }
  const label = 'Last verdict of each pipeline on this task or its files (.studio/records/)';
  return lines.length ? [{ what: 'the pipeline verdicts', label, lines }] : [];
}

function render(parts, left, cap) {
  const names = left.slice(0, 3).join(', ');
  const cut = left.length ? `Cut to fit ${cap} words: ${names}${left.length > 3 ? ` and ${left.length - 3} more` : ''}.` : '';
  return ['## Evidence', 'The harness read this for you just now. Start from it; open a file only for what is not here.',
    untrustedBlock(parts.map((p) => ({ label: p.label, text: p.lines.join('\n') }))).trimEnd(), cut].filter(Boolean).join('\n');
}

/** The section of `parts`, in order, in at most `cap` words: the first part that does not fit is shortened, the rest left out. */
export function fitWords(parts, cap) {
  const fits = (list, left) => wordCount(render(list, left, cap)) <= cap;
  for (let n = parts.length; n >= 0; n -= 1) {
    const kept = parts.slice(0, n);
    const left = parts.slice(n).map((p) => p.what);
    if (!fits(kept, left)) continue;
    const next = parts[n];
    for (let k = (next?.lines.length || 0) - 1; k >= 3; k -= 1) {
      const some = { ...next, lines: [...next.lines.slice(0, k), `… ${next.lines.length - k} more lines are cut here`] };
      const rest = [`the end of ${next.what}`, ...left.slice(1)];
      if (fits([...kept, some], rest)) return render([...kept, some], rest, cap);
    }
    return n ? render(kept, left, cap) : '';
  }
  return '';
}

/** The code files of the task's scope: the files it names, then those of the folders it names. */
function scopeFiles(rd, task, namedFiles) {
  const out = [];
  for (const root of rd.roots) {
    const named = namedFiles(task, root).map((rel) => ({ rel, dir: fs.statSync(path.join(root, rel)).isDirectory() }));
    const of = (dir) => named.filter((x) => x.dir === dir).map((x) => x.rel);
    const files = [...of(false).filter((x) => CODE.test(x)), ...codeFiles(root, of(true))];
    for (const rel of files) if (out.length < SCOPE_FILES && !out.includes(path.join(root, rel))) out.push(path.join(root, rel));
  }
  return out.map(rd.file).filter(Boolean);
}

/**
 * The section for a task, or '' (off, the other arm, or nothing to show). task: { id, title, scope, paths, lane };
 * namedFiles: focus.mjs's. An error is said on stderr and the brief goes out without the section.
 */
export function evidenceFor({ task, handoff = '', namedFiles, conf = evidenceConf() }) {
  if (evidenceArm(task.id, conf) !== 'evidence') return '';
  try {
    const rd = reader();
    const scope = scopeFiles(rd, task, namedFiles);
    let all = null;
    const rest = () => lookupFiles().filter((x) => !x.template).map((x) => rd.file(x.full)).filter(Boolean);
    const code = () => (all ||= [...new Set([...scope, ...rest()])]);
    const named = namedFunctions(rd, { words: `${task.title || ''}\n${task.scope || ''}`, scope, code });
    const red = redParts(rd, { red: newestRed(task.id, handoff), code });
    const parts = [...red, ...namedParts(rd, named, red),
      ...signatureParts(rd, scope, named), ...callerParts(rd, named, code), ...verdictParts(task.id, scope.map((f) => f.shown))];
    return parts.length ? fitWords(parts, conf.words) : '';
  } catch (err) {
    process.stderr.write(`[focus] ${task.id}: the brief has no Evidence section: ${err.message}\n`);
    return '';
  }
}

/** One prompt_arms row for a brief that was written, in either arm; none while the section is off. */
export function recordEvidenceArm({ task, role, agent, md, root = REPO_ROOT, conf = evidenceConf() }) {
  const arm = evidenceArm(task, conf);
  return arm ? spool(root, 'prompt_arms', { agent, task, role, packs: 'evidence', arm, chars_brief: md.length }) : false;
}
