#!/usr/bin/env node
/**
 * qa/verify-v4-10-save-migration.mjs — old saves stay loadable: the golden saves against the sim's C# save classes, read as
 * text, on copies of the shipped template and through the real lane check of the engine train. The migration itself and the
 * recovery from a damaged save are C# (SaveMigrationTests.cs, StudioSaveFileTests.cs): only their text is looked at here.
 * laneKit is also used by the verify scripts of V4-11, V4-12 and V4-13, onLf by those of V4-12 and V4-14.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createInitialState, nextUnitCost, step } from '../cartridges/example-sim/index.mjs';
import { writeMissingMetas } from '../harness/unity-meta.mjs';
import { validateLane } from '../harness/pipelines/unity-validation/core.mjs';
import { classesOf, saveRules } from '../harness/pipelines/unity-validation/adapters/unity-saves.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const read = (f) => fs.readFileSync(f, 'utf8');
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };

/** change(text) with LF ends, given back with the ends the file has: a Windows checkout of the template is CRLF. */
export const onLf = (text, change) => {
  const out = change(text.replace(/\r\n/g, '\n'));
  return text.includes('\r\n') ? out.replace(/\r?\n/g, '\r\n') : out;
};

/** Counts checks and prints one line for each: { ok(id, good, detail), end(name) }. */
export function checker() {
  let [passed, total] = [0, 0];
  return { ok: (id, good, detail = '') => {
    total += 1;
    if (good) passed += 1;
    console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${JSON.stringify(detail)}`.slice(0, 1600));
  }, end: (name) => { console.log(`${name} verify summary: ${passed}/${total} PASS`); process.exitCode = passed === total ? 0 : 1; } };
}

/** The template as a git repo and a studio beside it. lane(files, game): what the train's lane check says of these files. */
export function laneKit(temp, { base = {}, saves = true } = {}) {
  const [studio, repo] = [path.join(temp, 'studio'), path.join(temp, 'repo')];
  if (saves) fs.cpSync(path.join(ROOT, 'studio/fixtures/saves'), path.join(studio, 'studio/fixtures/saves'), { recursive: true });
  fs.cpSync(TPL, repo, { recursive: true });
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a],
      { cwd: repo, encoding: 'utf8', windowsHide: true });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr || r.stdout}`);
    return r.stdout.trim();
  };
  const commit = (files) => {
    for (const [f, x] of Object.entries(files)) write(path.join(repo, f), typeof x === 'function' ? onLf(read(path.join(repo, f)), x) : x);
    writeMissingMetas(repo); // as the editor would
    git('add', '-A');
    git('commit', '-qm', 'work');
    return git('rev-parse', 'HEAD');
  };
  git('init', '-q', '-b', 'main');
  const from = commit({ 'README.md': 'a game\n', ...base });
  return (files, game = {}) => {
    write(path.join(studio, 'studio/game.json'), JSON.stringify(game));
    git('checkout', '-q', '-B', 'lane', from);
    const head = commit(files);
    git('checkout', '-q', 'main');
    return validateLane({ repo, target: 'main', head, base: from, paths: Object.keys(files), task: 'T-1', root: studio,
      scratch: path.join(temp, 'scratch') }, { checkOnly: true });
  };
}

const SIM = 'Assets/Sim/Sim.cs';
const REPLAY = 'Assets/Sim/Sim.Replay.cs';
const STEPS = 'Assets/Sim/SimMigrations.cs';
const SAVES = 'Assets/Tests/EditMode/Saves';
const golden = (v) => JSON.parse(read(path.join(ROOT, `studio/fixtures/saves/v${v}.json`)));
const text = (o) => `${JSON.stringify(o, null, 1)}\n`;
const withField = (t) => t.replace('        public int Energy;\n', '        public int Energy;\n        public int Morale;\n');
const toThree = (t) => t.replace('CurrentSchemaVersion = 2', 'CurrentSchemaVersion = 3');
const stepThree = (body) => (t) => t.replace('env => { }),\n', `env => { }),\n            new SimMigrationStep(2, 3, env => { ${body} }),\n`);
const three = () => { const s = golden(2); s.SchemaVersion = 3; s.State.Morale = 50; return s; };
const META = 'fileFormatVersion: 2\nguid: ';
const files = { [`${SAVES}/v3.json`]: text(three()), [`${SAVES}/v3.json.meta`]: `${META}${'c'.repeat(32)}\n`,
  [`${SAVES}.meta`]: `${META}${'d'.repeat(32)}\nfolderAsset: yes\n` };

function rules(T, ok) {
  let n = 0;
  const judge = (change = {}) => {
    n += 1;
    const dir = path.join(T, `p${n}`);
    fs.cpSync(path.join(TPL, 'Assets/Sim'), path.join(dir, 'Assets/Sim'), { recursive: true });
    for (const [f, x] of Object.entries(change)) write(path.join(dir, f), typeof x === 'function' ? onLf(read(path.join(dir, f)), x) : x);
    return saveRules(dir, { root: ROOT });
  };
  const refused = (r, re) => r.problems.some((p) => re.test(p));
  const clean = judge();
  ok('V410-01: the shipped goldens v1 and v2 fit the template\'s save classes', !clean.problems.length && !clean.warnings.length, clean);
  const lost = golden(1);
  lost.State.Morale = 7;
  const drop = judge({ [`${SAVES}/v1.json`]: text(lost) });
  const kept = judge({ [`${SAVES}/v1.json`]: text(lost), [STEPS]: (t) => t.replace('env => { }', 'env => { Old.Move(env, "Morale"); }') });
  ok('V410-02: a value of an old save that today\'s classes have no field for is refused, unless a migration step names it',
    refused(drop, /v1\.json: State\.Morale would be lost/) && !kept.problems.length, { drop, kept });
  const early = judge({ [SIM]: withField });
  ok('V410-03: a new field in the state without a new schema version is refused, and what to do is said',
    refused(early, /v2\.json: State\.Morale is a field of today's save.*raise Sim\.CurrentSchemaVersion to 3/) && refused(early, /version 1 has no State\.Morale/), early);
  const right = { [SIM]: withField, [REPLAY]: toThree, [STEPS]: stepThree('env.State.Morale = 50;'), [`${SAVES}/v3.json`]: text(three()) };
  ok('V410-04: the same field with a version, a step that fills it and a golden passes', !judge(right).problems.length, judge(right));
  const noStep = judge({ ...right, [STEPS]: (t) => t });
  const noGolden = judge({ ...right, [`${SAVES}/v3.json`]: text(golden(2)) });
  const absent = judge({ [REPLAY]: toThree });
  ok('V410-05: a missing step, a missing golden and a golden of another version are refused', refused(noStep, /no migration step from schema version 2 to 3/)
    && refused(noGolden, /SchemaVersion is 2, not 3/) && refused(absent, /version 3 has no golden save/), { noStep, noGolden, absent });
  const cut = judge({ [`${SAVES}/v2.json`]: text(golden(2)).slice(0, 900) });
  const odd = golden(2);
  odd.State.Credits = 1.5;
  odd.State.Entities = {};
  const wrong = judge({ [`${SAVES}/v2.json`]: text(odd) });
  ok('V410-06: a cut-off golden and values of the wrong kind are refused, never thrown', refused(cut, /v2\.json: the golden save cannot be read/)
    && refused(wrong, /State\.Credits \(not a int\)/) && refused(wrong, /State\.Entities \(not a list\)/), { cut, wrong });
}

/** The goldens are what the game's own rules make: the web twin of the C# sim, played for seven days, and the C# hash. */
function real(ok) {
  let s = createInitialState(1337);
  for (let t = 1; t <= 70; t += 1) {
    const cost = nextUnitCost(s);
    const buy = cost / (s.tuning.unitIncome - s.tuning.unitUpkeep) < s.resources.energy / 2 && s.resources.credits >= cost + 200;
    s = step(s, buy ? [{ type: 'spawn', kind: 'vehicle', id: `bought-${t}`, x: 0, z: t % 7 }] : []);
  }
  const { State: g, StateHash } = golden(2);
  const same = g.Credits === s.resources.credits && g.Energy === s.resources.energy && g.RngState === s.rngState && g.ActionLog.length === s.actionLog.length
    && g.Entities.map((e) => `${e.Id} ${e.X} ${e.Z}`).join() === s.entities.map((e) => `${e.id} ${e.x} ${e.z}`).join();
  const line = `seed=${g.Seed}|rng=${g.RngState}|tick=${g.Tick}|p=0|w=0|l=0|c=${g.Credits}|e=${g.Energy}`
    + g.Entities.map((e) => `|ent:${e.Id},${e.Kind},${e.X},${e.Y},${e.Z},${e.Speed}`).join('');
  ok('V410-07: the goldens hold the state the sim reaches (seed 1337, day 7), and v2 the hash of Sim.ComputeStateHash',
    same && StateHash === crypto.createHash('sha256').update(line).digest('hex') && JSON.stringify(golden(1).State) === JSON.stringify(g), { same, line });
}

function lanes(T, ok) {
  const lane = laneKit(T);
  const bad = lane({ [SIM]: withField });
  ok('V410-08: the engine train\'s lane check hands back a lane that changes the save without a version, with no setting',
    bad.ok === false && /State\.Morale is a field of today's save/.test(bad.why), bad);
  const good = lane({ [SIM]: withField, [REPLAY]: toThree, [STEPS]: stepThree('env.State.Morale = 50;'), ...files });
  ok('V410-09: the lane that does it right passes', good.ok === true, good);
  const old = laneKit(path.join(T, 'old'), { base: { [SIM]: withField } });
  const other = old({ 'Assets/Game/Note.cs': '// a note\n' });
  ok('V410-10: a problem that was there before the lane does not block it', other.ok === true, other);
}

function structure(ok) {
  const cs = (f) => read(path.join(TPL, 'Assets', f));
  const seen = classesOf(cs('Sim/Sim.cs')).get('SimState');
  ok('V410-11-structure: SaveMigrationTests.cs migrates each version, compares every field and reads cut-off saves (text only: not compiled)',
    /for \(int v = 1; v < Sim\.CurrentSchemaVersion; v\+\+\)/.test(cs('Tests/EditMode/SaveMigrationTests.cs')) && seen.get('Entities') === 'List<Entity>');
  const has = fs.existsSync(path.join(TPL, 'Assets/Game/StudioSaveFile.cs'));
  ok('V410-12-structure: the game reads the backup of a damaged save (StudioSaveFile.cs, used by GameDriver.Bridge.cs; text only: not compiled)',
    has && /StudioSaveFile\.Read\(/.test(cs('Game/GameDriver.Bridge.cs')) && /ADamagedSaveFallsBackToTheBackup/.test(cs('Tests/PlayMode/StudioSaveFileTests.cs')),
    'StudioSaveFile.cs is not there');
}

function main() {
  const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v410-'));
  const { ok, end } = checker();
  try { rules(T, ok); real(ok); lanes(T, ok); structure(ok); } catch (err) { ok('V410-99: the script runs to its end', false, err.stack); } finally {
    fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  end('V4-10');
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
