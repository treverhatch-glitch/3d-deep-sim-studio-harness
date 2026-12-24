/**
 * harness/train-land.mjs — how a set of lanes gets onto its target. The studio's own repository and a game's project answer the
 * same way, so the train (harness/train.mjs) has one loop:
 *   landerOf(root, track, { log }) -> { repo, target, label, max, land(lanes, { id, probe }) } or { error }
 *   land(...) -> { status, why, lane?, failures?, head?, record? }
 * status: "pass" (the target moved), "red" (a check failed), "conflict" (`lane` does not merge), "moved" (the target went on
 * meanwhile), "busy" (nothing was judged: the machine or a lock), "error". Nothing moves unless the merged commit passed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitEvent } from './event.mjs';
import { isJudge, protectedAtLand } from './base-judge.mjs';
import { applyLandedConfig } from './config-proposal.mjs';
import { landConfig, manyCommand, runLand, safeRefName } from './engine-land.mjs';
import { quarantineEnv } from './engine-quarantine.mjs';
import { engineFolder, engineRepo, engineTarget } from './engine-tracks.mjs';
import { gateEnv } from './gate-env.mjs';
import { matchAny } from './globs.mjs';
import { mainBranch } from './main-root.mjs';
import { withLandLock, changedSince, LANES_DIR, forgetLanded, ignoreLanes, landFastForward, linkDir, nodeModuleDirs } from './worktree.mjs';
import { laneTrailers } from './lane-tier.mjs';
import { STUDIO, TRAIN_DIR, allReleased } from './train-queue.mjs';
import { readJson } from './fsafe.mjs';
import { git, isSha40, short8, stdoutOf as out } from './helpers.mjs';

const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];
export const tipOf = (repo, target) => out(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${target}^{commit}`));
export const isAncestor = (repo, a, b) => git(repo, 'merge-base', '--is-ancestor', a, b).status === 0;
/**
 * The lanes that are on the target already. Each had something to land when it was queued, so a train landed it and stopped before
 * it could say so.
 */
export function alreadyOn(lander, lanes) {
  const tip = tipOf(lander.repo, lander.target);
  return { status: 'pass', from: tip, head: tip, lanes: lanes.filter((l) => isAncestor(lander.repo, l.head, tip)) };
}

/** Only merges of the target that bring nothing new came after the check. */
export const mergesOnly = (repo, checked, now, head) =>
  !out(git(repo, 'rev-list', '--no-merges', `^${head}`, `^${checked}`, now)) &&
  out(git(repo, 'merge-tree', '--write-tree', head, now)).split('\n')[0] === out(git(repo, 'rev-parse', `${head}^{tree}`));

// ---- the studio's own repository ------------------------------------------------------------------------------------

/** Files a commit on the studio's branch may change while a train verifies: the board and people's notes, which no check judges. */
export const BOARD_PATHS = [
  'studio/NEXT.md',
  'studio/DONE.md',
  'studio/task-types.json',
  'studio/handoffs/**',
  'studio/producer/**',
  'studio/reviews/**',
  'studio/memory/**',
  'studio/notes/**',
  'studio/decisions/**',
  'studio/decisions.jsonl',
  'studio/asks/**',
  'studio/harness-notes/**',
];

/** A copy of the studio at `tip` on a branch of its own, with studio/ and .studio/ linked to the main checkout's, as a lane copy has. */
export function makeScratch(root, id, tip, { realStudio = false } = {}) {
  const name = `_train-${id}`;
  const sc = { dir: path.join(root, LANES_DIR, name), branch: `train/${id}`, name, root };
  fs.mkdirSync(path.join(root, LANES_DIR), { recursive: true });
  ignoreLanes(root);
  const steps = [
    [root, 'worktree', 'add', '--no-checkout', '-b', sc.branch, sc.dir, tip],
    [sc.dir, 'config', 'extensions.worktreeConfig', 'true'],
    [sc.dir, 'config', '--worktree', 'sparse.expectFilesOutsideOfPatterns', 'true'],
    [sc.dir, 'sparse-checkout', 'set', '--no-cone', '/*', ...(realStudio ? [] : ['!/studio/']), '!/.studio/'],
    [sc.dir, 'checkout', '-q', sc.branch],
  ];
  for (const [cwd, ...s] of steps) {
    const r = git(cwd, ...s);
    if (r.status !== 0) {
      removeScratch(sc);
      return {
        error: `git ${s.slice(0, 2).join(' ')} failed: ${String(r.stderr || '')
          .trim()
          .split('\n')
          .pop()}`,
      };
    }
  }
  const links = [...(realStudio ? [] : ['studio']), '.studio'].map((d) => linkDir(path.join(root, d), path.join(sc.dir, d)));
  if (links.some((x) => !x)) {
    removeScratch(sc);
    return { error: 'could not link studio/ and .studio/ into the train copy' };
  }
  for (const rel of nodeModuleDirs(root)) if (!fs.existsSync(path.join(sc.dir, rel))) linkDir(path.join(root, rel), path.join(sc.dir, rel));
  if (fs.existsSync(path.join(root, '.env'))) fs.copyFileSync(path.join(root, '.env'), path.join(sc.dir, '.env'));
  const exclude = path.join(root, '.studio', 'lanes', `${name}.exclude`);
  fs.mkdirSync(path.dirname(exclude), { recursive: true });
  fs.writeFileSync(exclude, [...(realStudio ? [] : ['/studio']), '/.studio', '/.env', 'node_modules', ''].join('\n'));
  git(sc.dir, 'config', '--worktree', 'core.excludesFile', exclude);
  return sc;
}

/** Take the links away first: removing the copy must never follow one into the main checkout. */
export function removeScratch(sc) {
  for (const rel of ['studio', '.studio', ...nodeModuleDirs(sc.root)]) {
    const p = path.join(sc.dir, rel);
    let link = false;
    try {
      link = fs.lstatSync(p).isSymbolicLink() || fs.realpathSync(p) !== path.join(fs.realpathSync(sc.dir), rel);
    } catch {
      continue;
    }
    if (!link) continue;
    try {
      fs.unlinkSync(p);
    } catch {
      fs.rmdirSync(p);
    } // a Windows junction is removed as a folder
  }
  git(sc.root, 'worktree', 'remove', '--force', sc.dir);
  if (fs.existsSync(sc.dir)) fs.rmSync(sc.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  git(sc.root, 'worktree', 'prune');
  git(sc.root, 'branch', '-D', sc.branch);
  fs.rmSync(path.join(sc.root, '.studio', 'lanes', `${sc.name}.exclude`), { force: true });
}

/** Merge the lanes, at the heads that were checked, onto `tip`. null, or the first that does not go: { lane, why }. */
function mergeLanes(sc, tip, lanes, id) {
  git(sc.dir, 'reset', '-q', '--hard', tip);
  git(sc.dir, 'clean', '-fdq');
  const env = { ...process.env };
  for (const k of ['STUDIO_LOCK_OWNER', 'STUDIO_AGENT_MODEL']) delete env[k];
  for (const lane of lanes) {
    const reasons = laneTrailers(sc.root, out(git(sc.root, 'merge-base', tip, lane.head)) || tip, lane.head)['Golden-Reason'] || [];
    const msg = [
      `train ${id}: land ${lane.task} (${lane.branch || short8(lane.head)})`,
      '',
      ...(reasons.length ? [`Golden-Reason: carried from ${lane.task}'s own commits: ${reasons.join('; ').slice(0, 500)}`] : []),
      `Studio-Train: ${id} ${lane.task}`,
    ].join('\n');
    const m = spawnSync('git', [...WHO, 'merge', '--ff', '--no-edit', '-m', msg, lane.head], {
      cwd: sc.dir,
      encoding: 'utf8',
      env,
      windowsHide: true,
    });
    if (m.status === 0) continue;
    const files = out(git(sc.dir, 'diff', '--name-only', '--diff-filter=U'))
      .split('\n')
      .filter(Boolean);
    git(sc.dir, 'merge', '--abort');
    return {
      lane,
      why: files.length
        ? `${lane.task} conflicts in ${files.slice(0, 8).join(', ')}`
        : `${lane.task} could not be merged: ${String(m.stderr || m.stdout)
            .trim()
            .split('\n')
            .slice(-3)
            .join(' ')}`,
    };
  }
  return null;
}

/** The studio's whole verify of the copy as it is: { status, why, failures, record }. */
function verifyCopy(sc, { id, tasks }) {
  const owner = `train-${id}`;
  const env = gateEnv({
    ...process.env,
    STUDIO_MAIN_ROOT: sc.root,
    STUDIO_LOCK_OWNER: owner,
    STUDIO_GATE_PRIORITY: 'landing',
    STUDIO_VERIFY_DETACH: 'off',
  });
  for (const k of ['STUDIO_VERIFY_RUN', 'npm_lifecycle_event', 'STUDIO_TASK_BASE']) delete env[k];
  const r = spawnSync(process.execPath, [path.join(sc.dir, 'scripts', 'run-gates.mjs'), '--no-detach'], {
    cwd: sc.dir,
    env,
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  });
  const text = `${r.stdout || ''}${r.stderr || ''}`;
  const log = path.join(sc.root, TRAIN_DIR, `${id}-verify.log`);
  fs.mkdirSync(path.dirname(log), { recursive: true });
  fs.writeFileSync(log, text);
  const file = path.join(sc.root, '.studio', 'gates', `${owner}-full.json`);
  const record = readJson(file, null);
  for (const f of [file, file.replace('-full.json', '.json')]) fs.rmSync(f, { force: true });
  if (r.status === 0) {
    const tree = out(git(sc.dir, 'rev-parse', 'HEAD^{tree}'));
    // Files the checks wrote and git ignores do not make this fresh copy another tree.
    const dirty =
      record?.dirty && !(record.dirtyFrom && record.dirtyFrom.tracked === false && !record.dirtyFrom.untracked && !record.dirtyFrom.config);
    const bad = !record
      ? 'the verify wrote no record'
      : record.partial || record.tier === 'fast'
        ? 'the verify was not a whole one'
        : record.tree !== tree
          ? 'the verify tested another tree'
          : dirty
            ? 'the copy was changed while the verify ran'
            : '';
    return bad ? { status: 'error', why: bad, log } : { status: 'pass', record: { ...record, dirty: false }, log };
  }
  if (r.status === 3 || !/^\[gates\] (?:PASS|FAIL) /m.test(text))
    return { status: 'busy', why: `no check ran: ${text.trim().split('\n').pop()?.slice(0, 300) || `exit ${r.status ?? r.signal}`}`, log };
  const lines = text.split('\n');
  const gates = [...new Set(lines.map((l) => (/^\[gates\] FAIL (\S+)/.exec(l) || [])[1]).filter(Boolean))];
  const said = lines
    .filter((l) => /\bFAIL\b|Error:|failed/i.test(l) && !/^\[gates\] (FAIL|in plain words|Fix:)/.test(l))
    .slice(-8)
    .map((l) => l.trim().slice(0, 240));
  return {
    status: 'red',
    why: `red: ${gates.join(', ') || `exit ${r.status}`}${said.length ? `\n${said.join('\n')}` : ''}`,
    failures: gates,
    record,
    log,
  };
}

/** The verify a protected config change lands on: this commit's own copy, with its own studio/ in place of the link. */
const configVerifier =
  (root, id) =>
  (sha, tree, { task }) => {
    const sc = makeScratch(root, `${id}-cfg`, sha, { realStudio: true });
    if (sc.error) return { ok: false, why: sc.error };
    try {
      const v = verifyCopy(sc, { id: `${id}-cfg`, tasks: [task] });
      const rows = v.record?.rows || [];
      return { ok: v.status === 'pass', gates: rows.map((x) => x.id), ran: rows.length, why: v.why || '' };
    } finally {
      removeScratch(sc);
    }
  };

function studioLander(root, { log }) {
  const target = mainBranch(root);
  const land = (lanes, { id, probe = false }) => {
    const tip = tipOf(root, target);
    const sc = makeScratch(root, id, tip);
    if (sc.error) return { status: 'error', why: `the train's copy could not be made: ${sc.error}` };
    try {
      const stop = mergeLanes(sc, tip, lanes, id);
      if (stop) return { status: 'conflict', ...stop };
      if (!probe && changedSince(sc.dir, tip).some(isJudge)) {
        const refused = protectedAtLand({ code: root, dir: sc.dir, main: root });
        if (refused)
          return {
            status: 'red',
            why: `red: protected (judged by the main checkout's copy of the check)\n${refused}`,
            failures: ['protected'],
          };
      }
      log(`[train] ${id}: verifying ${lanes.map((l) => l.task).join(', ') || target}`);
      const v = verifyCopy(sc, { id, tasks: lanes.map((l) => l.task) });
      if (v.status !== 'pass' || probe) return v;
      const r = withLandLock(root, () => {
        const now = tipOf(root, target);
        if (now !== tip) {
          if (!changedSince(root, tip, now).every((f) => matchAny(f, BOARD_PATHS)) || mergeLanes(sc, now, lanes, id)) {
            return { status: 'moved', why: `${target} moved while the train verified` };
          }
          log(`[train] ${id}: ${target} moved by the board only: the verify stands`);
        }
        const from = tipOf(root, target);
        const ff = landFastForward(root, target, sc.branch, { taskId: `train ${id}` });
        if (!ff.ok) return { status: 'error', why: ff.message };
        for (const l of lanes) {
          forgetLanded(l.task, l.branch, root);
          emitEvent({
            type: 'lane.merged',
            agent: l.agent,
            task: l.task,
            msg: `${l.task}: ${l.branch || short8(l.head)} added to ${target} by train ${id}`,
          });
        }
        return { ...v, head: tipOf(root, target), from };
      });
      if (r.status !== 'pass') return r;
      // A lane's proposed settings land right after it, in a commit of their own; a protected one only on a verify of its own.
      const cfg = lanes.map((l) => ({
        task: l.task,
        base: out(git(root, 'merge-base', r.from, l.head)) || r.from,
        released: l.released || null,
      }));
      const ff = (...a) => withLandLock(root, () => landFastForward(...a));
      applyLandedConfig(root, target, cfg, { ff, log, id, verify: configVerifier(root, id) });
      return { ...r, head: tipOf(root, target) };
    } finally {
      removeScratch(sc);
    }
  };
  return { repo: root, target, label: 'studio', max: Number(process.env.STUDIO_TRAIN_MAX) || 0, land };
}

// ---- a game's project -----------------------------------------------------------------------------------------------

/** The engine's land command with what a train needs of it, or { error }. */
export function engineLand(root, engine) {
  const cfg = landConfig(root, engine);
  const { label } = engineTarget(engine, { root });
  if (!cfg)
    return {
      error: `No ${label} land command is set (studio/game.json engines.${engine}.land): there is nothing to land ${label} branches with.`,
    };
  const many = Boolean(manyCommand(cfg)) || /harness[/\\]land\.mjs/.test(cfg.land);
  if (!many && !String(cfg.land).includes('{branch}'))
    return { error: `The ${label} land command takes no {branch}: the train could not tell it what to land.` };
  if (!safeRefName(cfg.target)) return { error: `engines.${engine}.target is not set in studio/game.json: the branch to land on.` };
  const repo = engineRepo(engine, { root }) || (engineFolder(engine, { root }) ? root : null);
  if (!repo)
    return { error: `The ${label} repository was not found: engines.${engine}.folder, gateWorktree or cwd must be a git checkout of it.` };
  if (!tipOf(repo, cfg.target))
    return { error: `The ${label} repository (${repo}) has no branch ${cfg.target} (engines.${engine}.target).` };
  return { cfg, many, repo, target: cfg.target, label, engine, folder: engineFolder(engine, { root }) || repo };
}

function engineLander(root, engine, { log }) {
  const s = engineLand(root, engine);
  if (s.error) return s;
  const { repo, target } = s;
  const prefix = `${engine}-train/`;
  const land = (lanes, { id, probe = false }) => {
    const tip = tipOf(repo, target);
    // The land command merges what was checked, whatever the lane's branch did since.
    const refs = (probe ? [{ task: 'target', head: tip }] : lanes).map((l) => ({ ...l, ref: `${prefix}${id}/${l.task}` }));
    for (const r of refs)
      if (git(repo, 'update-ref', `refs/heads/${r.ref}`, r.head).status !== 0)
        return { status: 'error', why: `${r.ref} could not be made in ${repo}` };
    try {
      const env = { ...process.env, ...quarantineEnv(root, engine), STUDIO_MAIN_ROOT: root, ...(probe ? { STUDIO_LAND_PROBE: '1' } : {}) };
      delete env.STUDIO_LAND_RELEASED;
      if (!probe && allReleased(root, lanes)) env.STUDIO_LAND_RELEASED = '1';
      const r = runLand({
        root,
        engine,
        branches: refs.map((x) => x.ref),
        task: lanes.map((l) => l.task).join(','),
        label: `${engine} train ${id}`,
        env,
        log,
      });
      const failures = r.failures || [];
      const why = failures.length ? `${r.why}\n${failures.slice(0, 20).join('\n')}` : r.why;
      if (r.status === 'conflict') return { status: 'conflict', lane: conflictOf(repo, tip, refs), why };
      const status = { pass: 'pass', red: 'red', refused: 'busy', 'not-run': 'busy', killed: 'busy' }[r.status] || 'error';
      if (status !== 'pass' || probe) return { status, why, failures, log: r.log };
      const head = tipOf(repo, target);
      const out1 = refs.filter((x) => !isAncestor(repo, x.head, head));
      if (out1.length)
        return { status: 'error', why: `the land command passed, but ${target} does not contain ${out1.map((x) => x.task).join(', ')}` };
      return { status: 'pass', why, head, from: tip, log: r.log };
    } finally {
      for (const r of refs) git(repo, 'update-ref', '-d', `refs/heads/${r.ref}`);
    }
  };
  for (const r of out(git(repo, 'for-each-ref', '--format=%(refname)', `refs/heads/${prefix}`))
    .split('\n')
    .filter(Boolean))
    git(repo, 'update-ref', '-d', r);
  return { ...s, max: s.many ? Number(s.cfg.batchMax) || 0 : 1, land };
}

/** Which lane does not merge after the ones before it: the first whose merge-tree fails on what is merged so far. */
function conflictOf(repo, tip, lanes) {
  let at = tip;
  for (const l of lanes) {
    const t = git(repo, 'merge-tree', '--write-tree', at, l.head);
    if (t.status !== 0) return l;
    const tree = String(t.stdout).trim().split('\n')[0];
    at = out(git(repo, ...WHO, 'commit-tree', tree, '-p', at, '-p', l.head, '-m', 'train: what merges'));
    if (!isSha40(at)) return l;
  }
  return lanes[lanes.length - 1];
}

export const landerOf = (root, track, { log = () => {} } = {}) =>
  track === STUDIO ? studioLander(root, { log }) : engineLander(root, track, { log });

/** What the door says of a lane before it is queued: '' or why it could not land as it is. */
export function doorWhy({ repo, target }, { head, branch }) {
  const tip = tipOf(repo, target);
  if (!isSha40(head)) return `there is no branch ${branch}`;
  if (isAncestor(repo, head, tip)) return `${branch} has no commit that ${target} does not have`;
  const t = git(repo, '-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', tip, head);
  const [tree, ...files] = String(t.stdout).trim().split('\n');
  if (t.status !== 0)
    return `it conflicts with ${target} in ${files.filter(Boolean).slice(0, 8).join(', ')}: merge ${target} into ${branch} and solve it`;
  return tree === out(git(repo, 'rev-parse', `${tip}^{tree}`)) ? `it changes no file of ${target}` : '';
}
