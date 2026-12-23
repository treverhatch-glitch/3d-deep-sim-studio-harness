#!/usr/bin/env node
/**
 * harness/auto-close.mjs — closes a task whose work is on the target already, with the commit that carries it. No owner
 * key: the proof is in git, and a doubt keeps the task open with its reason.
 *   landedProof({ root, task })   { landed, commit, how, why } over the task's branches (the studio's and its engine's)
 *   closeLanded({ root, task, by })   the proof, then the board's own reasons to stay open, then the close
 *   atDone(task, by, flags)       `task done` asks first: true when it closed here, else the normal done goes on
 *   landedPass({ root, act })     the Line Producer's cleanup pass (harness/dep-cleanup.mjs), every open task
 * Proof: every file the lane changed has the same bytes on the target (outputs.mjs carrierOf), or the lane has nothing
 * left to bring, a train said it landed the task and its commit there is not reverted. Either is newer than the task's
 * last reopen or landed slice. Unsaved files in the lane, a claim, a train, a hold or an open checklist item keep it open.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { emitEvent, getEventPaths, readRecentEvents, rolledEventFiles } from './event.mjs';
import { engineRepo, engineTarget, engineTask, worktreeOn } from './engine-tracks.mjs';
import { readJson, writeJsonQuiet } from './fsafe.mjs';
import { escapeRe, git, gitOut, short8, stdoutOf } from './helpers.mjs';
import { bringsNothing, gitMainRoot, mainRefOf } from './landed-content.mjs';
import { landings } from './landings.mjs';
import { release, status as lockStatus } from './lock.mjs';
import { carrierOf } from './pipelines/outputs.mjs';
import { inAnyTrain, readHolds } from './task-hold.mjs';
import { mainRoot } from './worktree.mjs';

const FILE = fileURLToPath(import.meta.url);
const CLOSE_EVENT = 'task.closed.already_done';
const REOPENED = /"type":"task\.(?:reopened|slice_landed)"/;
const cacheFile = (root) => path.join(root, '.studio', 'auto-close.json');

/** Where a task's work can be: [{ engine (null: the studio), repo, target, branch }]. */
function halvesOf(task, root) {
  const out = [];
  const web = readJson(path.join(root, '.studio', 'lane-branches.json'), {})?.[task];
  if (typeof web === 'string' && web) out.push({ engine: null, repo: gitMainRoot(root), target: mainRefOf(root), branch: web });
  const rec = engineTask(task, { root });
  const repo = rec?.branch ? engineRepo(rec.engine, { root }) : null;
  const target = repo ? engineTarget(rec.engine, { root })?.cfg?.target : null;
  if (target) out.push({ engine: rec.engine, repo, target: `refs/heads/${target}`, branch: rec.branch });
  return out;
}

/** When a rolled event file was closed (its name says so); now for the live one. */
const rolledAt = (f) => {
  const m = /-(\d{4}-\d{2}-\d{2}T)(\d{2})-(\d{2})-(\d{2})-\d{3}Z\.jsonl$/.exec(f);
  return m ? Date.parse(`${m[1]}${m[2]}:${m[3]}:${m[4]}Z`) : Infinity;
};

/** Was the task reopened, or did it land a slice, after `ms`? From its hand-off notes and the event files of that time. */
function sentBackAfter({ root, task, ms }) {
  const notes = path.join(root, 'studio', 'handoffs', `${task}.md`);
  const said = fs.existsSync(notes) ? fs.readFileSync(notes, 'utf8') : '';
  if ([...said.matchAll(/^## (\S+) · .*\(reopened\)\s*$/gm)].some(([, at]) => Date.parse(at) > ms)) return true;
  const { primary } = getEventPaths();
  const hit = (line) => {
    if (!REOPENED.test(line) || !line.includes(`"${task}"`)) return false;
    try {
      const e = JSON.parse(line);
      return e.task === task && Date.parse(e.ts) > ms;
    } catch { return true; /* a torn line about the task: a doubt */ }
  };
  return [primary, ...rolledEventFiles(primary)].filter((f) => rolledAt(f) > ms && fs.existsSync(f))
    .some((f) => fs.readFileSync(f, 'utf8').split('\n').some(hit));
}

/** Has a later commit of the target undone `commit` (a revert of it, of the merge that brought it, or a post-land revert)? */
function undone({ repo, tip, commit, task }) {
  const text = gitOut(repo, 'log', '--format=%B', `${commit}..${tip}`);
  if (new RegExp(`^Studio-Post-Land-Revert: ${escapeRe(task)}\\b`, 'm').test(text)) return true;
  const has = (c, rev) => git(repo, 'merge-base', '--is-ancestor', c, rev).status === 0;
  return [...text.matchAll(/This reverts commit ([0-9a-f]{7,40})/g)]
    .some(([, sha]) => has(commit, sha) && !has(commit, `${sha}^1`));
}

const timeOf = (repo, commit) => Number(gitOut(repo, 'show', '-s', '--format=%ct', commit)) * 1000;

/** The task's own newest commit on the target (its Studio-Task line, or its id first in the subject). */
function ownNewest({ repo, tip, task }) {
  const line = new RegExp(`^Studio-Task:[ \\t]*${escapeRe(task)}[ \\t]*$`, 'm');
  const text = gitOut(repo, 'log', '-50', '--format=%H%x1f%s%x1f%B%x1e', `--grep=${escapeRe(task)}`, tip);
  return text.split('\x1e').map((x) => x.trim().split('\x1f'))
    .find(([sha, subject, body]) => sha && (line.test(body) || subject.startsWith(`${task}:`) || subject.startsWith(`${task} `)))?.[0];
}

/** That commit, when a train said it landed the task and nothing undid it since; else null. */
function ownCommit({ root, repo, tip, task }) {
  const commit = ownNewest({ repo, tip, task });
  const ms = commit ? timeOf(repo, commit) : 0;
  if (!commit || !landings(readRecentEvents(20000), 'landed', { since: ms }).some((l) => l.task === task)) return null;
  return undone({ repo, tip, commit, task }) || sentBackAfter({ root, task, ms }) ? null : commit;
}

/** Files saved nowhere but in the lane's own folder. */
function unsaved(repo, branch) {
  const dir = worktreeOn(repo, branch);
  if (!dir) return '';
  const r = git(dir, 'status', '--porcelain');
  if (r.status !== 0) return `its lane copy could not be read (${dir})`;
  const files = r.stdout.split('\n').filter((l) => l && !/^.. "?(studio|\.studio|\.lanes)\//.test(l));
  return files.length ? `its lane copy has ${files.length} uncommitted file(s)` : '';
}

/**
 * One half: { state: 'landed' | 'open' | 'untouched' (no work of the task there), commit, how, why, settled }. settled: git
 * alone says so, so the answer stays the same until the branch or the target moves.
 */
function halfProof(half, { root, task }) {
  const { repo, target, branch } = half;
  const tip = target ? stdoutOf(git(repo, 'rev-parse', '--verify', '--quiet', `${target}^{commit}`)) : '';
  const head = stdoutOf(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
  if (!tip) return { state: 'open', why: 'the target branch is not there' };
  if (!head) return { state: 'untouched', why: `branch ${branch} is not there` };
  const dirty = unsaved(repo, branch);
  if (dirty) return { state: 'open', why: dirty };
  const base = stdoutOf(git(repo, 'merge-base', tip, head));
  if (!base) return { state: 'open', why: `${branch} and the target share no commit` };
  const c = base === head ? null : carrierOf(repo, { target: tip, base, head });
  const late = c && sentBackAfter({ root, task, ms: timeOf(repo, c.commit) });
  if (c && !late) return { state: 'landed', commit: c.commit, how: `the same bytes in ${c.files} file(s)` };
  const b = bringsNothing(repo, { base: tip, head });
  const why = late ? 'what landed is older than its last reopen'
    : b.how === 'patch' ? 'the same change was on the target once, and its files are not the same now' : b.why;
  if (!b.nothing || b.how === 'patch') return { state: 'open', settled: true, why: `${branch}: ${why}` };
  const own = ownCommit({ root, repo, tip, task });
  if (own) return { state: 'landed', commit: own, how: 'its own commits' };
  return { state: 'untouched', why: `no train landed work of ${task} from ${branch}` };
}

/** Is all of a task's work on the target? { landed, commit, how, repo, engine, why }. Never throws. */
export function landedProof({ root, task }) {
  const no = (why, settled = false) => ({ landed: false, commit: null, why, settled });
  try {
    if (!/^[A-Z]+-\d+$/.test(String(task))) return no('no task id');
    const halves = halvesOf(task, root);
    if (!halves.length) return no('no branch of it is on record');
    const rows = halves.map((h) => ({ ...h, ...halfProof(h, { root, task }) }));
    const left = rows.find((r) => r.state === 'open');
    if (left) return no(left.why, rows.some((r) => r.settled));
    const hit = rows.findLast((r) => r.state === 'landed');
    return hit ? { landed: true, commit: hit.commit, how: hit.how, repo: hit.repo, engine: hit.engine, why: '' } : no(rows[0].why);
  } catch (e) { return no(`it could not be checked: ${e.message}`); }
}

/** Why the board keeps a landed task open, or ''. */
async function boardKeeps(task, { by, done, holds = readHolds() }) {
  const h = holds[task] || {};
  const lock = lockStatus(`task:${task}`);
  if (lock.locked && lock.lock.owner !== by) return `${lock.lock.owner} has it claimed`;
  if (h.held || h.trainHold) return 'it is held';
  if (h.parked?.ownerOnly || h.parked?.reason === 'owner-only') return 'it is parked for the owner';
  const train = inAnyTrain(task);
  if (train) return train.why;
  return (await import('./task-checklist.mjs')).landingKeepsOpen(task, { holds, done }) || '';
}

/** The done-condition of the task on the commit's repository, or '' when it holds or there is none. */
async function conditionFails(task, p) {
  const cmd = readHolds()[task]?.doneWhen?.cmd;
  if (!cmd) return '';
  const { runDoneCondition } = await import('./done-check.mjs');
  const target = p.engine ? `refs/heads/${engineTarget(p.engine)?.cfg?.target}` : 'HEAD';
  const r = runDoneCondition(cmd, { repo: p.repo, head: gitOut(p.repo, 'rev-parse', target) });
  return r.ok ? '' : `its done-condition ${r.couldNotRun ? 'could not run' : 'fails'} (${r.why})`;
}

/** Closes one task when its work is on the target: { closed, landed, task, commit, how, why }. act false: says what it would do. */
export async function closeLanded({ root, task, by, act = true }) {
  const no = (landed, why) => ({ closed: false, landed, task, why });
  const T = await import('./task.mjs');
  const q = T.parseNextQueue();
  if (![...q.inProgress, ...q.backlog].some((t) => t.id === task)) return no(false, 'it is not open on the board');
  const p = landedProof({ root, task });
  if (!p.landed) return { ...no(false, p.why), settled: p.settled };
  const keeps = await boardKeeps(task, { by, done: new Set(q.done.map((t) => t.id)) });
  if (keeps) return no(true, keeps);
  const failing = await conditionFails(task, p);
  if (failing) return { ...no(true, failing), settled: true, retry: failing.includes('could not run') };
  const where = `on ${p.engine ? `the ${p.engine} target` : 'main'} already, by ${short8(p.commit)}`;
  if (act) {
    T.closeOutsideTask(task, `${where} (${p.how})`, by);
    const lock = lockStatus(`task:${task}`);
    if (lock.locked) release(`task:${task}`, lock.lock.owner);
    emitEvent({ type: CLOSE_EVENT, agent: by, task, to: 'producer', status: 'ok', msg: `${task} closed: its work is ${where} (${p.how})`,
      meta: { carrier: p.commit, how: p.how, engine: p.engine } });
  }
  return { closed: true, landed: true, task, commit: p.commit, how: p.how, why: `its work is ${where} (${p.how})` };
}

/**
 * `task done` asks first: true when the task closed here (and the line is printed). A doubt is the normal done's to judge. The
 * close is a child: task.mjs is still being loaded when its own command runs, so nothing that imports it can load beside it.
 */
export function atDone(task, by, flags = {}) {
  if (['force', 'check', 'train-check', 'slice'].some((k) => flags[k]) || !by) return false;
  if (!landedProof({ root: mainRoot(), task }).landed) return false;
  const r = spawnSync(process.execPath, [FILE, task, '--by', by], { encoding: 'utf8', windowsHide: true, timeout: 45 * 60000 });
  process.stderr.write(r.stderr || '');
  if (r.status === 0) process.stdout.write(r.stdout);
  return r.status === 0;
}

/**
 * Every open task once: { closed: [{ task, commit, how, why }], kept: the landed ones that stay open, with the reason }.
 * What git alone settles, and a done-condition that fails, wait until the branch, the target or the condition changes
 * (.studio/auto-close.json); a condition that could not run waits an hour. Every other doubt is looked at in each pass.
 */
export async function landedPass({ root, by = 'line-producer', act = true, now = Date.now() }) {
  const out = { closed: [], kept: [] };
  const seen = readJson(cacheFile(root), {}) || {};
  const q = (await import('./task.mjs')).parseNextQueue();
  const next = {};
  const holds = readHolds();
  const hour = `|retry ${Math.floor(now / 3600000)}`;
  for (const { id } of [...q.inProgress, ...q.backlog]) {
    const tips = halvesOf(id, root).map((h) => gitOut(h.repo, 'rev-parse', h.target, `refs/heads/${h.branch}`).replace(/\s+/g, ' '));
    if (!tips.some(Boolean)) continue;
    const key = [...tips, holds[id]?.doneWhen?.cmd || ''].join('|');
    if ([key, key + hour].includes(seen[id])) { next[id] = seen[id]; continue; }
    const r = await closeLanded({ root, task: id, by, act });
    if (r.closed) out.closed.push(r);
    else {
      if (r.landed) out.kept.push({ task: id, why: r.why });
      if (r.settled) next[id] = r.retry ? key + hour : key;
    }
  }
  if (act) writeJsonQuiet(cacheFile(root), next);
  return out;
}

async function main([task, , by]) {
  if (!task || !by) { console.error('Usage: node harness/auto-close.mjs <TASK_ID> --by <name>'); return 2; }
  const r = await closeLanded({ root: mainRoot(), task, by });
  if (r.closed) console.log(`${task} is done: ${r.why}. Nothing was left to land.`);
  else console.error(`[auto-close] ${task} stays open: ${r.why}`);
  return r.closed ? 0 : 1;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(`[auto-close] ${err.stack}`);
    process.exitCode = 1;
  });
}
