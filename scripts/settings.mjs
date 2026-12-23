#!/usr/bin/env node
/**
 * scripts/settings.mjs — `npm run settings`: every STUDIO_* setting there is, what this studio's .env sets, and the studio's pace.
 *   npm run settings                          the list: name, value here, default, what it does
 *   npm run settings -- pace <careful|steady|fast> --by <name>      scope <lite|full> --by <name>
 *   node scripts/settings.mjs --write         writes docs/SETTINGS.md from scripts/settings.json
 *   node scripts/settings.mjs --check         every name the code reads is in settings.json, every name there is read, and the
 *                                             count is under its limit, which only goes down (the gate `docs` runs it)
 * settings.json: "settings" are a person's to set in .env; "internal" are names the harness sets for its own processes.
 * A value is shown only when it is short and plain and its name does not sound secret.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { looksSecret, readEnvFile } from '../harness/dotenv.mjs';
import { flagOf, walkFiles } from '../harness/helpers.mjs';
import { isMain } from '../harness/is-main.mjs';
import { describeMode, setPace, setScope } from '../harness/mode.mjs';
import { findSecrets } from '../harness/secrets.mjs';
import { mainRoot } from '../harness/main-root.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = 'docs/SETTINGS.md';
export const readSettings = (root = ROOT) => JSON.parse(fs.readFileSync(path.join(root, 'scripts', 'settings.json'), 'utf8'));
/** [{ group, name, dflt, about }]; a name with <ROLE> stands for one name a role. */
export const settingRows = (s = readSettings()) =>
  Object.entries(s.settings).flatMap(([group, rows]) =>
    Object.entries(rows).map(([name, [dflt, about]]) => ({ group, name, dflt, about })),
  );

/** The STUDIO_* names in the harness's own code: { name: [files] }. */
export function namesInCode(root = ROOT) {
  const files = ['harness', 'scripts', 'tools', '.claude/hooks'].flatMap((d) =>
    walkFiles(
      path.join(root, d),
      (n) => /\.(mjs|js|sh|cmd|ps1)$/.test(n) || !n.includes('.'),
      (n) => n === 'node_modules',
    ),
  );
  const names = {};
  for (const f of files)
    for (const m of fs
      .readFileSync(f, 'utf8')
      .replace(/^\s*(\*|\/\/|#|\/\*).*$/gm, '')
      .matchAll(/STUDIO_[A-Z0-9_]*[A-Z0-9]_?(?![A-Z0-9_]*\.)/g))
      (names[m[0]] ||= new Set()).add(path.relative(root, f).split(path.sep).join('/'));
  return Object.fromEntries(Object.entries(names).map(([k, v]) => [k, [...v]]));
}
const rx = (name) => new RegExp(`^${name.replace('<ROLE>', '[A-Z_]+').replace(/_$/, '_\\w+')}$`);

export function problems(root = ROOT) {
  const s = readSettings(root);
  const rows = settingRows(s);
  const known = [...rows.map((r) => r.name), ...Object.keys(s.internal)];
  const used = Object.keys(namesInCode(root));
  const out = used
    .filter((n) => !known.some((k) => k === n || rx(k).test(n)))
    .map((n) => `${n} is read by ${namesInCode(root)[n][0]} and is not in scripts/settings.json`);
  out.push(
    ...known
      .filter((k) => !k.includes('<') && !k.endsWith('_') && !used.includes(k))
      .map((k) => `${k} is in scripts/settings.json and nothing reads it`),
  );
  if (rows.length > s.max) out.push(`${rows.length} settings, over the ${s.max} there may be: replace one, or make it a constant`);
  if (fs.readFileSync(path.join(root, DOC), 'utf8') !== page(s))
    out.push(`${DOC} is not what scripts/settings.json says: node scripts/settings.mjs --write`);
  return out;
}

export function page(s = readSettings()) {
  const table = (rows) => rows.map(([n, d, a]) => `| \`${n}\` | ${d} | ${a} |`).join('\n');
  return [
    `# Settings\n\nWritten by \`node scripts/settings.mjs --write\` from \`scripts/settings.json\`. Set a name in the studio's \`.env\`; \`npm run settings\` shows what is set. Settings of the game and its engine are in \`studio/game.json\` (docs/ENGINE.md), budgets in \`studio/budget.json\`.\n`,
    ...Object.entries(s.settings).map(
      ([g, rows]) =>
        `## ${g}\n\n| Name | Default | What it does |\n| --- | --- | --- |\n${table(Object.entries(rows).map(([n, [d, a]]) => [n, d, a]))}\n`,
    ),
    `## Not settings\n\nThe harness sets these for the processes it starts. Setting one by hand breaks what it protects.\n\n| Name | What it tells |\n| --- | --- |\n${Object.entries(
      s.internal,
    )
      .map(([n, a]) => `| \`${n}\` | ${a} |`)
      .join('\n')}\n`,
  ].join('\n');
}

/** The value to show, or "set" when it could be a secret. */
export function shown(name, value) {
  const plain =
    /^[A-Za-z0-9._:[\]/\\, -]{1,60}$/.test(value) &&
    !/(?=[A-Za-z0-9]{24})(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24}/.test(value);
  return looksSecret(name) || !plain || findSecrets(`${name}=${value}`).length ? 'set' : value;
}
function list() {
  const env = readEnvFile(path.join(mainRoot(), '.env'));
  const here = (name) =>
    Object.entries(env)
      .filter(([k, v]) => rx(name).test(k) && v !== '')
      .map(([k, v]) => (k === name ? shown(k, v) : `${k}=${shown(k, v)}`));
  const rows = settingRows();
  const out = [describeMode()];
  for (const g of new Set(rows.map((r) => r.group))) {
    out.push(`\n${g}`);
    for (const r of rows.filter((x) => x.group === g)) {
      const v = here(r.name);
      out.push(`  ${v.length ? '*' : ' '} ${r.name.padEnd(30)} ${v.join(', ') || `(${r.dflt})`}\n      ${r.about}`);
    }
  }
  const strange = Object.keys(env).filter((k) => k.startsWith('STUDIO_') && !rows.some((r) => rx(r.name).test(k)));
  if (strange.length) out.push(`\nNothing reads these any more; take them out of .env: ${strange.join(', ')}`);
  return out.join('\n');
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  const by = flagOf(a)('by');
  if (a[0] === '--write') {
    fs.writeFileSync(path.join(ROOT, DOC), page());
    console.log(`Wrote ${DOC}`);
  } else if (a[0] === '--check') {
    const p = problems();
    for (const x of p) console.error(`[settings] FAIL ${x}`);
    if (!p.length) console.log(`[settings] PASS ${settingRows().length} settings, each read and described`);
    process.exitCode = p.length ? 1 : 0;
  } else if (a[0] === 'pace' || a[0] === 'scope') {
    const r = (a[0] === 'pace' ? setPace : setScope)(a[1], by);
    (r.ok ? console.log : console.error)(r.message);
    process.exitCode = r.ok ? 0 : 1;
  } else console.log(list());
}
