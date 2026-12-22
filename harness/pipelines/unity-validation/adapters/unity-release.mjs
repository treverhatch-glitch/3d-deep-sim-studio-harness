/**
 * harness/pipelines/unity-validation/adapters/unity-release.mjs — can the project's code be shipped to players? From its
 * text, for every lane, so a door left open is found long before a store build (harness/release-package.mjs):
 *   - no player-settings define of a development or store build is committed: the build script sets SHIP_BUILD itself
 *   - with SHIP_BUILD defined, no shipped file still holds the command-line flag of a dev door (the playthrough bridge)
 *   releaseRules(dir) -> { problems, warnings }      visibleCode(text, defines)   what a compiler sees with these defines
 * And for the store package, from the same text:
 *   strippingRules(dir, { il2cpp })   with IL2CPP, a link.xml keeps the assembly of the save classes whole
 *   shippedFiles(dir, ext), shippedPackages(dir)   what a build takes along
 * A real IL2CPP build, and a save made and loaded inside it, need the editor and the target machine.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson } from '../../../fsafe.mjs';
import { isObj, slash } from '../../../helpers.mjs';
import { projectFiles } from './unity-docs.mjs';

export const SHIP_DEFINE = 'SHIP_BUILD';
const DEV_DEFINES = Object.freeze(['DEV_CHEATS', 'DEVELOPMENT_BUILD']);
const DOORS = Object.freeze(['-studioBridge']);
const NOT_SHIPPED = /(^|\/)(Editor|Tests?)\//;
const NO_CONTENT = /(^|\/)(Editor Default Resources|Gizmos)\//;
const SETTINGS = 'ProjectSettings/ProjectSettings.asset';
/** The classes a save file is read into: the sim's (unity-saves.mjs) and the player save around it. */
const SAVE_CLASS = /\bclass\s+(?:SimSaveEnvelope|SaveSchemaEnvelope)\b/;
/** Pictures the editor bakes from a scene into the folder of its name. */
const BAKED = /^(?:Lightmap|ReflectionProbe)-\d[\w-]*\.(?:exr|png)$/;

/** A preprocessor condition: names, true, false, !, &&, ||, ==, != and brackets. Anything else throws. */
function holds(condition, defines) {
  const tokens = condition.replace(/\/\/.*$/, '').match(/\w+|&&|\|\||==|!=|[!()]|\S/g) || [];
  let i = 0;
  const bad = () => new Error(`#if ${condition.trim()} cannot be read`);
  const unary = () => {
    const t = tokens[i];
    i += 1;
    if (t === '!') return !unary();
    if (t === '(') {
      const v = either();
      if (tokens[i] !== ')') throw bad();
      i += 1;
      return v;
    }
    if (!/^\w+$/.test(t || '')) throw bad();
    return t === 'true' || (t !== 'false' && defines.has(t));
  };
  const chain = (next, ops) => () => {
    let v = next();
    while (Object.hasOwn(ops, tokens[i])) { const op = ops[tokens[i]]; i += 1; v = op(v, next()); }
    return v;
  };
  const same = chain(unary, { '==': (a, b) => a === b, '!=': (a, b) => a !== b });
  const both = chain(same, { '&&': (a, b) => a && b });
  const either = chain(both, { '||': (a, b) => a || b });
  const v = either();
  if (i < tokens.length) throw bad();
  return v;
}

export function visibleCode(text, defines = []) {
  const on = new Set(defines);
  const open = [];
  const seen = () => open.every((x) => x.on);
  return text.replace(/\r/g, '').split('\n').filter((line) => {
    const m = /^\s*#\s*(if|elif|else|endif)\b(.*)$/.exec(line);
    if (!m) return seen();
    const top = open.at(-1);
    if (m[1] === 'if') { const v = holds(m[2], on); open.push({ on: v, taken: v }); }
    else if (!top) throw new Error(`#${m[1]} without an #if`);
    else if (m[1] === 'endif') open.pop();
    else { const v = !top.taken && (m[1] === 'else' || holds(m[2], on)); Object.assign(top, { on: v, taken: top.taken || v }); }
    return false;
  }).join('\n');
}

const uncommented = (code) => code.replace(/("(?:[^"\\\n]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text) => text || ' ');

// ---------- code stripping ----------

const settingsText = (dir) => {
  const file = path.join(dir, SETTINGS);
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n') : '';
};

/** The assembly a file under Assets/ is compiled into: the nearest .asmdef above it, else the engine's default one. */
function assemblyOf(dir, rel) {
  for (let at = path.posix.dirname(rel); at.startsWith('Assets'); at = path.posix.dirname(at)) {
    const def = fs.readdirSync(path.join(dir, at)).sort().find((n) => /\.asmdef$/i.test(n));
    if (def) return readJson(path.join(dir, at, def), null)?.name || path.basename(def, path.extname(def));
  }
  return 'Assembly-CSharp';
}

/** Does a link.xml keep a whole assembly? A rule with types in it, or one for a feature only, does not. */
function keepsWhole(xml, assembly) {
  const text = xml.replace(/<!--[\s\S]*?-->/g, '');
  return [...text.matchAll(/<assembly\b([^>]*?)(\/>|>([\s\S]*?)<\/assembly\s*>)/g)].some(([, attrs, , inner]) => {
    const at = Object.fromEntries([...attrs.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], m[2] ?? m[3]]));
    if (String(at.fullname).split(',')[0].trim() !== assembly || at.feature !== undefined) return false;
    return at.preserve === 'all' || (at.preserve === undefined && !(inner || '').trim());
  });
}

/** il2cpp: true when the build itself says it was made with IL2CPP, whatever the settings say now. */
export function strippingRules(dir, { il2cpp = false } = {}) {
  const backends = (/^ {2}scriptingBackend:[^\n]*((?:\n {4}[^\n]*)*)/m.exec(settingsText(dir)) || [])[1] || '';
  if (!il2cpp && !/^ {4}Standalone: 1\s*$/m.test(backends)) return { problems: [], warnings: [], il2cpp: false };
  const saves = projectFiles(dir, ['.cs']).filter((f) => !NOT_SHIPPED.test(f)
    && SAVE_CLASS.test(uncommented(fs.readFileSync(path.join(dir, f), 'utf8'))));
  const links = projectFiles(dir, ['link.xml']).filter((f) => path.posix.basename(f).toLowerCase() === 'link.xml')
    .map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));
  const lost = [...new Set(saves.map((f) => assemblyOf(dir, f)))].sort().filter((a) => !links.some((x) => keepsWhole(x, a)));
  return { il2cpp: true, warnings: [], problems: lost.map((a) => `Assets/link.xml: an IL2CPP build may strip ${a}, which holds the`
    + ` save classes: add inside <linker>: <assembly fullname="${a}" preserve="all"/>`) };
}

// ---------- what a build takes ----------

/**
 * The files under Assets/ a build may take, from their folders alone: the engine leaves out what no scene names, and
 * nothing in the text says which. A picture baked from one of the project's scenes is no file of somebody else.
 */
export function shippedFiles(dir, ext) {
  const baked = (f) => BAKED.test(path.posix.basename(f)) && fs.existsSync(path.join(dir, `${path.posix.dirname(f)}.unity`));
  return projectFiles(dir, ext).filter((f) => !NOT_SHIPPED.test(f) && !NO_CONTENT.test(f) && !baked(f));
}

/** Where a package's files are on this machine: in Packages/, at its file: address, or in the engine's cache. */
function packageFolder(dir, id, version) {
  const cache = path.join(dir, 'Library', 'PackageCache');
  const cached = fs.existsSync(cache) ? fs.readdirSync(cache).filter((n) => n.startsWith(`${id}@`)).sort() : [];
  const says = (d) => readJson(path.join(d, 'package.json'), null);
  const at = cached.map((n) => path.join(cache, n));
  let named = [];
  if (/^file:\/\/\//.test(version)) named = [fileURLToPath(version)];
  else if (/^file:/.test(version)) named = [path.resolve(dir, 'Packages', version.slice(5))];
  return [path.join(dir, 'Packages', id), ...named, ...at.filter((d) => says(d)?.version === version), ...(at.length === 1 ? at : [])]
    .find((d) => says(d)) || null;
}

const LICENCE_FILE = /^(?:licen[cs]e|copying|notice|third[ -]?party[ -]?notices)[\w .-]*$/i;

/** Every package of the project: { packages: [{ id, version, dir, licence, terms, texts }], problems }. terms: the engine's. */
export function shippedPackages(dir) {
  const files = ['manifest.json', 'packages-lock.json'].map((n) => ({ n, at: path.join(dir, 'Packages', n) }));
  const [manifest, lock] = files.map((f) => readJson(f.at, null)?.dependencies);
  const lost = files.filter((f, i) => !isObj([manifest, lock][i]) && (i === 0 || fs.existsSync(f.at)));
  if (lost.length) {
    return { packages: [], problems: lost.map((f) => `Packages/${f.n} cannot be read: what the game is built with is unknown`) };
  }
  const all = new Map(Object.entries(manifest).map(([id, version]) => [id, { version: String(version) }]));
  for (const [id, x] of Object.entries(lock || {})) all.set(id, { version: String(x?.version), source: x?.source, url: x?.url });
  for (const e of fs.readdirSync(path.join(dir, 'Packages'), { withFileTypes: true })) {
    const own = e.isDirectory() && readJson(path.join(dir, 'Packages', e.name, 'package.json'), null);
    if (own?.name) all.set(own.name, { version: `file:${e.name}` });
  }
  return { problems: [], packages: [...all].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, x]) => {
    const at = packageFolder(dir, id, x.version);
    const said = at ? readJson(path.join(at, 'package.json'), {}) : {};
    const fromEngine = /^com\.unity\./.test(id) && /^\d/.test(x.version) && (!x.source || ['builtin', 'registry'].includes(x.source))
      && (!x.url || /^https:\/\/packages\.unity\.com\/?$/.test(x.url));
    const texts = !at || fromEngine ? [] : fs.readdirSync(at).filter((n) => LICENCE_FILE.test(n) && !/\.meta$/i.test(n)).sort()
      .map((n) => ({ name: n, text: fs.readFileSync(path.join(at, n), 'utf8') }));
    return { id, version: said.version || x.version, dir: at && slash(at), texts, licence: said.license?.type || said.license || '',
      terms: fromEngine ? 'Unity package terms (the licence file in the package; unity.com/legal)' : '' };
  }) };
}

// ---------- the rules of every lane ----------

/** What the project's text says against shipping it: { problems, warnings }. */
export function releaseRules(dir) {
  const { problems } = strippingRules(dir);
  const text = settingsText(dir);
  const block = (/^ {2}scriptingDefineSymbols:[^\n]*((?:\n {4}[^\n]*)*)/m.exec(text) || [])[1] || '';
  for (const d of [...DEV_DEFINES, SHIP_DEFINE].filter((x) => new RegExp(`\\b${x}\\b`).test(block))) {
    problems.push(`${SETTINGS} defines ${d} for every build: ${d === SHIP_DEFINE
      ? 'only the store build sets it (Assets/Editor/StudioReleaseBuild.cs)' : 'a store build would ship it'}`);
  }
  for (const f of projectFiles(dir, ['.cs']).filter((x) => !NOT_SHIPPED.test(x))) {
    const code = fs.readFileSync(path.join(dir, f), 'utf8');
    if (!DOORS.some((d) => code.includes(d))) continue;
    let shipped;
    try { shipped = uncommented(visibleCode(code, [SHIP_DEFINE, 'UNITY_STANDALONE', 'UNITY_STANDALONE_WIN'])); } catch (err) {
      problems.push(`${f}: ${err.message}`);
      continue;
    }
    for (const d of DOORS.filter((x) => shipped.includes(x))) {
      problems.push(`${f}: a store build still answers ${d}: put the code that reads it inside #if !${SHIP_DEFINE}`);
    }
  }
  return { problems, warnings: [] };
}
