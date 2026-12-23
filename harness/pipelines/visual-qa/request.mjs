/**
 * harness/pipelines/visual-qa/request.mjs — does a landing need the visual pipeline, and with what? (harness/after-land.mjs
 * afterLandStart asks at every landing and puts the answer in its waiting request.) Engine-agnostic.
 *   visualRequest(a) -> null, or { adapter, project, repo, to, verdict, lanes, graphics, sound }
 * A landing in an engine project that changed a picture or a sound needs it, with no setting. So does one of a studio
 * that writes its own capture report (visual.report or visual.budgets set) when a step of it runs or its report is of
 * this commit. visual.postLand false turns the whole step off. verdict: 'red' (a red post-land check), 'none' (landed,
 * not verified yet) or 'green'. A request that still waited is merged in, so no landing's lanes or files are lost.
 */
import path from 'node:path';
import { readJson } from '../../fsafe.mjs';
import { isSoundFile } from '../../audio-gate.mjs';
import { readState, unverifiedLanes } from '../../two-phase-state.mjs';
import { visualConfig } from '../../visual-post.mjs';
import { pipelineAdapters } from '../../engines/pipelines.mjs';

const MAX_FILES = 200;
const adapters = () => Object.entries(pipelineAdapters('visualPaths')).map(([id, a]) => ({ id, ...a }));
const gameOf = (root) => readJson(path.join(root, 'studio', 'game.json'), null) || {};

/** Is a capture report of this commit? */
export const isOf = (report, commit) => {
  const c = String(report?.commit || '');
  return c.length >= 7 && Boolean(commit) && (c.startsWith(commit) || commit.startsWith(c));
};

/** The file a studio's own capture step writes. */
export const reportFile = (root, engine, cfg = visualConfig(root)) => path.resolve(root,
  cfg.report.replace(/\{engine\}/g, engine || 'engine'));

function ownCapture({ root, engine, to, hit }) {
  const v = gameOf(root).visual;
  const set = Boolean(v && (v.report || Object.keys(v.budgets || {}).length));
  return set && (hit || isOf(readJson(reportFile(root, engine), null), to));
}

/** 'none' while a lane of the landing still waits for its post-land check, else 'green'. */
function verdictNow({ root, engine, tasks }) {
  const waiting = new Set(unverifiedLanes(readState(root, engine)).map((l) => l.task));
  return tasks.some((t) => waiting.has(t)) ? 'none' : 'green';
}

/** The verdict when the pictures are ready: a landing that was not verified yet may be by now, or may be reverted. */
export function verdictAtRun({ root, engine, verdict, lanes }) {
  if (verdict !== 'none') return verdict;
  const st = readState(root, engine);
  const waiting = new Set(unverifiedLanes(st).map((l) => l.task));
  if (lanes.some((l) => waiting.has(l.task))) return 'none';
  const verified = new Set(st.history.filter((h) => h.kind === 'verified').flatMap((h) => h.lanes || []));
  return lanes.length && lanes.every((l) => verified.has(l.task)) ? 'green' : 'red';
}

const joined = (a, b) => [...new Set([...a, ...b])].slice(0, MAX_FILES);

export function visualRequest({ root, engine, repo, to, paths, hit = false, tasks = [], lanes = null, verdict = null, waiting = null }) {
  if (!visualConfig(root).postLand) return null;
  const engineCfg = gameOf(root).engines?.[engine] || {};
  const found = adapters().map((a) => {
    const graphics = a.graphicsOf(paths, engineCfg);
    const sound = paths.filter(isSoundFile);
    const project = graphics.length || sound.length ? a.projectOf(repo, to, [...graphics, ...sound]) : null;
    return { adapter: a.id, project, graphics: graphics.slice(0, MAX_FILES), sound: sound.slice(0, MAX_FILES) };
  }).find((x) => x.project !== null);
  if (!found && !ownCapture({ root, engine, to, hit })) return waiting || null;
  const mine = lanes?.length ? lanes : tasks.map((task) => ({ task }));
  const now = { ...(found || { adapter: null, project: null, graphics: [], sound: [] }), repo, to,
    verdict: verdict || verdictNow({ root, engine, tasks: mine.map((l) => l.task) }), lanes: mine };
  if (!waiting) return now;
  // The newest build shows the waiting landing's work too. The lanes of a red check get no golden frame from it.
  const older = waiting.verdict === 'red' ? [] : (waiting.lanes || []).filter((l) => !mine.some((m) => m.task === l.task));
  const verdicts = [now.verdict, ...(older.length ? [waiting.verdict] : [])];
  return { ...now, adapter: now.adapter || waiting.adapter, project: now.project ?? waiting.project, lanes: [...older, ...mine],
    verdict: ['red', 'none'].find((v) => verdicts.includes(v)) || 'green',
    graphics: joined(now.graphics, waiting.graphics || []), sound: joined(now.sound, waiting.sound || []) };
}
