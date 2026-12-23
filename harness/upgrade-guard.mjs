#!/usr/bin/env node
/**
 * harness/upgrade-guard.mjs — take a newer harness into a studio, and give it back.
 *   npm run upgrade                                what is newer, and what it changes; nothing is touched
 *   npm run upgrade -- --by <name> [--ref <r>]     merge it: the board is committed first, the old state kept as a tag
 *   npm run upgrade -- --rollback --by <name>      take the last upgrade back with a revert; work done since stays
 * The newer harness is studio/upgrade.json "ref" (or STUDIO_HARNESS_REF), else the remote branch harness/main, else origin/main.
 * A studio's own files (the board, the Bible, studio/*.json) win a conflict; any other conflict stops the merge and undoes it.
 * After the merge every required gate runs. Red: the merge is undone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { sessions } from './agent.mjs';
import { logDecision } from './decisions-log.mjs';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { git, gitOut, gitText, stampId } from './helpers.mjs';
import { isMain } from './is-main.mjs';
import { DECIDER_ROLES, WORKER_NAME } from './permission.mjs';
import { runningTrain, trainTracks } from './train.mjs';
import { inLaneCopy, mainRoot } from './main-root.mjs';

const OURS = /^studio\/(?!skills\/|rules\/)/;
const BACKUP = 'backup/pre-upgrade-';

/** The newer harness's commit-ish. */
function refOf(root, given = '') {
  const own = given || process.env.STUDIO_HARNESS_REF || readJson(path.join(root, 'studio', 'upgrade.json'), {})?.ref;
  return own || ['harness/main', 'origin/main'].find((r) => gitOut(root, 'rev-parse', '--verify', '--quiet', `refs/remotes/${r}`)) || '';
}
const versionAt = (root, ref) => {
  try {
    return JSON.parse(gitText(root, 'show', `${ref}:package.json`)).version;
  } catch {
    return '?';
  }
};

/** What an upgrade would bring: { ok, ref, from, to, behind, files, why }. */
export function lookAhead({ root = mainRoot(), ref = '', fetch = true } = {}) {
  const at = refOf(root, ref);
  if (!at) return { ok: false, why: 'no newer harness is known: git remote add harness <its address>, or name one with --ref' };
  const remote = at.split('/')[0];
  if (fetch && gitText(root, 'remote').split('\n').includes(remote)) {
    const f = git(root, 'fetch', '--tags', remote);
    if (f.status !== 0) return { ok: false, why: `git fetch ${remote} failed: ${String(f.stderr).trim().split('\n').pop()}` };
  }
  const to = gitOut(root, 'rev-parse', '--verify', '--quiet', `${at}^{commit}`);
  if (!to) return { ok: false, why: `${at} is no commit here` };
  const base = gitOut(root, 'merge-base', 'HEAD', to);
  if (!base) return { ok: false, why: `${at} shares no history with this studio` };
  return {
    ok: true,
    ref: at,
    to,
    from: versionAt(root, 'HEAD'),
    version: versionAt(root, to),
    behind: Number(gitOut(root, 'rev-list', '--count', `HEAD..${to}`)) || 0,
    changed: gitText(root, 'diff', '--name-only', base, 'HEAD', '--', 'harness', 'scripts', 'tools').split('\n').filter(Boolean),
  };
}

/** Why nothing may be merged now, or ''. */
function notNow(root, by) {
  const env = process.env;
  if (!by) return 'say who upgrades: --by <name>';
  if ((env.STUDIO_ROLE && !DECIDER_ROLES.test(env.STUDIO_ROLE)) || WORKER_NAME.test(env.STUDIO_LOCK_OWNER || ''))
    return 'a worker session does not upgrade the harness that judges it';
  if (inLaneCopy()) return 'run it in the main checkout';
  const train = trainTracks(root)
    .map((t) => runningTrain(root, t))
    .find(Boolean);
  if (train) return 'a train is landing work: wait for it (npm run status)';
  const busy = sessions()
    .filter((s) => s.running)
    .map((s) => s.agent);
  if (busy.length) return `${busy.join(', ')} still work(s): npm run studio -- pause --by <name>, and wait for them`;
  const dirty = gitText(root, 'status', '--porcelain', '--untracked-files=no')
    .split('\n')
    .filter((l) => l && !/^...studio\//.test(l));
  return dirty.length
    ? `there are uncommitted changes (${dirty
        .slice(0, 3)
        .map((l) => l.slice(3))
        .join(', ')}): commit them first`
    : '';
}
/** What the studio wrote since its last commit goes in first, so an upgrade never overwrites it. */
function commitBoard(root) {
  git(root, 'add', '--', 'studio');
  if (git(root, 'diff', '--cached', '--quiet').status === 0) return '';
  const c = git(root, 'commit', '-q', '-m', "The studio's board, before a harness upgrade");
  return c.status === 0
    ? ''
    : String(c.stderr || c.stdout)
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ');
}
const verify = (root) =>
  spawnSync(process.execPath, [path.join(root, 'scripts', 'run-gates.mjs'), '--no-detach', '--required-only'], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
    env: { ...process.env, npm_lifecycle_event: '' },
  }).status ?? 1;

export function upgrade({ root = mainRoot(), ref = '', by = '', fetch = true, check = verify } = {}) {
  const no = (why) => ({ ok: false, why });
  const wait = notNow(root, by);
  if (wait) return no(wait);
  const a = lookAhead({ root, ref, fetch });
  if (!a.ok) return no(a.why);
  if (!a.behind) return { ok: true, message: `This studio has ${a.ref} already (${a.from}).` };
  const board = commitBoard(root);
  if (board) return no(`the board could not be committed: ${board}`);
  const before = gitOut(root, 'rev-parse', 'HEAD');
  const tag = `${BACKUP}${stampId()}`;
  git(root, 'tag', tag, before);
  const undo = (why) => {
    git(root, 'merge', '--abort');
    git(root, 'reset', '--hard', before);
    return no(`${why}. Nothing changed; the state before is also kept as ${tag}`);
  };
  const m = git(root, 'merge', '--no-ff', '--no-commit', a.to);
  const open = gitText(root, 'diff', '--name-only', '--diff-filter=U').split('\n').filter(Boolean);
  if (m.status !== 0 && !open.length)
    return undo(
      `git merge failed: ${String(m.stderr || m.stdout)
        .trim()
        .split('\n')
        .pop()}`,
    );
  const theirs = open.filter((f) => !OURS.test(f));
  if (theirs.length)
    return undo(`your changes to ${theirs.join(', ')} conflict with the newer harness: merge ${a.ref} by hand on a branch, or drop them`);
  for (const f of open) {
    const own = git(root, 'checkout', '--ours', '--', f);
    if (own.status === 0) git(root, 'add', '--', f);
    else git(root, 'rm', '-q', '--cached', '--', f);
  }
  process.env.STUDIO_UPGRADE = a.to; // scripts/hooks/pre-commit lets this one merge past the freeze
  const c = git(root, 'commit', '-q', '-m', `Upgrade the harness ${a.from} -> ${a.version}`, '-m', `Harness-Upgrade: ${a.to}`);
  if (c.status !== 0)
    return undo(
      `the commit hooks refused the merge: ${String(c.stderr || c.stdout)
        .trim()
        .split('\n')
        .slice(-5)
        .join(' ')}`,
    );
  if (git(root, 'diff', '--quiet', before, 'HEAD', '--', 'package-lock.json').status !== 0) {
    const n = spawnSync('npm', ['ci', '--no-audit', '--no-fund'], { cwd: root, shell: true, stdio: 'inherit', windowsHide: true });
    if (n.status !== 0) return undo('npm ci failed');
  }
  spawnSync(process.execPath, [path.join(root, 'scripts', 'install-hooks.mjs')], { cwd: root, windowsHide: true });
  const code = check(root);
  if (code !== 0) return undo(`the checks are ${code === 3 ? 'not run' : 'red'} on the newer harness (above)`);
  const head = gitOut(root, 'rev-parse', 'HEAD');
  emitEvent({
    type: 'upgrade.merged',
    agent: by,
    to: 'human',
    msg: `Harness ${a.from} -> ${a.version} by ${by}`,
    meta: { from: before, to: head, tag },
  });
  logDecision({
    action: 'upgrade',
    subject: a.version,
    by,
    why: `${a.behind} commits from ${a.ref}`,
    evidence: head.slice(0, 8),
    undo: 'npm run upgrade -- --rollback --by <name>',
    root,
  });
  return {
    ok: true,
    message: `Upgraded ${a.from} -> ${a.version}; every required check is green. ${open.length ? `Your own ${open.join(', ')} stayed. ` : ''}The state before is ${tag}. What changed: CHANGELOG.md`,
  };
}

/** Revert the last upgrade's merge: a new commit, so what was done since stays. */
export function rollback({ root = mainRoot(), by = '' } = {}) {
  const no = (why) => ({ ok: false, why });
  const wait = notNow(root, by);
  if (wait) return no(wait);
  const merge = gitText(root, 'log', '--merges', '--first-parent', '-n200', '--format=%H%x09%s')
    .split('\n')
    .find((l) => /\tUpgrade the harness /.test(l))
    ?.split('\t')[0];
  if (!merge) return no('no upgrade of this studio is in the last 200 merges');
  if (gitText(root, 'log', '--first-parent', '-n200', '--format=%b').includes(`This reverts commit ${merge}`))
    return no('that upgrade was taken back already');
  const board = commitBoard(root);
  if (board) return no(`the board could not be committed: ${board}`);
  process.env.STUDIO_UPGRADE = merge;
  const r = git(root, 'revert', '-m', '1', '--no-edit', merge);
  if (r.status !== 0) {
    git(root, 'revert', '--abort');
    return no(`work done since conflicts with taking it back: ${String(r.stderr).trim().split('\n').pop()}`);
  }
  emitEvent({ type: 'upgrade.rolled_back', agent: by, to: 'human', msg: `${by} took the harness upgrade ${merge.slice(0, 8)} back` });
  logDecision({ action: 'upgrade-rollback', subject: merge.slice(0, 8), by, root });
  return { ok: true, message: `The upgrade ${merge.slice(0, 8)} is taken back. Run npm ci, then npm run verify.` };
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  const flag = (k) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] || '' : '');
  const o = { root: REPO_ROOT, ref: flag('ref'), by: flag('by'), fetch: !a.includes('--no-fetch') };
  let r;
  if (a.includes('--rollback')) r = rollback(o);
  else if (o.by) r = upgrade(o);
  else {
    r = lookAhead(o);
    if (r.ok) {
      const notes =
        fs.existsSync('CHANGELOG.md') && r.behind
          ? gitText(REPO_ROOT, 'show', `${r.to}:CHANGELOG.md`).split(/^## /m)[1]?.slice(0, 2000)
          : '';
      r.message = r.behind
        ? `${r.ref} is ${r.behind} commits ahead: ${r.from} -> ${r.version}.\n${r.changed.length ? `Files of the harness this studio changed itself: ${r.changed.join(', ')}\n` : ''}\n${notes || ''}\nTake it: npm run upgrade -- --by <name>`
        : `This studio is up to date with ${r.ref} (${r.from}).`;
    }
  }
  (r.ok ? console.log : console.error)(r.message || r.why);
  process.exitCode = r.ok ? 0 : 1;
}
