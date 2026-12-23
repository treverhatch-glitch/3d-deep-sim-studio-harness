#!/usr/bin/env node
/**
 * harness/engines/unity/prefab-refinery.mjs — from a sentence to a prefab a level can use (docs/REFINERY.md).
 *   npm run asset -- generate <name> --kind mesh|sprite|sheet|texture|sound|music --prompt "…" --by <you>
 *        [--provider p] [--size WxHxL] [--seconds n] [--frames n] [--class c] [--domain d] [--lane l] [--loop] [--task T-1]
 *   npm run asset -- prefab <name> --by <you>
 * generate: a provider (harness/generators.mjs; the free ones draw a block-out) makes the raw file, its gates judge it, and it
 * waits in the Asset studio. prefab, once a person approved it: the file is stamped into the engine project, Unity builds the
 * prefab with its collider, levels of detail, material and stamp (Assets/Editor/Refinery), and the prefab is stamped too.
 * With the project open in an editor, that editor builds it: the menu Studio > Build waiting prefabs, then prefab again.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from '../../is-main.mjs';
import { parseArgs } from 'node:util';
import { findDesign, propose } from '../../art.mjs';
import { stampAsset } from '../../asset-catalog.mjs';
import { specPath, starterSpec } from '../../asset-factory.mjs';
import { geometryReport, shapeFailures } from '../../asset-shape.mjs';
import { thumbFor } from '../../asset-thumb.mjs';
import { audioConfig, checkFile as checkSound } from '../../audio-gate.mjs';
import { REPO_ROOT } from '../../event.mjs';
import { readJson, writeJson } from '../../fsafe.mjs';
import { generate, GENERATORS } from '../../generators.mjs';
import { cut, sha256File, sha256Hex } from '../../helpers.mjs';
import { readCatalog } from '../../pipelines/asset/catalog.mjs';
import { BOOK_EXT, compileSheet } from '../../pipelines/asset/sprite-sheet.mjs';
import { projectDirOf } from '../../pipelines/lane-hardware/lifecycle.mjs';
import { readStyleDna } from '../../style-dna.mjs';
import { underHeavy } from './unity.mjs';
import { heldLock, runEditor } from './run.mjs';

export const KINDS = Object.freeze({
  mesh: { pack: 'props', assetClass: 'standard-prop', domain: 'props', lane: 'art-vfx' },
  sprite: { pack: 'sprites', assetClass: 'standard-prop', domain: 'sprites', lane: 'art-vfx' },
  sheet: { pack: 'sprites', assetClass: 'standard-prop', domain: 'sprites', lane: 'art-vfx' },
  texture: { pack: 'surfaces', assetClass: 'standard-prop', domain: 'surfaces', lane: 'art-vfx' },
  sound: { pack: 'sounds', assetClass: 'standard-prop', domain: 'sounds', lane: 'audio-vo' },
  music: { pack: 'music', assetClass: 'standard-prop', domain: 'music', lane: 'audio-vo' },
});
const RECORDS = 'studio/art/refinery';
const recordFile = (root, name) => path.join(root, RECORDS, `${name}.json`);
const no = (why, more = {}) => ({ ok: false, why, ...more });
const pickOf = (o, keys) => Object.fromEntries(keys.filter((k) => o[k] !== undefined).map((k) => [k, o[k]]));

// ---------- a prompt to a file that passed its gates ----------

function sizeOf(text) {
  const [width, height, length] = String(text || '1x1x1').split(/x/i).map(Number);
  return [width, height, length].every((n) => n > 0) ? { width, height, length } : null;
}

/** A mesh that is not yet as the normaliser leaves one goes through the asset factory, which runs Blender on it. */
async function meshOf(root, { name, by, task, made, size, rel }) {
  const spec = readJson(specPath(root, name)) || starterSpec(name, `${size.width}x${size.height}x${size.length}`, { root });
  if (!fs.existsSync(specPath(root, name))) writeJson(specPath(root, name), spec);
  let problems;
  try { problems = shapeFailures(geometryReport(made.bytes, '.glb', { spec }), spec); } catch (e) { problems = [{ check: 'file',
    why: e.message }]; }
  if (!problems.length) {
    writeJson(path.join(root, rel.replace(/\.glb$/, '.asset-spec.json')), spec);
    return { ok: true, bytes: made.bytes };
  }
  const raw = path.join(root, '.studio', 'asset-factory', name, 'raw.glb');
  fs.mkdirSync(path.dirname(raw), { recursive: true });
  fs.writeFileSync(raw, made.bytes);
  const { make } = await import('../../asset-factory.mjs');
  const r = await make({ name, from: raw, by, task, pack: path.dirname(rel).split('/').slice(2).join('/'), fit: true, why: 'made to order',
    licence: `generated (${made.generated.tool})`, generated: made.generated }, { root });
  return r.ok ? { ok: true, design: r.design } : no(`the asset factory stopped at ${r.step}: ${r.why}${r.fix ? ` (${r.fix})` : ''}`);
}

/** The frames packed into one sheet, with the book that says where each is. */
function sheetOf(root, { name, assetClass, made }) {
  const folder = path.join(root, RECORDS, `${name}-frames`);
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder, { recursive: true });
  for (const f of made.files) fs.writeFileSync(path.join(folder, path.basename(f.name)), f.bytes);
  const r = compileSheet(root, folder, { id: name, assetClass });
  return r.ok ? { ok: true, bytes: r.png, book: r.manifest } : no(r.problems.map((p) => `${p.file}: ${p.why} (${p.fix})`).join('; '));
}

/** What the kind's own gate says of a file that is in its place: '' or why not. */
function gateOf(root, kind, rel) {
  if (kind !== 'sound' && kind !== 'music') return '';
  const r = checkSound(root, rel, audioConfig(root), { category: kind === 'music' ? 'music' : 'sfx' });
  return r.verdict === 'fail' ? (r.fails || []).map((f) => f.why || f).join('; ') || 'the audio gate refused it' : '';
}

/** Makes the raw file and proposes it. deps.generate: the generator to ask (tests). */
export async function generateAsset(o, { root = REPO_ROOT, deps = {} } = {}) {
  const { name, kind, by, prompt = '' } = o;
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/.test(name || '')) return no('name the asset in lower case letters, digits, - and _');
  if (!Object.hasOwn(KINDS, kind || '')) return no(`--kind is one of ${Object.keys(KINDS).join(', ')}`);
  if (!by) return no('say who makes it: --by <you>');
  if (!prompt.trim()) return no('say what to make: --prompt "…"');
  const size = sizeOf(o.size);
  if (!size) return no(`--size ${o.size} is not WxHxL in metres`);
  const dna = readStyleDna(root);
  if (!dna.ok) return no(dna.problems.join('; '));
  const made = await (deps.generate || generate)({ root, kind, name, prompt, size, by, ...pickOf(o, ['provider', 'seconds', 'frames']) });
  if (!made.ok) return no(made.why);
  const paid = GENERATORS[made.generated.provider]?.paid === true;
  const rel = `assets/staging/${KINDS[kind].pack}/${name}${kind === 'sheet' ? '.png' : made.ext}`;
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  const file = kind === 'mesh' ? await meshOf(root, { ...o, made, size, rel })
    : kind === 'sheet' ? sheetOf(root, { name, assetClass: o.assetClass || KINDS[kind].assetClass, made })
      : { ok: true, bytes: made.bytes };
  if (!file.ok) return file;
  if (file.bytes) fs.writeFileSync(path.join(root, rel), file.bytes);
  const refused = gateOf(root, kind, rel);
  if (refused) return no(`${rel}: ${refused}`);
  const was = readJson(recordFile(root, name));
  const design = file.design || proposal(root, { name, rel, by, task: o.task, made, paid, was });
  if (design.why) return design;
  const record = { schema: 1, name, kind, design, prompt, generated: made.generated, made: new Date().toISOString(), by,
    ...(file.book ? { book: file.book } : {}),
    ...pickOf(o, ['assetClass', 'domain', 'lane', 'loop', 'fps', 'volume', 'tileMetres', 'pixelsPerUnit', 'collider']) };
  writeJson(recordFile(root, name), record);
  return { ok: true, design, file: rel, paid };
}

function proposal(root, { name, rel, by, task, made, paid, was }) {
  const picture = thumbFor(fs.readFileSync(path.join(root, rel)), path.extname(rel), { size: 512 });
  if (!Buffer.isBuffer(picture)) return no(`${rel}: ${picture.why}`);
  const thumb = path.join(root, '.studio', 'refinery', `${name}.thumb.png`);
  fs.mkdirSync(path.dirname(thumb), { recursive: true });
  fs.writeFileSync(thumb, picture);
  const old = was?.design && findDesign(was.design);
  const roundOf = old && old.status !== 'replaced' ? was.design : null;
  const p = propose({ file: rel, title: name, kind: 'asset', task: task || null, by, thumb, roundOf,
    generated: paid ? { ...made.generated, at: new Date().toISOString().slice(0, 10) } : null });
  return p.ok ? p.design.id : no(p.message);
}

// ---------- an approved file to a prefab ----------

/** The approved file of a record: { file, row } or { why }. */
function approvedOf(root, rec) {
  const d = findDesign(rec.design);
  if (!d) return no(`its design ${rec.design} is gone from the Asset studio`);
  if (d.status !== 'approved') {
    return no(`${d.id} is ${d.status}: a person approves it in the console or with npm run art --`
      + ` approve ${d.id} --by <name>`, { waits: true });
  }
  const abs = path.join(root, d.file);
  if (!fs.existsSync(abs)) return no(`${d.file} is not there`);
  const sha = sha256File(abs);
  const row = (readCatalog(root).ledger.assets || []).find((r) => r.sha256 === sha && !r.pending);
  return row ? { ok: true, file: d.file, row } : no(`${d.file} has no approved row in the asset ledger for these bytes`);
}

export function orderOf(rec, { source, sha256, row, colour }) {
  return { id: rec.name, kind: rec.kind, source, sha256, licence: row.licence || row.generated?.terms || '', ledger: row.id || '',
    madeBy: rec.by, colour,
    collider: rec.collider || 'hull', loop: rec.loop ?? (rec.kind === 'music' || rec.kind === 'sheet'),
    ...pickOf(rec, ['fps', 'volume', 'tileMetres', 'pixelsPerUnit']) };
}

/** Unity's answer for this very order, or null. */
function reportOf(dir, order) {
  const r = readJson(path.join(dir, `${order.id}.report.json`));
  return r && r.order === sha256Hex(JSON.stringify(order)) ? r : null;
}

function startUnity(project, { env, editor }) {
  if (heldLock(project)) return no('the project is open in an editor: choose Studio > Build waiting prefabs there, then run this again',
    { waits: true });
  const args = ['-batchmode', '-nographics', '-projectPath', project, '-executeMethod', 'Studio.Editor.Refinery.StudioRefinery.RunBatch',
    '-logFile', '-'];
  const h = underHeavy(`prefabs of ${path.basename(project)}`, () => (editor || runEditor)(project, args, { env, timeoutMin: 20 }));
  if (h.busy) return no(`the machine is busy: ${h.busy}`, { waits: true });
  const r = h.value;
  if (r.refused || r.error) return no(`Unity did not run: ${r.refused || r.error.message}`);
  return r.status === 0 || r.status === 1 ? { ok: true }
    : no(`Unity ended with exit ${r.status ?? r.signal}: ${cut(`${r.stdout || ''}${r.stderr || ''}`.slice(-600), 400)}`);
}

/** Builds the prefab of an approved asset: { ok, prefab, parts } or { ok: false, why, waits }. deps.editor: runEditor's stand-in. */
export function prefabAsset(o, { root = REPO_ROOT, env = process.env, deps = {} } = {}) {
  const rec = readJson(recordFile(root, String(o.name || '')));
  if (!rec) {
    return no(`nothing called ${o.name || '(no name)'} was generated:`
      + ` npm run asset -- generate ${o.name || '<name>'} --kind … --prompt "…"`);
  }
  const project = o.project ? path.resolve(root, o.project) : projectDirOf(root);
  if (!project || !fs.existsSync(path.join(project, 'Assets'))) return no('there is no engine project to put it in');
  const a = approvedOf(root, rec);
  if (!a.ok) return a;
  const k = KINDS[rec.kind];
  const how = { id: rec.name, project, lane: rec.lane || k.lane, assetClass: rec.assetClass || k.assetClass, domain: rec.domain || k.domain,
    tags: [rec.kind, 'refinery'], prompt: rec.prompt, generator: rec.generated.tool };
  if (rec.book) writeJson(path.join(root, a.file.replace(/\.png$/, BOOK_EXT)), rec.book);
  const source = `Assets/Art/${folderName(how.domain)}/${rec.name}/${rec.name}${path.extname(a.file)}`;
  const sha256 = sha256File(path.join(root, a.file));
  const there = path.join(project, source);
  if (!fs.existsSync(there) || sha256File(there) !== sha256) {
    const s = stampAsset(root, a.file, { ...how, main: true });
    if (!s.ok) return no(s.why);
  }
  const order = orderOf(rec, { source, sha256, row: a.row, colour: readStyleDna(root).dna?.palette?.[0]?.hex || '' });
  const dir = path.join(project, 'Library', 'StudioRefinery');
  let report = reportOf(dir, order);
  const whole = report?.ok && [report.prefab, ...report.parts].every((f) => fs.existsSync(path.join(project, f)));
  if (!whole) {
    fs.rmSync(path.join(dir, `${rec.name}.report.json`), { force: true }); // an older refusal is no answer to this run
    writeJson(path.join(dir, `${rec.name}.order.json`), { ...order, order: sha256Hex(JSON.stringify(order)) });
    const ran = startUnity(project, { env, editor: deps.editor });
    if (!ran.ok) return ran;
    report = reportOf(dir, order);
  }
  if (!report) return no('Unity ended and did not answer this order');
  if (!report.ok) return no(report.problems.join('; '));
  const s = stampAsset(root, report.prefab, { ...how, main: true });
  return s.ok ? { ok: true, prefab: report.prefab, parts: report.parts } : no(s.why);
}

const folderName = (s) => String(s).split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join('');

async function main(argv) {
  const text = { type: 'string' };
  const { values: v, positionals: [cmd, name] } = parseArgs({ args: argv, allowPositionals: true, strict: false,
    options: { kind: text, prompt: text, by: text, provider: text, size: text, seconds: text, frames: text, class: text, domain: text,
      lane: text,
      task: text, project: text, collider: text, fps: text, loop: { type: 'boolean' } } });
  const num = (k) => (v[k] === undefined ? undefined : Number(v[k]));
  if (cmd === 'generate') {
    const r = await generateAsset({ name, ...pickOf(v, ['kind', 'prompt', 'provider', 'size', 'domain', 'lane', 'task', 'collider',
      'loop']),
      by: v.by || process.env.STUDIO_LOCK_OWNER || '', assetClass: v.class, seconds: num('seconds'), frames: num('frames'),
        fps: num('fps') });
    if (!r.ok) return `[refinery] ${r.why}`;
    console.log(`[refinery] ${name}: ${r.file} is design ${r.design} in the Asset studio.`
      + ` Once approved: npm run asset -- prefab ${name} --by <you>`);
    return '';
  }
  const r = prefabAsset({ name, project: v.project });
  if (!r.ok) return `[refinery] ${r.why}`;
  console.log(`[refinery] ${r.prefab} is built and stamped${r.parts.length ? `, with ${r.parts.join(', ')}` : ''}.`);
  return '';
}

if (isMain(import.meta.url)) {
  const why = await main(process.argv.slice(2));
  if (why) { console.error(why); process.exitCode = 1; }
}
