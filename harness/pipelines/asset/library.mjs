/**
 * harness/pipelines/asset/library.mjs — an asset another game of this owner already has, found by its bytes or its tags, so
 * it is taken over by reference (its SHA-256) and not made again. Reads only: another studio's folder is never written.
 *   sources: studio/game.json assetCatalog.libraries (folders of studios with a studio/asset-library.json), and the vault
 *            (harness/vault.mjs), whose assets are taken with its own command
 *   findShared({ root, sha256, id, tags, lane, assetClass })   { hits, unread }: what matches, stamped or verified only
 *   sharedProblems(entry)   an entry that says it is another game's asset holds exactly that asset's bytes
 * A hit is `sound` when every one of its files still has the bytes its library says; only a sound one can be taken.
 */
import fs from 'node:fs';
import path from 'node:path';
import { entryProblems } from '../../config-schemas/asset-catalog.mjs';
import { readJson } from '../../fsafe.mjs';
import { sha256File } from '../../helpers.mjs';
import { readVault, vaultConfig } from '../../vault.mjs';
import { projectDirOf } from '../lane-hardware/lifecycle.mjs';

const LIBRARY = path.join('studio', 'asset-library.json');
const list = (v) => (Array.isArray(v) ? v : []);

/** The other studios' libraries: [{ from, dir, entries, why }]; why says what could not be read. */
export function sharedLibraries(root) {
  const game = readJson(path.join(root, 'studio', 'game.json'), null);
  return list(game?.assetCatalog?.libraries).map((folder) => {
    const dir = path.resolve(root, folder);
    const file = path.join(dir, LIBRARY);
    const doc = readJson(file, null);
    const from = String(readJson(path.join(dir, 'studio', 'game.json'), null)?.cartridge || path.basename(dir));
    if (!Array.isArray(doc?.assets)) {
      return { from, dir, entries: [], why: `${folder}: ${fs.existsSync(file) ? `${LIBRARY} cannot be read` : `it has no ${LIBRARY}`}` };
    }
    const entries = doc.assets.filter((e) => ['stamped', 'verified'].includes(e?.status) && !entryProblems(e).length);
    return { from, dir, entries, why: '' };
  });
}

const filesOf = (e) => [{ file: e.canonicalPath, sha256: e.sha256 }, ...list(e.parts)];

/** Do the files still have the bytes the library says? { sound, why, files: [{ file, abs, sha256 }] }. */
function soundness(dir, e) {
  const project = projectDirOf(dir);
  if (!project) return { sound: false, why: 'that studio has no project folder', files: [] };
  const files = filesOf(e).map((f) => ({ ...f, abs: path.join(project, f.file) }));
  const bad = files.find((f) => !fs.existsSync(f.abs) || sha256File(f.abs) !== f.sha256);
  return { sound: !bad, why: bad ? `${bad.file} is not there with the bytes its library says` : '', files };
}

function matches(e, q) {
  const tags = new Set(list(e.tags).map((t) => t.toLowerCase()));
  return (!q.sha256 || String(e.sha256).startsWith(q.sha256)) && (!q.id || e.assetId === q.id)
    && (!q.lane || e.systemLane === q.lane) && (!q.assetClass || e.assetClass === q.assetClass)
    && list(q.tags).every((t) => tags.has(String(t).toLowerCase()));
}

/** What the vault has under the same bytes, or with every tag asked for. */
function vaultHits(root, q) {
  if (!q.sha256 && !list(q.tags).length) return [];
  const asked = { sha256: q.sha256, tags: q.tags };
  return list(readVault(vaultConfig(root)).assets).filter((v) => matches(v, asked)).map((v) => ({ from: 'the vault', kind: 'vault',
    assetId: v.id, sha256: v.sha256, tags: list(v.tags), license: v.licence || null, sound: true, why: '',
    take: `npm run vault -- use ${v.id} --as assets/approved/<pack>/${v.name}` }));
}

/** { hits: [{ from, kind, assetId, sha256, tags, license, sound, why, take, entry, files }], unread: [why] }. */
export function findShared({ root, ...q }) {
  const libs = sharedLibraries(root);
  const hits = libs.flatMap((l) => l.entries.filter((e) => matches(e, q)).map((e) => ({ from: l.from, kind: 'library',
    assetId: e.assetId, sha256: e.sha256, tags: e.tags, license: e.provenance.license, ...soundness(l.dir, e), entry: e,
    take: `node harness/asset-catalog.mjs reuse ${e.sha256.slice(0, 12)} --lane <lane>` })));
  return { hits: [...hits, ...vaultHits(root, q)], unread: libs.map((l) => l.why).filter(Boolean) };
}

/** A reference is to bytes, not to a name: the entry it came from may have moved on, this one still holds what was taken. */
export function sharedProblems(entry) {
  if (!entry.shared || entry.shared.sha256 === entry.sha256) return [];
  return [`it is taken over from ${entry.shared.from} as ${entry.shared.sha256.slice(0, 12)}, and its own SHA-256 is`
    + ` ${String(entry.sha256).slice(0, 12)}: a shared asset is not changed in place`];
}
