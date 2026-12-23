/**
 * scripts/new-unity-game.mjs — a new game that is Unity and C# from its first day (npm run new-game <name> -- --engine unity,
 * or a signed Bible whose engine is Unity). It makes, in this order:
 *   studio/game.json                the game's name, "native": "unity", and a land command that works as it is
 *   engine/<name>/                  the whole template project, for the Bible's systems and dimension, with its track file
 *                                   (engine.json), recorded games (golden.json) and .meta files, in a git repository of its own
 *   game/<name>/studio.gates.json   the required checks of the rules: the C# sim, played with .NET (harness/sim-gates.mjs)
 *   studio/playthrough.json         how the built game starts, for playtesters and live tuning (left alone when there is one)
 * Assets/Sim is the game's only one, in the editor, in .NET and in the build.
 */
import { readJson } from '../harness/fsafe.mjs';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { onPath, git } from '../harness/helpers.mjs';
import { emitEvent } from '../harness/event.mjs';
import { readMode, scopeOf, setScope } from '../harness/mode.mjs';
import { hideSeeds } from '../harness/holdout-land.mjs';
import { play, simGate } from '../harness/sim-gates.mjs';
import { deepMerge } from '../harness/config-registry.mjs';
import { kitOf } from '../harness/engines/unity/kit.mjs';
import { writeMissingMetas } from '../harness/engines/unity/meta.mjs';
import { newGameConfig, scaffoldEngine } from './new-game-config.mjs';

export const TARGET = 'main';
const NOT_CHECKED =
  'NOT CHECKED: no .NET SDK here. Its checks need .NET 8 (https://dotnet.microsoft.com/download): ' +
  'npm run verify fails until it is installed';
const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];
const json = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** The land settings of a new game: the harness's own land script, and nothing to fill in. */
export const landSettings = (name) => ({
  land: 'node "{studio}/harness/land.mjs" unity {branch}',
  landMany: 'node "{studio}/harness/land.mjs" unity {branches}',
  target: TARGET,
  folder: `engine/${name}`,
  cwd: `engine/${name}`,
  timeoutMin: 120,
});

/** The rules checks of the game. */
export const ruleGates = (name) => ({
  gates: ['golden', 'playtest', 'soak'].map((id) => ({
    id,
    command: `node harness/sim-gates.mjs ${id} engine/${name}`,
    required: true,
    paths: [`engine/${name}/`],
  })),
});

/** How the built player starts with its bridge (docs/PLAYTHROUGH.md); the harness holds a blue run to blue's commands. */
export const playSettings = (name) => ({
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

/** The project's own repository, with the scaffold as its first commit on the branch lands go to. */
function ownRepository(dir) {
  const steps = [
    ['init', '-q', '-b', TARGET],
    ['add', '-A'],
    [...WHO, 'commit', '-q', '--no-gpg-sign', '-m', 'The new project'],
  ];
  for (const args of steps) {
    const r = git(dir, ...args);
    const why = String(r.stderr || r.error?.message || '')
      .trim()
      .split('\n')[0];
    if (r.status !== 0) throw new Error(`git ${args.find((a) => /^(init|add|commit)$/.test(a))}: ${why}`);
  }
}

/** The studio's git leaves the project's repository alone. */
function ignoreProject(root, name) {
  const file = path.join(root, '.gitignore');
  const line = `/engine/${name}/`;
  const text = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  if (text.split(/\r?\n/).includes(line)) return;
  fs.writeFileSync(file, `${text}${text && !text.endsWith('\n') ? '\n' : ''}# ${name}: a repository of its own\n${line}\n`);
}

/** The Bible's list of controls is the kit's until a person writes one: '' or what was done. */
function bibleControls(root, dir) {
  const own = path.join(dir, 'controls.json');
  const list = readJson(own);
  fs.rmSync(own, { force: true });
  const file = path.join(root, 'studio', 'bible', 'controls.json');
  const bible = readJson(file, {});
  if (!list || bible.controls?.length) return '';
  json(file, { ...bible, ...list });
  return `studio/bible/controls.json lists its ${list.controls.length} controls; from here on a person changes it`;
}

const say = (text) => `[new-game] ${text}`;

/** The game is directed, played and recorded, and seeds nobody sees are put away: what to say about it. Throws when it cannot be played. */
function firstGames({ root, name, dir, direct, env }) {
  const dotnet = onPath(env.STUDIO_DOTNET || 'dotnet');
  const said = [];
  if (direct) {
    said.push(direct(dir, dotnet ? play : null));
    writeMissingMetas(dir);
  }
  if (!dotnet) return [...said, NOT_CHECKED];
  const r = simGate('golden', dir, { env, update: Boolean(direct) });
  if (!r.ok) throw new Error(`the new game's sim does not play as recorded: ${r.problems[0]}`);
  said.push(`its C# sim plays: ${r.games.map((g) => `seed ${g.seed} ${g.outcome}@${g.tick}`).join(', ')}`);
  const hidden = hideSeeds({ root, name, dir, env });
  if (hidden) said.push(`its land also plays seeds no builder sees: ${path.dirname(hidden)} (docs/HOLDOUT.md)`);
  return said;
}

/** Makes the game. direct(dir, play): what the person who directs it said, put into the project; it answers one line. { ok, lines }.
 * What it made is taken away again when a step fails. */
export async function newUnityGame({
  root,
  name,
  kit = '',
  direct = null,
  keepActive = false,
  env = process.env,
  now = () => new Date(),
} = {}) {
  const dir = path.join(root, 'engine', name);
  const own = path.join(root, 'game', name);
  const taken = [dir, own].find((d) => fs.existsSync(d));
  if (taken) return { ok: false, lines: [say(`${path.relative(root, taken)} already exists`)] };
  let chosen = null;
  try {
    chosen = kit ? kitOf(kit, root) : null;
  } catch (e) {
    return { ok: false, lines: [say(e.message)] };
  }
  const made = newGameConfig({ root, name, engine: 'unity', now });
  if (made.error) return { ok: false, lines: [say(`studio/game.json not written: ${made.error}`)] };
  const config = {
    ...deepMerge(made.config, chosen?.game || {}),
    native: 'unity',
    engines: { ...made.config.engines, unity: { ...landSettings(name), ...made.config.engines?.unity } },
  };
  const gameFile = path.join(root, 'studio', 'game.json');
  const before = fs.existsSync(gameFile) ? fs.readFileSync(gameFile) : null;
  const ignored = fs.existsSync(path.join(root, '.gitignore')) ? fs.readFileSync(path.join(root, '.gitignore')) : null;
  const playFile = path.join(root, 'studio', 'playthrough.json');
  const playBefore = fs.existsSync(playFile);
  const lines = [];
  try {
    if (!readMode().scope) setScope(scopeOf(), 'new-game');
    if (!keepActive) json(gameFile, config);
    lines.push(await scaffoldEngine({ root, name, engine: 'unity', kit, keepActive }));
    const { trackOf } = await import('../harness/engine.mjs');
    json(path.join(dir, 'engine.json'), {
      ...trackOf('unity', name, { by: env.STUDIO_LOCK_OWNER || 'producer' }),
      started: now().toISOString(),
    });
    fs.writeFileSync(path.join(dir, 'README.md'), readme(name));
    ownIdentity(dir, name);
    writeMissingMetas(dir);
    json(path.join(own, 'studio.gates.json'), ruleGates(name));
    if (keepActive || playBefore)
      lines.push(say(`studio/playthrough.json is not changed: set its "launch" and "project" to open ${name} from the console`));
    else json(playFile, playSettings(name));
    const servers = path.join(root, 'studio', 'mcp-roles.json');
    if (!fs.existsSync(servers)) json(servers, SERVERS);
    lines.push(...firstGames({ root, name, dir, direct, env }).map(say));
    lines.push(...[bibleControls(root, dir)].filter(Boolean).map(say));
    ignoreProject(root, name);
    ownRepository(dir);
  } catch (e) {
    for (const d of [dir, own]) fs.rmSync(d, { recursive: true, force: true });
    if (before) fs.writeFileSync(gameFile, before);
    else fs.rmSync(gameFile, { force: true });
    if (ignored) fs.writeFileSync(path.join(root, '.gitignore'), ignored);
    if (!playBefore) fs.rmSync(playFile, { force: true });
    return { ok: false, lines: [say(`${name} was not made: ${e.message}`)] };
  }
  const msg = `New Unity game ${name}: engine/${name}, lands on ${TARGET}`;
  emitEvent({ type: 'game.new', agent: 'producer', target: `engine/${name}`, msg });
  return {
    ok: true,
    lines: [
      ...lines,
      say(`engine/${name}/ is its own git repository, branch ${TARGET}; lanes land there with harness/land.mjs`),
      say(`game/${name}/studio.gates.json: golden, playtest and soak on the C# sim`),
      '',
      'Next:',
      '  npm run verify           every check that needs no editor',
      '  npm run engine -- gate      the same project in the Unity editor',
      ...(keepActive ? [`  studio/game.json still names the game it named: set "game": "${name}" when ready`] : []),
    ],
  };
}
