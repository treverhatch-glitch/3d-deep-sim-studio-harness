/**
 * scripts/make-game.mjs — a new game, whatever its engine (npm run new-game). It makes, in this order:
 *   studio/game.json                the game's name, "native": its engine, and a land command that works as it is
 *   engine/<name>/                  the engine's template with one kit over it, its track file (engine.json) and recorded games
 *                                   (golden.json), in a git repository of its own
 *   game/<name>/studio.gates.json   the required checks of the rules (harness/sim-gates.mjs)
 *   studio/playthrough.json         how the built game starts, when the engine has a player for it (left alone when there is one)
 * What is an engine's own is its recipe: scripts/new-unity-game.mjs, scripts/new-threejs-game.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { deepMerge } from '../harness/config-registry.mjs';
import { editorOf } from '../harness/engines/editor.mjs';
import { projectOf } from '../harness/engines/project.mjs';
import { emitEvent } from '../harness/event.mjs';
import { readJson } from '../harness/fsafe.mjs';
import { git } from '../harness/helpers.mjs';
import { hideSeeds } from '../harness/holdout-land.mjs';
import { readMode, scopeOf, setScope } from '../harness/mode.mjs';
import { play, simGate } from '../harness/sim-gates.mjs';
import { newGameConfig } from './new-game-config.mjs';
import { threejs } from './new-threejs-game.mjs';
import { unity } from './new-unity-game.mjs';

export const RECIPES = Object.freeze({ unity, threejs });
const TARGET = 'main';
const WHO = ['-c', 'user.name=launcher', '-c', 'user.email=launcher@studio.local'];
const json = (file, value) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
};

/** The land settings of a new game: the harness's own land script, and nothing to fill in. */
const landSettings = (engine, name) => ({
  land: `node "{studio}/harness/land.mjs" ${engine} {branch}`,
  landMany: `node "{studio}/harness/land.mjs" ${engine} {branches}`,
  target: TARGET,
  folder: `engine/${name}`,
  cwd: `engine/${name}`,
  timeoutMin: RECIPES[engine].timeoutMin,
});

/** The rules checks of the game. */
const ruleGates = (name) => ({
  gates: ['golden', 'playtest', 'soak'].map((id) => ({
    id,
    command: `node harness/sim-gates.mjs ${id} engine/${name}`,
    required: true,
    paths: [`engine/${name}/`],
  })),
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
function bibleControls(root, list) {
  const file = path.join(root, 'studio', 'bible', 'controls.json');
  const bible = readJson(file, {});
  if (!list || bible.controls?.length) return '';
  json(file, { ...bible, ...list });
  return `studio/bible/controls.json lists its ${list.controls.length} controls; from here on a person changes it`;
}

const say = (text) => `[new-game] ${text}`;

/** The game is directed, played and recorded, and seeds nobody sees are put away: what to say about it. Throws when it cannot be played. */
function firstGames({ root, name, dir, direct, env, engine }) {
  const recipe = RECIPES[engine];
  const ready = !editorOf(engine).rules.ready(env);
  const said = [];
  if (direct) {
    said.push(direct(dir, ready ? play : null));
    recipe.directed(dir);
  }
  if (!ready) return [...said, `NOT CHECKED: ${recipe.notChecked}`];
  const r = simGate('golden', dir, { env, update: Boolean(direct) });
  if (!r.ok) throw new Error(`the new game's rules do not play as recorded: ${r.problems[0]}`);
  said.push(`its rules play: ${r.games.map((g) => `seed ${g.seed} ${g.outcome}@${g.tick}`).join(', ')}`);
  const hidden = hideSeeds({ root, name, dir, env });
  if (hidden) said.push(`its land also plays seeds no builder sees: ${path.dirname(hidden)} (docs/HOLDOUT.md)`);
  return said;
}

/** Remembers files as they are; the answer puts them back and takes away what was made. */
function asBefore(files, made) {
  const was = files.map((f) => [f, fs.existsSync(f) ? fs.readFileSync(f) : null]);
  return () => {
    for (const d of made) fs.rmSync(d, { recursive: true, force: true });
    for (const [f, text] of was)
      if (text) fs.writeFileSync(f, text);
      else fs.rmSync(f, { force: true });
  };
}

/** Makes the game. direct(dir, play): what the person who directs it said, put into the project; it answers one line. { ok, lines }.
 * What it made is taken away again when a step fails. */
export async function makeGame({
  root,
  name,
  engine,
  kit = '',
  without = [],
  direct = null,
  keepActive = false,
  env = process.env,
  now = () => new Date(),
} = {}) {
  const dir = path.join(root, 'engine', name);
  const own = path.join(root, 'game', name);
  const taken = [dir, own].find((d) => fs.existsSync(d));
  if (taken) return { ok: false, lines: [say(`${path.relative(root, taken)} already exists`)] };
  const recipe = RECIPES[engine];
  let chosen = null;
  try {
    chosen = kit ? recipe.kitOf(kit, root) : null;
  } catch (e) {
    return { ok: false, lines: [say(e.message)] };
  }
  const made = newGameConfig({ root, name, engine, now });
  if (made.error) return { ok: false, lines: [say(`studio/game.json not written: ${made.error}`)] };
  const config = {
    ...deepMerge(made.config, chosen?.game || {}),
    native: engine,
    engines: { ...made.config.engines, [engine]: { ...landSettings(engine, name), ...made.config.engines?.[engine] } },
  };
  const gameFile = path.join(root, 'studio', 'game.json');
  const playFile = path.join(root, 'studio', 'playthrough.json');
  const playBefore = fs.existsSync(playFile);
  const undo = asBefore([gameFile, playFile, path.join(root, '.gitignore')], [dir, own]);
  const lines = [];
  try {
    if (!readMode().scope) setScope(scopeOf(), 'new-game');
    if (!keepActive) json(gameFile, config);
    lines.push(await recipe.scaffold({ root, name, kit, keepActive, without }));
    const { trackOf } = await import('../harness/engine.mjs');
    json(path.join(dir, 'engine.json'), {
      ...trackOf(engine, name, { by: env.STUDIO_LOCK_OWNER || 'producer' }),
      started: now().toISOString(),
    });
    fs.writeFileSync(path.join(dir, 'README.md'), recipe.readme(name));
    recipe.finish(dir, name);
    json(path.join(own, 'studio.gates.json'), ruleGates(name));
    if (!recipe.playSettings) lines.push('');
    else if (keepActive || playBefore)
      lines.push(say(`studio/playthrough.json is not changed: set its "launch" and "project" to open ${name} from the console`));
    else json(playFile, recipe.playSettings(name));
    const servers = path.join(root, 'studio', 'mcp-roles.json');
    if (!fs.existsSync(servers)) json(servers, recipe.servers);
    lines.push(...firstGames({ root, name, dir, direct, env, engine }).map(say));
    lines.push(...[bibleControls(root, recipe.controls(dir))].filter(Boolean).map(say));
    ignoreProject(root, name);
    ownRepository(dir);
  } catch (e) {
    undo();
    return { ok: false, lines: [say(`${name} was not made: ${e.message}`)] };
  }
  const msg = `New ${projectOf(engine).label} game ${name}: engine/${name}, lands on ${TARGET}`;
  emitEvent({ type: 'game.new', agent: 'producer', target: `engine/${name}`, msg });
  return {
    ok: true,
    lines: [
      ...lines.filter(Boolean),
      say(`engine/${name}/ is its own git repository, branch ${TARGET}; lanes land there with harness/land.mjs`),
      say(`game/${name}/studio.gates.json: golden, playtest and soak of its ${recipe.rules} rules`),
      '',
      'Next:',
      '  npm run verify           every check that needs no editor',
      ...recipe.next,
      ...(keepActive ? [`  studio/game.json still names the game it named: set "game": "${name}" when ready`] : []),
    ],
  };
}
