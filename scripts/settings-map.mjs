#!/usr/bin/env node
/**
 * scripts/settings-map.mjs — every STUDIO_* setting, its tier, and two ratchets. It scans harness/, scripts/ and
 * qa/*.mjs and writes docs/SETTINGS-ALL.md (each name's default, files and first docs/ page) and docs/SETTINGS.md (the
 * panel from scripts/settings-tiers.json). A name ending in `_` is a family.
 *   node scripts/settings-map.mjs                  write both pages
 *   node scripts/settings-map.mjs --check          exit 1 on a name neither in docs/ nor in docs/settings-baseline.json,
 *                                                  with no tier, or a panel or a count of names over its cap
 *   node scripts/settings-map.mjs --prune          lower maxNames to the count, drop tier entries the code lost
 *   node scripts/settings-map.mjs --prune-baseline / --init-baseline   shrink / start the undocumented baseline
 *   --json                                         the map (or the check) as JSON
 * The docs gate runs --check. The baseline and maxNames only shrink. `npm run settings` reads the panel.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mainBranch } from '../harness/worktree.mjs';
import { readTextOrEmpty as read, relPosix as rel, walkFiles } from '../harness/helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NAME = /STUDIO_[A-Z0-9_]+/g;
const CODE = /\.(mjs|cjs|js|ts|tsx|jsx|mts|sh|ps1|cmd|bat|py|gd)$/;
const SKIP = new Set(['node_modules', 'dist', 'build', 'coverage', '.vite', '.git']);
const LIT = String.raw`(-?\d[\d_.]*(?:e\d+)?|'[^'\n]*'|"[^"\n]*"|true|false)`;
const DEFAULT_AFTER = [new RegExp(String.raw`^\s*\)?\s*(?:\?\?|\|\|)\s*${LIT}`), new RegExp(String.raw`^'\s*,\s*${LIT}\s*\)`)];
export const MAP_FILE = 'docs/SETTINGS.md';
export const ALL_FILE = 'docs/SETTINGS-ALL.md';
export const BASELINE_FILE = 'docs/settings-baseline.json';
export const TIERS_FILE = 'scripts/settings-tiers.json';
export const RUNTIME_FILE = 'docs/settings-runtime.json';
export const TIERS = ['panel', 'hatch', 'tuning', 'internal'];

/** 3.50 (a): scripts/settings-tiers.json, or null when it is missing or broken. */
export function readTiers(root = ROOT) {
  try { const j = JSON.parse(fs.readFileSync(path.join(root, TIERS_FILE), 'utf8')); return j
    && Array.isArray(j.panel) ? j : null; } catch { return null; }
}
/** 2.79 (g): names the harness passes INTO a command's environment: [{ name, note }]. Not settings. */
const passedNames = (tiers) => (Array.isArray(tiers?.passedToCommands) ? tiers.passedToCommands.map((p) => ({ name: String(p.name),
  note: String(p.note || '') })) : []);

export const walk = (dir, test, out = []) => walkFiles(dir, test, (n) => SKIP.has(n), out);

/** The code files scanned: harness/, scripts/ (recursive) and qa/*.mjs (top level only). Sorted. */
export function codeFiles(root = ROOT) {
  const files = [];
  for (const d of ['harness', 'scripts']) walk(path.join(root, d), (n) => CODE.test(n) || !n.includes('.'), files); // extensionless: git hooks
  try { for (const n of fs.readdirSync(path.join(root, 'qa'))) if (n.endsWith('.mjs') && fs.statSync(path.join(root, 'qa', n)).isFile()) files.push(path.join(root, 'qa', n)); } catch {}
  return files.map((f) => rel(root, f)).sort();
}

const display = (name) => (name.endsWith('_') ? `${name}*` : name);
const isTest = (f) => /^qa\/selftest/.test(f);

/** Every name in the code: Map name → { files: [], defaults: [] } (defaults from non-test files first). */
export function scanCode(root = ROOT) {
  const names = new Map();
  for (const f of codeFiles(root)) {
    const text = read(path.join(root, f));
    for (const m of text.matchAll(NAME)) {
      const name = m[0];
      if (!names.has(name)) names.set(name, { files: [], defaults: [], testDefaults: [] });
      const e = names.get(name);
      if (!e.files.includes(f)) e.files.push(f);
      const after = text.slice(m.index + name.length, m.index + name.length + 80);
      for (const re of DEFAULT_AFTER) {
        const d = after.match(re)?.[1];
        if (d === undefined || d === "''" || d === '""') continue;
        const list = isTest(f) ? e.testDefaults : e.defaults;
        if (!list.includes(d)) list.push(d);
        break;
      }
    }
  }
  return names;
}

/** Every name mentioned in docs/ (Markdown, recursive, not the map itself): Map name → "docs/X.md:line" (the first). */
export function scanDocs(root = ROOT) {
  const seen = new Map();
  const files = walk(path.join(root, 'docs'), (n) => n.endsWith('.md')).map((f) => rel(root, f)).filter((f) => f !== MAP_FILE
    && f !== ALL_FILE).sort();
  for (const f of files) {
    read(path.join(root, f)).split(/\r?\n/).forEach((line, i) => {
      for (const m of line.matchAll(NAME)) if (!seen.has(m[0])) seen.set(m[0], `${f}:${i + 1}`);
    });
  }
  return seen;
}

/** Where the docs explain a name (a family: any doc name starting with it), or null. */
function docFor(name, docs) {
  if (docs.has(name)) return docs.get(name);
  if (name.endsWith('_')) for (const [k, v] of docs) if (k.startsWith(name)) return v;
  return null;
}

/** The map: [{ name, display, group, default, files, doc }] sorted by name. */
export function settingsMap(root = ROOT) {
  const code = scanCode(root);
  // 2.79 (g): names the harness passes INTO a command's environment are not settings: not counted, not listed with them.
  for (const p of passedNames(readTiers(root))) code.delete(p.name);
  const docs = scanDocs(root);
  const rows = [...code.entries()].map(([name, e]) => {
    const defs = e.defaults.length ? e.defaults : e.testDefaults;
    return { name, display: display(name), group: name.slice(7).split('_')[0] || 'OTHER', default: defs[0] ?? null, otherDefaults: defs.slice(1), files: [...e.files.filter((f) => !isTest(f)), ...e.files.filter(isTest)], doc: docFor(name, docs) };
  }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const counts = new Map();
  for (const r of rows) counts.set(r.group, (counts.get(r.group) || 0) + 1);
  for (const r of rows) if (counts.get(r.group) < 2) r.group = 'OTHER';
  return rows;
}

/** docs/SETTINGS-ALL.md's text for a map. Deterministic (no date), so a rerun with no change writes the same bytes. */
export function renderMap(rows, root = ROOT) {
  const passed = passedNames(readTiers(root));
  const undocumented = rows.filter((r) => !r.doc).length;
  const groups = new Map();
  for (const r of rows) { if (!groups.has(r.group)) groups.set(r.group, []); groups.get(r.group).push(r); }
  const order = [...groups.keys()].filter((g) => g !== 'OTHER').sort();
  if (groups.has('OTHER')) order.push('OTHER');
  const lines = [
    '<!-- Generated by `node scripts/settings-map.mjs` from the code. Do not edit by hand: rerun it. -->',
    '# Settings map, every name (`STUDIO_*`)',
    '',
    'The few settings an operator may need are on the panel: [SETTINGS.md](SETTINGS.md), or `npm run settings`.',
    `Every \`STUDIO_*\` name the harness reads (harness/, scripts/, qa/*.mjs): ${rows.length} names, ${rows.length - undocumented} documented in docs/, ${undocumented} undocumented.`,
    'Each line: the name, its default when the code shows a simple one, the files that use it, and the first docs/ page that explains it.',
    'A name ending in `*` is a family (one setting per suffix). Each name has a tier in `scripts/settings-tiers.json`',
    '(`npm run settings -- why <NAME>`). Undocumented names from before 2.66.0 are frozen in `docs/settings-baseline.json`;',
    'a new undocumented or untiered one fails `node scripts/settings-map.mjs --check` (the docs gate runs it).',
    'To document one: describe it (what it does, its default) on the docs/ page for its area, then rerun this script.',
    '',
  ];
  const line = (r) => {
    const def = r.default === null ? 'no simple default' : `default \`${r.default}\`${r.otherDefaults.length ? ` (also \`${r.otherDefaults.join('`, `')}\`)` : ''}`;
    const where = r.files.slice(0, 3).join(', ') + (r.files.length > 3 ? ` (+${r.files.length - 3} more)` : '');
    let doc = 'undocumented';
    if (r.doc) { const [file, ln] = r.doc.split(':'); doc = `[${file.replace(/^docs\//, '')}:${ln}](${file.replace(/^docs\//, '')})`; }
    return `- \`${r.display}\` · ${def} · ${where} · ${doc}`;
  };
  if (passed.length) {
    lines.push(`## Passed to your commands (${passed.length}; not settings)`, '', 'The harness sets these in the environment of a command it runs for you (a game script, an engine port command). You do not set them, and they are not in the counts.', '');
    for (const p of passed) lines.push(`- \`${p.name}\` · ${p.note}`);
    lines.push('', '## All settings, grouped by first word', '');
  }
  for (const g of order) {
    lines.push(`## ${g === 'OTHER' ? 'Other' : `${g}_*`} (${groups.get(g).length})`, '');
    for (const r of groups.get(g)) lines.push(line(r));
    lines.push('');
  }
  return lines.join('\n');
}

// ---- 3.50 (a): tiers. Every name has one: panel, hatch, tuning or internal (scripts/settings-tiers.json) ----
// A panel row is a name, a family (ending in _, covering every name it starts) or STUDIO_<ROLE>_X (every role's X, the
// roles of docs/settings-runtime.json's family for X). Lookup: an exact entry, then a <ROLE> row, then the longest
// panel family; with anyFamily (names a .env sets) any tier's family too.

/** The panel's rows in order: [{ group, name, default, line }]. */
export function panelRows(tiers) {
  return (tiers?.panel || []).flatMap((g) => Object.entries(g.rows
    || {}).map(([name, v]) => ({ group: g.group, name, default: String(v?.[0] ?? '-'), line: String(v?.[1] ?? '') })));
}

/** A <ROLE> row's pattern (the run-time family it stands for), or null. */
function roleRe(key, rt) {
  if (!key.includes('<ROLE>')) return null;
  const f = rt.families.find((x) => { try { return new RegExp(x.pattern).test(key.replace('<ROLE>', 'BUILDER')); } catch { return false;
    } });
  return f ? new RegExp(f.pattern) : null;
}

/** { tierOf(name, { anyFamily }) → { tier, row } | null, twice: [names in two tiers], roles: [{ name, re }] }. */
export function tierIndex(tiers, root = ROOT) {
  const exact = new Map();
  const twice = [];
  const put = (n, tier) => { if (exact.has(n) && !twice.includes(n)) twice.push(n); exact.set(n, tier); };
  const rows = panelRows(tiers);
  for (const r of rows) if (!r.name.includes('<')) put(r.name, 'panel');
  for (const n of Object.keys(tiers?.hatch || {})) put(n, 'hatch');
  for (const t of ['tuning', 'internal']) for (const n of tiers?.[t] || []) put(n, t);
  const rt = readRuntime(root);
  const roles = rows.filter((r) => r.name.includes('<ROLE>')).map((r) => ({ name: r.name, re: roleRe(r.name, rt) }));
  const fams = [...exact].filter(([n]) => n.endsWith('_')).sort((a, b) => b[0].length - a[0].length);
  const tierOf = (name, { anyFamily = false } = {}) => {
    if (exact.has(name)) return { tier: exact.get(name), row: exact.get(name) === 'panel' ? name : null };
    const role = roles.find((r) => r.re?.test(name));
    if (role) return { tier: 'panel', row: role.name };
    const fam = fams.find(([n, t]) => (anyFamily || t === 'panel') && name.startsWith(n));
    return fam ? { tier: fam[1], row: fam[1] === 'panel' ? fam[0] : null } : null;
  };
  return { tierOf, twice, roles };
}

/** The tier ratchet: { ok, untiered, panel: n, panelMax, panelUnread, maxNames, names, stale, twice, missing }. */
export function checkTiers(root = ROOT, rows = settingsMap(root), unread = unreadNames(root, rows).unread) {
  const tiers = readTiers(root);
  if (!tiers) return { ok: false, missing: true, untiered: [], panel: 0, panelMax: 0, panelUnread: [], maxNames: 0, names: rows.length,
    stale: [], twice: [] };
  const ix = tierIndex(tiers, root);
  const names = new Set(rows.map((r) => r.name));
  const notRead = new Set(unread.map((u) => u.name));
  const untiered = rows.filter((r) => !ix.tierOf(r.name)).map((r) => r.name);
  const panel = panelRows(tiers);
  const panelUnread = panel.filter((r) => (r.name.includes('<ROLE>') ? !ix.roles.find((x) => x.name === r.name)?.re : !names.has(r.name)
    || notRead.has(r.name))).map((r) => r.name);
  const listed = [...Object.keys(tiers.hatch || {}), ...(tiers.tuning || []), ...(tiers.internal || [])];
  const stale = listed.filter((n) => !names.has(n));
  const panelMax = Number(tiers.panelMax) || 0;
  const maxNames = Number(tiers.maxNames) || 0;
  const ok = !untiered.length && panel.length <= panelMax && !panelUnread.length && rows.length <= maxNames && !stale.length
    && !ix.twice.length;
  return { ok, untiered, panel: panel.length, panelMax, panelUnread, maxNames, names: rows.length, stale, twice: ix.twice };
}

/** The tiers file's text: one entry per line for the panel, names wrapped for the other tiers (compact, diff-friendly). */
export function formatTiers(doc) {
  const q = JSON.stringify;
  const wrap = (items, ind) => {
    const out = [];
    let cur = '';
    for (const it of items) { if (cur && cur.length + it.length + 2 > 118) { out.push(cur); cur = ''; } cur += (cur ? ', ' : '') + it; }
    if (cur) out.push(cur);
    return out.map((l) => ind + l).join(',\n');
  };
  const panel = doc.panel.map((g) => `    { "group": ${q(g.group)}, "rows": {\n${Object.entries(g.rows).map(([n, v]) => `      ${q(n)}: ${q(v)}`).join(',\n')}\n    } }`).join(',\n');
  const hatch = wrap(Object.entries(doc.hatch).map(([n, v]) => `${q(n)}: ${q(v)}`), '    ');
  return `{
  "note": ${q(doc.note)},
  "panelMax": ${q(doc.panelMax)},
  "maxNames": ${q(doc.maxNames)},
  "panel": [
${panel}
  ],
  "hatch": {
${hatch}
  },
  "tuning": [
${wrap(doc.tuning.map(q), '    ')}
  ],
  "internal": [
${wrap(doc.internal.map(q), '    ')}
  ],
  "passedToCommands": [
${doc.passedToCommands.map((p) => `    ${q(p)}`).join(',\n')}
  ]
}
`;
}

/** docs/SETTINGS.md: the panel only, by group. */
export function renderPanel(tiers, names = 0) {
  const rows = panelRows(tiers);
  const lines = [
    '<!-- Generated by `node scripts/settings-map.mjs` from scripts/settings-tiers.json. Do not edit by hand: rerun it. -->',
    '# Settings panel (`STUDIO_*`)',
    '',
    `Every one of the ${names} names, with its default, files and docs page: [SETTINGS-ALL.md](SETTINGS-ALL.md).`,
    '',
    `The ${rows.length} settings an operator may need, set in the main checkout's \`.env\`. Everything else keeps its default.`,
    '`npm run settings` shows them with this studio\'s values; `set` lists what the `.env` changes, `find <word>` searches',
    'every name, `why <NAME>` shows one in full, `hatches` lists the off-switches. Each line says what the setting does and',
    'what happens when it is unset. `<ROLE>` is a role in capitals (BUILDER, REVIEWER, PRODUCER...); a name ending in `_` is',
    'a family. A new setting needs a tier in `scripts/settings-tiers.json`; the panel holds at most ' + `${tiers.panelMax} rows.`,
    '',
  ];
  for (const g of tiers.panel) {
    lines.push(`## ${g.group}`, '');
    for (const r of rows.filter((x) => x.group === g.group)) lines.push(`- \`${r.name}\` (default \`${r.default}\`): ${r.line}`);
    lines.push('');
  }
  return lines.join('\n');
}

export function readBaseline(root = ROOT) {
  try { const j = JSON.parse(fs.readFileSync(path.join(root, BASELINE_FILE), 'utf8')); return Array.isArray(j.undocumented) ? j.undocumented.map(String) : []; } catch { return null; }
}

function writeBaseline(root, names) {
  const body = {
    note: 'STUDIO_* names used in the code and undocumented in docs/ when 2.66.0 froze the debt. This list only shrinks: document a name in docs/ and run node scripts/settings-map.mjs --prune-baseline. A new name is documented in the same change instead of being added here.',
    undocumented: [...new Set(names)].sort(),
  };
  fs.writeFileSync(path.join(root, BASELINE_FILE), `${JSON.stringify(body, null, 2)}\n`);
}

// ---- 2.85 (h): a name documented or used in a test must be read by production code ----
// Production = what runs: harness/, scripts/ (not the lists that only name settings), tools/, hub/, the Claude hooks, CI, the
// npm scripts, and qa/*.mjs that are gates (not qa/selftest*). A mention in a comment is not a read. Names built at run time
// (STUDIO_${role}_CMD) are listed as families in docs/settings-runtime.json: a pattern, plus the template that builds them,
// which must still be in production code (an old entry fails when its builder goes). { families, testOwned } there.
const PROD_DIRS = ['harness', 'scripts', 'tools', 'hub', '.claude/hooks', '.github'];
const PROD_FILES = ['package.json', 'setup.cmd'];
const NOT_PROD = new Set([TIERS_FILE]);
const stripComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`\\])\/\/.*$/gm, '$1').replace(/^\s*#.*$/gm, '');

export function prodTexts(root = ROOT) {
  const files = [];
  for (const d of PROD_DIRS) walk(path.join(root, d), (n) => !/\.(png|jpe?g|glb|bin|gif|ico|zip)$/i.test(n), files);
  try { for (const n of fs.readdirSync(path.join(root, 'qa'))) if (n.endsWith('.mjs') && !n.startsWith('selftest')) files.push(path.join(root, 'qa', n)); } catch {}
  for (const f of PROD_FILES) files.push(path.join(root, f));
  return files.map((f) => rel(root, f)).filter((f) => !NOT_PROD.has(f)).sort().map((f) => [f, stripComments(read(path.join(root, f)))]);
}

export function readRuntime(root = ROOT) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, RUNTIME_FILE), 'utf8'));
    return { families: Array.isArray(j.families) ? j.families : [], testOwned: Array.isArray(j.testOwned) ? j.testOwned : [] };
  } catch { return { families: [], testOwned: [] }; }
}

/**
 * { unread: [{ name, where }], staleFamilies: [pattern] }. unread = a name in the map (code and tests) or in docs/ that no
 * production file reads, that no run-time family covers and that is not a test's own fixture name.
 */
export function unreadNames(root = ROOT, rows = settingsMap(root)) {
  const prod = prodTexts(root);
  const rt = readRuntime(root);
  const fams = rt.families.map((f) => ({ ...f, re: new RegExp(f.pattern), built: new RegExp(f.template) }));
  const staleFamilies = fams.filter((f) => !prod.some(([, t]) => f.built.test(t))).map((f) => f.pattern);
  const live = fams.filter((f) => !staleFamilies.includes(f.pattern));
  const owned = new Set(rt.testOwned.map((o) => String(o.name)));
  const places = new Map(rows.map((r) => [r.name, r.files.slice(0, 3).join(', ') || (r.doc || '')]));
  for (const [n, w] of scanDocs(root)) if (!places.has(n)) places.set(n, w);
  const unread = [];
  for (const [name, where] of places) {
    if (name.endsWith('_')) continue; // a prefix, not a setting
    if (prod.some(([, t]) => t.includes(name))) continue;
    if (live.some((f) => f.re.test(name)) || owned.has(name)) continue;
    unread.push({ name, where });
  }
  return { unread: unread.sort((a, b) => (a.name < b.name ? -1 : 1)), staleFamilies };
}

/**
 * The ratchet: { ok, missing: [{ name, files }], prunable: [names], baseline: n|null, stale: bool }. missing = used in
 * the code, not mentioned in docs/, not in the baseline. stale = docs/SETTINGS.md differs from a fresh map (a note).
 */
export function checkSettings(root = ROOT) {
  const rows = settingsMap(root);
  const baseline = readBaseline(root);
  const base = new Set(baseline || []);
  const missing = rows.filter((r) => !r.doc && !base.has(r.name)).map((r) => ({ name: r.display, files: r.files }));
  const used = new Map(rows.map((r) => [r.name, r]));
  const prunable = [...base].filter((n) => !used.has(n) || used.get(n).doc).sort();
  const tiersDoc = readTiers(root);
  const stale = read(path.join(root, ALL_FILE)) !== renderMap(rows, root) || (tiersDoc
    && read(path.join(root, MAP_FILE)) !== renderPanel(tiersDoc, rows.length));
  // The baseline only shrinks: names added to it since the main branch's copy fail the check (a new setting is
  // documented instead of frozen). No main branch or no baseline there (a fresh clone, CI's shallow checkout): skipped.
  const was = baselineAt(root, process.env.STUDIO_SETTINGS_BASE_REF || mainRef());
  const grown = was ? [...base].filter((n) => !was.has(n)).sort() : [];
  const { unread, staleFamilies } = unreadNames(root, rows);
  const tiers = checkTiers(root, rows, unread);
  return { ok: missing.length === 0 && grown.length === 0 && unread.length === 0 && staleFamilies.length === 0
    && tiers.ok, missing, grown, unread, staleFamilies, tiers, prunable, baseline: baseline ? baseline.length : null, names: rows.length,
      stale };
}

const gitOut = (root, args) => { const r = spawnSync('git', args, { windowsHide: true, cwd: root, encoding: 'utf8' }); return r.status === 0 ? String(r.stdout || '') : null; };
/** The main branch to compare the baseline with: the main checkout's branch (a lane copy's main), or null. */
function mainRef() {
  try { return mainBranch() || null; } catch { return null; }
}
/** The baseline's names at a git revision, or null when there is none. */
export function baselineAt(root, ref) {
  if (!ref) return null;
  const t = gitOut(root, ['show', `${ref}:${BASELINE_FILE}`]);
  if (t === null) return null;
  try { const j = JSON.parse(t); const names = Array.isArray(j) ? j : j.undocumented; return Array.isArray(names) ? new Set(names.map(String)) : null; } catch { return null; }
}

/** The lines check-docs (or the CLI) prints for a failing check. */
export function checkLines(c) {
  const out = [];
  if (c.grown?.length) out.push(`[settings] FAIL ${BASELINE_FILE} gained ${c.grown.length} name(s) since the main branch (${c.grown.slice(0, 8).join(', ')}${c.grown.length > 8 ? ', …' : ''}): it only shrinks. Document each in docs/ and take it out of the baseline.`);
  if (c.unread?.length) {
    out.push(`[settings] FAIL ${c.unread.length} STUDIO_* name(s) documented or used in tests that no production code reads (${c.unread.slice(0, 8).map((u) => u.name).join(', ')}${c.unread.length > 8 ? ', …' : ''}):`);
    for (const u of c.unread.slice(0, 20)) out.push(`  ${u.name} (${u.where})`);
    out.push(`[settings] Fix: take the name out of the docs and the tests (a setting nothing reads does nothing), or, if production code builds it at run time, add its family to ${RUNTIME_FILE}`);
  }
  const t = c.tiers;
  if (t?.missing) out.push(`[settings] FAIL no ${TIERS_FILE} (or it is not valid JSON): every STUDIO_* name needs a tier there.`);
  if (t?.untiered?.length) {
    for (const n of t.untiered.slice(0,
      8)) out.push(`[settings] FAIL ${n} has no tier: give ${n} a tier in ${TIERS_FILE}; the panel holds ${t.panel} of ${t.panelMax}`);
    if (t.untiered.length > 8) out.push(`[settings] … and ${t.untiered.length - 8} more untiered name(s)`);
  }
  if (t && t.panel > t.panelMax) out.push(`[settings] FAIL the panel holds ${t.panel} rows, over panelMax ${t.panelMax} in ${TIERS_FILE}: move a row to another tier.`);
  for (const n of t?.panelUnread
    || []) out.push(`[settings] FAIL panel row ${n}: no code reads it. Take it off the panel in ${TIERS_FILE}.`);
  if (t && !t.missing
    && t.names > t.maxNames) out.push(`[settings] FAIL ${t.names} STUDIO_* names, over maxNames ${t.maxNames} in ${TIERS_FILE}: the count may not grow. Fold the new setting into one that exists, or remove one.`);
  if (t?.stale?.length) out.push(`[settings] FAIL ${TIERS_FILE} lists ${t.stale.length} name(s) the code no longer has (${t.stale.slice(0, 8).join(', ')}): node scripts/settings-map.mjs --prune drops them.`);
  if (t?.twice?.length) out.push(`[settings] FAIL ${TIERS_FILE} gives these names two tiers: ${t.twice.join(', ')}. Keep one.`);
  if (c.staleFamilies?.length) out.push(`[settings] FAIL ${RUNTIME_FILE} lists a family whose builder is gone from production code: ${c.staleFamilies.join(', ')}. Remove the entry.`);
  if (!c.missing.length) return out;
  out.push(`[settings] FAIL ${c.missing.length} STUDIO_* setting(s) used in the code but not documented in docs/${c.baseline === null ? ` (no ${BASELINE_FILE})` : ''}:`);
  for (const m of c.missing.slice(0, 20)) out.push(`  ${m.name} (${m.files.slice(0, 3).join(', ')}${m.files.length > 3 ? ', …' : ''})`);
  if (c.missing.length > 20) out.push(`  … and ${c.missing.length - 20} more`);
  out.push('[settings] Fix: describe each on the docs/ page for its area (what it does, its default), then run node scripts/settings-map.mjs to refresh docs/SETTINGS.md');
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2);
  const json = a.includes('--json');
  if (a.includes('--check')) {
    const c = checkSettings();
    if (json) console.log(JSON.stringify(c));
    else if (!c.ok) for (const l of checkLines(c)) console.error(l);
    else console.log(`[settings] PASS ${c.names} STUDIO_* names: each documented in docs/ or frozen in ${BASELINE_FILE}, each read by production code, each with a tier (panel ${c.tiers.panel} of ${c.tiers.panelMax}, maxNames ${c.tiers.maxNames})${c.prunable.length ? `; ${c.prunable.length} baseline name(s) can go (--prune-baseline)` : ''}${c.tiers.maxNames > c.names ? `; maxNames can drop to ${c.names} (--prune)` : ''}${c.stale ? '; note: docs/SETTINGS.md or SETTINGS-ALL.md is out of date (node scripts/settings-map.mjs)' : ''}`);
    process.exit(c.ok ? 0 : 1);
  }
  if (a.includes('--init-baseline')) {
    if (readBaseline() !== null) { console.error(`[settings] ${BASELINE_FILE} exists; it only shrinks (--prune-baseline). Document a new setting instead.`); process.exit(1); }
    const names = settingsMap().filter((r) => !r.doc).map((r) => r.name);
    writeBaseline(ROOT, names);
    console.log(`[settings] wrote ${BASELINE_FILE}: ${names.length} undocumented name(s) frozen`);
    process.exit(0);
  }
  if (a.includes('--prune-baseline')) {
    const base = readBaseline();
    if (base === null) { console.error(`[settings] no ${BASELINE_FILE}`); process.exit(1); }
    const { prunable } = checkSettings();
    writeBaseline(ROOT, base.filter((n) => !prunable.includes(n)));
    console.log(`[settings] ${BASELINE_FILE}: removed ${prunable.length} name(s)${prunable.length ? `: ${prunable.join(', ')}` : ''}`);
    process.exit(0);
  }
  if (a.includes('--prune')) {
    const tiers = readTiers();
    if (!tiers) { console.error(`[settings] no ${TIERS_FILE}`); process.exit(1); }
    const names = new Set(settingsMap().map((r) => r.name));
    const was = tiers.maxNames;
    const gone = [...Object.keys(tiers.hatch || {}), ...(tiers.tuning || []), ...(tiers.internal || [])].filter((n) => !names.has(n));
    for (const n of gone) delete tiers.hatch[n];
    tiers.tuning = tiers.tuning.filter((n) => names.has(n));
    tiers.internal = tiers.internal.filter((n) => names.has(n));
    tiers.maxNames = Math.min(was, names.size);
    fs.writeFileSync(path.join(ROOT, TIERS_FILE), formatTiers(tiers));
    console.log(`[settings] ${TIERS_FILE}: maxNames ${was} -> ${tiers.maxNames}; dropped ${gone.length} name(s) the code no longer has${gone.length ? `: ${gone.join(', ')}` : ''}`);
    process.exit(0);
  }
  const rows = settingsMap();
  if (json) { console.log(JSON.stringify(rows)); process.exit(0); }
  fs.writeFileSync(path.join(ROOT, ALL_FILE), renderMap(rows));
  const tiers = readTiers();
  if (tiers) fs.writeFileSync(path.join(ROOT, MAP_FILE), renderPanel(tiers, rows.length));
  console.log(`[settings] wrote ${ALL_FILE}: ${rows.length} names, ${rows.filter((r) => !r.doc).length} undocumented; ${tiers ? `${MAP_FILE}: the panel, ${panelRows(tiers).length} rows` : `no ${TIERS_FILE}: ${MAP_FILE} not written`}`);
}
