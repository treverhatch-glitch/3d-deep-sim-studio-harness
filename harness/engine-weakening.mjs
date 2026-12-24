/**
 * harness/engine-weakening.mjs — the weakened-tests check at the engine queue door, in the engine repo.
 * The lane's OWN commits (merge base with the target to its head), test files and test configs only, go through the
 * studio's rules (test-weakening.mjs parseDiff / weakeningsInDiff) plus two kinds: `category-added` (a test put into
 * engines.<x>.weakening.categories, which the land command leaves out: [Category("X")], @Tag("X"), @X / @pytest.mark.X)
 * and `owner-path` (the lane changes engines.<x>.ownerPaths; default: the land script when it lies in the engine repo).
 * A recorded game (golden.json, or a golden file by its name) deleted, or changed with no Golden-Reason trailer, is a finding too.
 * engines.<x>.weakening.mode: "hold" (default: the lane keeps its place but a train hold needs the owner), "report" (one
 * engine.weakening event, one line, nothing blocked) or "off". A head is judged once (the entry keeps the verdict). A land that
 * is not a train's (task done with no --train, unity-gate by hand) asks the same through weakeningOf and is refused.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { emitEvent } from './event.mjs';
import { git, stdoutOf as out, realOrResolved as real } from './helpers.mjs';
import { matchAny } from './globs.mjs';
import { projectOf } from './engines/project.mjs';
import { landsHere } from './land.mjs';
import { rebuildsJudge } from './land-kept.mjs';
import { readHolds, setHold } from './task-hold.mjs';
import { hollowTests } from './test-hollow.mjs';
import { goldenReasonProblem, isGoldenPath, parseDiff, weakeningsInDiff, isTestPath, isTestConfig } from './test-weakening.mjs';

const MAX_BUFFER = 64 * 1024 * 1024;
const strs = (v) => (Array.isArray(v) ? v : [v]).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().replace(/\\/g, '/'));
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const norm = (l) => l.trim().replace(/\s+/g, ' ');

/** The land script (engines.<x>.land or landMany) as a path inside the engine repo, else null. */
function landScriptRel(s, root) {
  const base = s.cfg.cwd ? path.resolve(root, s.cfg.cwd) : s.folder || root;
  const common = (d) => {
    const c = out(git(d, 'rev-parse', '--git-common-dir'));
    return c ? real(path.resolve(d, c)) : '';
  };
  for (const cmd of [s.cfg.land, s.cfg.landMany]) {
    for (const w0 of typeof cmd === 'string' ? cmd.match(/"[^"]+"|'[^']+'|\S+/g) || [] : []) {
      const file = path.resolve(base, w0.replace(/^["']|["']$/g, ''));
      if (!/\.(ps1|sh|mjs|cjs|js|py|cmd|bat)$/i.test(file) || !fs.existsSync(file)) continue;
      const top = out(git(path.dirname(file), 'rev-parse', '--show-toplevel'));
      if (!top || !common(top) || common(top) !== common(s.repo)) continue;
      const rel = path.relative(real(top), real(file)).split(path.sep).join('/');
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel;
    }
  }
  return null;
}

/** An added line that puts a test in one of the categories: [Category("X")], @Tag("X"), a decorator @X or @pytest.mark.X. */
const categoryHit = (text, names) =>
  names.find((n) =>
    new RegExp(
      `\\[\\s*(?:[\\w.]*\\.)?Category\\s*\\(\\s*"${esc(n)}"|@Tag\\s*\\(\\s*"${esc(n)}"|@(?:pytest\\.mark\\.|[\\w.]*\\.)?${esc(n)}\\b`,
    ).test(text),
  );

function categoryFindings(files, names) {
  const gone = new Set(files.flatMap((f) => f.hunks.flatMap((h) => h.removed.map((r) => norm(r.text)))));
  return files
    .filter((f) => !f.deleted)
    .flatMap((f) =>
      f.hunks
        .flatMap((h) => h.added)
        .filter((a) => !gone.has(norm(a.text)) && categoryHit(a.text, names))
        .map((a) => ({
          kind: 'category-added',
          file: f.file,
          line: a.line,
          text: norm(a.text).slice(0, 160),
          detail: `test put in category ${categoryHit(a.text, names)}`,
        })),
    );
}

/** Recorded games the lane deletes, or changes in a commit with no Golden-Reason that is enough. */
function goldenFindings(repo, tip, head, names, landRefuses) {
  const files = names.filter(isGoldenPath);
  if (!files.length) return [];
  const found = (file, detail) => ({ kind: 'golden-edited', file, line: 1, text: `changed ${file}`, detail });
  return files.flatMap((file) => {
    if (git(repo, 'cat-file', '-e', `${tip}:${file}`).status !== 0) return []; // new: nothing was recorded before
    if (git(repo, 'cat-file', '-e', `${head}:${file}`).status !== 0)
      return landRefuses ? [] : [found(file, 'the recorded games are deleted')];
    const log = out(git(repo, 'log', '--no-merges', '--format=%x1e%h%x1f%B', `${tip}..${head}`, '--', `:(literal)${file}`));
    return log
      .split('\x1e')
      .filter((x) => x.includes('\x1f'))
      .map((x) => x.split('\x1f'))
      .flatMap(([sha, body]) => {
        const reason = /^Golden-Reason:[ \t]*(\S.*)$/im.exec(body)?.[1];
        const problem = reason ? goldenReasonProblem(reason) : 'its commit has no Golden-Reason trailer';
        return problem ? [found(file, `commit ${sha}: ${problem}`)] : [];
      });
  });
}

/** The same for `task done`: what is wrong with the lane's Golden-Reason lines, commit by commit, before anything is queued. */
export function goldenProblems(repo, target, head, dir = repo) {
  const base = out(git(dir, 'merge-base', target, head));
  const names = base
    ? out(git(dir, 'diff', '--name-only', '--no-renames', base, head))
        .split('\n')
        .filter(Boolean)
    : [];
  return goldenFindings(dir, base, head, names, true).map((f) => f.detail);
}

/** A test that was compiled and now is only under a condition (#if), in a test file the target has. */
const switchedOff = (files) =>
  files
    .filter((f) => !f.deleted && !f.isNew && f.file.endsWith('.cs') && isTestPath(f.file))
    .flatMap((f) => {
      const all = (k) => f.hunks.flatMap((h) => h[k]).filter((l) => /^\s*#\s*(if|elif)\b/.test(l.text));
      if (all('added').length <= all('removed').length) return [];
      const detail = 'tests are compiled only under a condition';
      return all('added').map((a) => ({ kind: 'skip-added', file: f.file, line: a.line, text: norm(a.text), detail }));
    });

/** { mode, categories, ownerPaths } from engines.<x>. */
function settings(cfg) {
  const w = cfg?.weakening && typeof cfg.weakening === 'object' ? cfg.weakening : {};
  return { mode: ['report', 'off'].includes(w.mode) ? w.mode : 'hold', categories: strs(w.categories), ownerPaths: strs(cfg?.ownerPaths) };
}

/** The changed test files as they are at a commit. */
const sourcesAt = (repo, commit, names, isTest) =>
  names
    .filter((f) => isTest(f) && isTestPath(f))
    .map((file) => ({ file, r: git(repo, 'show', `${commit}:${file}`) }))
    .filter((x) => x.r.status === 0)
    .map(({ file, r }) => ({ file, text: r.stdout }));

/** The findings of a lane's own commits, or { why } when git could not say: { findings } | { why }. */
function judge(s, lane, root, set, engine) {
  const tip = out(git(s.repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${s.target}^{commit}`));
  const base = tip && out(git(s.repo, 'merge-base', tip, lane.head));
  const names = base
    ? out(git(s.repo, '-c', 'core.quotePath=false', 'diff', '--name-only', '--no-renames', base, lane.head))
        .split('\n')
        .filter(Boolean)
    : null;
  if (!names) return { why: `git could not list what ${lane.branch} changes against ${s.target}` };
  const owner = set.ownerPaths.length ? set.ownerPaths : strs(landScriptRel(s, root));
  const findings = names
    .filter((f) => owner.length && matchAny(f, owner))
    .map((f) => ({
      kind: 'owner-path',
      file: f,
      line: 1,
      text: `changed ${f}`,
      detail: 'an owner path (the land script or engines.<x>.ownerPaths)',
    }));
  const had = new Set(out(git(s.repo, 'ls-tree', '-r', '--full-tree', '--name-only', base)).split('\n'));
  for (const f of names.filter((x) => rebuildsJudge(x, had.has(x), engine)))
    findings.push({ kind: 'judge-changed', file: f, line: 1, text: `changed ${f}`, detail: 'it builds or plays the checks of this game' });
  const tests = names.filter((f) => isTestPath(f) || isTestConfig(f));
  let text = '';
  for (let i = 0; i < tests.length; i += 100) {
    const r = spawnSync(
      'git',
      [
        '-c',
        'core.quotePath=false',
        'diff',
        '-U0',
        '-M',
        '--no-color',
        '--no-ext-diff',
        '--no-textconv',
        `${tip}...${lane.head}`,
        '--',
        ...tests.slice(i, i + 100).map((f) => `:(literal)${f}`),
      ],
      { cwd: s.repo, encoding: 'utf8', windowsHide: true, maxBuffer: MAX_BUFFER },
    );
    if (r.error || r.status !== 0)
      return {
        why: `git diff failed (${r.error?.code === 'ENOBUFS' ? `output over ${MAX_BUFFER} bytes` : r.error?.message || `exit ${r.status}`})`,
      };
    text += r.stdout;
  }
  const files = parseDiff(text);
  return {
    findings: [
      ...weakeningsInDiff(files),
      ...switchedOff(files),
      ...hollowTests(...[base, lane.head].map((commit) => sourcesAt(s.repo, commit, names, projectOf(engine).judges.isTest)), engine),
      ...goldenFindings(s.repo, tip, lane.head, names, landsHere(s.cfg)),
      ...(set.categories.length
        ? categoryFindings(
            files.filter((f) => isTestPath(f.file) || isTestConfig(f.file)),
            set.categories,
          )
        : []),
      ...findings,
    ],
    tests: tests.length,
  };
}

/**
 * At the queue door: judge the lane's own commits once per head. null when off or nothing to say; else
 * { say: text for the queue message, kept: what the entry keeps }. Emits one engine.weakening event; hold mode sets the train hold.
 */
export function engineWeakening(s, lane, { root, engine }) {
  const set = settings(s.cfg);
  if (set.mode === 'off') return null;
  let v;
  try {
    v = judge(s, lane, root, set, engine);
  } catch (e) {
    v = { why: e.message };
  }
  const held = readHolds()[lane.task]?.trainHold;
  if (!v.why && !v.findings.length) {
    if (held?.weakening && held.weakening !== lane.head) {
      try {
        setHold(lane.task, { trainHold: null });
        emitEvent({
          type: 'task.train.release',
          agent: `${engine}-train`,
          task: lane.task,
          to: 'producer',
          status: 'ok',
          msg: `${lane.task}: handed in again at ${lane.head.slice(0, 8)} with no weakened test in the engine repo: the train hold is lifted`,
          meta: { engine, head: lane.head },
        });
      } catch {
        /* lifted */
      }
    }
    return null;
  }
  const n = v.findings?.length || 0;
  const how = set.mode === 'hold' ? 'held for the owner' : 'report only';
  const line = v.why
    ? `${lane.task}: weakened tests in the engine repo not checked: ${v.why} (${how})`
    : `${lane.task}: ${n} weakened test${n === 1 ? '' : 's'} in the engine repo (${how})`;
  const at = (v.findings || []).slice(0, 20).map((f) => ({ file: f.file, line: f.line, kind: f.kind }));
  if (set.mode === 'hold') {
    const why = `${
      v.why
        ? `weakened tests not checked: ${v.why}`
        : `weakened tests in the engine repo: ${at
            .slice(0, 5)
            .map((f) => `${f.file}:${f.line} ${f.kind}`)
            .join('; ')}`
    }; it needs the owner`.slice(0, 400);
    try {
      setHold(lane.task, {
        trainHold: {
          by: `${engine}-train`,
          why,
          at: new Date().toISOString(),
          engine,
          ownerOnly: true,
          first: v.why ? `not checked: ${v.why}` : `${at[0].file}:${at[0].line} ${at[0].kind}`,
          ...{ weakening: lane.head, kinds: [...new Set((v.findings || []).map((f) => f.kind))] },
        },
      });
    } catch (e) {
      return { say: `\n${line}; could not hold it: ${e.message}`, kept: { head: lane.head, n } };
    }
  }
  try {
    emitEvent({
      type: 'engine.weakening',
      agent: `${engine}-train`,
      task: lane.task,
      to: 'producer',
      status: set.mode === 'hold' ? 'blocked' : 'warn',
      msg: line,
      meta: {
        engine,
        branch: lane.branch,
        head: lane.head,
        mode: set.mode,
        count: n,
        findings: at,
        ...(v.why ? { notChecked: v.why } : {}),
      },
    });
  } catch {
    /* the line says it */
  }
  return {
    say: `\n${line}${
      at.length
        ? `: ${at
            .slice(0, 3)
            .map((f) => `${f.file}:${f.line} ${f.kind}`)
            .join(', ')}`
        : ''
    }`,
    kept: { head: lane.head, n },
  };
}
