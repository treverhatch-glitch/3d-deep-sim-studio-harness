#!/usr/bin/env node
/**
 * harness/engine.mjs — the engine track: the game's engine project (Unity), its commands and its log.
 *   npm run engine                                   the options, and the track if any
 *   npm run engine -- targets [--json] | config-diff <task|file>   every engine target; a proposal's effect on test selection
 *   npm run engine -- merge <ID> [--continue|--abort] merge the engine's target into the task's engine worktree
 *   npm run engine -- tune <engine> [<key> <value>] --by <you> --why "…"   lane settings
 *   npm run engine -- link unity <folder> [--build windows|web]   a Unity project you already have, in a repo of its own
 *   npm run engine -- capture [--frames 120]         frames to engine/<game>/captures/
 *   lane-check --task <ID> (lane-checks.mjs); runs, kill-hung --run <id> | --shard <name> --by <name> (hang.mjs); switches, playtest, test-cost (switches.mjs, playtest.mjs, rules-times.mjs); speed (unity-train.mjs)
 * Program: STUDIO_UNITY, else unity on PATH.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, actor, emitEvent } from './event.mjs';
import { activeGame, isTemplateGame } from './game.mjs';
import { flagOf, relPosix, doorV2 } from './helpers.mjs';
import { writeJson } from './fsafe.mjs';
import { ENGINES } from './engine-table.mjs';
export { ENGINES };

const activeGameName = () => activeGame().name;

export const trackFile = (game) => path.join(REPO_ROOT, 'engine', game, 'engine.json');
export function readTrack(game = activeGameName()) {
  try { return JSON.parse(fs.readFileSync(trackFile(game), 'utf8')); } catch { return null; }
}

/** The engine program for a track: its STUDIO_<ENGINE> path, else the name on the PATH. */
export const engineBin = (engine) => process.env[ENGINES[engine]?.env || ''] || ENGINES[engine]?.bin || engine;
/**
 * A track command ready to run: {bin}, {frames} filled in. The track file keeps {bin}, so the
 * same engine.json works on every machine.
 */
export function engineCommand(track, which, { frames = 120 } = {}) {
  const raw = track[which];
  if (!raw) return null;
  let cmd = raw.replaceAll('{bin}', /\s/.test(engineBin(track.engine)) ? `"${engineBin(track.engine)}"` : engineBin(track.engine)).replaceAll('{frames}', String(frames));
  // Frames need a display; a Linux server without one gets a virtual one when xvfb-run is installed.
  if (which === 'capture' && process.platform === 'linux' && !process.env.DISPLAY && spawnSync('which', ['xvfb-run'], { windowsHide: true }).status === 0) cmd = `xvfb-run -a -s "-screen 0 1280x720x24" ${cmd}`;
  return cmd;
}

/**
 * The engine track's own history (studio/engine/LOG.md): every gate and capture run, with who ran it and on
 * which commit.
 */
export function logEngine(line, agent = actor()) {
  const f = path.join(REPO_ROOT, 'studio', 'engine', 'LOG.md');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, '# Engine track log (`studio/engine/LOG.md`)\n\n> Every gate and capture run, newest last: when, who, on which commit, and the result.\n\n');
  const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
  fs.appendFileSync(f, `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${agent}${sha ? ` · ${sha}` : ''} · ${line}\n`);
}

/**
 * A game in a repo of its own, beside the studio. Records engine/<game>/engine.json with its folder (relative to the
 * studio), its gate and build target. Nothing is copied into that repo.
 */
export async function linkEngine(engine, repo, { by = actor(), build = null } = {}) {
  const e = ENGINES[engine];
  if (!e) return { ok: false, message: 'Pick unity.' };
  if (!repo) return { ok: false, message: 'Name the game\'s folder: npm run engine -- link unity <path to its repo>' };
  const game = activeGameName();
  if (!game || isTemplateGame(game)) return { ok: false, message: 'There is no game yet (npm run new-game, or adopt one with npm run onboard -- --adopt).' };
  const abs = path.resolve(REPO_ROOT, repo);
  if (!fs.existsSync(abs)) return { ok: false, message: `${repo} doesn't exist: clone the game's repo there first.` };
  if (engine === 'unity' && !fs.existsSync(path.join(abs, 'ProjectSettings', 'ProjectVersion.txt'))) return { ok: false, message: `${repo} is not a Unity project (no ProjectSettings/ProjectVersion.txt).` };
  const folder = relPosix(REPO_ROOT, abs);
  const fill = (x) => (x ? x.replaceAll('{folder}', folder).replaceAll('{game}', game) : x);
  const g = (...a) => spawnSync('git', a, { windowsHide: true, cwd: abs, encoding: 'utf8' }).stdout.trim();
  const prev = readTrack(game) || {};
  const track = {
    ...prev,
    engine, label: e.label, game, folder, track: `engine:${engine}`,
    repo: { remote: g('remote', 'get-url', 'origin') || null, sha: g('rev-parse', 'HEAD') || null, linkedAt: new Date().toISOString() },
    gate: fill(e.gate),
    capture: fill(e.capture),
    webExport: build === 'web' ? fill('{folder}/Build/WebGL') : build === 'windows' ? null : fill(e.webExport),
    ...(build || e.buildTarget ? { buildTarget: build || e.buildTarget } : {}),
    started: prev.started || new Date().toISOString(),
    by: prev.by || by,
  };
  fs.mkdirSync(path.dirname(trackFile(game)), { recursive: true });
  writeJson(trackFile(game), track);
  const { setDivision, listDivisions } = await import('./divisions.mjs');
  if (!listDivisions().find((d) => d.id === 'engine')?.active) setDivision('engine', true, by);
  logEngine(`linked: ${e.label} project in ${folder} (its own repo${track.repo.remote ? `, ${track.repo.remote}` : ''}); build ${track.buildTarget || 'default'}${track.webExport ? '' : ', no browser export'}`, by);
  emitEvent({ type: 'engine.linked', agent: by, to: 'producer', track: track.track, msg: `Engine track: ${game} to ${e.label} in ${folder} (its own repo)` });
  return { ok: true, track };
}

/** The engine.json of a new game. */
export function trackOf(engine, game, { gameId = null, by = actor() } = {}) {
  const e = ENGINES[engine];
  const folder = `engine/${game}`;
  const fill = (s) => (s ? s.replaceAll('{folder}', folder).replaceAll('{game}', game) : s);
  return { engine, label: e.label, game, gameId, folder, track: `engine:${engine}`, gate: fill(e.gate),
    capture: fill(e.capture), webExport: fill(e.webExport),
    ...(e.buildTarget ? { buildTarget: e.buildTarget } : {}), started: new Date().toISOString(), by };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  // The engine lane's own settings, and every engine target (harness/engine-tune.mjs, engine-tracks.mjs).
  if (argv[0] === 'tune') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-tune.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 3.10: what after-land steps measured, run by run (harness/land-results.mjs).
  if (argv[0] === 'land-results') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'land-results.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 3.40 (r): what a studio/game.json proposal does to test selection (harness/config-proposal.mjs; its own process, as the others).
  if (argv[0] === 'config-diff') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'config-proposal.mjs'), ...argv], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'targets') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-tracks.mjs'), 'list', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // Merge the engine's target into a task's own engine worktree, leaving a conflict there to resolve (engine-tracks.mjs).
  // 2.86 (f): every engine worktree with its size class, state and whether it is safe to remove (harness/engine-clean.mjs
  // list); `lane <ID> --full` makes a task's sparse engine worktree full (engine-tracks.mjs widenEngineLane).
  if (argv[0] === 'lanes') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-clean.mjs'), 'list', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'lane') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-tracks.mjs'), 'lane', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'merge') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-tracks.mjs'), 'merge', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'play-map') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), 'play-map', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 2.85: what a batch's Play Mode stage would run, and why (harness/unity-train.mjs play-plan; read-only).
  if (argv[0] === 'play-plan') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), 'play-plan', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 2.86: what a batch's rules check would run (full or focus, the parts, the kept results, the minutes); runs nothing.
  if (argv[0] === 'rules-plan') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-rules.mjs'), 'plan', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 2.86: the steps a red engine train would take for made-up outcomes (harness/unity-train.mjs bisect-plan; read-only).
  // 3.20: engine tests whose red judges no lane for a while (harness/engine-quarantine.mjs).
  if (argv[0] === 'quarantine') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-quarantine.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'bisect-plan') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), 'bisect-plan', ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'runs' || argv[0] === 'kill-hung') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'hang.mjs'), ...argv], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'check') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'engine-check.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 3.10 (m): the lane checks (engines.<x>.laneChecks, preLand) on a task's committed work, by hand (harness/lane-checks.mjs).
  if (argv[0] === 'lane-check') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'lane-checks.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'link') {
    const r = await linkEngine(argv[1], argv[2], { by: flag('by') || actor(), build: flag('build') });
    console[r.ok ? 'log' : 'error'](r.ok ? `Linked: ${r.track.label} project in ${r.track.folder} (its own repo). Gate: ${r.track.gate}. Build: ${r.track.buildTarget || 'default'}${r.track.webExport ? '' : ', no browser export'}.` : r.message);
    process.exit(r.ok ? 0 : 1);
  }
  // The engine's rules check (harness/engine-rules.mjs) and native-engine mode (harness/native.mjs).
  if (argv[0] === 'rules' || argv[0] === 'native') {
    const mod = argv[0] === 'rules' ? (argv[1] === '--plan' ? 'rules-size.mjs' : 'engine-rules.mjs') : 'native.mjs'; // rules --plan: 3.70
    const r = spawnSync(process.execPath, [path.join(path.dirname(fileURLToPath(import.meta.url)), mod), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true, cwd: process.cwd() });
    process.exit(r.status ?? 1);
  }
  // 2.95 (b): the rule systems switched ON in the engine (harness/switches.mjs) and the playtest build (harness/playtest.mjs).
  // Their own processes: they import modules that import this file, which waits here.
  // 2.96 (d): what the rules tests cost (harness/rules-times.mjs).
  // 3.40 (p), STUDIO_DOOR_V2: `probe on --engine x --by <name> --why "…"` clears a revoked Play Mode probe (harness/unity-train.mjs).
  if (argv[0] === 'probe' && doorV2()) { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), ...argv], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 3.42 (f) STUDIO_DEV_SPEED: `speed <n|off> | speed unpin <class> --engine x --by <name> --why "…" [--slip s]` (harness/unity-train.mjs).
  if (argv[0] === 'speed') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'unity-train.mjs'), ...argv], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  // 3.40 (w2): `accept-tests ...` is `node harness/queue-compile.mjs accept-tests ...` (STUDIO_PROVE_TEST report or block).
  if (argv[0] === 'accept-tests') {
    if (!['report', 'block'].includes(String(process.env.STUDIO_PROVE_TEST ?? '').trim().toLowerCase())) { console.error('accept-tests: STUDIO_PROVE_TEST is off (set it to report or block); nothing was changed.'); process.exit(1); }
    const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'queue-compile.mjs'), ...argv], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1);
  }
  if (argv[0] === 'test-cost') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'rules-times.mjs'), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  if (argv[0] === 'switches' || argv[0] === 'playtest' || argv[0] === 'ai-playtest') { const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', `${argv[0]}.mjs`), ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }); process.exit(r.status ?? 1); }
  const shots = path.join(REPO_ROOT, 'harness/pipelines/visual-qa/auto-shots.mjs'); // before and after pictures of a task's lane
  const toShots = () => spawnSync(process.execPath, [shots, ...argv.slice(1)], { stdio: 'inherit', windowsHide: true }).status ?? 1;
  if (argv[0] === 'capture' && argv.includes('--lane')) process.exit(toShots());
  if (argv[0] === 'capture') {
    const t = readTrack();
    if (!t?.capture) {
      console.error(t ? `${t.label} has no capture command in engine.json.` : 'No engine track.');
      process.exit(1);
    }
    fs.mkdirSync(path.join(REPO_ROOT, t.folder, 'captures'), { recursive: true });
    const cmd = engineCommand(t, 'capture', { frames: Number(flag('frames')) || 120 });
    const r = spawnSync(cmd, { cwd: REPO_ROOT, shell: true, encoding: 'utf8', timeout: 10 * 60000 });
    const shots = fs.readdirSync(path.join(REPO_ROOT, t.folder, 'captures')).filter((f) => /\.png$/.test(f)).sort();
    if (r.status !== 0 || !shots.length) {
      console.error(`No frames (exit ${r.status}): ${String(r.stderr || r.stdout).trim().split('\n').slice(-2).join(' ')}. Frames need a display: on a Linux server install xvfb (xvfb-run).`);
      process.exit(1);
    }
    logEngine(`capture: ${shots.length} frames`);
    console.log(`${shots.length} frames in ${t.folder}/captures/ (last: ${shots[shots.length - 1]}). Keep one with a task: npm run proof -- add <task> ${t.folder}/captures/${shots[shots.length - 1]} "<what it shows>"`);
    process.exit(0);
  }
  const t = readTrack();
  console.log(t ? `Engine track: ${t.label} in ${t.folder} since ${t.started.slice(0, 10)} (gate: ${t.gate})` : 'No engine track. npm run new-game <name> makes one:');
  for (const [id, e] of Object.entries(ENGINES)) console.log(`\n${id} (${e.state}): ${e.label}, usage ${e.cost}\n  ${e.why}\n  Watch: ${e.watch}`);
}
