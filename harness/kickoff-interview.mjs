#!/usr/bin/env node
/**
 * harness/kickoff-interview.mjs: the kickoff interview, the one place a version 2 Game Bible is written and signed.
 *   npm run bible -- interview                                  the open questions, why each matters, what this machine suggests
 *   npm run bible -- interview --template                       a round's JSON to fill in, with only what is still open
 *   npm run bible -- interview --answers <round.json> --by <n>  writes the round into studio/bible/bible.json (version 2)
 *   npm run bible -- interview --sign --by <person>             a person signs; from an agent's shell also --quote and --source
 *   npm run bible -- interview --status                         JSON; exit 1 while it is open or unsigned
 * A round: { answers, layers, checklist, systemMap, techProfile, majorDecisions }, any part of it. The rounds and their
 * trade-offs are kept in studio/bible/interview-log.json. What a valid Bible is: harness/bible.mjs checkBible.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { flagValueOf } from './helpers.mjs';
import { BIBLE_REL, CHECKLIST_ITEMS } from './bible-v2.mjs';
import { LAYERS, QUESTIONS, applyAnswers, checkBible, emptyBible, readBible, signBible, writeBible } from './bible.mjs';
import { devSays } from './intent.mjs';
import { interviewStep as hardwareStep } from './hardware-profile.mjs';
import { interviewStep as laneStep, syncLanes } from './pipelines/lane-hardware/lifecycle.mjs';

export const INTERVIEW_LOG_REL = 'studio/bible/interview-log.json';
/** What other modules add beside the questions: { id, items: [checklist ids], notes({ root, env }) -> [lines] }. */
const steps = () => [hardwareStep, laneStep];
/** The parts of a round, and those of them that version 2 added (changing one of a signed Bible needs a new signature). */
const PARTS = ['answers', 'layers', 'checklist', 'systemMap', 'techProfile', 'majorDecisions'];
const V2_PARTS = ['checklist', 'systemMap', 'techProfile'];
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Create an empty v2 checklist with all 10 items open. */
export function emptyChecklist() {
  return Object.fromEntries(CHECKLIST_ITEMS.map((it) => [it.id, { status: 'open' }]));
}

/** Adaptive follow-up prompts for the next interview round, explaining why each open item matters. */
export function nextInterviewPrompts(b = {}) {
  const cl = b?.checklist && typeof b.checklist === 'object' ? b.checklist : {};
  return CHECKLIST_ITEMS.filter((it) => {
    const st = String(cl[it.id]?.status || 'open').toLowerCase();
    return st !== 'answered' && !(st === 'deferred' && String(cl[it.id]?.reason || '').trim());
  }).map((it) => ({
    id: it.id,
    question: `${it.label}?`,
    why: it.why,
    requiresTradeoff: it.id === 'visual' || it.id === 'systemMap' || it.id === 'constraints' || it.id === 'audience',
  }));
}

/** The steps' notes for the open questions: [{ id, items, lines }]. A step that fails is said and left out. */
export function stepNotes(open, { root = REPO_ROOT, env = process.env } = {}) {
  const out = [];
  for (const s of steps().filter((x) => x.items.some((i) => open.includes(i)))) {
    try { out.push({ id: s.id, items: s.items.filter((i) => open.includes(i)), lines: s.notes({ root, env }) }); } catch (err) {
      process.stderr.write(`[interview] the ${s.id} notes are missing: ${err.message}\n`);
    }
  }
  return out;
}

/** Read studio/bible/interview-log.json safely. */
export function readInterviewLog(root) {
  const j = readJson(path.join(root, INTERVIEW_LOG_REL), null);
  return { version: 2, rounds: Array.isArray(j?.rounds) ? j.rounds : [] };
}

/** What is wrong with a round's major decisions: each needs an alternative with its one-line trade-off. */
function decisionErrors(majors) {
  const real = (a) => text(a?.option || a?.name) && text(a?.tradeoff);
  const named = (d) => text(d?.decision || d?.topic) || '(unnamed)';
  return majors.filter((d) => !(Array.isArray(d?.alternatives) && d.alternatives.some(real)))
    .map((d) => `major decision "${named(d)}" must record at least one concrete alternative with a non-empty tradeoff`);
}

/**
 * Validate and append an adaptive interview round to studio/bible/interview-log.json.
 * Rejects any round whose majorDecisions lack at least one alternative with a non-empty one-line trade-off.
 */
export function recordInterviewRound(root, round = {}) {
  const majors = Array.isArray(round.majorDecisions) ? round.majorDecisions : [];
  const errors = decisionErrors(majors);
  if (errors.length) return { ok: false, errors, log: null };
  const log = readInterviewLog(root);
  const entry = {
    round: log.rounds.length + 1,
    at: round.at || new Date().toISOString(),
    by: String(round.by || 'interviewer'),
    openBefore: Array.isArray(round.openBefore) ? round.openBefore : [],
    answers: round.answers && typeof round.answers === 'object' ? round.answers : {},
    majorDecisions: majors,
  };
  log.rounds.push(entry);
  const file = path.join(root, INTERVIEW_LOG_REL);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeJson(file, log);
  return { ok: true, errors: [], round: entry, log };
}

/** A checklist entry from "text", { summary }, or { reason } (deferred). { entry } or { error }. */
function checklistEntry(id, v) {
  const ids = CHECKLIST_ITEMS.map((i) => i.id);
  if (!ids.includes(id)) return { error: `checklist.${id} is not an item (${ids.join(', ')})` };
  const summary = text(v) || text(v?.summary) || text(v?.answer);
  const reason = text(v?.reason);
  if (summary && reason) return { error: `checklist.${id} has a summary and a reason: answer it or defer it` };
  if (summary) return { entry: { status: 'answered', summary } };
  return reason ? { entry: { status: 'deferred', reason } } : { error: `checklist.${id} needs a summary, or a reason to defer it` };
}

/** The errors of a round before anything is written. */
function roundErrors(round, entries) {
  if (!isObj(round)) return ['a round is a JSON object'];
  const errors = Object.keys(round).filter((k) => !PARTS.includes(k) && k !== 'by' && !k.startsWith('_'))
    .map((k) => `"${k}" is not a part of a round (${PARTS.join(', ')})`);
  const isList = ['systemMap', 'majorDecisions'];
  for (const k of PARTS.filter((x) => round[x] !== undefined)) {
    const wantsList = isList.includes(k);
    if (!(wantsList ? Array.isArray(round[k]) : isObj(round[k]))) errors.push(`${k} is not ${wantsList ? 'a list' : 'an object'}`);
  }
  if (!PARTS.some((k) => round[k] !== undefined)) errors.push(`the round is empty: give one of ${PARTS.join(', ')}`);
  const known = new Set(QUESTIONS.map((q) => q.id));
  for (const k of Object.keys(isObj(round.answers) ? round.answers : {})) if (!known.has(k)) errors.push(`answers.${k} is not a question`);
  errors.push(...entries.filter((e) => e.error).map((e) => e.error));
  const majors = Array.isArray(round.majorDecisions) ? round.majorDecisions : [];
  errors.push(...decisionErrors(majors));
  const weighed = new Set(majors.map((d) => d?.item));
  const answered = new Set(entries.filter((e) => e.entry?.status === 'answered').map((e) => e.id));
  for (const p of nextInterviewPrompts({}).filter((x) => x.requiresTradeoff && answered.has(x.id) && !weighed.has(x.id))) {
    const shape = `{ "item": "${p.id}", "decision", "alternatives": [{ "option", "tradeoff" }] }`;
    errors.push(`checklist.${p.id} is a major decision: add ${shape} to majorDecisions`);
  }
  return errors;
}

/**
 * A round laid over a Bible, which becomes version 2: { ok, errors, notes, bible }. Nothing is written and `b` is not
 * changed. A signed Bible whose version 2 parts change is marked amended: build work waits for a new signature.
 */
export function applyInterviewRound(b, round = {}) {
  const entries = Object.entries(isObj(round?.checklist) ? round.checklist : {}).map(([id, v]) => ({ id, ...checklistEntry(id, v) }));
  const errors = roundErrors(round, entries);
  if (errors.length) return { ok: false, errors, notes: [], bible: null };
  const next = { ...emptyBible(), ...structuredClone(b || {}) };
  const was = JSON.stringify([next.version, ...V2_PARTS.map((k) => next[k] ?? null)]);
  try { applyAnswers(next, { answers: round.answers || {}, layers: round.layers || {} }); } catch (err) {
    return { ok: false, errors: [err.message], notes: [], bible: null };
  }
  const notes = next.skipped || [];
  delete next.skipped;
  next.version = 2;
  next.checklist = { ...emptyChecklist(), ...(next.checklist || {}), ...Object.fromEntries(entries.map((e) => [e.id, e.entry])) };
  next.systemMap = (round.systemMap || next.systemMap || []).map((s) => (typeof s === 'string' ? { id: s, name: s } : s));
  next.techProfile = { ...(next.techProfile || {}), ...(round.techProfile || {}) };
  if (next.signed && JSON.stringify([next.version, ...V2_PARTS.map((k) => next[k] ?? null)]) !== was) {
    const at = new Date().toISOString();
    next.amended = next.amended || { since: at, changes: [] };
    next.amended.changes.push({ field: 'interview', from: null, to: PARTS.filter((k) => round[k] !== undefined).join(', '), at });
  }
  return { ok: true, errors: [], notes, bible: next };
}

const openIds = (b) => nextInterviewPrompts(b).map((p) => p.id);

/** One round into this studio's Bible and the log. { ok, errors, notes, bible, check }. */
export function writeInterviewRound(round, { by = '' } = {}) {
  if (!text(by)) return { ok: false, errors: ['say who gave the answers: --by <name>'], notes: [] };
  const had = readBible();
  if (!had && fs.existsSync(path.join(REPO_ROOT, BIBLE_REL))) return { ok: false, errors: [`${BIBLE_REL} could not be read`], notes: [] };
  const r = applyInterviewRound(had, round);
  if (!r.ok) return r;
  const log = recordInterviewRound(REPO_ROOT, { by, openBefore: openIds(had || {}), majorDecisions: round.majorDecisions,
    answers: { ...round.answers, ...round.checklist } });
  if (!log.ok) return { ...r, ok: false, errors: log.errors };
  writeBible(r.bible);
  const lanes = syncLanes({ root: REPO_ROOT, bible: r.bible });
  r.notes.push(...lanes.problems.map((p) => `system lanes: ${p}`));
  emitEvent({ type: 'bible.interview', agent: by, to: 'producer',
    msg: `Kickoff interview round ${log.round.round}: ${10 - openIds(r.bible).length}/10 checklist items covered` });
  return { ...r, check: checkBible(r.bible, { requireV2: true }) };
}

/**
 * A person signs the version 2 Bible. In an agent's shell the signature is a relay: the person's own words and where they
 * said them (intent.mjs devSays), kept in signed.via. { ok, message, missing, resign }.
 */
export function signInterview({ by = '', quote = '', source = '' } = {}) {
  const who = devSays(by, { quote, source });
  if (!who.ok) return { ok: false, message: who.message };
  const b = readBible();
  const ready = checkBible(b, { requireV2: true });
  if (!ready.ok) return { ok: false, message: 'Not ready to sign.', missing: ready.missing };
  const r = signBible(b, by, { via: who.relayedBy ? `${who.relayedBy}: "${quote}" (${source})` : null });
  if (!r.ok) return { ok: false, message: r.message || r.error, missing: r.missing };
  const kept = checkBible(readBible(), { requireV2: true, requireSigned: true });
  return { ok: kept.ok, message: kept.ok ? '' : 'The signed Bible does not pass its own check.', missing: kept.missing, resign: r.resign };
}

/** A round to fill in: every open question with "" (or the shape it wants). Unanswered "" entries are left out on the way in. */
export function roundTemplate(b = {}) {
  const asked = (q) => {
    if (/^phase[123]$/.test(q.id)) return b?.phases?.[q.id.slice(5)]?.player;
    return q.id === 'pillars' ? b?.pillars?.length : b?.answers?.[q.id];
  };
  const open = nextInterviewPrompts(b);
  return {
    _how: 'Fill in what you know, delete the rest, then: npm run bible -- interview --answers <this file> --by <name>',
    answers: Object.fromEntries(QUESTIONS.filter((q) => !asked(q)).map((q) => [q.id, q.kind === 'list' || q.kind === 'multi' ? [] : ''])),
    layers: Object.fromEntries(LAYERS.filter((l) => !b?.layers?.[l.id]).map((l) => [l.id, ''])),
    checklist: Object.fromEntries(open.map((p) => [p.id, ''])),
    systemMap: b?.systemMap?.length ? b.systemMap : [{ id: '', name: '', scope: '', deps: [] }],
    techProfile: { engine: '', targetPlatform: '', targetFps: '', minSpecGpu: '', dimension: '', ...(b?.techProfile || {}) },
    majorDecisions: open.filter((p) => p.requiresTradeoff)
      .map((p) => ({ item: p.id, decision: '', alternatives: [{ option: '', tradeoff: '' }] })),
  };
}

/** A round read from a file, without the blanks a template leaves. { round } or { error }. */
function readRound(file) {
  const blank = (v) => v === '' || (Array.isArray(v) && !v.length);
  const kept = (o) => (isObj(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => !blank(v))) : o);
  try {
    const j = JSON.parse(fs.readFileSync(path.resolve(file), 'utf8').replace(/^\uFEFF/, ''));
    if (!isObj(j)) return { error: `${file} is not a JSON object` };
    for (const k of ['answers', 'layers', 'checklist', 'techProfile']) if (j[k] !== undefined) j[k] = kept(j[k]);
    if (Array.isArray(j.majorDecisions)) j.majorDecisions = j.majorDecisions.filter((d) => text(d?.decision || d?.topic) || !d?.item);
    return { round: j };
  } catch (err) { return { error: `${file} can't be read: ${err.message}` }; }
}

const SIGN = 'npm run bible -- interview --sign --by <name>';
const list = (items) => items.map((m) => `  [ ] ${m}`).join('\n');
const fail = (message, items = []) => { console.error([message, ...(items.length ? [list(items)] : [])].join('\n')); return 1; };

function answersCommand(file, by) {
  const { round, error } = readRound(file);
  const r = error ? { ok: false, errors: [error] } : writeInterviewRound(round, { by: by || text(round.by) });
  if (!r.ok) return fail('Nothing was written:', r.errors);
  for (const n of r.notes) console.error(`  not changed: ${n}`);
  console.log(`Wrote ${BIBLE_REL} (version 2, ${10 - openIds(r.bible).length}/10 checklist items covered).`);
  console.log(r.check.ok ? `Ready for a person to sign: ${SIGN}` : `Still open:\n${list(r.check.missing)}`);
  return 0;
}

function signCommand(flag) {
  const r = signInterview({ by: flag('by') || '', quote: flag('quote') || '', source: flag('source') || '' });
  if (!r.ok) return fail(r.message, r.missing || []);
  console.log(`${r.resign ? 'Signed again' : 'Signed'}: the version 2 Bible is complete, build tasks can start.`);
  return 0;
}

/** CLI entry for `npm run bible -- interview` or `node harness/kickoff-interview.mjs`. Writes go to this checkout's Bible only. */
export function runInterviewCli(argv = [], { root = REPO_ROOT } = {}) {
  const flag = flagValueOf(argv);
  const has = (n) => argv.includes(`--${n}`);
  const writes = has('answers') || has('sign');
  if (writes && path.resolve(root) !== REPO_ROOT) return fail(`The interview writes ${REPO_ROOT}'s Bible, not ${root}'s.`);
  if (has('answers') && has('sign')) return fail('Answers and the signature are two steps: a person reads the Bible before signing it.');
  if (has('answers') && !flag('answers')) return fail('Name the round\'s file: --answers <round.json>');
  if (has('answers')) return answersCommand(flag('answers'), flag('by') || '');
  if (has('sign')) return signCommand(flag);
  const b = readJson(path.join(root, BIBLE_REL), null) || { version: 2, checklist: emptyChecklist(), systemMap: [] };
  const prompts = nextInterviewPrompts(b);
  if (has('template')) { console.log(JSON.stringify(roundTemplate(b), null, 2)); return 0; }
  const notes = stepNotes(prompts.map((p) => p.id), { root });
  if (has('status') || has('json')) {
    const v = checkBible(b, { requireV2: true, requireSigned: true });
    console.log(JSON.stringify({ version: 2, ok: v.ok, openCount: prompts.length, prompts, notes, missing: v.missing }, null, 2));
    return v.ok ? 0 : 1;
  }
  console.log(`Kickoff Interview v2 (${10 - prompts.length}/10 checklist items covered):`);
  for (const p of prompts) console.log(`  [ ] ${p.id}: ${p.question} (why: ${p.why})`);
  for (const n of notes) console.log([`  ${n.id} (for ${n.items.join(', ')}):`, ...n.lines.map((l) => `    ${l}`)].join('\n'));
  const how = 'npm run bible -- interview --template > round.json, fill it in, then --answers round.json --by <name>';
  console.log(prompts.length ? `Answer them: ${how}` : `All 10 checklist items covered. A person signs: ${SIGN}`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(runInterviewCli(process.argv.slice(2)));
}
