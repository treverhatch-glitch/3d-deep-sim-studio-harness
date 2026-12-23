#!/usr/bin/env node
/**
 * harness/done-check.mjs — what "done" means for each kind of task, checked by a script. The kind comes from how the task was added
 * (task add --type), else from the first word of its title, else from its role.
 *   node harness/done-check.mjs <TASK_ID>     what is there and what is missing
 */
import fs from 'node:fs';
import path from 'node:path';
import { failsBefore, isTestRegression } from './fails-before.mjs';
import { judgeRed, readBaseline } from './baseline.mjs';
import { parseReview } from './bible.mjs';
import { parseNextQueue } from './board.mjs';
import { enginesCorePaths } from './engine-facts.mjs';
import { engineTask } from './engine-tracks.mjs';
import { readRecentEvents, REPO_ROOT } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { gitOut, isoDay } from './helpers.mjs';
import { isMain } from './is-main.mjs';
import { proofStatus } from './proof.mjs';
import { regressionHowTo, regressionMissing } from './regression-howto.mjs';
import { approvals } from './review-notes.mjs';
import { startedAt, taggedCommits, taskChanges } from './task-changes.mjs';
import { judgeFiles } from './type-evidence.mjs';
import { visualCheckRows } from './visual-check.mjs';

/** The row a train's own full run stands in for. */
export const FULL_VERIFY = 'Full verify green after the last change';
export const TYPES = {
  change: { skill: 'builder', means: 'the work is there, and a full `npm run verify` passed after the last change' },
  chore: {
    skill: 'builder',
    means: 'the work is there, and a full `npm run verify` passed after the last change (no regression to write)',
  },
  bug: {
    skill: 'bug',
    means:
      'a regression in qa/regressions/ that fails on the code before the fix and passes with it, a lesson in studio/memory/failures.md, and a green verify',
  },
  docs: { skill: 'docs', means: 'a changed .md file, and a green verify' },
  system: {
    skill: 'system',
    means:
      'a spec in studio/bible/systems/ that ends with "## For the next agent", the change with its tests, a green verify, and an approving review of the whole diff',
  },
  balance: {
    skill: 'balance',
    means: 'a sweep (studio/balance/latest.md) that has the current value in it, newer than the last change to the game',
  },
  fun: { skill: 'playtest', means: 'a report in studio/fun/latest.md, newer than the last change to the game' },
  playtest: { skill: 'playtest', means: 'a playthrough of the current build' },
  study: { skill: 'study', means: 'a study.md of 120 words or more under studio/research/' },
  research: { skill: 'research', means: 'docs/research/<ID>.md with a "Sources" section that has at least one link' },
  review: { skill: 'review', means: 'a note in studio/reviews/ that names the task or commit and gives a verdict' },
  direction: {
    skill: 'direction',
    means: 'a review in studio/bible/reviews/ with the phase, what it checked, a verdict and the next tasks',
  },
  art: { skill: 'art', means: 'designs proposed to the game dev (npm run asset -- propose); approving them is theirs' },
  none: { skill: '', means: 'nothing to check (coordination work)' },
};
const TITLES = [
  [/^(?:fix\b.*\b(?:docs?|readme|\w+\.md)$|docs?\b)/i, 'docs'],
  [/^(?:fix (?:the )?(?:build|ci|toolchain|deps|dependencies)|chore|build|ci|bump|upgrade)\b/i, 'chore'],
  [/^(?:bug|fix)\b/i, 'bug'],
  [/^director review\b/i, 'direction'],
  [/^(?:plan|sign the game bible|check forced done)\b/i, 'none'],
  [/^(system|study|research|balance|fun|playtest|review|art)\b/i, null],
];
const ROLES = {
  producer: 'none',
  human: 'none',
  planner: 'none',
  playtester: 'playtest',
  balancer: 'balance',
  'fun-tester': 'fun',
  reviewer: 'review',
  'reference-scout': 'study',
  rnd: 'study',
  director: 'direction',
  art: 'art',
};
const CODE_TYPES = ['change', 'bug', 'chore', 'docs', 'system'];

const metaOf = (id) => readRecentEvents(50000).findLast((e) => e.type === 'task.added' && e.task === id)?.meta || {};
/** { type, source }. */
export function typeOf(task) {
  const set = metaOf(task?.id).type;
  if (TYPES[set]) return { type: set, source: 'set when it was added' };
  for (const [rx, type] of TITLES) {
    const m = rx.exec(task?.title || '');
    if (m) return { type: type || m[1].toLowerCase(), source: 'from its title' };
  }
  return { type: ROLES[task?.role] || 'change', source: `from its role (${task?.role || 'none'})` };
}
export const taskType = (task) => typeOf(task).type;
export const doneMeans = (task) => TYPES[taskType(task)].means;

const abs = (rel) => path.join(REPO_ROOT, rel);
const text = (rel) => (fs.existsSync(abs(rel)) ? fs.readFileSync(abs(rel), 'utf8') : '');
const mtime = (rel) => fs.statSync(abs(rel), { throwIfNoEntry: false })?.mtimeMs || 0;
const words = (t) => (t.match(/[\p{L}\p{N}]{2,}/gu) || []).length;
/** The files under a folder whose name matches, written since. */
const written = (dir, rx, since) =>
  (fs.existsSync(abs(dir)) ? fs.readdirSync(abs(dir), { recursive: true }) : [])
    .map((f) => `${dir}/${String(f).replace(/\\/g, '/')}`)
    .filter((f) => rx.test(f) && !/readme\.md$/i.test(f) && mtime(f) >= since);
const gameChangedAt = () => Number(gitOut(REPO_ROOT, 'log', '-1', '--format=%ct', '--', 'game', 'engine')) * 1000 || 0;

/** Why the last full verify does not cover this work, or ''. It must be of this very commit, on a clean tree. */
export function verifyWhy(id, { lastAt = 0 } = {}) {
  const owner = process.env.STUDIO_LOCK_OWNER;
  const run =
    (/^[\w.-]+$/.test(owner || '') && readJson(abs(`.studio/gates/${owner}-full.json`), null)) ||
    readJson(abs('.studio/gates-last-full.json'), null);
  if (!run) return 'no full `npm run verify` has been recorded';
  if (run.partial) return 'the last verify was a part of it (--only); run the full `npm run verify`';
  if (Date.parse(run.at) < lastAt)
    return `your files changed after the last full verify (${String(run.at).slice(11, 16)} UTC); run it again`;
  const head = gitOut(REPO_ROOT, 'rev-parse', 'HEAD');
  if (head && run.head !== head)
    return `the last verify ran on commit ${String(run.head || '?').slice(0, 8)}, not on this one (${head.slice(0, 8)}); run it again`;
  if (run.dirty)
    return 'the last verify ran with uncommitted changes, so it tested something other than this commit; commit, then run it again';
  const red = (run.rows || []).filter((r) => r.required && !r.ok);
  const base = red.length ? readBaseline(id) : null;
  // What was red already when the task was claimed is not held against it.
  const fresh = base ? judgeRed(run.rows, base).fresh : red;
  return fresh.length
    ? `the last verify failed: ${fresh.map((f) => `${f.id}${f.failures?.length ? ` (${f.failures.slice(0, 3).join('; ')})` : ''}`).join(', ')}`
    : '';
}

/** A bug's own rows: a test that catches it, shown to fail before the fix, and what was learned. */
function bugRows(task, since, row) {
  const whole = (j) => isTestRegression(j) && Number.isInteger(j.seed) && j.test?.file && j.test?.name;
  const found = written('qa/regressions', /\.json$/, since).map((f) => ({ f, j: readJson(abs(f), {}) }));
  const regs = found.filter((x) => whole(x.j));
  const short = found.filter((x) => !whole(x.j)).map((x) => `${x.f} misses ${regressionMissing(x.j).join(', ')}`);
  const fix = taggedCommits(task.id).at(-1)?.hash;
  row(
    'Regression saved (a seeded test of the game)',
    regs.length,
    `no regression in qa/regressions/ since this task started${short.length ? `; ${short.join('; ')}` : ''}. ${regressionHowTo(task.id, { fix }).join(' ')}`,
  );
  if (regs.length) {
    const tried = fix
      ? regs.map((x) => failsBefore(abs(x.f), `${fix}^`))
      : [{ ok: false, why: `no commit is tagged Studio-Task: ${task.id} yet: commit the fix first` }];
    row(
      'Regression fails on the code before the fix',
      tried.some((r) => r.ok),
      tried.map((r) => r.why).join('; '),
    );
  }
  const heads = text('studio/memory/failures.md').match(/^### .+$/gm) || [];
  row(
    'Lesson written in studio/memory/failures.md',
    heads.some(
      (h) =>
        h.includes(task.id) ||
        regs.some((x) => x.j.id && h.includes(x.j.id)) ||
        (/\[(\d{4}-\d\d-\d\d)\]/.exec(h)?.[1] >= isoDay(since) && mtime('studio/memory/failures.md') >= since),
    ),
    `no "### " heading in studio/memory/failures.md names ${task.id} or is dated since the task started: symptom, cause, how it was found, the fix`,
  );
}

const NOTES = {
  balance(_task, since, row) {
    const f = 'studio/balance/latest.md';
    row('A sweep since the task started', mtime(f) >= since, 'no sweep since this task started (npm run tune -- sweep --write)');
    row('It has the current value in it', /\(current\)/.test(text(f)), 'the sweep has no "(current)" row');
    row('It is newer than the last change to the game', mtime(f) >= gameChangedAt(), 'the game changed after the sweep; run it again');
  },
  fun(_task, since, row) {
    row(
      'A fun report since the task started',
      mtime('studio/fun/latest.md') >= Math.max(since, gameChangedAt()),
      'write what you saw and felt on the current build in studio/fun/latest.md',
    );
  },
  playtest(_task, since, row) {
    row(
      'A playthrough of the current build',
      written('.studio/playthroughs', /./, Math.max(since, gameChangedAt())).length,
      'nobody played the current build since this task started (npm run playthrough)',
    );
  },
  study(_task, since, row) {
    row(
      'A study.md of 120 words or more',
      written('studio/research', /study\.md$/, since).some((f) => words(text(f)) >= 120),
      'no study.md of 120 words under studio/research/ since this task started: the findings and the tasks they lead to',
    );
  },
  research(task, _since, row) {
    const f = `docs/research/${task.id}.md`;
    row(`The write-up at ${f}`, words(text(f)) >= 60, 'no write-up yet: the question, what was found, what is not verified, the sources');
    row(
      'Its "Sources" section has a link',
      /^#+\s*sources\b[\s\S]*https?:\/\//im.test(text(f)),
      'list each source with its link under "## Sources"',
    );
  },
  review(_task, since, row) {
    const notes = written('studio/reviews', /\.md$/, since).map(text);
    row(
      'A review note that names the task or commit it is about',
      notes.some((t) => /\bT-\d+\b|\b[0-9a-f]{7,40}\b/.test(t)),
      'no such note in studio/reviews/ since this task started',
    );
    row(
      'It gives a verdict',
      notes.some((t) => /^[ \t>*_#-]*verdict[ \t*_]*:/im.test(t)),
      'the note has no "Verdict:" line (approve, request changes)',
    );
  },
  direction(_task, since, row) {
    const all = written('studio/bible/reviews', /\.md$/, since)
      .map((f) => parseReview(abs(f)))
      .filter(Boolean);
    row('A review in studio/bible/reviews/', all.length, 'no review since this task started (npm run bible -- review)');
    row(
      'With the phase, what it checked, a verdict and next tasks',
      all.some((r) => r.phase && r.verdict && /pillar:|layer:/i.test(r.checked) && r.next),
      'it needs "Phase: 1|2|3", "Checked: pillar:… layer:…", "Verdict: on course|drifting|off course|phase-ready" and a "## Next" list',
    );
  },
  art(task, since, row) {
    const mine = (readJson(abs('studio/art/designs.json'), {})?.designs || []).filter(
      (d) => d.task === task.id || Date.parse(d.at) >= since,
    );
    row(
      'Designs proposed to the game dev',
      mine.length,
      'no design proposed since this task started (npm run asset -- propose <file> --title "…")',
    );
  },
  none() {},
};

/** { ok, type, typeSource, means, skill, checks: [{ label, ok, why }], missing, warnings, since }. noop: closed because nothing had to change. */
export function checkDone(task, since = startedAt(task.id), { noop = false } = {}) {
  const typed = typeOf(task);
  let { type } = typed;
  const checks = [];
  const row = (label, ok, why) => checks.push({ label, ok: Boolean(ok), why: ok ? null : why });
  const engine = CODE_TYPES.includes(type) ? engineTask(task.id) : null;
  const skill = TYPES[type].skill ? `studio/skills/${TYPES[type].skill}.md` : null;
  if (engine) {
    // The work is on a branch of the game's project: the train that lands it runs every check there.
    row('Its branch is named', engine.branch, `name the branch: npm run task -- done ${task.id} --branch <name>`);
  } else if (CODE_TYPES.includes(type)) {
    const ch = taskChanges(task.id, since);
    // A "bug" whose change holds no game logic (tests, words, settings) has nothing to replay.
    if (type === 'bug' && ch.commits.length && judgeFiles(ch.files, { exists: (f) => fs.existsSync(abs(f)) }).onlyNonLogic) {
      type = 'change';
      typed.source = 'no game logic changed, so there is no regression to write';
    }
    if (type === 'system') {
      const specs = written('studio/bible/systems', /\.md$/, since).filter((f) => f.includes(task.id) || text(f).includes(task.id));
      row(
        `A spec that names ${task.id} in studio/bible/systems/`,
        specs.some((f) => words(text(f)) >= 80 && /^##\s*For the next agent/im.test(text(f))),
        'write what it does, its rules and numbers, how it is tested, and end with "## For the next agent" (80 words or more)',
      );
    }
    if (type === 'bug') bugRows(task, since, row);
    if (!noop) {
      row(
        type === 'docs' ? 'Docs changed for this task' : 'Changes exist for this task',
        ch.files.some((f) => type !== 'docs' || f.endsWith('.md')),
        `nothing changed for ${task.id} since it started${type === 'docs' ? ' in any .md file' : ''}. If nothing had to: --no-op "<why>"`,
      );
      const why = verifyWhy(task.id, ch);
      row(FULL_VERIFY, !why, why);
    }
    const core = enginesCorePaths();
    if (type === 'system' || ch.files.some((f) => core.some((c) => `/${f}`.includes(`/${c}`)))) {
      const a = approvals(task.id, since);
      row('Approved by a reviewer who did not build it', a.ok, a.why);
    }
  } else NOTES[type](task, since, row);
  if (['renderer', 'both'].includes(metaOf(task.id).part) && ['change', 'bug', 'system'].includes(type)) {
    const p = proofStatus(task.id, since);
    row(
      'Screenshots, each with a line saying what it shows',
      p.shots && p.fresh,
      `no screenshots for ${task.id} since it started (docs/PLAYTHROUGH.md)`,
    );
    row('Checked by someone other than the builder', p.checked, p.wrong || 'nobody else has looked at them yet');
  }
  checks.push(...visualCheckRows(task.id));
  const missing = checks.filter((c) => !c.ok).map((c) => c.why);
  return { ok: !missing.length, type, typeSource: typed.source, means: TYPES[type].means, skill, checks, missing, warnings: [], since };
}

if (isMain(import.meta.url)) {
  const q = parseNextQueue();
  const task = [...q.inProgress, ...q.backlog, ...q.done].find((t) => t.id === process.argv[2]);
  if (!task) {
    console.error('Usage: node harness/done-check.mjs <TASK_ID>');
    process.exit(1);
  }
  const r = checkDone(task);
  console.log(
    [
      `${task.id} is a "${r.type}" task (${r.typeSource}). Done means: ${r.means}.${r.skill ? ` How: ${r.skill}` : ''}`,
      ...r.checks.map((c) => `  [${c.ok ? 'x' : ' '}] ${c.label}${c.ok ? '' : `: ${c.why}`}`),
      r.ok ? 'Ready to finish.' : 'Not done yet.',
    ].join('\n'),
  );
  process.exit(r.ok ? 0 : 1);
}
