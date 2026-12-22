/**
 * scripts/unity-statics.mjs: finds mutable statics in a Unity project's play-time C# and whether a SubsystemRegistration
 * method resets each (scripts/ut1-baseline.mjs auditStaticResets). A line reader, not a compiler: one declaration a line.
 */
import fs from 'node:fs';
import path from 'node:path';

const MODS = 'public|private|protected|internal|static|volatile|new|unsafe|event|readonly|const|extern|partial|async';
const DECL = new RegExp(`^\\s*(?:\\[[^\\]]*\\]\\s*)*((?:(?:${MODS})\\s+)+)(.*)$`);
const RESET = /\[\s*RuntimeInitializeOnLoadMethod\s*\(\s*(?:loadType\s*:\s*)?RuntimeInitializeLoadType\.SubsystemRegistration\s*\)\s*\]/g;
const COLLECTION = /(?:List|Dictionary|HashSet|Queue|Stack|StringBuilder|Sorted\w+|Concurrent\w+|LinkedList)\b|\[\s*\]/;
const MUTATES = 'Add|AddRange|TryAdd|Remove|RemoveAt|RemoveAll|Clear|Enqueue|Dequeue|Push|Pop|Insert|Append|UnionWith|AddFirst|AddLast';

/** The project's play-time .cs files, absolute. */
function sources(projectDir) {
  const out = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (/^\.|~$/.test(d.name)) continue;
      const p = path.join(dir, d.name);
      if (d.isDirectory()) { if (!/^(Editor|EditMode)$/.test(d.name)) walk(p); } else if (d.name.endsWith('.cs')) out.push(p);
    }
  };
  for (const top of ['Assets', 'Packages']) if (fs.existsSync(path.join(projectDir, top))) walk(path.join(projectDir, top));
  return out;
}

/** The text with comments and string contents blanked, line numbers kept. */
function code(text) {
  return text.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*|@"(?:[^"]|"")*"|\$?"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])+'/g,
    (m) => (/^[@$"]/.test(m) ? '""' : m[0] === "'" ? '0' : '') + m.replace(/[^\n]/g, ''));
}

/** The body after `from`: to the ';' of an arrow method, else the matching brace. */
function bodyAt(text, from) {
  const open = text.indexOf('{', from);
  const arrow = text.indexOf('=>', from);
  if (arrow >= 0 && (open < 0 || arrow < open)) return text.slice(arrow + 2, text.indexOf(';', arrow) + 1);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}' && (depth -= 1) === 0) return text.slice(open, i + 1);
  }
  return text.slice(open);
}

/** The name of the type a position is in: the last class, struct or record declared before it. */
const typeAt = (text, at) => [...text.slice(0, at).matchAll(/\b(?:class|struct|record)\s+(\w+)/g)].at(-1)?.[1] || '?';

/** The names a static member line declares when they can change: [{ name, readonly }]. */
function mutableNames(mods, rest) {
  if (!/\bstatic\b/.test(mods) || /\b(const|extern)\b/.test(mods)) return [];
  if (/^(class|struct|record|interface|enum|delegate|implicit|explicit)\b/.test(rest)) return [];
  const head = rest.split(/=(?!>)|;|\{|=>/)[0];
  const after = rest.slice(head.length);
  if (/\w\s*\(/.test(head) || /\boperator\b/.test(head) || after.startsWith('=>')) return [];
  if (after.startsWith('{') && !/\bset\b/.test(after)) return [];
  if (!after && !/\bevent\b/.test(mods)) return []; // a property or method whose body is on the next lines
  const readonly = /\breadonly\b/.test(mods);
  if (readonly && !COLLECTION.test(head)) return [];
  const flat = rest.split(';')[0].replace(/<[^=]*>/g, '').replace(/\([^)]*\)/g, '');
  const names = /\bevent\b/.test(mods) || after.startsWith('{') ? [head] : flat.split(',').map((x) => x.split('=')[0]);
  return names.map((x) => x.trim().match(/(\w+)$/)?.[1]).filter(Boolean).map((name) => ({ name, readonly }));
}

/** The reset methods' bodies with their type, each followed one call deep into static methods of the project. */
function resetBodies(units) {
  const out = [];
  for (const u of units) {
    for (const m of u.text.matchAll(RESET)) {
      const type = typeAt(u.text, m.index);
      const body = bodyAt(u.text, m.index + m[0].length);
      out.push({ type, body });
      for (const c of body.matchAll(/(?:\b(\w+)\.)?\b(\w+)\s*\(/g)) {
        const owner = c[1] || type;
        for (const v of units) {
          for (const d of v.text.matchAll(new RegExp(`\\bstatic\\s+[\\w<>\\[\\]]+\\s+${c[2]}\\s*\\(`, 'g'))) {
            if (typeAt(v.text, d.index) === owner) out.push({ type: owner, body: bodyAt(v.text, d.index) });
          }
        }
      }
    }
  }
  return out;
}

/** { files, statics: [{ file, line, type, name, reset }] } of a Unity project. */
export function scanStatics(projectDir) {
  const units = sources(projectDir).map((f) => {
    const raw = fs.readFileSync(f, 'utf8');
    const file = path.relative(projectDir, f).split(path.sep).join('/');
    return { file, raw: raw.split(/\r?\n/), text: code(raw.replace(/\r\n/g, '\n')) };
  });
  const resets = resetBodies(units);
  const all = units.map((u) => u.text).join('\n');
  const statics = [];
  for (const u of units) {
    let at = 0;
    for (const [i, line] of u.text.split('\n').entries()) {
      const m = line.match(DECL);
      const type = m ? typeAt(u.text, at) : '';
      at += line.length + 1;
      if (!m || /\/\/\s*static-ok:\s*\S/.test(u.raw[i])) continue;
      for (const { name, readonly } of mutableNames(m[1], m[2])) {
        if (readonly && !new RegExp(`\\b${name}\\s*(?:\\.(?:${MUTATES})\\s*\\(|\\[[^\\]]*\\]\\s*[-+*/|&]?=(?!=))`).test(all)) continue;
        const set = `\\s*(?:[-+]?=(?!=)|\\.Clear\\s*\\()`;
        const reset = resets.some((r) => new RegExp(r.type === type ? `\\b${name}${set}` : `\\b${type}\\.${name}${set}`).test(r.body));
        statics.push({ file: u.file, line: i + 1, type, name, reset });
      }
    }
  }
  return { files: units.length, statics };
}
