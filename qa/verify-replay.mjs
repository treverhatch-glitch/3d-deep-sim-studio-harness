#!/usr/bin/env node
/**
 * qa/verify-replay.mjs — ten tasks from "added" to "landed" or "refused", through the commands people and agents type, and what came of
 * each: is the task closed, held or open, did the target branch move, and which files did it get, by content. The record is
 * qa/fixtures/replay/tasks.json, made before the 4.x diet; code may move, merge or go, and these ten answers stay the same.
 * git, the harness and .NET are real; the Unity editor is a stand-in (qa/fixtures/land-editor.mjs).
 *   node qa/verify-replay.mjs [--record] [--keep]     --record: write the file anew (a person's decision, never a way to pass)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv, onPath } from '../harness/helpers.mjs';
import { declaredValidators } from '../harness/engines/unity/validator-batch.mjs';
import { LEDGER } from './fixtures/kits/ledger.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RECORD = path.join(HERE, 'qa', 'fixtures', 'replay', 'tasks.json');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-replay-')));
const S = path.join(T, 'studio');
const G = path.join(S, 'engine', 'moth-run');
const clean = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE)/.test(k)));
const env = {
  ...clean,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  STUDIO_MACHINE_SCAN: 'off',
  STUDIO_HEAVY_PROGRAMS: 'off',
  STUDIO_CPU_PROBE: 'off',
  STUDIO_RAM_FLOOR_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0',
  STUDIO_RESERVE_RAM_GB: '0',
  STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }),
  STUDIO_HEAVY_POLL_MS: '100',
  AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'),
  FAKE_EDITOR_LOG: path.join(T, 'editor.log'),
  DOTNET_NOLOGO: '1',
  DOTNET_CLI_TELEMETRY_OPTOUT: '1',
  STUDIO_VISUAL_GATE: 'off',
  STUDIO_REFILL_WAKE: 'off',
  STUDIO_WATCHDOG: 'off',
  STUDIO_TASK_BUDGET: 'off',
  STUDIO_DONE_UNCOMMITTED: 'allow',
  STUDIO_TRAIN_DETACH: 'off',
  STUDIO_UNITY_TRAIN_RETRIES: '0',
  STUDIO_UNITY_TRAIN_RETRY_MIN: '0',
};
const sh = (cwd, cmd, args) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 12 * 60000, maxBuffer: 64 * 1024 * 1024, env });
  return { code: r.status, text: `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}` };
};
const git = (...a) => {
  const r = sh(G, 'git', ['-c', 'commit.gpgsign=false', ...a]);
  if (r.code) throw new Error(`git ${a[0]}: ${r.text}`);
  return r.text.trim();
};
const task = (...a) => sh(S, process.execPath, ['harness/task.mjs', ...a]);
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8');
  } catch {
    return '';
  }
};
const src = (f) => read(path.join(G, f));
const swap = (f, from, to) => {
  if (!src(f).includes(from)) throw new Error(`${f} has no "${from}"`);
  return { [f]: src(f).replace(from, to) };
};
const text = (name, body = name) => ({
  [`Assets/Game/${name}.txt`]: `${body}\n`,
  [`Assets/Game/${name}.txt.meta`]: `fileFormatVersion: 2\nguid: ${Buffer.from(name.padEnd(16, '0')).toString('hex').slice(0, 32)}\n`,
});

const SIM = 'Assets/Sim/Rules.cs';
const TESTS = 'Assets/Tests/EditMode/SimTests.cs';
/** What each task's lane changes, against the target as it is when the task begins. drop: files it deletes. */
const TASKS = [
  { id: 'note', title: 'Write the design note', files: () => text('design-note') },
  {
    id: 'hud',
    title: 'Say Power in the HUD, not Energy',
    files: () => swap('Assets/Game/Resources/LedgerWords.txt', 'Energy', 'Power'),
    via: 'train',
  },
  { id: 'cheap', title: 'Make units free', files: () => swap(SIM, 'state.Credits -= cost;', 'state.Credits -= 0;') },
  { id: 'nogold', title: 'Remove the old recorded games', files: () => ({}), drop: ['golden.json'] },
  {
    id: 'later',
    title: 'Make the flaky test quiet',
    files: () => ({ [TESTS]: src(TESTS).replace(/^([ \t]*)\[Test\]/m, '$1[Test, Ignore("later")]') }),
    via: 'train',
  },
  { id: 'pair-a', title: 'Add the harbour text', files: () => text('harbour'), with: 'pair-b' },
  { id: 'pair-b', title: 'Add the storm that breaks a test', files: () => text('storm'), via: 'train' },
  { id: 'nometa', title: 'Add a prefab', files: () => ({ 'Assets/Game/Hero.prefab': '%YAML 1.1\n' }) },
  {
    id: 'stale',
    title: 'Rewrite the design note',
    files: () => ({ 'Assets/Game/design-note.txt': 'another start\n' }),
    behind: () => ({ 'Assets/Game/design-note.txt': 'moved on\n' }),
  },
  { id: 'rule', title: 'A unit pays a little more, on purpose', files: () => null, retune: ['public int UnitIncome = ', 1] },
];

const ids = new Map();
function lane(name, files, drop = [], more = () => {}) {
  // A task's folder and branch were made by its start; other work gets its own.
  const dir = ids.has(name) ? path.join(S, '.lanes', 'engine', ids.get(name)) : path.join(T, 'lanes', name);
  if (!ids.has(name)) git('worktree', 'add', '-q', '-b', name, dir, 'main');
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
  for (const f of drop) fs.rmSync(path.join(dir, f));
  const why = more(dir) || '';
  for (const a of [
    ['add', '-A'],
    ['commit', '-qm', `${name}${why}`],
  ]) {
    const r = sh(dir, 'git', a);
    if (r.code) throw new Error(r.text);
  }
}
/** A changed rule, recorded as it should be: the games are played again and the commit says why. */
const retune =
  ([line, by], id) =>
  (dir) => {
    const f = path.join(dir, SIM);
    const now = fs.readFileSync(f, 'utf8');
    const at = new RegExp(`(${line})(\\d+)`);
    if (!at.test(now)) throw new Error(`${SIM} has no "${line}"`);
    fs.writeFileSync(
      f,
      now.replace(at, (_, a, n) => `${a}${Number(n) + by}`),
    );
    const r = sh(S, process.execPath, ['harness/sim-gates.mjs', 'golden', dir, '--update']);
    if (r.code) throw new Error(r.text);
    return `\n\nGolden-Reason: ${id}: a unit pays one credit more, so a game ends sooner`;
  };

function begin(t) {
  const added = task('add', t.title, '--role', 'engine-porter', '--track', 'engine:unity', '--branch', t.id);
  const id = /"id":\s*"(T-\d+)"/.exec(added.text)?.[1];
  if (!id) throw new Error(added.text);
  ids.set(t.id, id);
  task('start', id, '--agent', `porter-${t.id}`);
  lane(t.id, t.files() || {}, t.drop, t.retune ? retune(t.retune, id) : undefined);
}
const holdOf = (id) => {
  try {
    return JSON.parse(read(path.join(S, 'studio', 'task-holds.json'))).tasks?.[id]?.trainHold || null;
  } catch {
    return null;
  }
};

/** What a person would see afterwards. Files of the target by content; no ids, times or words, which may change. */
function outcome(name, before) {
  const id = ids.get(name);
  const row = `**${id}**`;
  const now = git('rev-parse', 'main');
  const files =
    now === before
      ? []
      : git('diff', '--raw', '--no-abbrev', '--no-renames', before, now)
          .split('\n')
          .filter(Boolean)
          .map((l) => {
            const [, , , blob, rest] = l.split(' ');
            const [how, f] = rest.split('\t');
            return `${how} ${f} ${blob.slice(0, 12)}`;
          });
  const closed = read(path.join(S, 'studio', 'DONE.md')).includes(row);
  return { closed, held: Boolean(holdOf(id)), onBoard: !closed && read(path.join(S, 'studio', 'NEXT.md')).includes(row), landed: files };
}

const said = [];
function replay(t) {
  if (t.with) {
    begin(t);
    said.push(task('done', ids.get(t.id), '--agent', `porter-${t.id}`, '--train').text);
    return null;
  }
  begin(t);
  if (t.behind) {
    // somebody else lands first
    lane(`${t.id}-first`, t.behind());
    git('-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'merge', '-q', '--no-ff', '-m', 'first', `${t.id}-first`);
  }
  const before = git('rev-parse', 'main');
  const done = task('done', ids.get(t.id), '--agent', `porter-${t.id}`, ...(t.via === 'train' ? ['--train'] : []));
  let log = done.text;
  if (t.via === 'train') log += task('train', '--engine', 'unity').text;
  said.push(log);
  const partner = TASKS.find((x) => x.with === t.id);
  return { ...(partner ? { [partner.id]: outcome(partner.id, before) } : {}), [t.id]: outcome(t.id, before) };
}

let failed = 0;
try {
  if (!onPath(process.env.STUDIO_DOTNET || 'dotnet')) {
    console.log('REPLAY verify summary: not run: no .NET SDK here');
    process.exit(process.env.CI ? 1 : 0);
  }
  for (const d of [
    'harness',
    'scripts',
    '.claude',
    'studio',
    'engine',
    'qa',
    'docs',
    'package.json',
    'AGENTS.md',
    'AGENTS.lite.md',
    '.gitignore',
  ]) {
    if (fs.existsSync(path.join(HERE, d)))
      fs.cpSync(path.join(HERE, d), path.join(S, d), {
        recursive: true,
        filter: (f) => !/([\\/]qa[\\/](selftest|verify-)[^\\/]*|[\\/](node_modules|bin|obj))$/.test(f),
      });
  }
  fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true });
  const made = sh(S, process.execPath, ['scripts/new-game.mjs', 'moth-run', '--kit', LEDGER]);
  if (made.code) throw new Error(made.text);
  for (const a of [
    ['init', '-q', '-b', 'main'],
    ['add', '-A'],
    ['commit', '-qm', 'studio', '--no-verify'],
  ]) {
    const r = sh(S, 'git', a);
    if (r.code) throw new Error(r.text);
  }
  const version = /m_EditorVersion: (\S+)/.exec(src('ProjectSettings/ProjectVersion.txt'))[1];
  env.STUDIO_UNITY = path.join(T, 'Hub', version, 'Editor', 'unity.mjs');
  fs.mkdirSync(path.dirname(env.STUDIO_UNITY), { recursive: true });
  fs.copyFileSync(path.join(HERE, 'qa', 'fixtures', 'land-editor.mjs'), env.STUDIO_UNITY);
  env.FAKE_EDITOR = JSON.stringify({ ids: declaredValidators(G), redIf: { 'Game.Tests.Weather': 'Assets/Game/storm.txt' } });

  const seen = {};
  for (const t of TASKS) Object.assign(seen, replay(t));
  if (process.argv.includes('--record')) {
    fs.writeFileSync(RECORD, `${JSON.stringify(seen, null, 1)}\n`);
    console.log(`recorded ${Object.keys(seen).length} tasks`);
  }
  const kept = JSON.parse(fs.readFileSync(RECORD, 'utf8'));
  for (const t of TASKS) {
    const same = JSON.stringify(kept[t.id]) === JSON.stringify(seen[t.id]);
    if (!same) failed += 1;
    console.log(
      same
        ? `PASS ${t.id}: ${t.title}: ${seen[t.id].closed ? 'closed' : seen[t.id].held ? 'held' : 'open'}, ${seen[t.id].landed.length} file(s) landed`
        : `FAIL ${t.id}: ${t.title} -> was ${JSON.stringify(kept[t.id])}, is ${JSON.stringify(seen[t.id])}`,
    );
  }
  if (failed || process.argv.includes('--keep')) fs.writeFileSync(path.join(os.tmpdir(), 'verify-replay.log'), said.join('\n=====\n'));
} catch (e) {
  failed += 1;
  console.log(`FAIL the replay ran to its end -> ${e.stack}`);
} finally {
  if (process.argv.includes('--keep')) console.log(T);
  else fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`REPLAY verify summary: ${TASKS.length - failed}/${TASKS.length} PASS`);
process.exitCode = failed ? 1 : 0;
