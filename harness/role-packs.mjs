/**
 * harness/role-packs.mjs — five canonical roles (producer, director, builder, verifier, dispatcher) and the skill packs
 * (studio/roles/packs/<pack>.md) a session loads only when its task calls for one. Every legacy role name is a
 * deprecated alias for one release: it resolves to a canonical role and packs where the prompt is built, and stays as
 * it is in events, boards, locks, hiring limits and model tiers. Pure: no file reads except the config helpers.
 * The cut is measured in characters (the harness measures no tokens): controllableChars and promptCut.
 * The shadow A/B, with roles.shadow true: armFor sends one start in three (by a hash of the task id) to the legacy assembly.
 */
import crypto from 'node:crypto';
import path from 'node:path';
import { readJson } from './fsafe.mjs';

export const CANONICAL = Object.freeze(['producer', 'director', 'builder', 'verifier', 'dispatcher']);
export const PACKS = Object.freeze(['planning', 'art', 'assets-3d', 'audio', 'balancing', 'narrative', 'engine', 'playtest',
  'review', 'research']);

/** Legacy role name -> its canonical role and packs (deprecated for one release). */
export const ALIASES = Object.freeze({
  'line-producer': { role: 'dispatcher', packs: [] },
  planner: { role: 'producer', packs: ['planning'] },
  human: { role: 'producer', packs: [] },
  'art-director': { role: 'director', packs: ['art'] },
  art: { role: 'builder', packs: ['art'] },
  artist: { role: 'builder', packs: ['art'] },
  'asset-3d': { role: 'builder', packs: ['assets-3d'] },
  balancer: { role: 'builder', packs: ['balancing'] },
  'designer-calibrator': { role: 'builder', packs: ['balancing'] },
  composer: { role: 'builder', packs: ['audio'] },
  'sound-designer': { role: 'builder', packs: ['audio'] },
  narrator: { role: 'builder', packs: ['narrative'] },
  'engine-porter': { role: 'builder', packs: ['engine'] },
  'reference-scout': { role: 'builder', packs: ['research'] },
  rnd: { role: 'builder', packs: ['research'] },
  'fun-tester': { role: 'verifier', packs: ['playtest'] },
  playtester: { role: 'verifier', packs: ['playtest'] },
  'qa-playtester': { role: 'verifier', packs: ['playtest'] },
  reviewer: { role: 'verifier', packs: ['review'] },
});

/** What else loads a pack: a task type, an engine track, or a lane path. Only for builder and verifier sessions. */
export const PACK_RULES = Object.freeze([
  { pack: 'engine', track: /^engine(:|$)/, lanes: /^engine\// },
  { pack: 'assets-3d', track: /^asset$/, lanes: /\.(glb|gltf|blend|fbx|obj)$|(^|\/)(models?|meshes)\// },
  { pack: 'audio', lanes: /(^|\/)(audio|sfx|music|sounds?)(\/|$)|\.(ogg|wav|mp3)$/ },
  { pack: 'art', lanes: /(^|\/)(art|sprites?|textures?)(\/|$)|\.(png|psd|svg)$/ },
  { pack: 'balancing', types: ['balance'], lanes: /(^|\/)(tuning|balance)(\/|\.|$)/ },
  { pack: 'narrative', lanes: /(^|\/)(story|dialogue|narrative)(\/|$)/ },
  { pack: 'review', types: ['review'] },
  { pack: 'playtest', types: ['playtest', 'fun'] },
  { pack: 'research', types: ['study', 'research'] },
]);

const norm = (s) => String(s || '').trim().toLowerCase();

/** { role, packs, deprecated } for a role name, or null for a name that is neither canonical nor a legacy alias. */
export function roleFor(name) {
  const n = norm(name);
  if (CANONICAL.includes(n)) return { role: n, packs: [], deprecated: false };
  const a = Object.prototype.hasOwnProperty.call(ALIASES, n) ? ALIASES[n] : null;
  return a ? { role: a.role, packs: [...a.packs], deprecated: true } : null;
}

/** The packs a session loads: its alias's, then those its task type, track or lane paths call for (no repeats). */
export function packsFor({ role, task = {}, track = '', lanes = [] } = {}) {
  const r = roleFor(role);
  if (!r) return [];
  const out = [...r.packs];
  if (r.role === 'builder' || r.role === 'verifier') {
    const type = norm(task.type);
    const paths = (Array.isArray(lanes) ? lanes : [lanes]).map((l) => String(l || '').replace(/\\/g, '/')).filter(Boolean);
    for (const p of PACK_RULES) {
      const hit = (p.types && p.types.includes(type)) || (p.track && p.track.test(norm(track)))
        || (p.lanes && paths.some((l) => p.lanes.test(l)));
      if (hit && !out.includes(p.pack)) out.push(p.pack);
    }
  }
  return out;
}

/** The roles section of studio/game.json: { compact (on unless false), shadow (off unless true: a comparison costs one start in three the longer files) }. */
export function rolesConf(root) {
  const r = readJson(path.join(root, 'studio', 'game.json'), {})?.roles || {};
  return { compact: r.compact !== false, shadow: r.shadow === true };
}

/** A fraction in [0, 1) from the task id, the same for the same id (as harness/routing.mjs holdoutDraw). */
export const shadowDraw = (task) => parseInt(crypto.createHash('sha256').update(`roles-shadow|${task}`).digest('hex').slice(0, 13), 16)
  / 2 ** 52;
export const SHADOW_SHARE = 1 / 3;

/** 'compact' | 'legacy' for a session start on taskId: legacy when compact is off, or for one task in three. */
export function armFor(taskId, conf = { compact: true, shadow: true }) {
  if (!conf.compact) return 'legacy';
  if (!taskId || !conf.shadow) return 'compact';
  return shadowDraw(String(taskId)) < SHADOW_SHARE ? 'legacy' : 'compact';
}

const len = (x) => (Array.isArray(x) ? x.reduce((n, t) => n + String(t ?? '').length, 0) : String(x ?? '').length);

/** Characters of the controllable prompt as assembled: role text (with its packs), the task's brief and the task text. */
export function controllableChars({ role = '', brief = '', task = '' } = {}) {
  const c = { role: len(role), brief: len(brief), task: len(task) };
  return { ...c, total: c.role + c.brief + c.task };
}

/** The cut from `before` to `after` (numbers, or controllableChars results): { before, after, cut } with cut in [.., 1]. */
export function promptCut(before, after) {
  const b = typeof before === 'number' ? before : Number(before?.total) || 0;
  const a = typeof after === 'number' ? after : Number(after?.total) || 0;
  return { before: b, after: a, cut: b > 0 ? Math.round((1 - a / b) * 1000) / 1000 : 0 };
}
