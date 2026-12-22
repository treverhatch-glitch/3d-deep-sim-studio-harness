/**
 * harness/eject-evidence.mjs — what an engine train knows about a red before a lane leaves, and what it tells people. The
 * facts of each failing test come from harness/pipelines/train-verify/facts.mjs; this module takes them to the callers.
 *   gateText, gateFacts, landSaid   the land gate: the texts a red run left, its failureFacts and failureMessages, its words
 *   causeCap, causeOwners storms: one exception is one cause, owned by the one lane that changes the file it comes from
 *   noteRed, redOf, redLines   the red a train is at (names, messages, log, culprit) for `train status`
 *   noteCulprit           the verdict of the narrowing, the moment it is made (event culprit.verdict: Studio Status)
 *   orderFound            red in the whole run and green by name on the same tree: nobody is ejected, the test is
 *                         order-dependent; it is quarantined with a fix task that names the test that ran before it
 */
import fs from 'node:fs';
import { emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf } from './helpers.mjs';
import { ownPaths } from './engine-rules.mjs';
import { flakyIn, noteOrder } from './engine-flakes.mjs';
import { stackOwners, OWN_CAP } from './engine-steps.mjs';
import { causesOf, messagesOf, redFacts, redSaid } from './pipelines/train-verify/facts.mjs';
import { ORDER_RULE, quarantineOnRecord } from './pipelines/train-verify/own-quarantine.mjs';

export { redSaid, messagesOf };

const LOG_MAX = 4 * 1024 * 1024;
const RED_HOURS = 12;
const redFile = engineFileOf('red.json', 'train');

/** The last LOG_MAX bytes of a file, '' (said) when it cannot be read. */
function tailOf(f) {
  try {
    const n = Math.min(f.size, LOG_MAX);
    const b = Buffer.alloc(n);
    const fd = fs.openSync(f.file, 'r');
    try { fs.readSync(fd, b, 0, n, f.size - n); } finally { fs.closeSync(fd); }
    return b.toString('utf8');
  } catch (e) {
    process.stderr.write(`[eject-evidence] ${f.file} could not be read: ${e.message}\n`);
    return '';
  }
}

/** The texts of a red run as one: its output, its logs, its results, and the log the land watch reads. filesOf: resultFiles. */
export function gateText(cfg, texts, filesOf) {
  const watched = cfg?.play?.watch?.log;
  const more = watched ? filesOf([watched]).slice(0, 2).map(tailOf) : [];
  return [...texts, ...more].filter(Boolean).join('\n');
}

/** What the land gate adds to a red result: { failureFacts, failureMessages }, {} when the text says nothing of the tests. */
export function gateFacts(text, failures = []) {
  if (!failures.length) return {};
  const failureFacts = redFacts(text, failures);
  if (!Object.keys(failureFacts).length) return {};
  const worded = Object.entries(failureFacts).filter(([, f]) => f.message);
  const failureMessages = worded.slice(0, 20).map(([t, f]) => `${t}: ${f.message}`);
  return { failureFacts, ...(failureMessages.length ? { failureMessages } : {}) };
}

/** The words of a finished land run: its status and why, and for a red its failing tests with what they say. */
export function landSaid(full, probe = false) {
  if (probe && full.status === 'pass') return full.why;
  return `${full.status} (${full.why})${full.failures?.length ? `: ${redSaid(full.failures, full.failureFacts)}` : ''}`;
}

/** The most failing tests whose owners are judged: `cap`, but a storm of at most `cap` causes is judged whole. */
export const causeCap = (tests = [], facts = {}, cap = OWN_CAP) => (
  tests.length > cap && causesOf(tests, facts).length <= cap ? OWN_CAP : cap);

/**
 * owners { test: [task] } with the tests that share one cause given to the one lane that alone changes the file it comes
 * from: their own classes only met the exception. A cause of one test, or a file several lanes change: unchanged.
 */
export function causeOwners(owners, facts, { repo }, lanes = [], tip = '') {
  const shared = causesOf(Object.keys(owners), facts || {}).filter((c) => c.file && c.tests.length > 1);
  if (!shared.length) return owners;
  const changed = Object.fromEntries(lanes.map((l) => [l.task, ownPaths(repo, tip, l.head) || []]));
  const by = stackOwners({ paths: Object.fromEntries(shared.map((c) => [c.signature, [c.file]])), changed });
  for (const c of shared) if (by[c.signature]?.length === 1) for (const t of c.tests) owners[t] = by[c.signature].slice();
  return owners;
}

/** The red the last train met: { train, stage, at, failed, tests, messages, log, culprit?, proof? } or null. */
export const redOf = (root, engine) => readJson(redFile(root, engine), null);
const writeRed = (root, engine, rec) => {
  try { writeJson(redFile(root, engine), rec); } catch (e) {
    process.stderr.write(`[eject-evidence] the red was not kept: ${e.message}\n`);
  }
};

/** The red a train is at, for status and the hand-back brief. Returns the record. */
export function noteRed(root, engine, { train, stage = '', tests = [], facts = {}, log = null }) {
  const at = new Date().toISOString();
  const rec = { train, stage, at, failed: tests.length, tests: tests.slice(0, 40), messages: messagesOf(tests, facts), log };
  writeRed(root, engine, rec);
  return rec;
}

/** Why a verdict holds, in the words the status shows. */
const PROOF = {
  evidence: 'red with, green without',
  alone: 'red with it alone on the target',
  combination: 'red together, no lane red alone; the last of them',
  compile: 'the compiler names files only it changes',
};

/** The narrowing decided: one culprit.verdict event (Studio Status shows it on its next pass) and the status record. */
export function noteCulprit(root, engine, { train, lanes = [], cause = '', proof = '', tests = [], emit = emitEvent }) {
  const why = PROOF[proof] || PROOF[cause];
  if (!lanes.length || !why) return null;
  const culprit = lanes.join(', ');
  const was = redOf(root, engine);
  const red = was?.train === train ? was : { train, at: new Date().toISOString(), tests: tests.slice(0, 40), messages: [] };
  writeRed(root, engine, { ...red, culprit, proof: why });
  emit({ type: 'culprit.verdict', agent: `${engine}-train`, to: 'producer', status: 'warn', track: `engine:${engine}`,
    ...(lanes.length === 1 ? { task: lanes[0] } : {}), msg: `train ${train}: culprit: ${culprit} (${why})`.slice(0, 400),
    meta: { engine, train, culprit, proof: why, confidence: cause === 'combination' ? 'low' : 'high', tests: tests.slice(0, 10) } });
  return { culprit, proof: why };
}

/** The lines of `train status` for the last red: its tests and messages, and the culprit once it is known. */
export function redLines(root, engine, now = Date.now()) {
  const r = redOf(root, engine);
  if (!r?.tests?.length || now - Date.parse(r.at) > RED_HOURS * 3600000) return [];
  const names = `${r.tests.slice(0, 5).join(', ')}${r.failed > 5 ? `, ... (${r.failed})` : ''}`;
  return [`Red in train ${r.train}${r.stage ? ` (${r.stage})` : ''}: ${names}${r.messages?.length ? `: ${r.messages.join('; ')}` : ''}`,
    ...(r.culprit ? [`culprit: ${r.culprit} (${r.proof})`] : [])];
}

const noteText = ({ test, after, train, lanes, message }) => [
  `${test} is order-dependent: red in a whole run right after ${after}, green alone on the same tree (train ${train}).`,
  `Its message: ${message || 'none recorded'}`,
  `Look at what ${after} leaves behind (static state, scene objects, files) or at what ${test} takes for granted.`,
  `The lanes of that batch: ${lanes.join(', ')}. None was blamed. The quarantine lifts when this task is done.`].join('\n');

/**
 * px: the train's context; first: the red whole run; tests: its failing tests, all green by name on the same tree. The
 * tests with a test on record that ran before them are flagged and quarantined; the names to leave out of this train.
 * A listed flaky test and a time-limit failure are not this. A refused quarantine leaves the flag: the test runs again by
 * name next time.
 */
export async function orderFound(px, first, tests, group = [], deps = {}) {
  const { root, engine, id, log = () => {}, s } = px;
  const flaky = flakyIn(root, engine, s?.cfg);
  const facts = first?.failureFacts || {};
  const found = (tests || []).filter((t) => facts[t]?.prev && !(first.timeouts || []).includes(t) && !flaky(t))
    .map((test) => ({ test, after: facts[test].prev }));
  if (!found.length) return [];
  const lanes = group.map((l) => l.task);
  noteOrder(root, engine, { train: id, lanes, found });
  const out = [];
  for (const { test, after } of found) {
    const why = `order-dependent: red in a whole run right after ${after}, green alone on the same tree (train ${id})`;
    const note = noteText({ test, after, train: id, lanes, message: facts[test].message });
    const q = await quarantineOnRecord({ root, engine, tests: [test], rule: ORDER_RULE, train: id, why, note,
      title: `Fix order-dependent test ${test}: red after ${after}`.slice(0, 200), ...deps });
    const done = q.ok ? `quarantined until ${String(q.until).slice(0, 16)}, fix task ${q.task}` : `flagged, not quarantined (${q.why})`;
    log(`[${engine}-train] ${id}: ${test} is ${why}: no lane is blamed; ${done}`);
    if (q.ok) out.push(test);
  }
  return out;
}
