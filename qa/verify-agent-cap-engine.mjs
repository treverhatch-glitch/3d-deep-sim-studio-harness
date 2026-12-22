#!/usr/bin/env node
/**
 * qa/verify-agent-cap-engine.mjs — which studios the derived number of builders at once binds (harness/hardware-profile.mjs
 * agentCap, agentRoom), at the agent start (lane-hardware admissionDecision) and in the supervisor's room (headroomCap).
 * The machine is a made-up scan; the studios are folders with a studio/game.json.
 *   node qa/verify-agent-cap-engine.mjs      Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-cap-'));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
const url = (rel) => pathToFileURL(path.join(REPO, rel)).href;
const HW = await import(url('harness/hardware-profile.mjs'));
const { admissionDecision } = await import(url('harness/pipelines/lane-hardware/core.mjs'));
const { ENVELOPE_KEYS } = await import(url('harness/config-schemas/hardware.mjs'));

const J = JSON.stringify;
const count = { pass: 0, fail: 0 };
async function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${(typeof seen === 'string' ? seen : J(seen)).slice(0, 1200)}`}`);
}
const put = (root, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  fs.writeFileSync(path.join(root, rel), typeof text === 'string' ? text : J(text));
};
function studio(name, game) {
  const root = path.join(TMP, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  if (game !== undefined) put(root, 'studio/game.json', game);
  return root;
}
const scan = (physical, totalGb) => ({ at: '2026-01-01T00:00:00Z', cores: { physical, logical: physical * 2 }, ram: { totalGb, freeGb: 12 }, gpus: [] });
const small = scan(2, 15.6);
const big = scan(8, 32);
const ENGINE = { engines: { 'my-engine': {} } };
const OWN = { hardware: { maxConcurrentSubagents: 2 } };

const none = studio('none');
const web = studio('web', { game: 'demo' });
const eng = studio('eng', { game: 'demo', ...ENGINE });
const track = studio('track', { game: 'demo' });
put(track, 'engine/demo/engine.json', { engine: 'my-engine' });
const ownWeb = studio('own-web', OWN);
const ownEng = studio('own-eng', { ...OWN, ...ENGINE });
const broken = studio('broken', '{ "game": ');

const cap = (root, machine = small) => HW.agentCap({ root, env: {}, machine });
const room = (root, active, machine = small) => HW.agentRoom({ root, env: {}, role: 'builder', active, machine });

try {
  await check('CAP-01', '16 GB, no engine (no game set, or a web game): no derived ceiling, and the why says so', () => {
    const seen = [cap(none), cap(web)];
    return [seen.every((c) => c.max === null && /no engine is configured/.test(c.why) && /live RAM/.test(c.why) && /hardware\.maxConcurrentSubagents sets/.test(c.why)), seen];
  });
  await check('CAP-02', '16 GB, no engine: a second and a ninth builder have room', () => [room(web, 1) === null && room(web, 8) === null, [room(web, 1), room(web, 8)]]);
  await check('CAP-03', '16 GB with an engine, named in game.json or by a track: 1, and the second builder is refused with the figure', () => {
    const seen = [cap(eng), cap(track), room(eng, 0), room(eng, 1)];
    return [seen[0].max === 1 && seen[1].max === 1 && /^1 for this machine; /.test(seen[0].why) && seen[2].ok && seen[3].reason === 'agent_cap', seen];
  });
  await check('CAP-04', '8 cores and 32 GB with an engine: 4; the fourth starts, the fifth waits', () => {
    const seen = [cap(eng, big), room(eng, 3, big), room(eng, 4, big)];
    return [seen[0].max === 4 && /^4 for this machine; /.test(seen[0].why) && seen[1].ok && seen[2].reason === 'agent_cap', seen];
  });
  await check('CAP-05', 'the owner\'s figure binds with and without an engine, over the derived one, with the scan on or off', () => {
    const off = { env: { STUDIO_MACHINE_SCAN: 'off' } };
    const seen = [cap(ownWeb), cap(ownEng), HW.agentCap({ root: ownWeb, ...off }), HW.agentCap({ root: ownEng, ...off })];
    return [seen.every((c) => c.max === 2 && c.why === 'studio/game.json hardware.maxConcurrentSubagents is 2')
      && [ownWeb, ownEng].every((r) => room(r, 1).ok && room(r, 2).reason === 'agent_cap'), seen];
  });
  await check('CAP-06', 'with the scan off nothing derived binds, as before', () => {
    const seen = [web, eng].map((root) => HW.agentCap({ root, env: { STUDIO_MACHINE_SCAN: 'off' } }));
    return [seen.every((c) => c.max === null && c.why === 'the machine scan is off'), seen];
  });
  await check('CAP-07', 'a game.json that cannot be read does not lift the ceiling', () => [cap(broken).max === 1, cap(broken)]);
  await check('CAP-08', 'the profile keeps its derived figures and its keys, engine or not; the test workers\' ceiling is unchanged', () => {
    const env = [web, eng].map((root) => HW.hardwareProfile({ root, env: {}, machine: small }).derivedEnvelope);
    const dot = [web, eng].map((root) => HW.dotnetCap({ root, env: {}, machine: big }).max);
    return [J(env[0]) === J(env[1]) && J(Object.keys(env[0])) === J(ENVELOPE_KEYS) && env[0].maxConcurrentSubagents === 1 && dot.join() === '6,6', { env, dot }];
  });
  await check('CAP-09', 'the agent start on a 16 GB machine: beside one builder a second starts with no engine and is refused with one', () => {
    const env = { STUDIO_TEST_MACHINE: J(small), STUDIO_TEST_LIVE_MEM: J({ freeGb: 12 }) };
    const statfs = () => ({ bavail: 90 * 262144, blocks: 500 * 262144, bsize: 4096 });
    const ask = (root) => admissionDecision({ kind: 'session', root, env, role: 'builder', key: 'b', activeBuilders: 1, statfs, silent: true });
    const [go, no, own] = [web, eng, ownWeb].map(ask);
    return [go.ok && !no.ok && no.stage === 'agents' && no.reason === 'agent_cap' && own.ok, { go, no, own }];
  });
  await check('CAP-10', 'the supervisor\'s room follows the same rule: its cap stays with no engine, is the derived figure with one, the owner\'s where set', () => {
    const seen = [];
    for (const [name, game] of [['web', null], ['eng', ENGINE], ['own', OWN]]) {
      // The supervisor reads its own checkout, so each case is a copy of the harness with its own studio/game.json.
      const root = path.join(TMP, `copy-${name}`);
      for (const d of ['harness', 'scripts', 'studio']) fs.cpSync(path.join(REPO, d), path.join(root, d), { recursive: true });
      fs.copyFileSync(path.join(REPO, 'package.json'), path.join(root, 'package.json'));
      if (fs.existsSync(path.join(REPO, 'node_modules'))) fs.symlinkSync(fs.realpathSync(path.join(REPO, 'node_modules')), path.join(root, 'node_modules'), 'junction');
      put(root, 'studio/game.json', { disk: { hardFloorGb: 0, minFreeGb: 0 }, ...game });
      const f = path.join(root, 'ask.mjs');
      fs.writeFileSync(f, "const { headroomCap } = await import('./harness/supervisor-extra.mjs');\nconsole.log(JSON.stringify(await headroomCap({ cap: 5, why: '' })));\n");
      const env = { ...process.env, STUDIO_MACHINE_SCAN: '', STUDIO_TEST_MACHINE: J(small), STUDIO_TEST_LIVE_MEM: J({ freeGb: 12, commitUsedGb: 4, commitLimitGb: 40 }),
        STUDIO_MAIN_ROOT: '', AGENT_EVENTS_FILE: path.join(root, 'events.jsonl') };
      const r = spawnSync(process.execPath, [f], { cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
      if (r.status !== 0) return [false, r.stderr];
      seen.push(JSON.parse(r.stdout.trim().split('\n').pop()));
    }
    const [w, e, o] = seen;
    return [w.cap === 5 && w.why === '' && e.cap === 1 && /1 for this machine/.test(e.why) && o.cap === 2 && /hardware\.maxConcurrentSubagents is 2/.test(o.why), seen];
  });
  // Who counts as a running builder (harness/stage-reserve.mjs activeBuildersCount): one task lock, one session record.
  const { activeBuildersCount } = await import(url('harness/stage-reserve.mjs'));
  const { spawnedIdentity } = await import(url('harness/proc-identity.mjs'));
  const ended = () => spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
  const [deadA, deadB] = [ended(), ended()];
  const builders = (name, record) => {
    const root = studio(`builders-${name}`);
    put(root, '.studio/locks/task_T-1.lock', { key: 'task:T-1', owner: 'b1', claimedAt: '2026-01-01T00:00:00Z', expiresAt: '2999-01-01T00:00:00Z' });
    if (record) put(root, '.studio/agents/b1.json', { agent: 'b1', role: 'builder', status: 'running', ...record });
    return activeBuildersCount(root);
  };
  await check('CAP-11', 'a session record whose launcher and agent processes are both gone is no running builder; nor is one with only an agent, gone', () => {
    const seen = [builders('dead-dead', { supervisor: deadA, pid: deadB }), builders('dead-agent', { pid: deadB })];
    return [seen.every((n) => n === 0), { seen, deadA, deadB }];
  });
  await check('CAP-12', 'an agent still running after its launcher ended counts, and so does a launcher whose agent has ended', () => {
    const own = spawnedIdentity(process.pid);
    const seen = [builders('orphan', { supervisor: deadA, pid: process.pid, identity: { pid: own } }),
      builders('launcher', { supervisor: process.pid, pid: deadB, identity: { supervisor: own } })];
    return [seen.every((n) => n === 1), seen];
  });
  await check('CAP-13', 'a record with no pid and an owner with no record count: unknown is a running builder', () => {
    const seen = [builders('no-pid', {}), builders('no-record', null)];
    return [seen.every((n) => n === 1), seen];
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`AGENT-CAP-ENGINE verify summary: ${count.pass}/${count.pass + count.fail} PASS`);
process.exitCode = count.fail ? 1 : 0;
