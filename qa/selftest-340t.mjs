/**
 * qa/selftest-340t.mjs — 3.40 (t): a train hold marked ownerOnly (a weakened test in the engine repo, engines.<x>.weakening
 * mode "hold") is released by the owner's key or a person's own terminal, never by a stand-in; the stand-ins' approval of a
 * never-list file (studio/gates.json) is refused and writes nothing. One studio: beta mode, the owner proxy, then a plain delegation.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, out, signedBeta, writeIn as write } from './kit.mjs';

export async function selftest340T({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `340t-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  const nm = path.join(dir, 'node_modules');
  if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch { /* none */ } }
  for (const x of ['.studio', 'studio/beta.json', 'studio/keys', 'studio/approvals', 'studio/delegation.json', 'studio/task-holds.json', 'studio-proposals', '.env']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const keyFile = path.join(tmpRoot, `owner-340t-${process.pid}.pem`);
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const noKey = path.join(tmpRoot, `no-owner-key-340t-${process.pid}.pem`);
  write(S, 'studio/keys/owner-ed25519.pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio with an owner key', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340t.jsonl');
  write(S, '.studio/events-340t.jsonl', '');
  const evs = eventsOf(evFile);
  const env = (extra = {}) => ({ ...process.env, ...clean, ...ident, STUDIO_HOOKS_CHECK: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_OWNER_KEY: noKey, AGENT_EVENTS_FILE: evFile, ...extra });
  const node = (args, e = env(), cwd = S) => spawnSync(process.execPath, args, { windowsHide: true, cwd, encoding: 'utf8', env: e, timeout: 180000 });
  let n = 0;
  const probe = (code, e = env()) => { const f = path.join(S, `.probe-340t-${++n}.mjs`); fs.writeFileSync(f, code); const r = node([f], e); fs.rmSync(f, { force: true }); const l = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; } };
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const opus = env({ STUDIO_LOCK_OWNER: 'opus-1' });
  const owner = env({ STUDIO_OWNER_KEY: keyFile });

  // The engine repo: a test file, then a lane that ignores the test (hold mode puts the lane on an owner-only hold).
  const R = path.join(tmpRoot, `340t-engine-${process.pid}`);
  const TEST = (extra = '') => `${extra}[Test]\npublic void Works() {\n  Assert.AreEqual(1, 1);\n}\n`;
  write(R, 'Tests/FooTests.cs', TEST());
  g(R, 'init', '-q', '-b', 'main'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'engine', '--no-verify');
  const laneHead = (name, edit) => { g(R, 'checkout', '-q', '-b', name, 'main'); edit(); g(R, 'add', '-A'); g(R, 'commit', '-qm', name, '--no-verify'); const h = String(g(R, 'rev-parse', 'HEAD').stdout).trim(); g(R, 'checkout', '-q', 'main'); return h; };
  const weak = laneHead('weak', () => write(R, 'Tests/FooTests.cs', TEST('[Ignore("later")]\n')));
  const plain = laneHead('plain', () => write(R, 'x.txt', 'plain\n'));
  const door = (head, branch) => probe(`import { engineWeakening } from ${u('harness/engine-weakening.mjs')}; const s = { cfg: { weakening: { mode: 'hold' } }, repo: ${JSON.stringify(R)}, folder: ${JSON.stringify(R)}, target: 'main' }; const r = engineWeakening(s, { task: 'T-1', head: ${JSON.stringify(head)}, branch: ${JSON.stringify(branch)} }, { root: process.cwd(), engine: 'unity' }); console.log(JSON.stringify({ say: r?.say || null }));`);
  const holdsFile = path.join(S, 'studio', 'task-holds.json');
  const hold = () => { try { return JSON.parse(fs.readFileSync(holdsFile, 'utf8')).tasks?.['T-1']?.trainHold || null; } catch { return null; } };
  door(weak, 'weak');
  const held = hold();
  const put = (t) => { write(S, 'studio/task-holds.json', `${JSON.stringify({ tasks: { 'T-1': { trainHold: t } } }, null, 2)}\n`); };
  const rel = (by, e) => { put(held); const r = probe(`import { releaseLane } from ${u('harness/train-hold.mjs')}; const r = await releaseLane(process.cwd(), { task: 'T-1', by: ${JSON.stringify(by)} }); console.log(JSON.stringify({ ok: r.ok, message: r.message }));`, e); return { ...r, left: Boolean(hold()) }; };
  const refused = (r) => r.ok === false && r.left === true && /owner key only: weakened tests in the engine repo: Tests\/FooTests\.cs:\d+ /.test(r.message);

  const BETA = { on: true, by: 'pat', at: '2026-11-05T01:00:00.000Z', why: 'beta for the selftest', agents: ['opus-1'], roles: [] };
  const commit = (msg) => { g(S, 'add', '-A'); g(S, 'commit', '-qm', msg, '--no-verify'); };
  write(S, 'studio/beta.json', `${JSON.stringify(signedBeta(BETA, privateKey), null, 2)}\n`); commit('beta: on, signed');
  const lane = (name, file) => { const w = path.join(tmpRoot, `340t-lane-${name}-${process.pid}`); g(S, 'worktree', 'add', '-q', '-b', `l-${name}`, w); let j = {}; try { j = JSON.parse(fs.readFileSync(path.join(w, file), 'utf8')); } catch { /* new */ } write(w, file, `${JSON.stringify({ ...j, note340t: name }, null, 2)}\n`); g(w, 'add', file); g(w, 'commit', '-qm', `${name}: a protected change`, '--no-verify'); return w; };
  const approve = (w, e) => { const r = node(['harness/approve.mjs', 'protected', '--note', 'the owner agreed to this change', '--by', 'pat', '--permission', 'Pat on chat 20:05: yes, ship it'], e, w); const a = path.join(w, 'studio', 'approvals'); return { status: r.status, said: out(r).slice(-300), written: fs.existsSync(a) ? fs.readdirSync(a).length : 0 }; };

  await guard('3.40 (t0): hold mode puts a lane that ignores a test on a hold marked ownerOnly that names the first finding (the base the other checks stand on)', () => [held?.ownerOnly === true && /^Tests\/FooTests\.cs:\d+ /.test(held.first || '') && held.weakening === weak, J(held)]);
  const b1 = rel('opus-1', opus);
  await guard('3.40 (t1): beta mode, a lane with a weakened test on an owner-only hold: the beta agent\'s `train release` is refused ("owner key only: weakened tests in the engine repo: <the first finding>"), the hold stays (fails on 3.3.1: released)', () => [refused(b1), J(b1)]);
  const o3 = rel('pat', owner);
  await guard('3.40 (t3): the owner\'s key (the owner\'s own terminal) releases that hold', () => [o3.ok === true && o3.left === false, J(o3)]);
  const noOwner = (() => { put({ ...held, ownerOnly: undefined }); const r = probe(`import { releaseLane } from ${u('harness/train-hold.mjs')}; const r = await releaseLane(process.cwd(), { task: 'T-1', by: 'opus-1' }); console.log(JSON.stringify({ ok: r.ok, message: r.message }));`, opus); return { ...r, left: Boolean(hold()) }; })();
  await guard('3.40 (t4): a hold without ownerOnly is released by the beta agent as before', () => [noOwner.ok === true && noOwner.left === false, J(noOwner)]);
  put(held); door(plain, 'plain');
  await guard('3.40 (t5): the lane handed in again at a new head with no finding: the hold lifts with no person (a task.train.release event by the engine train)', () => [hold() === null && evs().some((e) => e.type === 'task.train.release' && e.task === 'T-1' && /unity-train/.test(String(e.agent))), J({ hold: hold(), n: evs().length })]);

  // Approvals of a never-list file (studio/gates.json) and of one a stand-in may still approve (studio/bible/controls.json).
  const wG = lane('gates-b', 'studio/gates.json');
  const wC = lane('ctl-b', 'studio/bible/controls.json');
  const ab = approve(wG, opus);
  const cb = approve(wC, opus);
  g(S, 'rm', '-q', 'studio/beta.json'); commit('beta: off');
  const gr = node(['harness/delegation.mjs', 'proxy', 'opus-1', '--by', 'pat', '--days', '30', '--why', 'run the studio while pat is away'], owner);
  const wG2 = lane('gates-p', 'studio/gates.json');
  const wC2 = lane('ctl-p', 'studio/bible/controls.json');
  const p2 = rel('opus-1', opus);
  const ap = approve(wG2, opus);
  const cp = approve(wC2, opus);
  g(S, 'rm', '-q', 'studio/delegation.json'); commit('proxy: revoked');
  g(S, 'rm', '-rq', 'studio/keys'); commit('no owner key');
  const later = new Date(Date.now() + 86400000).toISOString();
  write(S, 'studio/delegation.json', `${JSON.stringify({ agent: 'helper-1', actions: ['train-release'], until: later, by: 'pat', at: new Date().toISOString(), why: 'releases while pat is away' }, null, 2)}\n`); commit('pat delegates train-release to helper-1');
  const d2 = rel('helper-1', env({ STUDIO_LOCK_OWNER: 'helper-1' }));
  await guard('3.40 (t2): the same hold under a plain delegation (train-release to helper-1) and as the owner proxy (standing grant to opus-1) is refused with the same words, the hold stays (fails on 3.3.1: released)', () => [gr.status === 0 && refused(p2) && refused(d2), J({ gr: out(gr).slice(-200), p2, d2 })]);
  await guard('3.40 (t6): the owner proxy\'s `approve -- protected` of studio/gates.json (a never-list file) is refused ("owner key only") and writes nothing', () => [ap.status !== 0 && /owner key only/.test(ap.said) && ap.written === 0, J(ap)]);
  await guard('3.40 (t7): a beta agent\'s `approve -- protected` of studio/gates.json is refused ("owner key only") and writes nothing', () => [ab.status !== 0 && /owner key only/.test(ab.said) && ab.written === 0, J(ab)]);
  await guard('3.40 (t8): both still approve a protected file that is not on the never-list (studio/bible/controls.json)', () => [cb.status === 0 && cb.written === 1 && cp.status === 0 && cp.written === 1, J({ cb, cp })]);
}
