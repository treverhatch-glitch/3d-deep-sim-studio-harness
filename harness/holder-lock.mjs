/**
 * harness/holder-lock.mjs — a lock held for as long as a process works: a land, a merge train. The file names its holder
 * (pid and start identity) and what it is doing; others read it. It is created in one step, whole. It is taken from a holder
 * only when that process is gone, never for its age: a train waits hours in a child process and cannot say "still here"
 * meanwhile, so a clock would call a working train dead. Two that find a dead holder take turns, and the second looks again.
 *   takeLock(file, about) -> { ok, update(patch), release() } | { busy: <the holder's record> }; `took`: whom it was taken from
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createExclusive, readJson, withFileLock, writeJson } from './fsafe.mjs';
import { liveAs, selfIdentity } from './proc-identity.mjs';

/** An unreadable lock was written by hand, or torn by a full disk: this long, and it is nobody's. */
const TORN_MS = 5000;

function holderOf(file) {
  const h = readJson(file);
  if (h?.pid) return { h, gone: !liveAs(h.pid, h.identity) };
  try { return { h: null, gone: Date.now() - fs.statSync(file).mtimeMs > TORN_MS }; } catch { return { h: null, gone: false }; }
}

export function takeLock(file, about = {}) {
  const nonce = crypto.randomUUID();
  const text = JSON.stringify({ pid: process.pid, identity: selfIdentity(), at: Date.now(), nonce, ...about });
  const handle = {
    ok: true,
    update(patch) { const cur = readJson(file); if (cur?.nonce === nonce) writeJson(file, { ...cur, ...patch, nonce }); },
    release() { if (readJson(file)?.nonce === nonce) fs.rmSync(file, { force: true }); },
  };
  if (createExclusive(file, text)) return handle;
  const seen = holderOf(file);
  if (!seen.gone) return { busy: seen.h || { why: 'its lock is being written' } };
  return withFileLock(`${path.basename(file)}.break`, () => {
    const now = holderOf(file);
    if (fs.existsSync(file) && !now.gone) return { busy: now.h || { why: 'its lock is being written' } };
    if (fs.existsSync(file)) fs.rmSync(file, { force: true });
    if (createExclusive(file, text)) return { ...handle, took: now.h || {} };
    return { busy: readJson(file) || { why: 'its lock is being written' } };
  }, { dir: path.dirname(file), what: 'the lock' });
}
