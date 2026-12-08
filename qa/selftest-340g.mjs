/**
 * qa/selftest-340g.mjs — 3.40 (g): beta mode needs a valid signature where the studio has an owner key; --roles; the
 * always-protected files; the stand-ins' never-list (harness/owner-acts.mjs) for releases, approvals and quarantines; a
 * protected config part lands only after a fresh verify of the tree with it applied; config.applied keeps the old values.
 * One studio, three phases: with an owner key, without one, then the config landings; then a merge train end to end
 * (g16..g18) on the unit's own copy, driven as qa/selftest-265s.mjs drives it.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { doneBoardOf, eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, out, signedBeta, writeIn as write } from './kit.mjs';

export async function selftest340G({ dir, report, tmpRoot, run }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `340g-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  const nm = path.join(dir, 'node_modules');
  if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch { /* none */ } }
  for (const x of ['.studio', 'studio/beta.json', 'studio/keys', 'studio/approvals', 'studio/delegation.json', 'studio/protected.json', 'studio/task-holds.json', 'studio-proposals', '.env']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  const game0 = { engines: { unity: { timeoutMin: 30, shards: 1, quarantine: [] } } };
  write(S, 'studio/game.json', `${JSON.stringify(game0, null, 2)}\n`);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const keyFile = path.join(tmpRoot, `owner-340g-${process.pid}.pem`);
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  write(S, 'studio/keys/owner-ed25519.pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio with an owner key', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340g.jsonl');
  write(S, '.studio/events-340g.jsonl', '');
  const evs = eventsOf(evFile);
  const noKey = path.join(tmpRoot, `no-owner-key-340g-${process.pid}.pem`);
  const env = (extra = {}) => ({ ...process.env, ...clean, ...ident, STUDIO_HOOKS_CHECK: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_OWNER_KEY: noKey, AGENT_EVENTS_FILE: evFile, ...extra });
  const node = (args, e = env()) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, encoding: 'utf8', env: e, timeout: 180000 });
  let n = 0;
  const probe = (code, e = env()) => { const f = path.join(S, `.probe-340g-${++n}.mjs`); fs.writeFileSync(f, code); const r = node([f], e); fs.rmSync(f, { force: true }); const l = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; } };
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const sign = (doc) => signedBeta(doc, privateKey);
  const BETA = { on: true, by: 'pat', at: '2026-11-05T01:00:00.000Z', why: 'beta for the selftest', agents: ['opus-1'], roles: ['producer', 'director'] };
  const commitBeta = (doc, msg) => { write(S, 'studio/beta.json', `${JSON.stringify(doc, null, 2)}\n`); g(S, 'add', 'studio/beta.json'); g(S, 'commit', '-qm', msg, '--no-verify'); };
  const status = () => node(['harness/beta-mode.mjs', 'status']);
  const opus = env({ STUDIO_LOCK_OWNER: 'opus-1' });

  // ---- g1 / g2: the signature decides, with an owner key ----
  const tampered = sign(BETA);
  tampered.agents = ['opus-1', 'sneaky-1'];
  commitBeta(tampered, 'beta: an agent added after signing');
  const s1 = status();
  const s1b = status();
  const sneaky = probe(`import { betaActor } from ${u('harness/beta-mode.mjs')}; console.log(JSON.stringify(betaActor({ env: { STUDIO_LOCK_OWNER: 'sneaky-1' } })));`);
  await guard('3.40 (g1): with an owner key, a studio/beta.json whose signature no longer matches (an agent added after signing) is OFF; `beta -- status` says the file was edited after signing; one beta.invalid event however often it is read; the added agent does not act as the owner (fails on 3.3.1: ON, the added agent acting as the owner)', () => {
    const inv = evs().filter((e) => e.type === 'beta.invalid');
    return [/Beta mode is off/.test(out(s1)) && /edited after signing/.test(out(s1)) && /edited after signing/.test(out(s1b)) && inv.length === 1 && sneaky.ok !== true, J({ s1: out(s1), inv, sneaky })];
  });
  commitBeta(sign(BETA), 'beta: on, signed');
  const s2 = status();
  await guard('3.40 (g2): a beta.json the owner key signed is ON, "(signed)"', () => [/Beta mode is ON/.test(out(s2)) && /\(signed\)/.test(out(s2)), out(s2)]);

  // ---- g5: always protected ----
  write(S, 'studio/protected.json', `${JSON.stringify({ globs: ['qa/regressions/**', 'studio/game.json'] }, null, 2)}\n`);
  g(S, 'add', 'studio/protected.json'); g(S, 'commit', '-qm', 'a studio list without beta.json', '--no-verify');
  const pg = probe(`import { protectedGlobs } from ${u('harness/approve.mjs')}; console.log(JSON.stringify({ g: protectedGlobs() }));`);
  await guard('3.40 (g5): a studio protected list that names neither studio/beta.json, studio/protected.json nor studio/keys/** still protects all three (fails on 3.3.1: the studio\'s list alone)', () => [['studio/beta.json', 'studio/protected.json', 'studio/keys/**', 'qa/regressions/**'].every((x) => pg.g?.includes(x)), J(pg)]);

  // ---- g6..g8: a stand-in's release and approval ----
  const lane = (task, edit) => {
    g(S, 'branch', '-f', `lane/${task}`, 'main');
    g(S, 'checkout', '-q', `lane/${task}`);
    edit();
    g(S, 'add', '-A'); g(S, 'commit', '-qm', `${task}: work`, '--no-verify');
    const head = String(g(S, 'rev-parse', 'HEAD').stdout).trim();
    g(S, 'checkout', '-q', 'main');
    return head;
  };
  const prop = (task, set) => () => write(S, `studio-proposals/${task}.json`, `${JSON.stringify({ changes: [{ file: 'studio/game.json', set }], why: 'the selftest' }, null, 2)}\n`);
  const heads = {
    'T-1': lane('T-1', () => write(S, 'harness/x-340g.mjs', 'export const x = 1;\n')),
    'T-2': lane('T-2', prop('T-2', { 'engines.unity.land': 'tools/land-other' })),
    'T-3': lane('T-3', prop('T-3', { 'engines.unity.focus': { 'src/a/**': ['tests/a'] } })),
    'T-4': lane('T-4', prop('T-4', { 'engines.unity.timeoutMin': 60 })),
    'T-5': lane('T-5', prop('T-5', { 'engines.unity.timeoutMin': 20 })),
  };
  const queue = () => { const at = new Date().toISOString(); write(S, '.studio/train/queue.json', JSON.stringify(Object.entries(heads).map(([task, head]) => ({ task, agent: 'builder-s1', head, held: { tier: 'C', why: 'held for the selftest', head, at } })), null, 2)); };
  queue();
  const rel = (task, by, e) => probe(`import { releaseLane } from ${u('harness/train.mjs')}; const r = releaseLane(process.cwd(), ${JSON.stringify(task)}, { by: ${JSON.stringify(by)} }); console.log(JSON.stringify({ ok: r.ok, message: r.message }));`, e);
  const r1 = rel('T-1', 'opus-1', opus);
  const r2 = rel('T-2', 'opus-1', opus);
  const r3 = rel('T-3', 'opus-1', opus);
  const r4 = rel('T-4', 'opus-1', opus);
  const r5 = rel('T-5', 'opus-1', opus);
  const o1 = rel('T-1', 'pat', env());
  const o2 = rel('T-2', 'pat', env());
  await guard('3.40 (g6): in beta mode the overseer may not release a lane that changes harness/x.mjs ("owner key only: harness/x-340g.mjs"); the owner\'s own terminal may (fails on 3.3.1: the overseer released it)', () => [r1.ok === false && /owner key only: harness\/x-340g\.mjs/.test(r1.message) && o1.ok === true, J({ r1, o1 })]);
  const apEnv = (e) => node(['harness/approve.mjs', 'proposal', 'T-2', '--note', 'a land script change, approved', '--by', e === 'owner' ? 'pat' : 'opus-1'], e === 'owner' ? env({ STUDIO_OWNER_KEY: keyFile }) : opus);
  write(S, 'studio-proposals/T-2.json', `${JSON.stringify({ changes: [{ file: 'studio/game.json', set: { 'engines.unity.land': 'tools/land-other' } }], why: 'the selftest' }, null, 2)}\n`);
  const a1 = apEnv('opus');
  const written1 = fs.existsSync(path.join(S, 'studio', 'approvals')) ? fs.readdirSync(path.join(S, 'studio', 'approvals')) : [];
  const a2 = apEnv('owner');
  const written2 = fs.existsSync(path.join(S, 'studio', 'approvals')) ? fs.readdirSync(path.join(S, 'studio', 'approvals')) : [];
  fs.rmSync(path.join(S, 'studio-proposals'), { recursive: true, force: true });
  fs.rmSync(path.join(S, 'studio', 'approvals'), { recursive: true, force: true });
  await guard('3.40 (g7): a proposal setting engines.unity.land: the overseer\'s release and its approval are refused ("owner key only: studio/game.json engines.unity.land"; nothing written); the owner\'s key signs it, the owner releases it; a proposal setting a focus map is the overseer\'s to release (fails on 3.3.1: the overseer released it and wrote a beta approval)', () => [r2.ok === false && /owner key only: studio\/game\.json engines\.unity\.land/.test(r2.message) && a1.status !== 0 && /owner key only/.test(out(a1)) && written1.length === 0 && a2.status === 0 && written2.length === 1 && o2.ok === true && r3.ok === true, J({ r2, a1: out(a1).slice(-400), written1, a2: out(a2).slice(-400), o2, r3 })]);
  await guard('3.40 (g8): a proposal raising engines.unity.timeoutMin (30 -> 60) is refused to the overseer ("a raise"); lowering it (30 -> 20) is the overseer\'s (fails on 3.3.1: the raise was released)', () => [r4.ok === false && /engines\.unity\.timeoutMin \(a raise\)/.test(r4.message) && r5.ok === true, J({ r4, r5 })]);

  // ---- g9: quarantine limits for a stand-in ----
  const q = (test, until, e, by) => probe(`import { addQuarantine } from ${u('harness/engine-quarantine.mjs')}; const r = await addQuarantine(process.cwd(), 'unity', { test: ${JSON.stringify(test)}, why: 'flaky for the selftest', until: ${JSON.stringify(until)}, by: ${JSON.stringify(by)}, env: ${JSON.stringify(e)} }); console.log(JSON.stringify(r));`, env(e));
  const sEnv = { STUDIO_LOCK_OWNER: 'opus-1' };
  const q96 = q('A.long', '96h', sEnv, 'opus-1');
  const q1 = q('A.one', '24h', sEnv, 'opus-1');
  const q2 = q('A.two', null, sEnv, 'opus-1');
  const q3 = q('A.three', '24h', sEnv, 'opus-1');
  const q4 = q('A.four', '24h', sEnv, 'opus-1');
  const qo = q('A.four', '96h', {}, 'pat');
  const list = JSON.parse(fs.readFileSync(path.join(S, 'studio', 'game.json'), 'utf8')).engines.unity.quarantine;
  const two = list.find((x) => x.test === 'A.two');
  g(S, 'checkout', '-q', '--', 'studio/game.json');
  await guard('3.40 (g9): the overseer\'s quarantine of a 4th test, or one 96 h ahead, is refused ("owner key only"); without --until its quarantine ends in 72 h; the owner adds the 4th for 96 h (fails on 3.3.1: both accepted, 7 days by default)', () => [q96.ok === false && /72 h/.test(q96.message) && q1.ok && q2.ok && q3.ok && q4.ok === false && /more than 3/.test(q4.message) && qo.ok === true && two && Date.parse(two.until) - Date.parse(two.at) <= 72 * 3600000 + 1000, J({ q96, q4, qo, two })]);

  // ---- g14 / g15 / g19: nothing already judged turns red on upgrade ----
  write(S, 'qa/regressions/g340.json', '{ "seed": 1 }\n');
  g(S, 'add', '-A'); g(S, 'commit', '-qm', 'a regression', '--no-verify');
  const pcheck = () => node(['qa/protected-check.mjs'], env({ STUDIO_PROTECT_BASE: 'main' }));
  const approvalFor = (branch) => {
    const c = probe(`import { protectedChanges, changeId } from ${u('harness/approve.mjs')}; const ch = protectedChanges('main'); console.log(JSON.stringify({ ch, id: changeId(ch) }));`, env({ STUDIO_PROTECT_BASE: 'main' }));
    return { file: `studio/approvals/protected-${branch}.json`, doc: { approval: { kind: 'protected', change: c.id, files: c.ch, base: 'main', by: 'pat', note: 'the overseer approved it under the old rules', at: '2026-11-20T00:00:00.000Z', recordedBy: 'opus-1', via: 'beta agent', decides: 'protected' }, signature: null, beta: { by: BETA.by, at: BETA.at } } };
  };
  const editReg = (branch) => { g(S, 'checkout', '-q', '-B', branch, 'main'); write(S, 'qa/regressions/g340.json', `{ "seed": 2, "branch": "${branch}" }\n`); g(S, 'add', '-A'); g(S, 'commit', '-qm', `${branch}: edit a regression`, '--no-verify'); };
  // g14: the stand-in's approval is on main (the base) before the upgrade; the branch only carries the change.
  editReg('feat/g14');
  const a14 = approvalFor('g14');
  g(S, 'checkout', '-q', 'main');
  write(S, a14.file, `${JSON.stringify(a14.doc, null, 2)}\n`); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'the overseer\'s approval, before the upgrade', '--no-verify');
  g(S, 'checkout', '-q', 'feat/g14'); g(S, 'merge', '-q', '--no-edit', 'main');
  const p14 = pcheck();
  write(S, 'studio-proposals/T-14.json', `${JSON.stringify({ changes: [{ file: 'studio/game.json', set: { 'engines.unity.land': 'tools/land-14' } }], why: 'the selftest' }, null, 2)}\n`);
  const cp14 = probe(`import { protectedPart, protectedGlobsAt, parseProposal } from ${u('harness/config-proposal.mjs')}; import fs from 'node:fs'; const p = parseProposal(fs.readFileSync('studio-proposals/T-14.json', 'utf8')); console.log(JSON.stringify(protectedPart(p.changes, protectedGlobsAt(process.cwd(), 'HEAD'))));`);
  g(S, 'checkout', '-q', 'main');
  write(S, 'studio/approvals/proposal-T-14.json', `${JSON.stringify({ approval: { kind: 'proposal', task: 'T-14', change: cp14.hash, changes: cp14.changes, by: 'pat', note: 'before the upgrade', at: '2026-11-20T00:00:00.000Z', recordedBy: 'opus-1', via: 'beta agent', decides: 'protected' }, signature: null, beta: { by: BETA.by, at: BETA.at } }, null, 2)}\n`);
  g(S, 'add', '-A'); g(S, 'commit', '-qm', 'T-14 lands with its proposal and the overseer\'s approval', '--no-verify');
  const l14 = probe(`import { landConfig } from ${u('harness/config-proposal.mjs')}; import { landFastForward } from ${u('harness/worktree.mjs')}; const r = landConfig(process.cwd(), { task: 'T-14', main: 'main', ff: landFastForward, verify: () => ({ ok: true, gates: ['stub'], ran: 1 }) }); console.log(JSON.stringify({ applied: r?.applied, held: r?.held }));`);
  await guard('3.40 (g14): not retroactive: a stand-in\'s beta approval of a never-list file (qa/regressions/) already on main (the base) keeps counting: the protected check of a branch with that change passes; its committed approval of a studio/game.json proposal setting engines.unity.land still applies it', () => [p14.status === 0 && l14.applied?.includes('studio/game.json'), J({ p14: out(p14).slice(-600), l14 })]);
  editReg('feat/g15');
  const a15 = approvalFor('g15');
  write(S, a15.file, `${JSON.stringify(a15.doc, null, 2)}\n`); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'the overseer\'s approval, on the branch', '--no-verify');
  const p15 = pcheck();
  g(S, 'checkout', '-q', 'feat/g14');
  const p15b = pcheck();
  await guard('3.40 (g15): the same kind of approval added on the branch being judged (not at the base) is refused: the protected check fails; the base\'s one still counts (fails on 3.3.1: the new one counted)', () => [p15.status !== 0 && p15b.status === 0, J({ p15: out(p15).slice(-600) })]);
  g(S, 'checkout', '-q', '-B', 'feat/g19', 'main'); write(S, 'docs/g19.md', '# g19\n'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'docs', '--no-verify');
  const p19 = pcheck();
  g(S, 'checkout', '-q', 'main');
  await guard('3.40 (g19): the always-protected studio/beta.json is judged only after the base: main\'s history changed it with no approval (beta on, off, re-signed, under a studio list without it) and a branch that leaves it alone still passes the protected check', () => [p19.status === 0, out(p19).slice(-600)]);

  // ---- g3 / g4: no owner key ----
  g(S, 'rm', '-rq', 'studio/keys'); g(S, 'commit', '-qm', 'no owner key', '--no-verify');
  commitBeta(BETA, 'beta: on, unsigned');
  const s3 = status();
  await guard('3.40 (g3): a studio with no owner key: an unsigned beta.json is ON, as before', () => [/Beta mode is ON/.test(out(s3)), out(s3)]);
  const on = node(['harness/beta-mode.mjs', 'on', '--by', 'pat', '--roles', 'none', '--no-commit']);
  const doc = JSON.parse(fs.readFileSync(path.join(S, 'studio', 'beta.json'), 'utf8'));
  g(S, 'add', 'studio/beta.json'); g(S, 'commit', '-qm', 'beta: on, no roles', '--no-verify');
  const prod = probe(`import { betaActor } from ${u('harness/beta-mode.mjs')}; console.log(JSON.stringify(betaActor({ env: { STUDIO_ROLE: 'producer', STUDIO_LOCK_OWNER: 'producer-s1' } })));`);
  const bad = node(['harness/beta-mode.mjs', 'on', '--by', 'pat', '--roles', 'builder', '--no-commit']);
  await guard('3.40 (g4): `beta -- on --roles none` writes roles [] and a launched Producer session then does not act as the owner; --roles builder is refused (fails on 3.3.1: --roles ignored, Producer/Director sessions act as the owner)', () => [on.status === 0 && Array.isArray(doc.roles) && doc.roles.length === 0 && prod.ok !== true && bad.status !== 0 && /--roles/.test(out(bad)), J({ on: out(on).slice(-300), doc, prod, bad: out(bad) })]);
  commitBeta({ on: false, by: 'pat', at: new Date().toISOString(), why: 'off', agents: [], roles: [] }, 'beta: off');

  // ---- g20 / g21: a plain delegation and autonomous mode are not the owner's key either ----
  heads['T-6'] = lane('T-6', () => write(S, 'docs/t6.md', '# t6\n'));
  queue();
  const later = new Date(Date.now() + 86400000).toISOString();
  write(S, 'studio/delegation.json', `${JSON.stringify({ agent: 'helper-1', actions: ['train-release'], until: later, by: 'pat', at: new Date().toISOString(), why: 'releases while pat is away' }, null, 2)}\n`);
  g(S, 'add', 'studio/delegation.json'); g(S, 'commit', '-qm', 'pat delegates train-release to helper-1', '--no-verify');
  const hEnv = env({ STUDIO_LOCK_OWNER: 'helper-1' });
  const d1 = rel('T-1', 'helper-1', hEnv);
  const d6 = rel('T-6', 'helper-1', hEnv);
  await guard('3.40 (g20): under a plain delegation (train-release to helper-1, no beta mode, no owner key) the delegated agent may not release a lane that changes harness/x-340g.mjs ("owner key only"); a lane that changes only a doc is released as before (fails on 3.3.1 and the first 3.4.0 part G: the delegation released it)', () => [d1.ok === false && /owner key only: harness\/x-340g\.mjs/.test(d1.message) && d6.ok === true, J({ d1, d6 })]);
  g(S, 'rm', '-q', 'studio/delegation.json'); g(S, 'commit', '-qm', 'delegation over', '--no-verify');
  queue();
  write(S, 'studio/policy.json', `${JSON.stringify({ autonomous: { allowed: true, agent: 'auto-1', actions: ['train-release'] } }, null, 2)}\n`);
  g(S, 'add', 'studio/policy.json'); g(S, 'commit', '-qm', 'pat turns autonomous mode on', '--no-verify');
  const aEnv = env({ STUDIO_LOCK_OWNER: 'auto-1' });
  const x1 = rel('T-1', 'auto-1', aEnv);
  const x6 = rel('T-6', 'auto-1', aEnv);
  g(S, 'rm', '-q', 'studio/policy.json'); g(S, 'commit', '-qm', 'autonomous mode off', '--no-verify');
  console.log(`[340g autonomous] ${J({ x1, x6 })}`);
  await guard('3.40 (g21): in autonomous mode (train-release listed for auto-1) the overseer may not release a lane that changes harness/x-340g.mjs ("owner key only"); a lane that changes only a doc is released as before', () => [x1.ok === false && /owner key only|never releases/.test(x1.message) && x6.ok === true, J({ x1, x6 })]);

  // ---- g10..g13: a protected config part lands on a fresh verify of the tree with it applied ----
  const onMain = (task, changes) => { write(S, `studio-proposals/${task}.json`, `${JSON.stringify({ changes, why: 'the selftest' }, null, 2)}\n`); g(S, 'add', '-A'); g(S, 'commit', '-qm', `${task}: lands`, '--no-verify'); };
  const land = (task, verify, extra = '') => probe(`import { applyLandedConfig } from ${u('harness/config-proposal.mjs')}; import { landFastForward } from ${u('harness/worktree.mjs')}; import { spawnSync } from 'node:child_process';
const seen = []; const v = ${verify};
const verify = v ? (sha, tree, o) => { seen.push({ sha, game: spawnSync('git', ['show', sha + ':studio/game.json'], { encoding: 'utf8' }).stdout, files: o.files }); return v; } : null;
const outs = applyLandedConfig(process.cwd(), 'main', [{ task: ${JSON.stringify(task)}, released: { by: 'pat' } }], { ff: landFastForward, by: 'train', ${extra} verify });
const game = JSON.parse(spawnSync('git', ['show', 'main:studio/game.json'], { encoding: 'utf8' }).stdout);
console.log(JSON.stringify({ outs, seen, game }));`);
  onMain('T-9', [{ file: 'studio/game.json', set: { 'engines.unity.shards': 2 } }]);
  const none = land('T-9', 'null');
  const reused = land('T-9', '{ ok: true, gates: [], ran: 0 }');
  const green = land('T-9', '{ ok: true, gates: ["unit"], ran: 1 }');
  const applied = evs().filter((e) => e.type === 'config.applied' && e.task === 'T-9').pop();
  await guard('3.40 (g10): a protected config part (studio/game.json) lands only after a verify of the commit with it applied: with no verify it is held, a verify that ran no gate (reused) holds it, a green one that ran a gate lands it, and it saw the new value (fails on 3.3.1: applied with no verify at all)', () => [none.outs?.[0]?.held?.some((h) => h.file === 'studio/game.json' && /verify of the tree with it applied/.test(h.why)) && none.seen.length === 0 && none.game.engines.unity.shards === 1
    && reused.outs?.[0]?.held?.some((h) => /ran no gate/.test(h.why)) && reused.game.engines.unity.shards === 1
    && green.outs?.[0]?.applied?.includes('studio/game.json') && green.seen.length === 1 && /"shards": 2/.test(green.seen[0].game) && green.game.engines.unity.shards === 2 && applied?.meta?.verify?.ran === 1, J({ none, reused: reused.outs, green, applied: applied?.meta })]);
  await guard('3.40 (g13): config.applied carries the old values of the keys it set (meta.before) (fails on 3.3.1: no before)', () => [applied?.meta?.before?.['studio/game.json']?.['engines.unity.shards'] === 1, J(applied?.meta)]);
  onMain('T-10', [{ file: 'studio/game.json', set: { 'engines.unity.shards': 3 } }, { file: 'studio/extra-340g.json', set: { a: 1 } }]);
  const red = land('T-10', '{ ok: false, why: "failed: game:unit", gates: [], ran: 1 }');
  const heldEv = evs().filter((e) => e.type === 'config.held' && e.task === 'T-10').pop();
  await guard('3.40 (g11): the verify of the applied tree is red: the protected part is held (config.held names the failing gate), the rest of the proposal lands (fails on 3.3.1: applied)', () => [red.outs?.[0]?.applied?.includes('studio/extra-340g.json') && red.outs[0].held.some((h) => h.file === 'studio/game.json') && red.game.engines.unity.shards === 2 && /game:unit/.test(JSON.stringify(heldEv?.meta || {})), J({ red, heldEv })]);
  onMain('T-12', [{ file: 'studio/extra-340g.json', set: { b: 2 } }]);
  const calls = land('T-11', '{ ok: true, gates: ["unit"], ran: 1 }', 'defer: true,');
  const plain = land('T-12', '{ ok: true, gates: ["unit"], ran: 1 }', 'defer: true,');
  await guard('3.40 (g12): a lane with no proposal, or one that changes no protected file, gets no extra verify (the train\'s verify count is as before): nothing deferred, the verify never called', () => [calls.outs?.length === 0 && calls.seen.length === 0 && plain.outs?.[0]?.applied?.includes('studio/extra-340g.json') && !plain.outs[0].deferred && plain.seen.length === 0, J({ calls, plain })]);
  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* best effort */ }

  // ---- g16..g18: a merge train end to end (the unit's own copy, as qa/selftest-265s.mjs) ----
  const D = dir;
  const tev = path.join(D, '.studio', 'events-340g-train.jsonl');
  const te = { ...clean, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_GAME: 'demo', STUDIO_REACHABILITY: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_HOOKS_CHECK: 'on', STUDIO_LANE_LIVE_MIN: '0', STUDIO_OWNER_KEY: noKey, AGENT_EVENTS_FILE: tev, ...ident };
  const tevs = eventsOf(tev);
  for (const x of ['.studio', 'studio/beta.json', 'studio/keys', 'studio/approvals', 'studio-proposals', 'studio/task-holds.json', '.env']) fs.rmSync(path.join(D, x), { recursive: true, force: true });
  write(D, '.studio/events-340g-train.jsonl', '');
  write(D, 'studio/gates.json', `${JSON.stringify({ gates: [
    { id: 'protected', command: 'node qa/protected-check.mjs', required: true, lite: true },
    { id: 'game', command: 'node harness/game-gates.mjs', required: true, lite: true, cache: false },
  ] }, null, 2)}\n`);
  write(D, 'game/demo/studio.gates.json', `${JSON.stringify({ gates: [{ id: 'check', command: 'node game/demo/check.mjs' }] }, null, 2)}\n`);
  write(D, 'game/demo/check.mjs', "import fs from 'node:fs';\nconst j = JSON.parse(fs.readFileSync('studio/locked.json', 'utf8'));\nif (j.limit === 13) { console.log('FAIL locked: limit 13 breaks the demo'); process.exit(1); }\nconsole.log('demo ok');\n");
  write(D, 'studio/locked.json', `${JSON.stringify({ limit: 3 }, null, 2)}\n`);
  { const f = path.join(D, 'studio/protected.json'); const pj = fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : {}; pj.globs = [...(pj.globs || []), 'studio/locked.json']; write(D, 'studio/protected.json', `${JSON.stringify(pj, null, 2)}\n`); }
  const gd = (...a) => g(D, ...a);
  gd('init', '-q', '-b', 'main'); gd('add', '-A'); gd('commit', '-qm', 'studio', '--no-verify'); gd('config', 'core.hooksPath', 'scripts/hooks');
  const laneProbe = path.join(tmpRoot, `lane-340g-${process.pid}.mjs`);
  fs.writeFileSync(laneProbe, `import { createLaneCopy } from ${fileUrlOf(D)('harness/worktree.mjs')};\nconsole.log(JSON.stringify(createLaneCopy(process.argv[2], { task: process.argv[3] })));\n`);
  const tlane = (agent, title, files) => {
    const id = (out(run(D, `node harness/task.mjs add "${title}" --role builder --priority P1`, te)).match(/"id": "(T-\d+)"/) || [])[1];
    run(D, `node "${laneProbe}" ${agent} ${id}`, te);
    const ld = path.join(D, '.lanes', agent);
    const as = { ...te, STUDIO_MAIN_ROOT: D, STUDIO_LOCK_OWNER: agent };
    run(ld, `node harness/task.mjs start ${id} --agent ${agent}`, as);
    for (const [rel, text] of Object.entries(files(id))) write(ld, rel, text);
    g(ld, 'add', '-A');
    spawnSync('git', ['commit', '-q', '-m', `${id}: ${title}`], { windowsHide: true, cwd: ld, encoding: 'utf8', env: { ...process.env, ...as } });
    const q = run(ld, `node harness/task.mjs done ${id} --agent ${agent} --train`, as);
    return { id, q: out(q).slice(-400) };
  };
  const lockedProp = (id, limit) => ({ [`studio-proposals/${id}.json`]: `${JSON.stringify({ changes: [{ file: 'studio/locked.json', set: { limit } }], why: 'the selftest' }, null, 2)}\n` });
  const runT = () => run(D, 'node harness/task.mjs train --by tester', te);
  const verifies = (t) => Number((out(t).match(/with (\d+) verify run\(s\)/) || [])[1]);
  const onMain2 = (rel) => gd('cat-file', '-e', `main:${rel}`).status === 0;
  const locked = () => { try { return JSON.parse(gd('show', 'main:studio/locked.json').stdout).limit; } catch { return null; } };
  const person2 = { ...te, STUDIO_LOCK_OWNER: '' };
  const done2 = (id) => new RegExp(`\\b${id}\\b`).test(doneBoardOf(D)());
  const lp = tlane('plain-a', 'Docs: plain', () => ({ 'docs/g18.md': '# g18\n' }));
  const tp = runT();
  const nPlain = verifies(tp);
  const la = tlane('cfg-a', 'Docs: limit nine', (id) => ({ 'docs/g16.md': '# g16\n', ...lockedProp(id, 9) }));
  const ta1 = runT();
  const ra = run(D, `node harness/task.mjs train release ${la.id} --by Dana`, person2);
  const ta2 = runT();
  const nCfg = verifies(ta2);
  const ap = tevs().filter((e) => e.type === 'config.applied' && e.task === la.id).pop();
  await guard('3.40 (g16): a released lane with a protected config proposal rides a train: its code lands, the verify runs on the tree with limit = 9 applied, config.applied carries before { limit: 3 } and verify.ran >= 1, and the Config-From commit is on main (fails on 3.3.1: applied with no verify of its own)', () => [ra.status === 0 && done2(la.id) && onMain2('docs/g16.md') && locked() === 9 && ap?.meta?.before?.['studio/locked.json']?.limit === 3 && ap?.meta?.verify?.ran >= 1 && new RegExp(`Config-From: ${la.id}`).test(gd('log', '-1', '--format=%B', 'main').stdout), J({ la, ta1: out(ta1).slice(-500), ra: out(ra).slice(-300), ta2: out(ta2).slice(-1200), ap })]);
  const lb = tlane('cfg-b', 'Docs: limit thirteen', (id) => ({ 'docs/g17.md': '# g17\n', ...lockedProp(id, 13) }));
  runT();
  run(D, `node harness/task.mjs train release ${lb.id} --by Dana`, person2);
  const tb = runT();
  const hb = tevs().filter((e) => e.type === 'config.held' && e.task === lb.id).pop();
  await guard('3.40 (g17): the verify of the tree with limit = 13 applied is red (a game check that fails only on the new value): the lane\'s code lands, config.held names the failing gate, main\'s studio/locked.json is unchanged (fails on 3.3.1: 13 applied)', () => [done2(lb.id) && onMain2('docs/g17.md') && locked() === 9 && /\bgame\b/.test(JSON.stringify(hb?.meta?.held || [])), J({ tb: out(tb).slice(-1500), hb })]);
  console.log(`[340g verifies] ${JSON.stringify({ nPlain, nCfg })}`);
  await guard('3.40 (g18): a lane with no proposal gets no extra verify: its train counts the same verify runs as on 3.3.1, and the train with a protected config part counts exactly one more (the applied-tree verify)', () => [Number.isFinite(nPlain) && nCfg === nPlain + 1, J({ nPlain, nCfg, lp, tp: out(tp).slice(-600) })]);
}
