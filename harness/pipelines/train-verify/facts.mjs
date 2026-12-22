/**
 * harness/pipelines/train-verify/facts.mjs — what a red run says about each failing test. Pure, engine-agnostic.
 *   redFacts    { <test>: { message, frame, file, seconds, prev, signature } } from NUnit results and runner output:
 *               the first line of its message, its first stack line that names a file, its own time, and the test that
 *               ran just before it (order-dependent reds). A test with no words of its own takes the exception the
 *               run repeated most (`shared`): an exception thrown every frame fails tests that never touch it.
 *   causesOf    failing tests grouped by signature: the exception and the file it comes from
 *   redSaid     the names and messages of a red in one line, for every place that tells a person
 */
import { failedLine } from '../../test-names.mjs';

const TESTS_MAX = 200;
const NAMES_SAID = 5;
const MESSAGES_SAID = 3;
/** A run's exception counts as the cause of tests that name none from this many repeats on. */
const REPEATS = 3;

const ENTITY = { quot: '"', lt: '<', gt: '>', apos: "'", amp: '&' };
const unXml = (x) => String(x || '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1').replace(/&(quot|lt|gt|apos|amp);/g, (_, k) => ENTITY[k]);
const attr = (tag, name) => new RegExp(`\\b${name}="([^"]*)"`).exec(tag)?.[1];
const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);

/** A path with a folder and an extension, then a line number, as stack traces of several runtimes print it. */
const FILE_AT = /((?:[A-Za-z]:)?[^\s:*?"<>|()[\]]*[\\/][^\s:*?"<>|()[\]\\/]+\.[A-Za-z][A-Za-z0-9]{0,7})(?::line \d|:\d|\(\d)/;
const EXCEPTION = /\b([A-Z]\w*(?:Exception|Error))\b/;

/** The first stack line of `words` that names a file: { frame, file }; {} when none does. */
function frameOf(words) {
  for (const l of String(words || '').split('\n')) {
    const m = FILE_AT.exec(l);
    if (m) return { frame: clip(l, 200), file: m[1].replace(/\\/g, '/') };
  }
  return {};
}

const signatureOf = (message, file) => `${EXCEPTION.exec(message)?.[1] || ''}|${file}`;
const factOf = (message, stack, more = {}) => {
  const first = clip(String(message || '').split('\n').find((l) => l.trim()), 300);
  const at = frameOf(`${stack || ''}\n${message || ''}`);
  return { message: first, ...at, ...(at.file ? { signature: signatureOf(first, at.file) } : {}), ...more };
};

/** The test cases of NUnit results in the order they ran (start-time, then the file's order). */
function casesOf(text) {
  const out = [];
  for (const m of text.matchAll(/<test-case\b([^>]*?)(?:\/>|>([\s\S]*?)<\/test-case>)/g)) {
    const name = unXml(attr(m[1], 'fullname') || attr(m[1], 'name'));
    if (!name) continue;
    const body = m[2] || '';
    out.push({ name, red: /^(?:Failed|Error)$/.test(attr(m[1], 'result') || ''), at: Date.parse(attr(m[1], 'start-time') || ''),
      seconds: Number(attr(m[1], 'duration')), message: unXml(/<message>([\s\S]*?)<\/message>/.exec(body)?.[1]),
      stack: unXml(/<stack-trace>([\s\S]*?)<\/stack-trace>/.exec(body)?.[1]) });
  }
  return out.every((c) => Number.isFinite(c.at)) ? out.sort((a, b) => a.at - b.at) : out;
}

const PASSED = /^\s*(?:\d+\)\s+)?Passed\s*:?\s+([\w.<>,()+`"-]+)|^\s*\[\s*OK\s*\]\s+(\S+)/;

/** The same from a runner's printed lines: a test line, then its own words up to the next test line. */
function linesOf(text) {
  const out = [];
  let cur = null;
  for (const l of text.split('\n')) {
    const f = failedLine(l);
    const p = f ? null : PASSED.exec(l);
    if (f || p) out.push(cur = { name: f ? f[1] : p[1] || p[2], red: Boolean(f), seconds: NaN, words: [] });
    else if (cur && cur.words.length < 40) cur.words.push(l);
  }
  return out.map(({ words, ...c }) => ({ ...c, message: words.join('\n'), stack: words.join('\n') }));
}

/** The exception the text repeats most, REPEATS times at least: { message, frame, file, signature } or null. */
function sharedCause(text) {
  const seen = new Map();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    if (!EXCEPTION.test(lines[i]) || failedLine(lines[i])) continue;
    const f = factOf(lines[i], lines.slice(i + 1, i + 8).join('\n'));
    if (!f.signature) continue;
    const e = seen.get(f.signature) || { f, n: 0 };
    e.n += 1;
    seen.set(f.signature, e);
  }
  const top = [...seen.values()].sort((a, b) => b.n - a.n)[0];
  return top && top.n >= REPEATS ? top.f : null;
}

/** text: the run's output, logs and results files; failures: its failing test names. {} when none is named. */
export function redFacts(text, failures = []) {
  const t = String(text || '').replace(/\r\n?/g, '\n');
  const want = new Set([...new Set(failures)].slice(0, TESTS_MAX));
  const out = {};
  if (!want.size) return out;
  for (const list of [casesOf(t), linesOf(t)]) {
    list.forEach((c, i) => {
      if (!c.red || !want.has(c.name) || out[c.name]?.frame) return;
      const prev = list.slice(0, i).findLast((x) => x.name !== c.name)?.name;
      out[c.name] = { ...out[c.name], ...factOf(c.message, c.stack, {
        ...(Number.isFinite(c.seconds) ? { seconds: c.seconds } : {}), ...(prev ? { prev } : {}) }) };
    });
  }
  const silent = [...want].filter((n) => !out[n]?.frame && !out[n]?.message);
  const shared = silent.length ? sharedCause(t) : null;
  if (shared) for (const n of silent) out[n] = { ...shared, ...(out[n]?.prev ? { prev: out[n].prev } : {}), shared: true };
  return out;
}

/** Failing tests grouped by cause, the largest first: [{ signature, file, message, tests }]. No signature: its own cause. */
export function causesOf(tests = [], facts = {}) {
  const by = new Map();
  for (const t of new Set(tests)) {
    const f = facts?.[t] || {};
    const key = f.signature || `test:${t}`;
    if (!by.has(key)) by.set(key, { signature: f.signature || null, file: f.file || null, message: f.message || '', tests: [] });
    by.get(key).tests.push(t);
  }
  return [...by.values()].sort((a, b) => b.tests.length - a.tests.length);
}

/** Up to three "<message> at <stack line>" of the red's causes, the largest cause first. */
export const messagesOf = (tests = [], facts = {}) => causesOf(tests, facts).filter((c) => c.message).slice(0, MESSAGES_SAID)
  .map((c) => {
    const many = c.tests.length > 1 ? `${c.tests.length} tests: ` : '';
    return `${many}${clip(c.message, 120)}${c.file ? ` (${c.file.split('/').pop()})` : ''}`;
  });

/** "A, B, C, ... (Expected 1; 4 tests: NullReferenceException ... (View.cs))": at most 5 names and 3 messages. */
export function redSaid(tests = [], facts = {}) {
  const names = `${tests.slice(0, NAMES_SAID).join(', ')}${tests.length > NAMES_SAID ? ', ...' : ''}`;
  const said = messagesOf(tests, facts);
  return said.length ? `${names} (${said.join('; ')})` : names;
}
