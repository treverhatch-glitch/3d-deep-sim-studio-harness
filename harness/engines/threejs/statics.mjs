/**
 * harness/engines/threejs/statics.mjs — what the text of a Three.js game says, with nothing started: it parses, its rules are pure, only
 * modules that are on are used, only packages the studio knows are loaded, every text is there, every file somebody made has an origin.
 *   problems block; warnings are said
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { files, madeButKept, MODULES, MODULES_FILE, modulesOf, readText, RULES, templateOf, TUNING } from './layout.mjs';
import { importsOf, loose, outsideNames, parse, syntaxErrors, waits, words } from './source.mjs';

const CODE = ['.ts', '.tsx', '.js', '.mjs'];
const SIM = 'src/sim';
/** Outside names the rules may use. A new browser gets new names every year, so what is allowed is listed, not what is forbidden. */
const PLAIN = new Set([
  'Math',
  'JSON',
  'Object',
  'Array',
  'Number',
  'String',
  'Boolean',
  'Map',
  'Set',
  'Error',
  'RangeError',
  'TypeError',
  'Infinity',
  'NaN',
  'undefined',
  'Int8Array',
  'Uint8Array',
  'Int16Array',
  'Uint16Array',
  'Int32Array',
  'Uint32Array',
  'Float64Array',
  'isFinite',
  'isNaN',
]);
/** Exact in every browser. The rest of Math differs in the last digit: src/sim/math.ts has curves that do not. */
const EXACT = new Set(['abs', 'ceil', 'floor', 'round', 'trunc', 'sign', 'min', 'max', 'sqrt', 'imul', 'clz32', 'fround', 'PI', 'E']);

export function syntax(dir, { files: some = null } = {}) {
  const list = (some || files(dir, CODE)).filter((f) => CODE.some((x) => f.endsWith(x)));
  const problems = list.flatMap((f) =>
    syntaxErrors(parse(f, readText(dir, f)))
      .slice(0, 3)
      .map((x) => ({ file: f, ...x })),
  );
  return { problems, warnings: [], judgedBy: 'typescript' };
}

function impureName(name) {
  if (name.startsWith('Math.')) {
    const f = name.slice(5);
    return EXACT.has(f)
      ? ''
      : f === 'random'
        ? 'Math.random is not seeded: src/sim/rng.ts'
        : `${name} differs between browsers: src/sim/math.ts`;
  }
  return PLAIN.has(name) ? '' : `${name} is not of the rules' world (no page, no clock, no network, nothing outside src/sim)`;
}
/** The rules know nothing but themselves: { ok, files, problems }. */
export function purity(dir, at = SIM) {
  const list = files(dir, CODE).filter((f) => f.startsWith(`${at}/`));
  const problems = [];
  for (const f of list) {
    const tree = parse(f, readText(dir, f));
    const say = (line, what) => problems.push(`${f}:${line} ${what}`);
    for (const i of importsOf(tree)) {
      const to = i.from.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(f), i.from)) : '';
      if (i.late || !to.startsWith(`${at}/`))
        say(i.line, `imports ${i.from || 'something named while it runs'}: the rules import only from ${at}`);
    }
    for (const line of loose(tree))
      say(line, 'a variable outside the state: no saved game would hold it; put it in the state, or make it const');
    for (const n of outsideNames(tree)) if (impureName(n.name)) say(n.line, impureName(n.name));
    for (const w of words(tree, (x) => /^(?:constructor|prototype|__proto__)$/.test(x))) say(w.line, `${w.name}: a way round these checks`);
    for (const line of waits(tree)) say(line, 'waits (async): a tick is finished when it returns');
  }
  if (!list.includes(RULES)) problems.push(`${RULES} is missing: the rules of the game`);
  return { ok: !problems.length, files: list, problems: [...new Set(problems)] };
}

const fileOfModule = (f) => /^src\/kit\/(\w+)\.ts$/.exec(f)?.[1];
/** modules.json, and that game code gets every module from the kit and never by itself. */
export function moduleProblems(dir) {
  const set = modulesOf(dir);
  if (!set) return [`${MODULES_FILE} is missing or is not JSON`];
  const known = Object.keys(MODULES);
  const out = [
    ...known.filter((m) => typeof set[m]?.on !== 'boolean').map((m) => `${MODULES_FILE}: "${m}" needs "on": true or false`),
    ...Object.keys(set)
      .filter((m) => !known.includes(m))
      .map((m) => `${MODULES_FILE}: there is no module "${m}" (${known.join(', ')})`),
    ...known
      .filter((m) => set[m]?.on === false && !String(set[m].why || '').trim())
      .map((m) => `${MODULES_FILE}: "${m}" is off and says no "why" (npm run engine -- modules ${m} off --why "…")`),
  ];
  const libraries = Object.values(MODULES)
    .map((m) => m.library)
    .filter(Boolean);
  for (const f of files(dir, CODE).filter((x) => x.startsWith('src/') && !x.startsWith('src/kit/'))) {
    for (const i of importsOf(parse(f, readText(dir, f))).filter((x) => !x.types)) {
      const to = i.from.startsWith('.') ? path.posix.normalize(path.posix.join(path.posix.dirname(f), i.from)) : '';
      const library = libraries.find((l) => i.from === l || i.from.startsWith(`${l}/`));
      const module = Object.hasOwn(MODULES, fileOfModule(to) || '') ? fileOfModule(to) : '';
      // quality.ts, stream.ts and bvh.ts export plain functions as well; still the kit is the one door, so "off" is always whole.
      if (!library && !module) continue;
      const part = module || Object.keys(MODULES).find((m) => MODULES[m].library === library);
      out.push(`${f}:${i.line} loads ${i.from} itself: take it from the kit (kit.${part}), which is empty when the module is off`);
    }
  }
  return out;
}

/** Packages: the template's own, at its versions, and what the owner allowed (engines.threejs.packages in studio/game.json). */
export function packageProblems(dir, { allowed = {} } = {}) {
  const own = readJson(path.join(dir, 'package.json'), null);
  if (!own) return ['package.json is missing or is not JSON'];
  const base = readJson(path.join(templateOf(), 'package.json'), {});
  const known = { ...base.dependencies, ...base.devDependencies, ...allowed };
  const out = Object.entries({ ...own.dependencies, ...own.devDependencies, ...own.optionalDependencies })
    .filter(([name, v]) => known[name] !== v)
    .map(([name, v]) =>
      known[name]
        ? `package.json: ${name} is ${v}, and the studio uses ${known[name]}`
        : `package.json: ${name} is not a package of the studio: the owner adds it to engines.threejs.packages in studio/game.json`,
    );
  const lock = readJson(path.join(dir, 'package-lock.json'), null);
  if (!lock?.packages) return [...out, 'package-lock.json is missing: npm install --package-lock-only'];
  for (const [at, p] of Object.entries(lock.packages)) {
    if (!at || p.link) continue;
    if (!/^https:\/\/registry\.npmjs\.org\//.test(p.resolved || '') || !p.integrity)
      out.push(`package-lock.json: ${at} does not come from registry.npmjs.org with a checksum`);
  }
  for (const [name, v] of Object.entries({ ...own.dependencies, ...own.devDependencies }))
    if (lock.packages[`node_modules/${name}`]?.version !== v)
      out.push(`package-lock.json has another ${name} than package.json (${v}): npm install --package-lock-only`);
  return out;
}

/** Every language has the texts of the first one, and every key the code names is there. */
export function textProblems(dir) {
  const tables = files(dir, ['.json'])
    .filter((f) => /^src\/text\/[\w-]+\.json$/.test(f))
    .map((f) => [f, readJson(path.join(dir, f), null)]);
  const [, first] = tables.find(([f]) => f.endsWith('/en.json')) || [];
  if (!first) return ['src/text/en.json is missing: every word on the screen, by key'];
  const out = tables.filter(([, t]) => !t).map(([f]) => `${f} is not JSON`);
  for (const [f, t] of tables.filter(([f2, t2]) => t2 && !f2.endsWith('/en.json'))) {
    const missing = Object.keys(first).filter((k) => !String(t[k] || '').trim());
    if (missing.length) out.push(`${f} lacks ${missing.length} text(s): ${missing.slice(0, 5).join(', ')}`);
  }
  const made = new Set(['title']);
  for (const f of files(dir, ['.ts']).filter((x) => x.startsWith('src/')))
    for (const [, key] of readText(dir, f).matchAll(/\b(?:t|say)\(\s*'([a-z][\w.]*)'/g))
      if (!first[key] && !made.has(key)) out.push(`${f} says "${key}", which src/text/en.json does not have`);
  return [...new Set(out)];
}

const MADE = /\.(?:glb|gltf|bin|png|jpe?g|webp|avif|ktx2|hdr|exr|mp3|ogg|wav|m4a|opus|woff2?|ttf|otf)$/i;
const SHAPE = '{ "<file or folder/*>": { "from": "…", "licence": "…" } }';
const ORIGINS = 'public/ORIGINS.json';
const BIG_MB = 12;
/** Pictures, models, sounds and fonts: each one says where it comes from and under which licence. */
export function originProblems(dir) {
  const list = files(dir, ['']).filter((f) => MADE.test(f) && !f.startsWith('tests/'));
  if (!list.length) return { problems: [], warnings: [] };
  const told = readJson(path.join(dir, ORIGINS), {}) || {};
  const of = (f) => told[f] || Object.entries(told).find(([k]) => k.endsWith('/*') && f.startsWith(k.slice(0, -1)))?.[1];
  const bare = list.filter((f) => !of(f)?.from || !of(f)?.licence);
  const mb = (f) => fs.statSync(path.join(dir, f)).size / 1048576;
  return {
    problems: bare.length ? [`${bare.length} file(s) without an origin (${bare.slice(0, 4).join(', ')}): ${ORIGINS} says ${SHAPE}`] : [],
    warnings: list.filter((f) => mb(f) > BIG_MB).map((f) => `${f} is ${Math.round(mb(f))} MB: a phone waits for it`),
  };
}

const RAW = /^(?:innerHTML|outerHTML|insertAdjacentHTML|eval)$/;
/** Text that becomes code or page, which a save or a name from outside could reach. */
const unsafe = (dir) =>
  files(dir, CODE)
    .filter((f) => f.startsWith('src/'))
    .flatMap((f) =>
      words(parse(f, readText(dir, f)), (w) => RAW.test(w)).map(
        (x) => `${f}:${x.line} ${x.name}: put text in with textContent (src/kit/ui.ts el), so nothing from outside runs`,
      ),
    );

/** Every check of the text: { ok, problems, warnings, notes }. */
export function stage(dir, { allowed } = {}) {
  const origin = originProblems(dir);
  const kept = madeButKept(dir);
  const set = modulesOf(dir) || {};
  const off = Object.keys(MODULES).filter((m) => set[m]?.on === false);
  const problems = [
    ...syntax(dir).problems.map((x) => `${x.file}:${x.line} ${x.what}`),
    ...purity(dir).problems,
    ...moduleProblems(dir),
    ...packageProblems(dir, { allowed }),
    ...textProblems(dir),
    ...unsafe(dir),
    ...origin.problems,
    ...(readJson(path.join(dir, TUNING), null) ? [] : [`${TUNING} is missing or is not JSON: the numbers of the rules`]),
    ...(kept.length ? [`git keeps files that are made by a build or an install (${kept.join(', ')}): git rm --cached`] : []),
  ];
  return {
    ok: !problems.length,
    problems,
    warnings: origin.warnings,
    notes: [
      `modules on: ${Object.keys(MODULES)
        .filter((m) => !off.includes(m))
        .join(', ')}${off.length ? `; off: ${off.map((m) => `${m} (${set[m].why || 'no reason'})`).join(', ')}` : ''}`,
    ],
  };
}
