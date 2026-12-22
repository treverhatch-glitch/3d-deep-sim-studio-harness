#!/usr/bin/env node
/**
 * harness/studio-packages.mjs — the engine template's proven modules as one versioned package every game can depend on
 * (studio/packages/<id>/, a local package) in place of a copy of the code. studio/packages/index.json keeps the SHA-256 of
 * each version: a version is never changed, only followed by the next.
 *   build [--version 1.1.0]     writes the package from engine/_unity; other bytes need the next version (default: patch + 1)
 *   install <project folder> [--replace]     the project depends on it, and the ledger keeps the version and its SHA-256.
 *        A copy of a module in the project would declare the same types twice: named, or with --replace taken out when it is
 *        the packaged text and no scene or prefab points at it
 *   check     packageProblems, which the required gate `assets` runs too (harness/pipelines/asset/catalog.mjs catalogGate)
 * studio/game.json studioPackages.id and .modules choose the name and the modules. Package files are compared with LF ends.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assetConfig } from './asset-gate.mjs';
import { PACKAGE_DEFAULT } from './config-schemas/asset-catalog.mjs';
import { REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagValueOf, positionalOf, relPosix, sha1Hex, sha256Hex, slash, walkFiles } from './helpers.mjs';

const TEMPLATE = path.join('engine', '_unity');
export const PACKAGES_REL = 'studio/packages';
const VERSION = /^\d+\.\d+\.\d+$/;
const DAY1 = 'Assets/Game/Day1Plumbing';
/**
 * The modules: the template files each takes (a RegExp takes every file of Assets/Game it matches) and the assemblies it
 * compiles against. sample: it is the game's own to edit, so it is offered for import and not compiled in. seam: a file the
 * package adds for what each game says itself.
 */
export const MODULES = Object.freeze([
  { id: 'StudioSaveFile', part: 'Save', files: ['Assets/Game/StudioSaveFile.cs'], references: [] },
  { id: 'CameraInputBaseline', part: 'Camera', seam: 'dimension', files: [`${DAY1}/CameraInputBaseline.cs`],
    references: ['Unity.InputSystem'] },
  { id: 'UiScaleGuard', part: 'Ui', files: [`${DAY1}/UiScaleGuard.cs`], references: ['UnityEngine.UI'] },
  { id: 'StudioBridge', part: 'Bridge', references: ['Unity.InputSystem', 'UnityEngine.UI'],
    files: [/^StudioBridge\w*(?:\.\w+)?\.cs$/, /^Studio(?:DevSpeed|Find|Goal|Knob|NavExport|PlainImage|Presets|Spawn)\.cs$/] },
  { id: 'DialogueVoiceBank', part: 'Voice', files: ['Assets/Game/Audio/DialogueVoiceBank.cs'], references: [] },
  { id: 'StudioMasterMixer', sample: true, files: ['Assets/Audio/Resources/StudioMasterMixer.mixer'] },
]);

/** The engine packages the modules compile against; the template's manifest has the versions. */
const NEEDS = ['com.unity.inputsystem', 'com.unity.ugui', 'com.unity.modules.ai', 'com.unity.modules.audio',
  'com.unity.modules.screencapture'];

/** The game's dimension is a constant of its own assembly, which a package cannot name: it is looked up once. */
const DIMENSION_SEAM = `using System;
using System.Reflection;
using UnityEngine;

namespace Studio.Game.Day1Plumbing
{
    /// <summary>The game's own Studio.Game.StudioDimension.Value, or "3d" (said in the log) when the game has none.</summary>
    static class StudioDimension
    {
        public static readonly string Value = Read();

        static string Read()
        {
            foreach (Assembly a in AppDomain.CurrentDomain.GetAssemblies())
            {
                Type t = a.GetType("Studio.Game.StudioDimension", false);
                FieldInfo f = t != null ? t.GetField("Value", BindingFlags.Public | BindingFlags.Static) : null;
                if (f != null && f.GetValue(null) is string s) return s;
            }
            Debug.LogError("[studio-core] the game has no Studio.Game.StudioDimension.Value: the camera takes it for 3d");
            return "3d";
        }
    }
}
`;

const pretty = (v) => `${JSON.stringify(v, null, 2)}\n`;
const lf = (s) => s.replace(/\r\n/g, '\n');
const readLf = (f) => lf(fs.readFileSync(f, 'utf8'));
const gameOf = (root) => readJson(path.join(root, 'studio', 'game.json'), null) || {};
const packageId = (root) => gameOf(root).studioPackages?.id || PACKAGE_DEFAULT;
const folderOf = (root, id) => path.join(root, PACKAGES_REL, id);
const indexFile = (root) => path.join(root, PACKAGES_REL, 'index.json');
const readIndex = (root) => readJson(indexFile(root), null)?.packages || {};
/** com.studio.core -> Studio.Core: the assemblies' common name. */
const stemOf = (id) => id.split('.').slice(1).map((w) => w.split('-').map((x) => x[0].toUpperCase() + x.slice(1)).join('')).join('.');

// ---------- what the package holds ----------

/** The template files of a module, or none when the template has not got it yet. */
function sourcesOf(tpl, m) {
  const game = path.join(tpl, 'Assets', 'Game');
  const names = fs.existsSync(game) ? fs.readdirSync(game).sort() : [];
  return m.files.flatMap((f) => (typeof f === 'string' ? [f] : names.filter((n) => f.test(n)).map((n) => `Assets/Game/${n}`)))
    .filter((f) => fs.existsSync(path.join(tpl, f)));
}

const code = (text) => text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '').replace(/"(?:\\.|[^"\\\n])*"/g, '""');
/** The types a file declares in its namespace (a nested one is nobody else's). */
const TYPE = /^ {0,4}(?:(?:public|internal|static|sealed|abstract|partial|readonly) )*(?:class|struct|interface|enum) ([A-Z]\w*)/gm;
const typesIn = (text) => [...code(text).matchAll(TYPE)].map((m) => m[1]);

/** Types of the template's game assembly that a module uses and the package would not have: it could not compile. */
function openEnds(tpl, texts) {
  const files = walkFiles(path.join(tpl, 'Assets', 'Game'), (n) => n.endsWith('.cs'));
  const known = new Set(files.flatMap((f) => typesIn(readLf(f))));
  const own = new Set(texts.flatMap((t) => typesIn(t)));
  return [...new Set(texts.flatMap((t) => code(t).match(/\b[A-Z]\w+\b/g) || []))].filter((w) => known.has(w) && !own.has(w));
}

const asmdefText = (name, references) => pretty({ name, rootNamespace: 'Studio.Game', references, includePlatforms: [],
  excludePlatforms: [], allowUnsafeCode: false, overrideReferences: false, precompiledReferences: [], autoReferenced: false,
  defineConstraints: [], versionDefines: [], noEngineReferences: false });

/** The package's files from the template: { files: Map(path -> text), left: [modules the template lacks], problems }. */
export function renderPackage({ root, id = packageId(root), version, modules = gameOf(root).studioPackages?.modules }) {
  const tpl = path.join(root, TEMPLATE);
  const files = new Map();
  const [left, problems, samples, held] = [[], [], [], []];
  const names = MODULES.map((m) => m.id);
  const wanted = MODULES.filter((m) => !modules || modules.includes(m.id));
  problems.push(...(modules || []).filter((n) => !names.includes(n)).map((n) => `"${n}" is not a module (${names.join(', ')})`));
  const stem = stemOf(id);
  for (const m of wanted) {
    const from = sourcesOf(tpl, m);
    if (!from.length) { left.push(m.id); continue; }
    const dir = m.sample ? `Samples~/${m.id}` : `Runtime/${m.part}`;
    for (const f of from) files.set(`${dir}/${path.posix.basename(f)}`, readLf(path.join(tpl, f)));
    if (m.seam) files.set(`${dir}/StudioDimension.cs`, DIMENSION_SEAM);
    const texts = [...files].filter(([f]) => f.startsWith(`${dir}/`) && f.endsWith('.cs')).map(([, t]) => t);
    problems.push(...openEnds(tpl, texts).map((t) => `${m.id} uses ${t}, which is not in the package`));
    held.push({ id: m.id, assembly: m.sample ? null : `${stem}.${m.part}`, from });
    if (m.sample) samples.push({ displayName: m.id, description: 'Import it into the game: it is the game\'s to edit', path: dir });
    else files.set(`${dir}/${stem}.${m.part}.asmdef`, asmdefText(`${stem}.${m.part}`, m.references));
  }
  const deps = readJson(path.join(tpl, 'Packages', 'manifest.json'), null)?.dependencies || {};
  const needs = NEEDS.filter((d) => deps[d]);
  files.set('package.json', pretty({ name: id, version, displayName: stem.replace(/\./g, ' '), unity: '6000.0',
    description: 'Modules every game of this studio starts with. Made by harness/studio-packages.mjs: change the template, then build.',
    dependencies: Object.fromEntries(needs.map((d) => [d, deps[d]])), ...(samples.length ? { samples } : {}) }));
  files.set('studio-package.json', pretty({ schema: 1, id, modules: held }));
  return { id, version, files, left, problems };
}

/** One SHA-256 for a package's content, whatever its version says and whatever line ends git gave its files. */
export function digestOf(files) {
  const rows = [...files].filter(([f]) => !f.endsWith('.meta')).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([f, t]) => `${f}\0${sha256Hex(f === 'package.json' ? t.replace(/"version": "[^"]*"/, '') : lf(t))}`);
  return sha256Hex(rows.join('\n'));
}

function readPackage(dir) {
  return new Map(walkFiles(dir, () => true).map((f) => [relPosix(dir, f), readLf(f)]));
}

/** Metas for every file and folder the engine imports, with guids made from the name: a scene keeps its scripts. */
function metasOf(id, files) {
  const kept = [...files.keys()].filter((f) => !/~\//.test(f));
  const dirs = new Set(kept.flatMap((f) => f.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))));
  const meta = (p, more = '') => [`${p}.meta`, `fileFormatVersion: 2\nguid: ${sha1Hex(`${id}/${p}`, 32)}\n${more}`];
  return new Map([...kept.map((p) => meta(p)), ...[...dirs].map((p) => meta(p, 'folderAsset: yes\n'))]);
}
const guidIn = (text) => (/^guid:\s*([0-9a-f]{32})/m.exec(text || '') || [])[1] || '';

// ---------- build ----------

const nextOf = (v) => v.replace(/\d+$/, (n) => String(Number(n) + 1));

/** Writes the package: { ok, id, version, sha256, changed, left, why }. */
export function buildPackage({ root = REPO_ROOT, version = '' } = {}) {
  const id = packageId(root);
  const no = (why) => ({ ok: false, id, why });
  if (version && !VERSION.test(version)) return no(`"${version}" is not a version like 1.2.0`);
  const known = readIndex(root)[id];
  const r = renderPackage({ root, id, version: version || known?.latest || '1.0.0' });
  if (r.problems.length) return no(r.problems.join('; '));
  if (r.files.size <= 2) return no(`${slash(TEMPLATE)} has none of the modules`);
  const sha256 = digestOf(r.files);
  if (known?.versions[r.version] && known.versions[r.version] !== sha256) {
    if (version) return no(`${id} ${version} is there with other bytes, and a version is never changed: --version ${nextOf(known.latest)}`);
    r.version = nextOf(known.latest);
    r.files.set('package.json', r.files.get('package.json').replace(/"version": "[^"]*"/, `"version": "${r.version}"`));
  }
  const dir = folderOf(root, id);
  const changed = known?.versions[r.version] !== sha256 || packageProblems({ root }).problems.length > 0;
  if (changed) {
    fs.rmSync(dir, { recursive: true, force: true });
    for (const [f, text] of [...r.files, ...metasOf(id, r.files)]) {
      fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
      fs.writeFileSync(path.join(dir, f), text);
    }
    writeJson(indexFile(root), { schema: 1, packages: { ...readIndex(root), [id]: { latest: r.version,
      versions: { ...known?.versions, [r.version]: sha256 } } } });
  }
  return { ok: true, id, version: r.version, sha256, changed, left: r.left };
}

// ---------- check ----------

function onePackage(root, id, row) {
  const dir = folderOf(root, id);
  const at = `${PACKAGES_REL}/${id}`;
  if (!fs.existsSync(dir)) return { problems: [`${at} is in the index and not there: put it back, or build it`], warnings: [] };
  const files = readPackage(dir);
  const said = readJson(path.join(dir, 'package.json'), null);
  const problems = [];
  if (said?.version !== row.latest) problems.push(`${at}/package.json says ${said?.version}, the index ${row.latest}`);
  if (digestOf(files) !== row.versions?.[row.latest]) {
    problems.push(`${at} is not the ${row.latest} its index has: a version is never changed. Change engine/_unity and run`
      + ' node harness/studio-packages.mjs build');
  }
  const wrong = [...metasOf(id, new Map([...files].filter(([f]) => !f.endsWith('.meta'))))]
    .filter(([f, text]) => guidIn(files.get(f)) !== guidIn(text)).map(([f]) => f);
  if (wrong.length) problems.push(`${at}: ${wrong.length} .meta file(s) with another guid or none (${wrong[0]})`);
  const now = fs.existsSync(path.join(root, TEMPLATE)) && id === packageId(root) ? renderPackage({ root, id, version: row.latest }) : null;
  const ahead = now && !problems.length && digestOf(now.files) !== row.versions[row.latest];
  const warning = `${at}: the template has moved on since ${row.latest}: node harness/studio-packages.mjs build`;
  return { problems, warnings: ahead ? [warning] : [] };
}

/** The packages a game's ledger refers to are the ones it was checked with. */
function referenceFindings(index, used) {
  const out = { problems: [], warnings: [] };
  for (const p of used) {
    const row = index[p?.id];
    const name = `${p?.id} ${p?.version}`;
    if (!row?.versions?.[p.version]) out.problems.push(`the ledger refers to ${name}, which no index has`);
    else if (row.versions[p.version] !== p.sha256) out.problems.push(`${name} is not the package the ledger refers to (SHA-256)`);
    else if (row.latest !== p.version) out.warnings.push(`the game was joined to ${name}, and now ${row.latest} is there: install again`);
  }
  return out;
}

/** What is wrong with the shared packages: { problems, warnings } as lines. */
export function packageProblems({ root = REPO_ROOT } = {}) {
  const index = readIndex(root);
  const used = readJson(path.join(root, assetConfig(root).manifest), null)?.packages;
  const all = Object.entries(index).map(([id, row]) => onePackage(root, id, row));
  all.push(referenceFindings(index, Array.isArray(used) ? used : []));
  return { problems: all.flatMap((x) => x.problems), warnings: all.flatMap((x) => x.warnings) };
}

// ---------- install ----------

/** The project's own copies of packaged types: [{ file, same, usedBy }]. usedBy: a scene or prefab that holds its guid. */
function copiesIn(dir, files) {
  const packed = [...files].filter(([f]) => f.startsWith('Runtime/') && f.endsWith('.cs') && !f.endsWith('/StudioDimension.cs'));
  const types = new Set(packed.flatMap(([, t]) => typesIn(t)));
  const texts = new Set(packed.map(([, t]) => t));
  const found = walkFiles(path.join(dir, 'Assets'), (n) => n.endsWith('.cs')).map((abs) => ({ abs, text: readLf(abs) }))
    .filter((x) => typesIn(x.text).some((t) => types.has(t)));
  const scenes = !found.length ? []
    : walkFiles(path.join(dir, 'Assets'), (n) => /\.(?:unity|prefab|asset)$/.test(n)).map((f) => [f, readLf(f)]);
  return found.map(({ abs, text }) => {
    const guid = fs.existsSync(`${abs}.meta`) ? guidIn(readLf(`${abs}.meta`)) : '';
    const by = guid && scenes.find(([, t]) => t.includes(guid));
    return { abs, file: relPosix(dir, abs), same: texts.has(text), usedBy: by ? relPosix(dir, by[0]) : '' };
  });
}

/** The .asmdef that holds a file. */
function assemblyOf(dir, abs) {
  for (let d = path.dirname(abs); d.length >= dir.length; d = path.dirname(d)) {
    const hit = fs.readdirSync(d).find((n) => n.endsWith('.asmdef'));
    if (hit) return path.join(d, hit);
  }
  return null;
}

/** Every assembly that saw the types through the ones that held them sees them through the package. */
function rewire(dir, holders, names) {
  const defs = walkFiles(path.join(dir, 'Assets'), (n) => n.endsWith('.asmdef')).map((f) => ({ f, def: readJson(f, {}) }));
  const held = defs.filter((d) => holders.has(d.f)).map((d) => d.def.name);
  for (const { f, def } of defs) {
    const refs = def.references || [];
    if (!holders.has(f) && !refs.some((r) => held.includes(r))) continue;
    writeJson(f, { ...def, references: [...new Set([...refs, ...names])] });
  }
}

/** Joins a project to the package: { ok, removed, why }. */
export async function installPackage({ root = REPO_ROOT, dir, replace = false }) {
  const id = packageId(root);
  const row = readIndex(root)[id];
  const no = (why) => ({ ok: false, why });
  if (!row) return no(`there is no ${id} yet: node harness/studio-packages.mjs build`);
  const broken = packageProblems({ root }).problems;
  if (broken.length) return no(broken.join('; '));
  const manifestFile = path.join(dir, 'Packages', 'manifest.json');
  const manifest = readJson(manifestFile, null);
  if (!manifest?.dependencies) return no(`${dir} is not an engine project: it has no Packages/manifest.json`);
  const files = readPackage(folderOf(root, id));
  const copies = copiesIn(dir, files);
  const stuck = copies.filter((c) => !replace || !c.same || c.usedBy);
  if (stuck.length) {
    const said = (c) => (!c.same ? 'is not the packaged text' : c.usedBy ? `is used by ${c.usedBy}` : 'is a copy (--replace takes it out)');
    return no(`the project declares the package's types itself: ${stuck.map((c) => `${c.file} ${said(c)}`).join('; ')}`);
  }
  const names = [...files].filter(([f]) => f.endsWith('.asmdef')).map(([, t]) => JSON.parse(t).name).sort();
  const holders = new Set(copies.map((c) => assemblyOf(dir, c.abs)).filter(Boolean));
  for (const c of copies) for (const f of [c.abs, `${c.abs}.meta`]) fs.rmSync(f, { force: true });
  rewire(dir, holders, names);
  manifest.dependencies[id] = `file:${relPosix(path.join(dir, 'Packages'), folderOf(root, id))}`;
  writeJson(manifestFile, manifest);
  const C = await import('./pipelines/asset/catalog.mjs');
  const cat = C.readCatalog(root);
  if (cat.why) return no(cat.why);
  const ref = { id, version: row.latest, sha256: row.versions[row.latest] };
  const packages = [...cat.packages.filter((p) => p.id !== id), ref];
  writeJson(C.ledgerFile(root), { ...cat.ledger, packages });
  C.writeLibrary(root, { entries: cat.entries, packages });
  return { ok: true, ...ref, removed: copies.map((c) => c.file) };
}

// ---------- the command ----------

export async function main(argv = process.argv.slice(2), root = REPO_ROOT) {
  const [cmd = 'check', where = ''] = positionalOf(argv.filter((a) => a !== '--replace'));
  const say = (ok, text) => { (ok ? console.log : console.error)(`[studio-packages] ${text}`); return ok ? 0 : 1; };
  if (cmd === 'build') {
    const r = buildPackage({ root, version: flagValueOf(argv)('version') || '' });
    if (!r.ok) return say(false, r.why);
    const left = r.left.length ? `; not in the template yet: ${r.left.join(', ')}` : '';
    return say(true, `${r.id} ${r.version} ${r.changed ? 'written' : 'is up to date'}${left}`);
  }
  if (cmd === 'install') {
    const r = await installPackage({ root, dir: path.resolve(root, where), replace: argv.includes('--replace') });
    return say(r.ok, r.ok ? `${where} depends on ${r.id} ${r.version}; taken out: ${r.removed.join(', ') || 'nothing'}` : r.why);
  }
  if (cmd !== 'check') return say(false, 'build [--version x.y.z] | install <project> [--replace] | check');
  const r = packageProblems({ root });
  for (const w of r.warnings) console.error(`[studio-packages] note: ${w}`);
  return say(!r.problems.length, r.problems.join('\n  ') || 'PASS');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((c) => { process.exitCode = c; }, (err) => { console.error(err); process.exitCode = 1; });
}
