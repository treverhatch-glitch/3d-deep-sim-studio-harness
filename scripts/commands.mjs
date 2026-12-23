#!/usr/bin/env node
/**
 * scripts/commands.mjs — every command there is, one table: `npm run help` prints it, and the commands made of several files start
 * through it. An old name says what replaced it and still runs, for one release (package.json "aliases" lists those npm knows).
 *   npm run help [-- <word>]             every command, or those with the word; an old name says where it went
 *   node scripts/commands.mjs run <name> [...]     run one (what package.json's scripts do)
 *   node scripts/commands.mjs --check              the table and package.json agree, and every file is there (the gate `docs`)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isMain } from '../harness/is-main.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const H = (f) => `harness/${f}.mjs`;
const S = (f) => `scripts/${f}.mjs`;

/** name: [file, what it does, { its own words that are another file's }] */
export const COMMANDS = {
  setup: [S('setup'), 'set this folder up: packages, hooks, .env', { hooks: S('install-hooks'), stamps: H('hook-stamp') }],
  help: [S('commands'), 'this list'],
  preflight: [S('preflight'), 'is the studio ready to work by itself; --fix mends what it can'],
  status: [H('digest'), 'what goes on, what needs you, what today cost'],
  settings: [S('settings'), 'every setting; pace careful|steady|fast; scope lite|full'],
  bible: [H('bible'), 'the Game Bible: intake, check, sign, phase, verdict', { intake: H('intake') }],
  'new-game': [S('new-game'), 'start a game from the Unity template'],
  'new-studio': [S('new-studio'), 'a separate studio for another game'],
  task: [
    H('task'),
    'the board: add, start, done, pause, hold, next, train',
    { pitfall: H('pitfalls'), proof: H('proof'), visual: H('visual-proof'), lock: H('lock') },
  ],
  studio: [H('loop'), 'work by itself: start, stop, pause, resume, status, clean', { heavy: H('heavy'), reset: S('studio-reset') }],
  agent: [H('agent'), 'one session: start <role>, list, log, stop'],
  review: [H('review'), "a second pair of eyes on a task's change"],
  verify: [S('run-gates'), 'every check; --wait, --only <gate>'],
  approve: [H('approve'), "the owner's signature: protected, tests, hooks, force; beta", { beta: H('beta-mode') }],
  engine: [
    H('engine'),
    'the game in its engine: sim, gate, build, capture, merge',
    { editor: 'harness/engines/unity/editor-service.mjs', world: H('world') },
  ],
  playthrough: [H('playthrough'), 'play the real build: start, do, end, perf'],
  takes: [H('takes'), 'two or three versions of one change, side by side; pick one'],
  tune: [H('live-tuning'), "change the running game's numbers; sweep plays many seeds", { sweep: S('balance-sweep') }],
  console: [H('director-console/server'), 'all of it in the browser'],
  asset: [H('assets'), 'pictures and models: spec, make, add, review, catalog; art', { art: H('art') }],
  audio: [H('audio'), 'music, effects and voices: sheet, make, check'],
  map: [H('map'), 'find <name>: where a function is, its lines and arguments'],
  upgrade: [H('upgrade-guard'), 'a newer harness: look, --by <name> merges, --rollback'],
  release: [S('release'), "check or ship this harness; game: the game's own release"],
};
/** Old name: what to type now. Empty: gone, nothing replaces it. */
export const MOVED = {
  handoff: 'status',
  next: 'task -- next',
  brief: 'agent -- brief',
  digest: 'status',
  report: 'status',
  page: 'console',
  crew: 'status',
  scorecard: 'status',
  metrics: 'status',
  budget: 'status',
  tokens: 'status',
  usage: 'status',
  watch: 'status',
  watchdog: 'studio',
  gamedev: 'studio -- start',
  'studio:start': 'studio -- start',
  'studio:stop': 'studio -- stop',
  'studio:status': 'studio -- status',
  'studio:resume': 'studio -- resume',
  'studio:reset': 'studio -- reset',
  janitor: 'studio -- clean',
  heavy: 'studio -- heavy',
  lanes: 'studio -- clean',
  gates: 'verify',
  'verify:wait': 'verify -- --wait',
  'hooks:install': 'setup -- hooks',
  hooks: 'setup -- stamps',
  mode: 'settings',
  autonomy: 'settings -- pace',
  intake: 'bible -- intake',
  verdict: 'bible -- verdict',
  kickoff: 'agent -- start',
  'engine:sim': 'engine -- sim',
  'engine:gate': 'engine -- gate',
  'engine:build': 'engine -- build',
  editor: 'engine -- editor',
  balance: 'tune -- sweep',
  visual: 'task -- visual',
  proof: 'task -- proof',
  pitfall: 'task -- pitfall',
  art: 'asset -- art',
  assets: 'asset',
  beta: 'approve -- beta',
};

/** Start a command in this very process, as if its file had been typed. */
async function run(name, args) {
  const [file, , parts = {}] = COMMANDS[name];
  const own = parts[args[0]];
  const f = path.join(ROOT, own || file);
  process.argv = [process.argv[0], f, ...(own ? args.slice(1) : args)];
  await import(pathToFileURL(f).href);
}
async function start([name, ...args]) {
  if (COMMANDS[name]) return run(name, args);
  const now = MOVED[name];
  if (now === undefined) {
    console.error(`There is no command "${name}". npm run help lists them.`);
    process.exitCode = 2;
    return null;
  }
  const [cmd, , ...words] = now.split(' ');
  console.error(`[note] "npm run ${name}" is now "npm run ${now}"; the old name goes with the next release.`);
  return run(cmd, [...words, ...args]);
}

function help(word = '') {
  if (word && MOVED[word]) return `npm run ${word} is now: npm run ${MOVED[word]}`;
  const rows = Object.entries(COMMANDS).filter(([n, [, about]]) => !word || `${n} ${about}`.includes(word));
  return rows.length ? rows.map(([n, [, about]]) => `npm run ${n.padEnd(12)} ${about}`).join('\n') : `No command says "${word}".`;
}

export function problems(root = ROOT) {
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const want = scriptsOf();
  const files = Object.values(COMMANDS).flatMap(([f, , parts = {}]) => [f, ...Object.values(parts)]);
  return [
    ...files.filter((f) => !fs.existsSync(path.join(root, f))).map((f) => `scripts/commands.mjs names ${f}, which is not there`),
    ...(JSON.stringify(pkg.scripts) === JSON.stringify(want)
      ? []
      : ['package.json "scripts" are not what scripts/commands.mjs says: node scripts/commands.mjs --write']),
  ];
}
/** Which old names npm still knows. The rest are only in `npm run help -- <old name>`. */
const KEPT = [
  'handoff',
  'next',
  'gates',
  'studio:start',
  'studio:stop',
  'studio:status',
  'studio:resume',
  'hooks:install',
  'intake',
  'mode',
  'engine:sim',
  'engine:gate',
  'engine:build',
  'balance',
  'visual',
  'proof',
  'pitfall',
  'art',
  'beta',
];
const scriptsOf = () =>
  Object.fromEntries([
    ...Object.entries(COMMANDS).map(([n, [f, , parts]]) => [n, parts ? `node scripts/commands.mjs run ${n}` : `node ${f}`]),
    ...KEPT.map((n) => [n, `node scripts/commands.mjs run ${n}`]),
  ]);

if (isMain(import.meta.url)) {
  const a = process.argv.slice(2);
  if (a[0] === 'run') await start(a.slice(1));
  else if (a[0] === '--check') {
    const p = problems();
    for (const x of p) console.error(`[commands] FAIL ${x}`);
    process.exitCode = p.length ? 1 : 0;
  } else if (a[0] === '--write') {
    const f = path.join(ROOT, 'package.json');
    fs.writeFileSync(f, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), scripts: scriptsOf() }, null, 2)}\n`);
  } else console.log(help(a[0]));
}
