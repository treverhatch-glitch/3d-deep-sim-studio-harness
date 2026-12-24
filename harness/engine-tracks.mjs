/**
 * harness/engine-tracks.mjs — a game project beside the studio: its settings (studio/game.json engines.<name>), its git
 * repository, and which task works in it (.studio/engine/tasks.json: engine, branch, scope). Says what is; changes no project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, readRecentEvents } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { git } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';

const NAME = /^[a-z][a-z0-9-]{1,30}$/;
const LABELS = { unity: 'Unity', threejs: 'Three.js' };
export const engineOfTrack = (track) => /^engine:([a-z][a-z0-9-]{1,30})$/.exec(String(track || ''))?.[1] || null;
/** studio/game.json's engines, by name; names are plain words. */
export function enginesConfig(root = mainRoot()) {
  const all = readJson(path.join(root, 'studio', 'game.json'), {})?.engines || {};
  return Object.fromEntries(Object.entries(all).filter(([n, c]) => NAME.test(n) && c && typeof c === 'object'));
}
/** Engines something can land on, in name order. */
export const engineNames = (root = mainRoot()) =>
  Object.entries(enginesConfig(root))
    .filter(([, c]) => String(c.land || '').trim())
    .map(([n]) => n)
    .sort();
export const engineTarget = (name, { root = mainRoot() } = {}) => ({
  name,
  label: LABELS[name] || name,
  cfg: enginesConfig(root)[name] || {},
});

const isRepo = (dir) => fs.existsSync(dir) && git(dir, 'rev-parse', '--git-dir').status === 0;
/** The folder of the game's project: engines.<x>.folder or cwd, else engine/<game>. null when there is none. */
export function engineFolder(name, { root = mainRoot() } = {}) {
  const { cfg } = engineTarget(name, { root });
  const game = readJson(path.join(root, 'studio', 'game.json'), {})?.game;
  return (
    [cfg.folder, cfg.cwd, game && `engine/${game}`]
      .filter((d) => typeof d === 'string' && d.trim())
      .map((d) => path.resolve(root, d))
      .find((d) => fs.existsSync(d)) || null
  );
}
/** What the top of a game's project has: a Unity one, a Three.js one. */
const PROJECT = ['Assets', 'modules.json'];
/** The game's project folder, in this checkout (a lane copy has its own): the engine's own setting, else a project under engine/. */
export function projectDirOf(root = REPO_ROOT, engine = null) {
  const set = Object.entries(enginesConfig(root))
    .filter(([n]) => !engine || n === engine)
    .flatMap(([, c]) => [c.cwd, c.folder])
    .filter((d) => typeof d === 'string' && d.trim());
  const base = path.join(root, 'engine');
  const own = fs.existsSync(base)
    ? fs
        .readdirSync(base)
        .filter((n) => !/^[_.]/.test(n))
        .sort()
        .map((n) => path.join('engine', n))
    : [];
  return [...set, ...own].map((d) => path.resolve(root, d)).find((d) => PROJECT.some((f) => fs.existsSync(path.join(d, f)))) || null;
}
/** The project's git repository when it is one of its own, by a folder in it; null when its files are the studio's. */
export function engineRepo(name, { root = mainRoot() } = {}) {
  const { cfg } = engineTarget(name, { root });
  const top = (d) => path.resolve(String(git(d, 'rev-parse', '--path-format=absolute', '--git-common-dir').stdout || '').trim());
  const dir = [cfg.gateWorktree && path.resolve(root, cfg.gateWorktree), engineFolder(name, { root })].find((d) => d && isRepo(d));
  return dir && top(dir) !== top(root) ? dir : null;
}

const tasksFile = (root) => path.join(root, '.studio', 'engine', 'tasks.json');
export const readEngineTasks = (root = mainRoot()) => readJson(tasksFile(root), {}) || {};
/** A task's engine record ({ engine, track, branch?, scope? }), or null for the studio's own work. Older tasks: from their event. */
export function engineTask(id, { root = mainRoot() } = {}) {
  const rec = readEngineTasks(root)[id];
  if (rec) return rec.engine ? { task: id, ...rec } : null;
  const track = readRecentEvents(20000).findLast((e) => e.type === 'task.added' && e.task === id)?.meta?.track;
  const engine = engineOfTrack(track);
  return engine ? { task: id, engine, track } : null;
}
export function setEngineTask(id, patch, { root = mainRoot() } = {}) {
  const all = readEngineTasks(root);
  const engine = patch.engine || all[id]?.engine || engineTask(id, { root })?.engine || null;
  all[id] = { ...all[id], ...patch, engine, ...(engine ? { track: `engine:${engine}` } : {}), at: all[id]?.at || new Date().toISOString() };
  writeJson(tasksFile(root), all);
  return { task: id, ...all[id] };
}
