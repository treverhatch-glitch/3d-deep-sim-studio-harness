/**
 * harness/pipelines/unity-validation/adapters/unity-fonts.mjs — which characters a font file has and how wide each is,
 * read from its tables (cmap, head, hhea, hmtx) for the language rules (unity-l10n.mjs).
 *   readFont(buffer) -> { faces, has(code), width(text) }   a TrueType, OpenType or collection file; throws on any other
 * width is in ems, the sum of the glyphs' advances, or null when a glyph is missing. Kerning and shaping are not in it.
 */

const tag = (b, at) => b.toString('latin1', at, at + 4);

function tablesOf(b, at) {
  const out = {};
  for (let i = 0; i < b.readUInt16BE(at + 4); i += 1) {
    const row = at + 12 + i * 16;
    out[tag(b, row)] = b.readUInt32BE(row + 8);
  }
  return out;
}

/** Format 4: ranges of the first plane, each with a shift or a list of glyphs. */
function segments(b, at) {
  const n = b.readUInt16BE(at + 6) / 2;
  const u16 = (block, i) => b.readUInt16BE(at + 14 + (block > 0 ? 2 : 0) + block * n * 2 + i * 2);
  return (code) => {
    if (code > 0xFFFF) return 0;
    for (let i = 0; i < n; i += 1) {
      if (code > u16(0, i)) continue;
      const start = u16(1, i);
      if (code < start) return 0;
      const shift = u16(2, i);
      const jump = u16(3, i);
      if (!jump) return (code + shift) & 0xFFFF;
      const g = b.readUInt16BE(at + 16 + 6 * n + i * 2 + jump + (code - start) * 2);
      return g ? (g + shift) & 0xFFFF : 0;
    }
    return 0;
  };
}

/** Format 12: groups of any plane, in order. */
function groups(b, at) {
  const n = b.readUInt32BE(at + 12);
  const u32 = (i, k) => b.readUInt32BE(at + 16 + i * 12 + k * 4);
  return (code) => {
    let [lo, hi] = [0, n - 1];
    while (lo <= hi) {
      const i = (lo + hi) >> 1;
      if (code < u32(i, 0)) hi = i - 1;
      else if (code > u32(i, 1)) lo = i + 1;
      else return u32(i, 2) + code - u32(i, 0);
    }
    return 0;
  };
}

/** Format 6: one run of codes. */
const run = (b, at) => (code) => {
  const i = code - b.readUInt16BE(at + 6);
  return i >= 0 && i < b.readUInt16BE(at + 8) ? b.readUInt16BE(at + 10 + i * 2) : 0;
};
const FORMATS = { 4: segments, 6: run, 12: groups };

/** The Unicode maps of one face as one lookup: code -> glyph number, 0 when it has none. */
function glyphLookup(b, cmap) {
  const maps = [];
  for (let i = 0; i < b.readUInt16BE(cmap + 2); i += 1) {
    const row = cmap + 4 + i * 8;
    const [platform, encoding] = [b.readUInt16BE(row), b.readUInt16BE(row + 2)];
    const at = cmap + b.readUInt32BE(row + 4);
    const make = FORMATS[b.readUInt16BE(at)];
    if (make && (platform === 0 || (platform === 3 && (encoding === 1 || encoding === 10)))) maps.push(make(b, at));
  }
  if (!maps.length) throw new Error('it has no Unicode character map');
  return (code) => maps.reduce((g, f) => g || f(code), 0);
}

function readFace(b, at) {
  const t = tablesOf(b, at);
  for (const k of ['cmap', 'head', 'hhea', 'hmtx']) if (t[k] === undefined) throw new Error(`it has no ${k} table`);
  const glyph = glyphLookup(b, t.cmap);
  const em = b.readUInt16BE(t.head + 18);
  const long = b.readUInt16BE(t.hhea + 34);
  const advance = (g) => b.readUInt16BE(t.hmtx + Math.min(g, long - 1) * 4) / em;
  return { glyph, advance };
}

export function readFont(b) {
  const kind = b.length > 12 ? tag(b, 0) : '';
  if (!['\0\x01\0\0', 'OTTO', 'true', 'ttcf'].includes(kind)) throw new Error('it is not a TrueType or OpenType font');
  const starts = kind === 'ttcf' ? Array.from({ length: b.readUInt32BE(8) }, (_, i) => b.readUInt32BE(12 + i * 4)) : [0];
  const faces = starts.map((at) => readFace(b, at));
  const find = (code) => faces.map((f) => ({ f, g: f.glyph(code) })).find((x) => x.g);
  const width = (text) => [...text].reduce((sum, ch) => {
    const hit = sum === null ? null : find(ch.codePointAt(0));
    return hit ? sum + hit.f.advance(hit.g) : null;
  }, 0);
  return { faces: faces.length, has: (code) => Boolean(find(code)), width };
}
