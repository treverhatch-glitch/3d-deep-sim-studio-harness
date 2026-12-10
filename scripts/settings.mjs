#!/usr/bin/env node
/**
 * scripts/settings.mjs — the settings panel (3.50): the few STUDIO_* settings that matter, and what this studio sets.
 *   npm run settings                  the panel by group: each row's value here, its default and one plain line
 *   npm run settings -- set           what this studio's .env sets, with tiers, and the names it sets that no code reads
 *   npm run settings -- find <word>   search every name by name and by its panel line; says each hit's tier
 *   npm run settings -- why <NAME>    one name in full: tier, default, the modules that read it, its docs page and line
 *   npm run settings -- hatches       the off-switches for behaviour that is on by default, oldest first
 *   npm run settings -- preset [<name>]   four named bundles of settings (--apply --by <who> [--yes] writes one)
 *   --json on each; --env <file> reads another .env (default: the main checkout's, as the harness does).
 * Tiers and the panel: scripts/settings-tiers.json (settings-tiers.mjs). Names, defaults and readers: scripts/settings-map.mjs.
 * A value is printed only when short and plain and its name not secret-looking; else "set (hidden)", --json included.
 */
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { settingsMap, unreadNames } from './settings-map.mjs';
import { readTiers, tierIndex, panelRows, readRuntime, TIERS_FILE } from './settings-tiers.mjs';
import { readEnvFile, isSessionIdentity, looksSecret } from '../harness/dotenv.mjs';
import { findSecrets } from '../harness/secrets.mjs';
import { closestSetting, REMOVED_SETTINGS } from '../harness/env-reload.mjs';
import { mainRoot } from '../harness/worktree.mjs';
import { presetCli } from './settings-presets.mjs'; import { needsOf, needsText } from '../harness/watch-gap.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HIDE_NAME = /KEY|TOKEN|SECRET|PASSWORD|WEBHOOK|KEYMAP/;
const PLAIN = /^[A-Za-z0-9._:[\]/-]{1,60}$/;
// A long run of letters and digits mixed is a key, not a model name (those break every few characters with - or .).
const RANDOM_RUN = /(?=[A-Za-z0-9]{24})(?=[A-Za-z0-9]*\d)(?=[A-Za-z0-9]*[A-Za-z])[A-Za-z0-9]{24}/;

/** The value to print for name=value, or null when it stays hidden. */
export function shownValue(name, value) {
  const v = String(value ?? '');
  if (HIDE_NAME.test(name) || looksSecret(name) || !PLAIN.test(v) || RANDOM_RUN.test(v)) return null;
  if (findSecrets(v).length || findSecrets(`${name}=${v}`).length) return null;
  return v;
}
const valueWord = (name, value) => { const s = shownValue(name, value); return s === null ? 'set (hidden)' : `set: ${s}`; };

/** Everything the views need, read once. */
export function load({ root = ROOT, envFile } = {}) {
  const file = envFile || path.join(mainRoot(), '.env');
  const all = readEnvFile(file);
  const env = Object.fromEntries(Object.entries(all).filter(([k]) => /^STUDIO_[A-Z0-9_]+$/.test(k)));
  const tiers = readTiers(root);
  if (!tiers) throw new Error(`no ${TIERS_FILE}: the panel and the tiers live there`);
  const rows = settingsMap(root);
  const byName = new Map(rows.map((r) => [r.name, r]));
  return { root, file, envFound: Object.keys(all).length > 0, env, tiers, ix: tierIndex(tiers, root), rows, byName,
    panel: panelRows(tiers) };
}

/** Is a name a .env sets read by the harness? A scanned name production code reads, or one in a read family. */
function readByCode(ctx, name) {
  if (REMOVED_SETTINGS.includes(name)) return false;
  ctx.unread ||= new Set(unreadNames(ctx.root, ctx.rows).unread.map((u) => u.name));
  if (ctx.byName.has(name)) return !ctx.unread.has(name);
  const inFamily = (f) => { try { return new RegExp(f.pattern).test(name); } catch { return false; } };
  if (readRuntime(ctx.root).families.some(inFamily)) return true;
  return ctx.rows.some((r) => r.name.endsWith('_') && name.startsWith(r.name));
}

/** The env names a panel row covers (a name, a family, or every role's). */
function setUnder(ctx, row) {
  return Object.keys(ctx.env).filter((n) => ctx.ix.tierOf(n, { anyFamily: true })?.row === row.name).sort();
}

export function panelView(ctx) {
  const groups = ctx.tiers.panel.map((g) => ({
    name: g.group,
    rows: ctx.panel.filter((r) => r.group === g.group).map((r) => {
      const names = setUnder(ctx, r);
      if (!names.length) return { name: r.name, set: false, value: 'default', shown: null, default: r.default, line: r.line };
      if (names.length === 1 && names[0] === r.name) {
        const shown = shownValue(r.name, ctx.env[r.name]);
        return { name: r.name, set: true, value: shown === null ? 'set (hidden)' : 'set', shown, default: r.default, line: r.line };
      }
      const parts = names.map((n) => { const s = shownValue(n, ctx.env[n]); return `${n}=${s === null ? '(hidden)' : s}`; });
      return { name: r.name, set: true, value: `set (${names.length})`, shown: parts.join(', '), default: r.default, line: r.line };
    }),
  }));
  return { env: ctx.envFound ? ctx.file : null, panelMax: Number(ctx.tiers.panelMax), names: ctx.rows.length, groups };
}

export function setView(ctx) {
  const rows = Object.keys(ctx.env).sort().map((name) => {
    const t = ctx.ix.tierOf(name, { anyFamily: true });
    const shown = shownValue(name, ctx.env[name]);
    const ignored = isSessionIdentity(name);
    return { name, tier: t?.tier || 'none', row: t?.row
      || null, value: shown === null ? 'set (hidden)' : 'set', shown, ignored, read: ignored || readByCode(ctx, name) };
  });
  const unknown = rows.filter((r) => !r.read).map((r) => ({ name: r.name, closest: closestSetting(r.name,
    ctx.rows.map((x) => x.name).filter((n) => !n.endsWith('_'))) }));
  return { env: ctx.envFound ? ctx.file : null, rows: rows.map(({ read, ...r }) => r), unknown };
}

export function findView(ctx, word) {
  const w = String(word || '').toLowerCase();
  const lines = new Map(ctx.panel.map((r) => [r.name, r]));
  const names = [...new Set([...ctx.rows.map((r) => r.name), ...ctx.panel.map((r) => r.name)])].sort();
  const hits = names.filter((n) => n.toLowerCase().includes(w) || (lines.get(n)?.line || '').toLowerCase().includes(w)).map((n) => {
    const t = ctx.ix.tierOf(n);
    return { name: n, tier: t?.tier || 'none', row: t?.row && t.row !== n ? t.row : null, line: lines.get(n)?.line || null };
  });
  return { word, hits };
}

export function whyView(ctx, name) {
  const r = ctx.byName.get(name);
  const t = ctx.ix.tierOf(name, { anyFamily: true });
  const p = ctx.panel.find((x) => x.name === (t?.row || name));
  if (!r && !p) {
    const c = closestSetting(name, ctx.rows.map((x) => x.name));
    return { name, error: `${name}: no code reads this name${c ? ` (closest: ${c})` : ''}` };
  }
  const files = r?.files || [];
  return {
    name, tier: t?.tier || 'none', row: t?.row || null, group: p?.group || null, line: p?.line || null,
    default: p?.default ?? r?.default ?? null, codeDefaults: r ? [r.default, ...r.otherDefaults].filter((x) => x !== null) : [],
    readers: files.filter((f) => !/^qa\/selftest/.test(f)), tests: files.filter((f) => /^qa\/selftest/.test(f)).length,
    doc: r?.doc || null, since: t?.tier === 'hatch' ? ctx.tiers.hatch[name] ?? null : null,
    here: ctx.env[name] === undefined ? 'default' : valueWord(name, ctx.env[name]),
    needs: needsText(needsOf(mainRoot(), ctx.tiers, name)),
  };
}

const vnum = (v) => String(v || '').split('.').map((x) => Number.parseInt(x, 10) || 0);
const vcmp = (a, b) => { const x = vnum(a); const y = vnum(b); for (let i = 0; i < 3; i += 1) if ((x[i] || 0) !== (y[i]
  || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
export function hatchesView(ctx) {
  const list = Object.entries(ctx.tiers.hatch
    || {}).map(([name, since]) => ({ name, since, here: ctx.env[name] === undefined ? 'default' : valueWord(name, ctx.env[name]) }));
  list.sort((a, b) => (a.since && b.since ? vcmp(a.since, b.since) : a.since ? -1 : b.since ? 1 : 0) || (a.name < b.name ? -1 : 1));
  return { hatches: list };
}

const pad = (s, n) => String(s).padEnd(n);
export function render(view, kind) {
  const out = [];
  if (kind === 'panel') {
    const n = view.groups.reduce((a, g) => a + g.rows.length, 0);
    const from = view.env ? `Values from ${view.env}; * = set here.` : 'No .env: every row is its default.';
    out.push(`Settings panel: ${n} of at most ${view.panelMax} rows, out of ${view.names} names. ${from}`);
    out.push('npm run settings -- set | find <word> | why <NAME> | hatches. A name ending in _ is a family; <ROLE> is any role.', '');
    out.push(`  ${pad('NAME', 33)} ${pad('HERE', 16)} ${pad('DEFAULT', 15)} WHAT IT DOES, AND WHAT HAPPENS WHEN UNSET`);
    for (const g of view.groups) {
      out.push(g.name);
      for (const r of g.rows) {
        const def = r.default.length > 15 ? 'see the line' : r.default;
        const here = r.shown && r.value === 'set' ? r.shown : r.value;
        const extra = r.shown && r.value.startsWith('set (') ? `\n    ${r.shown}` : '';
        out.push(`${r.set ? '*' : ' '} ${pad(r.name, 33)} ${pad(here, 16)} ${pad(def, 15)} ${r.line}${extra}`);
      }
      out.push('');
    }
  } else if (kind === 'set') {
    if (!view.env) out.push('No .env found: this studio sets nothing, every setting is its default.');
    else out.push(`${view.env} sets ${view.rows.length} STUDIO_* name(s):`);
    for (const r of view.rows) {
      const what = r.ignored ? 'ignored here: a session sets it, never the .env' : r.shown ? `set: ${r.shown}` : r.value;
      out.push(`  ${pad(r.name, 40)} ${pad(r.tier, 9)} ${what}`);
    }
    if (view.unknown.length) {
      out.push('', `${view.unknown.length} name(s) here that no code reads (a typo or a leftover): it does nothing.`);
      for (const u of view.unknown) out.push(`  ${u.name} no code reads it${u.closest ? `; did you mean ${u.closest}?` : '; remove it'}`);
    } else if (view.rows.length) out.push('', 'The harness reads every one of them.');
  } else if (kind === 'find') {
    out.push(`${view.hits.length} name(s) match "${view.word}":`);
    for (const h of view.hits) out.push(`  ${pad(h.name, 40)} ${pad(h.tier, 9)} ${h.line || (h.row ? `on the panel as ${h.row}` : '')}`);
  } else if (kind === 'why') {
    if (view.error) return view.error;
    const row = view.row && view.row !== view.name ? ` (panel row ${view.row})` : '';
    out.push(`${view.name}: ${view.tier}${row}${view.group ? `, panel group "${view.group}"` : ''}`);
    if (view.line) out.push(`  ${view.line}`);
    const code = view.codeDefaults.length ? ` (the code: ${view.codeDefaults.join(', ')})` : '';
    out.push(`  default: ${view.default ?? 'none the code shows'}${code}`);
    out.push(`  here: ${view.here}`);
    if (view.since) out.push(`  an off-switch since ${view.since}`);
    const tests = view.tests ? `; ${view.tests} self-test file(s)` : '';
    out.push(`  read by: ${view.readers.join(', ') || 'no module (a family or built at run time)'}${tests}`);
    out.push(`  docs: ${view.doc || 'none'}`);
    for (const l of view.needs || []) out.push(l);
  } else {
    out.push(`${view.hatches.length} off-switches for behaviour that is on by default, oldest first`
      + ' (since: the first release its code or docs name; ? when not known):');
    for (const h of view.hatches) out.push(`  ${pad(h.since || '?', 9)} ${pad(h.name, 40)} ${h.here}`);
  }
  return out.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const a = process.argv.slice(2);
  const json = a.includes('--json');
  const ei = a.indexOf('--env');
  const envFile = ei >= 0 ? a[ei + 1] : undefined;
  const words = a.filter((x, i) => !x.startsWith('--') && !(ei >= 0 && i === ei + 1));
  const kind = words[0] || 'panel';
  let ctx;
  try { ctx = load({ envFile }); } catch (e) { console.error(`[settings] ${e.message}`); process.exit(1); }
  let view;
  if (kind === 'panel') view = panelView(ctx);
  else if (kind === 'set') view = setView(ctx);
  else if (kind === 'find' && words[1]) view = findView(ctx, words.slice(1).join(' '));
  else if (kind === 'why' && words[1]) view = whyView(ctx, words[1].toUpperCase());
  else if (kind === 'hatches') view = hatchesView(ctx);
  else if (kind === 'preset') process.exit(presetCli(ctx, words.slice(1), a, shownValue));
  else {
    console.error('Usage: npm run settings [-- set | find <word> | why <NAME> | hatches | preset] [--json] [--env <file>]');
    process.exit(1);
  }
  console.log(json ? JSON.stringify(view) : render(view, kind));
  process.exit(view.error ? 1 : 0);
}
