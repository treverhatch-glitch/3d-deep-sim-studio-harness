#!/usr/bin/env node
/**
 * harness/stats/cli.mjs: npm run stats -- brief [--days N] [--json] | why <id> | note --on <kind>:<id> --tag <tag>
 * --by <name> "<text>" | handoff-pack --out <dir> | ingest. With "stats": false in studio/game.json each command
 * prints one line and exits 0. The result goes to stdout; notes go to stderr.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { collect } from './collect.mjs';
import { renderBrief } from './brief.mjs';
import { why } from './why.mjs';
import { addNote, NOTE_TAGS } from './note.mjs';
import { handoffPack } from './handoff-pack.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const USAGE = 'usage: stats brief [--days N] [--json] | why <id> | note --on <kind>:<id> --tag <tag> --by <name> "<text>"'
  + ' | handoff-pack --out <dir> | ingest';
const FLAGS_WITH_VALUE = new Set(['days', 'on', 'tag', 'by', 'out', 'root', 'backend']);

function parseArgs(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const k = a.slice(2);
      if (FLAGS_WITH_VALUE.has(k)) { flags[k] = argv[i + 1]; i += 1; } else flags[k] = true;
    } else rest.push(a);
  }
  return { flags, rest };
}

function readJson(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
}

const knownGates = (root) => (readJson(path.join(root, 'studio', 'gates.json'))?.gates || []).map((g) => g.id).filter(Boolean);

async function runIngest(root, now) {
  const file = path.join(HERE, 'ingest.mjs');
  if (!fs.existsSync(file)) return;
  try {
    const m = await import(pathToFileURL(file).href);
    if (typeof m.ingest === 'function') await m.ingest(root, { now });
  } catch (err) { console.error(`[stats] ingest failed: ${err.message}`); }
}

async function withStore(root, flags, fn) {
  const { openStats } = await import('./store.mjs');
  const store = await openStats(root, { backend: flags.backend });
  try { return await fn(store); } finally { store.close(); }
}

/** Runs one command; returns { out, code }. */
export async function run(argv, { now = Date.now() } = {}) {
  const { flags, rest } = parseArgs(argv);
  const root = path.resolve(flags.root || path.join(HERE, '..', '..'));
  const cmd = rest[0];
  if (readJson(path.join(root, 'studio', 'game.json'))?.stats === false) {
    return { out: 'The stats logbook is off ("stats": false in studio/game.json).', code: 0 };
  }
  if (cmd === 'ingest') { await runIngest(root, now); return { out: 'ingest done', code: 0 }; }
  if (cmd === 'brief') {
    await runIngest(root, now);
    const days = Math.max(1, Number.parseInt(flags.days, 10) || 7);
    return withStore(root, flags, (store) => {
      const data = collect(store, { now, days, knownGates: knownGates(root) });
      return { out: flags.json ? JSON.stringify({ data, brief: renderBrief(data) }) : renderBrief(data), code: 0 };
    });
  }
  if (cmd === 'why') {
    if (!rest[1]) return { out: USAGE, code: 2 };
    await runIngest(root, now);
    return withStore(root, flags, (store) => ({ out: why(store, rest[1]), code: 0 }));
  }
  if (cmd === 'note') {
    const [kind, ...idParts] = String(flags.on || '').split(':');
    const res = await withStore(root, flags, (store) => addNote(store, {
      targetKind: kind, targetId: idParts.join(':'), tag: flags.tag, text: rest.slice(1).join(' '), by: flags.by, now,
    }));
    return res.ok ? { out: 'note saved', code: 0 } : { out: `refused: ${res.message} (tags: ${NOTE_TAGS.join(', ')})`, code: 1 };
  }
  if (cmd === 'handoff-pack') {
    if (!flags.out || flags.out === true) return { out: USAGE, code: 2 };
    await runIngest(root, now);
    const r = await handoffPack(root, path.resolve(flags.out), { now, backend: flags.backend, knownGates: knownGates(root) });
    return { out: `wrote ${r.files.join(', ')} in ${r.ms} ms`, code: 0 };
  }
  return { out: USAGE, code: 2 };
}

async function main() {
  const { out, code } = await run(process.argv.slice(2));
  process.stdout.write(`${out}\n`);
  process.exitCode = code;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
