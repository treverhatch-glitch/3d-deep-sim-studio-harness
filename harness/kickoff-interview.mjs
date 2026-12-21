#!/usr/bin/env node
/**
 * harness/kickoff-interview.mjs — NGS-1 (PR-05, INV-1.1..1.2): adaptive multi-round kickoff interview, 10-point
 * coverage checklist, trade-off log (studio/bible/interview-log.json), bible.json version 2 validation, and
 * pre-build start-gate lock (bible_unsigned_or_incomplete).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';

export const INTERVIEW_LOG_REL = 'studio/bible/interview-log.json';
export const BIBLE_REL = 'studio/bible/bible.json';

export const CHECKLIST_ITEMS = Object.freeze([
  { id: 'direction', label: 'Direction and pitch', why: 'anchors genre, references, and core differentiator' },
  { id: 'audience', label: 'Target player and platform', why: 'locks desktop-first platform and min-spec hardware' },
  { id: 'success', label: 'Success criteria and release bar', why: 'distinguishes vertical slice vs Early Access vs 1.0' },
  { id: 'visual', label: 'Visual direction, art style, camera, references', why: 'grounds storyboards and look-dev gates' },
  { id: 'feel', label: 'Game feel', why: 'sets pacing, tone, feedback loops, and difficulty curve' },
  { id: 'coreLoop', label: 'Core loop', why: 'defines minute-to-minute and session-to-session actions' },
  { id: 'playtime', label: 'Target playtime', why: 'bounds single-session and total campaign/sandbox length' },
  { id: 'progression', label: 'Progression, content volume, replayability', why: 'prevents scope sprawl past milestone 1' },
  { id: 'systemMap', label: 'System map', why: 'maps each sim/UI/audio system 1:1 to NGS-2 assemblies' },
  { id: 'constraints', label: 'Constraints', why: 'captures budget, schedule, third-party asset and art pipeline rules' },
]);

export const PREPROD_TAGS = new Set(['preproduction', 'preprod', 'kickoff', 'interview', 'bible', 'storyboard', 'intake', 'docs']);
export const PREPROD_ROLES = new Set(['director', 'producer', 'planner', 'docs']);

/** Create an empty v2 checklist with all 10 items open. */
export function emptyChecklist() {
  return Object.fromEntries(CHECKLIST_ITEMS.map((it) => [it.id, { status: 'open' }]));
}

/** Validate techProfile for bible v2: Unity + single pipeline (HDRP or URP, never both) + Linear color space. */
export function validateTechProfile(tp) {
  const missing = [];
  if (!tp || typeof tp !== 'object') return ['techProfile object'];
  if (String(tp.engine || '').toLowerCase() !== 'unity') missing.push('techProfile.engine must be "unity"');
  if (!String(tp.unityVersion || '').trim()) missing.push('techProfile.unityVersion');
  const rp = tp.renderPipeline;
  if (rp !== 'HDRP' && rp !== 'URP') {
    missing.push('techProfile.renderPipeline must be exactly "HDRP" or "URP" (never both)');
  }
  if (!String(tp.targetPlatform || '').trim()) missing.push('techProfile.targetPlatform');
  if (!(Number.isFinite(Number(tp.targetFps)) && Number(tp.targetFps) > 0)) missing.push('techProfile.targetFps (> 0)');
  if (!String(tp.minSpecGpu || '').trim()) missing.push('techProfile.minSpecGpu');
  if (tp.colorSpace !== 'Linear') missing.push('techProfile.colorSpace must be "Linear"');
  return missing;
}

/** Validate a bible.json v2 structure (checklist, systemMap, techProfile, signature). */
export function validateBibleV2(b, { requireSigned = false } = {}) {
  const missing = [];
  if (!b || typeof b !== 'object') return { ok: false, missing: ['bible.json missing'], openItems: CHECKLIST_ITEMS.map((i) => i.id) };
  if (Number(b.version) !== 2) missing.push('bible.json version must be 2');
  const cl = b.checklist && typeof b.checklist === 'object' ? b.checklist : {};
  const openItems = [];
  for (const item of CHECKLIST_ITEMS) {
    const entry = cl[item.id];
    const st = String(entry?.status || 'open').toLowerCase();
    if (st === 'answered') {
      if (!String(entry?.summary || entry?.answer || '').trim()) {
        openItems.push(item.id);
        missing.push(`checklist.${item.id}: answered item needs a non-empty summary`);
      }
    } else if (st === 'deferred') {
      if (!String(entry?.reason || '').trim()) {
        openItems.push(item.id);
        missing.push(`checklist.${item.id}: deferred item needs a non-empty reason`);
      }
    } else {
      openItems.push(item.id);
      missing.push(`checklist.${item.id} (${item.label}) is open`);
    }
  }
  const sys = Array.isArray(b.systemMap) ? b.systemMap : [];
  if (!sys.length) missing.push('systemMap[] must list at least one system');
  for (const s of sys) {
    if (!s || !String(s.name || s.id || '').trim()) missing.push('systemMap[] entry missing name/id');
  }
  missing.push(...validateTechProfile(b.techProfile));
  if (requireSigned) {
    const by = String(b.signedBy || b.signed?.by || '').trim();
    const at = String(b.signedAt || b.signed?.at || '').trim();
    if (!by || !at || b.amended) missing.push('bible must be signed by a person (signedBy + signedAt)');
  }
  return { ok: missing.length === 0, missing, openItems };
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

/** True when a task/role is preproduction work (allowed before bible v2 is signed). */
function isPreproductionTask(task, role) {
  const r = String(role || task?.role || '').toLowerCase();
  if (PREPROD_ROLES.has(r)) return true;
  const phase = String(task?.phase || '').toLowerCase();
  if (phase === 'preproduction' || phase === '0' || phase === 'preprod') return true;
  const tags = [
    ...(Array.isArray(task?.tags) ? task.tags : []),
    task?.tag, task?.type,
  ].filter(Boolean).map((x) => String(x).toLowerCase());
  return tags.some((t) => PREPROD_TAGS.has(t));
}

/**
 * Start-gate check for NGS-1 (INV-1.1): blocks non-preproduction tasks with reason `bible_unsigned_or_incomplete`
 * (exitCode: 1) when the project uses bible v2 or sets `kickoff.requireSignedV2: true` in studio/game.json.
 * Backward compatible: legacy studios without a v2 bible or opt-in flag are not blocked retroactively.
 */
export function bibleGateCheck({ root = null, task = null, role = '', bible = undefined } = {}) {
  if (isPreproductionTask(task, role)) return { ok: true, reason: 'preproduction', exitCode: 0 };
  const cfg = root ? readJson(path.join(root, 'studio', 'game.json'), null) : null;
  const optedIn = Boolean(cfg?.kickoff?.requireSignedV2 === true);
  const b = bible !== undefined ? bible : (root ? readJson(path.join(root, BIBLE_REL), null) : null);
  const enforce = optedIn || (b && Number(b.version) === 2) || (bible !== undefined && bible !== null);
  if (!enforce) return { ok: true, reason: 'legacy_v1_exempt', exitCode: 0 };
  const v = validateBibleV2(b, { requireSigned: true });
  if (v.ok) return { ok: true, reason: 'signed_v2', exitCode: 0 };
  const why = `bible_unsigned_or_incomplete: ${v.missing.slice(0, 4).join('; ')}`;
  return { ok: false, reason: 'bible_unsigned_or_incomplete', exitCode: 1, missing: v.missing, why };
}

/** CLI entry for `npm run bible -- interview` or `node harness/kickoff-interview.mjs`. */
export function runInterviewCli(argv = [], { root = process.cwd() } = {}) {
  const b = readJson(path.join(root, BIBLE_REL), null) || { version: 2, checklist: emptyChecklist(), systemMap: [] };
  if (argv.includes('--status') || argv.includes('--json')) {
    const prompts = nextInterviewPrompts(b);
    const v = validateBibleV2(b, { requireSigned: true });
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
