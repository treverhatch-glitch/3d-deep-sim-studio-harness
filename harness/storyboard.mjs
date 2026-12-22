/**
 * harness/storyboard.mjs: the preproduction storyboard rounds, a person's approval of each shot, the style lock
 * (assets/approved/style-lock/ and visual.lookRubricId), and the start gate's check that art waits for that lock.
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot } from './event.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { isAgent } from './ask.mjs';
import { parseProposal, proposalRel } from './config-proposal.mjs';
import { createImageAdapter, sha256 } from './image-gen-adapter.mjs';
import { briefFor, briefLines, dnaHash, readStyleDna } from './style-dna.mjs';

export const PREPROD_STORYBOARDS_REL = 'assets/preprod/storyboards';
export const STYLE_LOCK_REL = 'assets/approved/style-lock';
export const VISUAL_TAGS = new Set(['art', 'visual', 'scene', 'renderer']);

export const STORYBOARD_SHOTS = Object.freeze([
  { id: 'core-gameplay-view', label: 'Core gameplay view' },
  { id: 'hero-closeup', label: 'Hero asset close-up' },
  { id: 'environment-day', label: 'Environment mood (day)' },
  { id: 'environment-night', label: 'Environment mood (night)' },
  { id: 'hud-framing', label: 'HUD and UI framing' },
]);

const roundDir = (root, round) => path.join(root, PREPROD_STORYBOARDS_REL, String(round || 'round-1'));
const manifestFile = (root, round) => path.join(roundDir(root, round), 'manifest.json');
const styleLockDir = (root) => path.join(root, STYLE_LOCK_REL);
const relPosix = (root, abs) => path.relative(root, abs).split(path.sep).join('/');

/** Generate a 5-shot storyboard pack under assets/preprod/storyboards/<round>/ with deterministic manifest entries. */
export async function storyboardGenerate({
  root, round = 'round-1', bible = null, provider = 'mock', seed = 101, by = '', adapter = null,
} = {}) {
  const b = bible || readJson(path.join(root, 'studio', 'bible', 'bible.json'), null) || {};
  const artDir = String(b?.answers?.art || b?.checklist?.visual?.summary || 'cohesive stylized 3D desktop game').trim();
  const pipeline = b?.techProfile?.renderPipeline || 'URP';
  const gen = adapter || createImageAdapter({ provider, root, by });
  const look = readStyleDna(root);
  if (!look.ok) return { ok: false, message: look.problems.join('; '), frames: [] };
  const brief = look.dna ? briefFor(look.dna, 'image') : null;
  const extra = brief ? ['', ...briefLines(brief)].join('\n') : '';
  const given = brief ? { negative: brief.negative, palette: brief.palette,
    references: brief.references.map((f) => path.resolve(root, f)) } : {};
  const dir = roundDir(root, round);
  fs.mkdirSync(dir, { recursive: true });
  const frames = [];
  for (let i = 0; i < STORYBOARD_SHOTS.length; i += 1) {
    const shot = STORYBOARD_SHOTS[i];
    const prompt = `[${pipeline}] ${artDir} | Shot: ${shot.label} (${shot.id})${extra}`;
    const outFile = path.join(dir, `${shot.id}.png`);
    const meta = await gen.generateFrame({ shotId: shot.id, prompt, seed: Number(seed) + i, outFile, ...given });
    if (!meta.ok) return { ok: false, message: `${shot.id}: ${meta.why}`, frames };
    const { ok: _ok, ...facts } = meta;
    frames.push({ ...facts, label: shot.label, file: relPosix(root, outFile) });
  }
  const manifest = {
    version: 1, round: String(round), provider: gen.provider, model: frames[0]?.model || null,
    createdAt: new Date().toISOString(), frames, ...(look.dna ? { dnaHash: dnaHash(look.dna) } : {}),
  };
  writeJson(manifestFile(root, round), manifest);
  return { ok: true, round: String(round), dir, manifestFile: manifestFile(root, round), manifest };
}

/** Read a storyboard round manifest for review. */
export function storyboardReview({ root, round = 'round-1' } = {}) {
  const m = readJson(manifestFile(root, round), null);
  if (!m) return { ok: false, message: `No storyboard manifest for ${round}` };
  return { ok: true, round: m.round, frames: m.frames || [], manifest: m };
}

/** Mark one shot (or "all") approved or rejected in a storyboard round. Human reviewer required. */
export function storyboardDecide({ root, round = 'round-1', shot = 'all', status = 'approved', by = '', note = '' } = {}) {
  if (!by || isAgent(by)) return { ok: false, message: 'A person must approve or reject storyboards: --by <your name>.' };
  const m = readJson(manifestFile(root, round), null);
  if (!m || !Array.isArray(m.frames)) return { ok: false, message: `No storyboard manifest for ${round}` };
  const targets = shot === 'all' ? m.frames : m.frames.filter((f) => f.shotId === shot);
  if (!targets.length) return { ok: false, message: `No shot "${shot}" in storyboard ${round}` };
  const at = new Date().toISOString();
  for (const f of targets) {
    f.approvalStatus = status;
    f.reviewedBy = String(by).trim();
    f.reviewedAt = at;
    if (note) f.note = String(note).slice(0, 300);
  }
  writeJson(manifestFile(root, round), m);
  return { ok: true, round: m.round, updated: targets.map((f) => f.shotId), status, manifest: m };
}

/**
 * Set `visual` keys in studio/game.json: in the main checkout under the game-json lock every config writer takes; in a
 * lane copy as studio-proposals/<task>.json, which main applies when the lane lands. { ok, configPath, proposed } | { ok: false, message }.
 */
function setVisual(root, set, { task, dryRun = false }) {
  const keyed = Object.fromEntries(Object.entries(set).map(([k, v]) => [`visual.${k}`, v]));
  if (boardRoot(root) !== root) {
    if (!/^[A-Z]+-\d+$/.test(String(task || ''))) {
      return { ok: false, message: 'In a lane copy the lock is a config proposal: name the task, --task <ID>.' };
    }
    const file = path.join(root, proposalRel(task));
    const had = fs.existsSync(file) ? parseProposal(fs.readFileSync(file, 'utf8')) : null;
    if (had && !had.ok) return { ok: false, message: `${proposalRel(task)} is not a valid proposal: ${had.errors.join('; ')}` };
    if (dryRun) return { ok: true };
    const changes = (had?.changes || []).map((c) => ({ file: c.file, set: { ...c.set } }));
    let game = changes.find((c) => c.file === 'studio/game.json');
    if (!game) { game = { file: 'studio/game.json', set: {} }; changes.push(game); }
    Object.assign(game.set, keyed);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeJson(file, { changes, why: had?.why || 'Lock the approved storyboard frames as the style reference.' });
    return { ok: true, configPath: file, proposed: true };
  }
  const file = path.join(root, 'studio', 'game.json');
  return withFileLock('game-json', () => {
    const cfg = fs.existsSync(file) ? readJson(file, null) : {};
    if (!cfg || typeof cfg !== 'object') return { ok: false, message: 'studio/game.json could not be read: nothing was locked.' };
    if (!dryRun) writeJson(file, { ...cfg, visual: { ...(cfg.visual && typeof cfg.visual === 'object' ? cfg.visual : {}), ...set } });
    return { ok: true, configPath: file, proposed: false };
  }, { dir: path.join(root, '.studio', 'locks') });
}

/** Lock the approved frames into assets/approved/style-lock/ and set visual.lookRubricId and visual.styleLock (setVisual). */
export function storyboardLock({ root, round = 'round-1', by = '', task = null } = {}) {
  if (!by || isAgent(by)) return { ok: false, message: 'A person must lock the style frames: --by <your name>.' };
  const m = readJson(manifestFile(root, round), null);
  if (!m || !Array.isArray(m.frames) || !m.frames.length) {
    return { ok: false, message: `No storyboard frames found for ${round}` };
  }
  const notApproved = m.frames.filter((f) => f.approvalStatus !== 'approved');
  if (notApproved.length) {
    return { ok: false, message: `Cannot lock: unapproved shot(s): ${notApproved.map((f) => f.shotId).join(', ')}` };
  }
  const can = setVisual(root, {}, { task, dryRun: true });
  if (!can.ok) return can;
  const destDir = styleLockDir(root);
  fs.mkdirSync(destDir, { recursive: true });
  const lockedFrames = [];
  for (const f of m.frames) {
    const src = path.resolve(root, f.file);
    if (!fs.existsSync(src)) return { ok: false, message: `Missing storyboard file ${f.file}` };
    const dst = path.join(destDir, `${f.shotId}.png`);
    fs.copyFileSync(src, dst);
    lockedFrames.push({
      shotId: f.shotId, label: f.label, file: relPosix(root, dst),
      provider: f.provider, model: f.model, promptHash: f.promptHash, seed: f.seed,
      outputHash: f.outputHash, approvalStatus: 'approved', reviewedBy: f.reviewedBy || by,
    });
  }
  const sigInput = lockedFrames
    .map((f) => `${f.shotId}:${f.outputHash}`)
    .sort()
    .join('|');
  const lookRubricId = `style-lock-${sha256(sigInput).slice(0, 12)}`;
  const at = new Date().toISOString();
  const lockManifest = {
    version: 1, lookRubricId, round: m.round, lockedBy: String(by).trim(), lockedAt: at, frames: lockedFrames,
  };
  const lockManifestPath = path.join(destDir, 'manifest.json');
  writeJson(lockManifestPath, lockManifest);
  const styleLock = {
    lookRubricId, round: m.round, lockedBy: String(by).trim(), lockedAt: at, manifestPath: relPosix(root, lockManifestPath),
    frames: lockedFrames.map((f) => ({ shotId: f.shotId, file: f.file, outputHash: f.outputHash })),
  };
  const set = setVisual(root, { lookRubricId, styleLock }, { task });
  if (!set.ok) return set;
  return { ok: true, lookRubricId, manifestPath: lockManifestPath, lockManifest, configPath: set.configPath, proposed: set.proposed };
}

/** Read active locked style-lock frames from studio/game.json (and verify files exist on disk). */
export function readStyleLock(root) {
  const cfg = root ? readJson(path.join(root, 'studio', 'game.json'), null) : null;
  const v = cfg?.visual && typeof cfg.visual === 'object' ? cfg.visual : null;
  const lookRubricId = typeof v?.lookRubricId === 'string' && v.lookRubricId.trim() ? v.lookRubricId.trim() : null;
  const manifestPath = v?.styleLock?.manifestPath
    ? path.resolve(root, v.styleLock.manifestPath)
    : path.join(styleLockDir(root), 'manifest.json');
  const manifest = root ? readJson(manifestPath, null) : null;
  const frames = Array.isArray(v?.styleLock?.frames) && v.styleLock.frames.length
    ? v.styleLock.frames
    : (Array.isArray(manifest?.frames) ? manifest.frames : []);
  const missingFiles = frames.filter((f) => !f?.file || !fs.existsSync(path.resolve(root, f.file))).map((f) => f?.file || '?');
  return { lookRubricId, frames, missingFiles, valid: Boolean(lookRubricId && frames.length && !missingFiles.length) };
}

/** True when a task/role touches art, visual, scene, or renderer work that waits for the style lock. */
export function isVisualProductionTask(task, role = '') {
  // Intake queues the style sheet itself as preproduction: it cannot wait for the lock it leads to.
  if (task?.preproduction === true) return false;
  const r = String(role || task?.role || '').toLowerCase();
  if (r === 'art' || r === 'artist') return true;
  if (String(task?.part || '').toLowerCase() === 'renderer') return true;
  const tags = [
    ...(Array.isArray(task?.tags) ? task.tags : []),
    task?.tag, task?.type,
  ].filter(Boolean).map((x) => String(x).toLowerCase());
  if (tags.includes('storyboard') || tags.includes('preproduction') || tags.includes('preprod')) return false;
  return tags.some((t) => VISUAL_TAGS.has(t));
}

/**
 * The start gate's style lock: denies art/visual/scene/renderer tasks when visual.lookRubricId is null
 * or points to missing files. Backward compatible: enforces when visual.lookRubricId key is configured, kickoff v2
 * is active, preprod storyboards exist, or `enforce: true` is passed.
 */
export function styleLockGateCheck({ root = null, task = null, role = '', enforce = false } = {}) {
  if (!isVisualProductionTask(task, role)) return { ok: true, reason: 'not_visual_task' };
  const cfg = root ? readJson(path.join(root, 'studio', 'game.json'), null) : null;
  const hasVisualKey = Boolean(cfg && cfg.visual && typeof cfg.visual === 'object' && 'lookRubricId' in cfg.visual);
  const optedIn = Boolean(enforce || hasVisualKey || cfg?.kickoff?.requireSignedV2 === true
    || (root && fs.existsSync(path.join(root, PREPROD_STORYBOARDS_REL))));
  if (!optedIn) return { ok: true, reason: 'legacy_exempt' };
  const sl = readStyleLock(root);
  if (sl.valid) return { ok: true, reason: 'style_locked', lookRubricId: sl.lookRubricId };
  const why = !sl.lookRubricId
    ? 'style_lock_missing: visual.lookRubricId is null (lock approved storyboards via npm run art -- storyboard lock --by <name>)'
    : `style_lock_missing: locked reference file(s) missing (${sl.missingFiles.slice(0, 4).join(', ') || 'none listed'})`;
  return { ok: false, reason: 'style_lock_missing', why, missingFiles: sl.missingFiles };
}

/** CLI handler for `npm run art -- storyboard generate|review|approve|reject|lock`. */
export async function runStoryboardCli({ sub, args = [], flag = () => null, root = process.cwd() } = {}) {
  const round = flag('round') || 'round-1';
  const by = flag('by') || '';
  const note = flag('note') || '';
  const shot = args[0] || flag('shot') || 'all';
  if (sub === 'generate') {
    const provider = flag('provider') || 'mock';
    return storyboardGenerate({ root, round, provider, by, seed: Number(flag('seed')) || 101 });
  }
  if (sub === 'review') return storyboardReview({ root, round });
  if (sub === 'approve') return storyboardDecide({ root, round, shot, status: 'approved', by, note });
  if (sub === 'reject') return storyboardDecide({ root, round, shot, status: 'rejected', by, note });
  if (sub === 'lock') return storyboardLock({ root, round, by, task: flag('task') });
  return { ok: false, message: 'Usage: npm run art -- storyboard generate|review|approve|reject|lock [--round round-1]' };
}
