/**
 * harness/asset-bundle.mjs — what the next round of an asset reads (harness/asset-factory.mjs).
 *   writeBundle   .studio/asset-failures/<name>-try<n>/: geometry-report.json (exact numbers and deltas), spec.json,
 *                 the reference pictures, preview-compare.png (the three previews beside the references)
 *   compareSheet  one contact sheet from PNG files (harness/png.mjs), tiles of 256 px in a row
 *   keepRefs / referencesFor   reference pictures kept outside the repo, under the vault's refs/<id>/
 *   lookText      `npm run asset -- look <name>`: previews, the normaliser's report and the newest bundle
 */
import fs from 'node:fs';
import path from 'node:path';
import { decodePng, encodePng } from './png.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { relPosix } from './helpers.mjs';
import { approvedTargets, refsDirOf as refsDir } from './asset-target.mjs';

export const FAILURES_REL = '.studio/asset-failures';
const TILE = 256;
const VIEWS = ['front', '34', 'top'];

/** One row of 256 px tiles (nearest pixel) from the PNGs that decode; a file that doesn't is skipped. */
export function compareSheet(files, outFile) {
  const imgs = files.map((f) => { try { return decodePng(fs.readFileSync(f)); } catch { return null; } }).filter(Boolean);
  if (!imgs.length) return null;
  const width = TILE * imgs.length;
  const rgba = Buffer.alloc(width * TILE * 4, 255);
  imgs.forEach((im, k) => {
    for (let y = 0; y < TILE; y++) {
      for (let x = 0; x < TILE; x++) {
        const sx = Math.min(im.width - 1, Math.floor((x * im.width) / TILE));
        const sy = Math.min(im.height - 1, Math.floor((y * im.height) / TILE));
        const s = (sy * im.width + sx) * 4;
        const d = (y * width + k * TILE + x) * 4;
        for (let c = 0; c < 4; c++) rgba[d + c] = im.rgba[s + c];
      }
    }
  });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, encodePng({ width, height: TILE, rgba }));
  return outFile;
}

/**
 * The reference pictures for a spec: the hand-kept ones (`make --ref`) and the APPROVED target pictures
 * (harness/asset-target.mjs: a person approved their concept design; a stand-in or a waiting target never counts).
 */
export function referencesFor(spec, root) {
  const dir = refsDir(root, spec?.id || '');
  let kept = [];
  try {
    kept = fs.readdirSync(dir).filter((f) => /\.(png|jpe?g|webp)$/i.test(f)).sort().map((f) => path.join(dir, f));
  } catch { /* none */ }
  return [...kept, ...approvedTargets(root, spec?.id || '')];
}

/** Copy reference pictures into the vault's refs/<id>/ (outside the repo). Returns the kept paths. */
export function keepRefs(root, id, files) {
  const dir = refsDir(root, id);
  const kept = [];
  for (const f of files) {
    const abs = path.resolve(root, f);
    if (!fs.existsSync(abs)) continue;
    fs.mkdirSync(dir, { recursive: true });
    fs.copyFileSync(abs, path.join(dir, path.basename(abs)));
    kept.push(path.join(dir, path.basename(abs)));
  }
  return kept;
}

const stemOf = (abs) => abs.slice(0, -path.extname(abs).length);
export const previewsOf = (modelAbs) => VIEWS.map((v) => `${stemOf(modelAbs)}.preview-${v}.png`).filter((f) => fs.existsSync(f));

/** The numbers: the geometry report, its deltas from the spec, the failures and the normaliser's own report. */
async function numbers(root, { spec, modelAbs, step, failures }) {
  const out = { step, failures };
  if (modelAbs && fs.existsSync(modelAbs) && /\.(glb|gltf)$/i.test(modelAbs)) {
    const { geometryReport } = await import('./asset-shape.mjs');
    try {
      Object.assign(out, geometryReport(fs.readFileSync(modelAbs), path.extname(modelAbs).toLowerCase(), { spec }));
    } catch (err) { out.readError = err.message; }
    const dm = spec?.dimsMeters || {};
    const given = ['width', 'height', 'length'].filter((s) => Number(dm[s]) > 0);
    if (out.dims) out.deltas = Object.fromEntries(given.map((s) => [s, Math.round((out.dims[s] - Number(dm[s])) * 1000) / 1000]));
  }
  const san = modelAbs ? readJson(`${modelAbs.slice(0, -path.extname(modelAbs).length)}.sanitize.json`) : null;
  if (san) out.sanitize = san;
  return out;
}

/** Write the failure bundle for one try; returns its folder (relative to root). */
export async function writeBundle(root, name, { spec, modelAbs = null, step, failures = [] }) {
  const base = path.join(root, FAILURES_REL);
  let n = 1;
  while (fs.existsSync(path.join(base, `${name}-try${n}`))) n++;
  const dir = path.join(base, `${name}-try${n}`);
  fs.mkdirSync(dir, { recursive: true });
  writeJson(path.join(dir, 'geometry-report.json'), await numbers(root, { spec, modelAbs, step, failures }));
  writeJson(path.join(dir, 'spec.json'), spec || {});
  const refs = referencesFor(spec, root);
  for (const r of refs) fs.copyFileSync(r, path.join(dir, `ref-${path.basename(r)}`));
  const sheet = compareSheet([...(modelAbs ? previewsOf(modelAbs) : []), ...refs], path.join(dir, 'preview-compare.png'));
  const empty = encodePng({ width: 1, height: 1, rgba: Buffer.from([0, 0, 0, 255]) });
  if (!sheet) fs.writeFileSync(path.join(dir, 'preview-compare.png'), empty);
  return relPosix(root, dir);
}

/** The newest bundle folder for a name (relative), or null. */
export function latestBundle(root, name) {
  const base = path.join(root, FAILURES_REL);
  let best = null;
  try {
    for (const d of fs.readdirSync(base)) {
      const m = d.match(/^(.+)-try(\d+)$/);
      if (m && m[1] === name && (!best || Number(m[2]) > best.n)) best = { n: Number(m[2]), d };
    }
  } catch { /* none yet */ }
  return best ? `${FAILURES_REL}/${best.d}` : null;
}

/** What `asset look <name>` prints: the model, its previews, the normaliser's report and the newest bundle. */
export function lookText(root, name, modelRel) {
  const L = [`[asset-look] ${name}`];
  const abs = modelRel ? path.join(root, modelRel) : null;
  if (abs && fs.existsSync(abs)) {
    L.push(`model: ${modelRel}`);
    for (const p of previewsOf(abs)) L.push(`preview: ${relPosix(root, p)} (open it and look)`);
    const san = readJson(`${abs.slice(0, -path.extname(abs).length)}.sanitize.json`);
    const keep = { before: san?.before, after: san?.after, lods: san?.lods, collider: san?.collider };
    Object.assign(keep, { notes: san?.notes, failures: san?.failures });
    if (san) L.push(`normaliser report: ${JSON.stringify(keep)}`);
  } else L.push('model: none made yet');
  const b = latestBundle(root, name);
  if (b) {
    const g = readJson(path.join(root, b, 'geometry-report.json')) || {};
    L.push(`newest failure: ${b} (step ${g.step || '?'})`, `  ${b}/geometry-report.json`, `  ${b}/preview-compare.png`);
    for (const f of g.failures || []) L.push(`  - ${f.check ? `${f.check}: ` : ''}${f.why || f}`);
    if (g.deltas) L.push(`  deltas from the spec (m): ${JSON.stringify(g.deltas)}`);
  }
  return L.join('\n');
}
