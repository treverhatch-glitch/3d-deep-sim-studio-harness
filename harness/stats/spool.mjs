/**
 * harness/stats/spool.mjs — the cheap write side of the stats logbook: `spool(root, kind, row)` appends one JSON line to
 * `.studio/stats/spool-<kind>.jsonl` (no database is opened). Hooks in the gate runner, the supervisor, the train and
 * the launcher call it; ingest drains the spools with the event cursor logic. With `"stats": false` in studio/game.json
 * every call is a no-op. A spool call never throws into its caller.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, appendLine } from '../fsafe.mjs';
import { boardRoot } from '../event.mjs';
import { TABLES } from './schema.mjs';

/** Spool kinds beyond the tables: stamps that ingest applies to rows already stored. */
export const EXTRA_KINDS = Object.freeze(['job_stamps']);
const ROTATE_BYTES = 8 * 1024 * 1024;

/** The folder the spools and the JSONL store live in. */
export const spoolDir = (root) => path.join(boardRoot(root), '.studio', 'stats');

/** False when studio/game.json says `"stats": false` (the kill-switch); true otherwise, also with no game.json. */
export function statsOn(root) {
  try { return readJson(path.join(root, 'studio', 'game.json'), {})?.stats !== false; } catch { return true; }
}

const validKind = (kind) => Boolean(TABLES[kind]) || EXTRA_KINDS.includes(kind);

/** Appends one row to the spool of `kind`; returns true when written. The row gets `ts` (now) when it has none. */
export function spool(root, kind, row = {}, { now = Date.now() } = {}) {
  try {
    if (!validKind(kind) || !statsOn(root)) return false;
    const line = JSON.stringify({ ts: new Date(now).toISOString(), ...row });
    const dir = spoolDir(root);
    fs.mkdirSync(dir, { recursive: true });
    appendLine(path.join(dir, `spool-${kind}.jsonl`), `${line}\n`);
    return true;
  } catch { return false; }
}

const lastMinute = new Map();
/** spool() at most once per minute per kind and folder in this process (queue_health, resources). */
export function spoolPerMinute(root, kind, row, { now = Date.now() } = {}) {
  try {
    const key = `${path.resolve(root)}|${kind}`;
    const minute = Math.floor(now / 60000);
    if (lastMinute.get(key) === minute) return false;
    lastMinute.set(key, minute);
    return spool(root, kind, row, { now });
  } catch { return false; }
}

/** True when a per-minute spool of `kind` would write now (so a caller can skip measuring). */
export function minuteDue(root, kind, now = Date.now()) {
  return lastMinute.get(`${path.resolve(root)}|${kind}`) !== Math.floor(now / 60000);
}

/**
 * The spool files to drain, per kind, oldest first: rolled `spool-<kind>-<n>.jsonl` files, then the live one. A live
 * spool over 8 MB is rolled first (renamed), so spools stay small; a rolled spool fully read is removed by ingest.
 */
export function spoolFiles(root, { now = Date.now() } = {}) {
  const dir = spoolDir(root);
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const out = [];
  for (const kind of [...Object.keys(TABLES), ...EXTRA_KINDS]) {
    const live = path.join(dir, `spool-${kind}.jsonl`);
    const roll = path.join(dir, `spool-${kind}-${now}.jsonl`);
    try { if (fs.statSync(live).size > ROTATE_BYTES) fs.renameSync(live, roll); } catch { /* none */ }
    const re = new RegExp(`^spool-${kind}-(\\d+)\\.jsonl$`);
    const rolled = names.concat(fs.readdirSync(dir)).filter((n, i, a) => re.test(n) && a.indexOf(n) === i).sort();
    for (const n of rolled) out.push({ kind, file: path.join(dir, n), rolled: true });
    if (fs.existsSync(live)) out.push({ kind, file: live, rolled: false });
  }
  return out;
}
