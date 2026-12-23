/**
 * harness/nunit.mjs — the one reader of NUnit 3 <test-case> elements (Unity's test runner writes them). Every harness
 * reader of test cases goes through here. Imports nothing: it is read by scripts of their own and must not add a loop.
 * It takes a whole results file or mixed log text holding fragments of one, and never throws on a cut-off input.
 * A passing test is a self-closing <test-case .../>: a "start tag to next </test-case>" pattern swallows the case after it.
 */

const NAMED = { lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' };

/** XML entities (named, &#10; and &#x41;) to text, in one pass, so "&amp;lt;" stays "&lt;". */
const ENTITY = /&(?:(lt|gt|quot|apos|amp)|#(\d+)|#x([0-9a-fA-F]+));/g;
export const decodeEntities = (s) => String(s ?? '').replace(ENTITY, (all, name, dec, hex) => {
  if (name) return NAMED[name];
  const code = dec ? Number(dec) : parseInt(hex, 16);
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

// One thing inside a start tag: its end, or an attribute (quoted either way; no raw "<", so a cut value cannot run on).
const IN_TAG = /\s*(?:(\/?>)|([^\s"'=<>/]+)(?:\s*=\s*(?:"([^"<]*)"|'([^'<]*)'|([^\s"'<>]+)))?)/y;

/** The start tag whose "<test-case" ends at `from`: { attrs, end, selfClosing }, or null when it is cut off. */
function startTag(text, from) {
  const attrs = {};
  IN_TAG.lastIndex = from;
  for (let m = IN_TAG.exec(text); m; m = IN_TAG.exec(text)) {
    if (m[1]) return { attrs, end: IN_TAG.lastIndex, selfClosing: m[1] === '/>' };
    attrs[m[2]] = decodeEntities(m[3] ?? m[4] ?? m[5] ?? '');
  }
  return null;
}

// What a scan stops at. CDATA and comments are stepped over: a test's own output may quote any tag.
const MARK = /<!\[CDATA\[|<!--|<\/test-case\s*>|<test-case(?=[\s/>])/g;
const CLOSERS = { '<![CDATA[': ']]>', '<!--': '-->' };

/** The next test-case start or end tag at or after `from`, outside CDATA and comments, or null. */
function nextTag(text, from) {
  MARK.lastIndex = from;
  for (let m = MARK.exec(text); m; m = MARK.exec(text)) {
    const closer = CLOSERS[m[0]];
    if (!closer) return { at: m.index, end: MARK.lastIndex, close: m[0][1] === '/' };
    const to = text.indexOf(closer, MARK.lastIndex);
    if (to >= 0) MARK.lastIndex = to + closer.length; // never closed: stray text in a log, read on
  }
  return null;
}

/** The text of the first <tag> element of a case's body: CDATA as written, the rest with its entities decoded. */
function elementText(body, tag) {
  const find = (re, from) => {
    re.lastIndex = from;
    for (let m = re.exec(body); m; m = re.exec(body)) if (!m[0].startsWith('<![CDATA[')) return m;
    return null;
  };
  const open = find(new RegExp(`<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|<${tag}(?:\\s[^<>]*)?>`, 'g'), 0);
  if (!open || open[0].endsWith('/>')) return '';
  const from = open.index + open[0].length;
  const close = find(new RegExp(`<!\\[CDATA\\[[\\s\\S]*?\\]\\]>|</${tag}>`, 'g'), from);
  const inner = body.slice(from, close ? close.index : body.length);
  // Odd parts of the split are CDATA contents.
  const parts = inner.split(/<!\[CDATA\[([\s\S]*?)(?:\]\]>|$)/);
  return parts.map((p, i) => (i % 2 ? p : decodeEntities(p))).join('').trim();
}

const caseOf = (attrs, body, complete) => ({
  name: attrs.name || '', fullname: attrs.fullname || '', result: attrs.result || '',
  duration: attrs.duration === undefined ? NaN : Number(attrs.duration), attrs, body, complete,
  message: body ? elementText(body, 'message') : '', stack: body ? elementText(body, 'stack-trace') : '',
});

/**
 * Every test case in the text, in document order: { name, fullname, result, duration, attrs, body, message, stack,
 * complete }. A case whose start tag is whole but whose end tag is missing (a cut file, a log line) is listed with
 * complete: false; a cut-off start tag is not listed.
 */
export function testCases(xml) {
  const text = String(xml ?? '').replace(/\r\n?/g, '\n');
  const out = [];
  let tag = nextTag(text, 0);
  while (tag) {
    const start = tag.close ? null : startTag(text, tag.end);
    if (!start) { tag = nextTag(text, tag.end); continue; }
    if (start.selfClosing) {
      out.push(caseOf(start.attrs, '', true));
      tag = nextTag(text, start.end);
      continue;
    }
    const next = nextTag(text, start.end);
    const complete = Boolean(next?.close);
    const stop = next ? next.at : text.length;
    out.push(caseOf(start.attrs, text.slice(start.end, stop), complete));
    tag = complete ? nextTag(text, next.end) : next;
  }
  return out;
}

/** A case's name as reports give it: the full name, else the short one, else ''. */
export const caseName = (c) => c.fullname || c.name;

/**
 * Unity's NUnit XML: { total, passed, failed, skipped, result, cut, failures: [{ name, message }] } or null. cut: why the file
 * is not a whole one ('' when it is): it has no end, or it lists fewer tests than it says it ran.
 */
export function parseNUnit(xml) {
  const text = String(xml || '');
  const run = text.match(/<test-run\b([^>]*)>/);
  if (!run) return null;
  const attr = (k) => (run[1].match(new RegExp(`\\b${k}="([^"]*)"`)) || [])[1];
  const num = (k) => Number(attr(k) || 0);
  const cases = testCases(text);
  const ended = run[0].endsWith('/>') || /<\/test-run\s*>/.test(text);
  const listed = `it says ${num('total')} test(s) ran and lists ${cases.length}`;
  return { total: num('total') || num('testcasecount'), passed: num('passed'), failed: num('failed'),
    skipped: num('skipped') + num('inconclusive'), result: attr('result') || '',
    cut: !ended ? 'it has no </test-run>' : cases.length < num('total') ? listed : '',
    failures: cases.filter((c) => c.result === 'Failed')
      .map((c) => ({ name: caseName(c) || '?', message: c.message.split('\n')[0].slice(0, 300) })) };
}

/** What a .trx file (dotnet test) counted: { total, passed, skipped, failed }; a test that was not executed is skipped. */
export function trxCounts(trx) {
  const c = String(trx || '').match(/<Counters\b([^>]*)>/)?.[1] || '';
  const n = (k) => Number((c.match(new RegExp(`\\b${k}="(\\d+)"`)) || [])[1] || 0);
  return { total: n('total'), passed: n('passed'), skipped: Math.max(0, n('total') - n('executed')) + n('inconclusive'),
    failed: n('failed') + n('error') + n('timeout') + n('aborted') };
}

/** Why the numbers of a run with no red test are still not a pass: [[kind, why]]. */
export function notWhole({ total, passed, failed, cut }) {
  return [
    ...(total && !passed && !failed ? [['empty-run', `all ${total} test(s) were skipped: a run that checks nothing is not a check`]] : []),
    ...(cut ? [['cut-results', `the results file is cut off: ${cut}`]] : []),
  ];
}
