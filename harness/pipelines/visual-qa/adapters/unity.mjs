/**
 * harness/pipelines/visual-qa/adapters/unity.mjs — the Unity side of the visual pipeline (../core.mjs).
 *   buildOf(c)   the landed commit's build as the land run reported it, else the newest passing one: { player, dir, commit } or { why }
 *   laneBuild(c) the player of a task's lane, built when there is none newer than its files; projectIn, lanePictures: its folders
 *   tour(c)      harness/unity-capture.mjs on that player: { report, reportDir } or { why, kind }
 *   smoke(c)     harness/unity-smoke.mjs on the same player
 * A project whose code does not know the tour's command-line flag is not started: its player would run until the limit.
 * A 2D or 2.5D game that names no presets of its own is toured with its own camera (the six default presets are 3D views).
 */
import fs from 'node:fs';
import path from 'node:path';
import { latestBuild, latestBuildReason } from '../../../after-land.mjs';
import { findExe, readMark } from '../../../build-marks.mjs';
import { readJson, writeJson } from '../../../fsafe.mjs';
import { readLandBuilds } from '../../../playtest.mjs';
import { craftConfig } from '../../../unity-craft.mjs';
import { runUnityCapture } from '../../../unity-capture.mjs';
import { runUnitySmoke } from '../../../unity-smoke.mjs';
import { landedBuildOf } from '../auto-shots.mjs';
import { hooksOf } from './unity-paths.mjs';

/** One camera, two moments and the UI: the second view shows whether the game moves. */
const FLAT_PRESETS = [{ preset: 'play-view', ui: false, settleFrames: 4 }, { preset: 'play-view-later', ui: false, settleFrames: 30 },
  { preset: 'ui-hud-and-menus', ui: true, settleFrames: 4 }];

const dimensionOf = (root) => craftConfig(root).dimension;

function buildOf({ root, engine, to }) {
  const said = { root, engine, to, builds: readLandBuilds(root, engine) };
  const landed = landedBuildOf(said);
  if (landed) return landed;
  const dir = latestBuild(root, engine);
  if (!dir) return landedBuildOf({ ...said, any: true }) || { why: `no build: ${latestBuildReason(root, engine).detail}` };
  const player = findExe(dir);
  return player ? { player, dir, commit: readMark(dir)?.commit || null } : { why: `no build: no player in ${dir}` };
}

function hooks(c) {
  c.hooks = c.hooks || hooksOf(c.repo, c.to, c.project);
  return c.hooks;
}

/** The game's own shot list (null: visual.presets or the default list), or the flat one written beside the pictures. */
function shotListOf({ root, out, dimension }) {
  if (dimension === '3d' || readJson(path.join(root, 'studio', 'game.json'), null)?.visual?.presets) return null;
  const file = path.join(out, 'shot-list-2d.json');
  writeJson(file, { schemaVersion: 1, timeScale: 1, presets: FLAT_PRESETS });
  return file;
}

function tour(c) {
  if (!hooks(c).tour) {
    const where = `${c.project}Assets`;
    return { why: `the project has no tour runner: no script under ${where} reads -sliceShotTour (the template's StudioShotTour.cs)` };
  }
  const r = runUnityCapture({ root: c.root, engine: c.engine, exe: c.build.player, outDir: c.out, shotList: shotListOf(c), commit: c.to,
    checkGoldens: true, goldenDir: c.cfg.goldenDir, deps: c.deps.player || {} });
  if (!r.report) return { why: r.problems.join('; '), kind: r.kind || 'no-report' };
  return { report: r.report, reportDir: path.dirname(r.reportPath) };
}

function smoke(c) {
  const { bridge, tour: canTour } = hooks(c);
  if (!bridge && !canTour) return { skipped: 'the project knows neither -studioBridge nor -sliceShotTour: nothing could drive its player' };
  const cfg = readJson(path.join(c.root, 'studio', 'game.json'), null)?.visual?.smoke;
  return runUnitySmoke({ root: c.root, player: c.build.player, outDir: path.join(c.out, 'smoke'), cfg, bridge, deps: c.deps.player || {} });
}

const VERSION = 'ProjectSettings/ProjectVersion.txt';
const projectIn = (files) => (files.find((f) => f === VERSION || f.endsWith(`/${VERSION}`)) || VERSION).slice(0, -VERSION.length);
/** Unity's own Logs folder: every project's .gitignore has it. */
const lanePictures = (project) => path.join(project, 'Logs', 'captures');

async function laneBuild({ dir, project, to, since, deps }) {
  const home = path.join(dir, project, 'Build', 'Windows');
  const kept = findExe(home);
  if (kept && fs.statSync(kept).mtimeMs >= since) return { player: kept, dir: home, commit: to };
  const r = (deps.build || (await import('../../../unity.mjs')).build)(path.join(dir, project), 'windows');
  const player = r.ok ? findExe(home) : null;
  return player ? { player, dir: home, commit: to } : { why: r.ok ? `the build left no player in ${home}` : r.problems.join('; ') };
}

export const unity = Object.freeze({ id: 'unity', dimensionOf, buildOf, tour, smoke, projectIn, lanePictures, laneBuild });
