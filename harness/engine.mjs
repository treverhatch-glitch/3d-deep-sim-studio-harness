#!/usr/bin/env node
/**
 * harness/engine.mjs — `npm run engine`: the game's own project in its engine.
 *   npm run engine                       the game, its engine, its folder, what lands it
 *   npm run engine -- sim [folder]       the game's rules, with no editor and no browser: seconds
 *   npm run engine -- gate               the project's checks and every test, in the editor or a browser
 *   npm run engine -- modules [<name> on|off --why "…" --by <you>]   ready-made parts of a Three.js game (engine-modules.mjs)
 *   npm run engine -- build [--target windows|linux|web|page] [--out <folder>] [--release]
 *   npm run engine -- capture [folder] [--frames 120]      pictures of the running game
 *   npm run engine -- link <engine> <folder> [--build windows|web]   a project you already have, in a repository of its own
 *   npm run engine -- merge <ID> [--continue|--abort]   take what landed meanwhile into a task's branch
 *   npm run engine -- quarantine …       tests whose red judges no work for a while (engine-quarantine.mjs)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { mergeTarget, workProject } from './engine-lane.mjs';
import { ENGINES } from './engine-table.mjs';
import { gameEngine } from './engines/contract.mjs';
import { engineAt, projectOf } from './engines/project.mjs';
import { engineNames, engineTarget, projectDirOf } from './engine-tracks.mjs';
import { actor, emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { activeGame, isTemplateGame } from './game.mjs';
import { flagOf, gitOut, relPosix } from './helpers.mjs';
import { isMain } from './is-main.mjs';

export { ENGINES };
export const trackFile = (game) => path.join(REPO_ROOT, 'engine', game, 'engine.json');
/** The game's engine record (engine/<game>/engine.json), or null. */
export const readTrack = (game = activeGame().name) => (game ? readJson(trackFile(game), null) : null);
/** The engine's program: STUDIO_UNITY, else its name on the PATH. */
export const engineBin = (engine) => (engine === 'unity' && process.env.STUDIO_UNITY) || ENGINES[engine]?.bin || engine;

/** A command of the record, ready to run: {bin} and {frames} filled in, so the same file works on every machine. */
export function engineCommand(track, which, { frames = 120 } = {}) {
  if (!track[which]) return null;
  const bin = engineBin(track.engine);
  const cmd = track[which].replaceAll('{bin}', /\s/.test(bin) ? `"${bin}"` : bin).replaceAll('{frames}', String(frames));
  // Pictures need a display: a Linux server gets a made-up one.
  const bare = which === 'capture' && process.platform === 'linux' && !process.env.DISPLAY && spawnSync('which', ['xvfb-run']).status === 0;
  return bare ? `xvfb-run -a ${cmd}` : cmd;
}

/** One line in the engine's history, studio/engine/LOG.md. */
export function logEngine(line, agent = actor()) {
  const f = path.join(REPO_ROOT, 'studio', 'engine', 'LOG.md');
  fs.mkdirSync(path.dirname(f), { recursive: true });
  if (!fs.existsSync(f)) fs.writeFileSync(f, '# Engine log\n\nEvery check, build and capture run, newest last.\n\n');
  fs.appendFileSync(
    f,
    `- ${new Date().toISOString().slice(0, 16).replace('T', ' ')} · ${agent} · ${gitOut(REPO_ROOT, 'rev-parse', '--short', 'HEAD')} · ${line}\n`,
  );
}

/** The record of a game: its folder is engine/<game>, or a repository of its own beside the studio. */
export function trackOf(engine, game, { gameId = null, by = actor(), folder = `engine/${game}`, build = null } = {}) {
  const e = ENGINES[engine];
  const fill = (s) => (s ? s.replaceAll('{folder}', folder).replaceAll('{game}', game) : s);
  return {
    engine,
    label: e.label,
    game,
    gameId,
    folder,
    track: `engine:${engine}`,
    gate: fill(e.gate),
    capture: fill(e.capture),
    webExport: engine === 'unity' && build === 'web' ? `${folder}/Build/WebGL` : fill(e.webExport),
    buildTarget: build || e.buildTarget,
    started: new Date().toISOString(),
    by,
  };
}

export function linkEngine(engine, repo, { by = actor(), build = null } = {}) {
  const game = activeGame().name;
  const dir = path.resolve(REPO_ROOT, repo || '.');
  const no = (message) => ({ ok: false, message });
  if (!ENGINES[engine] || !repo) return no(`npm run engine -- link <${Object.keys(ENGINES).join('|')}> <the project's folder>`);
  if (isTemplateGame(game)) return no('There is no game yet: npm run new-game');
  if (!projectOf(engine).is(dir))
    return no(`${repo} is not a ${ENGINES[engine].label} project this harness can check: docs/ENGINE.md says what one has.`);
  const track = {
    ...readTrack(game),
    ...trackOf(engine, game, { by, folder: relPosix(REPO_ROOT, dir), build }),
    repo: {
      remote: gitOut(dir, 'remote', 'get-url', 'origin') || null,
      sha: gitOut(dir, 'rev-parse', 'HEAD') || null,
      linkedAt: new Date().toISOString(),
    },
  };
  writeJson(trackFile(game), track);
  logEngine(`linked ${track.folder}, a repository of its own`, by);
  emitEvent({
    type: 'engine.linked',
    agent: by,
    to: 'producer',
    track: track.track,
    msg: `${game} is a ${track.label} project in ${track.folder}`,
  });
  return { ok: true, message: `Linked: the ${track.label} project in ${track.folder}. Its checks: ${track.gate}` };
}

/** Pictures of the game in `project`: the folder that was named, or the agent's own work copy; else the main checkout's. */
function capture(frames, project) {
  const own = readTrack();
  const folder = project ? relPosix(REPO_ROOT, path.resolve(project)) : own?.folder;
  const t = own && { ...own, folder, capture: own.capture?.replaceAll(own.folder, folder) };
  const cmd = t && engineCommand(t, 'capture', { frames });
  if (!cmd) return { ok: false, message: 'This game has no capture command (engine/<game>/engine.json).' };
  const dir = path.join(REPO_ROOT, t.folder, 'captures');
  fs.mkdirSync(dir, { recursive: true });
  const r = spawnSync(cmd, { cwd: REPO_ROOT, shell: true, encoding: 'utf8', timeout: 600000 });
  const shots = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.png'))
    .sort();
  if (r.status !== 0 || !shots.length)
    return {
      ok: false,
      message: `No pictures (exit ${r.status}): ${String(r.stderr || r.stdout)
        .trim()
        .split('\n')
        .slice(-2)
        .join(' ')}`,
    };
  logEngine(`capture: ${shots.length} pictures`);
  return { ok: true, message: `${shots.length} pictures in ${t.folder}/captures/` };
}

function show() {
  const t = readTrack();
  if (!t) return 'No game with an engine yet: npm run new-game <name>, or npm run engine -- link <engine> <folder>.';
  const lands = engineNames().map((n) => {
    const { cfg } = engineTarget(n);
    return `${n} lands on ${cfg.target || '(no target)'} with: ${cfg.land}`;
  });
  return [
    `${t.game}: ${t.label}, in ${t.folder}`,
    `Checks: ${t.gate}`,
    ...(lands.length ? lands : ['Nothing lands by itself: studio/game.json has no engines.<x>.land.']),
  ].join('\n');
}

/** Another command of the harness, in its own process with this one's window. */
const pass = (file, ...args) =>
  spawnSync(process.execPath, [path.join(REPO_ROOT, ...file.split('/')), ...args], { stdio: 'inherit', windowsHide: true }).status ?? 1;

if (isMain(import.meta.url)) {
  const [cmd, a, b, ...rest] = process.argv.slice(2);
  const flag = flagOf(process.argv.slice(2));
  const say = (r) => {
    (r.ok ? console.log : console.error)(r.message);
    return r.ok ? 0 : 1;
  };
  const named = [a, b].find((x) => x && !x.startsWith('--'));
  const folder = () => (a && !a.startsWith('--') ? a : projectDirOf() || '.');
  const more = process.argv.slice(3);
  const runOf = (dir) => ENGINES[engineAt(path.resolve(dir)) || gameEngine()].run;
  const mine = workProject(named) || '.';
  process.exitCode = !cmd
    ? (console.log(show()), 0)
    : cmd === 'sim'
      ? pass(runOf(mine), 'sim', mine)
      : cmd === 'build'
        ? pass(runOf(folder()), 'build', folder(), ...more.filter((x) => x !== a || a.startsWith('--')))
        : cmd === 'gate'
          ? pass('scripts/check-engine.mjs')
          : cmd === 'modules'
            ? pass('harness/engine-modules.mjs', ...more)
            : cmd === 'quarantine'
              ? pass('harness/engine-quarantine.mjs', ...more)
              : cmd === 'capture'
                ? say(capture(Number(flag('frames')) || 120, workProject(a?.startsWith('--') ? '' : a)))
                : cmd === 'link'
                  ? say(linkEngine(a, b, { by: flag('by') || actor(), build: flag('build') }))
                  : cmd === 'merge' && a
                    ? say(
                        ((r) => ({ ok: !r.error && !r.conflicts, message: r.error || r.note || 'Nothing to merge.' }))(
                          mergeTarget(a, {
                            step: [b, ...rest].includes('--continue') ? 'continue' : [b, ...rest].includes('--abort') ? 'abort' : 'merge',
                          }),
                        ),
                      )
                    : (console.error(
                        'npm run engine -- sim | gate | modules | build | capture | link | merge | quarantine (no word: what is there)',
                      ),
                      2);
}
