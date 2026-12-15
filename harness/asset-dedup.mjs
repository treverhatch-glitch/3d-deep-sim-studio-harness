/**
 * harness/asset-dedup.mjs — the asset pipeline's second step (0 LLM): a NEW path whose bytes already exist at another
 * path that still exists is rejected, and the message names that canonical path. Files are hashed (SHA-256) by streaming
 * 1 MB chunks, never loaded whole. The index .studio/asset-hashes.json maps hash -> { path, size, mtimeMs }; a file whose
 * size and mtime are unchanged is not read again. A moved file (old path gone) updates the index. The index is written
 * atomically, and only when the check passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const CHUNK = 1024 * 1024;
// The asset gate's model and image extensions plus audio. Listed here, not imported: the gate's CLI awaits at top
// level and loads this module through the pipeline, so importing the gate back would never settle.
export const BINARY_EXTS = ['.glb', '.gltf', '.fbx', '.obj', '.blend', '.dae', '.usd', '.usdz',
  '.png', '.jpg', '.jpeg', '.webp', '.tga', '.ktx2', '.exr', '.hdr', '.wav', '.ogg', '.mp3', '.flac', '.opus', '.aif', '.aiff'];
const BINARY_EXT = new Set(BINARY_EXTS);
export const isBinaryAsset = (rel) => BINARY_EXT.has(path.extname(rel).toLowerCase());

/** SHA-256 of a file read through a descriptor in 1 MB chunks. */
export function hashFile(abs) {
  const h = crypto.createHash('sha256');
  const buf = Buffer.allocUnsafe(CHUNK);
  const fd = fs.openSync(abs, 'r');
  try {
    for (;;) {
      const n = fs.readSync(fd, buf, 0, CHUNK, null);
      if (n <= 0) break;
      h.update(buf.subarray(0, n));
    }
  } finally { fs.closeSync(fd); }
  return h.digest('hex');
}

function loadIndex(indexPath) {
  try {
    const j = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}

function saveIndex(indexPath, index) {
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  const tmp = `${indexPath}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(index, null, 1));
  fs.renameSync(tmp, indexPath);
}

/** The allowlist patterns that compile; a bad one is reported through `note` and ignored. */
function allowMatchers(allowlist, note) {
  const out = [];
  for (const p of allowlist || []) {
    try { out.push(new RegExp(p)); } catch (e) { note(`asset dedup allowlist pattern ${JSON.stringify(p)} ignored: ${e.message}`); }
  }
  return out;
}

/**
 * Checks added/changed files against the index. Returns { ok, dups: [{ file, duplicateOf, sha256 }], index }.
 * `deps.hashFile` replaces the hasher (tests count reads); `note` gets messages for stderr.
 */
export function checkAssetDedup({ addedFiles = [], root, indexPath, allowlist = [], deps = {}, note = () => {} } = {}) {
  const hash = deps.hashFile || hashFile;
  const file = indexPath || path.join(root, '.studio', 'asset-hashes.json');
  const index = loadIndex(file);
  const allowed = allowMatchers(allowlist, note);
  const byPath = new Map(Object.entries(index).map(([h, e]) => [e?.path, h]));
  const dups = [];
  for (const rel of [...new Set(addedFiles)].filter(isBinaryAsset)) {
    const abs = path.join(root, rel);
    let st;
    try { st = fs.statSync(abs); } catch { continue; }
    if (!st.isFile()) continue;
    const known = byPath.get(rel);
    const e = known ? index[known] : null;
    const h = e && e.size === st.size && e.mtimeMs === st.mtimeMs ? known : hash(abs);
    const other = index[h];
    const otherLives = other && other.path !== rel && fs.existsSync(path.join(root, other.path));
    if (otherLives && !allowed.some((re) => re.test(rel))) {
      dups.push({ file: rel, duplicateOf: other.path, sha256: h });
      continue;
    }
    if (otherLives) continue;
    if (known && known !== h) delete index[known];
    index[h] = { path: rel, size: st.size, mtimeMs: st.mtimeMs };
    byPath.set(rel, h);
  }
  if (dups.length) return { ok: false, dups, index };
  try { saveIndex(file, index); } catch (e) { note(`asset dedup: index not saved: ${e.message}`); }
  return { ok: true, dups, index };
}
