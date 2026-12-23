/**
 * harness/pipelines/asset/style.mjs — the checks that hold what was made to the style DNA (harness/style-dna.mjs):
 *   styleRules(files, { root })   changed PNG textures and sprites: less than half of the colours near the palette
 * A finding is a warning, and a failure when studio/game.json visual.styleDna is "enforce".
 * Maps that hold no colour, emission maps and UI atlases are left out by name.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { decodePng } from '../../png.mjs';
import { dnaHash, hexOf, nearestToken, paletteReport, readStyleDna, DEFAULT_TOLERANCE, DNA_REL } from '../../style-dna.mjs';

const MIN_SHARE = 0.5;
const DATA_MAP = new RegExp('[_-](normal|normalmap|nrm|rough|roughness|metal|metallic|metalness|ao|orm|mask|height|data|lut|noise'
  + '|emissive|emission)$', 'i');
const UI_ATLAS = /(^|[_-])atlas$|ui[_-]?atlas/i;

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
