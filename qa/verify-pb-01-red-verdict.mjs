#!/usr/bin/env node
/**
 * qa/verify-pb-01-red-verdict.mjs — a quarantined test cannot stop a train, start a bisect or revert a lane, in any stage
 * (Edit Mode, Play Mode, graphics, smoke, the land run, the post-land check), and any other failure is still red. The
 * editor, the land command and the tests are stand-ins; the gate, the train and the post-land tick are the real ones.
 *   node qa/verify-pb-01-red-verdict.mjs [--root <checkout>]      Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const arg = process.argv.indexOf('--root');
const REPO = arg > 0 ? path.resolve(process.argv[arg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'pb01-'));
const EVENTS = path.join(T, 'events.jsonl');
process.env.AGENT_EVENTS_FILE = EVENTS;
// The harness files a fix task through its own checkout's task.mjs: never from a test.
process.env.STUDIO_ENGINE_TARGET_RED_TASK = 'off';
const url = (rel) => pathToFileURL(path.join(REPO, rel)).href;
const imp = (rel) => import(url(rel));
const { judgeStage } = await imp('harness/red-verdict.mjs');
const unity = await imp('harness/unity.mjs');
const tp = await imp('harness/two-phase.mjs');
const { plainEnv } = await imp('qa/pipeline-probes/unity-validation.mjs');

let n = 0;
let failed = 0;
const ok = (id, what, pass, detail) => {
  n += 1;
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}: ${what}${pass ? '' : ` -> ${JSON.stringify(detail)?.slice(0, 1200)}`}`);
};
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
  return path.join(dir, rel);
};
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a],
    { cwd, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
  return r.stdout.trim();
};
const Q = 'Game.Tests.Wear.Rain';
const NEW = 'Game.Tests.Fees.Charge';
const quarantine = [{ test: Q, by: 'owner', why: 'flaky', task: null, at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z' }];
const studioOf = (name, more = {}) => {
  const S = path.join(T, name);
  write(S, 'studio/game.json', JSON.stringify({ engines: { unity: { quarantine, ...more } } }));
  return S;
};
const xml = (reds, counted = reds.length) => `<?xml version="1.0"?>
<test-run result="${counted ? 'Failed' : 'Passed'}" total="5" passed="${5 - counted}" failed="${counted}" inconclusive="0" skipped="0">
${reds.map((r) => `<test-case fullname="${r}" name="x" result="Failed"><failure><message><![CDATA[Expected: 1]]></message></failure></test-case>`).join('\n')}
</test-run>`;

// ---------- each editor stage ----------
function stages() {
  const S = studioOf('stage-studio');
  const run = (platform, reds, counted) => unity.judgeRun(platform, write(T, `xml/${platform}-${reds.length}-${counted ?? ''}.xml`, xml(reds, counted)), '', reds.length ? 2 : 0);
  const at = { root: S, engine: 'unity', env: {} };
  const kinds = { edit: (r, c) => run('EditMode', r, c), play: (r, c) => run('PlayMode', r, c), smoke: (r, c) => run('Smoke', r, c),
    graphics: (r, c) => unity.mergeSplitHalves('PlayMode', run('PlayMode', []), run('PlayMode', r, c)) };
  for (const [kind, of] of Object.entries(kinds)) {
    const only = judgeStage(of([Q]), at);
    const mixed = judgeStage(of([Q, NEW]), at);
    ok(`PB01-STAGE-${kind}`, `${kind}: red only on the quarantined test is green; one more failure is red on that test alone`,
      of([Q]).ok === false && only.ok && !only.problems.length && only.results.failed === 0 && !mixed.ok && mixed.results.failures.map((f) => f.name).join() === NEW
        && mixed.problems.every((p) => !p.includes(Q)), { only, mixed });
  }
  const hidden = judgeStage(kinds.play([Q], 2), at);
  ok('PB01-STAGE-hidden', 'a results file that counts a failure it does not name stays red', !hidden.ok, hidden);
  const clean = kinds.edit([]);
  ok('PB01-STAGE-clean', 'a green stage is returned as it is', judgeStage(clean, at) === clean, clean);
}

/** The editor's stand-in: writes the results file it was asked for, red on the names in FAKE_RED. */
const EDITOR = `#!${process.execPath}
import fs from 'node:fs';
const a = process.argv; const out = a[a.indexOf('-testResults') + 1];
const reds = a[a.indexOf('-testPlatform') + 1] === 'PlayMode' ? process.env.FAKE_RED.split(';').filter(Boolean) : [];
const cases = reds.map((r) => '<test-case fullname="' + r + '" result="Failed"><failure><message>m</message></failure></test-case>').join('');
fs.writeFileSync(out, '<test-run result="' + (reds.length ? 'Failed' : 'Passed') + '" total="5" passed="' + (5 - reds.length) + '" failed="' + reds.length + '">' + cases + '</test-run>');
process.exit(reds.length ? 2 : 0);
`;
function editorGate() {
  if (process.platform === 'win32') { console.log('SKIP PB01-GATE: the stand-in editor is a POSIX script'); return; }
  const S = studioOf('gate-studio');
  const project = path.join(T, 'project');
  fs.cpSync(path.join(REPO, 'engine', '_unity'), project, { recursive: true });
  const fake = write(T, 'editor.mjs', EDITOR);
  fs.chmodSync(fake, 0o755);
  process.env.STUDIO_UNITY = fake;
  const env = { ...process.env, STUDIO_UNITY_CODE_ONLY: 'off' };
  const gate = (reds) => { process.env.FAKE_RED = reds.join(';'); return unity.gate(project, { heavy: false, heavyRoot: S, env, log: () => {} }); };
  const only = gate([Q]);
  const mixed = gate([Q, NEW]);
  delete process.env.STUDIO_UNITY;
  ok('PB01-GATE', 'the editor gate is green when Play Mode is red only on the quarantined test, and red on any other', only.ok && !mixed.ok
    && mixed.problems.length === 1 && mixed.problems[0].includes(NEW), { only: only.problems, mixed: mixed.problems });
}

// ---------- the post-land check ----------
async function postLand() {
  const say = (reds, count = reds.length) => `${reds.map((r) => `Failed : ${r}`).join('\n')}\nTest Count: 9, Passed: ${9 - count}, Failed: ${count}\n[post-land] red\n`;
  /** One tick over two unverified lanes; land(env, ref) answers each run. */
  async function tick(name, answer, { task = null, times = 1 } = {}) {
    const S = studioOf(name, { twoPhase: { on: true }, quarantine: [{ ...quarantine[0], task }] });
    write(S, 'studio/NEXT.md', '- [ ] **T-900** [P0] fix the rain test\n');
    const R = path.join(T, `${name}-repo`);
    write(R, 'base.txt', 'base\n');
    git(R, 'init', '-q', '-b', 'main'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'base');
    const from = git(R, 'rev-parse', 'HEAD');
    const lanes = ['T-1', 'T-2'].map((task) => {
      git(R, 'checkout', '-q', '-b', `feat/${task}`); write(R, `${task}.txt`, 'x\n'); git(R, 'add', '-A'); git(R, 'commit', '-qm', task);
      const head = git(R, 'rev-parse', 'HEAD');
      git(R, 'checkout', '-q', 'main'); git(R, 'merge', '-q', '--no-ff', '-m', `land ${task}`, `feat/${task}`);
      return { task, agent: null, branch: `feat/${task}`, head, prefix: git(R, 'rev-parse', 'HEAD') };
    });
    const tip = git(R, 'rev-parse', 'HEAD');
    const at = new Date().toISOString();
    const entries = [{ train: 'tr-1', at, from, to: tip, merge: null, deferred: ['play-rest'], lanes, bisect: true }];
    write(S, '.studio/engine/unity-post-land.json', JSON.stringify({ entries, verify: null, hold: null, pending: null, history: [] }));
    const runs = [];
    const land = async (o) => { runs.push(o.env); return { ms: 1, ...answer(runs.length) }; };
    const cfg = { twoPhase: { on: true, maxUnverified: 1, buildOnRed: false, revert: 'propose' } };
    let r;
    for (let i = 0; i < times; i += 1) r = await tp.twoPhaseTick({ root: S, engine: 'unity', cfg, repo: R, target: 'main', queued: 0, id: 'chk', log: () => {},
      env: { ...process.env }, deps: { land, afterPostVerdict: async () => null } });
    return { r, runs, st: tp.readState(S, 'unity'), moved: git(R, 'rev-parse', 'main') !== tip };
  }
  const only = await tick('post-only', () => ({ status: 'red', text: say([Q]), failures: [Q] }));
  ok('PB01-POST-1', 'a tip red only on the quarantined test is verified in one run: no bisect, no revert, the trains go on', only.r.go === true
    && only.runs.length === 1 && !only.moved && !only.st.entries.length && !only.st.hold && !only.st.pending, only);
  ok('PB01-POST-2', 'the post-land run is told the quarantined names', only.runs[0].STUDIO_QUARANTINE === Q, only.runs[0].STUDIO_QUARANTINE);
  const mixed = await tick('post-mixed', () => ({ status: 'red', text: say([Q, NEW]), failures: [NEW, Q] }));
  const history = JSON.stringify(mixed.st);
  ok('PB01-POST-3', 'a tip red on another test too is still bisected, on that test alone', mixed.runs.length > 1 && history.includes(NEW)
    && !(mixed.st.verify?.results || []).some((x) => x.failures.includes(Q)), { runs: mixed.runs.length, r: mixed.r, st: mixed.st });
  const unsure = await tick('post-unsure', () => ({ status: 'red', text: say([Q], 2), failures: [Q] }));
  ok('PB01-POST-4', 'a run that counted more failures than it named is no answer: asked again, never bisected or reverted', unsure.runs.length === 1
    && !unsure.moved && unsure.st.entries.length === 1 && !unsure.st.hold && !unsure.st.pending, unsure);
  const bare = () => ({ status: 'red', text: '[post-land] red\n', failures: [Q] });
  const fixing = await tick('post-fixing', bare, { task: 'T-900', times: 2 });
  ok('PB01-POST-6', 'no count, and the quarantined test has an open fix task: trains go on, one run per tip, the record stays red and unverified',
    fixing.r.go === true && fixing.runs.length === 1 && !fixing.st.hold && fixing.st.entries.length === 1 && fixing.st.verify.verdict === 'red'
      && fixing.st.verify.quarantined.task === 'T-900', fixing);
  const twice = await tick('post-twice', () => ({ status: 'red', text: say([Q], 2), failures: [Q] }), { task: 'T-900', times: 3 });
  ok('PB01-POST-7', 'a failure the run counted and did not name is asked once more, then held by name, also with a fix task open',
    twice.r.go === false && twice.runs.length === 2 && twice.st.hold?.kind === 'quarantine-unproven' && !twice.moved, twice);
  const hung = await tick('post-hung', () => ({ ...bare(), hung: { test: Q } }), { task: 'T-900', times: 3 });
  ok('PB01-POST-9', 'a run ended early is never taken for a whole list: asked once more, then a named hold',
    hung.runs.length === 2 && hung.st.hold?.kind === 'quarantine-unproven', hung);
  const untasked = await tick('post-untasked', bare, { times: 3 });
  ok('PB01-POST-8', 'no count and no fix task: asked once more, then a named hold, never a silent one',
    untasked.runs.length === 2 && untasked.st.hold?.kind === 'quarantine-unproven', untasked);
  const build = await tick('post-build', () => ({ status: 'red', text: `${say([Q])}`, failures: [Q],
    report: { postLand: { status: 'red', failures: [Q], redStages: ['play', 'build'] } } }));
  ok('PB01-POST-5', 'a red build beside the quarantined test is still red', build.runs.length > 1 || Boolean(build.st.hold), build);
}

// ---------- the land run ----------
const TRAIN = `import fs from 'node:fs';
import { runUnityTrain, readUnityQueue } from ${JSON.stringify(url('harness/unity-train.mjs'))};
const [studio, reds, count] = process.argv.slice(2);
const failures = reds.split(';');
// The target alone is green, so the red is the lane's.
const land = async (o) => (/-target$/.test(String(o.branch || o.branches)) ? { status: 'pass', ok: true, ms: 1 } : { status: 'red', ok: false, why: 'exit 1', ms: 1, failures, tail: 'Test Count: 9, Passed: 1, Failed: ' + count });
const logs = [];
const r = await runUnityTrain({ root: studio, log: (m) => logs.push(String(m)), deps: { land, handBack: () => {} } });
fs.writeFileSync(studio + '/out.json', JSON.stringify({ dropped: r.dropped, landed: r.landed, queue: readUnityQueue(studio).map((e) => e.task), logs: logs.slice(-12) }));
`;
function landRun() {
  const train = (name, reds, count) => {
    const S = path.join(T, name);
    const R = path.join(T, `${name}-repo`);
    write(R, 'base.txt', 'base\n');
    git(R, 'init', '-q', '-b', 'port/main'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'base');
    git(R, 'checkout', '-q', '-b', 'feat/a'); write(R, 'a.txt', 'a\n'); git(R, 'add', '-A'); git(R, 'commit', '-qm', 'a');
    const head = git(R, 'rev-parse', 'HEAD');
    git(R, 'checkout', '-q', 'port/main');
    const cwd = R.split(path.sep).join('/');
    studioOf(name, { land: 'node -e "process.exit(1)" {branch}', target: 'port/main', cwd, gateWorktree: cwd });
    write(S, '.studio/train/unity-queue.json', JSON.stringify([{ task: 'T-1', agent: 'p', branch: 'feat/a', head, at: new Date().toISOString() }]));
    const small = { STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
      STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_ENGINE_TARGET_RED_TASK: 'off' };
    const r = spawnSync(process.execPath, [write(S, 'train.mjs', TRAIN), S, reds.join(';'), String(count)], { cwd: S, env: plainEnv(S, small),
      encoding: 'utf8', windowsHide: true, timeout: 180000 });
    const rec = path.join(S, '.studio', 'records', 'train-verify');
    return { out: fs.existsSync(path.join(S, 'out.json')) ? JSON.parse(fs.readFileSync(path.join(S, 'out.json'), 'utf8')) : { raw: `${r.stdout}${r.stderr}`.slice(-1200) },
      records: fs.existsSync(rec) ? fs.readdirSync(rec).map((f) => JSON.parse(fs.readFileSync(path.join(rec, f), 'utf8')).verdict) : [] };
  };
  const only = train('land-only', [Q], 1);
  ok('PB01-LAND-1', 'a land run red only on the quarantined test blames nobody: the lane stays queued, with no trust setting', !only.out.dropped?.length
    && only.out.queue?.join() === 'T-1' && only.records.includes('pass'), only);
  const mixed = train('land-mixed', [Q, NEW], 2);
  ok('PB01-LAND-2', 'the same run with one more failure hands the lane back', mixed.out.dropped?.[0]?.task === 'T-1' && mixed.records.includes('fail'), mixed);
}

try {
  stages();
  editorGate();
  await postLand();
  landRun();
  const events = fs.readFileSync(EVENTS, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  ok('PB01-EVENT', 'each subtraction is an event quarantine.subtracted with the names and the rule', events.some((e) => e.type === 'quarantine.subtracted'
    && e.meta.quarantined[0].test === Q && e.meta.quarantined[0].rule === 'exact'), events.length);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`PB-01 verify summary: ${n - failed}/${n} PASS`);
process.exitCode = failed ? 1 : 0;
