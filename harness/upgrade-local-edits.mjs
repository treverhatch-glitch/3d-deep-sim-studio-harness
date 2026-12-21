/**
 * harness/upgrade-local-edits.mjs — which uncommitted edits of a studio an update keeps, and which it would collide with.
 *
 * `localEdits({ root, sha, git })` reads `git status` and the update's own changes (merge-base..sha) and sorts every
 * uncommitted edit: kept (the update does not touch it) or collide (a tracked file with an uncommitted change that the
 * update also changes, or an untracked path the update adds). Board files are left out: the upgrade commits them itself.
 * It only reads. The upgrade never stashes or discards a local edit; on a collision the person commits or sets it aside.
 */
import { spawnSync } from 'node:child_process';

const NAMES = 20;
const defaultGit = (args, cwd) => spawnSync('git', ['-c', 'core.quotePath=false', ...args], {
  windowsHide: true, cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
});
const norm = (p) => String(p).replace(/\\/g, '/');
const listOf = (names, n = NAMES) => `${names.slice(0, n).join(', ')}${names.length > n ? ` and ${names.length - n} more` : ''}`;

/** `git status --porcelain=v1 -z` -> { tracked: [paths], untracked: [paths] } (a rename counts both its paths), or null. */
function parseStatus(text) {
  const parts = String(text).split('\0');
  const tracked = [];
  const untracked = [];
  for (let i = 0; i < parts.length; i++) {
    const e = parts[i];
    if (e.length < 4) continue;
    const xy = e.slice(0, 2);
    const file = norm(e.slice(3));
    if (xy === '??') { untracked.push(file); continue; }
    tracked.push(file);
    if (/[RC]/.test(xy) && parts[i + 1]) tracked.push(norm(parts[++i]));
  }
  return { tracked, untracked };
}

/** `git diff --name-status -z -M` -> { changed: Set of every path touched, added: Set of paths the update creates }. */
function parseUpdate(text) {
  const parts = String(text).split('\0');
  const changed = new Set();
  const added = new Set();
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i];
    if (!st) continue;
    if (/^[RC]/.test(st)) {
      const from = norm(parts[++i]);
      const to = norm(parts[++i]);
      changed.add(from); changed.add(to); added.add(to);
    } else {
      const f = norm(parts[++i]);
      changed.add(f);
      if (st[0] === 'A') added.add(f);
    }
  }
  return { changed, added };
}

const isBoard = (f, board) => board.some((b) => f === b || f.startsWith(`${b.replace(/\/+$/, '')}/`));

/** Plain sentences for the person: what stays as it is, and on a collision the files and the two ways out. */
function sentences({ kept, collide, counts }) {
  const lines = [];
  if (collide.tracked.length || collide.untracked.length) {
    lines.push('[upgrade] Local edits collide with this update, so nothing was changed (no board commit, no backup branch, no merge):');
    for (const f of collide.tracked) lines.push(`  ${f}  (uncommitted change here, and the update changes this file too)`);
    for (const f of collide.untracked) lines.push(`  ${f}  (untracked here, and the update adds a file at this path)`);
    lines.push('[upgrade] Two ways out: commit these files first (then the merge combines them with the update),');
    lines.push('[upgrade] or put them aside by hand (move or copy them out of the checkout).');
    lines.push('[upgrade] The upgrade never stashes or discards a local edit. Run the same command again once they are dealt with.');
  }
  if (counts.tracked || counts.untracked) {
    const parts = [];
    if (counts.tracked) parts.push(`${counts.tracked} tracked file(s) with uncommitted changes (${listOf(kept.tracked)})`);
    if (counts.untracked) parts.push(`${counts.untracked} untracked file(s) (${listOf(kept.untracked)})`);
    lines.push(`[upgrade] Local edits that stay exactly as they are (this update touches none of them): ${parts.join('; ')}.`);
  }
  return lines;
}

/**
 * -> { kept: { tracked, untracked (first 20) }, counts: { tracked, untracked }, collide: { tracked, untracked }, lines, error? }.
 * `git(args, cwd)` returns { status, stdout }; `board` lists the board paths to leave out.
 */
export function localEdits({ root, sha, git = defaultGit, board = [] } = {}) {
  const empty = { kept: { tracked: [], untracked: [] }, counts: { tracked: 0, untracked: 0 }, collide: { tracked: [], untracked: [] } };
  const st = git(['status', '--porcelain=v1', '-z', '--untracked-files=all'], root);
  if (st.status !== 0) {
    const error = `git status failed (${String(st.stderr || st.status).trim().slice(0, 120)})`;
    const lines = [`[upgrade] Could not read the local edits (${error}); git itself will refuse a merge that would overwrite one.`];
    return { ...empty, error, lines };
  }
  const local = parseStatus(st.stdout);
  const mb = git(['merge-base', 'HEAD', sha], root);
  const base = mb.status === 0 && String(mb.stdout).trim() ? String(mb.stdout).trim() : 'HEAD';
  const df = git(['diff', '--name-status', '-z', '-M', base, sha], root);
  if (df.status !== 0) {
    const error = `git diff failed (${String(df.stderr || df.status).trim().slice(0, 120)})`;
    const lines = [`[upgrade] Could not read what the update changes (${error}); git itself refuses a merge that overwrites one.`];
    return { ...empty, error, lines };
  }
  const up = parseUpdate(df.stdout);
  const tracked = [...new Set(local.tracked)].filter((f) => !isBoard(f, board));
  const untracked = local.untracked.filter((f) => !isBoard(f, board));
  const collide = { tracked: tracked.filter((f) => up.changed.has(f)), untracked: untracked.filter((f) => up.added.has(f)) };
  const keptTracked = tracked.filter((f) => !up.changed.has(f));
  const keptUntracked = untracked.filter((f) => !up.added.has(f));
  const kept = { tracked: keptTracked, untracked: keptUntracked.slice(0, NAMES) };
  const counts = { tracked: keptTracked.length, untracked: keptUntracked.length };
  return { kept, counts, collide, lines: sentences({ kept, collide, counts }) };
}

/**
 * The guard's one call: runs localEdits, pushes its sentences onto `lines`, and returns
 * { stop?: why, meta: { tracked, untracked } } (stop only on a collision; meta counts the kept edits).
 */
export function localEditsGate({ root, sha, lines, board, git } = {}) {
  const r = localEdits({ root, sha, git, board });
  lines.push(...r.lines);
  const meta = { tracked: r.counts.tracked, untracked: r.counts.untracked };
  if (r.error) {
    return { meta, stop: `could not inspect local edits (${r.error}). Nothing was committed, merged or backed up.` };
  }
  const n = r.collide.tracked.length + r.collide.untracked.length;
  if (!n) return { meta };
  const names = listOf([...r.collide.tracked, ...r.collide.untracked]);
  return { meta, stop: `${n} local edit(s) collide with the update: ${names}. Nothing was committed, merged or backed up.` };
}
