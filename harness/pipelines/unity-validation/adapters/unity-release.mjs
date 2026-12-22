/**
 * harness/pipelines/unity-validation/adapters/unity-release.mjs — can the project's code be shipped to players? From its
 * text, for every lane, so a door left open is found long before a store build (harness/release-package.mjs):
 *   - no player-settings define of a development or store build is committed: the build script sets SHIP_BUILD itself
 *   - with SHIP_BUILD defined, no shipped file still holds the command-line flag of a dev door (the playthrough bridge)
 *   releaseRules(dir) -> { problems, warnings }      visibleCode(text, defines)   what a compiler sees with these defines
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectFiles } from './unity-docs.mjs';

export const SHIP_DEFINE = 'SHIP_BUILD';
const DEV_DEFINES = Object.freeze(['DEV_CHEATS', 'DEVELOPMENT_BUILD']);
const DOORS = Object.freeze(['-studioBridge']);
const NOT_SHIPPED = /(^|\/)(Editor|Tests?)\//;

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

export function releaseRules(dir) {
  const problems = [];
  const settings = path.join(dir, 'ProjectSettings', 'ProjectSettings.asset');
  const text = fs.existsSync(settings) ? fs.readFileSync(settings, 'utf8') : '';
  const block = (/^ {2}scriptingDefineSymbols:[^\n]*((?:\n {4}[^\n]*)*)/m.exec(text) || [])[1] || '';
  for (const d of [...DEV_DEFINES, SHIP_DEFINE].filter((x) => new RegExp(`\\b${x}\\b`).test(block))) {
    problems.push(`ProjectSettings/ProjectSettings.asset defines ${d} for every build: ${d === SHIP_DEFINE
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
