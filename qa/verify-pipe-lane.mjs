#!/usr/bin/env node
/**
 * qa/verify-pipe-lane.mjs — the built-in lane check (harness/pipelines/unity-validation), through runLaneChecks and a real
 * engine train. The made-up repo is the shipped template with one problem older than every lane. No editor is needed.
 *   node qa/verify-pipe-lane.mjs      Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { writeMissingMetas } from '../harness/engines/unity/meta.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pipe-lane-'));
process.env.AGENT_EVENTS_FILE = path.join(T, 'events.jsonl');
const url = (rel) => pathToFileURL(path.join(REPO, rel)).href;
const { runLaneChecks } = await import(url('harness/lane-checks.mjs'));
const { probe } = await import(url('qa/pipeline-probes/unity-validation.mjs'));

let n = 0;
let failed = 0;
const ok = (id, what, pass, detail) => {
  n += 1;
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${what}${pass ? '' : ` -> ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 900)}`}`);
};
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a],
    { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};

const S = path.join(T, 'studio');
write(S, 'studio/game.json', '{}');

/** A repo with the template under `sub`, and lane(name, change) -> the head of a branch made by change(write, dir). */
function repoOf(name, sub = '', prepare = () => {}) {
  const R = path.join(T, name);
  fs.cpSync(path.join(REPO, 'engine', '_unity'), path.join(R, sub), { recursive: true });
  prepare(path.join(R, sub));
  writeMissingMetas(path.join(R, sub));
  git(R, 'init', '-q', '-b', 'main'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'start');
  const lane = (branch, change) => {
    git(R, 'checkout', '-q', '-b', branch, 'main');
    change((rel, text) => write(path.join(R, sub), rel, text), path.join(R, sub));
    writeMissingMetas(path.join(R, sub)); // as an editor does
    git(R, 'add', '-A'); git(R, 'commit', '-qm', branch);
    const head = git(R, 'rev-parse', 'HEAD');
    git(R, 'checkout', '-q', 'main');
    return head;
  };
  return { R, lane };
}
function check({ R }, task, head, { cfg = {}, checkOnly } = {}) {
  const logs = [];
  const r = runLaneChecks({ cfg, repo: R, target: 'main', engine: 'unity' }, { task, branch: task, head },
    { root: S, id: 'x', log: (m) => logs.push(m), ...(checkOnly ? { checkOnly } : {}) });
  const f = path.join(S, '.studio', 'records', 'unity-validation', `${task}.json`);
  return { r, logs, record: fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null };
}
const edit = (dir, rel, from, to) => {
  const text = fs.readFileSync(path.join(dir, rel), 'utf8');
  if (!text.includes(from)) throw new Error(`${rel} has no "${from}"`);
  write(dir, rel, text.replace(from, to));
};

try {
  // An older problem on the target: a script under Assets/Systems that no asmdef owns.
  const E = repoOf('repo', '', (d) => write(d, 'Assets/Systems/Old/Old.cs', 'class Old { }\n'));
  const at = (name, change, o) => check(E, name, E.lane(name, change), o);

  const clean = at('clean', (w) => w('Assets/Sim/Fresh.cs', 'public static class Fresh { }\n'));
  ok('PLANE-01', 'a clean lane passes with no setting and leaves a pass record', clean.r.ok === true && clean.record?.verdict === 'pass', clean);
  ok('PLANE-02', 'a problem older than the lane is a warning, not a refusal',
    clean.logs.some((l) => /warning: older than this lane: .*Assets\/Systems\/Old\/Old\.cs/.test(l)), clean.logs);

  const many = at('many', (w, d) => {
    w('Assets/Systems/Shop/Shop.cs', 'class Shop { }\n');
    w('Assets/Sim/Dirty.cs', 'using UnityEngine;\npublic static class Dirty { }\n');
    edit(d, 'ProjectSettings/ProjectSettings.asset', 'm_ActiveColorSpace: 1', 'm_ActiveColorSpace: 0');
    w('Assets/Data/Broken.asset', 'not yaml\n');
  });
  const why = many.r.why || '';
  ok('PLANE-03', 'every problem of a lane is reported in one pass: ownership, purity, colour space and the YAML lint',
    many.r.ok === false && /Shop\.cs/.test(why) && /Dirty\.cs:1 uses/.test(why) && /color space is Gamma/.test(why) && /Broken\.asset.*%YAML/.test(why), why);
  ok('PLANE-04', 'the refusal names no older problem and leaves a fail record with both stages',
    !/Old\.cs/.test(why) && many.record?.verdict === 'fail' && many.record.failures.map((f) => f.stage).join() === 'static,text-assets', many);

  const touched = at('touched', (w) => w('Assets/Systems/Old/Old.cs', 'class Old { int x; }\n'));
  ok('PLANE-05', 'an older problem blocks a lane that changes its file', touched.r.ok === false && /Old\.cs/.test(touched.r.why), touched);
  const deleted = at('deleted', (w, d) => fs.rmSync(path.join(d, 'Assets/Sim/Sim.asmdef')));
  ok('PLANE-06', 'a lane that deletes an asmdef is refused for the scripts it leaves unowned, though it changed none of them',
    deleted.r.ok === false && /unowned C# file.*Assets\/Sim\/Sim\.cs/.test(deleted.r.why), deleted);
  const version = at('version', (w, d) => fs.rmSync(path.join(d, 'ProjectSettings/ProjectVersion.txt')));
  ok('PLANE-07', 'deleting ProjectVersion.txt does not turn the check off', version.r.ok === false && /ProjectVersion\.txt is missing/.test(version.r.why), version);

  const docs = at('docs', (w) => w('README2.md', 'x\n'));
  ok('PLANE-08', 'a lane that touches no project file is skipped with the reason, without a record',
    docs.r.ok === true && docs.r.skipped === true && /changes no file of a Unity project/.test(docs.r.why) && !docs.record, docs);
  const hand = at('hand', (w) => w('Assets/Systems/Hand/Hand.cs', 'class Hand { }\n'), { checkOnly: true });
  ok('PLANE-09', 'a check by hand refuses the same and leaves no record', hand.r.ok === false && !hand.record, hand);

  const plain = path.join(T, 'plain');
  write(plain, 'Game/base.txt', 'x\n');
  git(plain, 'init', '-q', '-b', 'main'); git(plain, 'add', '-A'); git(plain, 'commit', '-qm', 'start');
  git(plain, 'checkout', '-q', '-b', 'lane'); write(plain, 'Assets/a.txt', 'x\n'); git(plain, 'add', '-A'); git(plain, 'commit', '-qm', 'lane');
  const other = check({ R: plain }, 'plain', git(plain, 'rev-parse', 'HEAD'));
  ok('PLANE-10', 'a repo with no ProjectVersion.txt is skipped with the reason', other.r.skipped === true && /no ProjectSettings\/ProjectVersion\.txt/.test(other.r.why), other);
  const lost = check(E, 'lost', '0'.repeat(40));
  ok('PLANE-11', 'a check that could not run defers the lane and blames nobody', Boolean(lost.r.error) && lost.r.ok === undefined, lost);

  const N = repoOf('nested', 'port/game');
  const inside = check(N, 'inside', N.lane('inside', (w) => w('Assets/Systems/In/In.cs', 'class In { }\n')));
  ok('PLANE-12', 'a project in a subfolder of the repo is checked', inside.r.ok === false && /Assets\/Systems\/In\/In\.cs/.test(inside.r.why), inside);

  // Fast Enter Play Mode is on in the template: a static nobody resets survives into the next Play.
  const LEAK = 'public static class Leak\n{\n  static int count;\n  public static void Hit() { count++; }\n}\n';
  const leak = at('leak', (w) => w('Assets/Game/Leak.cs', LEAK));
  const F = repoOf('old-leak', '', (d) => write(d, 'Assets/Game/Leak.cs', LEAK));
  const older = check(F, 'older', F.lane('older', (w) => w('Assets/Sim/Ok.cs', 'public static class Ok { }\n')));
  ok('PLANE-17', 'a static that is never reset refuses the lane that adds it, and is a warning for a lane that did not touch it',
    leak.r.ok === false && /Assets\/Game\/Leak\.cs:3: static Leak\.count is never reset/.test(leak.r.why) && older.r.ok === true
      && older.logs.some((l) => /older than this lane: Assets\/Game\/Leak\.cs/.test(l)), { leak, older });
  write(S, 'studio/game.json', JSON.stringify({ engines: { unity: { trim: { enterPlayModeFast: false } } } }));
  const back = at('rollback', (w) => w('Assets/Game/Leak.cs', LEAK));
  write(S, 'studio/game.json', '{}');
  ok('PLANE-18', 'with the rollback key set the statics block nobody, and the log says the lane\'s settings are still on',
    back.r.ok === true && back.logs.some((l) => /enterPlayModeFast is false/.test(l)), back);

  const mark = path.join(T, 'ran.txt');
  const script = path.join(T, 'own.mjs');
  fs.writeFileSync(script, `import fs from 'node:fs'; fs.appendFileSync(${JSON.stringify(mark)}, 'x');\n`);
  const cfg = { laneChecks: [{ name: 'own', run: `node "${script.split(path.sep).join('/')}"` }] };
  const both = at('both', (w) => w('Assets/Sim/Both.cs', 'public static class Both { }\n'), { cfg });
  ok('PLANE-13', 'the engine\'s own lane checks still run after the built-in ones', both.r.ok === true && fs.existsSync(mark), both);
  const left = fs.readdirSync(path.join(S, '.studio', 'tmp')).filter((x) => x.startsWith('lane-text-'));
  ok('PLANE-14', 'nothing is left in the scratch folder or the repo', !left.length && git(E.R, 'status', '--porcelain') === ''
    && git(E.R, 'worktree', 'list').split('\n').length === 1, left);

  const p = await probe({ root: REPO });
  ok('PLANE-15', 'a real train hands the bad lane back before its land run and records it', p.bad.ok, p.bad.detail);
  ok('PLANE-16', 'a real train lands the good lane and records it', p.good.ok, p.good.detail);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`PIPE-LANE verify summary: ${n - failed}/${n} PASS`);
process.exitCode = failed ? 1 : 0;
