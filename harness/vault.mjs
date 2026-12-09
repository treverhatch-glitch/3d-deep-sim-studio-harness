#!/usr/bin/env node
/**
 * harness/vault.mjs — approved assets kept outside the game, so the next game reuses them instead of making them again.
 *   npm run vault -- add <file> --name <name> --tags a,b [--style <id>] --by <agent>   (the ledger shows it approved)
 *   npm run vault -- find "<words>" [--json]       best five: id, name, size, triangles, tags (word order is free)
 *   npm run vault -- use <id> --as assets/approved/<pack>/<name>.glb --by <agent>      copies it in, writes the row
 *   npm run vault -- list | verify                 verify: every file still matches its sha256 (exit 1 when not)
 * The folder is studio/vault.json "folder" (default ~/hatchcraft-vault); vault-manifest.json lists each asset.
 * `npm run asset -- make` searches it first and stops on a hit over "hitLine" (harness/asset-factory.mjs).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagValueOf, positionalOf, relPosix, sha256File } from './helpers.mjs';

export const VAULT_DEFAULTS = { folder: '~/hatchcraft-vault', hitLine: 0.6 };
const MODEL = /\.(glb|gltf|fbx|obj)$/i;

/** studio/vault.json over the defaults; the folder with ~ expanded. */
export function vaultConfig(root = REPO_ROOT) {
  const own = readJson(path.join(root, 'studio', 'vault.json')) || {};
  const folder = String(own.folder || VAULT_DEFAULTS.folder).replace(/^~(?=$|[\\/])/, os.homedir());
  const line = Number(own.hitLine);
  return { folder: path.resolve(root, folder), hitLine: line > 0 && line <= 1 ? line : VAULT_DEFAULTS.hitLine };
}
const manifestOf = (cfg) => path.join(cfg.folder, 'vault-manifest.json');
export const readVault = (cfg) => readJson(manifestOf(cfg), { assets: [] }) || { assets: [] };

/** Words for search: lower case, split on anything not a letter or digit, a plural s dropped. */
export const words = (s) => String(s || '').toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  .map((w) => (w.length > 3 ? w.replace(/s$/, '') : w));

const sizeText = (s) => (s ? `${s.w}x${s.d}x${s.h} m` : 'size ?');
/** One short line per asset (the find output an agent reads). */
export const vaultLine = (e) => `${e.id} ${e.name} ${sizeText(e.size)} ${e.triangles ?? '?'} tris (${(e.tags || []).join(', ')})`;

/** The best `n` assets for the words, by share of the query's words found in name, tags, kind and style. */
export function findInVault(query, { root = REPO_ROOT, n = 5 } = {}) {
  const q = new Set(words(query));
  if (!q.size) return [];
  return readVault(vaultConfig(root)).assets
    .map((e) => {
      const have = new Set(words([e.name, ...(e.tags || []), e.kind, e.style].join(' ')));
      return { e, score: [...q].filter((w) => have.has(w)).length / q.size };
    })
    .filter((x) => x.score > 0).sort((a, b) => b.score - a.score || a.e.id.localeCompare(b.e.id)).slice(0, n)
    .map(({ e, score }) => ({ id: e.id, name: e.name, score: Math.round(score * 100) / 100, size: e.size,
      triangles: e.triangles, tags: e.tags }));
}

/** The files that travel with a model: its previews, spec and normaliser report. */
function companions(abs) {
  const stem = abs.slice(0, -path.extname(abs).length);
  const sfx = ['.preview-front.png', '.preview-34.png', '.preview-top.png', '.preview.png', '.asset-spec.json', '.sanitize.json'];
  return sfx.map((s) => `${stem}${s}`).filter((f) => fs.existsSync(f));
}

/** The ledger row that shows the file approved: same checksum, not pending, not provisional. */
export function approvedRow(root, rel) {
  const m = readJson(path.join(root, 'studio', 'assets', 'manifest.json'), { assets: [] }) || { assets: [] };
  const row = (m.assets || []).find((a) => a.file === rel);
  const no = (why) => ({ ok: false, why });
  if (!row) return no(`${rel} has no row in the asset ledger: only an approved asset goes in the vault (npm run art -- approve)`);
  if (row.pending) return no(`${rel} is made but not approved yet: the vault keeps approved assets`);
  if (row.provisional) return no(`${rel} is approved only provisionally: the vault keeps assets the dev approved`);
  const abs = path.join(root, rel);
  if (row.sha256 && sha256File(abs) !== row.sha256) return no(`${rel} changed since it was approved (its sha256 differs from the ledger)`);
  return { ok: true, row };
}

export async function addToVault({ file, name, tags = [], style = '', by = '', root = REPO_ROOT }) {
  const abs = path.resolve(root, String(file || ''));
  if (!file || !fs.existsSync(abs)) return { ok: false, message: `No file at ${file}.` };
  if (!by) return { ok: false, message: 'Say who adds it: --by <name>.' };
  const rel = relPosix(root, abs);
  const ap = approvedRow(root, rel);
  if (!ap.ok) return { ok: false, message: ap.why };
  const cfg = vaultConfig(root);
  const v = readVault(cfg);
  const sha = sha256File(abs);
  const same = v.assets.find((e) => e.sha256 === sha);
  if (same) return { ok: true, entry: same, note: `already in the vault as ${same.id}` };
  const id = `V-${String(v.assets.reduce((x, e) => Math.max(x, Number(e.id.slice(2)) || 0), 0) + 1).padStart(3, '0')}`;
  fs.mkdirSync(path.join(cfg.folder, id), { recursive: true });
  const files = [abs, ...companions(abs)].map((f) => {
    const to = path.join(cfg.folder, id, path.basename(f));
    fs.copyFileSync(f, to);
    return { file: `${id}/${path.basename(f)}`, sha256: sha256File(to) };
  });
  let size = null;
  let triangles = null;
  if (/\.(glb|gltf)$/i.test(abs)) {
    const { gltfInfo } = await import('./asset-gate.mjs');
    try {
      const info = gltfInfo(fs.readFileSync(abs), path.extname(abs).toLowerCase());
      if (info.bbox) size = { w: info.bbox.size[0], d: info.bbox.size[2], h: info.bbox.size[1] };
      triangles = info.lods[0] ?? null;
    } catch { /* not a readable glTF: kept without size */ }
  }
  const game = readJson(path.join(root, 'studio', 'game.json'))?.name || path.basename(root);
  const entry = {
    id, name: String(name || path.basename(abs, path.extname(abs))), tags: tags.map(String).filter(Boolean),
    kind: MODEL.test(abs) ? 'model' : 'file',
    size, triangles, style: style || null, sha256: sha, licence: ap.row.licence || null, source: ap.row.source || null,
    madeBy: ap.row.madeBy || null, approvedBy: ap.row.declaredBy || null, firstGame: game, addedBy: by,
    at: new Date().toISOString(),
    previews: files.filter((f) => /\.preview/.test(f.file)).map((f) => f.file), files,
  };
  v.assets.push(entry);
  writeJson(manifestOf(cfg), v);
  emitEvent({ type: 'vault.added', agent: by, msg: `${id} ${entry.name} kept in the vault from ${rel}` });
  return { ok: true, entry };
}

export async function useFromVault({ id, as, by = '', root = REPO_ROOT }) {
  const cfg = vaultConfig(root);
  const e = readVault(cfg).assets.find((x) => x.id === id);
  if (!e) return { ok: false, message: `No ${id} in the vault (npm run vault -- find "<words>").` };
  if (!by) return { ok: false, message: 'Say who takes it: --by <name>.' };
  let rel = String(as || '').replace(/\\/g, '/');
  const where = '--as assets/approved/<pack>/<name>.glb (a vault asset is already approved).';
  if (!/^assets\/approved\//.test(rel)) return { ok: false, message: where };
  const main = e.files[0];
  if (!path.extname(rel)) rel += path.extname(main.file);
  const dest = path.join(root, rel);
  const stem = dest.slice(0, -path.extname(dest).length);
  const srcStem = path.basename(main.file, path.extname(main.file));
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  for (const f of e.files) {
    const src = path.join(cfg.folder, f.file);
    const changed = `${f.file} in the vault changed since it was added (npm run vault -- verify).`;
    if (sha256File(src) !== f.sha256) return { ok: false, message: changed };
    fs.copyFileSync(src, f === main ? dest : `${stem}${path.basename(f.file).slice(srcStem.length)}`);
  }
  const { readManifest, writeManifest, entryFor } = await import('./assets.mjs');
  const m = readManifest();
  const old = m.assets.find((a) => a.file === rel);
  const aid = old?.id || `A-${String(m.assets.reduce((x, a) => Math.max(x, Number(String(a.id).slice(2)) || 0), 0) + 1).padStart(3, '0')}`;
  const origin = `vault ${e.id}${e.source ? ` (${e.source})` : ''}`;
  const fields = { id: aid, owner: 'this studio', licence: e.licence || 'own work', origin, by, madeBy: e.madeBy || '' };
  const row = { ...entryFor(rel, fields), vault: e.id, approvedBy: e.approvedBy, firstGame: e.firstGame };
  const who = e.approvedBy ? ` by ${e.approvedBy}` : '';
  row.statement = `${by} took vault asset ${e.id} (${e.name}), approved in ${e.firstGame}${who}, into this game.`;
  m.assets = old ? m.assets.map((a) => (a.file === rel ? row : a)) : [...m.assets, row];
  writeManifest(m);
  emitEvent({ type: 'vault.used', agent: by, msg: `${e.id} ${e.name} copied into ${rel} (${aid})` });
  return { ok: true, row };
}

/** Every vault file against its sha256: { ok, bad: [file] }. */
export function verifyVault(root = REPO_ROOT) {
  const cfg = vaultConfig(root);
  const bad = [];
  for (const e of readVault(cfg).assets) {
    for (const f of e.files || []) {
      const abs = path.join(cfg.folder, f.file);
      if (!fs.existsSync(abs)) bad.push(`${f.file}: missing`);
      else if (sha256File(abs) !== f.sha256) bad.push(`${f.file}: changed (sha256 differs)`);
    }
  }
  return { ok: !bad.length, bad };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const flag = flagValueOf(argv);
  const [cmd = 'list', a1] = positionalOf(argv);
  const by = flag('by') || process.env.STUDIO_LOCK_OWNER || '';
  const say = (r, line) => { if (!r.ok) { console.error(`[vault] ${r.message}`); process.exit(1); } console.log(line(r)); };
  const tags = String(flag('tags') || '').split(',');
  if (cmd === 'add') {
    const r = await addToVault({ file: a1, name: flag('name'), tags, style: flag('style') || '', by });
    say(r, () => `[vault] ${r.note || `${r.entry.id} ${r.entry.name} kept`} (${vaultConfig().folder})`);
  } else if (cmd === 'use') {
    say(await useFromVault({ id: a1, as: flag('as'), by }), (r) => `[vault] ${r.row.vault} is ${r.row.file} (${r.row.id} in the ledger)`);
  } else if (cmd === 'find') {
    const hits = findInVault(a1);
    console.log(argv.includes('--json') ? JSON.stringify(hits) : hits.map((h) => vaultLine(h)).join('\n') || '[vault] nothing found');
  } else if (cmd === 'verify') {
    const r = verifyVault();
    console.log(r.ok ? '[vault] every file matches its sha256' : r.bad.map((b) => `[vault] FAIL ${b}`).join('\n'));
    process.exit(r.ok ? 0 : 1);
  } else if (cmd === 'list') {
    const v = readVault(vaultConfig());
    console.log(v.assets.length ? v.assets.map(vaultLine).join('\n') : `[vault] empty (${vaultConfig().folder})`);
  } else {
    console.log('npm run vault -- add <file> --name <n> --tags a,b --by <you> | find "<words>" | use <id> --as <path> --by <you>');
    console.log('npm run vault -- list | verify');
  }
}
