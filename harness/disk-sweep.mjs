/**
 * harness/disk-sweep.mjs — the sweeper for known temp leaks (3.10 (j)). The owner lists them in studio/game.json:
 *   "disk": { "sweep": [ { "dir": "{temp}", "match": "tool-out-*", "olderThanHours": 6, "whenUnderGb": 60 } ] }
 * `dir` may use {temp} (the system temp folder) and {studio}. It must be {temp}, under {temp}, or under <studio>/.studio/;
 * anything else is refused with the reason. Only entries directly under `dir` whose name matches and whose newest change
 * (anywhere inside) is older than olderThanHours (6) go. Links are skipped, never followed. whenUnderGb: only while free
 * disk is under it. The janitor (janitor.mjs) plans and removes; no disk.sweep means nothing is swept.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { foldCase as fold, nameGlobRe, realOrResolved as real } from './helpers.mjs';

const H = 3600000;
const inside = (p, dir) => { const a = fold(real(p)); const b = fold(real(dir)).replace(/[\\/]+$/, ''); return a === b || a.startsWith(b + path.sep); };

/** The rules in studio/game.json disk.sweep (an array of objects), or []. */
export function sweepRules(root) {
  const s = readJson(path.join(root, 'studio', 'game.json'))?.disk?.sweep;
  return Array.isArray(s) ? s.filter((r) => r && typeof r === 'object') : [];
}

/** The folder a rule names, or { refused: why }: {temp} / {studio} filled in, and only the places the rules allow. */
function ruleDir(r, root, tempDir) {
  const raw = String(r.dir || '').trim();
  if (!raw) return { refused: 'no dir is named' };
  const dir = raw.replace(/\{temp\}/g, tempDir).replace(/\{studio\}/g, root);
  if (!path.isAbsolute(dir)) return { refused: `"${raw}" is not an absolute folder (start it with {temp} or {studio})` };
  const d = path.resolve(dir);
  if (!fs.existsSync(d)) return { missing: true, dir: d };
  const lit = String(r.match || '').split(/[*?]/)[0];
  if (typeof r.match !== 'string' || lit.length < 3) return { refused: 'match needs at least 3 literal characters before any wildcard' };
  const sw = path.join(root, '.studio');
  if (fold(real(d)) === fold(real(sw))) return { refused: 'the studio\'s .studio folder itself is not swept (name a folder inside it)' };
  if (!(inside(d, tempDir) || inside(d, sw))) return { refused: `${d.split(path.sep).join('/')} is not {temp}, under {temp}, or under the studio's .studio folder: a sweep never touches a folder a person works in` };
  return { dir: d };
}

/** The newest change time and the bytes under p, links not followed; { newest: Infinity } when more than `cap` entries. */
function walk(p, cap = 60000) {
  let newest = 0; let bytes = 0; let n = 0;
  const stack = [p];
  while (stack.length) {
    if (++n > cap) return { newest: Infinity, bytes };
    const q = stack.pop();
    let st; try { st = fs.lstatSync(q); } catch { continue; }
    newest = Math.max(newest, st.mtimeMs);
    if (st.isSymbolicLink() || !st.isDirectory()) { bytes += st.size || 0; continue; }
    try { for (const x of fs.readdirSync(q)) stack.push(path.join(q, x)); } catch { /* in use or gone */ }
  }
  return { newest, bytes };
}

/**
 * What the rules would remove now: { items: [{ kind: 'sweep', path, abs: true, dir, bytes, why }], refused: [{ dir, why }] }.
 * Read only. freeGb: the studio drive's free GB (a rule with whenUnderGb waits while it is at or over that).
 */
export function sweepPlan({ root, now = Date.now(), tempDir = os.tmpdir(), freeGb = null } = {}) {
  const items = []; const refused = [];
  for (const r of sweepRules(root)) {
    const d = ruleDir(r, root, tempDir);
    if (d.refused) { refused.push({ dir: String(r.dir || ''), why: d.refused }); continue; }
    if (d.missing) continue;
    if (Number(r.whenUnderGb) > 0 && Number.isFinite(freeGb) && freeGb >= Number(r.whenUnderGb)) continue;
    const limit = (Number(r.olderThanHours) >= 0 && r.olderThanHours !== '' && r.olderThanHours !== null ? Number(r.olderThanHours) : 6) * H;
    const re = nameGlobRe(r.match);
    let names = []; try { names = fs.readdirSync(d.dir); } catch { continue; }
    for (const name of names) {
      if (!re.test(name)) continue;
      const p = path.join(d.dir, name);
      let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      const w = walk(p);
      if (now - w.newest < limit) continue;
      items.push({ kind: 'sweep', path: p, abs: true, dir: d.dir, bytes: w.bytes, why: `matches ${r.match} in ${d.dir.split(path.sep).join('/')}, untouched for ${Math.round((now - w.newest) / H)} h (disk.sweep)` });
    }
  }
  return { items, refused };
}

/** Remove one planned entry after checking it again: still directly under its dir, still not a link. In use: false, quietly. */
export function sweepRemove(it) {
  try {
    if (path.dirname(path.resolve(it.path)) !== path.resolve(it.dir) || fs.lstatSync(it.path).isSymbolicLink()) return false;
    fs.rmSync(it.path, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
  } catch { return false; }
  return !fs.existsSync(it.path);
}

/** One event for a sweep: how many entries went and how many bytes. */
export function sweepEvent(deleted, { emit = emitEvent, by = 'janitor' } = {}) {
  if (!deleted.length) return;
  const bytes = deleted.reduce((n, i) => n + (i.bytes || 0), 0);
  try { emit({ type: 'disk.swept', agent: String(by).slice(0, 60), msg: `Swept ${deleted.length} leftover temp entr${deleted.length === 1 ? 'y' : 'ies'} (${Math.round(bytes / 1048576)} MB) named by disk.sweep.`, meta: { count: deleted.length, bytes, dirs: [...new Set(deleted.map((i) => i.dir.split(path.sep).join('/')))] } }); } catch { /* an event */ }
}
