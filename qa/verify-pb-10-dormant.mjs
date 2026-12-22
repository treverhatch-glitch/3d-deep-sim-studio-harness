#!/usr/bin/env node
/**
 * qa/verify-pb-10-dormant.mjs — every landing that changed a picture leaves tour pictures or the name of what was missing,
 * linked in the landing post, with no builds folder set; a lane gets before and after pictures; and the features doctor
 * says of everything built whether it is in effect here and what one change turns it on. Real trains, players (a stand-in
 * program) and git repositories in temp folders.
 *   node qa/verify-pb-10-dormant.mjs [--root <checkout>]     Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { landOne, landStudio, putPlayer } from './pipeline-probes/visual-qa.mjs';

const arg = process.argv.indexOf('--root');
const ROOT = arg > 0 ? path.resolve(process.argv[arg + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pb10-'));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.STUDIO_TEST_LIVE_MEM = JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 });
const imp = (rel, root = ROOT) => import(pathToFileURL(path.join(root, 'harness', rel)).href);
let n = 0;
let passed = 0;
function ok(id, what, pass, detail) {
  n += 1;
  if (pass) passed += 1;
  console.log(pass ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof detail === 'string' ? detail : JSON.stringify(detail)).slice(0, 1600)}`);
}
const put = (root, rel, v) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), typeof v === 'string' ? v : JSON.stringify(v, null, 1));
  return path.join(root, rel);
};
const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const pngs = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.png')).sort() : []);
const isPng = (f) => fs.readFileSync(f).subarray(1, 4).toString() === 'PNG';
const notices = (dir) => { const f = path.join(dir, '.studio', 'comm', 'notices.jsonl'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)) : []; };

/** The studio's land script, which also says where its player is, as a real one does (gates.build.output). */
const LAND_WITH_BUILD = (exe) => `import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
const [gate, lane] = process.argv.slice(2);
const r = spawnSync('git', ['merge', '--no-ff', '-m', 'land', 'refs/heads/' + lane], { cwd: gate, encoding: 'utf8', windowsHide: true });
const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: gate, encoding: 'utf8', windowsHide: true }).stdout.trim();
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ commit: head, gates: { build: { status: 'pass', output: ${JSON.stringify(exe)} } } }));
console.log(r.status === 0 ? 'landed ' + lane : 'conflict');
process.exit(r.status === 0 ? 0 : 1);
`;

// ---------- a landing's pictures ----------

async function landings() {
  const [a, b, c] = [landStudio(ROOT, { engine: { builds: undefined } }), landStudio(ROOT, { engine: { builds: undefined } }),
    landStudio(ROOT, { files: { 'Docs/readme.txt': 'words\n' }, engine: { builds: undefined } })];
  try {
    a.s.write('land.mjs', LAND_WITH_BUILD(putPlayer(ROOT, path.join(a.builds, 'any-name'))));
    const one = await landOne(a);
    const id = one.train?.id;
    const dir = path.join(a.s.dir, '.studio', 'builds', `${id}-unity`, 'unity-run');
    const shots = pngs(dir);
    ok('PB10-SHOTS', 'a real train lands a material in a studio that names no builds folder: the tour pictures of that build are in .studio/builds/<train>-unity/unity-run', one.train?.landed?.join() === 'T-901'
      && shots.length === 6 && shots.every((f) => isPng(path.join(dir, f))) && read(path.join(dir, 'shots.json'))?.files?.length === 6 && one.record?.stages.find((s) => s.id === 'shots')?.status === 'pass', { one, shots });
    const { landingText, pendingLandings } = await imp('landing-post.mjs');
    const post = async (l, train, text = null) => {
      const ev = { ts: new Date().toISOString(), type: 'task.train.unity.landed', id: 'e1', meta: { train, lanes: ['T-901'] } };
      const [p] = pendingLandings([ev], [], { root: l.s.dir });
      return text || landingText(p, { events: [ev], root: l.s.dir, deps: { titles: {}, progress: () => null, switches: async () => '' } });
    };
    const words = await post(a, id);
    ok('PB10-LINK', 'the landing post links that folder, and so does the notice sent when the pictures are ready', words.includes(`.studio/builds/${id}-unity/unity-run`) && /6 picture/.test(words)
      && notices(a.s.dir).some((x) => x.text.includes(`.studio/builds/${id}-unity/unity-run`) && x.text.includes('T-901')), { words, notices: notices(a.s.dir) });
    const two = await landOne(b);
    const failed = read(path.join(b.s.dir, '.studio', 'builds', `${two.train?.id}-unity`, 'unity-run', 'shots.json'));
    const why = await post(b, two.train?.id);
    ok('PB10-NAMED', 'with no build at all the landing has a named failure: in shots.json, the post, the notice and the alert', failed?.failure?.code === 'NO_BUILD' && /No tour shots .*NO_BUILD: no build/.test(why)
      && notices(b.s.dir).some((x) => /NO_BUILD/.test(x.text)) && /tour: no build/.test(two.alerts.join()) && two.verdict === 'fail', { failed, why, alerts: two.alerts });
    const three = c.s.node(['drive-train.mjs'], c.env);
    ok('PB10-PLAIN', 'a landing that changed no picture asks for none', /"landed":\["T-901"\]/.test(three.text) && !fs.existsSync(path.join(c.s.dir, '.studio', 'builds')), three.text.slice(-500));
  } finally { for (const l of [a, b, c]) l.end(); }
}

/** One run of the pipeline in this process, on a studio of its own. */
let made = 0;
async function visual(l, { how = {}, graphics = ['Assets/Look/hull.mat'], train = 'tr-1', root = null, own = null } = {}) {
  const at = root || path.join(TMP, `s${made += 1}`);
  if (!root) {
    put(at, 'studio/game.json', { engines: { unity: { builds: { dir: path.join(at, 'builds') } } } });
    put(at, 'studio/world/visual-presets.json', fs.readFileSync(path.join(ROOT, 'studio', 'world', 'visual-presets.json'), 'utf8'));
    putPlayer(ROOT, path.join(at, 'builds', 'gate-1'), how);
  }
  if (own) own(at);
  const { runVisual } = await imp('pipelines/visual-qa/core.mjs');
  const request = { adapter: 'unity', project: '', repo: l.repo, to: l.head, verdict: 'green', lanes: [{ task: 'T-1' }], graphics, sound: [] };
  const r = await runVisual(request, { root: at, engine: 'unity', train, out: path.join(at, 'out', train), deps: { alert: () => {}, tasks: { addTask: () => ({ id: 'T-9' }) } } });
  return { at, r, stage: r.stages.find((s) => s.id === 'shots'), dir: path.join(at, '.studio', 'builds', `${train}-unity`, 'unity-run') };
}

async function stage(l) {
  const crash = await visual(l, { how: { exit: 3 } });
  const code = read(path.join(crash.dir, 'shots.json'))?.failure?.code;
  ok('PB10-CRASH', 'a player that crashes is named for what it did, and the red is said once', /^[A-Z_]+$/.test(code || '') && !['NO_BUILD', 'NO_TOUR'].includes(code) && crash.stage?.status === 'pass'
    && crash.r.failures.filter((f) => /tour|shots/.test(f.stage)).length === 1, { code, failures: crash.r.failures });
  const dark = await visual(l, { how: { frames: 'black' } });
  ok('PB10-RED-SHOTS', 'pictures that are judged red are kept all the same: a person can look', !dark.r.ok && pngs(dark.dir).length === 6, dark.r.failures);
  let last = null;
  for (let i = 1; i <= 7; i += 1) last = await visual(l, { train: `tr-${i}`, root: last?.at || dark.at, own: i === 1 ? (at) => put(at, '.studio/builds/tr-1-unity/Game.exe', 'a build kept here') : null });
  const kept = fs.readdirSync(path.join(last.at, '.studio', 'builds')).filter((d) => fs.existsSync(path.join(last.at, '.studio', 'builds', d, 'unity-run'))).sort();
  ok('PB10-KEEP', 'the newest five landings\' pictures stay, older ones go, and a build beside them is never touched', kept.join() === [3, 4, 5, 6, 7].map((i) => `tr-${i}-unity`).join()
    && fs.existsSync(path.join(last.at, '.studio', 'builds', 'tr-1-unity', 'Game.exe')), kept);
  const { shotsLine } = await imp('pipelines/visual-qa/auto-shots.mjs').catch(() => ({ shotsLine: () => 'no module' }));
  const at = path.join(TMP, 'soon');
  put(at, '.studio/engine/unity-after-land/pending.json', { train: 'tr-8', visual: { graphics: ['a.mat'] } });
  ok('PB10-SOON', 'while the pictures are being taken the post says where they will be; a landing with none to take says nothing',
    /tr-8: being taken; they go to \.studio\/builds\/tr-8-unity\/unity-run/.test(shotsLine({ root: at, engine: 'unity', train: 'tr-8' })) && shotsLine({ root: at, engine: 'unity', train: 'tr-0' }) === '', shotsLine({ root: at, engine: 'unity', train: 'tr-8' }));
}

/** A landing whose build was put off: the post-land run says where its player is, and the tour uses it. */
async function putOff(l) {
  const at = path.join(TMP, 'put-off');
  put(at, 'studio/game.json', { engines: { unity: {} } });
  put(at, 'studio/world/visual-presets.json', fs.readFileSync(path.join(ROOT, 'studio', 'world', 'visual-presets.json'), 'utf8'));
  const exe = putPlayer(ROOT, path.join(at, 'far', 'away'));
  const { runPost } = await imp('two-phase-post.mjs');
  const land = async () => ({ status: 'pass', report: { gates: { build: { status: 'pass', output: exe } }, postLand: { build: 'pass' } }, tail: '[post-land] green\n' });
  const r = await runPost({ root: at, engine: 'unity', repo: l.repo, target: 'port/main', commit: l.head, label: 'tip', deferred: ['build'], env: process.env, deps: { land }, refPrefix: 'studio-', id: 'pl-1', log: () => {} });
  const v = await visual(l, { root: at, train: 'pl-1' });
  ok('PB10-PUT-OFF', 'the build of a post-land run is the one the tour uses, with no builds folder set', v.r.stages.find((s) => s.id === 'tour')?.status === 'pass' && pngs(v.dir).length === 6, { r, failures: v.r.failures });
}

// ---------- a lane's own pictures ----------

async function lane() {
  const l = landStudio(ROOT);
  try {
    const S = l.s.dir;
    const dir = path.join(S, '.lanes', 'engine', 'T-901');
    fs.mkdirSync(path.dirname(dir), { recursive: true });
    l.git('worktree', 'add', '-q', dir, 'feat/a');
    fs.appendFileSync(path.join(l.repo, '.git', 'info', 'exclude'), 'Logs/\nBuild/\n');
    l.s.json('.studio/engine/tasks.json', { 'T-901': { engine: 'unity', track: 'engine:unity', branch: 'feat/a' } });
    putPlayer(ROOT, path.join(l.builds, 'gate-1'));
    const report = path.join(S, '.studio', 'gates', 'unity-visual-capture.json');
    l.s.json('.studio/gates/unity-visual-capture.json', { commit: 'a landing\'s own' });
    const capture = (...a) => l.s.node(['harness/engine.mjs', 'capture', '--lane', 'T-901', ...a], l.env);
    const mine = putPlayer(ROOT, path.join(TMP, 'mine'));
    const r = capture('--exe', mine);
    const at = path.join(dir, 'Logs', 'captures', 'T-901');
    ok('PB10-LANE', 'npm run engine -- capture --lane T-x puts before (the target\'s build) and after (the lane\'s) pictures in the lane', r.code === 0 && pngs(path.join(at, 'before')).length === 6
      && pngs(path.join(at, 'after')).length === 6 && r.text.includes('Logs/captures/T-901'), r.text.slice(-900));
    ok('PB10-LANE-CLEAN', 'the lane stays clean, and the landing\'s own capture report is as it was', l.git('-C', dir, 'status', '--porcelain') === '' && /a landing's own/.test(fs.readFileSync(report, 'utf8')), l.git('-C', dir, 'status', '--porcelain'));
    const none = l.s.node(['harness/engine.mjs', 'capture', '--lane', 'T-901'], { ...l.env, STUDIO_UNITY: path.join(TMP, 'no-such-editor') });
    ok('PB10-LANE-NAMED', 'with no player of the lane and no editor to build one, the missing side is named and the exit code says so', none.code === 1 && /after: none, NO_BUILD: /.test(none.text) && /before: 6 picture/.test(none.text), none.text.slice(-900));
    putPlayer(ROOT, path.join(dir, 'Build', 'Windows'));
    const later = capture();
    ok('PB10-LANE-BUILT', 'a player the lane built after its last change is used as it is', later.code === 0 && pngs(path.join(at, 'after')).length === 6, later.text.slice(-900));
  } finally { l.end(); }
}

// ---------- the doctor ----------

async function features() {
  const D = await imp('dormant-doctor.mjs');
  const F = await imp('features-doctor.mjs');
  const { contractLine, parseEcho } = await imp('land-contract.mjs');
  const at = path.join(TMP, 'doctor');
  const hint = 'STUDIO_LAND_KNOWN_RED';
  const land = put(at, 'land.mjs', `// reads process.env.${hint} and does nothing with it\n`);
  put(at, 'studio/game.json', { engines: { unity: { land: `node ${land.replaceAll('\\', '/')} {branch}` } } });
  const log = (names) => put(at, '.studio/train/runs/tr-1.out.log', `the target alone: 2 red\n${contractLine(names)}\n`);
  const scan = async () => D.dormantScan({ root: at, engine: 'unity', ...(await F.featuresScan({ root: at, engine: 'unity' })), wiring: false });
  const row = (d, id) => d.rows.find((r) => r.id === id);
  log(['STUDIO_DEV_SPEED']);
  const deaf = await scan();
  log([hint]);
  const heard = await scan();
  ok('PB10-HINT', 'a feature whose hint the land script does not honour shows NOT IN EFFECT whatever an old log line says, with the change that turns it on; honoured, it is in effect',
    row(deaf, 'known red on target')?.status === 'NOT_IN_EFFECT' && row(deaf, 'known red on target').turnOn.includes(hint) && row(deaf, hint)?.status === 'NOT_IN_EFFECT'
    && row(heard, 'known red on target')?.status === 'IN_EFFECT' && row(heard, hint)?.status === 'IN_EFFECT' && /NOT IN EFFECT/.test(D.dormantText(deaf)) && Boolean(parseEcho(contractLine([hint]))), { deaf: row(deaf, 'known red on target'), heard: row(heard, 'known red on target') });
  const { loadFragments } = await imp('config-registry.mjs');
  const rows = (cfg, fragments) => Object.fromEntries(D.settingRows({ fragments, cfg }).map((r) => [r.id, r]));
  const fr = await loadFragments();
  const [off, set] = [rows({ visual: { postLand: false }, assetCatalog: { strict: true }, outputs: { playPartMin: 999 } }, fr), rows({ assetCatalog: { strict: true } }, fr)];
  ok('PB10-SETTING', 'a switch this studio turned off, a wrong value and one a new game starts with but this one lacks are each named with their change', off.visual.status === 'NOT_IN_EFFECT' && /visual\.postLand/.test(off.visual.turnOn)
    && off.outputs.status === 'NOT_IN_EFFECT' && set.visual.status === 'IN_EFFECT' && set['asset-catalog'].status === 'IN_EFFECT' && rows({}, fr)['asset-catalog'].turnOn.includes('assetCatalog.strict: true'), { off: off.visual, set: set['asset-catalog'] });
  put(at, 'studio/game.json', '{ broken');
  const broken = await D.dormantScan({ root: at, engine: null, scan: { rows: [] }, wiring: false });
  ok('PB10-UNKNOWN', 'what cannot be read is UNKNOWN and counted, never guessed', broken.unknown === 1 && /Unknown: 1/.test(D.dormantText(broken)), broken);
}

/** The pipelines: this checkout, and a copy with one stage cut off, one file nobody names and one recorded run. */
async function wiring() {
  const D = await imp('dormant-doctor.mjs');
  const cut = path.join(TMP, 'cut');
  for (const d of ['harness', 'scripts', '.claude/hooks']) if (fs.existsSync(path.join(ROOT, d))) fs.cpSync(path.join(ROOT, d), path.join(cut, d), { recursive: true });
  for (const f of ['studio/pipelines.json', 'studio/gates.json']) put(cut, f, fs.readFileSync(path.join(ROOT, f), 'utf8'));
  const core = path.join(cut, 'harness', 'pipelines', 'visual-qa', 'core.mjs');
  fs.writeFileSync(core, fs.readFileSync(core, 'utf8').replace(/^.*id: 'perf'.*\r?\n/m, ''));
  put(cut, 'harness/pipelines/visual-qa/forgotten.mjs', 'export const forgotten = 1;\n');
  put(cut, '.studio/records/visual-qa/tr-1.json', { key: 'tr-1', stages: [{ id: 'tour', status: 'pass' }, { id: 'smoke', status: 'skip', why: 'no player of this engine' }] });
  const rows = Object.fromEntries((await D.pipelineRows({ root: cut, codeRoot: cut })).map((r) => [r.id, r]));
  ok('PB10-STAGE', 'a stage its pipeline no longer calls and a file no row names are NOT IN EFFECT; a stage that ran is in effect; one that never applied says why', rows['visual-qa/perf']?.status === 'NOT_IN_EFFECT'
    && rows['harness/pipelines/visual-qa/forgotten.mjs']?.status === 'NOT_IN_EFFECT' && rows['visual-qa/tour']?.status === 'IN_EFFECT' && rows['visual-qa/smoke']?.status === 'PARTIAL' && /no player of this engine/.test(rows['visual-qa/smoke'].evidence)
    && rows['asset/gate']?.status === 'PARTIAL', { perf: rows['visual-qa/perf'], smoke: rows['visual-qa/smoke'], asset: rows['asset/gate'] });
  ok('PB10-STAGE-SHOTS', 'the shots stage is in the registry and a landing reaches it', rows['visual-qa/shots']?.status === 'IN_EFFECT', rows['visual-qa/shots']);
}

/** The compiler the pipelines are read with, installed in the temp studio as npm install does it (a junction to this checkout's). */
function installCompiler(dir) {
  const from = path.dirname(createRequire(path.join(ROOT, 'package.json')).resolve('typescript/package.json'));
  fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true });
  fs.symlinkSync(from, path.join(dir, 'node_modules', 'typescript'), 'junction');
}

/** The commands a studio runs, on a studio with an engine. Only its own node_modules count: no NODE_PATH of this machine. */
async function commands() {
  const l = landStudio(ROOT);
  const env = { ...l.env, NODE_PATH: '' };
  const doctor = () => {
    const r = l.s.node(['harness/features-doctor.mjs', 'doctor', '--json'], env);
    try { return { text: r.text, built: JSON.parse(r.text.slice(r.text.indexOf('{'), r.text.lastIndexOf('}') + 1)).built }; } catch { return { text: r.text, built: null }; }
  };
  try {
    const bare = doctor();
    const lost = bare.built?.rows.filter((x) => x.status === 'UNKNOWN') || [];
    ok('PB10-NOT-INSTALLED', 'in a studio whose packages are not installed the pipelines are UNKNOWN, with npm install as the change, and not called in effect', bare.built?.unknown === 1 && lost[0].id === 'pipelines'
      && /typescript/.test(lost[0].evidence) && /npm install/.test(lost[0].turnOn), lost.length ? lost : bare.text.slice(-900));
    installCompiler(l.s.dir);
    const { text, built } = doctor();
    ok('PB10-ZERO', 'npm run features -- doctor on a studio reports 0 unknown, and every row that is not in effect has the change that turns it on', built?.unknown === 0 && built.rows.length > 60
      && built.rows.filter((x) => x.status !== 'IN_EFFECT').every((x) => x.turnOn && x.evidence), built ? { n: built.rows.length, unknown: built.rows.filter((x) => x.status === 'UNKNOWN'), bad: built.rows.filter((x) => x.status !== 'IN_EFFECT' && !x.turnOn) } : text.slice(-900));
    l.s.write('drive-digest.mjs', 'const { buildDigest } = await import(\'./harness/digest.mjs\');\nconst d = await buildDigest({ root: process.cwd() });\nconsole.log(d.text);\nprocess.exit(0);\n');
    const d = l.s.node(['drive-digest.mjs'], env);
    ok('PB10-DAILY', 'the daily digest names what is built and not in effect, with no switch to set', /^Built, not in effect: \d+ \(.*npm run features -- doctor\.$/m.test(d.text), d.text.slice(-1200));
  } finally { l.end(); }
}

const l0 = landStudio(ROOT);
try {
  for (const [name, part] of Object.entries({ landings, stage: () => stage(l0), putOff: () => putOff(l0), lane, features, wiring, commands })) {
    try { await part(); } catch (err) { ok(`PB10-${name.toUpperCase()}-RAN`, `${name} ran to its end`, false, err.stack); }
  }
} finally {
  l0.end();
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
console.log(`PB-10 verify summary: ${passed}/${n} PASS`);
process.exitCode = passed === n ? 0 : 1;
