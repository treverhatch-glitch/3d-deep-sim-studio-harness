/**
 * scripts/new-unity-game.mjs — what is Unity's own in a new game (scripts/make-game.mjs makes it): the template project for the Bible's
 * systems and dimension with its .meta files, its product id, how its built player starts, and the tool servers its crew uses.
 */
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from '../harness/fsafe.mjs';
import { kitOf } from '../harness/engines/unity/kit.mjs';
import { writeMissingMetas } from '../harness/engines/unity/meta.mjs';
import { scaffoldEngine } from './new-game-config.mjs';

const TARGET = 'main';
/** How the built player starts with its bridge (docs/PLAYTHROUGH.md); the harness holds a blue run to blue's commands. */
const playSettings = (name) => ({
  launch: '"Build/Windows/Game.exe" -studioBridge {box} -studioBridgeMode red -studioBridgeStart {start}',
  project: `engine/${name}`,
  startModes: ['new'],
  seed: 1,
});

function readme(name) {
  return [
    `# ${name}`,
    '',
    'A Unity game. Its rules are the plain C# in `Assets/Sim`: the editor, .NET and the build run that one copy.',
    '',
    '| To | Run, from the studio |',
    '| --- | --- |',
    '| test the rules, no editor | `npm run engine -- sim` |',
    `| play the rules on fixed seeds | \`node harness/sim-gates.mjs golden engine/${name}\` (also \`playtest\`, \`soak\`) |`,
    `| record a rule change that was meant | \`node harness/sim-gates.mjs golden engine/${name} --update\` |`,
    '| run everything in the editor | `npm run engine -- gate` |',
    `| land a branch on \`${TARGET}\` | the train does it with \`harness/land.mjs\` |`,
    '',
  ].join('\n');
}

/** com.<company>.<name without dashes>; each part starts with a letter, as the stores ask. */
export function applicationId(company, name) {
  const part = (s) =>
    String(s || '')
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '')
      .replace(/^(?![a-z])/, 'g');
  return `com.${part(company)}.${part(name)}`;
}

/** The game's own name, product id and application id: the template's would make two games share a save folder and a log. */
function ownIdentity(dir, name) {
  const file = path.join(dir, 'ProjectSettings', 'ProjectSettings.asset');
  const title = name
    .split('-')
    .map((w) => w[0].toUpperCase() + w.slice(1))
    .join(' ');
  const text = fs.readFileSync(file, 'utf8');
  const id = applicationId(/^ {2}companyName: (.*)$/m.exec(text)?.[1], name);
  fs.writeFileSync(
    file,
    text
      .replace(/^( {2}productGUID: ).*$/m, `$1${randomBytes(16).toString('hex')}`)
      .replace(/^( {2}productName: ).*$/m, `$1${title}`)
      .replace(
        /^( {2}applicationIdentifier:\r?\n)((?: {4}.*\r?\n)*)/m,
        (_, head, rows) => head + rows.replace(/^( {4}(?:Android|Standalone|iPhone): ).*?(\r?)$/gm, `$1${id}$2`),
      )
      .replace(/^( {2}overrideDefaultApplicationIdentifier: )0/m, '$11'),
  );
}

/** The tool servers a Unity crew uses: Blender for the makers of models, none for anybody else (each one is a program to start). */
const SERVERS = Object.freeze({
  '*': { mcp: [] },
  ...Object.fromEntries(['asset-3d', 'artist', 'art'].map((r) => [r, { mcp: ['blender-orchestrator'] }])),
});

export const unity = Object.freeze({
  rules: 'C#',
  timeoutMin: 120,
  kitOf: (id, root) => kitOf(id, root),
  scaffold: (o) => scaffoldEngine({ ...o, engine: 'unity' }),
  finish(dir, name) {
    ownIdentity(dir, name);
    writeMissingMetas(dir);
  },
  /** After a direction wrote new files. */
  directed: writeMissingMetas,
  playSettings,
  readme,
  servers: SERVERS,
  notChecked:
    'no .NET SDK here. Its checks need .NET 8 (https://dotnet.microsoft.com/download): npm run verify fails until it is installed',
  next: ['  npm run engine -- gate      the same project in the Unity editor'],
  controls: (dir) => {
    const list = readJson(path.join(dir, 'controls.json'));
    fs.rmSync(path.join(dir, 'controls.json'), { force: true });
    return list;
  },
});
