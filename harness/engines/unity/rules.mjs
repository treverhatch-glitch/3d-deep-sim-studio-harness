/** harness/engines/unity/rules.mjs — the C# rules of a Unity game, played by .NET (tools/SimCli play): no editor and no licence. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { onPath } from '../../helpers.mjs';

/** The numbers somebody chose (Assets/Sim/SimTuning.cs): the gates play with them, as the build does. */
export const TUNING = 'Assets/Game/Resources/StudioTuning.json';
export const NO_DOTNET = 'the .NET SDK is not here: install .NET 8 (https://dotnet.microsoft.com/download) or set STUDIO_DOTNET';
const CLI = ['tools', 'SimCli'];

export const ready = (env = process.env) => (onPath(env.STUDIO_DOTNET || 'dotnet') ? '' : NO_DOTNET);
/** A game from before these gates has no program that plays it. */
export const plays = (project) =>
  fs.existsSync(path.join(project, ...CLI, 'Play.cs')) ? '' : 'no tools/SimCli/Play.cs: no game was played';

/** The games SimCli played: { games } or { error }. */
export function play(project, { seeds, ticks, idle = false, env = process.env } = {}) {
  const cli = path.join(project, ...CLI);
  const verb = path.join(cli, 'Play.cs');
  if (!fs.existsSync(verb)) return { error: `${verb} is missing: copy it from engine/_unity/tools/SimCli` };
  const args = [
    'run',
    '--project',
    cli,
    '-c',
    'Release',
    '--',
    'play',
    '--seeds',
    seeds,
    ...(ticks ? ['--ticks', String(ticks)] : []),
    ...(idle ? ['--idle'] : []),
    '--tuning',
    path.join(project, TUNING),
  ];
  const r = spawnSync(env.STUDIO_DOTNET || 'dotnet', args, {
    encoding: 'utf8',
    windowsHide: true,
    env,
    timeout: 10 * 60000,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error?.code === 'ENOENT') return { error: NO_DOTNET };
  const games = String(r.stdout || '')
    .split(/\r?\n/)
    .filter((l) => l.startsWith('{"seed"'))
    .map((l) => JSON.parse(l));
  if (r.status === 0 && games.length === seeds.split(',').length) return { games };
  const said = `${r.stdout || ''}${r.stderr || ''}`.split(/\r?\n/).filter((l) => /error|exception/i.test(l));
  const how = r.error?.code || `exit ${r.status}`;
  return { error: `SimCli ended with ${how}: ${[...new Set(said)].slice(0, 3).join(' | ') || 'no output'}` };
}
