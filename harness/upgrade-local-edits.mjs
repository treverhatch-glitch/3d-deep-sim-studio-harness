/**
 * harness/upgrade-local-edits.mjs — which uncommitted edits of a studio an update keeps, and which it would collide with.
 *
 * `localEdits({ root, sha, git })` reads `git status` and the update's own changes (merge-base..sha) and sorts every
 * uncommitted edit: kept (the update does not touch it) or collide (a tracked file with an uncommitted change that the
 * update also changes, or an untracked path the update adds). Board files are left out: the upgrade commits them itself.
 * It only reads. The upgrade never stashes or discards a local edit; on a collision the person commits or sets it aside.
 * No edit: a local side that is the merge base's version, the update's own, or one the update's history holds only after the
 * merge base (a forward copy). An upstream version from before the base is the studio's choice (a revert): kept and named.
 */
import fs from 'node:fs';
import path from 'node:path';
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

/**
 * The blobs `file` ever had in the history of `sha`, the update being merged. A remote's other branches do not count: the
 * studio pushes its own work there, and an edit found on one of them would pass as the update's. null: git could not say.
 */
function upstreamBlobs({ root, sha, file, git }) {
  const raw = ['--format=', '--raw', '--no-abbrev', '--no-renames'];
  const r = git(['log', '-m', '--full-history', ...raw, sha, '--', `:(top,literal)${file}`], root);
  if (r.status !== 0) return null;
  const blobs = String(r.stdout).split('\n').map((l) => l.match(/^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) /)?.[1]);
  return new Set(blobs.filter((b) => b && !/^0+$/.test(b)));
}

const blobAt = ({ root, rev, file, git }) => {
  const r = rev ? git(['rev-parse', '--verify', '--quiet', `${rev}:${file}`], root) : { status: 1 };
  return r.status === 0 ? String(r.stdout).trim() : '';
};
const mergeBase = ({ root, sha, git }) => {
  const r = git(['merge-base', 'HEAD', sha], root);
  return r.status === 0 ? String(r.stdout).trim() : '';
};

const REVERT = 'local revert to an earlier upstream version';
/**
 * Where the update's history holds `blob` at `file`: 'forward' (only after the merge base), 'revert' (at the base or before
 * it, also when it came back later), or '' (nowhere, no merge base, or git could not say: then it counts as an edit).
 */
function upstreamKind({ root, sha, base, file, blob, git }) {
  if (!blob || !base) return '';
  const [old, all] = [base, sha].map((rev) => upstreamBlobs({ root, sha: rev, file, git }));
  if (!old || !all) return '';
  return old.has(blob) ? 'revert' : all.has(blob) ? 'forward' : '';
}

/** The blob git would store for the uncommitted `file` (line ends as the checkout converts them), '' for no plain file. */
function workBlob({ root, file, git }) {
  if (!fs.lstatSync(path.join(root, file), { throwIfNoEntry: false })?.isFile()) return '';
  const h = git(['hash-object', '--', file], root);
  return h.status === 0 ? String(h.stdout).trim() : '';
}

/**
 * May the uncommitted `file` step aside? With nothing staged: when it is the update's own version, or a forward copy over a
 * file the studio has no commit of its own on (else the checkout would bring that commit's edit back in its place).
 */
function isCopy({ root, sha, base, file, blob, git }) {
  if (!blob || git(['diff', '--cached', '--quiet', '--', `:(top,literal)${file}`], root).status !== 0) return false;
  const at = (rev) => blobAt({ root, rev, file, git });
  return blob === at(sha) || (at('HEAD') === at(base) && upstreamKind({ root, sha, base, file, blob, git }) === 'forward');
}

/**
 * Settles the conflicts of a merge of `sha` whose local side is no edit (the merge base's version, the update's own, a
 * forward copy): the update's side is taken (its deletion too). Every other path stays in conflict; a revert is named.
 * The local side of a settled one is on the upgrade's backup branch. { resolved: [path], left: [path], lines }.
 */
export function resolveKnownBlobs({ root, sha, files = [], board = [], git = defaultGit } = {}) {
  const resolved = []; const left = []; const lines = [];
  const base = files.length ? mergeBase({ root, sha, git }) : '';
  for (const file of files) {
    const spec = `:(top,literal)${file}`;
    const rows = String(git(['ls-files', '-u', '-z', '--', spec], root).stdout).split('\0').filter(Boolean);
    const stage = Object.fromEntries(rows.map((l) => l.split('\t')[0].split(' ')).map(([, blob, n]) => [n, blob]));
    const blob = isBoard(file, board) ? '' : stage[2];
    const unchanged = Boolean(blob) && blob === blobAt({ root, rev: base, file, git });
    const kind = unchanged || !blob ? '' : blob === stage[3] ? 'forward' : upstreamKind({ root, sha, base, file, blob, git });
    const steps = stage[3] ? [['checkout', '--theirs', '--', spec], ['add', '--', spec]] : [['rm', '-q', '-f', '--', spec]];
    if ((unchanged || kind === 'forward') && steps.every((a) => git(a, root).status === 0)) {
      resolved.push(file);
      const why = unchanged ? 'not changed here' : 'already an upstream version';
      lines.push(`[upgrade] ${file}: conflict settled with the update's side (${why}; the local one is on the backup branch).`);
      continue;
    }
    left.push(file);
    if (kind === 'revert') lines.push(`[upgrade] ${file}: kept as a local edit (${REVERT}).`);
  }
  return { resolved, left, lines };
}

/** Plain sentences for the person: what stays as it is, and on a collision the files and the two ways out. */
function sentences({ kept, collide, counts, notes }) {
  const lines = [];
  if (collide.tracked.length || collide.untracked.length) {
    lines.push('[upgrade] Local edits collide with this update, so nothing was changed (no board commit, no backup branch, no merge):');
    const as = (f) => (notes[f] ? `; ${notes[f]}` : '');
    for (const f of collide.tracked) lines.push(`  ${f}  (uncommitted change here, and the update changes this file too${as(f)})`);
    for (const f of collide.untracked) lines.push(`  ${f}  (untracked here, and the update adds a file at this path${as(f)})`);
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
 * -> { kept: { tracked, untracked (first 20) }, counts: { tracked, untracked }, collide: { tracked, untracked }, copies, lines, error? }.
 * copies: colliding files that are no edit (isCopy) ({ tracked, untracked }).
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
  const base = mergeBase({ root, sha, git });
  const df = git(['diff', '--name-status', '-z', '-M', base || 'HEAD', sha], root);
  if (df.status !== 0) {
    const error = `git diff failed (${String(df.stderr || df.status).trim().slice(0, 120)})`;
    const lines = [`[upgrade] Could not read what the update changes (${error}); git itself refuses a merge that overwrites one.`];
    return { ...empty, error, lines };
  }
  const up = parseUpdate(df.stdout);
  const tracked = [...new Set(local.tracked)].filter((f) => !isBoard(f, board));
  const untracked = local.untracked.filter((f) => !isBoard(f, board));
  const hit = { tracked: tracked.filter((f) => up.changed.has(f)), untracked: untracked.filter((f) => up.added.has(f)) };
  const blobs = Object.fromEntries([...hit.tracked, ...hit.untracked].map((file) => [file, workBlob({ root, file, git })]));
  const same = (file) => isCopy({ root, sha, base, file, blob: blobs[file], git });
  const copies = { tracked: hit.tracked.filter(same), untracked: hit.untracked.filter(same) };
  const collide = Object.fromEntries(Object.entries(hit).map(([k, list]) => [k, list.filter((f) => !copies[k].includes(f))]));
  const notes = Object.fromEntries([...collide.tracked, ...collide.untracked]
    .filter((file) => upstreamKind({ root, sha, base, file, blob: blobs[file], git }) === 'revert')
    .map((file) => [file, REVERT]));
  const keptTracked = tracked.filter((f) => !up.changed.has(f));
  const keptUntracked = untracked.filter((f) => !up.added.has(f));
  const kept = { tracked: keptTracked, untracked: keptUntracked.slice(0, NAMES) };
  const counts = { tracked: keptTracked.length, untracked: keptUntracked.length };
  return { kept, counts, collide, copies, lines: sentences({ kept, collide, counts, notes }) };
}

/** Keeps an uncommitted file's content as refs/studio/upgrade-saved/<name>-<blob>: the backup branch holds only commits. */
function saveCopy({ root, file, git }) {
  const w = git(['hash-object', '-w', '--', file], root);
  const blob = String(w.stdout).trim();
  const ref = `refs/studio/upgrade-saved/${file.replace(/[^\w-]/g, '-')}-${blob.slice(0, 8)}`;
  return w.status === 0 && blob && git(['update-ref', ref, blob], root).status === 0 ? ref : '';
}

/** Puts each copy of an upstream version out of the merge's way, saved first. {} or { stop: why }. */
function dropCopies({ root, copies, lines, git = defaultGit }) {
  const saved = {};
  for (const f of [...copies.tracked, ...copies.untracked]) {
    saved[f] = saveCopy({ root, file: f, git });
    if (!saved[f]) return { stop: `could not save ${f} before the merge, so it was left as it is` };
  }
  for (const f of copies.tracked) {
    const r = git(['checkout', 'HEAD', '--', `:(top,literal)${f}`], root);
    if (r.status !== 0) return { stop: `could not put ${f} back as committed (${String(r.stderr).trim().slice(0, 120)})` };
  }
  for (const f of copies.untracked) fs.rmSync(path.join(root, f));
  for (const f of [...copies.tracked, ...copies.untracked]) {
    lines.push(`[upgrade] ${f}: the uncommitted copy is already an upstream version; the update's own takes its place`
      + ` (saved as ${saved[f]}).`);
  }
  return {};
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
  if (!n) return { meta, ...dropCopies({ root, copies: r.copies, lines, git }) };
  const names = listOf([...r.collide.tracked, ...r.collide.untracked]);
  return { meta, stop: `${n} local edit(s) collide with the update: ${names}. Nothing was committed, merged or backed up.` };
}
