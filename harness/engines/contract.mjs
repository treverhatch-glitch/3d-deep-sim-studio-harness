/**
 * harness/engines/contract.mjs — what an engine is to the rest of the harness (Layer 2). Code outside harness/engines/ asks for an engine
 * by name through the four doors beside this file and never imports harness/engines/<engine>/ (scripts/check-layers.mjs refuses it):
 *   project.mjs     projectOf(name)     reads a project's files as text; starts nothing
 *   editor.mjs      editorOf(name)      starts the engine: tests, builds, the project checks, the warm editor
 *   player.mjs      playerOf(name)      starts a built game: the smoke run, the pictures
 *   pipelines.mjs   pipelineAdapters(kind)   the engine's side of the project checks
 * A door asked with no name gives the engine of this studio's game (studio/game.json), so no caller names one by mistake.
 * To add an engine: docs/ENGINE.md "Another engine". adapterProblems() says what is missing; qa/verify-engine-contract.mjs runs it on all.
 */
import path from 'node:path';
import { readJson } from '../fsafe.mjs';
import { mainRoot } from '../main-root.mjs';

/** The engine of a studio with no game yet. */
export const DEFAULT_ENGINE = 'unity';
/** The engine this studio's game is made in: "native", else the only one that lands. */
export function gameEngine(root = mainRoot()) {
  const g = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  const landing = Object.keys(g.engines || {}).filter((n) => g.engines[n]?.land);
  return (typeof g.native === 'string' && g.native) || (landing.length === 1 ? landing[0] : '') || DEFAULT_ENGINE;
}

/** Every part and member an engine must have. `?` marks a member an engine may leave null: its callers then skip that check. */
export const CONTRACT = Object.freeze({
  project: {
    label: 'the name people know the engine by',
    is: 'is(dir) → is this folder a project of the engine',
    kept: 'folders of a work copy that a land keeps when it cleans: caches, never sources',
    judges: '{ files, changes, isTest, sources, maybe, leftOut, testsIn, seen }: which files judge a game, and how its tests are read',
    files: 'files(dir, extensions) → the project-relative paths with one of these extensions',
    modules: '{ scan, at, ownerOf, resolve, graph, graphOf } over the compiled units (an assembly definition, a module)',
    writeIds: 'writeIds(dir, options) → gives files the engine needs an id for their missing id file',
    syntax: 'syntax(dir, files) → source that cannot be parsed, by file and line',
    notTheWork: "notTheWork(text) → what in an editor's output says the machine failed and not the work, or ''",
    'laneReady?': 'laneReady({ repo, dir }) → makes a new work copy ready to open (a warm import cache); its answer is said',
    'lint?': 'lint(options) → a fast look at changed scenes and assets, for the stop hook',
    shipped: '{ files, packages, stripping } of a build: what a licence or disclosure list must name',
    quarantine: '{ filter, env }: how the test runner is told to leave a test out',
    'parts?': '{ list, turn }: ready-made parts a game can do without, and the switch for one (harness/engine-modules.mjs)',
    kits: '{ list, make, identity }: the kinds of game a new project can start as, a project of one, and its own name and numbers',
  },
  editor: {
    version: 'version(dir) → the editor version the project is pinned to',
    rules:
      "{ ready, plays, play, tuning }: whole games of the rules on given seeds, no editor; ready() and plays(dir): why not, or ''",
    heavy: 'the kind of place a run of the engine takes on this machine (harness/heavy.mjs)',
    sim: 'sim(dir, options) → the simulation tests, without the editor',
    tests:
      "{ run, names, plan, allowEmpty }: the engine's own tests; names: its words for the quick ones (edit) and for a running game (play)",
    build: 'build(dir, target, options) → a player',
    outputOf: 'outputOf(target) → the file a build of this target makes, relative to the project',
    statics: "{ stage, config, purity, drift }: every check of the project's text",
    validators: 'validators(options) → the project validators in one editor run',
    limitMin: 'the minutes after which any editor run is ended',
    service: 'service() → a promise of { startEditor, checkBranch }: the editor that stays open',
    'warm?': "{ open, tests, close }: the land's own open editor (harness/land-warm.mjs)",
  },
  player: {
    smoke: '{ run, infoFile }: starts a built player and presses through it',
    capture: '{ run, shots, reportPath }: pictures of the running game',
    'fast?': '{ can, clip, needsEditor }: the same seconds of a seed as pictures, with changed rules and numbers and no editor',
  },
  pipelines: {
    validation: 'the stages of harness/pipelines/unity-validation/core.mjs for one lane',
  },
});

/** What `parts` ({ project, editor, player, pipelines }) lacks: one line each, [] for a complete engine. */
export function adapterProblems(name, parts) {
  const out = [];
  for (const [part, members] of Object.entries(CONTRACT)) {
    const have = parts?.[part];
    if (!have) {
      out.push(`${name}: no ${part}.mjs`);
      continue;
    }
    for (const key of Object.keys(members)) {
      const optional = key.endsWith('?');
      const member = optional ? key.slice(0, -1) : key;
      const lacks = have[member] === undefined || (have[member] === null && !optional);
      if (lacks) out.push(`${name}: ${part}.${member} is missing: ${members[key]}`);
    }
    for (const key of Object.keys(have)) {
      if (!members[key] && !members[`${key}?`]) out.push(`${name}: ${part}.${key} is not in the contract`);
    }
  }
  return out;
}

/** The engine's entry in a door, or an error that names the engines there are. */
export function engineIn(door, name = gameEngine()) {
  if (Object.hasOwn(door, name)) return door[name];
  throw new Error(
    `no engine adapter "${name}" (there is: ${Object.keys(door).join(', ')}): ` + 'harness/engines/contract.mjs says what one needs',
  );
}
/** '' or why a command that only one engine has so far cannot run for this studio's game. */
export function onlyFor(engine, what, root = mainRoot()) {
  const own = gameEngine(root);
  return own === engine
    ? ''
    : `${what} is made for ${engine} games so far, and this one is made in ${own}: docs/ENGINE.md "What each engine has"`;
}
