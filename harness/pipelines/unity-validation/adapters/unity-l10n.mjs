/**
 * harness/pipelines/unity-validation/adapters/unity-l10n.mjs — a Unity project's languages, from its text and its fonts:
 *   code     no text a player reads is written in shipped C#: it comes from a string table
 *   tables   every language of l10n.locales has each text of the first one, with the same {placeholders}. A table is
 *            Assets/.../Localization/<language>.json ({ "hud.buy": "Buy" }, nested allowed) or a Unity string table
 *   fonts    the fonts the text can fall back to have every character of every table: what TextMeshPro's settings reach,
 *            else every font shipped under Assets/
 *   widths   Localization/layout.json { "<key>": { size, width, lines, font } } gives a text its place: each language, and
 *            the source text made l10n.pseudo times longer, fits it. Texts without a place are not measured, and that is said
 *   l10nRules(dir, game) -> { problems, warnings }
 * Until a game sets l10n.locales, a text in the code is a warning. The run-time twin is UiAspectAndInputTests.cs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { PSEUDO } from '../../../config-schemas/l10n.mjs';
import { readJson } from '../../../fsafe.mjs';
import { assetText, guidOf, projectFiles } from './unity-docs.mjs';
import { readFont } from './unity-fonts.mjs';

const NOT_SHIPPED = /(^|\/)(Editor|Tests?)\//;
const TABLE = /\/Localization\/([a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*)\.json$/;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const cut = (s, n = 40) => (s.length > n ? `${s.slice(0, n)}...` : s);

// ---------- code ----------

const COMMENT_OR_TEXT = /(\$?@?\$?"(?:[^"\\\n]|\\.)*"|'(?:\\.|[^'\\\n])')|\/\/[^\n]*|\/\*[\s\S]*?\*\//g;
/** Where a value becomes text on the screen: a text property, SetText, immediate-mode labels and buttons. */
const SINK = new RegExp(String.raw`(?:\.(?:text|tooltip)\s*=(?!=)|\.SetText\s*\(|\bnew\s+GUIContent\s*\(`
  + String.raw`|\bGUI(?:Layout)?\s*\.\s*(?:Label|Button|Box|Toggle)\s*\()([^;]*);`, 'g');
const LITERAL = /([\w.]*)(\(|,|^|[^\w(,])\s*(\$?@?\$?)"((?:[^"\\\n]|\\.)*)"/g;
const JOINS = /(?:^|\.)(?:Format|Concat|Join|SetText|GUIContent|Label|Button|Box|Toggle|Append\w*)$/;

/** The texts of one C# file that a player would read: a literal handed to another function is that function's key. */
export function writtenTexts(source) {
  const code = source.replace(COMMENT_OR_TEXT, (all, text) => text || ' ');
  return [...code.matchAll(SINK)].flatMap(([, value]) => [...value.matchAll(LITERAL)]
    .filter(([, callee, before]) => !(before === '(' && callee) || JOINS.test(callee))
    .map(([, , , kind, text]) => (kind.includes('$') ? text.replace(/\{[^{}]*\}/g, '{}') : text))
    .filter((text) => /\p{L}{2}/u.test(text.replace(/\\[nrt]|<[^>]*>/g, ' '))));
}

const codeTexts = (dir) => projectFiles(dir, ['.cs']).filter((f) => !NOT_SHIPPED.test(f))
  .flatMap((f) => writtenTexts(fs.readFileSync(path.join(dir, f), 'utf8'))
    .map((t) => `${f}: the text "${cut(t)}" is written in the code: put it in a string table`));

// ---------- tables ----------

const flat = (o, at = '') => Object.entries(o)
  .flatMap(([k, v]) => (isObj(v) ? flat(v, `${at}${k}.`) : [[`${at}${k}`, typeof v === 'string' ? v : null]]));

/** A YAML scalar as Unity writes it, wrapped lines joined. null: it cannot be read. */
function scalar(raw) {
  const text = raw.replace(/\\\n\s*/g, '').replace(/\n\s*/g, ' ').trim();
  if (text.startsWith('\'')) return text.slice(1, -1).replaceAll('\'\'', '\'');
  if (!text.startsWith('"')) return text;
  const plain = text.replace(/\\x([0-9A-Fa-f]{2})/g, '\\u00$1')
    .replace(/\\U([0-9A-Fa-f]{8})/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/\\ /g, ' ');
  try { return JSON.parse(plain); } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

const ENTRY = /- m_Id: (-?\d+)\r?\n\s+m_Localized:([^\n]*(?:\n(?!\s*(?:m_\w+:|- ))[^\n]*)*)/g;
function unityTable(text) {
  const locale = (/m_LocaleId:\s*\n\s+m_Code:\s*(\S+)/.exec(text) || [])[1];
  if (!locale || !/^ {2}m_TableData:/m.test(text)) return null;
  const set = (/m_SharedData:.*guid:\s*([0-9a-f]{32})/.exec(text) || [])[1] || '';
  return { locale, texts: [...text.matchAll(ENTRY)].map((m) => [`${set.slice(0, 8)}:${m[1]}`, scalar(m[2])]) };
}

/** Every table: Map(language -> { files, texts: Map(key -> text or null) }), with what could not be read. */
export function readTables(dir) {
  const tables = new Map();
  const problems = [];
  const add = (file, locale, texts) => {
    const t = tables.get(locale) || { files: [], texts: new Map() };
    t.files.push(file);
    for (const [k, v] of texts) t.texts.set(k, v);
    tables.set(locale, t);
  };
  for (const f of projectFiles(dir, ['.json'])) {
    const locale = (TABLE.exec(f) || [])[1];
    if (!locale) continue;
    const o = readJson(path.join(dir, f), null);
    if (isObj(o)) add(f, locale, flat(o));
    else problems.push(`${f}: it is not a JSON object of texts`);
  }
  for (const f of projectFiles(dir, ['.asset'])) {
    const t = unityTable(assetText(dir, f).text || '');
    if (t) add(f, t.locale, t.texts);
  }
  return { tables, problems };
}

const holes = (s) => [...s.matchAll(/\{([\w.]+)[^{}]*\}/g)].map((m) => m[1]).sort().join();

function coverage(tables, [source, ...others]) {
  const from = tables.get(source);
  if (!from) return [`l10n: ${source} is the first of l10n.locales and has no string table (Assets/Localization/${source}.json)`];
  const has = (t, k) => typeof t.get(k) === 'string' && t.get(k).trim() !== '';
  const out = [...from.texts.keys()].filter((k) => !has(from.texts, k)).map((k) => `${from.files[0]}: "${k}" has no text`);
  for (const l of others) {
    const t = tables.get(l);
    if (!t) { out.push(`l10n: ${l} is in l10n.locales and has no string table (Assets/Localization/${l}.json)`); continue; }
    for (const [k, text] of from.texts) {
      if (!has(from.texts, k)) continue;
      if (!has(t.texts, k)) out.push(`${t.files[0]}: no text for "${k}", which ${source} has`);
      else if (holes(text) !== holes(t.texts.get(k))) {
        out.push(`${t.files[0]}: "${k}" has the placeholders {${holes(t.texts.get(k))}}, and ${source} has {${holes(text)}}`);
      }
    }
  }
  return out;
}

// ---------- fonts ----------

/** The project's font files, read: Map(path -> font), with a problem for each that cannot be. */
function shippedFonts(dir) {
  const fonts = new Map();
  const problems = [];
  for (const f of projectFiles(dir, ['.ttf', '.otf', '.ttc']).filter((x) => !NOT_SHIPPED.test(x))) {
    try { fonts.set(f, readFont(fs.readFileSync(path.join(dir, f)))); } catch (err) {
      problems.push(`${f}: the font cannot be read: ${err.message}`);
    }
  }
  return { fonts, problems };
}

const guidsIn = (text, field) => {
  const m = new RegExp(`^ {2}${field}:(.*(?:\\n {2}- .*)*)`, 'm').exec(text);
  return m ? [...m[1].matchAll(/guid:\s*([0-9a-f]{32})/g)].map((x) => x[1]) : [];
};

/** One TextMeshPro font asset: does it have a code? A static one has what was baked in; a dynamic one its font file's. */
function fontAsset(text, byGuid, fonts) {
  const mode = Number((/^ {2}m_AtlasPopulationMode:\s*(\d)/m.exec(text) || [])[1]);
  const baked = new Set([...text.matchAll(/^\s+m_Unicode:\s*(\d+)/gm)].map((m) => Number(m[1])));
  if (mode !== 1) return (c) => baked.has(c);
  const guid = guidsIn(text, 'm_SourceFontFile')[0] || (/^ {2}m_SourceFontFileGUID:\s*([0-9a-f]{32})/m.exec(text) || [])[1];
  const font = fonts.get(byGuid.get(guid));
  return font ? (c) => font.has(c) || baked.has(c) : null;
}

/**
 * The fonts a text can be drawn with: { has: [code -> boolean], unread: [text], why }. With a TMP settings asset only what
 * its default font and fallback lists reach counts; without one, every shipped font does.
 */
function fontsInForce(dir, fonts) {
  const assets = projectFiles(dir, ['.asset']);
  const settings = assets.map((f) => assetText(dir, f).text || '').find((t) => /^ {2}m_defaultFontAsset:/m.test(t));
  if (!settings) return { has: [...fonts.values()].map((f) => f.has), unread: [], why: 'no font under Assets/ has' };
  const byGuid = new Map(projectFiles(dir, ['.meta']).map((f) => f.slice(0, -5))
    .filter((f) => /\.(asset|ttf|otf|ttc)$/i.test(f)).map((f) => [guidOf(dir, f), f]));
  const todo = [...guidsIn(settings, 'm_defaultFontAsset'), ...guidsIn(settings, 'm_fallbackFontAssets')];
  const out = { has: [], unread: [], why: 'TextMeshPro\'s default font and its fallback fonts do not have' };
  for (const seen = new Set(); todo.length;) {
    const guid = todo.shift();
    if (seen.has(guid)) continue;
    seen.add(guid);
    const file = byGuid.get(guid);
    const text = file && fs.existsSync(path.join(dir, file)) ? assetText(dir, file).text : null;
    const has = text ? fontAsset(text, byGuid, fonts) : null;
    if (has) out.has.push(has);
    else out.unread.push(file || `the font asset with guid ${guid}`);
    if (text) todo.push(...guidsIn(text, 'm_FallbackFontAssetTable'));
  }
  return out;
}

/** Far-eastern and Thai text needs a font of its own: the engine's built-in one has none of these. */
const NEEDS_FONT = /[\u0E00-\u0E7F\u1100-\u11FF\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\u{20000}-\u{3FFFF}]/u;

function glyphProblems(dir, tables, locales, fonts) {
  const force = fontsInForce(dir, fonts);
  const problems = [];
  const warnings = [];
  for (const l of locales.filter((x) => tables.has(x))) {
    const { files, texts } = tables.get(l);
    const chars = [...new Set([...texts.values()].filter(Boolean).join(''))].filter((ch) => !/[\p{C}\p{Z}]/u.test(ch));
    const missing = chars.filter((ch) => !force.has.some((has) => has(ch.codePointAt(0)))).sort();
    if (!missing.length || (!force.has.length && !force.unread.length && !missing.some((ch) => NEEDS_FONT.test(ch)))) continue;
    const said = `${files[0]}: ${force.why} ${missing.length} character(s) of ${l}: ${missing.slice(0, 8).join(' ')}`;
    if (force.unread.length) warnings.push(`${said}; not judged, because ${force.unread.join(', ')} could not be read here`);
    else problems.push(said);
  }
  return { problems, warnings };
}

// ---------- widths ----------

function widthProblems(dir, tables, locales, fonts, pseudo) {
  const files = projectFiles(dir, ['.json']).filter((f) => /\/Localization\/layout\.json$/.test(f));
  const problems = [];
  const places = {};
  for (const f of files) {
    const o = readJson(path.join(dir, f), null);
    if (isObj(o)) Object.assign(places, o);
    else problems.push(`${f}: it is not a JSON object`);
  }
  const all = [...fonts.values()];
  const ems = (text, font) => fonts.get(font)?.width(text) ?? all.map((x) => x.width(text)).find((w) => w !== null) ?? null;
  const unmeasured = new Set();
  for (const [key, p] of Object.entries(places)) {
    if (!(p?.size > 0 && p?.width > 0)) { problems.push(`${files[0]}: "${key}" needs a size and a width over 0`); continue; }
    const room = p.width * Math.max(1, Math.floor(p.lines) || 1);
    for (const l of locales) {
      const text = tables.get(l)?.texts.get(key);
      if (!text) continue;
      const w = ems(text, p.font);
      if (w === null) { unmeasured.add(key); continue; }
      const px = Math.ceil(w * p.size);
      const at = `${tables.get(l).files[0]}: "${key}" is`;
      if (px > room) problems.push(`${at} ${px} px wide in ${l}, and its place holds ${room}`);
      else if (l === locales[0] && px * pseudo > room) {
        problems.push(`${at} ${px} px wide in ${l}: a translation ${pseudo} times as long does not fit the ${room} of its place`);
      }
    }
  }
  const source = tables.get(locales[0]);
  const free = source ? [...source.texts.keys()].filter((k) => !places[k] || unmeasured.has(k)) : [];
  const warnings = free.length ? [`${source.files[0]}: the width of ${free.length} text(s) is not measured`
    + ` (${free.slice(0, 4).join(', ')}):`
    + ' Localization/layout.json gives no place for them, or no shipped font has their characters'] : [];
  return { problems, warnings };
}

export function l10nRules(dir, game = {}) {
  const locales = Array.isArray(game?.l10n?.locales) ? game.l10n.locales : [];
  const written = codeTexts(dir);
  if (!locales.length) return { problems: [], warnings: written };
  const { tables, problems: unread } = readTables(dir);
  const { fonts, problems: broken } = shippedFonts(dir);
  const glyphs = glyphProblems(dir, tables, locales, fonts);
  const widths = widthProblems(dir, tables, locales, fonts, game.l10n.pseudo ?? PSEUDO);
  return { problems: [...written, ...unread, ...coverage(tables, locales), ...broken, ...glyphs.problems, ...widths.problems],
    warnings: [...glyphs.warnings, ...widths.warnings] };
}
