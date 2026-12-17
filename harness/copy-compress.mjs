/**
 * harness/copy-compress.mjs — compresses chosen folders of a fresh work copy (Windows only, in the background).
 *
 * engines.<x>.sparse.compress = ["<folder>", ...] lists folders, relative to the copy, that NTFS compresses
 * (compact /exe:lzx) right after the copy is checked out. Reads stay transparent, git sees no change, and a file that
 * is rewritten becomes uncompressed again. Elsewhere, or with the list unset, nothing happens.
 * A folder that is absolute, climbs out with `..` or resolves outside the copy is refused. A launch that throws or
 * emits `error` is reported through `log` (default stderr) and listed in `failed`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';

const fwd = (p) => String(p).split(path.sep).join('/');
const stderrLog = (m) => process.stderr.write(`${m}\n`);

/** Splits the configured folders into the ones inside `dir` and the refused ones: { want: [relative], refused: [{ folder, why }] }. */
function plan(dir, list) {
  const want = [];
  const refused = [];
  for (const raw of list) {
    const p = String(raw || '').replace(/\\/g, '/').replace(/\/+$/, '');
    if (!p) continue;
    if (/^([a-zA-Z]:|\/)/.test(p) || path.isAbsolute(p)) { refused.push({ folder: p, why: 'absolute path' }); continue; }
    if (p.split('/').includes('..')) { refused.push({ folder: p, why: 'climbs out with ..' }); continue; }
    const rel = path.relative(dir, path.resolve(dir, p));
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) { refused.push({ folder: p, why: 'outside the copy' }); continue; }
    want.push(p);
  }
  return { want, refused };
}

/**
 * Starts one background compress job per existing configured folder.
 * Returns null (not Windows, nothing configured, or nothing to do) or
 * { folders: [forward-slash paths], how, failed: [{ folder, why }], refused: [{ folder, why }] }.
 * `failed` also receives a job whose process emits `error` after this returns.
 */
export function compressCopy(dir, cfg, { platform = process.platform, launch = spawn, log = stderrLog } = {}) {
  const list = Array.isArray(cfg?.sparse?.compress) ? cfg.sparse.compress : [];
  if (platform !== 'win32' || !list.length) return null;
  const { want, refused } = plan(dir, list);
  for (const r of refused) log(`[copy-compress] refused ${r.folder}: ${r.why}`);
  const folders = want.map((p) => path.join(dir, p)).filter((d) => fs.existsSync(d));
  const failed = [];
  const fail = (folder, e) => {
    const why = String(e?.message || e);
    failed.push({ folder: fwd(folder), why });
    log(`[copy-compress] could not compress ${fwd(folder)}: ${why}`);
  };
  for (const d of folders) {
    try {
      const c = launch('compact.exe', ['/c', `/s:${d}`, '/i', '/q', '/exe:lzx'], { detached: true, stdio: 'ignore', windowsHide: true });
      c.on?.('error', (e) => fail(d, e));
      c.unref?.();
    } catch (e) { fail(d, e); }
  }
  if (!folders.length && !refused.length) return null;
  return { folders: folders.map(fwd), how: 'compact /exe:lzx (background)', failed, refused };
}
