/**
 * harness/stats/handoff-pack.mjs: writes the small files a new owner or agent needs to read the studio's numbers:
 * brief.txt, rollups.json, meta.json, reds.json (newest 200) and annotations.json (newest 200). No raw session text.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { collect } from './collect.mjs';
import { renderBrief } from './brief.mjs';
import { scrubSecrets } from './note.mjs';

const newest = (store, table, n) => Array.from(store.rows(table, { order: 'ts', desc: true, limit: n }));

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

async function schemaVersion(root) {
  try {
    const m = await import(pathToFileURL(path.join(root, 'harness', 'stats', 'schema.mjs')).href);
    return m.SCHEMA_VERSION ?? null;
  } catch { return null; }
}

function firstCommon(store, col) {
  for (const t of ['trains', 'sessions', 'queue_health', 'gate_usage', 'resources']) {
    const [r] = Array.from(store.rows(t, { order: 'ts', desc: true, limit: 1 }));
    if (r && r[col] !== null && r[col] !== undefined) return r[col];
  }
  return null;
}

const scrubRow = (r) => Object.fromEntries(Object.entries(r).map(([k, x]) => [k, typeof x === 'string' ? scrubSecrets(x) : x]));

/** Writes the five files into outDir. Returns { files, ms }. `opts.store` reuses an open store (it stays open). */
export async function handoffPack(root, outDir, { now = Date.now(), store = null, backend, knownGates = [] } = {}) {
  const t0 = Date.now();
  const own = !store;
  const st = store || await (await import('./store.mjs')).openStats(root, { backend });
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const pkg = readJson(path.join(root, 'package.json')) || {};
    const meta = {
      studio_id: firstCommon(st, 'studio_id'),
      engine: firstCommon(st, 'engine'),
      harness_version: firstCommon(st, 'harness_version') ?? pkg.version ?? null,
      schema_version: await schemaVersion(root),
      generated: new Date(now).toISOString(),
      backend: st.kind,
    };
    const body = {
      'brief.txt': `${renderBrief(collect(st, { now, knownGates }))}\n`,
      'rollups.json': JSON.stringify(Array.from(st.rows('rollups')), null, 1),
      'meta.json': JSON.stringify(meta, null, 1),
      'reds.json': JSON.stringify(newest(st, 'reds', 200).map(scrubRow), null, 1),
      'annotations.json': JSON.stringify(newest(st, 'annotations', 200).map(scrubRow), null, 1),
    };
    for (const [name, text] of Object.entries(body)) fs.writeFileSync(path.join(outDir, name), text);
    return { files: Object.keys(body), ms: Date.now() - t0 };
  } finally {
    if (own) st.close();
  }
}
