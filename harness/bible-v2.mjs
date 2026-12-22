/**
 * harness/bible-v2.mjs: the version 2 part of the Game Bible's one schema (harness/bible.mjs checkBible calls
 * bibleV2Problems) and the start gate's lock on it: no build task starts while a version 2 Bible is open or unsigned.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { checkBible } from './bible.mjs';
import { ENGINE_FACTS } from './engine-facts.mjs';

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

/** What the techProfile lacks: a known engine and its version, the platform targets, then that engine's own rules. */
function techProfileProblems(tp) {
  if (!tp || typeof tp !== 'object') return ['techProfile object'];
  const missing = [];
  const engine = String(tp.engine || '').toLowerCase();
  const facts = Object.hasOwn(ENGINE_FACTS, engine) ? ENGINE_FACTS[engine] : null;
  if (!facts) missing.push(`techProfile.engine must be one of ${Object.keys(ENGINE_FACTS).join(', ')}`);
  else if (!String(tp[`${engine}Version`] || '').trim()) missing.push(`techProfile.${engine}Version`);
  if (!String(tp.targetPlatform || '').trim()) missing.push('techProfile.targetPlatform');
  if (!(Number.isFinite(Number(tp.targetFps)) && Number(tp.targetFps) > 0)) missing.push('techProfile.targetFps (> 0)');
  if (!String(tp.minSpecGpu || '').trim()) missing.push('techProfile.minSpecGpu');
  if (tp.dimension && !['2d', '2.5d', '3d'].includes(tp.dimension)) missing.push('techProfile.dimension (2d, 2.5d or 3d)');
  return facts ? [...missing, ...facts.techProblems(tp)] : missing;
}

/** What a version 2 Bible lacks beyond checkBible's own rules (checklist, system map, tech profile, signature). For checkBible only. */
export function bibleV2Problems(b, { requireSigned = false } = {}) {
  const missing = [];
  const cl = b.checklist && typeof b.checklist === 'object' ? b.checklist : {};
  for (const item of CHECKLIST_ITEMS) {
    const entry = cl[item.id];
    const st = String(entry?.status || 'open').toLowerCase();
    if (st === 'answered') {
      if (!String(entry?.summary || entry?.answer || '').trim()) {
        missing.push(`checklist.${item.id}: answered item needs a non-empty summary`);
      }
    } else if (st === 'deferred') {
      if (!String(entry?.reason || '').trim()) {
        missing.push(`checklist.${item.id}: deferred item needs a non-empty reason`);
      }
    } else {
      missing.push(`checklist.${item.id} (${item.label}) is open`);
    }
  }
  const sys = Array.isArray(b.systemMap) ? b.systemMap : [];
  if (!sys.length) missing.push('systemMap[] must list at least one system');
  for (const s of sys) {
    if (!s || !String(s.name || s.id || '').trim()) missing.push('systemMap[] entry missing name/id');
  }
  missing.push(...techProfileProblems(b.techProfile));
  if (requireSigned) {
    const by = String(b.signedBy || b.signed?.by || '').trim();
    const at = String(b.signedAt || b.signed?.at || '').trim();
    if (!by || !at || b.amended) missing.push('bible must be signed by a person (signedBy + signedAt)');
  }
  return missing;
}

/** True when a task/role is preproduction work (allowed before bible v2 is signed). preproduction: true is what intake queues. */
export function isPreproductionTask(task, role) {
  const r = String(role || task?.role || '').toLowerCase();
  if (PREPROD_ROLES.has(r) || task?.preproduction === true) return true;
  const phase = String(task?.phase || '').toLowerCase();
  if (phase === 'preproduction' || phase === '0' || phase === 'preprod') return true;
  const tags = [
    ...(Array.isArray(task?.tags) ? task.tags : []),
    task?.tag, task?.type,
  ].filter(Boolean).map((x) => String(x).toLowerCase());
  return tags.some((t) => PREPROD_TAGS.has(t));
}

/**
 * The start gate's check of a version 2 Bible: blocks non-preproduction tasks with reason `bible_unsigned_or_incomplete`
 * (exitCode: 1) when the project uses bible v2 or sets `kickoff.requireSignedV2: true` in studio/game.json.
 * Backward compatible: legacy studios without a v2 bible or opt-in flag are not blocked retroactively.
 */
export function bibleGateCheck({ root = REPO_ROOT, task = null, role = '', bible = undefined } = {}) {
  if (isPreproductionTask(task, role)) return { ok: true, reason: 'preproduction', exitCode: 0 };
  const cfg = root ? readJson(path.join(root, 'studio', 'game.json'), null) : null;
  const optedIn = Boolean(cfg?.kickoff?.requireSignedV2 === true);
  const b = bible !== undefined ? bible : (root ? readJson(path.join(root, BIBLE_REL), null) : null);
  const unreadable = !b && bible === undefined && root && fs.existsSync(path.join(root, BIBLE_REL));
  const enforce = optedIn || unreadable || (b && Number(b.version) === 2) || (bible !== undefined && bible !== null);
  if (!enforce) return { ok: true, reason: 'legacy_v1_exempt', exitCode: 0 };
  const v = unreadable ? { ok: false, missing: ['bible.json could not be read'] } : checkBible(b, { requireV2: true, requireSigned: true });
  if (v.ok) return { ok: true, reason: 'signed_v2', exitCode: 0 };
  const more = v.missing.length > 4 ? `; and ${v.missing.length - 4} more` : '';
  const why = `bible_unsigned_or_incomplete: ${v.missing.slice(0, 4).join('; ')}${more} (npm run bible -- interview)`;
  return { ok: false, reason: 'bible_unsigned_or_incomplete', exitCode: 1, missing: v.missing, why };
}
