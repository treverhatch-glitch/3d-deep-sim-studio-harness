/**
 * qa/selftest-310w.mjs — 3.10 (w): a recursive mkdir that loses a race is not a crash (harness/fsafe.mjs raceSafeMkdir).
 * Seen on Windows in the online checks: two launchers made the same .studio folder and one died with EEXIST.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

export async function selftest310W({ dir, report }) {
  const guard = guardCap3000Of(report);
  const { raceSafeMkdir } = await import(pathToFileURL(path.join(dir, 'harness', 'fsafe.mjs')).href);
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 's310w-'));
  try {
    const there = path.join(T, 'a', 'b'); fs.mkdirSync(there, { recursive: true });
    const file = path.join(T, 'f'); fs.writeFileSync(file, 'x');
    const eexist = () => { const e = new Error('EEXIST: file already exists, mkdir'); e.code = 'EEXIST'; throw e; };
    await guard('3.10 (w1) a recursive mkdir that throws EEXIST for a folder that is there counts as done; for a file, without recursive, or with another error it still throws (fails before this fix: the launcher crashed with EEXIST)', () => {
      const safe = raceSafeMkdir(eexist);
      const tries = { folder: 'threw', file: 'ok', plain: 'ok', other: 'ok' };
      try { safe(there, { recursive: true }); tries.folder = 'ok'; } catch { /* stays threw */ }
      try { safe(file, { recursive: true }); } catch (e) { tries.file = e.code; }
      try { safe(there); } catch (e) { tries.plain = e.code; }
      try { raceSafeMkdir(() => { const e = new Error('no'); e.code = 'EPERM'; throw e; })(there, { recursive: true }); } catch (e) { tries.other = e.code; }
      return [tries.folder === 'ok' && tries.file === 'EEXIST' && tries.plain === 'EEXIST' && tries.other === 'EPERM', JSON.stringify(tries)];
    });
    await guard('3.10 (w2) loading the harness installs it once on fs.mkdirSync, and an ordinary mkdir still makes folders and returns as before', () => {
      const made = fs.mkdirSync(path.join(T, 'x', 'y'), { recursive: true });
      return [fs.mkdirSync.raceSafe === true && fs.existsSync(path.join(T, 'x', 'y')) && typeof made === 'string', JSON.stringify({ raceSafe: fs.mkdirSync.raceSafe, made: typeof made })];
    });
  } finally { try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ } }
}
