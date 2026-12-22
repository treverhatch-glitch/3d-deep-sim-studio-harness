/**
 * harness/pipelines/config-kickoff/core.mjs — the kickoff guard every session start passes (harness/start-gate.mjs).
 *   kickoffGuard({ root, task, role })  ->  { ok, stage, why, task (its record), stages, record }
 * Order: the task's record -> config (the problems harness/config-registry.mjs finds in studio/game.json) -> Bible
 * (bible-v2.mjs bibleGateCheck) -> style lock (storyboard.mjs styleLockGateCheck). It stops at the first refusal.
 * Work that prepares the game (isPreproductionTask) starts while the Bible is unsigned or a setting is wrong: it is what
 * puts them right. A studio with no version 2 Bible and no kickoff.requireSignedV2 is not held (bibleGateCheck).
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR, readRecentEvents } from '../../event.mjs';
import { readJson, writeJson } from '../../fsafe.mjs';
import { FRAGMENT_DIR, registryReportSync } from '../../config-registry.mjs';
import { bibleGateCheck, isPreproductionTask } from '../../bible-v2.mjs';
import { styleLockGateCheck } from '../../storyboard.mjs';
import { definePipeline } from '../run.mjs';
import { judge, refusalOf } from '../lane-hardware/refusals.mjs';

const stampOf = (file) => { const s = fs.statSync(file); return `${path.basename(file)}:${s.mtimeMs}:${s.size}`; };
const cacheFile = (root) => path.join(root === REPO_ROOT ? STUDIO_STATE_DIR : path.join(root, '.studio'), 'cache', 'config-report.json');

/**
 * The registry's problems with studio/game.json. The report starts a child process, so it is kept until the file, a
 * fragment or the registry changes. A report that failed is an error and is not kept.
 */
export function configProblems(root, deps = {}) {
  const file = path.join(root, 'studio', 'game.json');
  const fragments = fs.readdirSync(FRAGMENT_DIR).filter((n) => n.endsWith('.mjs')).sort().map((n) => path.join(FRAGMENT_DIR, n));
  const key = [file, ...fragments, path.join(FRAGMENT_DIR, '..', 'config-registry.mjs')].map(stampOf).join('|');
  const kept = readJson(cacheFile(root), null);
  if (kept?.key === key && Array.isArray(kept.problems)) return { problems: kept.problems, cached: true };
  const r = (deps.registryReport || registryReportSync)({ file });
  if (r.error) return { problems: [], error: r.error, cached: false };
  try { writeJson(cacheFile(root), { key, problems: r.problems }); } catch (err) {
    process.stderr.write(`[config-kickoff] the config report could not be kept (${err.message}): the next start reads it again\n`);
  }
  return { problems: r.problems, cached: false };
}

/** The task with the facts the guards judge. The callers pass an id: its task.added event has them, the caller has the role. */
function resolveTask(c) {
  const { task, role, deps } = c;
  c.facts = task;
  if (task && typeof task !== 'object') {
    const added = (deps.events || (() => readRecentEvents(50000)))().filter((e) => e?.type === 'task.added' && e.task === task).pop();
    c.found = Boolean(added);
    c.facts = { ...(added?.meta || {}), id: task, role: role || added?.meta?.role || '' };
  }
  return { ok: true, data: { id: c.facts?.id || null, found: c.found !== false } };
}

/** A denial that judged a task by its role alone says so: a wrong id or an old event log is then the first thing to look at. */
function answer(c, g, code) {
  if (!g || g.ok) return { ok: true };
  const blind = c.found === false ? ` [${c.task} has no task.added event here: judged by the role "${c.role || 'none'}" alone]` : '';
  return { ok: false, why: `${g.why || code}${blind}`, data: { reason: g.reason || code } };
}

function checkConfig(c) {
  const { problems, error } = configProblems(c.root, c.deps);
  const why = error ? `config_unreadable: ${error}` : `config_invalid: studio/game.json: ${problems.slice(0, 4).join('; ')}`;
  return error || problems.length ? answer(c, { ok: false, why, reason: why.split(':')[0] }, 'config_invalid') : { ok: true };
}

const checkBibleLock = (c) => {
  const { root, role, deps, facts } = c;
  return answer(c, (deps.bibleGuard || bibleGateCheck)({ root, task: facts, role, bible: deps.bible }), 'bible_unsigned_or_incomplete');
};
const checkStyleLock = (c) => {
  const { root, role, deps, facts } = c;
  const g = (deps.styleLockGuard || styleLockGateCheck)({ root, task: facts, role, enforce: deps.enforceStyleLock });
  return answer(c, g, 'style_lock_missing');
};

const wantsConfig = ({ root, role, facts }) => {
  if (isPreproductionTask(facts, role)) return 'preparation work starts with a wrong setting: it is what puts it right';
  return fs.existsSync(path.join(root, 'studio', 'game.json')) || 'there is no studio/game.json';
};
const unlessOff = (name, applies = () => true) => (c) => (c.deps[name] === null ? `${name} is off for this question` : applies(c));

const pipeline = definePipeline({ domain: 'config-kickoff', stages: [
  { id: 'task', run: resolveTask },
  { id: 'schema', applies: unlessOff('registryReport', wantsConfig), run: checkConfig },
  { id: 'bible', applies: unlessOff('bibleGuard'), run: checkBibleLock },
  { id: 'style-lock', applies: unlessOff('styleLockGuard'), run: checkStyleLock },
] });

/**
 * May this session start as far as the studio's own preparation goes? Quiet when it may; a refusal writes
 * .studio/records/config-kickoff/<task or role>.json and one event. silent: a dry run. deps: a test's stand-ins (null: off).
 */
export function kickoffGuard({ root = REPO_ROOT, task = null, role = '', silent = false, now = Date.now(), emit, deps = {} } = {}) {
  const c = { root, role, deps, task };
  const id = task && typeof task === 'object' ? task.id : task;
  const r = judge(pipeline, c, { key: id || `role-${role || 'none'}`, root, now, emit, silent });
  const no = refusalOf(r);
  return { ok: !no, stage: no?.stage || null, why: no?.why || '', reason: no?.data.reason || '', task: c.facts,
    stages: r.stages, record: r.file };
}
