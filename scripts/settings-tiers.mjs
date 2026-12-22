/**
 * scripts/settings-tiers.mjs — the tiers of every STUDIO_* name (3.50 a): panel, hatch, tuning or internal, read from
 * scripts/settings-tiers.json. Used by scripts/settings-map.mjs (the ratchets, the docs) and scripts/settings.mjs (the panel).
 * A panel row is a name, a family (ending in _, covering every name it starts) or STUDIO_<ROLE>_X (every role's X, the
 * roles of docs/settings-runtime.json's family for X). Lookup: an exact entry, then a <ROLE> row, then the longest
 * panel family; with anyFamily (names a .env sets) any tier's family too.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TIERS_FILE = 'scripts/settings-tiers.json';
export const RUNTIME_FILE = 'docs/settings-runtime.json';

/** scripts/settings-tiers.json, or null when it is missing or broken. */
export function readTiers(root = ROOT) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, TIERS_FILE), 'utf8'));
    return j && Array.isArray(j.panel) ? j : null;
  } catch { return null; }
}

/** 2.79 (g): names the harness passes INTO a command's environment: [{ name, note }]. Not settings. */
export const passedNames = (tiers) => (Array.isArray(tiers?.passedToCommands)
  ? tiers.passedToCommands.map((p) => ({ name: String(p.name), note: String(p.note || '') })) : []);

/** docs/settings-runtime.json: { families, testOwned } (names built at run time, names only a test owns). */
export function readRuntime(root = ROOT) {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(root, RUNTIME_FILE), 'utf8'));
    return { families: Array.isArray(j.families) ? j.families : [], testOwned: Array.isArray(j.testOwned) ? j.testOwned : [] };
  } catch { return { families: [], testOwned: [] }; }
}

/** The panel's rows in order: [{ group, name, default, line }]. */
export function panelRows(tiers) {
  return (tiers?.panel || []).flatMap((g) => Object.entries(g.rows || {}).map(([name, v]) => ({
    group: g.group, name, default: String(v?.[0] ?? '-'), line: String(v?.[1] ?? '') })));
}

/** A <ROLE> row's pattern (the run-time family it stands for), or null. */
function roleRe(key, rt) {
  if (!key.includes('<ROLE>')) return null;
  const f = rt.families.find((x) => {
    try { return new RegExp(x.pattern).test(key.replace('<ROLE>', 'BUILDER')); } catch { return false; }
  });
  return f ? new RegExp(f.pattern) : null;
}

/** Every name the tiers file lists outside the panel (hatch, tuning, internal). */
export const listedNames = (tiers) => [...Object.keys(tiers.hatch || {}), ...(tiers.tuning || []), ...(tiers.internal || [])];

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

/**
 * The tier ratchet for a map's rows and the names no production code reads (`unread`, from unreadNames):
 * { ok, untiered, panel: n, panelMax, panelUnread, maxNames, names, stale, twice, missing }.
 */
export function checkTiers(root, rows, unread) {
  const tiers = readTiers(root);
  if (!tiers) {
    return { ok: false, missing: true, untiered: [], panel: 0, panelMax: 0, panelUnread: [], maxNames: 0, names: rows.length,
      stale: [], twice: [] };
  }
  const ix = tierIndex(tiers, root);
  const names = new Set(rows.map((r) => r.name));
  const notRead = new Set(unread.map((u) => u.name));
  const untiered = rows.filter((r) => !ix.tierOf(r.name)).map((r) => r.name);
  const panel = panelRows(tiers);
  const panelUnread = panel.filter((r) => (r.name.includes('<ROLE>')
    ? !ix.roles.find((x) => x.name === r.name)?.re : !names.has(r.name) || notRead.has(r.name))).map((r) => r.name);
  const stale = listedNames(tiers).filter((n) => !names.has(n));
  const panelMax = Number(tiers.panelMax) || 0;
  const maxNames = Number(tiers.maxNames) || 0;
  const ok = !untiered.length && panel.length <= panelMax && !panelUnread.length && rows.length <= maxNames && !stale.length
    && !ix.twice.length;
  return { ok, untiered, panel: panel.length, panelMax, panelUnread, maxNames, names: rows.length, stale, twice: ix.twice };
}

/** The lines `--check` prints for a failing tier check (t = checkTiers' result). */
export function tierLines(t) {
  const out = [];
  if (t?.missing) out.push(`[settings] FAIL no ${TIERS_FILE} (or it is not valid JSON): every STUDIO_* name needs a tier there.`);
  if (t?.untiered?.length) {
    for (const n of t.untiered.slice(0, 8)) {
      out.push(`[settings] FAIL ${n} has no tier: give ${n} a tier in ${TIERS_FILE}; the panel holds ${t.panel} of ${t.panelMax}`);
    }
    if (t.untiered.length > 8) out.push(`[settings] … and ${t.untiered.length - 8} more untiered name(s)`);
  }
  if (t && t.panel > t.panelMax) {
    out.push(`[settings] FAIL the panel holds ${t.panel} rows, over panelMax ${t.panelMax} in ${TIERS_FILE}: move a row to another tier.`);
  }
  for (const n of t?.panelUnread || []) {
    out.push(`[settings] FAIL panel row ${n}: no code reads it. Take it off the panel in ${TIERS_FILE}.`);
  }
  if (t && !t.missing && t.names > t.maxNames) {
    out.push(`[settings] FAIL ${t.names} STUDIO_* names, over maxNames ${t.maxNames} in ${TIERS_FILE}: the count may not grow.`
      + ' Fold the new setting into one that exists, or remove one.');
  }
  if (t?.stale?.length) {
    out.push(`[settings] FAIL ${TIERS_FILE} lists ${t.stale.length} name(s) the code no longer has (${t.stale.slice(0, 8).join(', ')}):`
      + ' node scripts/settings-map.mjs --prune drops them.');
  }
  if (t?.twice?.length) out.push(`[settings] FAIL ${TIERS_FILE} gives these names two tiers: ${t.twice.join(', ')}. Keep one.`);
  return out;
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
  const group = (g) => `    { "group": ${q(g.group)}, "rows": {\n${Object.entries(g.rows)
    .map(([n, v]) => `      ${q(n)}: ${q(v)}`).join(',\n')}\n    } }`;
  const panel = doc.panel.map(group).join(',\n');
  const hatch = wrap(Object.entries(doc.hatch).map(([n, v]) => `${q(n)}: ${q(v)}`), '    ');
  return `{
  "note": ${q(doc.note)},
  "panelMax": ${q(doc.panelMax)},
  "maxNames": ${q(doc.maxNames)},
  "needs": ${q(doc.needs || {})},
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

/** --prune: lower maxNames to the count of names and drop tier entries the code lost. Returns { was, now, gone: [names] }. */
export function pruneTiers(root, names) {
  const tiers = readTiers(root);
  if (!tiers) return null;
  const was = tiers.maxNames;
  const gone = listedNames(tiers).filter((n) => !names.has(n));
  for (const n of gone) { delete tiers.hatch[n]; if (tiers.needs) delete tiers.needs[n]; }
  tiers.tuning = tiers.tuning.filter((n) => names.has(n));
  tiers.internal = tiers.internal.filter((n) => names.has(n));
  tiers.maxNames = Math.min(was, names.size);
  fs.writeFileSync(path.join(root, TIERS_FILE), formatTiers(tiers));
  return { was, now: tiers.maxNames, gone };
}

/** docs/SETTINGS.md: the panel only, by group (extra: the text added at the end, e.g. the presets block). */
export function renderPanel(tiers, names = 0, extra = '') {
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
  return lines.join('\n') + extra;
}
