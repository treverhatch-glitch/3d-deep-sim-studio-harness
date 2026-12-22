#!/usr/bin/env node
/**
 * qa/verify-v4-11-l10n-ui.mjs — the language rules on made-up projects: texts written in the code, string tables, the
 * characters the fonts have (fonts are built here, byte by byte), widths with a translation 1.4 times as long, and the
 * same through the real lane check. "structure" ids read C# as text only: the screen shapes and the gamepad need an editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import l10n from '../harness/config-schemas/l10n.mjs';
import { readFont } from '../harness/pipelines/unity-validation/adapters/unity-fonts.mjs';
import { l10nRules, readTables, writtenTexts } from '../harness/pipelines/unity-validation/adapters/unity-l10n.mjs';
import { checker, laneKit } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v411-'));
const { ok, end } = checker();
const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16BE(x & 0xFFFF, i * 2)); return b; };
const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32BE(x >>> 0, i * 4)); return b; };

/** A font with one glyph for each character of `widths` ({ char: advance of 1000 }). wide: a format 12 map, else format 4. */
function makeFont(widths, { wide = false } = {}) {
  const chars = Object.entries(widths).map(([ch, w]) => [ch.codePointAt(0), w]).sort((a, b) => a[0] - b[0]);
  const n = chars.length + 1;
  const four = () => {
    const codes = [...chars.map(([c]) => c), 0xFFFF];
    const body = [u16(...codes), u16(0), u16(...codes), u16(...codes.map((c, i) => (c === 0xFFFF ? 1 : i + 1 - c))), u16(...codes.map(() => 0))];
    return Buffer.concat([u16(4, 16 + codes.length * 8, 0, codes.length * 2, 0, 0, 0), ...body]);
  };
  const twelve = () => Buffer.concat([u16(12, 0), u32(16 + chars.length * 12, 0, chars.length), ...chars.map(([c], i) => u32(c, c, i + 1))]);
  const head = Buffer.alloc(54);
  head.writeUInt16BE(1000, 18);
  const hhea = Buffer.alloc(36);
  hhea.writeUInt16BE(n, 34);
  const tables = { cmap: Buffer.concat([u16(0, 1, 3, wide ? 10 : 1), u32(12), wide ? twelve() : four()]), head, hhea,
    hmtx: Buffer.concat([u16(500, 0), ...chars.map(([, w]) => u16(w, 0))]) };
  let at = 12 + 16 * Object.keys(tables).length;
  const rows = Object.entries(tables).map(([k, b]) => { const row = Buffer.concat([Buffer.from(k), u32(0, at, b.length)]); at += b.length; return row; });
  return Buffer.concat([u32(0x00010000), u16(rows.length, 0, 0, 0), ...rows, ...Object.values(tables)]);
}
const each = (text, w) => Object.fromEntries([...text].map((ch) => [ch, w]));
const LATIN = makeFont(each('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz{}0123456789', 500));
const THAI = makeFont({ ...each('ซื้อ', 600), ['\u0E37']: 0, ['\u0E49']: 0 });
const KANJI = makeFont({ ...each('買う', 1000), '𠮷': 1000 }, { wide: true });

let n = 0;
function project(files) {
  n += 1;
  const dir = path.join(T, `p${n}`);
  for (const [f, x] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), typeof x === 'string' || Buffer.isBuffer(x) ? x : JSON.stringify(x));
  }
  return dir;
}
const L = (l) => `Assets/Localization/${l}.json`;
const game = (...locales) => ({ l10n: { locales } });
const judge = (files, g) => l10nRules(project(files), g);
const refused = (r, re) => r.problems.some((p) => re.test(p));
const META = 'fileFormatVersion: 2\nguid: ';
/** The same files as a Windows checkout has them: each text with CRLF line ends, font bytes untouched. */
const windows = (files) => Object.fromEntries(Object.entries(files).map(([f, x]) => [f, typeof x === 'string' ? x.replace(/\r?\n/g, '\r\n') : x]));

function fonts() {
  const [a, b] = [readFont(THAI), readFont(KANJI)];
  const both = readFont((() => { // a collection: the second face's table offsets are moved behind the first
    const move = (font, by) => { const f = Buffer.from(font); for (let i = 0; i < f.readUInt16BE(4); i += 1) f.writeUInt32BE(f.readUInt32BE(20 + i * 16) + by, 20 + i * 16); return f; };
    return Buffer.concat([Buffer.from('ttcf'), u32(0x00010000, 2, 20, 20 + THAI.length), move(THAI, 20), move(KANJI, 20 + THAI.length)]);
  })());
  const thrown = (() => { try { readFont(Buffer.from('not a font at all')); return ''; } catch (err) { return err.message; } })();
  ok('V411-01: a font\'s characters and widths are read from its bytes: both map formats, a plane 2 character, a collection; other bytes are refused',
    a.has(0x0E0B) && !a.has(0x41) && a.width('ซื้อ') === 1.2 && b.has('𠮷'.codePointAt(0)) && !b.has(0x0E0B) && a.width('A') === null
    && both.faces === 2 && both.has(0x0E0B) && both.has('買'.codePointAt(0)) && /not a TrueType/.test(thrown), { w: a.width('ซื้อ'), faces: both.faces, thrown });
}

function code() {
  const found = writtenTexts('a.text = "Buy now"; b.text = $"Gold {n}"; c.SetText("Go"); d.text = string.Format("HP {0}", x);\nGUI.Label(r, "Hi there");\n'
    + 'e.text = Loc.Get("ui.buy"); // e.text = "a note";\n f.text = $"{n}/{m}"; if (g.text == "Same") {} h.text = n.ToString("N0"); var i = "not shown";');
  ok('V411-02: a text a player reads is found where it is written; a table\'s key, a format, a comment and a comparison are not one',
    found.join('|') === 'Buy now|Gold {}|Go|HP {0}|Hi there', found);
  const cs = { 'Assets/Game/Hud.cs': 'class H { void A() { t.text = "Buy now"; } }', 'Assets/Editor/E.cs': 'class E { void A() { t.text = "Editor only"; } }' };
  const one = judge(cs, {});
  const many = judge({ ...cs, [L('en')]: { buy: 'Buy' }, 'Assets/F.ttf': LATIN }, game('en'));
  ok('V411-03: it is a warning until the game names its languages, then a problem; editor code is not shipped',
    !one.problems.length && one.warnings.length === 1 && refused(many, /Hud\.cs: the text "Buy now" is written in the code/) && !/Editor only/.test(many.problems.join()), { one, many });
}

function tables() {
  const base = { 'Assets/F.ttf': LATIN, 'Assets/T.ttf': THAI };
  const good = judge({ ...base, [L('en')]: { hud: { buy: 'Buy {0}' } }, [L('th')]: { hud: { buy: 'ซื้อ{0}' } } }, game('en', 'th'));
  ok('V411-04: two languages with the same texts and fonts that have their characters pass', !good.problems.length, good);
  const gaps = judge({ ...base, [L('en')]: { a: 'Buy', b: 'Go {0}', c: 'Go' }, [L('th')]: { a: '', b: 'ซื้อ' } }, game('en', 'th', 'ja'));
  ok('V411-05: an empty text, a missing text, a lost placeholder and a language without a table are refused', refused(gaps, /th\.json: no text for "a"/)
    && refused(gaps, /no text for "c"/) && refused(gaps, /"b" has the placeholders \{\}, and en has \{0\}/) && refused(gaps, /ja is in l10n\.locales and has no string table/), gaps);
  const asset = (code, text) => `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!114 &11400000\nMonoBehaviour:\n  m_Name: UI_${code}\n  m_LocaleId:\n    m_Code: ${code}\n`
    + `  m_SharedData: {fileID: 11400000, guid: ${'e'.repeat(32)}, type: 2}\n  m_Metadata:\n    m_Items: []\n  m_TableData:\n  - m_Id: 7\n    m_Localized: ${text}\n    m_Metadata:\n      m_Items: []\n`;
  const dir = project({ 'Assets/UI_en.asset': asset('en', 'Buy a thing\n      now'), 'Assets/UI_th.asset': asset('th', '"\\u0E0B\\u0E37\\u0E49\\u0E2D"'), ...base });
  const { tables: t } = readTables(dir);
  const key = `${'e'.repeat(8)}:7`;
  ok('V411-06: Unity\'s own string tables are read too, with escaped characters and a wrapped line', t.get('en').texts.get(key) === 'Buy a thing now'
    && t.get('th').texts.get(key) === 'ซื้อ' && !l10nRules(dir, game('en', 'th')).problems.length, [...t.values()].map((x) => [...x.texts]));
  const lf = { 'Assets/UI_en.asset': asset('en', '"Buy a thing\n      now"'), 'Assets/UI_th.asset': asset('th', '"\\u0E0B\\u0E37\n      \\u0E49\\u0E2D"'), ...base };
  const [unix, win] = [lf, windows(lf)].map((files) => {
    const at = project(files);
    return { texts: [...readTables(at).tables].map(([l, x]) => [l, [...x.texts]]), ...l10nRules(at, game('en', 'th')) };
  });
  ok('V411-14: a string table saved with CRLF line ends, its quoted text wrapped over two lines, has its text, the same as with LF',
    win.texts[0][1][0][1] === 'Buy a thing now' && JSON.stringify(win) === JSON.stringify(unix) && !win.problems.length, { unix, win });
}

function glyphs() {
  const text = { [L('en')]: { a: 'Buy' }, [L('th')]: { a: 'ซื้อ' }, [L('ja')]: { a: '買う' } };
  const g = game('en', 'th', 'ja');
  const none = judge({ ...text }, g);
  const part = judge({ ...text, 'Assets/F.ttf': LATIN, 'Assets/T.ttf': THAI }, g);
  const all = judge({ ...text, 'Assets/F.ttf': LATIN, 'Assets/T.ttf': THAI, 'Assets/K.otf': KANJI }, g);
  ok('V411-07: Thai and Japanese texts whose characters no shipped font has are refused, by character; with the fonts they pass',
    none.problems.length === 2 && part.problems.length === 1 && refused(part, /ja\.json: no font under Assets\/ has 2 character\(s\) of ja: う 買/) && !all.problems.length, { none, part, all });
  const id = (c) => c.repeat(32);
  const tmp = (mode, { source = '', back = [], baked = '' } = {}) => `%YAML 1.1\n--- !u!114 &11400000\nMonoBehaviour:\n  m_Name: F\n  m_AtlasPopulationMode: ${mode}\n`
    + `  m_SourceFontFile: ${source ? `{fileID: 12800000, guid: ${source}, type: 3}` : '{fileID: 0}'}\n  m_CharacterTable:\n${[...baked].map((ch) => `  - m_ElementType: 1\n    m_Unicode: ${ch.codePointAt(0)}\n`).join('')}`
    + `  m_FallbackFontAssetTable:${back.length ? `\n${back.map((b) => `  - {fileID: 11400000, guid: ${b}, type: 2}\n`).join('')}` : ' []\n'}`;
  const settings = `%YAML 1.1\n--- !u!114 &11400000\nMonoBehaviour:\n  m_defaultFontAsset: {fileID: 11400000, guid: ${id('1')}, type: 2}\n  m_fallbackFontAssets: []\n`;
  const kit = (back) => ({ ...text, 'Assets/T.ttf': THAI, 'Assets/T.ttf.meta': META + id('4'), 'Assets/K.otf': KANJI, 'Assets/K.otf.meta': META + id('5'),
    'Assets/TMP Settings.asset': settings, 'Assets/Main.asset': tmp(0, { baked: 'Buy', back }), 'Assets/Main.asset.meta': META + id('1'),
    'Assets/Thai.asset': tmp(1, { source: id('4'), back: [id('3')] }), 'Assets/Thai.asset.meta': META + id('2'),
    'Assets/Kanji.asset': tmp(1, { source: id('5') }), 'Assets/Kanji.asset.meta': META + id('3') });
  const loose = judge(kit([]), g);
  const linked = judge(kit([id('2')]), g);
  const gone = judge(kit([id('9')]), g);
  ok('V411-08: with TextMeshPro only the default font and its fallback chain count: fonts that are shipped and not linked are refused',
    loose.problems.length === 2 && refused(loose, /fallback fonts do not have 3|fallback fonts do not have/) && !linked.problems.length
    && !gone.problems.length && /could not be read here/.test(gone.warnings.join()), { loose, linked, gone });
  const listed = { ...kit([]), 'Assets/TMP Settings.asset': settings.replace('m_fallbackFontAssets: []', `m_fallbackFontAssets:\n  - {fileID: 11400000, guid: ${id('2')}, type: 2}`) };
  const [unix, win] = [judge(listed, g), judge(windows(listed), g)];
  ok('V411-15: a font asset saved with CRLF line ends has the fallback fonts its multi-line m_fallbackFontAssets list names, the same as with LF',
    !win.problems.length && JSON.stringify(win) === JSON.stringify(unix), { unix, win });
}

function widths() {
  const files = (width, more = {}) => ({ 'Assets/F.ttf': LATIN, 'Assets/T.ttf': THAI, [L('en')]: { buy: 'BuyNow' }, [L('th')]: { buy: 'ซื้อซื้อ' },
    'Assets/Localization/layout.json': { buy: { size: 20, width, ...more } } });
  const g = game('en', 'th');
  // en: 6 x 0.5 em x 20 px = 60; 1.4 times as long 84. th: 4 x 0.6 x 20 = 48, its marks have no width.
  const [fits, tight, over, lines] = [judge(files(84), g), judge(files(83), g), judge(files(47), g), judge(files(42, { lines: 2 }), g)];
  ok('V411-09: a text is measured by its glyphs: it and a translation 1.4 times as long fit the place, also over two lines', !fits.problems.length && !lines.problems.length
    && tight.problems.length === 1 && refused(tight, /1\.4 times as long does not fit the 83/) && refused(over, /48 px wide in th, and its place holds 47/), { tight, over, lines });
  const free = judge({ 'Assets/F.ttf': LATIN, [L('en')]: { buy: 'Buy' } }, game('en'));
  ok('V411-10: a text with no known place is said to be not measured, not passed in silence', !free.problems.length && /the width of 1 text\(s\) is not measured/.test(free.warnings.join()), free);
}

function lanes() {
  const lane = laneKit(path.join(T, 'lane'), { base: { 'Assets/F.ttf': LATIN, 'Assets/F.ttf.meta': `${META}${'7'.repeat(32)}\n` } });
  const folder = { 'Assets/Localization.meta': `${META}${'8'.repeat(32)}\nfolderAsset: yes\n` };
  const table = (l, o, c) => ({ [L(l)]: JSON.stringify(o), [`${L(l)}.meta`]: `${META}${c.repeat(32)}\n` });
  const files = { ...folder, ...table('en', { buy: 'Buy' }, 'a'), ...table('th', { buy: 'ซื้อ' }, 'b') };
  const bad = lane(files, game('en', 'th'));
  const font = { 'Assets/T.ttf': THAI, 'Assets/T.ttf.meta': `${META}${'6'.repeat(32)}\n` };
  const good = lane({ ...files, ...font }, game('en', 'th'));
  ok('V411-11: the engine train\'s lane check hands back a lane whose Thai has no font; with the font it passes, and the older texts in the template\'s code do not block it',
    bad.ok === false && /th\.json: no font under Assets\//.test(bad.why) && !/GameDriver/.test(bad.why) && good.ok === true, { bad, good });
}

function rest() {
  const bad = l10n.validate({ l10n: { locales: ['english!'], pseudo: 9, x: 1 } });
  ok('V411-12: the settings are checked', bad.length === 3 && l10n.validate({ l10n: { locales: ['en', 'en'] } }).length === 1 && !l10n.validate({ l10n: { locales: ['en', 'zh-Hans'] } }).length, bad);
  const cs = fs.readFileSync(path.join(ROOT, 'engine/_unity/Assets/Tests/PlayMode/UiAspectAndInputTests.cs'), 'utf8');
  ok('V411-13-structure: UiAspectAndInputTests.cs has the three screen shapes, the safe area, 1.4 times the text and the gamepad (text only: not compiled)',
    ['(1920, 1080), (1280, 800), (2560, 1080)', 'Longer = 1.4f', 'FindSelectableOnDown', 'pad.buttonSouth', 'leaves the safe area'].every((x) => cs.includes(x)));
}

try { fonts(); code(); tables(); glyphs(); widths(); lanes(); rest(); } catch (err) { ok('V411-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
end('V4-11');
