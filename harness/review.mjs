#!/usr/bin/env node
/**
 * harness/review.mjs — a second opinion on a task's whole diff, from a model that did not build it.
 *   npm run review -- <TASK_ID> [--model <m>] [--dry-run]
 *   npm run review -- record <TASK_ID> --by <name> --family <anthropic|openai|google|xai|…> --file <review.md>   one made elsewhere
 * The reviewer is studio/review.json "command" (reads the prompt on stdin, e.g. "codex exec --sandbox read-only -", with its "model"),
 * else `claude -p` in a session of its own without tools. It gets the task, the spec, what the harness's checks say and the diff
 * by file, in at most "maxParts" requests. The note goes to studio/reviews/; review-notes.mjs says which notes count.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { askModel } from './ask-model.mjs';
import { parseNextQueue } from './board.mjs';
import { taskType } from './done-check.mjs';
import { engineRepo, engineTarget, engineTask } from './engine-tracks.mjs';
import { emitEvent, readRecentEvents, REPO_ROOT } from './event.mjs';
import { modelFamily } from './families.mjs';
import { gitText, isoDay } from './helpers.mjs';
import { isMain } from './is-main.mjs';
import { STRONG } from './models.mjs';
import { DECIDER_ROLES, WORKER_NAME } from './permission.mjs';
import { coverageLine, dropCoverage, harnessFacts, joinAnswers, partMessages, planParts } from './review-parts.mjs';
import { REVIEWS, reviewSettings, SAME_FAMILY } from './review-notes.mjs';
import { scrub } from './secrets.mjs';
import { taggedCommits } from './task-changes.mjs';
import { mainRoot } from './main-root.mjs';

const CAP = 24000;
const PATCH = ['--no-color', '--no-ext-diff', '-M', '-U5'];
const VERDICT = /^[ \t>*_#-]*verdict\**\s*:\**\s*(approve[sd]?|lgtm|changes|request(?:ed)? changes|changes requested|reject(?:ed)?)\b/gim;
const verdictOf = (text) => {
  const v = [...String(text).matchAll(VERDICT)].at(-1)?.[1]?.toLowerCase();
  return v ? (/^(approve|lgtm)/.test(v) ? 'approve' : 'changes') : null;
};

/** The task's diff and who built it: { task, type, builder, commits, files, diff } or { error }. */
export function gather(id, { implementer = '' } = {}) {
  const q = parseNextQueue();
  const task = [...q.inProgress, ...q.backlog, ...q.done].find((t) => t.id === id);
  if (!task) return { error: `${id} is not on the board.` };
  const e = engineTask(id);
  let [commits, files, diff] = [[], [], ''];
  if (e?.branch) {
    const repo = engineRepo(e.engine) || mainRoot();
    const range = `${engineTarget(e.engine).cfg.target}...${e.branch}`;
    commits = gitText(repo, 'log', '--format=%H', range.replace('...', '..')).split('\n').filter(Boolean);
    files = gitText(repo, 'diff', '--name-only', range).split('\n').filter(Boolean);
    diff = gitText(repo, 'diff', ...PATCH, range);
  } else {
    const mine = taggedCommits(id).reverse();
    commits = mine.map((c) => c.hash);
    files = [...new Set(mine.flatMap((c) => c.files))];
    diff = mine.map((c) => gitText(REPO_ROOT, 'show', '--format=', '--patch', ...PATCH, c.hash)).join('\n');
  }
  if (!commits.length) return { error: `${id} has no commits yet (the commit hook tags them when STUDIO_LOCK_OWNER is set).` };
  const builder = implementer || readRecentEvents(50000).findLast((x) => x.task === id && x.type === 'task.start' && x.model)?.model;
  return builder
    ? { task, type: taskType(task), builder, commits, files, diff }
    : { error: `Which model built ${id}? --implementer <model>` };
}

/** Write the note. body: the reviewer's words; its own verdict line is replaced by the one the checks read. */
function writeNote(g, { family, model, by, body, coverage = null, how }) {
  const verdict = verdictOf(body) === 'approve' ? 'approve' : 'request changes';
  const built = modelFamily(g.builder);
  const file = `${REVIEWS}/${isoDay()}-${g.task.id}-${String(model || by).replace(/[^a-z0-9.-]+/gi, '-')}.md`;
  const text = [
    `model-family: ${family}`,
    `implementer-family: ${built}`,
    ...(family === built ? [SAME_FAMILY] : []),
    '',
    `# Review of ${g.task.id}: ${g.task.title}`,
    '',
    how,
    ...(coverage ? ['', coverageLine(coverage)] : []),
    '',
    `Verdict: ${verdict}`,
    '',
    '## Notes',
    '',
    scrub(
      dropCoverage(body)
        .replace(/^[ \t>*_#-]*verdict\**\s*:.*$/gim, '')
        .trim(),
    ).text || '(none)',
    '',
  ].join('\n');
  fs.mkdirSync(path.join(REPO_ROOT, REVIEWS), { recursive: true });
  fs.writeFileSync(path.join(REPO_ROOT, file), text);
  emitEvent({
    type: 'review.written',
    agent: by || `reviewer:${model}`,
    task: g.task.id,
    to: 'producer',
    msg: `${g.task.id} reviewed by ${model || by}: ${verdict}`,
  });
  return { ok: true, file, verdict };
}

export async function review(id, { model = '', implementer = '', dryRun = false, ask = askModel } = {}) {
  const g = gather(id, { implementer });
  if (g.error) return { ok: false, why: g.error };
  const s = reviewSettings();
  const use = model || s.model || STRONG;
  const plan = planParts(g.diff, { cap: CAP, maxParts: s.maxParts || 8, files: g.files, clean: (t) => scrub(t).text });
  if (dryRun)
    return { ok: true, message: `Would ask ${use} about ${id}: ${coverageLine(plan.coverage)}, in ${plan.parts.length} request(s)` };
  const spec = g.files
    .filter((f) => /^studio\/bible\/systems\/.+\.md$/.test(f) && fs.existsSync(path.join(REPO_ROOT, f)))
    .map((f) => fs.readFileSync(path.join(REPO_ROOT, f), 'utf8').slice(0, 6000))
    .join('\n\n');
  const check = spawnSync(process.execPath, [fileURLToPath(new URL('./done-check.mjs', import.meta.url)), id], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 600000,
    windowsHide: true,
  });
  const facts = harnessFacts(scrub(`${check.stdout || ''}${check.stderr || ''}`).text, g.type);
  const answers = [];
  for (let i = 0; i < plan.parts.length; i += 1) {
    const prompt = partMessages({ task: g.task, type: g.type, builder: g.builder, commits: g.commits.length, plan, spec, i, facts })
      .map((m) => m.content)
      .join('\n\n');
    const r = await ask({ prompt, model: use, cmd: s.command || '', what: `a review of ${id}` });
    if (!r.ok) return { ok: false, why: `no review: ${r.why}` };
    answers.push({ text: r.text, model: use, verdict: verdictOf(r.text) });
  }
  const r = writeNote(g, {
    family: modelFamily(use),
    model: use,
    body: joinAnswers(plan, answers),
    coverage: plan.coverage,
    how: `Reviewer: ${use}, asked by \`npm run review\` in a session of its own. Built by: ${g.builder}. ${g.commits.length} commit(s).`,
  });
  return { ...r, message: `${id}: ${r.verdict} from ${use}. ${coverageLine(plan.coverage)}. ${r.file}` };
}

/** A review somebody made outside the harness. A worker may not record one: it would approve its own work. */
export function record(id, { by, family, file, implementer = '', env = process.env }) {
  const no = (why) => ({ ok: false, why });
  if (!by || !file) return no('Usage: npm run review -- record <ID> --by <name> --family <name> --file <review.md>');
  if ((env.STUDIO_ROLE && !DECIDER_ROLES.test(env.STUDIO_ROLE)) || WORKER_NAME.test(env.STUDIO_LOCK_OWNER || ''))
    return no('Refused: a worker session does not record a review; a person, the Producer or the Director does.');
  const fam = modelFamily(family);
  if (!family || fam === 'unknown') return no(`"${family || ''}" is no model family (anthropic, openai, google, xai, deepseek, …).`);
  const body = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (!verdictOf(body)) return no(`${file} has no verdict line: end it with "VERDICT: APPROVE" or "VERDICT: CHANGES".`);
  const g = gather(id, { implementer });
  if (g.error) return no(g.error);
  if (fam === modelFamily(g.builder) && reviewSettings().sameFamily === 'off')
    return no(`Refused: ${fam} built it too, and studio/review.json has sameFamily off.`);
  const r = writeNote(g, { family: fam, by, body, how: `Reviewed by ${by} (${fam}) outside the harness. Built by: ${g.builder}.` });
  return { ...r, message: `${id}: ${r.verdict}, recorded from ${by}. ${r.file}` };
}

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  const flag = (k) => (a.includes(`--${k}`) ? a[a.indexOf(`--${k}`) + 1] || '' : '');
  const id = a.find((x) => /^T-\d+$/.test(x));
  const o = {
    model: flag('model'),
    implementer: flag('implementer'),
    by: flag('by'),
    family: flag('family'),
    file: flag('file'),
    dryRun: a.includes('--dry-run'),
  };
  Promise.resolve(
    !id
      ? {
          ok: false,
          why: 'Usage: npm run review -- <TASK_ID> [--model <m>] [--dry-run] | record <TASK_ID> --by <name> --family <name> --file <review.md>',
        }
      : a[0] === 'record'
        ? record(id, o)
        : review(id, o),
  ).then((r) => {
    (r.ok ? console.log : console.error)(r.message || r.why);
    process.exitCode = r.ok ? 0 : 1;
  });
}
