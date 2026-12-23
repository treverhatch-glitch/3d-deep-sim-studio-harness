#!/usr/bin/env node
/**
 * harness/engines/unity/dev-player.mjs — seconds, not minutes, from a changed number or rule to the running game. One player is
 * built by the
 * editor and kept; what an agent or a person changes most is then laid beside it without the editor:
 *   numbers, levels, looks   the files in Assets/Game/Resources/*.json and StudioLevel.txt, read from a folder (-studioData)
 *   rules                    Assets/Sim, compiled by .NET in a second or two into the player's own Sim.dll
 * Anything else (the view, a model, a package) needs the editor again: the key of the kept player is what it was built from.
 *   clip({ project, out, seed, from, seconds }) -> { ok, files, facts, took: { build, rules, play }, built, why }      the same
 * seconds of a seed
 *   node harness/engines/unity/dev-player.mjs clip <project> <folder> [--seed n] [--from tick] [--seconds 10] [--player <a built dev
 * player>]
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from '../../is-main.mjs';
import { withHeavy } from '../../heavy.mjs';
import { cut, flagOf, walkFiles } from '../../helpers.mjs';
import { mainRoot } from '../../main-root.mjs';
import { build, dotnetBin } from './unity.mjs';

const KEEP = 3;
const DATA = 'Assets/Game/Resources';
const BESIDE = [/^Assets\/Sim\/.*\.cs$/, /^Assets\/Game\/Resources\/[^/]+\.(json|txt)$/, /^Assets\/Tests\//];
const PLAYER_RAM_GB = 1.5;
const slash = (p) => p.replace(/\\/g, '/');
const HOST =
  process.platform === 'win32'
    ? { target: 'windows', folder: 'Build/Windows', exe: 'Game.exe' }
    : { target: 'linux', folder: 'Build/Linux', exe: 'Game.x86_64' };

/** Can this project be filmed at all: older ones have no StudioClip.cs. */
export const canClip = (project) => fs.existsSync(path.join(project, 'Assets', 'Game', 'StudioClip.cs'));
/** Does a change to these project files need the editor? */
export const needsEditor = (files) =>
  files.filter((f) => /^(Assets|Packages|ProjectSettings)\//.test(f) && !f.endsWith('.meta')).some((f) => !BESIDE.some((re) => re.test(f)));

/** What the kept player is made of, as one hash: every file the editor would read but those that are laid beside it. */
export function playerKey(project) {
  const sum = crypto.createHash('sha256');
  for (const top of ['Assets', 'Packages', 'ProjectSettings']) {
    const dir = path.join(project, top);
    const files = fs.existsSync(dir)
      ? walkFiles(dir, () => true)
          .map((f) => slash(path.relative(project, f)))
          .sort()
      : [];
    for (const f of files.filter((x) => !BESIDE.some((re) => re.test(x.replace(/\.meta$/, '')))))
      sum.update(`${f}\0`).update(fs.readFileSync(path.join(project, f)));
  }
  return sum.digest('hex').slice(0, 16);
}

/** The kept player of a project, built when there is none: { ok, dir, built, why }. make stands in for the editor (tests). */
function keptPlayer(project, { root, log, make = build }) {
  const home = path.join(root, '.studio', 'dev-player');
  const dir = path.join(home, playerKey(project));
  if (fs.existsSync(path.join(dir, HOST.exe))) return { ok: true, dir, built: false };
  const part = `${dir}.part`;
  fs.rmSync(part, { recursive: true, force: true });
  const r = make(project, HOST.target, { out: part, dev: true, heavyRoot: root, log });
  if (!r.ok) return { ok: false, why: r.problems.join('; ') };
  fs.renameSync(part, dir);
  const old = fs
    .readdirSync(home)
    .map((n) => path.join(home, n))
    .filter((d) => d !== dir && !d.endsWith('.part'))
    .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const d of old.slice(KEEP - 1)) fs.rmSync(d, { recursive: true, force: true });
  return { ok: true, dir, built: true };
}

/** The same files under another folder; hard links, so that a player of 100 MB is there at once. */
function linkTree(from, to) {
  for (const f of walkFiles(from, () => true)) {
    const at = path.join(to, path.relative(from, f));
    fs.mkdirSync(path.dirname(at), { recursive: true });
    try {
      fs.linkSync(f, at);
    } catch {
      fs.copyFileSync(f, at);
    }
  }
}

/** The project's rules as a Sim.dll a player can load: '' or why not. */
function compileRules(project, to, work) {
  const csproj = path.join(work, 'rules', 'Sim.csproj');
  fs.mkdirSync(path.dirname(csproj), { recursive: true });
  // The player's own library, not .NET 8's: what compiles here runs there.
  fs.writeFileSync(
    csproj,
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>netstandard2.1</TargetFramework><LangVersion>9.0</LangVersion>
<EnableDefaultCompileItems>false</EnableDefaultCompileItems>
<AssemblyName>Sim</AssemblyName><GenerateAssemblyInfo>false</GenerateAssemblyInfo></PropertyGroup>
<ItemGroup><Compile Include="${slash(path.join(project, 'Assets', 'Sim'))}/**/*.cs" /></ItemGroup></Project>\n`,
  );
  const args = ['build', csproj, '-c', 'Release', '-v', 'q', '--nologo', '-o', path.join(work, 'dll')];
  const env = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' };
  // No server stays behind to hold the files of a folder that is about to go.
  const alone = ['-p:UseSharedCompilation=false', '-nodeReuse:false'];
  const r = spawnSync(dotnetBin(), [...args, ...alone], { encoding: 'utf8', windowsHide: true, timeout: 5 * 60000, env });
  if (r.status !== 0) {
    const said = `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}`.split('\n').filter((l) => /error/i.test(l));
    return cut(`the rules do not compile: ${[...new Set(said)].slice(0, 3).join(' | ') || `exit ${r.status}`}`, 600);
  }
  fs.rmSync(to, { force: true }); // a link: the kept player's own file stays as it is
  fs.copyFileSync(path.join(work, 'dll', 'Sim.dll'), to);
  return '';
}

/** What a player's log complains of first. */
function complaints(file) {
  const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n') : [];
  return lines
    .filter((l) => /Exception|error/i.test(l))
    .slice(0, 2)
    .join(' | ');
}

export function clip({
  project,
  out,
  seed = 1337,
  from = 0,
  seconds = 10,
  fps = 12,
  size = [640, 360],
  root = mainRoot(),
  log = () => {},
  make,
  player: given = '',
  wrap = [],
  extra = [],
}) {
  const no = (why, more = {}) => ({ ok: false, why, files: [], ...more });
  if (!canClip(project)) return no('this project has no Assets/Game/StudioClip.cs (engine/_unity has it)');
  const took = {};
  const timed = (what, fn) => {
    const t = Date.now();
    const r = fn();
    took[what] = Math.round((Date.now() - t) / 100) / 10;
    return r;
  };
  const kept = given
    ? { ok: true, dir: path.resolve(given), built: false }
    : timed('build', () => keptPlayer(project, { root, log, make }));
  if (!kept.ok) return no(kept.why, { took });
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  const work = fs.mkdtempSync(path.join(root, '.studio', 'clip-'));
  try {
    const player = path.join(work, 'player');
    const bad = timed('rules', () => {
      linkTree(kept.dir, player);
      return compileRules(project, path.join(player, 'Game_Data', 'Managed', 'Sim.dll'), work);
    });
    if (bad) return no(bad, { took, built: kept.built });
    fs.rmSync(out, { recursive: true, force: true });
    const logFile = path.join(work, 'player.log');
    const what = { studioClip: out, studioClipSeconds: seconds, studioClipFps: fps, studioClipFrom: from, studioSeed: seed };
    const how = {
      'screen-width': size[0],
      'screen-height': size[1],
      'screen-fullscreen': 0,
      logFile,
      studioData: path.join(project, DATA),
    };
    const words = [...wrap, path.join(player, HOST.exe), ...Object.entries({ ...what, ...how }).flatMap(([k, x]) => [`-${k}`, String(x)])];
    if (process.platform !== 'win32') fs.chmodSync(path.join(player, HOST.exe), 0o755);
    const run = () => spawnSync(words[0], [...words.slice(1), ...extra], { windowsHide: true, timeout: 10 * 60000, encoding: 'utf8' });
    const heavy = { kind: 'heavy', ramGb: PLAYER_RAM_GB, log };
    const r = timed('play', () => withHeavy(root, `clip of ${path.basename(project)}`, run, heavy));
    const files = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith('.jpg')) : [];
    files.sort();
    const done = path.join(out, 'clip.json');
    if (!fs.existsSync(done)) {
      const ended = `the player ended with ${r.error?.code || `exit ${r.status}`} after ${files.length} frames`;
      return no(cut(`${ended} ${complaints(logFile)}`, 500), { took, built: kept.built });
    }
    return { ok: true, files, facts: JSON.parse(fs.readFileSync(done, 'utf8')), took, built: kept.built };
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

if (isMain(import.meta.url)) {
  const cutAt = process.argv.indexOf('--', 2);
  const own = process.argv.slice(2, cutAt < 0 ? undefined : cutAt);
  const [cmd, project, out] = own;
  const flag = flagOf(own);
  if (cmd !== 'clip' || !project || !out) {
    console.error('Usage: node harness/engines/unity/dev-player.mjs clip <project> <folder> [--seed n] [--from tick] [--seconds 10]');
    process.exit(2);
  }
  const r = clip({
    project: path.resolve(project),
    out: path.resolve(out),
    seed: Number(flag('seed') || 1337),
    from: Number(flag('from') || 0),
    seconds: Number(flag('seconds') || 10),
    player: flag('player') || '',
    log: (m) => console.error(m),
    extra: cutAt < 0 ? [] : process.argv.slice(cutAt + 1),
  });
  console.log(JSON.stringify({ ok: r.ok, why: r.why, frames: r.files.length, built: r.built, took: r.took, facts: r.facts }));
  process.exitCode = r.ok ? 0 : 1;
}
