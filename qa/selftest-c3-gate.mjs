/**
 * qa/selftest-c3-gate.mjs — two-phase landing's pre-land gate, its playthrough, the verify due, and the verified revert
 * (harness/two-phase.mjs, docs/TWO-PHASE-LANDING.md).
 * 1-6  preLandStep and playthroughOf: the stage order, no command, a named red lane, each, an unknown name, the minutes.
 * 7-9  playthroughSays and runPlaythrough with a stub run: the lane and FAIL lines, the substitutions and env, the verdicts.
 * 10   twoPhaseOf defaults. 11  verifyDue.
 * 12-15 the verified revert through twoPhaseTick on made-up git repositories; each tick runs in a child process (event
 *       files and module state are per process): the revert lands or holds, and its dependants come off with it.
 * No Unity runs here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export async function selftestC3Gate({ dir, report, tmpRoot }) {
  const T = path.join(tmpRoot, `c3gate-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const tp = await import(pathToFileURL(path.join(dir, 'harness', 'two-phase.mjs')).href);
  const J = JSON.stringify;
  const check = (name, fn) => {
    try { const [ok, detail] = fn(); report(name, Boolean(ok), detail); } catch (e) { report(name, false, `threw: ${e.stack || e.message}`); }
  };

  // ---- A. the pre-land gate (pure) ----
  const PT = { preLand: { playthrough: { command: 'x', minutes: 2 } } };
  const walk = (cfg) => {
    const done = [];
    const stages = [];
    for (let i = 0; i < 10; i += 1) {
      const s = tp.preLandStep({ cfg, done, lanes: [] });
      if (!s.stage) return { stages, end: s };
      stages.push(s.stage);
      done.push({ stage: s.stage, status: 'pass' });
    }
    return { stages, end: null };
  };
  check('C3 gate 1: with a playthrough command it runs first; all green walks PRE_LAND_STAGES in order, then land', () => {
    const first = tp.preLandStep({ cfg: PT, done: [], lanes: [] });
    const w = walk(PT);
    return [first.stage === 'playthrough' && J(w.stages) === J(tp.PRE_LAND_STAGES) && J(w.end) === J({ step: 'land' }), J({ first, stages: w.stages, end: w.end })];
  });
  check('C3 gate 2: with no playthrough command compile is first and the playthrough never appears', () => {
    const first = tp.preLandStep({ cfg: {}, done: [], lanes: [] });
    const w = walk({});
    return [first.stage === 'compile' && !w.stages.includes('playthrough'), J({ first, stages: w.stages })];
  });
  check('C3 gate 3: a red playthrough naming L2 ejects L2 by name and gives no stage', () => {
    const s = tp.preLandStep({ cfg: PT, done: [{ stage: 'playthrough', status: 'red', redLanes: ['L2'] }], lanes: ['L1', 'L2', 'L3'] });
    return [s.step === 'eject' && J(s.lanes) === '["L2"]' && s.byName === true && !('stage' in s), J(s)];
  });
  check('C3 gate 4: a red playthrough with no names: one lane ejects; three lanes go each; each: true ejects L3, or lands', () => {
    const red = (extra = {}) => [{ stage: 'playthrough', status: 'red', ...extra }];
    const three = ['L1', 'L2', 'L3'];
    const one = tp.preLandStep({ cfg: PT, done: red(), lanes: ['L1'] });
    const each = tp.preLandStep({ cfg: PT, done: red(), lanes: three });
    const eachRed = tp.preLandStep({ cfg: PT, done: red({ each: true, redLanes: ['L3'] }), lanes: three });
    const eachGreen = tp.preLandStep({ cfg: PT, done: red({ each: true }), lanes: three });
    const ok = one.step === 'eject' && J(one.lanes) === '["L1"]' && J(each) === J({ step: 'each', of: 'playthrough' })
      && eachRed.step === 'eject' && J(eachRed.lanes) === '["L3"]' && eachGreen.step === 'land';
    return [ok, J({ one, each, eachRed, eachGreen })];
  });
  check('C3 gate 5: a red lane name that is not in the batch is ignored', () => {
    const lanes = ['L1', 'L2', 'L3'];
    const named = tp.preLandStep({ cfg: PT, done: [{ stage: 'playthrough', status: 'red', redLanes: ['ZZ'] }], lanes });
    const none = tp.preLandStep({ cfg: PT, done: [{ stage: 'playthrough', status: 'red' }], lanes });
    return [J(named) === J(none) && named.step === 'each', J({ named, none })];
  });
  check('C3 gate 6: playthroughOf: no command is null; minutes default to 2; a bad minutes value falls back to 2', () => {
    const none = tp.playthroughOf({});
    const blank = tp.playthroughOf({ preLand: { playthrough: { command: '   ' } } });
    const dflt = tp.playthroughOf({ preLand: { playthrough: { command: 'x' } } });
    const bad = [tp.playthroughOf({ preLand: { playthrough: { command: 'x', minutes: 'soon' } } }), tp.playthroughOf({ preLand: { playthrough: { command: 'x', minutes: -3 } } })];
    return [none === null && blank === null && dflt.minutes === 2 && bad.every((b) => b.minutes === 2), J({ none, blank, dflt, bad })];
  });

  // ---- B. the playthrough's words and its run (stub run) ----
  check('C3 gate 7: playthroughSays reads the lane and FAIL lines, and names from a custom fail regex (group 1)', () => {
    const a = tp.playthroughSays('[playthrough] lane T-1\n[playthrough] FAIL boots to the menu\nnoise\n');
    const b = tp.playthroughSays('[playthrough] lane T-2\nNOTE menu is empty\n', { fail: '^NOTE (.+)$' });
    return [J(a.lanes) === '["T-1"]' && J(a.failures) === '["boots to the menu"]' && J(b.lanes) === '["T-2"]' && b.failures.includes('menu is empty'), J({ a, b })];
  });
  const ptCfg = { preLand: { playthrough: { command: 'play {branch} --on {target} --in {folder}', minutes: 3 } } };
  const stub = (result) => {
    const calls = [];
    const run = (cmd, opts) => { calls.push({ cmd, opts }); return result; };
    return { calls, run };
  };
  const ptRun = (branch, run, extra = {}) => tp.runPlaythrough({ cfg: ptCfg, branch, target: 'main', folder: 'F', cwd: T, lanes: ['T-1', 'T-2'], env: {}, run, ...extra });
  check('C3 gate 8: runPlaythrough fills {branch} {target} {folder}; timeoutMs is minutes; the env says playthrough only', () => {
    const s = stub({ status: 0, stdout: '', stderr: '' });
    const r = ptRun('unity-train/b1', s.run);
    const o = s.calls[0]?.opts || {};
    const ok = s.calls.length === 1 && s.calls[0].cmd === 'play unity-train/b1 --on main --in F' && o.timeoutMs === 180000
      && o.env.STUDIO_LAND_ONLY === 'playthrough' && o.env.STUDIO_LAND_PROBE === '1' && JSON.parse(o.env.STUDIO_ENGINE_TUNE).run.lanes.join() === 'T-1,T-2' && r.status === 'pass';
    return [ok, J({ cmd: s.calls[0]?.cmd, timeoutMs: o.timeoutMs, env: o.env, status: r.status })];
  });
  check('C3 gate 8b: {dir} is filled with the checkout the caller made; an exit code listed in noVerdict judges nobody (status none), any other non-zero is red', () => {
    const cfgD = { preLand: { playthrough: { command: 'play --repo {dir}', minutes: 1, noVerdict: [2] } } };
    const s2 = stub({ status: 2, stdout: 'no rules pack\n', stderr: '' });
    const s1 = stub({ status: 1, stdout: '[playthrough] FAIL boots to the menu\n', stderr: '' });
    const none = tp.runPlaythrough({ cfg: cfgD, branch: 'b', dir: '/tmp/co', cwd: T, lanes: ['T-1'], env: {}, run: s2.run });
    const red = tp.runPlaythrough({ cfg: cfgD, branch: 'b', dir: '/tmp/co', cwd: T, lanes: ['T-1'], env: {}, run: s1.run });
    return [s2.calls[0]?.cmd === 'play --repo /tmp/co' && none.status === 'none' && red.status === 'red' && red.failures.join() === 'boots to the menu', J({ cmd: s2.calls[0]?.cmd, none, red })];
  });
  check('C3 gate 9: exit 0 passes; exit 1 with the lines is red; a timeout is timeout; a branch with a space or quote is error and never runs', () => {
    const pass = ptRun('b1', stub({ status: 0, stdout: '', stderr: '' }).run);
    const redS = stub({ status: 1, stdout: '[playthrough] lane T-1\n[playthrough] FAIL boots to the menu\n', stderr: '' });
    const red = ptRun('b1', redS.run);
    const to = ptRun('b1', () => ({ error: { code: 'ETIMEDOUT' } }));
    const bad = stub({ status: 0, stdout: '', stderr: '' });
    const b1 = ptRun('my branch', bad.run);
    const b2 = ptRun('a"b', bad.run);
    const ok = pass.status === 'pass' && red.status === 'red' && red.failures.includes('boots to the menu') && J(red.redLanes) === '["T-1"]'
      && to.status === 'timeout' && b1.status === 'error' && b2.status === 'error' && bad.calls.length === 0;
    return [ok, J({ pass: pass.status, red, timeout: to.status, b1: b1.status, b2: b2.status, calls: bad.calls.length })];
  });

  // ---- C, D. defaults and the verify due (pure) ----
  check('C3 gate 10: twoPhaseOf defaults: revert auto, postPlay rest, one unverified; absent is off; revert propose stays', () => {
    const on = tp.twoPhaseOf({ twoPhase: { on: true } });
    const ok = on.revert === 'auto' && on.postPlay === 'rest' && on.maxUnverified === 1 && tp.twoPhaseOf({}).on === false
      && tp.twoPhaseOf({ twoPhase: { on: true, revert: 'propose' } }).revert === 'propose';
    return [ok, J({ on, off: tp.twoPhaseOf({}) })];
  });
  check('C3 gate 11: verifyDue: one unverified landing with maxUnverified 1 is due; with 2 and lanes queued it waits; with 2 and none queued it is due', () => {
    const st = { entries: [{ train: 't1', lanes: [{ task: 'T-1' }] }] };
    const due = (max, queued) => tp.verifyDue({ st, tp: { maxUnverified: max }, queued }).due;
    const a = due(1, 3);
    const b = due(2, 3);
    const c = due(2, 0);
    return [a === true && b === false && c === true, J({ a, b, c })];
  });

  // ---- E. the verified revert and its dependants, on made-up git repositories ----
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const G = (cwd, ...args) => spawnSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...ident } });
  const rev = (R, x) => String(G(R, 'rev-parse', x).stdout).trim();
  const treeHas = (R, c, f) => G(R, 'cat-file', '-e', `${c}:${f}`).status === 0;
  const commit = (R, msg) => { G(R, 'add', '-A'); G(R, 'commit', '-q', '--no-verify', '-m', msg); };
  // Lanes A, B (breaks bad.txt), C; with `shared`, B also adds shared.txt and C (based on B) changes it again.
  // Landed as first-parent merges on main, then a record commit. Returns { from, to, lanes }.
  const landing = (R, { shared = false }) => {
    fs.rmSync(R, { recursive: true, force: true });
    fs.mkdirSync(R, { recursive: true });
    G(R, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(R, 'base.txt'), 'base\n');
    commit(R, 'base');
    const mk = (b, start, files) => {
      G(R, 'checkout', '-q', '-b', b, start);
      for (const [f, t] of files) fs.writeFileSync(path.join(R, f), t);
      commit(R, `lane ${b}`);
    };
    mk('lane-a', 'main', [['a.txt', 'a\n']]);
    mk('lane-b', 'main', [['bad.txt', 'breaks the build\n'], ...(shared ? [['shared.txt', 'b\n']] : [])]);
    mk('lane-c', shared ? 'lane-b' : 'main', [['c.txt', 'c\n'], ...(shared ? [['shared.txt', 'c\n']] : [])]);
    G(R, 'checkout', '-q', 'main');
    const from = rev(R, 'main');
    const lanes = ['a', 'b', 'c'].map((x) => ({ task: `T-${x.toUpperCase()}`, agent: 'ag', branch: `lane-${x}`, head: rev(R, `lane-${x}`) }));
    for (const l of lanes) {
      G(R, 'checkout', '-q', 'main');
      G(R, 'merge', '-q', '--no-ff', '--no-edit', '--no-verify', '-m', `land ${l.task}`, l.branch);
    }
    fs.writeFileSync(path.join(R, 'LANDINGS.md'), 'record\n');
    commit(R, 'land: record');
    return { from, to: rev(R, 'main'), lanes };
  };
  const U = (rel) => JSON.stringify(pathToFileURL(path.join(dir, rel)).href);
  // A child process: the tick with a stand-in land run (red when the commit holds bad.txt) and the given checkRevert answer.
  const scenario = (R, ROOT, answer) => `
import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
import { recordLanding, twoPhaseTick, readState } from ${U('harness/two-phase.mjs')};
const R = ${JSON.stringify(R)}; const ROOT = ${JSON.stringify(ROOT)};
const L = JSON.parse(process.env.LANDED);
const g = (...a) => spawnSync('git', a, { cwd: R, encoding: 'utf8', windowsHide: true });
const told = []; const calls = []; const reopened = []; const logs = [];
const land = async ({ branch, env }) => {
  const c = g('rev-parse', 'refs/heads/' + branch).stdout.trim();
  const has = g('cat-file', '-e', c + ':bad.txt').status === 0;
  told.push({ only: env.STUDIO_LAND_ONLY, probe: env.STUDIO_LAND_PROBE });
  return { status: has ? 'red' : 'pass', text: '[post-land] ' + (has ? 'red' : 'green') + '\\n', report: null, failures: has ? ['Build.Win64'] : [] };
};
const checkRevert = async (a) => { calls.push(a); return ${JSON.stringify(answer)}; };
const deps = { land, checkRevert, reopen: (t, note) => { reopened.push({ t, note }); return true; } };
const log = (m) => logs.push(m);
recordLanding({ root: ROOT, engine: 'unity', repo: R, train: 'train1', from: L.from, to: L.to, lanes: L.lanes, text: '[land] merged\\n[post-land] deferred build\\n', log });
const t = await twoPhaseTick({ root: ROOT, engine: 'unity', cfg: { twoPhase: { on: true, maxUnverified: 1, revert: 'auto' }, rules: false }, repo: R, target: 'main', queued: 0, id: 'c3', log, deps, refPrefix: 'unity-train/' });
const st = readState(ROOT, 'unity');
console.log(JSON.stringify({ t, st: { n: st.entries.length, hold: st.hold, pending: st.pending ? { task: st.pending.task, why: st.pending.why } : null }, reopened, calls, told, logs }));
`;
  const ident2 = { ...ident };
  const runChild = (code, extra) => {
    const f = path.join(T, `probe-${Math.random().toString(36).slice(2)}.mjs`);
    fs.writeFileSync(f, code);
    const clean = {};
    for (const k of Object.keys(process.env)) if (/^STUDIO_/.test(k)) clean[k] = '';
    const r = spawnSync(process.execPath, [f], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, ...clean, ...ident2, ...extra } });
    const line = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(line); } catch { return { _raw: `${r.stdout || ''}${r.stderr || ''}`.slice(-1500) }; }
  };
  const readEvents = (f) => { try { return fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const runCase = (name, answer, shared = false) => {
    const R = path.join(T, name);
    const ev = path.join(T, `${name}-events.jsonl`);
    const L = landing(R, { shared });
    const before = rev(R, 'main');
    const r = runChild(scenario(R, path.join(T, `${name}-studio`), answer), { LANDED: J(L), AGENT_EVENTS_FILE: ev });
    const after = rev(R, 'main');
    const reverts = readEvents(ev).filter((e) => e.type === 'train.revert.auto');
    return { R, before, after, r, reverts, parent: after === before ? '' : rev(R, `${after}^`) };
  };

  check('C3 gate 12: a passing revert check takes B off main by a revert commit, reopens T-B, and emits one train.revert.auto', () => {
    const c = runCase('c12', { status: 'pass', checks: ['rules', 'compile'] });
    const ev = c.reverts[0]?.meta || {};
    const ok = c.after !== c.before && c.parent === c.before && !treeHas(c.R, c.after, 'bad.txt') && treeHas(c.R, c.after, 'a.txt') && treeHas(c.R, c.after, 'c.txt')
      && c.r.reopened?.length === 1 && c.r.reopened[0].t === 'T-B' && !c.r.st?.hold && c.reverts.length === 1
      && ev.culprit === 'T-B' && J(ev.checks) === '["rules","compile"]';
    return [ok, J({ before: c.before, after: c.after, reopened: c.r.reopened, reverts: c.reverts.length, meta: ev, t: c.r.t })];
  });
  check('C3 gate 13: a red revert check holds the trains with hold revert-red naming T-B; main does not move; nothing reopened', () => {
    const c = runCase('c13', { status: 'red', why: 'does not compile' });
    const ok = c.after === c.before && c.r.st?.hold?.kind === 'revert-red' && c.r.st.hold.task === 'T-B' && (c.r.reopened || []).length === 0
      && c.reverts.length === 0 && c.r.t?.go === false;
    return [ok, J({ hold: c.r.st?.hold, reopened: c.r.reopened, reverts: c.reverts.length, t: c.r.t })];
  });
  check('C3 gate 14: a revert check that gives no answer leaves main where it is, names T-B as pending, and stops the tick', () => {
    const c = runCase('c14', { status: 'error', why: 'no answer' });
    const ok = c.after === c.before && c.r.st?.pending?.task === 'T-B' && !c.r.st?.hold && c.r.t?.go === false && (c.r.reopened || []).length === 0;
    return [ok, J({ pending: c.r.st?.pending, hold: c.r.st?.hold, t: c.r.t })];
  });
  check('C3 gate 15: B and C (which changed shared.txt after it) come off in one revert commit; both are reopened; no hold', () => {
    const c = runCase('c15', { status: 'pass', checks: ['rules'] }, true);
    const reopenedTasks = (c.r.reopened || []).map((x) => x.t);
    const cNote = (c.r.reopened || []).find((x) => x.t === 'T-C')?.note || '';
    const ev = c.reverts[0]?.meta || {};
    const ok = c.after !== c.before && c.parent === c.before && !treeHas(c.R, c.after, 'bad.txt') && !treeHas(c.R, c.after, 'shared.txt')
      && !treeHas(c.R, c.after, 'c.txt') && treeHas(c.R, c.after, 'a.txt') && reopenedTasks.join() === 'T-B,T-C' && /T-B/.test(cNote)
      && !c.r.st?.hold && c.reverts.length === 1 && J(ev.with) === '["T-C"]';
    return [ok, J({ reopened: reopenedTasks, cNote: cNote.slice(0, 120), with: ev.with, hold: c.r.st?.hold, t: c.r.t, logs: c.r.logs })];
  });

  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the temp sweep */ }
}
