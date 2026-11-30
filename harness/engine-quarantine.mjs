/**
 * harness/engine-quarantine.mjs — 3.20: engine tests whose red judges no lane for a while.
 *   quarantineEnv   STUDIO_QUARANTINE (names joined by ";") and STUDIO_QUARANTINE_FILE (one per line) for a run
 *   noteAck         a run told those names: did the land script say "[quarantine] honoured" (or "quarantine": true)?
 *   quarantineAck   true / false / null (never told): what the last told run said
 * Record: .studio/engine/<x>-quarantine-ack.json, { honoured, at }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJsonOr, writeJsonTmp } from './helpers.mjs';

const ackFile = (root, engine) => path.join(root, '.studio', 'engine', `${engine}-quarantine-ack.json`);

/** The variables a run is told; {} when no name is quarantined (the run is told nothing, as before 3.20). */
export function quarantineEnv(root, engine, names = []) {
  const list = [...new Set([...names].map(String).filter(Boolean))].sort();
  if (!list.length) return {};
  const f = path.join(root, '.studio', 'engine', `${engine}-quarantine.txt`);
  try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, `${list.join('\n')}\n`); } catch { return { STUDIO_QUARANTINE: list.join(';') }; }
  return { STUDIO_QUARANTINE: list.join(';'), STUDIO_QUARANTINE_FILE: f };
}

export function noteAck(root, engine, r, told) {
  if (!told || !r || !['pass', 'red'].includes(r.status)) return;
  try { writeJsonTmp(ackFile(root, engine), { honoured: Boolean(r.quarantineAck), at: new Date().toISOString() }); } catch { /* a record only */ }
}

export const quarantineAck = (root, engine) => { const j = readJsonOr(ackFile(root, engine), {}); return typeof j.honoured === 'boolean' ? j.honoured : null; };
