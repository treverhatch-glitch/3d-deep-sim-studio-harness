#!/usr/bin/env node
/**
 * harness/pipelines/visual-qa/auto-shots.mjs — the pictures of a landing, kept and named; and a builder's own.
 *   keepShots(c)      the stage "shots": every landing that changed a picture has its tour pictures in
 *                     .studio/builds/<train>-<engine>/<engine>-run/ with shots.json, or the name of what was missing there
 *   shotsLine(a)      what the landing post says of them (harness/landing-post.mjs): the folder, or why there are none
 *   landedBuildOf()   the build the land run itself reported, so no builds folder has to be set
 *   noteTourBuild(a)  the build of a post-land run, for a landing whose build was put off (harness/two-phase-post.mjs)
 *   captureLane(a)    before and after pictures of a task's lane: npm run engine -- capture --lane <T-x> [--exe <player>]
 * The newest KEEP folders stay. Engine-agnostic: an adapter finds, builds and runs the player.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { queueNotice } from '../../comm-notice.mjs';
import { pidAlive, readJson, writeJson } from '../../fsafe.mjs';
import { engineFileOf, fileSafe, git, gitOut, mtimeMs, short8, slash, slashRel, stdoutOf } from '../../helpers.mjs';
import { presetsOf } from '../../visual-budgets.mjs';

const KEEP = 5;
const LIST = 'shots.json';
const OK_BUILD = /^(pass|passed|ok|green|success|succeeded|done)$/i;
const buildsDir = (root) => path.join(root, '.studio', 'builds');
const shotsDir = (root, engine, train) => path.join(buildsDir(root), `${fileSafe(train)}-${engine}`, `${engine}-run`);
const tourBuildFile = engineFileOf('tour-build.json');
const tellPath = (root, dir) => slashRel(path.relative(root, dir));
const sameCommit = (a, b) => Boolean(a && b) && (a.startsWith(b) || b.startsWith(a));

/** Copies each preset's first frame to dir as <preset>.png: { files, problems }. */
function copyFrames(report, reportDir, dir) {
  const [files, problems] = [[], []];
  fs.mkdirSync(dir, { recursive: true });
  for (const e of presetsOf(report)) {
    const from = path.resolve(reportDir, String(e.frameFiles?.[0] || ''));
    const name = `${fileSafe(e.preset)}.png`;
    if (!e.frameFiles?.length) { problems.push(`preset ${e.preset} names no picture`); continue; }
    try {
      fs.copyFileSync(from, path.join(dir, name));
      files.push(name);
    } catch (err) { problems.push(`preset ${e.preset}: ${err.message}`); }
  }
  return { files, problems };
}

const codeOf = (tour) => String(tour?.kind || 'no-tour').toUpperCase().replace(/[^A-Z]+/g, '_');

/** What stopped the tour, as a name and a reason. A stage before this one is red with the same reason. */
function missing(c) {
  if (!c.own && !c.build?.player && c.adapter) return { code: 'NO_BUILD', why: c.build?.why || 'no build of the landing was found' };
  const none = c.adapter ? 'the tour ended without a report' : 'no capture report of this commit was written';
  return { code: codeOf(c.tour), why: c.tour?.why || none };
}

/** The oldest folders of this engine past KEEP. Only what this file wrote goes; a build kept beside it stays. */
function prune(root, engine) {
  const mine = fs.readdirSync(buildsDir(root)).filter((n) => n.endsWith(`-${engine}`))
    .map((n) => path.join(buildsDir(root), n, `${engine}-run`)).filter((d) => fs.existsSync(path.join(d, LIST)))
    .map((d) => ({ d, at: Date.parse(readJson(path.join(d, LIST), null)?.at) || 0 })).sort((a, b) => b.at - a.at);
  for (const { d } of mine.slice(KEEP)) {
    fs.rmSync(d, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    if (!fs.readdirSync(path.dirname(d)).length) fs.rmdirSync(path.dirname(d));
  }
}

function textOf(root, dir, rec) {
  if (rec.failure) return `No tour shots of train ${rec.train}: ${rec.failure.code}: ${rec.failure.why}`;
  const names = `${rec.files.slice(0, 8).join(', ')}${rec.files.length > 8 ? ', ...' : ''}`;
  return `Tour shots of train ${rec.train}: ${rec.files.length} picture(s) in ${tellPath(root, dir)} (${names})`;
}

/** The stage (core.mjs): it runs whatever the tour did, so a landing without pictures is named too. */
export function keepShots(c) {
  const dir = shotsDir(c.root, c.engine, c.train);
  const got = c.report ? copyFrames(c.report, c.reportDir, dir) : { files: [], problems: [] };
  const none = { code: 'NO_PICTURES', why: got.problems.slice(0, 4).join('; ') || 'the tour report names no picture' };
  const failure = got.files.length ? null : c.report ? none : missing(c);
  const tasks = c.lanes.map((l) => l.task);
  const rec = { schema: 1, engine: c.engine, train: c.train, commit: c.to, tasks, at: new Date().toISOString(), files: got.files, failure,
    ...(got.problems.length ? { problems: got.problems } : {}) };
  writeJson(path.join(dir, LIST), rec);
  prune(c.root, c.engine);
  (c.deps.notice || queueNotice)({ key: `shots:${c.engine}:${c.train}`, kind: 'afterland', root: c.root,
    text: `${textOf(c.root, dir, rec)}${tasks.length ? ` [${tasks.join(', ')}]` : ''}` });
  // The tour's own row is red when it made no report: one red per cause.
  const why = failure ? `${failure.code}: ${failure.why}` : '';
  return { ok: !failure || !c.report, why, data: { dir: tellPath(c.root, dir), files: got.files, failure },
    warn: failure && !c.report ? [`no tour shots: ${why}`] : failure ? [] : got.problems };
}

/** One line for the landing post: the pictures, why there are none, where they will be, or '' (no picture changed). */
export function shotsLine({ root, engine, train }) {
  if (!root || !engine || !train) return '';
  const dir = shotsDir(root, engine, train);
  const rec = readJson(path.join(dir, LIST), null);
  if (rec) return textOf(root, dir, rec);
  const wait = path.join(root, '.studio', 'engine', `${engine}-after-land`);
  const asked = readJson(path.join(wait, 'pending.json'), null);
  const now = readJson(path.join(wait, 'running.json'), null);
  const soon = (asked?.train === train && asked.visual?.graphics?.length) || (now?.train === train && pidAlive(now.pid) && !asked);
  return soon ? `Tour shots of train ${train}: being taken; they go to ${tellPath(root, dir)}` : '';
}

// ---------- which build is the landing's ----------

/** The player a land run reported, of this commit; with any true the newest one on disk. { player, dir, commit } or null. */
export function landedBuildOf({ root, engine, to, builds, any = false }) {
  const noted = readJson(tourBuildFile(root, engine), null);
  const there = [...builds, ...(noted ? [noted] : [])].filter((b) => b?.output && fs.existsSync(b.output));
  const hit = there.findLast((b) => sameCommit(String(b.commit || ''), String(to || '')))
    || (any ? there.sort((a, b) => (Date.parse(a.at) || 0) - (Date.parse(b.at) || 0)).at(-1) : null);
  return hit ? { player: hit.output, dir: path.dirname(hit.output), commit: hit.commit || null } : null;
}

/** Keeps the player a post-land run says it built (its stage report: gates.build or stages.build { output }). */
export function noteTourBuild({ root, engine, repo, commit, report, ok }) {
  const b = report?.gates?.build || report?.stages?.build;
  if (!ok || typeof b?.output !== 'string' || !b.output.trim() || (b.status && !OK_BUILD.test(String(b.status)))) return false;
  writeJson(tourBuildFile(root, engine), { at: new Date().toISOString(), commit, output: path.resolve(repo || root, b.output.trim()) });
  return true;
}

// ---------- before and after pictures of a lane ----------

/** One side's pictures in dir/<side>: { ok, files } or { ok: false, code, why }. */
function shoot({ c, side, dir, build }) {
  if (!build?.player) return { ok: false, code: 'NO_BUILD', why: build?.why || `no build for the ${side} pictures` };
  const out = path.join(dir, side);
  fs.rmSync(out, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  const r = c.adapter.tour({ ...c, to: build.commit || c.to, build, out: path.join(out, 'run') });
  if (!r.report) return { ok: false, code: codeOf(r), why: r.why };
  const { files, problems } = copyFrames(r.report, r.reportDir, out);
  fs.rmSync(path.join(out, 'run'), { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  if (files.length) return { ok: true, files, problems };
  return { ok: false, code: 'NO_PICTURES', why: problems.join('; ') || 'the report names none' };
}

/** The capture report file as it was: a lane's pictures never stand in for a landing's. */
function keepingReport(file, fn) {
  const was = fs.existsSync(file) ? fs.readFileSync(file) : null;
  try { return fn(); } finally { if (was) fs.writeFileSync(file, was); else fs.rmSync(file, { force: true }); }
}

/** When the lane's files last changed (ms): its commit, or an edit that is not committed yet. */
function changedAt(dir) {
  const edited = gitOut(dir, '-c', 'core.quotePath=false', 'diff', '--name-only', 'HEAD').split('\n').map((f) => path.join(dir, f));
  return Math.max(Date.parse(gitOut(dir, 'log', '-1', '--format=%cI')) || 0, ...edited.filter((f) => f !== dir).map(mtimeMs));
}

/**
 * The before (the target's build) and after (the lane's) pictures of a task, in its lane. The lane is built when it has no
 * build newer than its commit; the build and the player each ask for their own room on the machine. A side that could not be
 * taken is named. { ok, dir, before, after } or { ok: false, code, why }.
 */
export async function captureLane({ root, task, exe = '', deps = {} }) {
  const no = (code, why) => ({ ok: false, code, why });
  const [{ engineTaskDir }, { ADAPTERS }, { captureReportPath }, { visualConfig }] = await Promise.all([import('../../engine-tracks.mjs'),
    import('./core.mjs'), import('../../unity-capture.mjs'), import('../../visual-post.mjs')]);
  const lane = (deps.laneDir || engineTaskDir)(task, { root });
  if (lane.error) return no('NO_LANE', lane.error);
  const { engine } = lane.rec;
  const adapter = ADAPTERS[engine];
  if (!adapter?.laneBuild) return no('NO_ADAPTER', `no player of ${engine} can be started here`);
  const head = gitOut(lane.dir, 'rev-parse', 'HEAD');
  const base = stdoutOf(git(lane.dir, 'merge-base', 'HEAD', `refs/heads/${lane.target}`));
  const files = gitOut(lane.dir, '-c', 'core.quotePath=false', 'ls-files').split('\n');
  const c = { root, engine, adapter, repo: lane.dir, to: head, project: adapter.projectIn(files), cfg: visualConfig(root),
    dimension: adapter.dimensionOf(root), deps };
  const dir = path.join(lane.dir, adapter.lanePictures(c.project), task);
  const mine = exe ? { player: path.resolve(root, exe), commit: head }
    : await adapter.laneBuild({ ...c, dir: lane.dir, since: changedAt(lane.dir) });
  const theirs = adapter.buildOf({ root, engine, to: base });
  const [before, after] = keepingReport(captureReportPath(root, engine), () => [
    shoot({ c, side: 'before', dir, build: theirs }), shoot({ c, side: 'after', dir, build: mine })]);
  const kept = git(lane.dir, 'check-ignore', '-q', dir).status === 0;
  return { ok: before.ok && after.ok, dir: slash(dir), before, after, head,
    ...(kept ? {} : { warn: `${slash(dir)} is not ignored by the lane's repository: leave the pictures out of the commit` }) };
}

const sideText = (name, s) => (s.ok ? `${name}: ${s.files.length} picture(s)` : `${name}: none, ${s.code}: ${s.why}`);

async function main(argv) {
  const get = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : null; };
  const task = get('lane');
  if (!/^[A-Z]+-\d+$/.test(task || '')) {
    console.error('Usage: npm run engine -- capture --lane <TASK_ID> [--exe <player>] [--json]');
    return 2;
  }
  const { mainRoot } = await import('../../worktree.mjs');
  const r = await captureLane({ root: mainRoot(), task, exe: get('exe') || '' });
  if (argv.includes('--json')) console.log(JSON.stringify(r));
  else if (r.code) console.error(`${task}: no pictures. ${r.code}: ${r.why}`);
  else {
    console.log(`${task} at ${short8(r.head)}: ${sideText('before', r.before)}; ${sideText('after', r.after)}. Folder: ${r.dir}`);
    if (r.warn) console.error(r.warn);
  }
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (err) => {
    console.error(`[auto-shots] ${err.stack}`);
    process.exitCode = 1;
  });
}
