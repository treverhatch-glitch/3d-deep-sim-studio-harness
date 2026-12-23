/**
 * harness/engines/unity/checks/lookdev.mjs — the look-dev rules, from the project's text: particle
 * systems under the ceilings of the game's quality preset (config-schemas/quality.mjs PRESET_LOOK, lookdev.vfx), and
 * bloom and exposure only as one of the locked looks has them, or as studio/game.json lookdev.approvedOverrides allows.
 *   lookDevRules(dir, game, { root }) -> { problems, warnings, note }
 * Materials and lights are held to studio/style-dna.json too (pipelines/asset/style.mjs).
 * Overdraw is an estimate: the particles alive at once times their area, over the disc they spread to in their life.
 * A figure that cannot be read is a problem. The editor's twin is StudioLookDevValidator.cs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { lookLimits, presetOf } from '../../../config-schemas/quality.mjs';
import { styleEnforced } from '../../../pipelines/asset/style.mjs';
import { styleLookRules } from './look-style.mjs';
import { readStyleDna } from '../../../style-dna.mjs';
import { assetText, docsOf, flow, guidOf, isOn, numberAt, projectFiles } from './docs.mjs';

const PARTICLES = 198;
const PREFAB_INSTANCE = 1001;
const SCRIPT = 114;
const LOOK_FOLDER = 'Assets/Game/LookDev/Resources/StudioLookDev/';
/** The locked looks: engine/_unity/Assets/Game/LookDev holds a profile of each. */
export const LOOKS = Object.freeze({
  Day: { bloomIntensity: 0.2, bloomThreshold: 1.05, exposure: 0 },
  Night: { bloomIntensity: 0.35, bloomThreshold: 0.95, exposure: -0.35 },
  Interior: { bloomIntensity: 0.15, bloomThreshold: 1.1, exposure: 0.15 },
  Stylized: { bloomIntensity: 0.45, bloomThreshold: 0.9, exposure: 0.1 },
});
/** Volume components by script guid (URP) or class name (HDRP): the figure each field is. */
const EFFECTS = [
  { guid: '0b2db86121404754db890f4c8dfe81b2', name: 'Bloom', fields: { intensity: 'bloomIntensity', threshold: 'bloomThreshold' } },
  { guid: '66f335fb1ffd8684294ad653bf1c7564', name: 'ColorAdjustments', fields: { postExposure: 'exposure' } },
  { guid: '-', name: 'Exposure', fields: { compensation: 'exposure', fixedExposure: 'exposure' } },
];
const same = (a, b) => Math.abs(a - b) < 1e-4;
const r1 = (x) => Math.round(x * 10) / 10;

/** The widest a particle's spawn shape is from its centre, in metres. */
function shapeRadius(b) {
  if (!isOn(b, 'ShapeModule.enabled')) return 0;
  const s = flow(b.ShapeModule.m_Scale);
  const widest = Math.max(...['x', 'y', 'z'].map((k) => Math.abs(Number(s[k] ?? 1))));
  const box = [5, 15, 16, 18].includes(numberAt(b, 'ShapeModule.type'));
  return box ? widest / 2 : widest * (numberAt(b, 'ShapeModule.radius.value') ?? numberAt(b, 'ShapeModule.radius') ?? 0);
}

/** One emitter: { max, layers } or { why } when a figure is missing. max is its own ceiling, layers its overdraw. */
export function emitterCost(b) {
  const max = numberAt(b, 'InitialModule.maxNumParticles');
  const [life, speed, size] = ['startLifetime', 'startSpeed', 'startSize'].map((k) => numberAt(b, `InitialModule.${k}`));
  const rate = numberAt(b, 'EmissionModule.rateOverTime');
  const missing = Object.entries({ maxNumParticles: max, startLifetime: life, startSpeed: speed, startSize: size, rateOverTime: rate })
    .filter(([, v]) => v === null).map(([k]) => k);
  if (missing.length) return { why: `its ${missing.join(', ')} cannot be read` };
  const period = Math.max(numberAt(b, 'lengthInSec') || 5, 0.01);
  const bursts = Array.isArray(b.EmissionModule.m_Bursts) ? b.EmissionModule.m_Bursts : [];
  const burst = bursts.reduce((sum, x) => {
    const cycles = numberAt(x, 'cycleCount') || Infinity;
    const every = Math.max(numberAt(x, 'repeatInterval') || period, 0.01);
    return sum + (numberAt(x, 'countCurve') ?? max) * Math.min(cycles, Math.floor(life / every) + 1) * Math.ceil(life / period || 1);
  }, 0);
  const distance = numberAt(b, 'EmissionModule.rateOverDistance') > 0;
  const alive = !isOn(b, 'EmissionModule.enabled') ? 0 : distance ? max : Math.min(max, rate * life + burst);
  const wide = isOn(b, 'InitialModule.size3D') ? size * (numberAt(b, 'InitialModule.startSizeY') ?? size) : size * size;
  const reach = shapeRadius(b) + Math.abs(speed) * life + size / 2;
  return { max, layers: reach > 0 ? (alive * wide) / (Math.PI * reach * reach) : 0 };
}

const nameOf = (docs, b) => docs.find((d) => d.cls === 1 && d.id === flow(b.m_GameObject).fileID)?.body.m_Name || 'an emitter';

/** What a prefab instance changes on the emitters it holds: the ceiling can be passed without touching the prefab. */
function instanceChanges(b) {
  const mods = b.m_Modification?.m_Modifications;
  return (Array.isArray(mods) ? mods : []).filter((m) => /^InitialModule\.maxNumParticles$/.test(m.propertyPath || ''))
    .map((m) => Number(m.value));
}

/** The emitters and particles of a file with those of the prefabs in it: { emitters, particles }. */
function totals(file, files, seen = new Set()) {
  const f = files.get(file);
  if (!f || seen.has(file)) return { emitters: 0, particles: 0 };
  const inner = f.uses.map((guid) => totals(files.byGuid.get(guid), files, new Set([...seen, file])));
  return { emitters: f.emitters.length + inner.reduce((s, x) => s + x.emitters, 0),
    particles: f.emitters.reduce((s, x) => s + (x.max || 0), 0) + inner.reduce((s, x) => s + x.particles, 0) };
}

function particleProblems(files, limits, preset) {
  const out = [];
  for (const [rel, f] of files) {
    const say = (what, value, field) => {
      if (value > limits[field]) out.push(`${rel}: ${what}, over the ${limits[field]} of ${preset} (${field})`);
    };
    for (const e of f.emitters) {
      if (e.why) { out.push(`${rel}: the particle system "${e.name}": ${e.why}, so it cannot be held to its ceilings`); continue; }
      say(`the particle system "${e.name}" may hold ${e.max} particles`, e.max, 'maxParticles');
      say(`the particle system "${e.name}" draws about ${r1(e.layers)} layers over each other`, r1(e.layers), 'maxOverdraw');
    }
    for (const max of f.changes) say(`a prefab in it is changed to hold ${max} particles`, max, 'maxParticles');
    const effect = r1(f.emitters.reduce((s, e) => s + (e.layers || 0), 0));
    if (rel.endsWith('.prefab') && f.emitters.length > 1) {
      say(`its emitters draw about ${effect} layers over each other`, effect, 'maxOverdraw');
    }
    const t = totals(rel, files);
    say(`it holds ${t.emitters} particle systems`, t.emitters, 'maxEmitters');
    say(`its particle systems may hold ${t.particles} particles`, t.particles, 'maxTotalParticles');
  }
  return out;
}

/** The bloom and exposure a file overrides: { bloomIntensity: [n], ... }. A figure that is not a number is NaN. */
function overridesOf(docs) {
  const out = {};
  for (const { body: b } of docs.filter((d) => d.cls === SCRIPT)) {
    const cls = String(b.m_EditorClassIdentifier || '').split('.').pop();
    const effect = EFFECTS.find((e) => flow(b.m_Script).guid === e.guid || cls === e.name);
    if (!effect || b.active === '0') continue;
    for (const [field, key] of Object.entries(effect.fields)) {
      if (isOn(b, `${field}.m_OverrideState`)) (out[key] = out[key] || []).push(numberAt(b, `${field}.m_Value`) ?? NaN);
    }
  }
  return out;
}

function lockProblems(rel, found, approved) {
  const keys = Object.keys(found);
  if (!keys.length) return [];
  const fits = (look) => keys.every((k) => look[k] !== undefined && found[k].every((v) => same(v, look[k])));
  const own = rel.startsWith(LOOK_FOLDER) ? LOOKS[rel.slice(LOOK_FOLDER.length, -'.asset'.length)] : null;
  if (approved.some((a) => a.file === rel && fits(a)) || (own ? fits(own) : Object.values(LOOKS).some(fits))) return [];
  const has = keys.map((k) => `${k} ${found[k].join(' and ')}`).join(', ');
  const want = own ? `this locked look has ${Object.entries(own).map(([k, v]) => `${k} ${v}`).join(', ')}`
    : `no locked look (${Object.keys(LOOKS).join(', ')}) has these`;
  return [`${rel}: it overrides ${has}, and ${want}: use a look, or the owner approves the values`
    + ' (studio/game.json lookdev.approvedOverrides)'];
}

/** The capacity of each particle system of a VFX Graph file (its own text format, one MonoBehaviour a system). */
function graphProblems(dir, limits, preset) {
  return projectFiles(dir, ['.vfx']).flatMap((rel) => {
    const { text = '', why } = assetText(dir, rel);
    const sizes = [...text.matchAll(/^\s*capacity:\s*(\d+)/gm)].map((m) => Number(m[1]));
    if (why || !sizes.length) return [`${rel}: ${why || 'no capacity is written in it'}, so it cannot be held to its ceilings`];
    const total = sizes.reduce((a, b) => a + b, 0);
    const most = limits.maxTotalParticles;
    return total > most ? [`${rel}: its systems may hold ${total} particles, over the ${most} of ${preset} (maxTotalParticles)`] : [];
  });
}

/** What the project has against the studio's style DNA: { problems, warnings }. root: the studio folder; without one it
 *  is looked for one and two folders above the project (engine/<name>). */
function styleFindings(dir, game, root) {
  const at = root || ['..', path.join('..', '..')].map((up) => path.resolve(dir, up))
    .find((d) => fs.existsSync(path.join(d, 'studio', 'style-dna.json')));
  const r = at ? readStyleDna(at) : null;
  const found = !r ? [] : !r.ok ? r.problems : r.dna ? styleLookRules(dir, r.dna) : [];
  return styleEnforced(game) ? { problems: found, warnings: [] } : { problems: [], warnings: found };
}

export function lookDevRules(dir, game = {}, { root = null } = {}) {
  const limits = lookLimits(game);
  const preset = presetOf(game);
  const approved = Array.isArray(game?.lookdev?.approvedOverrides) ? game.lookdev.approvedOverrides : [];
  const problems = [];
  const files = new Map();
  files.byGuid = new Map();
  for (const rel of projectFiles(dir, ['.prefab', '.unity', '.asset'])) {
    const { text, why } = assetText(dir, rel);
    if (why) { if (!rel.endsWith('.asset')) problems.push(`${rel}: ${why}, so its effects cannot be checked`); continue; }
    if (!/^--- !u!(198|1001) |m_OverrideState/m.test(text)) continue;
    const docs = docsOf(text);
    problems.push(...lockProblems(rel, overridesOf(docs), approved));
    if (rel.endsWith('.asset')) continue;
    if (rel.endsWith('.prefab')) files.byGuid.set(guidOf(dir, rel), rel);
    const instances = docs.filter((d) => d.cls === PREFAB_INSTANCE);
    const emitters = docs.filter((d) => d.cls === PARTICLES).map((d) => ({ name: nameOf(docs, d.body), ...emitterCost(d.body) }));
    files.set(rel, { emitters,
      uses: instances.map((d) => flow(d.body.m_SourcePrefab).guid).filter(Boolean),
      changes: instances.flatMap((d) => instanceChanges(d.body)) });
  }
  problems.push(...particleProblems(files, limits, preset), ...graphProblems(dir, limits, preset));
  const emitters = [...files.values()].reduce((s, f) => s + f.emitters.length, 0);
  const pkgs = ['manifest.json', 'packages-lock.json'].map((f) => path.join(dir, 'Packages', f)).filter((f) => fs.existsSync(f))
    .map((f) => fs.readFileSync(f, 'utf8')).join('');
  const warnings = emitters && !/modules\.particlesystem"|unity\.timeline"/.test(pkgs)
    ? ['Packages/manifest.json lacks com.unity.modules.particlesystem: the particle systems in the project are not built'] : [];
  const style = styleFindings(dir, game, root);
  return { problems: [...problems, ...style.problems], warnings: [...warnings, ...style.warnings],
    note: `look-dev: ${emitters} particle systems held to ${preset}` };
}
