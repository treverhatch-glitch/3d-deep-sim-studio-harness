/**
 * harness/refs.mjs — the reference library: what the game should look or feel like, never shipped in it. A copy of each file is kept
 * in references/ (git ignores it) or STUDIO_REFERENCE_DIR; the list, studio/references/library.json, is committed. A link to a
 * picture, video, sound or model is downloaded; a link to a web page is kept as a link.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';

const INDEX = path.join(REPO_ROOT, 'studio', 'references', 'library.json');
const MEDIA = /^(?:video|image|audio|model)\/|^application\/(?:octet-stream|pdf|zip)/;
const MAX_MB = 300;
export const libraryDir = () => path.resolve(REPO_ROOT, process.env.STUDIO_REFERENCE_DIR || 'references');
export const readRefs = () => readJson(INDEX, []);

/** The file behind a link, or null for a web page. */
async function download(url) {
  const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(120000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const mb = Number(res.headers.get('content-length') || 0) / 1048576;
  if (!MEDIA.test(res.headers.get('content-type') || '')) {
    await res.body?.cancel();
    return null;
  }
  if (mb > MAX_MB) {
    await res.body?.cancel();
    throw new Error(`${Math.round(mb)} MB is over the limit of ${MAX_MB}`);
  }
  return {
    name: decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file').replace(/[^\w.-]+/g, '_'),
    data: Buffer.from(await res.arrayBuffer()),
  };
}

/** { ok, ref, note } or { ok: false, message }. */
export async function addRef({ source, game = '', feature = '', take = '', avoid = '', by = 'game-dev' }) {
  if (!source || !game || !feature)
    return { ok: false, message: 'Give a link or a file, --game "<which game>" and --feature "<what to look at>".' };
  const list = readRefs();
  const id = `R-${String(1 + Math.max(0, ...list.map((r) => Number(r.id.slice(2))))).padStart(3, '0')}`;
  const folder = `${id}-${`${game} ${feature}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 40)
    .replace(/^-|-$/g, '')}`;
  const ref = { id, game, feature, take, avoid, by, addedAt: new Date().toISOString(), folder, files: [] };
  let file = null;
  let note = '';
  if (/^https?:\/\//i.test(source)) {
    ref.url = source;
    try {
      file = await download(source);
      note = file ? '' : 'It is a web page, so the link is kept: add a file of what matters on it too.';
    } catch (e) {
      note = `The link is kept; the download failed (${e.message}).`;
    }
  } else {
    const at = path.resolve(source);
    if (!fs.existsSync(at)) return { ok: false, message: `No file at ${source}` };
    file = { name: path.basename(at), data: fs.readFileSync(at) };
  }
  if (file) {
    fs.mkdirSync(path.join(libraryDir(), folder), { recursive: true });
    fs.writeFileSync(path.join(libraryDir(), folder, file.name), file.data);
    ref.files.push(file.name);
    note = `Kept a copy of ${file.name}.`;
  }
  writeJson(INDEX, [...list, ref]);
  emitEvent({ type: 'ref.added', agent: by, msg: `${id} ${game}: ${feature}` });
  return { ok: true, ref, note };
}
