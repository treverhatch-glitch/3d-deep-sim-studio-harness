/**
 * harness/lane-paths.mjs — pure helpers for the paths and working directory of a launched session.
 * exactCasePath: a repo-relative path with each existing segment in its on-disk casing (an aider session on a
 * case-sensitive copy of a case-insensitive project would otherwise write a second, lowercase tree).
 * sessionDirFor: the folder a session starts in; an aider session on an engine track starts in its engine lane worktree.
 */
import fs from 'node:fs';
import path from 'node:path';

const ENGINE_TRACK_RE = /^engine:[a-z][a-z0-9-]{1,30}$/;

/** The entry of `dir` that is `seg`: the exact name first, else the first case-insensitive match in sorted order, or null. */
function entryFor(dir, seg) {
  let names;
  try { names = fs.readdirSync(dir).sort(); } catch { return null; }
  if (names.includes(seg)) return seg;
  const low = seg.toLowerCase();
  return names.find((n) => n.toLowerCase() === low) || null;
}

/**
 * The repo-relative path with each segment in its on-disk casing; a region suffix (`file#name`) is kept as it is.
 * Segments that do not exist keep the casing given, under the exact-case parent. Absolute paths and paths with `..`
 * segments are returned unchanged (refused).
 */
export function exactCasePath(root, rel) {
  const raw = String(rel ?? '');
  const hash = raw.indexOf('#');
  const body = hash >= 0 ? raw.slice(0, hash) : raw;
  const suffix = hash >= 0 ? raw.slice(hash) : '';
  const posix = body.replace(/\\/g, '/');
  if (path.isAbsolute(posix) || posix.split('/').includes('..')) return raw;
  const segs = posix.split('/').filter((s) => s !== '' && s !== '.');
  const out = [];
  let dir = root;
  let onDisk = true;
  for (const seg of segs) {
    let name = seg;
    if (onDisk) {
      const hit = entryFor(dir, seg);
      if (hit) { name = hit; dir = path.join(dir, hit); } else onDisk = false;
    }
    out.push(name);
  }
  return out.join('/') + suffix;
}

/** exactCasePath over a list, same order. */
export function exactCasePaths(root, list) {
  return (list || []).map((p) => exactCasePath(root, p));
}

/**
 * The folder a session starts in. An aider session on an engine track gets its engine lane worktree (laneDir) when one
 * exists; every other session keeps its lane copy, or the main checkout when it has none.
 */
export function sessionDirFor({ aider = false, track = null, laneDir = null, copyDir = null, mainRoot }) {
  if (aider === true && ENGINE_TRACK_RE.test(String(track || '')) && laneDir) return laneDir;
  return copyDir || mainRoot;
}
