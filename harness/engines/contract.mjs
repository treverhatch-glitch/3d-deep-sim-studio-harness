/**
 * harness/engines/contract.mjs — what an engine is to the rest of the harness (Layer 2). Code outside harness/engines/ asks for an engine
 * by name through the four doors beside this file and never imports harness/engines/<engine>/ (scripts/check-layers.mjs refuses it):
 *   project.mjs     projectOf(name)     reads a project's files as text; starts nothing
 *   editor.mjs      editorOf(name)      starts the engine: tests, builds, the project checks, the warm editor
 *   player.mjs      playerOf(name)      starts a built game: the smoke run, the pictures
 *   pipelines.mjs   pipelineAdapters(kind)   the engine's side of the project checks
 * To add an engine: a folder harness/engines/<name>/ with project.mjs, editor.mjs, player.mjs and pipelines.mjs that export the parts
 * below, and a line for it in each door. adapterProblems() says what is missing; qa/verify-engine-contract.mjs runs it on every engine.
 */
export const DEFAULT_ENGINE = 'unity';

/** Every part and member an engine must have. `?` marks a member an engine may leave null: its callers then skip that check. */
export const CONTRACT = Object.freeze({
  project: {
    files: 'files(dir, extensions) → the project-relative paths with one of these extensions',
    modules: '{ scan, at, ownerOf, resolve, graph, graphOf } over the compiled units (an assembly definition, a module)',
    writeIds: 'writeIds(dir, options) → gives files the engine needs an id for their missing id file',
    syntax: 'syntax(dir, files) → source that cannot be parsed, by file and line',
    notTheWork: 'notTheWork(text) → what in an editor\'s output says the machine failed and not the work, or \'\'',
    'laneReady?': 'laneReady({ repo, dir }) → makes a new work copy ready to open (a warm import cache); its answer is said',
    'lint?': 'lint(options) → a fast look at changed scenes and assets, for the stop hook',
    shipped: '{ files, packages, stripping } of a build: what a licence or disclosure list must name',
    quarantine: '{ filter, env }: how the test runner is told to leave a test out',
    kits: '{ list, make }: the kinds of game a new project can start as, and a project of one',
  },
  editor: {
    version: 'version(dir) → the editor version the project is pinned to',
    dotnet: 'dotnet() → the .NET program for the engine-free simulation, or null',
    sim: 'sim(dir, options) → the simulation tests, without the editor',
    tests: '{ run, plan, allowEmpty }: the engine\'s own test platforms',
    build: 'build(dir, target, options) → a player',
    statics: '{ stage, config, purity, drift }: every check of the project\'s text',
    validators: 'validators(options) → the project validators in one editor run',
    limitMin: 'the minutes after which any editor run is ended',
    service: 'service() → a promise of { startEditor, checkBranch }: the editor that stays open',
    'warm?': '{ open, tests, close }: the land\'s own open editor (harness/land-warm.mjs)',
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
    if (!have) { out.push(`${name}: no ${part}.mjs`); continue; }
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
export function engineIn(door, name = DEFAULT_ENGINE) {
  if (Object.hasOwn(door, name)) return door[name];
  throw new Error(`no engine adapter "${name}" (there is: ${Object.keys(door).join(', ')}): `
    + 'harness/engines/contract.mjs says what one needs');
}
