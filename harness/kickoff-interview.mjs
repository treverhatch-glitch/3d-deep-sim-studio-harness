#!/usr/bin/env node
/**
 * harness/kickoff-interview.mjs: the kickoff interview for Bible v2 (npm run bible -- interview): the next open checklist
 * questions with why each matters, and the round log studio/bible/interview-log.json with its trade-offs. What a valid
 * v2 Bible is lives in one schema: harness/bible.mjs checkBible (its v2 part: harness/bible-v2.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { BIBLE_REL, CHECKLIST_ITEMS } from './bible-v2.mjs';
import { checkBible } from './bible.mjs';

export const INTERVIEW_LOG_REL = 'studio/bible/interview-log.json';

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

/** Read studio/bible/interview-log.json safely. */
export function readInterviewLog(root) {
  const j = readJson(path.join(root, INTERVIEW_LOG_REL), null);
  return { version: 2, rounds: Array.isArray(j?.rounds) ? j.rounds : [] };
}

/**
 * Validate and append an adaptive interview round to studio/bible/interview-log.json.
 * Rejects any round whose majorDecisions lack at least one alternative with a non-empty one-line trade-off.
 */
export function recordInterviewRound(root, round = {}) {
  const majors = Array.isArray(round.majorDecisions) ? round.majorDecisions : [];
  const errors = [];
  for (const dec of majors) {
    const label = String(dec?.decision || dec?.topic || '(unnamed)').trim();
    const alts = Array.isArray(dec?.alternatives) ? dec.alternatives : [];
    const validAlt = alts.some((a) => String(a?.option || a?.name || '').trim() && String(a?.tradeoff || '').trim());
    if (!validAlt) {
      errors.push(`major decision "${label}" must record at least one concrete alternative with a non-empty tradeoff`);
    }
  }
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

/** CLI entry for `npm run bible -- interview` or `node harness/kickoff-interview.mjs`. */
export function runInterviewCli(argv = [], { root = process.cwd() } = {}) {
  const b = readJson(path.join(root, BIBLE_REL), null) || { version: 2, checklist: emptyChecklist(), systemMap: [] };
  if (argv.includes('--status') || argv.includes('--json')) {
    const prompts = nextInterviewPrompts(b);
    const v = checkBible(b, { requireSigned: true });
    const out = { version: 2, ok: v.ok, openCount: prompts.length, prompts, missing: v.missing };
    console.log(JSON.stringify(out, null, 2));
    return v.ok ? 0 : 1;
  }
  const prompts = nextInterviewPrompts(b);
  console.log(`Kickoff Interview v2 (${10 - prompts.length}/10 checklist items covered):`);
  for (const p of prompts) console.log(`  [ ] ${p.id}: ${p.question} (why: ${p.why})`);
  if (!prompts.length) console.log('All 10 checklist items covered. Validate & sign: npm run bible -- sign --by <name>');
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  process.exit(runInterviewCli(process.argv.slice(2)));
}
