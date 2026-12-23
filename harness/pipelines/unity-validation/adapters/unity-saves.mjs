/**
 * harness/pipelines/unity-validation/adapters/unity-saves.mjs — can every save a player has still be loaded? From the text
 * of the sim's save classes (Assets/Sim: SimSaveEnvelope, SimMigrations) and one golden save per schema version:
 *   - versions 1 to Sim.CurrentSchemaVersion each have a golden v<N>.json, and a migration step leads from each to the next
 *   - a value an old golden holds has a field in today's classes, or a migration step names it: otherwise it is lost
 *   - the current golden holds exactly today's fields: a field added or removed needs a new version, a step and a golden
 * A migration step changes the save as plain JSON (SimMigrations.State(save)["Morale"] = 50d), before today's classes read it.
 * Goldens are in the project's Assets/Tests/EditMode/Saves/; a version not there is taken from studio/fixtures/saves/.
 *   saveRules(dir, { root }) -> { problems, warnings }
 * SaveMigrationTests.cs runs the migration itself on the same files.
 */
import fs from 'node:fs';
import path from 'node:path';
import { stripCs } from '../../../cs-strip.mjs';
import { projectFiles } from './unity-docs.mjs';

export const PROJECT_SAVES = 'Assets/Tests/EditMode/Saves';
const SHARED_SAVES = 'studio/fixtures/saves';
const ENVELOPE = 'SimSaveEnvelope';
/** Fields of the envelope that a migration writes itself. */
const REWRITTEN = new Set(['SchemaVersion', 'StateHash']);
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const whole = (lo, hi) => (v) => Number.isInteger(v) && v >= lo && v <= hi;
const VALUE = { int: whole(-(2 ** 31), 2 ** 31 - 1), uint: whole(0, 2 ** 32 - 1), long: Number.isInteger,
  bool: (v) => typeof v === 'boolean', double: Number.isFinite, float: Number.isFinite,
  string: (v) => v === null || typeof v === 'string' };

/** The text between the brace at `open` and its partner, with the text of inner blocks taken out. */
function outerBody(code, open) {
  let depth = 0;
  let out = '';
  for (let i = open; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    if (depth === 1 && code[i] !== '{') out += code[i];
    if (code[i] === '}') { depth -= 1; if (depth === 0) return out; if (depth === 1) out += '{}'; }
  }
  return out;
}

/** A public instance field or property of a class body: its type, its name. */
const FIELD = new RegExp(String.raw`\bpublic\s+(?!const\b|static\b|override\b)(?:readonly\s+)?`
  + String.raw`([\w.]+(?:<[\w.]+>)?(?:\[\])?)\s+(\w+)\s*(?:=[^;]*;|;|\{\})`, 'g');

/** The classes of some C# code: Map(name -> Map(public instance field or property -> its type)). */
export function classesOf(code) {
  const out = new Map();
  for (const m of code.matchAll(/\bclass\s+(\w+)[^{;]*\{/g)) {
    const body = outerBody(code, m.index + m[0].length - 1);
    const fields = [...body.matchAll(FIELD)];
    out.set(m[1], new Map([...(out.get(m[1]) || []), ...fields.map((f) => [f[2], f[1]])]));
  }
  return out;
}

const itemOf = (type) => (/^(?:List<([\w.]+)>|([\w.]+)\[\])$/.exec(type) || []).slice(1).find(Boolean);

/** Walks a save beside its class: { unknown, missing, wrong, empty }, each a Set of field paths without list positions. */
export function compareSave(save, classes) {
  const out = { unknown: new Set(), missing: new Set(), wrong: new Set(), empty: new Set() };
  const value = (v, type, at) => {
    const item = itemOf(type);
    if (item) {
      if (!Array.isArray(v)) out.wrong.add(`${at} (not a list)`);
      else if (!v.length) out.empty.add(at);
      else for (const x of v) value(x, item, at);
    } else if (classes.has(type)) {
      if (isObj(v)) object(v, type, at);
      else out.wrong.add(`${at} (not a ${type})`);
    } else if (VALUE[type] && !VALUE[type](v)) out.wrong.add(`${at} (not a ${type})`);
  };
  const object = (o, name, at) => {
    const fields = classes.get(name);
    for (const [k, v] of Object.entries(o)) {
      if (fields.has(k)) value(v, fields.get(k), `${at}${at && '.'}${k}`);
      else out.unknown.add(`${at}${at && '.'}${k}`);
    }
    for (const k of fields.keys()) if (!(k in o)) out.missing.add(`${at}${at && '.'}${k}`);
  };
  object(save, ENVELOPE, '');
  return out;
}

function goldens(dir, root) {
  const out = new Map();
  const from = [[path.join(root || '', SHARED_SAVES), SHARED_SAVES], [path.join(dir, PROJECT_SAVES), PROJECT_SAVES]];
  for (const [folder, label] of from.slice(root ? 0 : 1)) {
    if (!fs.existsSync(folder)) continue;
    for (const name of fs.readdirSync(folder)) {
      const version = Number((/^v(\d+)\.json$/.exec(name) || [])[1]);
      if (version) out.set(version, { label: `${label}/${name}`, file: path.join(folder, name) });
    }
  }
  return out;
}

function goldenProblems({ label, file }, version, { classes, current, steps }) {
  let save;
  try { save = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (err) {
    return { problems: [`${label}: the golden save cannot be read: ${err.message}`], warnings: [] };
  }
  if (!isObj(save)) return { problems: [`${label}: the golden save is not an object`], warnings: [] };
  const got = compareSave(save, classes);
  const problems = [];
  if (save.SchemaVersion !== version) problems.push(`${label}: its SchemaVersion is ${JSON.stringify(save.SchemaVersion)}, not ${version}`);
  for (const at of got.wrong) problems.push(`${label}: ${at} does not fit the class of today`);
  const fix = `raise Sim.CurrentSchemaVersion to ${current + 1}, add the step from ${current} (SimMigrations) and`
    + ` ${PROJECT_SAVES}/v${current + 1}.json (tools/SimCli save)`;
  if (version === current) {
    for (const at of got.missing) problems.push(`${label}: ${at} is a field of today's save and not of version ${current}: ${fix}`);
    for (const at of got.unknown) problems.push(`${label}: version ${current} holds ${at}, which today's save has not: ${fix}`);
  } else {
    const named = (at) => new RegExp(`\\b${at.split('.').at(-1)}\\b`).test(steps);
    for (const at of [...got.unknown].filter((x) => !named(x))) {
      problems.push(`${label}: ${at} would be lost: today's classes have no field for it and no migration step names it`);
    }
    for (const at of [...got.missing].filter((x) => !REWRITTEN.has(x) && !named(x))) {
      problems.push(`${label}: version ${version} has no ${at} and no migration step gives it a value`);
    }
  }
  const warnings = [...got.empty].map((at) => `${label}: ${at} is empty, so what an entry holds is not proven`);
  return { problems, warnings };
}

export function saveRules(dir, { root = null } = {}) {
  const files = projectFiles(dir, ['.cs']).filter((f) => f.startsWith('Assets/Sim/'));
  const raw = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  const code = raw.map(stripCs).join('\n');
  const classes = classesOf(code);
  if (!classes.has(ENVELOPE)) return { problems: [], warnings: [] };
  const current = Number((/\bconst\s+int\s+CurrentSchemaVersion\s*=\s*(\d+)/.exec(code) || [])[1]);
  if (!(current >= 1)) return { problems: ['saves: Sim.CurrentSchemaVersion cannot be read (const int, 1 or more)'], warnings: [] };
  const chain = new Set([...code.matchAll(/new\s+SimMigrationStep\s*\(\s*(\d+)\s*,\s*(\d+)/g)].map((m) => `${m[1]}-${m[2]}`));
  // Comments are out, texts are in: a step may read an old field by its name in quotes.
  const steps = raw.filter((t) => /new\s+SimMigrationStep\s*\(/.test(t))
    .map((t) => t.replace(/("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text || ' ')).join('\n');
  const found = goldens(dir, root);
  const problems = [];
  const warnings = [];
  for (let v = 1; v <= current; v += 1) {
    if (v < current && !chain.has(`${v}-${v + 1}`)) problems.push(`saves: no migration step from schema version ${v} to ${v + 1}`);
    if (!found.has(v)) { problems.push(`saves: schema version ${v} has no golden save (${PROJECT_SAVES}/v${v}.json)`); continue; }
    const r = goldenProblems(found.get(v), v, { classes, current, steps });
    problems.push(...r.problems);
    warnings.push(...r.warnings);
  }
  return { problems, warnings };
}
