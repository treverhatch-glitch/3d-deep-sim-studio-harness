/** qa/stage-faults/asset.mjs — one planted fault for each stage of the asset pipeline (runAssetPipeline). */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { stampAsset } from '../../harness/asset-catalog.mjs';
import { runAssetPipeline } from '../../harness/pipelines/asset/core.mjs';
import { encodePng } from '../../harness/png.mjs';
import { png } from '../pipeline-probes/asset.mjs';

const WALL = 'assets/tex/wall.png';
const ART = 'Assets/Art/Props/crate/crate.png';
const LOCK = 'style-lock-abc123';
const FRAME = 'studio/look/frame.png';
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
/** A ledger row that says all a shipped file needs said; `more` changes it. */
const rowOf = (file, bytes, more = {}) => ({ id: 'A-1', file, use: 'game', licence: 'own work', source: 'made here',
  sha256: sha(bytes), intake: { status: 'passed', rules: [] }, ...more });

export function faults({ tmp }) {
  let n = 0;
  const studio = (files) => {
    const root = path.join(tmp, `s${n += 1}`);
    const write = (rel, body) => {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), Buffer.isBuffer(body) ? body : JSON.stringify(body));
    };
    for (const [rel, body] of Object.entries(files)) write(rel, body);
    return { root, write };
  };
  const rows = async (root, file) => (await runAssetPipeline({ root, files: [file], roundTrip: false, checkOnly: true })).pipeline.stages;

  /** The rows of one changed texture: its bytes, its ledger row, game.json and any other files. */
  const texture = ({ bytes = png(128, 64), row = {}, game = {}, files = {} } = {}) => {
    const { root } = studio({ 'studio/game.json': game, [WALL]: bytes,
      'studio/assets/manifest.json': { assets: [rowOf(WALL, bytes, row)] }, ...files });
    return rows(root, WALL);
  };

  /** The rows of a change to a stamped art file of the engine project; edit: it changes after its stamp. */
  const art = (edit) => {
    const bytes = png(64, 64);
    const file = `engine/g/${ART}`;
    const { root, write } = studio({ 'studio/game.json': {}, 'assets/own/crate.png': bytes,
      'studio/assets/manifest.json': { assets: [rowOf('assets/own/crate.png', bytes)] } });
    fs.mkdirSync(path.join(root, 'engine/g/Assets'), { recursive: true });
    const stamp = stampAsset(root, 'assets/own/crate.png', { id: 'crate', lane: 'art-vfx', assetClass: 'standard-prop' });
    if (!stamp.ok) throw new Error(`the crate was not stamped: ${stamp.why}`);
    if (edit) write(file, png(32, 32));
    return rows(root, file);
  };

  const locked = (frames) => texture({ game: { visual: { lookRubricId: LOCK, styleLock: { frames: [{ file: FRAME }] } } },
    files: { 'assets/tex/wall.asset.json': { styleLock: LOCK }, ...frames } });
  const sized = (maxTexturePx) => texture({
    files: { 'assets/tex/wall.asset.json': { assetClass: 'standard-prop', budget: { maxTexturePx } } } });
  const styled = (hex) => texture({ bytes: encodePng({ width: 8, height: 8, rgba: new Uint8Array(256)
    .map((_, i) => (i % 4 === 3 ? 255 : 0)) }),
    game: { visual: { styleDna: 'enforce' } }, files: { 'studio/style-dna.json': { schema: 1, palette: [{ token: 'main', hex }] } } });

  return [
    { stage: 'style-lock', what: 'a locked frame that is gone', says: /a frame of the style lock is gone/,
      bad: () => locked({}), good: () => locked({ [FRAME]: png(8, 8) }) },
    { stage: 'intake', what: 'a recorded texture whose header cannot be read any more', says: /texture-header/,
      bad: () => texture({ bytes: Buffer.from('not a picture') }), good: () => texture() },
    { stage: 'class-budgets', what: 'a texture over what its class may weigh', says: /over the 64 .*maxTexturePx/,
      bad: () => sized(64), good: () => sized(256) },
    { stage: 'style', what: 'a picture that is off the style palette', says: /colours are near the style palette/,
      bad: () => styled('#ff00ff'), good: () => styled('#000000') },
    { stage: 'gate', what: 'a licence that never ships', says: /licence "CC BY-NC 4.0" is blocked/,
      bad: () => texture({ row: { licence: 'CC BY-NC 4.0' } }), good: () => texture() },
    { stage: 'evidence', what: 'a file that does not say where it came from', says: /no source/,
      bad: () => texture({ row: { source: '' } }), good: () => texture() },
    { stage: 'catalog', what: 'a stamped art file that changed after its stamp', says: /changed after it was stamped/,
      bad: () => art(true), good: () => art(false) },
  ];
}
