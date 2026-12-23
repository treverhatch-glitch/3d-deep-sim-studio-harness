/**
 * harness/task-changes.mjs — what was done for a task: its commits (tagged "Studio-Task: <ID>" by the commit hook), the untagged
 * ones made since it was claimed, and files on disk not committed yet.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isEolOnlyLine } from './eol-only.mjs';
import { readRecentEvents, REPO_ROOT } from './event.mjs';
import { gitText } from './helpers.mjs';
import { coveringLock, listLocks } from './lock.mjs';

/** The harness's own records are nobody's work. */
export const BOOKKEEPING =
  /^(package-lock\.json$|\.studio\/|studio\/(NEXT\.md|CURRENT_TASK\.md|(?:pending-review|task-holds|proposed|decisions)\.jsonl?$|handoffs\/|logs\/))/;
const LOG =
  '--format=%x1e%H%x09%ct%x09%(trailers:key=Studio-Task,valueonly,separator=%x2C)%x09%(trailers:key=Studio-Model,valueonly,separator=%x2C)';
const ENDS = ['task.done', 'task.forced', 'task.reopened'];

/** When work on it began: its first claim since it was last finished or reopened, else when it was added. */
export function startedAt(id) {
  let [added, first, end] = [0, 0, 0];
  for (const e of readRecentEvents(20000)) {
    if (e.task !== id) continue;
    const at = Date.parse(e.ts) || 0;
    if (e.type === 'task.added') added ||= at;
    else if (ENDS.includes(e.type)) {
      first = 0;
      end = at;
    } else if (e.type === 'task.start') first ||= at;
  }
  return first || end || added;
}
/** The commit it was claimed on. */
export function taskBase(id) {
  let base = null;
  for (const e of readRecentEvents(20000))
    if (e.task === id) {
      if (ENDS.includes(e.type)) base = null;
      else if (e.type === 'task.start') base ||= e.meta?.head || null;
    }
  return base;
}

/** Commits, newest first: [{ hash, at, tasks, model, files }]. */
export const commitsOf = (args = ['-n3000'], root = REPO_ROOT) =>
  gitText(root, 'log', LOG, '--name-only', ...args)
    .split('\x1e')
    .slice(1)
    .map((block) => {
      const [head, ...names] = block.trim().split('\n');
      const [hash, ct, tasks, model] = head.split('\t');
      return {
        hash,
        at: Number(ct) * 1000,
        tasks: (tasks || '')
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
        model: model || '',
        files: names.filter((n) => n && !BOOKKEEPING.test(n)),
      };
    });
/** A task's own tagged commits on this branch, or on any other when this one has none. */
export function taggedCommits(id, root = REPO_ROOT) {
  const mine = (args) => commitsOf(args, root).filter((c) => c.tasks.includes(id));
  const here = mine(['-n3000']);
  return here.length ? here : mine(['--all', `--grep=Studio-Task: .*${id}`]);
}

/** { files, commits, lastAt, last }: every change that counts as this task's. since: ms. */
export function taskChanges(id, since = startedAt(id)) {
  const base = taskBase(id);
  const after = base ? new Set(gitText(REPO_ROOT, 'rev-list', `${base}..HEAD`).split('\n')) : null;
  const files = new Set();
  let last = null;
  const saw = (at, file, commit = '') => {
    files.add(file);
    if (at >= (last?.at || 0)) last = { at, file, commit };
  };
  const commits = commitsOf().filter(
    (c) => c.files.length && (c.tasks.length ? c.tasks.includes(id) : after ? after.has(c.hash) : c.at >= since),
  );
  for (const c of commits) for (const f of c.files) saw(c.at, f, c.hash);
  const locks = listLocks();
  const owner = locks.find((l) => l.key === `task:${id}`)?.owner;
  for (const line of gitText(REPO_ROOT, 'status', '--porcelain').split('\n').filter(Boolean)) {
    const f = line.slice(3).replace(/^"|"$/g, '').split(' -> ').pop();
    const held = coveringLock(f, locks);
    const at = fs.statSync(path.join(REPO_ROOT, f), { throwIfNoEntry: false })?.mtimeMs || 0;
    if (!BOOKKEEPING.test(f) && at >= since && !(held && held.owner !== owner) && !isEolOnlyLine(REPO_ROOT, line)) saw(at, f);
  }
  return { files: [...files], commits, lastAt: last?.at || 0, last };
}
