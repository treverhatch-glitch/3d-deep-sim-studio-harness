/**
 * harness/engines/unity/checks/look-style.mjs — a Unity project's materials and scene lights against the style DNA (harness/style-dna.mjs).
 * lookdev.mjs runs it; pictures are harness/pipelines/asset/style.mjs's.
 */
import path from 'node:path';
import { DEFAULT_TOLERANCE, hexOf, nearestToken } from '../../../style-dna.mjs';
import { assetText, docsOf, flow, numberAt, projectFiles } from './docs.mjs';

/** The studio's own look-dev folder and scenes: they are not the game's art. */
const OWN_LOOK = /^Assets\/(Game\/LookDev\/|Scenes\/Golden)/;
const LIGHT = 108;
const RENDER_SETTINGS = 104;
/** A directional light over this is in physical units (lux), which keyIntensity does not describe. */
const PHYSICAL = 100;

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
