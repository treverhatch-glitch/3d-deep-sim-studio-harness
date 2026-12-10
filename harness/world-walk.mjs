/**
 * harness/world-walk.mjs — one run of the walkable gate (docs/WORLD.md): read the game's nav file, check it
 * (harness/walkable.mjs) against the map from before (--before, else the level's last passing record), draw the map
 * (harness/walkable-map.mjs) and keep the record in .studio/world/walk/<level>/<time>/ (map.png, nav.json, before.json,
 * numbers.json: on a failure, that folder is the bundle). A run that does not fail becomes the level's last passing
 * record. A failure files one board task for the level's lane, the way a playthrough finding is filed.
 * Settings: studio/world.json (no file: the gate does nothing).
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { isObj, relPosix } from './helpers.mjs';
import { analyse, judge, walkLimits } from './walkable.mjs';
import { drawMap } from './walkable-map.mjs';

export const WORLD_REL = 'studio/world.json';
export const WALK_DIR_REL = '.studio/world/walk';
const KEEP = 10;

/** studio/world.json: { exists, nav, walk: { strict, limits }, levels, presets }. */
export function worldConfig(root = REPO_ROOT) {
  const own = readJson(path.join(root, WORLD_REL));
  const o = isObj(own) ? own : {};
  const levels = (Array.isArray(o.levels) ? o.levels : []).filter((l) => isObj(l) && typeof l.name === 'string')
    .map((l) => ({ ...l, paths: (Array.isArray(l.paths) ? l.paths : []).map((p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '')) }));
  return { exists: isObj(own), nav: isObj(o.nav) ? o.nav : {}, walk: { strict: o.walk?.strict === true, limits: isObj(o.walk?.limits)
    ? o.walk.limits : {} }, levels, presets: isObj(o.presets) ? o.presets : {} };
}

const slug = (s) => String(s || 'level').replace(/[^\w.-]+/g, '-').slice(0, 60) || 'level';
export const levelDir = (root, level) => path.join(root, WALK_DIR_REL, slug(level));
const lastPassFile = (root, level) => path.join(levelDir(root, level), 'last-pass.json');

function newRecordDir(root, level) {
  const base = levelDir(root, level);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  let dir = path.join(base, stamp);
  for (let k = 2; fs.existsSync(dir); k++) dir = path.join(base, `${stamp}-${k}`);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const old = fs.readdirSync(base, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    for (const d of old.slice(0, Math.max(0, old.length - KEEP))) fs.rmSync(path.join(base, d), { recursive: true, force: true });
  } catch { /* the next run prunes */ }
  return dir;
}

const readNav = (file) => {
  try { return { nav: JSON.parse(fs.readFileSync(file, 'utf8')) }; }
  catch (e) { return { error: `${file}: ${e.code === 'ENOENT' ? 'no such file' : e.message}` }; }
};

/** One walk: the result the CLI prints ({ code, status, ... }). fileTask false: no board task (a playthrough files its own). */
export function walkOnce({ navFile, level, beforeFile = null, radius = null, root = REPO_ROOT, fileTask = true, by = 'walkable' }) {
  const cfg = worldConfig(root);
  const lv = cfg.levels.find((l) => l.name === level) || null;
  const got = readNav(navFile);
  if (got.error) return { code: 2, status: 'error', level, error: got.error };
  const nav = got.nav;
  const R = radius !== null && radius !== undefined ? Number(radius) : Number(nav.agent?.radius);
  if (!(R > 0)) return { code: 2, status: 'error', level, error: 'no agent radius: set agent.radius in the nav file or pass --radius' };
  const limits = walkLimits(cfg.walk.limits, R);
  const lastPass = lastPassFile(root, level);
  const beforePath = beforeFile || (fs.existsSync(lastPass) ? lastPass : null);
  const before = beforePath ? readNav(beforePath) : null;
  let a; let b = null; const notes = [];
  try { a = analyse(nav, R, { limits }); } catch (e) { return { code: 2, status: 'error', level, error: `${navFile}: ${e.message}` }; }
  if (before?.nav) {
    try { b = analyse(before.nav, R, { limits }); } catch (e) { notes.push(`the map from before could not be read: ${e.message}`); }
  }
  else if (before?.error) notes.push(`the map from before could not be read: ${before.error}`);
  const j = judge(nav, a, { before: b, limits, strict: cfg.walk.strict });
  const dir = newRecordDir(root, level);
  const marks = drawMap(a, j.marks, path.join(dir, 'map.png'));
  const status = j.failures.length ? 'fail' : j.warnings.length || notes.length ? 'warn' : 'pass';
  const out = {
    code: status === 'fail' ? 1 : 0, ok: status !== 'fail', status, level, radius: R, strict: cfg.walk.strict, limits,
    nav: relPosix(root, path.resolve(navFile)), before: beforePath ? relPosix(root, path.resolve(beforePath)) : null,
    points: a.points.map((p) => ({ name: p.name, kind: p.kind, must: p.must ?? null, on: p.on })),
    pairs: a.pairs.map(({ path: _p, ...q }) => q), islands: a.islands, reachedArea: a.reachedArea, totalArea: a.totalArea,
    failures: j.failures, warnings: [...j.warnings, ...notes], compare: j.compare, marks,
    map: relPosix(root, path.join(dir, 'map.png')), bundle: relPosix(root, dir), task: null,
  };
  fs.copyFileSync(navFile, path.join(dir, 'nav.json'));
  if (before?.nav) fs.copyFileSync(beforePath, path.join(dir, 'before.json'));
  if (status !== 'fail') fs.copyFileSync(navFile, lastPass);
  if (status === 'fail' && fileTask) Object.assign(out, fileWalkTask(out, lv, by));
  writeJson(path.join(dir, 'numbers.json'), out);
  emitEvent({ type: 'world.walk', agent: by, status: status === 'fail' ? 'warn' : 'ok',
    msg: `Walk ${level}: ${status}${j.failures[0] ? `: ${j.failures[0]}` : ''}`.slice(0, 400),
    meta: { level, status, failures: j.failures.length, warnings: out.warnings.length, bundle: out.bundle, task: out.task } });
  return out;
}

let taskMod = null;
/** task.mjs is loaded once by the caller (loadTaskModule) before a run that may file a task. */
export async function loadTaskModule() { taskMod ||= await import('./task.mjs'); return taskMod; }

/** The board task for a failed walk (one open task per level): { task } or { task, matched } or { taskError }. */
function fileWalkTask(out, lv, by) {
  if (!taskMod) return { taskError: 'the board was not loaded' };
  const head = `Bug: walkable ${out.level}:`;
  const board = taskMod.parseNextQueue();
  const open = [...board.inProgress, ...board.backlog].find((t) => String(t.title || '').startsWith(head));
  if (open) return { task: open.id, matched: true };
  const title = `${head} ${out.failures[0]}`.slice(0, 220) + ` (bundle ${out.bundle})`;
  const t = taskMod.addTask({ title, role: 'builder', priority: 'P1', agent: by,
    meta: { type: 'bug', promoted: true, origin: 'harness', ...(lv?.paths?.length ? { paths: lv.paths } : {}),
      ...(lv?.lane ? { lane: lv.lane } : {}),
      walkable: { level: out.level, bundle: out.bundle } } });
  return t?.id ? { task: t.id } : { taskError: t?.message || 'not filed' };
}

/** The result as lines a person reads. */
export function walkLines(r) {
  if (r.status === 'error') return [`walk ${r.level}: ${r.error}`];
  const L = [`walk ${r.level}: ${r.status.toUpperCase()} (radius ${r.radius} m${r.before ? `, against ${r.before}` : ''}). Map: ${r.map}`];
  for (const q of r.pairs) {
    L.push(`  ${q.spawn} -> ${q.goal}${q.must ? ' (must)' : ''}: ${q.reachable ? `${q.length} m, narrowest gap ${q.gap === null ? 'open'
      : `${q.gapCapped ? 'over ' : ''}${q.gap} m`}` : 'cannot be reached'}`);
  }
  L.push(`  islands: ${Math.round(r.islands.share * 1000) / 10} % of ${r.totalArea} m2`);
  for (const f of r.failures) L.push(`FAIL: ${f}`);
  for (const w of r.warnings) L.push(`WARNING: ${w}`);
  if (r.task) L.push(`${r.matched ? 'Matches open task' : 'Filed task'} ${r.task} (bundle ${r.bundle}).`);
  if (r.taskError) L.push(`The task was not filed: ${r.taskError}`);
  return L;
}
