#!/usr/bin/env node
/**
 * qa/verify-e2e-canary.mjs — one task walked from kickoff to landed through the studio's own commands, and what each of
 * the seven pipelines of studio/pipelines.json left on the way. The other suites each prove a module; this one proves the
 * wiring between them. A game of each kind (2d, 2.5d, 3d) is made in a temp studio with intake, the Bible interview and
 * new-game; its engine project then gets its own repository, as an owner does; an agent session (a script: no model) does
 * the work; the engine train lands it with a stand-in land script and a stand-in player. No editor, dotnet or network.
 * The start gate is quiet when it lets a session in: its two pipelines are seen refusing the same start first, once each.
 *   node qa/verify-e2e-canary.mjs [--root <checkout>] [--kind 2d|2.5d|3d] [--keep] [--steps]     --root: another checkout
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from '../harness/helpers.mjs';
import { png } from './pipeline-probes/asset.mjs';
import { tone } from './pipeline-probes/audio.mjs';
import { ROUND } from './pipeline-probes/config-kickoff.mjs';
import { putPlayer, until } from './pipeline-probes/visual-qa.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURES = path.join(HERE, 'qa', 'fixtures', 'e2e-canary');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : ''; };
const ROOT = arg('--root') ? path.resolve(arg('--root')) : HERE;
const KINDS = ['2d', '2.5d', '3d'].filter((k) => !arg('--kind') || k === arg('--kind'));
/** The kind whose game lands in two phases: its build, its last tests and its tour come after the landing. */
const TWO_PHASE = '2.5d';
/** The order one task meets them in. */
const WALK = ['config-kickoff', 'lane-hardware', 'audio', 'asset', 'unity-validation', 'train-verify', 'visual-qa'];
const RED = 'Game.Tests.Wear.Rain';
const STEP_MS = 10 * 60000;

const results = [];
function check(id, what, good, seen = '') {
  results.push(Boolean(good));
  const said = typeof seen === 'string' ? seen : JSON.stringify(seen);
  console.log(good ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(said).replace(/\s+/g, ' ').slice(0, 1400)}`);
}

// ---------- the studio ----------

const COPIED = ['harness', 'scripts', '.claude', 'studio', 'cartridges', 'engine', 'package.json', 'AGENTS.md', 'AGENTS.lite.md'];
/** What a run on any machine needs: figures for its memory, and nothing started that outlives the walk. No gate is off. */
const SETTINGS = { STUDIO_MACHINE_SCAN: 'off', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_RAM_FLOOR_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }),
  STUDIO_HEAVY_POLL_MS: '100', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_TRAIN_DETACH: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off' };
const IDENT = { GIT_AUTHOR_NAME: 'canary', GIT_AUTHOR_EMAIL: 'canary@example.invalid', GIT_COMMITTER_NAME: 'canary', GIT_COMMITTER_EMAIL: 'canary@example.invalid' };
const fwd = (p) => p.split(path.sep).join('/');
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
const write = (f, data) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); };
const guid = (n) => String(n).padStart(32, '0');

/** The machine's own variables: no studio switch, agent name, model setting, key or token of whoever runs this. */
function machineEnv() {
  const runners = /^(STUDIO_|AGENT_|AI_AGENT|HUB_|CLAUDE|CODEX|CURSOR|AIDER|GEMINI|ANTHROPIC|OPENAI|npm_|NODE_OPTIONS)|(_KEY|_TOKEN|_SECRET)$/i;
  return Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !runners.test(k)));
}

/** A temp studio with the code of ROOT and no game yet: { dir, repo, gate, builds, node, git, records, events, at, end }. */
async function studioOf(kind) {
  const top = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'e2e-canary-')));
  const [dir, repo, gate, builds] = ['studio', 'game', 'gate', 'builds'].map((n) => path.join(top, n));
  const at = (...rel) => path.join(dir, ...rel);
  const noTests = (f) => !/[\\/](selftest[^\\/]*|verify-[^\\/]*|fixtures|golden)$/.test(f);
  for (const rel of COPIED) if (fs.existsSync(path.join(ROOT, rel))) fs.cpSync(path.join(ROOT, rel), at(rel), { recursive: true });
  fs.cpSync(path.join(ROOT, 'qa'), at('qa'), { recursive: true, filter: noTests });
  fs.cpSync(FIXTURES, at('.studio', 'canary'), { recursive: true });
  // The compiled code of the harness is kept between the walk's many small processes: they start in half the time.
  const env = { ...machineEnv(), ...IDENT, ...SETTINGS, AGENT_EVENTS_FILE: at('.studio', 'events.jsonl'), NODE_COMPILE_CACHE: path.join(top, 'cache') };
  const steps = [];
  const run = (cwd, cmd, args, more = {}) => new Promise((done) => {
    const t0 = Date.now();
    const step = { step: args.join(' ').slice(0, 90), code: null, s: 0, text: '' };
    steps.push(step);
    const child = spawn(cmd, args, { cwd, windowsHide: true, timeout: STEP_MS, stdio: ['ignore', 'pipe', 'pipe'], env: { ...env, ...more } });
    for (const out of [child.stdout, child.stderr]) out.setEncoding('utf8').on('data', (d) => { step.text += d; });
    const end = (code, why = '') => done(Object.assign(step, { code, s: Math.round((Date.now() - t0) / 100) / 10, text: step.text + why }));
    child.on('error', (err) => end(null, err.message));
    child.on('close', (code, signal) => end(code, signal ? `ended by ${signal}` : ''));
  });
  const git = async (cwd, ...args) => {
    const r = await run(cwd, 'git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args]);
    if (r.code !== 0) throw new Error(`git ${args[0]}: ${r.text.slice(-600)}`);
    return r.text.trim();
  };
  const s = { kind, top, dir, repo, gate, builds, env, steps, at, run, git, node: (args, more) => run(dir, process.execPath, args, more) };
  s.records = (domain) => {
    const from = at('.studio', 'records', domain);
    return (fs.existsSync(from) ? fs.readdirSync(from) : []).filter((n) => n.endsWith('.json')).map((n) => readJson(path.join(from, n)));
  };
  s.record = (domain, key) => s.records(domain).find((r) => r.key === key) || null;
  s.events = () => fs.readFileSync(env.AGENT_EVENTS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  s.end = () => fs.rmSync(top, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  fs.rmSync(at('studio', 'game.json'), { force: true });
  write(at('.gitignore'), 'node_modules\n.studio/\n.lanes/\n');
  await git(dir, 'init', '-q', '-b', 'main');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-qm', 'a new studio');
  return s;
}

// ---------- the walk ----------

/** Runs a command that has to work; its last words when it does not. */
async function must(s, args, more) {
  const r = await s.node(args, more);
  if (r.code !== 0) throw new Error(`${args.slice(0, 3).join(' ')} ended ${r.code}: ${r.text.slice(-900)}`);
  return r.text;
}

/** What an editor does the first time it opens the project: every folder and file under Assets gets its .meta. */
function firstImport(dir, seed = { n: 1 }) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, e.name);
    if (!e.name.endsWith('.meta') && !e.name.startsWith('.') && !fs.existsSync(`${file}.meta`)) {
      seed.n += 1;
      fs.writeFileSync(`${file}.meta`, `fileFormatVersion: 2\nguid: ${guid(`ca11${seed.n}`)}\n${e.isDirectory() ? 'folderAsset: yes\n' : ''}`);
    }
    if (e.isDirectory()) firstImport(file, seed);
  }
}

/** Kickoff: intake, the interview with the kind's dimension, the new game, a person's signature. */
async function kickoff(s) {
  await must(s, ['harness/intake.mjs', '--answers', 'studio/templates/intake-example.json']);
  write(s.at('.studio', 'round.json'), JSON.stringify({ ...ROUND, techProfile: { ...ROUND.techProfile, dimension: s.kind } }));
  await must(s, ['harness/bible.mjs', 'interview', '--answers', '.studio/round.json', '--by', 'Robin']);
  await must(s, ['scripts/new-game.mjs', 'canary']);
  await must(s, ['harness/bible.mjs', 'interview', '--sign', '--by', 'Robin']);
}

/** The owner's part: the engine project in a repository of its own, a land script, a rules command, a quarantined test. */
async function ownRepo(s) {
  fs.renameSync(s.at('engine', 'canary'), s.repo);
  firstImport(path.join(s.repo, 'Assets'));
  await s.git(s.repo, 'init', '-q', '-b', 'game/main');
  await s.git(s.repo, 'add', '-A');
  await s.git(s.repo, 'commit', '-qm', 'the scaffold, opened once');
  await s.git(s.repo, 'checkout', '-q', '-b', 'desk');
  await s.git(s.repo, 'worktree', 'add', '-q', s.gate, 'game/main');
  putPlayer(ROOT, path.join(s.builds, 'gate-1'));
  const script = (name) => `node "${fwd(s.at('.studio', 'canary', name))}"`;
  const game = readJson(s.at('studio', 'game.json'));
  const now = new Date().toISOString();
  Object.assign(game.engines.unity, { land: `${script('land.mjs')} "${fwd(s.gate)}" {branch}`, target: 'game/main', cwd: fwd(s.repo),
    gateWorktree: fwd(s.gate), timeoutMin: 5, builds: { dir: fwd(s.builds) }, rules: { test: script('rules.mjs'), inputs: [], timeoutMin: 2 },
    quarantine: [{ test: RED, by: 'Robin', why: 'red now and then', task: null, at: now, until: '2099-01-01T00:00:00.000Z' }] });
  if (s.kind === TWO_PHASE) game.engines.unity.twoPhase = { ...game.engines.unity.twoPhase, on: true };
  game.disk = { hardFloorGb: 0.1 };
  write(s.at('studio', 'game.json'), JSON.stringify(game, null, 2));
  await s.git(s.dir, 'add', '-A');
  await s.git(s.dir, 'commit', '-qm', 'the new game');
}

async function addTask(s, title) {
  const text = await must(s, ['harness/task.mjs', 'add', title, '--role', 'builder', '--track', 'engine:unity', '--lane', 'Assets/Systems/Garden',
    '--phase', '1', '--serves', 'pillar:Calm']);
  return (text.match(/"id":\s*"(T-\d+)"/) || [])[1];
}

/** A session on the task: the launcher's own start command; the agent it starts is the fixture. */
async function session(s, task, agent, work) {
  const file = s.at('.studio', 'canary', `${task}.json`);
  write(file, JSON.stringify(work));
  const command = `"${fwd(process.execPath)}" "${fwd(s.at('.studio', 'canary', 'session.mjs'))}" {agent} {task} "{mainRoot}" "${fwd(file)}"`;
  const r = await s.node(['harness/agent.mjs', 'start', '--attach', '--by-hand', '--role', 'builder', '--agent', agent, '--tool', 'custom', '--model', 'stand-in',
    '--task', task], { STUDIO_AGENT_CMD: command });
  return { ...r, log: readJson(`${file}.log.json`) || [] };
}

/** The same start with two things wrong, a setting nobody can mean and a disk floor no disk meets: each pipeline has to say so. */
async function refusedStart(s, task) {
  const file = s.at('studio', 'game.json');
  const good = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(good), dimension: '4d', disk: { hardFloorGb: 9000000 } }));
  const r = await session(s, task, 'canary-1', { engine: {}, studio: {} });
  fs.writeFileSync(file, good);
  return r;
}

const meta = (n) => `fileFormatVersion: 2\nguid: ${guid(n)}\n`;
const b64 = (buffer) => ({ base64: buffer.toString('base64') });
const CAN = 'namespace Game.Garden\n{\n    public static class WateringCan\n    {\n        public static int Fill(int litres) { return litres > 5 ? 5 : litres; }\n    }\n}\n';
const MATERIAL = '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!21 &2100000\nMaterial:\n  m_Name: can\n';
/** The task: a rule and a material in the game's repository, the picture and the sound they come from in the studio's. */
const WORK = { engine: { 'Assets/Systems/Garden/WateringCan.cs': CAN, 'Assets/Systems/Garden/WateringCan.cs.meta': meta('beef1'),
  'Assets/Systems/Garden/can.mat': MATERIAL, 'Assets/Systems/Garden/can.mat.meta': meta('beef2') },
studio: { 'assets/garden/can.png': b64(png(128, 64)), 'assets/garden/fill.wav': b64(tone(0.1)) } };

/** One train by hand; what its command printed as JSON. The machine scan is on: a player is only started where RAM is read. */
async function train(s) {
  const r = await s.node(['harness/task.mjs', 'train', '--unity'], { STUDIO_MACHINE_SCAN: '' });
  const json = r.text.match(/^\{\r?\n[\s\S]*?^\}/m);
  return { ...r, said: json ? JSON.parse(json[0]) : null };
}

/** The landing's detached child draws the tour: its record, once the child has ended. */
async function tour(s) {
  const running = s.at('.studio', 'engine', 'unity-after-land', 'running.json');
  await until(() => s.records('visual-qa').length, 30000);
  await until(() => !fs.existsSync(running), 60000);
  return s.records('visual-qa')[0] || null;
}

// ---------- what the walk left ----------

const stagesOf = (r) => (r?.stages || []).map((x) => `${x.id}:${x.status}`).join(' ');
const ran = (r, ...ids) => ids.every((id) => r?.stages?.some((x) => x.id === id && x.status === 'pass'));
const failedAt = (r, stage, code) => r?.verdict === 'fail' && r.failures.some((f) => f.stage === stage && f.why.includes(code));
/** Each skip of a record names its reason. */
const saysWhy = (r) => (r?.stages || []).filter((x) => x.status === 'skip').every((x) => x.why && x.why !== 'does not apply');

function checkStart(s, id, task, refused, started) {
  const [kick, room] = [s.record('config-kickoff', task), s.record('lane-hardware', `session-${task}`)];
  const events = s.events();
  const start = events.find((e) => e.type === 'agent.session.start' && e.task === task);
  const told = (domain) => events.some((e) => e.type === `pipeline.${domain}` && e.task === task);
  check(id('config-kickoff'), 'a session start with a setting that means nothing is refused by the kickoff pipeline, and starts once it is right',
    refused.code !== 0 && failedAt(kick, 'schema', 'config_invalid') && told('config-kickoff') && started.code === 0 && start,
    { refused: refused.text.slice(-300), record: kick?.failures || 'no record', started: started.text.slice(-300) });
  check(id('lane-hardware'), 'the same start under a disk floor no disk meets is refused by the admission pipeline, and starts once it is right',
    refused.code !== 0 && failedAt(room, 'disk', 'disk_below_hard_floor') && told('lane-hardware') && started.code === 0 && start,
    { refused: refused.text.slice(-300), record: room?.failures || 'no record', started: started.text.slice(-300) });
  return { kick, room, start };
}

function checkDone(s, id, task, log) {
  const [sound, art] = [s.record('audio', task), s.record('asset', task)];
  const last = log.at(-1);
  check(id('audio'), 'task done measured the sound of the studio\'s half', sound?.verdict === 'pass' && ran(sound, 'select', 'gate') && saysWhy(sound)
    && JSON.stringify(sound).includes('assets/garden/fill.wav'), { record: stagesOf(sound) || 'no record', last });
  check(id('asset'), 'task done took the picture through intake, class budgets, gate and evidence', art?.verdict === 'pass'
    && ran(art, 'select', 'intake', 'class-budgets', 'gate', 'evidence') && saysWhy(art), { record: stagesOf(art) || 'no record', last });
  return { sound, art };
}

function checkTrain(s, id, task, r) {
  const lane = s.record('unity-validation', task);
  const judged = s.records('train-verify').filter((x) => x.key.startsWith(String(r.said?.unityTrain)));
  check(id('unity-validation'), 'the engine train checked the lane\'s commit: project rules, C# syntax, statics, text assets, groups, art catalog, packages',
    lane?.verdict === 'pass' && lane.by !== 'harness' && saysWhy(lane)
    && ran(lane, 'static', 'csharp', 'play-statics', 'text-assets', 'system-lanes', 'groups', 'art-catalog', 'packages'),
    { record: stagesOf(lane) || 'no record', failures: lane?.failures });
  check(id('train-verify'), 'the red of a quarantined test went to the train\'s judge, which let the lane through',
    r.said?.landed?.includes(task) && judged.some((x) => x.verdict === 'pass' && ran(x, 'names', 'quarantine') && JSON.stringify(x).includes(RED)),
    { records: s.records('train-verify').map((x) => `${x.key} ${x.verdict} ${stagesOf(x)}`), landed: r.said?.landed, train: r.text.slice(-500) });
  return { lane, judged: judged[0] };
}

async function checkLanded(s, id, task, r) {
  const landed = await s.run(s.repo, 'git', ['show', 'game/main:Assets/Systems/Garden/WateringCan.cs']);
  const closed = s.events().some((e) => e.type === 'task.done' && e.task === task);
  check(id('landed'), 'the train landed the lane on the game\'s branch and closed the task', r.said?.landed?.includes(task)
    && landed.text.replace(/\r\n/g, '\n') === CAN && closed, { closed, said: r.said, text: r.text.slice(-600) });
}

async function checkVisual(s, id, task) {
  const seen = await tour(s);
  check(id('visual-qa'), 'the landing\'s own child toured the landed build: plan, tour, player smoke and rubric',
    seen?.verdict === 'pass' && ran(seen, 'tour', 'smoke', 'rubric') && saysWhy(seen),
    { record: stagesOf(seen) || 'no record', failures: seen?.failures, task });
  return seen;
}

/** The walk of one kind: every check of it, or one that says where it stopped. */
async function walk(kind) {
  const s = await studioOf(kind);
  const id = (name) => `E2E-${kind}-${name}`;
  try {
    await kickoff(s);
    await ownRepo(s);
    const game = readJson(s.at('studio', 'game.json'));
    const constant = fs.readFileSync(path.join(s.repo, 'Assets', 'Game', 'LookDev', 'StudioDimension.cs'), 'utf8');
    check(id('scaffold'), 'the kickoff made a game of this kind: its setting and its project say so', (game.dimension || '3d') === kind
      && constant.includes(`Value = "${kind}";`), { setting: game.dimension, constant: constant.match(/Value = .*/)?.[0] });
    const task = await addTask(s, 'Garden: the watering can fills from the rain barrel');
    const refused = await refusedStart(s, task);
    const started = await session(s, task, 'canary-1', WORK);
    const begin = checkStart(s, id, task, refused, started);
    const done = checkDone(s, id, task, started.log);
    const media = kind === '3d' ? await mediaLane(s) : null;
    const first = await train(s);
    if (media) checkMedia(s, media, first);
    const lane = checkTrain(s, id, task, first);
    await checkLanded(s, id, task, first);
    if (kind === TWO_PHASE) checkPostLand(s, id, await train(s));
    const pictures = await checkVisual(s, id, task);
    const order = [begin.kick, begin.room, done.sound, done.art, lane.lane, lane.judged, pictures].map((r) => Date.parse(r?.at));
    check(id('order'), `one task met the seven in this order: ${WALK.join(', ')}`, order.every((t, i) => t >= (order[i - 1] || 0))
      && Date.parse(begin.start?.ts) >= order[1] && Date.parse(begin.start?.ts) <= order[2], WALK.map((d, i) => `${d} ${order[i]}`));
  } catch (err) {
    check(id('walk'), 'the walk went to its end', false, `${err.stack} | ${s.steps.at(-1)?.step}`);
  } finally {
    if (process.argv.includes('--keep')) console.error(`[e2e-canary] kept ${s.top}`);
    else s.end();
  }
  if (process.argv.includes('--steps')) for (const x of s.steps.filter((y) => y.s >= 5)) console.error(`  ${kind}: ${x.s} s  ${x.code}  ${x.step}`);
}

/** Two phases: the landing waits for its check, which the next train runs; its one red is the quarantined test. */
function checkPostLand(s, id, r) {
  const judged = s.records('train-verify').find((x) => x.key.endsWith('-post-land-tip'));
  const verified = s.events().find((e) => e.type === 'task.train.unity.post_land' && / verified after landing /.test(e.msg));
  check(id('post-land'), 'the next train checked the landing and its judge cleared the quarantined red', r.code === 0 && judged?.verdict === 'pass'
    && JSON.stringify(judged).includes(RED) && verified, { exit: r.code, record: stagesOf(judged) || 'no record', verified: Boolean(verified), text: r.text.slice(0, 700) });
}

/**
 * Art and sound that a lane puts straight into the game's repository: the studio's half never sees them, so the train's
 * lane check is the last stop before they land. This lane, in the same train as the first, brings a picture nobody
 * stamped and a sound that is clipped.
 */
const LOUD = 'Assets/Audio/barrel.wav';
const LOOSE = 'Assets/Art/Props/barrel/barrel.png';
async function mediaLane(s) {
  const task = await addTask(s, 'Garden: a picture and a sound for the rain barrel');
  const engine = { [LOUD]: b64(tone(4)), [`${LOUD}.meta`]: meta('beef3'), [LOOSE]: b64(png(64, 64)), [`${LOOSE}.meta`]: meta('beef4'),
    'Assets/Art.meta': meta('beef5'), 'Assets/Art/Props.meta': meta('beef6'), 'Assets/Art/Props/barrel.meta': meta('beef7') };
  return { task, started: await session(s, task, 'canary-2', { engine, studio: {} }) };
}

function checkMedia(s, { task, started }, r) {
  // Refused at task done or handed back by the train: either is before it lands.
  const refused = started.log.at(-1)?.code ? started.log.at(-1).text : '';
  const why = `${r.said?.dropped?.find((d) => d.task === task)?.why || ''}${refused}`;
  const seen = { session: started.code, queued: started.log.at(-1)?.text.slice(-200), landed: r.said?.landed, why,
    records: ['asset', 'audio', 'unity-validation'].map((d) => `${d}: ${stagesOf(s.record(d, task)) || 'no record'}`) };
  check('E2E-lane-asset', 'a picture a lane puts in the game\'s repository with no ledger entry is handed back before it lands', why.includes(LOOSE), seen);
  check('E2E-lane-audio', 'a clipped sound a lane puts in the game\'s repository is handed back before it lands', why.includes(LOUD), seen);
}

const rows = readJson(path.join(ROOT, 'studio', 'pipelines.json')).domains.map((d) => d.id);
check('E2E-domains', 'the walk covers every domain of studio/pipelines.json', [...rows].sort().join() === [...WALK].sort().join(), { rows, walk: WALK });
const from = Date.now();
// Two at a time: nearly all of a walk is one small process after another.
const queue = [...KINDS].reverse();
const worker = async () => { for (let kind = queue.shift(); kind; kind = queue.shift()) await walk(kind); };
await Promise.all([worker(), worker()]);
console.error(`[e2e-canary] ${Math.round((Date.now() - from) / 1000)} s`);
const passed = results.filter(Boolean).length;
console.log(`E2E-CANARY verify summary: ${passed}/${results.length} PASS`);
process.exitCode = passed === results.length ? 0 : 1;
