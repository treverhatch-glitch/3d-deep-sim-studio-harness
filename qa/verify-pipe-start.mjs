#!/usr/bin/env node
/**
 * qa/verify-pipe-start.mjs — the two pipelines every session start passes: the kickoff guard (config-kickoff) and the
 * machine admission (lane-hardware), and the interview that writes and signs the version 2 Bible.
 * EF-E* run the real commands and the real startGate in a temp studio made from the Unity starter with
 * kickoff.requireSignedV2 true; EF-F* measure with stand-in disks and STUDIO_TEST_LIVE_MEM, and take a real heavy lock.
 * Run: node qa/verify-pipe-start.mjs [--root <checkout>]   (another checkout: to see the checks fail on older code)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ROUND, kickoffStudio } from './pipeline-probes/config-kickoff.mjs';

const at = process.argv.indexOf('--root');
const REPO = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pipe-start-'));
const GB = 1024 ** 3;
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const disk = (freeGb) => () => ({ bavail: (freeGb * GB) / 4096, blocks: (500 * GB) / 4096, bsize: 4096 });
const mem = (freeGb) => ({ STUDIO_TEST_LIVE_MEM: freeGb === null ? 'fail' : JSON.stringify({ freeGb }) });
const results = [];
/** fn returns [ok, what was seen]. */
async function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e?.stack || e}`]; }
  results.push(Boolean(ok));
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(0, 1600)}`}`);
}
const says = (g, re) => !g.allow && g.reasons.some((r) => re.test(r));
const starter = { ...JSON.parse(fs.readFileSync(path.join(REPO, 'studio', 'templates', 'game.unity-starter.json'), 'utf8')), kickoff: { requireSignedV2: true } };

const s = kickoffStudio(REPO, starter);
const CALM = { STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0' };
const interview = (args, env = {}) => s.bible(['interview', ...args], { ...CALM, ...env });
const bibleText = () => { const f = s.file('studio/bible/bible.json'); return fs.existsSync(f) ? fs.readFileSync(f, 'utf8') : ''; };
let build = '';
const asked = interview([]);

await check('EF-E1', 'a new game from the starter: the preparation intake queues starts with no signed Bible, a build task does not and its denial names the command', async () => {
  const intake = s.node(['harness/intake.mjs', '--answers', 'studio/templates/intake-example.json'], CALM);
  build = s.build();
  const prep = s.events().filter((e) => e.type === 'task.added' && e.meta?.preproduction === true)
    .map((e) => ({ task: e.task, role: (String(e.msg).match(/\(([^)]*)\):/) || [])[1] })).filter((t) => t.role !== 'human');
  const [held, ...ready] = s.gate([{ role: 'builder', task: build }, ...prep]);
  return [intake.code === 0 && prep.some((t) => t.role === 'art') && prep.some((t) => t.role === 'rnd') && ready.every((g) => g.allow)
    && says(held, /^bible_unsigned_or_incomplete: .*bible -- interview/), { held, prep, ready }];
});

await check('EF-E2', 'the interview refuses a round with an unweighed major decision, an unknown item, a missing name or a broken file, and writes nothing', async () => {
  const before = bibleText();
  const { majorDecisions: _m, ...unweighed } = ROUND;
  fs.writeFileSync(s.file('.studio/broken.json'), '{ "checklist": ');
  const runs = [
    [['--answers', s.round('a', unweighed), '--by', 'Robin'], /checklist\.visual is a major decision/],
    [['--answers', s.round('b', { ...ROUND, majorDecisions: [{ item: 'visual', decision: 'URP', alternatives: [{ option: 'HDRP', tradeoff: '' }] }] }), '--by', 'Robin'], /non-empty tradeoff/],
    [['--answers', s.round('c', { checklist: { mood: 'x' } }), '--by', 'Robin'], /checklist\.mood is not an item/],
    [['--answers', s.round('d', ROUND)], /say who gave the answers/],
    [['--answers', '.studio/broken.json', '--by', 'Robin'], /can't be read/],
    [['--answers', s.round('e', ROUND), '--sign', '--by', 'Robin'], /two steps/],
  ].map(([args, re]) => { const r = interview(args); return { ok: r.code === 1 && re.test(r.text), text: r.text.slice(-300) }; });
  return [runs.every((r) => r.ok) && bibleText() === before && !fs.existsSync(s.file('studio/bible/interview-log.json')), runs];
});

await check('EF-E3', 'answers in two rounds become a version 2 bible.json, logged round by round; the open Bible cannot be signed and holds the build task', async () => {
  const { constraints, ...most } = ROUND.checklist;
  const one = interview(['--answers', s.round('r1', { ...ROUND, checklist: most }), '--by', 'Robin']);
  const early = interview(['--sign', '--by', 'Robin']);
  const [open] = s.gate([{ role: 'builder', task: build }]);
  const two = interview(['--answers', s.round('r2', { checklist: { constraints } }), '--by', 'Robin']);
  const [unsigned] = s.gate([{ role: 'builder', task: build }]);
  const b = JSON.parse(bibleText());
  const log = JSON.parse(fs.readFileSync(s.file('studio/bible/interview-log.json'), 'utf8'));
  return [one.code === 0 && early.code === 1 && /constraints/.test(early.text) && says(open, /constraints/) && two.code === 0 && says(unsigned, /signed by a person/)
    && b.version === 2 && !b.signed && b.answers.title === 'Moss Garden' && log.rounds.length === 2 && log.rounds[0].majorDecisions.length === 3,
  { one, early, open, two, unsigned, log: log.rounds.length }];
});

await check('EF-E4', 'only a person signs: an agent name, or an agent shell without the person\'s words, is refused; then the signed studio starts the build task', async () => {
  const agent = interview(['--sign', '--by', 'builder']);
  const relay = interview(['--sign', '--by', 'Robin'], { STUDIO_LOCK_OWNER: 'worker-a' });
  const still = JSON.parse(bibleText()).signed;
  const signed = interview(['--sign', '--by', 'Robin', '--quote', 'yes, sign the garden plan', '--source', 'chat 10:42'], { STUDIO_LOCK_OWNER: 'worker-a' });
  const b = JSON.parse(bibleText());
  const status = interview(['--status']);
  const [go] = s.gate([{ role: 'builder', task: build }]);
  return [agent.code === 1 && relay.code === 1 && /own words/.test(relay.text) && !still && signed.code === 0 && b.signedBy === 'Robin' && /worker-a.*chat 10:42/.test(b.signed.via)
    && status.code === 0 && go.allow, { agent, relay, still, signed, via: b.signed, go }];
});

await check('EF-E5', 'the style lock is asked after the Bible: an art task named by its id waits for it, and an unknown id says it was judged by its role alone', async () => {
  const r = s.node(['harness/task.mjs', 'add', 'Model the watering can', '--role', 'art', '--prototype'], CALM);
  const art = (r.text.match(/"id":\s*"(T-\d+)"/) || [])[1];
  const [byId, unknown] = s.gate([{ role: 'art', task: art }, { role: 'art', task: 'T-999' }]);
  return [says(byId, /^style_lock_missing/) && !/no task\.added/.test(byId.reasons.join()) && says(unknown, /T-999 has no task\.added event here: judged by the role "art"/),
    { byId, unknown }];
});

await check('EF-E6', 'a changed design after signing holds build work until a person signs again', async () => {
  const change = interview(['--answers', s.round('r3', { techProfile: { targetFps: 30 } }), '--by', 'Robin']);
  const [held] = s.gate([{ role: 'builder', task: build }]);
  const again = interview(['--sign', '--by', 'Robin']);
  const [go] = s.gate([{ role: 'builder', task: build }]);
  return [change.code === 0 && says(held, /signed by a person/) && again.code === 0 && go.allow, { change, held, again, go }];
});

await check('EF-E7', 'a refusal writes one record and one event however often it is asked; an allow writes neither; a dry run writes neither', async () => {
  const count = () => s.events().filter((e) => e.type === 'pipeline.config-kickoff' && e.task === 'T-998').length;
  const ask = { role: 'art', task: 'T-998' };
  s.gate([{ ...ask, caller: 'dry-run' }]);
  const dry = [count(), s.record('config-kickoff', 'T-998')];
  s.gate([ask, ask]);
  s.gate([ask]);
  const n = s.records().length;
  const [go] = s.gate([{ role: 'builder', task: build }]);
  const e = s.events().filter((x) => x.type === 'pipeline.config-kickoff').pop();
  return [dry[0] === 0 && !dry[1] && count() === 1 && s.record('config-kickoff', 'T-998')?.verdict === 'fail' && go.allow && s.records().length === n && e.status === 'blocked',
    { dry, events: count(), records: s.records(), go }];
});

await check('EF-E8', 'a wrong setting in game.json holds build work by name, lets preparation start, and is read again only when the file changes', async () => {
  const { kickoffGuard, configProblems } = await imp('harness/pipelines/config-kickoff/core.mjs');
  const root = path.join(TMP, 'config');
  const set = (o) => { fs.mkdirSync(path.join(root, 'studio'), { recursive: true }); fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(o)); };
  const ask = (more = {}) => kickoffGuard({ root, role: 'builder', emit: () => {}, ...more });
  let reads = 0;
  const { registryReportSync } = await imp('harness/config-registry.mjs');
  const deps = { registryReport: (o) => { reads += 1; return registryReportSync(o); } };
  set({ budget: { pacingMode: 'loose' }, hardware: { maxConcurrentSubagents: 0 } });
  const bad = [ask({ deps }), ask({ deps })];
  const prep = ask({ deps, task: { id: 'T-1', preproduction: true } });
  const afterBad = reads;
  set({ budget: { pacingMode: 'advisory' } });
  const good = [ask({ deps }), ask({ deps })];
  const broken = { registryReport: () => ({ error: 'timed out', problems: [] }) };
  set({ budget: {} });
  const failed = [ask({ deps: broken }), configProblems(root, broken).cached];
  return [bad.every((g) => !g.ok && g.stage === 'schema' && /pacingMode/.test(g.why) && /maxConcurrentSubagents/.test(g.why)) && prep.ok && afterBad === 1
    && good.every((g) => g.ok) && reads === 2 && !failed[0].ok && /config_unreadable: timed out/.test(failed[0].why) && !failed[1], { bad, prep, afterBad, good, reads, failed }];
});

await check('EF-E9', 'a studio with no version 2 Bible and no opt-in is not held (version 1, or none)', async () => {
  const legacy = kickoffStudio(REPO, {});
  try {
    const none = legacy.gate([{ role: 'builder', task: 'T-1' }]);
    legacy.json('studio/bible/bible.json', { version: 1 });
    const v1 = legacy.gate([{ role: 'builder', task: 'T-1' }, { role: 'art', task: 'T-2' }]);
    return [[...none, ...v1].every((g) => g.allow) && !legacy.records().length, { none, v1 }];
  } finally { legacy.end(); }
});
s.end();

const scan = (physical, totalGb, vramGb) => ({ at: new Date().toISOString(), cores: { physical, logical: physical * 2 }, ram: { totalGb, freeGb: 1 },
  gpus: vramGb ? [{ name: 'card', vramGb }] : [] });

await check('EF-E10', 'the hardware profile has the four frozen keys on 16, 32 and 64 GB; an unknown machine is the smallest; the owner\'s figure wins; the interview shows it', async () => {
  const { hardwareProfile, ENVELOPE_KEYS, interviewStep } = await imp('harness/hardware-profile.mjs').then(async (m) => ({ ...m, ...(await imp('harness/config-schemas/hardware.mjs')) }));
  const root = path.join(TMP, 'hw');
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  const of = (machine) => hardwareProfile({ root, env: {}, machine });
  const env = [of(scan(6, 15.8, 6)), of(scan(8, 31.8, 12)), of(scan(16, 64, 24)), of(null)].map((p) => p.derivedEnvelope);
  const keys = ['maxDotnetWorkers', 'maxParallelUnityGates', 'maxConcurrentSubagents', 'recommendedQualityPreset'];
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify({ hardware: { recommendedQualityPreset: 'pixel-crisp', maxParallelUnityGates: 1 } }));
  const own = of(scan(8, 31.8, 12));
  const notes = interviewStep.notes({ root, env: {}, machine: scan(8, 31.8, 12) }).join('\n');
  return [env.every((e) => JSON.stringify(Object.keys(e)) === JSON.stringify(keys)) && JSON.stringify(ENVELOPE_KEYS) === JSON.stringify(keys)
    && JSON.stringify(env.map((e) => Object.values(e))) === JSON.stringify([[3, 1, 1, 'high'], [6, 2, 4, 'best-graphics'], [14, 2, 8, 'best-graphics'], [1, 1, 1, 'standard']])
    && own.derivedEnvelope.maxParallelUnityGates === 1 && own.set.length === 2 && /pixel-crisp/.test(notes) && asked.code === 0 && /suggested quality preset: /.test(asked.text), { env, own, notes, asked }];
});

const lane = await imp('harness/pipelines/lane-hardware/core.mjs').catch((e) => ({ admissionDecision: () => { throw e; } }));
/** A studio folder for admission questions; its events are kept in `said`. */
function rig(name, game = {}) {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(game));
  const said = [];
  const ask = (o) => lane.admissionDecision({ root, emit: (e) => said.push(e), ...o });
  const records = () => { const d = path.join(root, '.studio', 'records', 'lane-hardware'); return fs.existsSync(d) ? fs.readdirSync(d).sort() : []; };
  return { root, said, ask, records };
}

await check('EF-F1', 'a session: disk, then RAM, read at every call; short or unreadable refuses with its reason; one record and one event per refusal', async () => {
  const r = rig('session');
  const at50 = { kind: 'session', key: 'builder', statfs: disk(50) };
  const seq = [16, 2.1, 2.3, 16].map((g) => r.ask({ ...at50, env: mem(g) }));
  const quietBefore = [r.said.length, r.records().length];
  const blindRam = r.ask({ ...at50, env: mem(null) });
  const low = r.ask({ ...at50, env: mem(2), statfs: disk(9.5) });
  const blindDisk = r.ask({ ...at50, env: mem(16), statfs: () => { throw new Error('EIO'); } });
  return [seq.map((x) => x.ok).join() === 'true,false,false,true' && seq[1].reason === 'low_ram' && quietBefore.join() === '1,1' && blindRam.reason === 'unknown_ram'
    && low.reason === 'disk_below_hard_floor' && low.stage === 'disk' && low.freeDiskGb === 9.5 && blindDisk.reason === 'unknown_disk' && /EIO/.test(blindDisk.why)
    && r.said.length === 4 && r.said.every((e) => e.type === 'pipeline.lane-hardware' && e.status === 'blocked'), { seq, quietBefore, blindRam, low, blindDisk, said: r.said.length }];
});

await check('EF-F2', 'the start gate and the supervisor\'s cap ask the same decision: a low commit headroom, a full disk and a stage with no room hold a new session', async () => {
  const { startGate, gatedTool } = await imp('harness/start-gate.mjs');
  const r = rig('gate');
  const deps = { autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [], exhaustedUntil: () => null, spendBreaker: () => null, queuedRefusal: () => null,
    readBudget: () => ({ order: ['claude', 'codex'] }), registryReport: null };
  const ask = (more, d = {}) => startGate({ role: 'builder', tool: 'claude', root: r.root, env: mem(16), deps: { ...deps, statfs: disk(50), launchGuard: () => null, ...d }, ...more });
  const reserve = ask({}, { launchGuard: () => ({ ok: false, why: 'no new agent beside the play stage', reason: 'low_ram' }) });
  const commit = r.ask({ kind: 'session', key: 'cap', env: mem(16), statfs: disk(50), headroom: { commitHeadroomGb: 5 }, deps: { launchGuard: null } });
  const n = r.records().length;
  const never = () => { throw new Error('measured'); };
  const tool = gatedTool('claude', { rows: [], env: {}, deps: { ...deps, statfs: never } });
  return [ask({}).allow && says(ask({}, { statfs: disk(3) }), /disk_below_hard_floor/) && says(reserve, /beside the play stage/) && commit.reason === 'low_commit'
    && tool === 'claude' && r.records().length === n, { reserve, commit, tool }];
});

await check('EF-F3', 'a heavy job: a full disk or no RAM figure refuses before the budget is asked, the budget for new copies never does; waiting for room in the budget (a slot, RAM) is no refusal and is not recorded', async () => {
  const r = rig('heavy');
  const claim = { kind: 'heavy', ramGb: 4, cpuThreads: 1 };
  const state = { known: true, freeRamGb: 20, usableRamGb: 28, cpuCap: 12, cpuUsed: 0, cores: 8 };
  const ask = (more = {}) => r.ask({ kind: 'heavy', key: 'job', env: mem(20), statfs: disk(50), claim, state, room: { slots: 1, holders: [] }, ...more });
  const fits = ask();
  const alone = ask({ claim: { ...claim, ramGb: 40 } });
  const turn = ask({ room: { slots: 1, holders: [{ claim }] } });
  const short = ask({ state: { ...state, freeRamGb: 1, ramHolders: 1 } });
  const silent = [r.said.length, r.records().length];
  const full = ask({ statfs: disk(2) });
  const copyBudget = ask({ env: { ...mem(20), STUDIO_DISK_MIN_FREE_GB: '999999' } });
  const scan20 = ask({ env: mem(null) });
  const blind = ask({ env: mem(null), state: { known: false } });
  return [fits.ok && fits.area === null && alone.ok && alone.alone && /runs alone/.test(alone.line) && !turn.ok && turn.area === 'slots' && silent.join() === '0,0'
    && short.area === 'ram' && /waiting for RAM/.test(short.line) && full.area === 'disk' && copyBudget.ok && scan20.ok && blind.area === 'ram' && blind.reason === 'unknown_ram' && r.said.length === 2,
  { fits, alone, turn, silent, short, full, copyBudget, scan20, blind }];
});

await check('EF-F4', 'a second engine gate: 10 GB of RAM and the disk floor plus 25 GB a copy, both read now beside a kept profile; a one-gate machine has none', async () => {
  const r = rig('second', { disk: { minFreeGb: 10 } });
  const two = { secondGateHardware: () => ({ ok: true, gates: 2, reason: '', why: '' }) };
  const ask = (ram, gb, more = {}) => r.ask({ kind: 'second-gate', env: mem(ram), statfs: disk(gb), newWorktrees: 1, deps: two, ...more });
  const got = [ask(18, 36), ask(18, 15), ask(4.4, 36), ask(18, 36), ask(18, 44, { measuredLibraryGb: 25 }), ask(null, 36), ask(18, 12, { newWorktrees: 0 })];
  const own = ask(18, 200, { deps: {}, env: { ...mem(18), STUDIO_TEST_MACHINE: JSON.stringify(scan(4, 15.8, 6)) } });
  const big = ask(18, 200, { deps: {}, env: { ...mem(18), STUDIO_TEST_MACHINE: JSON.stringify(scan(8, 31.8, 12)) } });
  const want = ['', 'DISK_BELOW_SECOND_GATE_FLOOR', 'RAM_BELOW_SECOND_GATE_FLOOR', '', 'DISK_BELOW_SECOND_GATE_FLOOR', 'unknown_ram', ''];
  return [JSON.stringify(got.map((x) => x.reason)) === JSON.stringify(want) && own.reason === 'HARDWARE_ONE_GATE' && big.ok, { got: got.map((x) => [x.reason, x.why]), own, big }];
});

await check('EF-X', 'the row\'s own probes hold: a real start gate and a real heavy lock refuse the bad input, record it, and let the good one in', async () => {
  const { probe } = await import('./pipeline-probes/lane-hardware.mjs');
  const r = await probe({ root: REPO });
  return [r.bad.ok && r.good.ok, r];
});

fs.rmSync(TMP, { recursive: true, force: true });
const passed = results.filter(Boolean).length;
console.log(`\nPIPE-START verify summary: ${passed}/${results.length} PASS`);
process.exitCode = passed === results.length ? 0 : 1;
