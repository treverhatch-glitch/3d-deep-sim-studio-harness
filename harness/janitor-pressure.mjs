/**
 * harness/janitor-pressure.mjs — the janitor's standing trigger (harness/janitor.mjs re-exports it): a disk floor from
 * the measured lane copies, the pressure plan (builds, orphaned work-copy caches, stale lanes, configured caches), one pass per 30 minutes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { freeDiskGb, isOff, mtimeMs as mtime, nameGlobRe } from './helpers.mjs';
import { pressureItems } from './build-cleanup.mjs';
import { orphanCaches } from './worktree-cache.mjs';
import { human, laneProposals, newestMtime, runJanitor, sizeOf, studioRoot } from './janitor.mjs';

export const FLOOR_DEFAULT_GB = 40;
const TELEMETRY = 'MISSING TELEMETRY';
const isInside = (p, dir) => {
  const r = path.relative(dir, p);
  return r === '' || (!r.startsWith('..') && !path.isAbsolute(r));
};
const dirsOf = (p) => {
  try { return fs.readdirSync(p, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => path.join(p, e.name)); }
  catch { return []; }
};
const isLaneName = (d) => !['engine'].includes(path.basename(d)) && !path.basename(d).startsWith('_train-');
const isLink = (p) => { try { return fs.lstatSync(p).isSymbolicLink(); } catch { return false; } };
const relOf = (root, p) => path.relative(root, p).split(path.sep).join('/');

/** studio/game.json janitor: { minFreeGb (number or null), caches (valid patterns), notes }. Bad entries are dropped, noted. */
export function janitorGameCfg(root) {
  const raw = readJson(path.join(root, 'studio', 'game.json'))?.janitor || {};
  const notes = [];
  const n = Number(raw.minFreeGb);
  const minFreeGb = raw.minFreeGb !== undefined && Number.isFinite(n) && n > 0 ? n : null;
  if (raw.minFreeGb !== undefined && minFreeGb === null) {
    notes.push(`janitor.minFreeGb ${JSON.stringify(raw.minFreeGb)} is not a number above 0: ignored`);
  }
  if (raw.caches !== undefined && !Array.isArray(raw.caches)) notes.push('janitor.caches is not a list: ignored');
  const caches = [];
  for (const p of Array.isArray(raw.caches) ? raw.caches : []) {
    const why = badCache(p);
    if (why) notes.push(`janitor.caches ${JSON.stringify(p)} dropped: ${why}`);
    else caches.push(p.trim().replace(/\/+$/, ''));
  }
  return { minFreeGb, caches, notes };
}

/** Why a cache pattern is refused (relative, no "..", no .git, no studio folders, not only wildcards), else null. */
export function badCache(p) {
  if (typeof p !== 'string' || !p.trim()) return 'not a pattern';
  const s = p.trim().replace(/\/+$/, '');
  if (path.isAbsolute(s) || s.startsWith('/') || s.startsWith('\\') || /^[A-Za-z]:/.test(s)) return 'absolute';
  const parts = s.split('/');
  if (parts.some((x) => x === '..' || x === '' || x === '.')) return 'has .. or an empty part';
  if (parts.some((x) => x === '.git' || x === '.studio' || x === '.lanes')) return 'could match .git or the studio state';
  if (parts.every((x) => /^\*+$/.test(x))) return 'only wildcards';
  return null;
}

/** Paths under base matching a relative pattern, one segment at a time; never a .git, a link, or the studio's own folders. */
export function cacheMatches(base, pattern, cap = 5000) {
  const segs = pattern.split('/');
  const out = []; let seen = 0;
  const walk = (dir, i) => {
    if (seen++ > cap) return;
    const seg = segs[i];
    const wild = /[*?]/.test(seg);
    let names = [seg];
    if (wild) { try { const re = nameGlobRe(seg); names = fs.readdirSync(dir).filter((x) => re.test(x)); } catch { return; } }
    for (const nm of names) {
      if (nm === '.git' || (dir === base && (nm === '.studio' || nm === '.lanes'))) continue;
      const p = path.join(dir, nm);
      let st; try { st = fs.lstatSync(p); } catch { continue; }
      if (st.isSymbolicLink()) continue;
      if (i === segs.length - 1) out.push(p);
      else if (st.isDirectory()) walk(p, i + 1);
    }
  };
  walk(base, 0);
  return out;
}

/** The largest lane copy or engine worktree under .lanes, in GB (walked, capped); null when there are none. */
export function largestLaneGb(root = studioRoot()) {
  const lanes = path.join(root, '.lanes');
  const dirs = dirsOf(lanes).flatMap((d) => {
    if (path.basename(d) === 'engine') return dirsOf(d);
    return isLaneName(d) ? [d] : [];
  });
  const max = dirs.reduce((m, d) => Math.max(m, sizeOf(d)), 0);
  return max > 0 ? max / 1024 ** 3 : null;
}

/**
 * The pressure floor: max(configured janitor.minFreeGb, 2 x the largest measured lane copy or engine worktree in GB + 10).
 * Nothing measured: the configured value or 40, with missing true (the caller logs MISSING TELEMETRY).
 */
export function diskFloorGb({ root = studioRoot(), cfg = janitorGameCfg(root), measure = () => largestLaneGb(root) } = {}) {
  let m = null; try { m = measure(); } catch { m = null; }
  const configured = Number.isFinite(cfg?.minFreeGb) ? cfg.minFreeGb : null;
  if (Number.isFinite(m) && m > 0) {
    const fromMeasure = 2 * m + 10;
    const useConfigured = configured !== null && configured >= fromMeasure;
    return {
      floorGb: useConfigured ? configured : fromMeasure,
      largestGb: m,
      from: useConfigured ? 'configured' : 'measured',
      missing: false,
    };
  }
  return { floorGb: configured ?? FLOOR_DEFAULT_GB, from: configured !== null ? 'configured' : 'default', missing: true };
}

/** The lane copies to consider: deps.lanes when given (tests), else laneProposals (its own landed, clean and merged rules). */
async function lanesNow(root, env, now, deps) {
  return deps.lanes ? deps.lanes() : laneProposals({ root, env, now });
}

/** Old gate builds: .studio/builds/<id> beyond the newest 2 (by build.json's at).
 * The land builds are engine-repo pointers and stay out of this class. */
function buildItems(root, inUse) {
  const rows = dirsOf(path.join(root, '.studio', 'builds'))
    .map((p) => ({ p, at: Date.parse(readJson(path.join(p, 'build.json'))?.at || '') || mtime(p) }))
    .sort((a, b) => b.at - a.at);
  return rows.slice(2).filter((r) => !inUse?.(r.p))
    .map((r) => ({
      kind: 'build', path: r.p, bytes: sizeOf(r.p), last: r.at, why: 'an old gate build, beyond the newest 2 in .studio/builds',
    }));
}

/** janitor.caches matches inside the main checkout and each lane copy; never a link, a .git, or a path in use. */
function cacheItems(root, caches, inUse) {
  if (!caches.length) return [];
  const bases = [root, ...dirsOf(path.join(root, '.lanes')).filter(isLaneName)];
  const seen = new Set(); const out = [];
  for (const base of bases) {
    for (const pat of caches) {
      for (const p of cacheMatches(base, pat)) {
        if (seen.has(p)) continue;
        seen.add(p);
        const r = relOf(root, p);
        if (/^(\.studio|\.git)(\/|$)/.test(r) || !isInside(p, base) || inUse?.(p)) continue;
        let st; try { st = fs.lstatSync(p); } catch { continue; }
        if (st.isSymbolicLink()) continue;
        const last = st.isDirectory() ? newestMtime(p) : st.mtimeMs;
        out.push({ kind: 'cache', path: p, bytes: sizeOf(p), last, why: `a cache (janitor.caches: ${pat}), re-creatable` });
      }
    }
  }
  return out.sort((a, b) => a.last - b.last);
}

/**
 * Under pressure: what to remove, in order: engine build folders (failed or crashed first, build-cleanup.mjs), orphaned
 * work-copy engine caches (worktree-cache.mjs), stale lane copies (laneProposals' rules: nothing unlanded, uncommitted,
 * held or running), old gate builds, configured caches; each class oldest first; planned until the bytes cover the gap.
 * Above the floor: nothing. Returns { items, bytes, gapGb }.
 */
export async function pressurePlan({
  root = studioRoot(), env = process.env, now = Date.now(), freeGb, floorGb, cfg = janitorGameCfg(root), deps = {},
} = {}) {
  const gap = (floorGb - freeGb) * 1024 ** 3;
  const inUse = deps.inUse || (() => false);
  const lanes = (await lanesNow(root, env, now, deps)).filter((l) => l.stale)
    .sort((a, b) => a.last - b.last)
    .map((l) => ({ kind: 'lane', path: l.dir, agent: l.agent, bytes: l.bytes || sizeOf(l.dir), last: l.last, why: l.why }));
  const engineBuilds = pressureItems(root).filter((b) => !inUse(b.path));
  const old = buildItems(root, inUse).sort((a, b) => a.last - b.last);
  const wtCaches = (await orphanCaches({ root, worktrees: deps.worktrees, deps })).filter((c) => !inUse(c.path))
    .map((c) => ({ ...c, kind: 'worktree-cache' }));
  const candidates = [...engineBuilds, ...wtCaches, ...lanes, ...old, ...cacheItems(root, cfg.caches, inUse)];
  const items = []; let bytes = 0;
  for (const c of candidates) {
    if (bytes >= gap) break;
    items.push(c); bytes += c.bytes;
  }
  return { items, bytes, gapGb: gap / 1024 ** 3 };
}

/** The real claims for a pressure pass: a lane a session works in, a locked path:<dir> claim. Lane removal: its own remover. */
async function pressureDeps(root) {
  const wt = await import('./worktree.mjs');
  let claims = [];
  try { claims = (await import('./lock.mjs')).listLocks(); } catch { claims = []; }
  const claimDirs = claims.filter((l) => String(l.key).startsWith('path:'))
    .map((l) => path.resolve(root, String(l.key).slice(5)));
  return {
    freeGb: () => freeDiskGb(root),
    inUse: (p) => {
      const rel = path.relative(root, p).split(path.sep);
      const laneKey = rel[0] === '.lanes' && rel[1] === 'engine' && rel[2]
        ? `engine/${rel[2]}` : rel[0] === '.lanes' ? rel[1] : null;
      if (laneKey) { try { if (wt.laneLive(laneKey, root).live) return true; } catch { return true; } }
      return claimDirs.some((c) => isInside(p, c));
    },
    removeLane: (agent) => wt.removeLaneCopy(agent, { keepBranch: true }),
  };
}

/** Remove one planned item. 'removed', or { why } when it is skipped or fails. */
async function removeOne(it, { root, env, d }) {
  if (it.kind === 'lane') {
    const again = (await lanesNow(root, env, Date.now(), d)).find((x) => x.agent === it.agent);
    if (!again?.stale) return { why: 'no longer stale' };
    d.removeLane(it.agent);
  } else {
    if (d.inUse(it.path) || isLink(it.path)) return { why: 'in use' };
    fs.rmSync(it.path, { recursive: true, force: true, maxRetries: 2, retryDelay: 200 });
  }
  return fs.existsSync(it.path) ? { why: 'could not remove it' } : 'removed';
}

/** Under pressure: the plan removed in order, re-measured after each removal, until free disk is back over the floor. */
async function removeUnderPressure({ root, env, now, freeGbBefore, fl, cfg, d, freeOf }) {
  const removed = []; const failed = []; const kinds = {}; let bytes = 0;
  const plan = await pressurePlan({ root, env, now, freeGb: freeGbBefore, floorGb: fl.floorGb, cfg, deps: d });
  for (const it of plan.items) {
    const f = freeOf();
    if (Number.isFinite(f) && f >= fl.floorGb) break;
    const rel = relOf(root, it.path);
    try {
      const r = await removeOne(it, { root, env, d });
      if (r !== 'removed') { failed.push({ path: rel, why: r.why }); continue; }
      removed.push(it); bytes += it.bytes; kinds[it.kind] = (kinds[it.kind] || 0) + 1;
    } catch (err) { failed.push({ path: rel, why: String(err?.message || err).slice(0, 200) }); }
  }
  return { removed, failed, kinds, bytes };
}

/** The one studio.janitor event of a pass that removed something or found the disk under pressure. */
function passEvent({ d, record, freeGbBefore, freeGbAfter, fl, removed, bytes, pressure, kinds }) {
  const free = Math.round(freeGbBefore * 10) / 10;
  const msg = pressure
    ? `Disk is under its floor (${free} GB free, ${fl.floorGb} GB wanted): removed ${removed.length} item(s), ${human(bytes)}.`
    : `Disk is above its floor; the routine plan removed ${removed.length} item(s), ${human(bytes)}.`;
  try {
    (d.emit || emitEvent)({
      type: 'studio.janitor',
      agent: 'janitor',
      status: pressure ? 'warn' : 'ok',
      msg: msg.slice(0, 400),
      meta: {
        freeGbBefore, freeGbAfter, floorGb: fl.floorGb, removed: removed.length, bytes, pressure, kinds,
        ...(fl.missing ? { telemetry: TELEMETRY } : {}),
      },
    });
  } catch { /* an event, never a crash */ }
}

/**
 * The standing trigger (the supervisor calls it): at most once per `every` ms, its last run kept in .studio/janitor.json.
 * Off with STUDIO_JANITOR=off. Above the floor: the existing safe plan (runJanitor --yes --auto). Under the floor: the
 * pressure plan, removed in order and re-measured after each removal, stopping once free disk is back over the floor.
 * One studio.janitor event when something went or the disk is under pressure. Returns the record.
 */
export async function janitorPass({ root = studioRoot(), env = process.env, now = Date.now(), every = 30 * 60000, deps = {} } = {}) {
  if (isOff(env.STUDIO_JANITOR)) return { off: true };
  const file = path.join(root, '.studio', 'janitor.json');
  const at = Date.parse(readJson(file)?.at || '') || 0;
  if (at && now >= at && now - at < every) return { skipped: true, at: new Date(at).toISOString() };
  const cfg = janitorGameCfg(root);
  const fl = diskFloorGb({ root, cfg, measure: deps.measure });
  const d = { ...(await pressureDeps(root)), ...deps };
  const freeOf = () => { try { return d.freeGb(); } catch { return null; } };
  const freeGbBefore = freeOf();
  const pressure = Number.isFinite(freeGbBefore) && freeGbBefore < fl.floorGb;
  let removed = []; let failed = []; let kinds = {}; let bytes = 0;
  const r = await runJanitor({ root, env, yes: true, auto: true, emit: () => {} });
  for (const it of r.deleted || []) { removed.push(it); kinds[it.kind] = (kinds[it.kind] || 0) + 1; }
  bytes = r.freed || 0;
  const afterRoutine = freeOf();
  if (pressure && (!Number.isFinite(afterRoutine) || afterRoutine < fl.floorGb)) {
    const p = await removeUnderPressure({
      root, env, now, freeGbBefore: afterRoutine ?? freeGbBefore, fl, cfg, d, freeOf,
    });
    removed.push(...p.removed); failed.push(...p.failed); bytes += p.bytes;
    for (const [k, v] of Object.entries(p.kinds)) kinds[k] = (kinds[k] || 0) + v;
  }
  const freeGbAfter = freeOf();
  const record = {
    at: new Date(now).toISOString(),
    freeGbBefore: freeGbBefore ?? null,
    freeGbAfter: freeGbAfter ?? null,
    floorGb: fl.floorGb,
    floorFrom: fl.from,
    removed: removed.length,
    bytes,
    kinds,
    failed,
    pressure,
    ...(fl.missing ? { telemetry: TELEMETRY } : {}),
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  } catch { /* next pass */ }
  if (removed.length || pressure) passEvent({ d, record, freeGbBefore, freeGbAfter, fl, removed, bytes, pressure, kinds });
  return record;
}
