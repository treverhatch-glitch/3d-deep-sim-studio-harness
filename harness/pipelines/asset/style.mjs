/**
 * harness/pipelines/asset/style.mjs — the checks that hold what was made to the style DNA (harness/style-dna.mjs):
 *   styleRules(files, { root })   changed PNG textures and sprites: less than half of the colours near the palette
 *   styleLookRules(dir, dna)      material files and scene lights of an engine project (unity-lookdev.mjs runs it)
 * A finding is a warning, and a failure when studio/game.json visual.styleDna is "enforce".
 * Maps that hold no colour, emission maps and UI atlases are left out by name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { decodePng } from '../../png.mjs';
import { dnaHash, hexOf, nearestToken, paletteReport, readStyleDna, DEFAULT_TOLERANCE, DNA_REL } from '../../style-dna.mjs';
import { assetText, docsOf, flow, numberAt, projectFiles } from '../unity-validation/adapters/unity-docs.mjs';

const MIN_SHARE = 0.5;
const DATA_MAP = new RegExp('[_-](normal|normalmap|nrm|rough|roughness|metal|metallic|metalness|ao|orm|mask|height|data|lut|noise'
  + '|emissive|emission)$', 'i');
const UI_ATLAS = /(^|[_-])atlas$|ui[_-]?atlas/i;
/** The studio's own look-dev folder and scenes: they are not the game's art. */
const OWN_LOOK = /^Assets\/(Game\/LookDev\/|Scenes\/Golden)/;
const LIGHT = 108;
const RENDER_SETTINGS = 104;
/** A directional light over this is in physical units (lux), which keyIntensity does not describe. */
const PHYSICAL = 100;

export const styleEnforced = (game) => game?.visual?.styleDna === 'enforce';

/** True when a picture's name says its pixels are colours to be judged. */
export function isColourPicture(rel) {
  const stem = path.basename(rel, path.extname(rel));
  return path.extname(rel).toLowerCase() === '.png' && !DATA_MAP.test(stem) && !UI_ATLAS.test(stem);
}

const offender = (w) => `${w.hex} (${Math.round(w.share * 100)}%, nearest ${w.nearest} at ${w.distance})`;
const offenders = (worst) => worst.map(offender).join(', ');

/** The stage: { problems: [{ check, file, why, fix }], warn, data }. files: those that ship. */
export function styleRules(files, { root }) {
  const strict = styleEnforced(readJson(path.join(root, 'studio', 'game.json'), null));
  const r = readStyleDna(root);
  const found = [];
  const assets = [];
  const fix = `make it again with the brief of node harness/style-dna.mjs show, or the owner changes ${DNA_REL}`;
  if (!r.ok) found.push(...r.problems.map((why) => ({ file: DNA_REL, why, fix: 'node harness/style-dna.mjs check' })));
  for (const file of r.dna ? files.filter(isColourPicture) : []) {
    let report;
    try { report = paletteReport(decodePng(fs.readFileSync(path.join(root, file))), r.dna); } catch (err) {
      found.push({ file, why: `its colours cannot be read (${err.message})`, fix: 'save it as an 8-bit, non-interlaced PNG' });
      continue;
    }
    if (report.share === null) continue;
    assets.push({ file, share: Math.round(report.share * 1000) / 1000 });
    if (report.share < MIN_SHARE) {
      found.push({ file, fix, why: `only ${Math.round(report.share * 100)}% of its colours are near the style palette;`
        + ` furthest off: ${offenders(report.worst)}` });
    }
  }
  return { problems: strict ? found.map((f) => ({ check: 'style', ...f })) : [],
    warn: strict ? [] : found.map((f) => `${f.file}: ${f.why}`),
    data: { dnaHash: r.dna ? dnaHash(r.dna) : null, assets } };
}

const colourIn = (v) => {
  const c = flow(v);
  const rgb = [c.r, c.g, c.b].map(Number);
  return rgb.every(Number.isFinite) ? hexOf(rgb.map((x) => x * 255)) : '';
};
const plain = (s) => String(s).toLowerCase().replace(/[\s_-]/g, '');

/** What one material file's text says against the palette and the material library. */
function materialLines(rel, text, dna) {
  const out = [];
  const name = (/^\s*m_Name:\s*(.*?)\s*$/m.exec(text) || [])[1] || path.basename(rel, '.mat');
  const figure = (key) => {
    const m = new RegExp(`^\\s*- ${key}:\\s*(\\{[^}]*\\}|\\S+)`, 'm').exec(text);
    return m ? m[1] : null;
  };
  const textured = /- _(BaseMap|MainTex|BaseColorMap):\s*\n\s*m_Texture: \{fileID: [1-9-]/.test(text);
  const base = colourIn(figure('_BaseColor') || figure('_Color') || '');
  // A tint over a picture is not the colour that is seen: the picture has its own check.
  const near = base && !textured ? nearestToken(base, dna) : null;
  if (near && near.distance > DEFAULT_TOLERANCE) {
    out.push(`${rel}: its base colour ${base} is far from every palette token (nearest ${near.token} ${near.hex})`);
  }
  const entry = (dna.materials || []).find((m) => plain(m.id) === plain(name));
  for (const [key, ...props] of [['metallic', '_Metallic'], ['smoothness', '_Smoothness', '_Glossiness']]) {
    const raw = props.map(figure).find((v) => v !== null);
    if (entry?.[key] !== undefined && raw !== undefined && Math.abs(Number(raw) - entry[key]) > 0.1) {
      out.push(`${rel}: ${key} ${Number(raw)}, and the material ${entry.id} has ${entry[key]}`);
    }
  }
  return out;
}

/** The directional lights and the fog of a scene or prefab against the DNA's light. */
function lightLines(rel, text, light) {
  const out = [];
  for (const { cls, body: b } of docsOf(text)) {
    const foggy = cls === RENDER_SETTINGS && numberAt(b, 'm_Fog') === 1;
    if (foggy && light.fog === false) out.push(`${rel}: fog is on, and the style has none`);
    if (cls !== LIGHT || numberAt(b, 'm_Type') !== 1) continue;
    const power = numberAt(b, 'm_Intensity');
    const [lo, hi] = light.keyIntensity || [];
    if (hi !== undefined && power !== null && power <= PHYSICAL && (power < lo - 1e-4 || power > hi + 1e-4)) {
      out.push(`${rel}: a directional light has intensity ${power}, outside ${lo} to ${hi}`);
    }
    const kelvin = numberAt(b, 'm_ColorTemperature');
    if (light.keyKelvin && numberAt(b, 'm_UseColorTemperature') === 1 && kelvin !== null && Math.abs(kelvin - light.keyKelvin) > 500) {
      out.push(`${rel}: a directional light is ${kelvin} K, and the style's key light is ${light.keyKelvin} K`);
    }
  }
  return out;
}

/** The lines of an engine project that go against the DNA. A material that is not text is one of them. */
export function styleLookRules(dir, dna) {
  const out = [];
  for (const rel of projectFiles(dir, ['.mat', '.unity', '.prefab']).filter((f) => !OWN_LOOK.test(f))) {
    const mat = rel.toLowerCase().endsWith('.mat');
    const { text, why } = assetText(dir, rel);
    if (why) { if (mat) out.push(`${rel}: ${why}, so its style cannot be checked`); continue; }
    if (mat) out.push(...materialLines(rel, text, dna));
    else if (dna.light && /^--- !u!(104|108) /m.test(text)) out.push(...lightLines(rel, text, dna.light));
  }
  return out;
}
