/**
 * qa/selftest-340q.mjs — 3.40 (q): a task's done-condition (STUDIO_DONE_GATE).
 *   A task may carry one done-condition, a command (task add --done-when, task done-when <ID>). With STUDIO_DONE_GATE=on
 *   a task that has one closes only after the harness ran it on the LANDED tree and it passed; else it stays open as
 *   "landed, done-condition failing". The landing itself is never undone or blocked. Unset: stored, not enforced.
 * Scaffolding: a studio copy with its own git and events file, as in qa/selftest-290a.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340Q({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `340q-studio-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/delegation.json', 'studio/approvals', 'studio/keys', 'studio/task-holds.json', 'studio/proposed.json', 'studio/engine', 'studio/game.json', 'studio/mode.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  write(S, 'studio/game.json', `${JSON.stringify({}, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  // An engine repository with its own target branch: the condition must run on ITS landed head (d5).
  const E = path.join(tmpRoot, `340q-engine-${process.pid}`);
  fs.mkdirSync(E, { recursive: true });
  g(E, 'init', '-q', '-b', 'main'); write(E, 'engine-only.txt', 'x\n'); g(E, 'add', '-A'); g(E, 'commit', '-qm', 'engine', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340q.jsonl');
  fs.writeFileSync(evFile, '');
  const base = {
    ...clean, ...ident, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: S, STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_WATCHDOG: 'off',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340q-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '',
  };
  const node = (args, extra = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, env: { ...base, ...extra }, encoding: 'utf8', timeout: 240000 });
  const task = (extra, ...a) => node(['harness/task.mjs', ...a], extra);
  const u = fileUrlOf(S);
  let pn = 0;
  const probe = (code, extra = {}) => {
    const f = path.join(S, `.probe-340q-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = node([f], extra);
    try { fs.rmSync(f, { force: true }); } catch { /* left for the sweep */ }
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const ON = { STUDIO_DONE_GATE: 'on' };
  const OFF = { STUDIO_DONE_GATE: 'off' };
  const FAIL = 'node -e "console.log(\'compare: first line\');console.log(\'compare: 3 rows differ\');process.exit(1)"';
  const PASS = 'node -e "process.exit(0)"';
  // One probe: file tasks, set their conditions as a person would (the holds), land them through closeTrainTask.
  const lands = (cases, extra) => probe(`import { spawnSync } from 'node:child_process';
const tm = await import(${u('harness/task.mjs')});
const th = await import(${u('harness/task-hold.mjs')});
const { readRecentEvents } = await import(${u('harness/event.mjs')});
const er = await import(${u('harness/engine-rules.mjs')});
const git = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8' }).stdout.trim();
const cases = ${JSON.stringify(cases)};
const res = {};
for (const c of cases) {
  const t = tm.addTask({ title: 'Docs: landed case ' + c.name, role: 'builder', priority: 'P2', agent: 'prod-1', meta: { promoted: true } });
  if (c.cmd) th.setHold(t.id, { doneWhen: { cmd: c.cmd, by: 'prod-1', at: new Date().toISOString() } });
  const repo = c.repo || null;
  const head = git(repo || '.', 'rev-parse', 'HEAD');
  const deps = tm.trainDeps({ markDoneRunning: async () => {}, clearDoneRunning: async () => {} }, { forDone: true });
  const t0 = Date.now();
  // An engine train with an engine record passes its rules check's checkout, as unity-train.mjs's close does.
  const checkout = c.engine ? { engine: c.engine, cfg: er.rulesConfig(c.engine, { repo, ref: 'main' }) || {}, make: er.rulesCheckout, remove: er.removeCheckout } : undefined;
  const close = deps.close({ task: t.id, agent: 'builder-x', head, note: '' }, { train: 'tr-' + c.name, head, record: null, ...(repo ? { repo, target: 'main', checkout } : {}) });
  const q = tm.parseNextQueue();
  const where = q.done.some((x) => x.id === t.id) ? 'done' : q.backlog.some((x) => x.id === t.id) ? 'backlog' : q.inProgress.some((x) => x.id === t.id) ? 'in-progress' : 'gone';
  const evs = readRecentEvents(50000).filter((e) => e.task === t.id);
  const pick = (type) => evs.filter((e) => e.type === type);
  res[c.name] = { id: t.id, head, ms: Date.now() - t0, close: { ok: close.ok, half: Boolean(close.half), message: close.message || null }, where,
    done: pick('task.done').length, pass: pick('task.done_condition').map((e) => e.meta), failed: pick('task.done_condition.failed').map((e) => ({ to: e.to, msg: e.msg, meta: e.meta })),
    dcAny: evs.filter((e) => /done_condition/.test(e.type)).length, other: evs.filter((e) => /train\\.(dropped|held)|close_failed|land.*red/.test(e.type)).length,
    failing: Boolean(th.readHolds()[t.id]?.doneFailing) };
}
console.log(JSON.stringify(res));`, extra);

  // ================= q-off: switch off, today's behaviour =================
  {
    const r = lands([{ name: 'offnone' }, { name: 'offfail', cmd: FAIL }], OFF);
    await guard('3.40 (q-off) STUDIO_DONE_GATE off: a landed task without a done-condition and one whose condition would fail both close exactly as today (one task.done each, no done_condition event, nothing kept open)', () => [
      r.offnone?.where === 'done' && r.offnone.done === 1 && r.offnone.dcAny === 0 && r.offfail?.where === 'done' && r.offfail.done === 1 && r.offfail.dcAny === 0 && r.offfail.failing === false,
      JSON.stringify(r)]);
  }
  // ================= d-off: --done-when stored, shown, not enforced; the help says so =================
  {
    const add = task(OFF, 'add', 'Docs: a stored condition', '--role', 'builder', '--done-when', PASS);
    const id = (out(add).match(/T-\d+/) || [])[0] || 'T-none';
    const show = task(OFF, 'show', id);
    const help = task(OFF, 'add');
    let shown = {};
    try { shown = JSON.parse(show.stdout); } catch { /* said below */ }
    await guard('3.40 (q-d-off) `task add --done-when "<command>"` is accepted and stored; `task show` prints it and says it is not enforced while STUDIO_DONE_GATE is off; the add usage names --done-when as stored but enforced at landing unless STUDIO_DONE_GATE=off (fails on 3.3x: unknown option --done-when)', () => [
      add.status === 0 && shown.doneWhen?.cmd === PASS && /not enforced/.test(String(shown.doneWhen?.enforced)) && /--done-when/.test(out(help)) && /STUDIO_DONE_GATE=off/.test(out(help)),
      JSON.stringify({ add: out(add).slice(-400), show: String(show.stdout).slice(0, 600), help: out(help).slice(-600) })]);
  }
  // ================= d1, d2, d3: the condition on the landed tree =================
  {
    const r = lands([{ name: 'fail', cmd: FAIL }, { name: 'pass', cmd: PASS }, { name: 'slow', cmd: 'node -e "setTimeout(() => {}, 120000)"' }, { name: 'missing', cmd: 'no-such-command-340q --x' }], { ...ON, STUDIO_DONE_GATE_MIN: '0.05' });
    const f = r.fail || {};
    const list = task(ON, 'list', '--all');
    await guard('3.40 (q-d1) STUDIO_DONE_GATE=on: a landed task whose condition exits 1 on the landed tree stays open (backlog, not done), the landing counts as landed (close ok), one task.done_condition.failed to the producer carries the first and last output lines and the head, and `task list --all` shows it as "landed, done-condition failing" (fails on 3.3x: it closed)', () => [
      f.where === 'backlog' && f.done === 0 && f.close?.ok === true && f.failed?.length === 1 && f.failed[0].to === 'producer' && f.failed[0].meta?.head === f.head
        && /first line/.test(String(f.failed[0].meta?.first)) && /3 rows differ/.test(String(f.failed[0].meta?.last)) && f.failing === true && new RegExp(`${f.id}[\\s\\S]{0,400}landed, done-condition failing`).test(String(list.stdout)),
      JSON.stringify({ f, list: String(list.stdout).slice(0, 800) })]);
    const p = r.pass || {};
    await guard('3.40 (q-d2) STUDIO_DONE_GATE=on: a condition that exits 0 on the landed tree closes the task as today plus one task.done_condition event (pass, seconds, the head it ran on) (fails on 3.3x: no such event)', () => [
      p.where === 'done' && p.done === 1 && p.pass?.length === 1 && p.pass[0].pass === true && Number.isFinite(p.pass[0].seconds) && p.pass[0].head === p.head && p.failed?.length === 0,
      JSON.stringify(p)]);
    const s = r.slow || {};
    const m = r.missing || {};
    await guard('3.40 (q-d3) a condition that runs over STUDIO_DONE_GATE_MIN and one whose command does not exist both leave the task open with a failed event marked "could not run" (never a pass) (fails on 3.3x: both closed)', () => [
      s.where === 'backlog' && s.done === 0 && s.failed?.length === 1 && s.failed[0].meta?.couldNotRun === true && /could not run/.test(s.failed[0].msg) && s.ms < 100000
        && m.where === 'backlog' && m.done === 0 && m.failed?.length === 1 && m.failed[0].meta?.couldNotRun === true,
      JSON.stringify({ s, m })]);
  }
  // ================= d4: the agent working the task cannot change its condition =================
  {
    const add = task({}, 'add', 'Docs: a guarded condition', '--role', 'builder', '--done-when', FAIL);
    const id = (out(add).match(/T-\d+/) || [])[0] || 'T-none';
    const asWorker = task({ STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-s7' }, 'done-when', id, PASS, '--by', 'builder-s7');
    const clearWorker = task({ STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-s7' }, 'done-when', id, '--clear', '--by', 'builder-s7');
    const claim = node(['harness/lock.mjs', 'claim', `task:${id}`, '--owner', 'claude-q']);
    const asHolder = task({ STUDIO_LOCK_OWNER: 'claude-q' }, 'done-when', id, PASS, '--by', 'claude-q');
    const asProducer = task({ STUDIO_ROLE: 'producer', STUDIO_LOCK_OWNER: 'prod-1' }, 'done-when', id, PASS, '--by', 'prod-1');
    const r = probe(`const th = await import(${u('harness/task-hold.mjs')}); const { readRecentEvents } = await import(${u('harness/event.mjs')});
console.log(JSON.stringify({ hold: th.readHolds()[${JSON.stringify(id)}]?.doneWhen || null, refused: readRecentEvents(50000).filter((e) => e.task === ${JSON.stringify(id)} && e.type === 'task.done_condition.refused').length, set: readRecentEvents(50000).filter((e) => e.task === ${JSON.stringify(id)} && e.type === 'task.done_condition.set').map((e) => e.agent) }));`);
    await guard('3.40 (q-d4) a worker session and the agent that holds the task\'s claim are refused (exit 1, one task.done_condition.refused each) when they change or clear its done-condition; a Producer session changes it and that is logged (task.done_condition.set) (fails on 3.3x: no such command)', () => [
      asWorker.status === 1 && clearWorker.status === 1 && claim.status === 0 && asHolder.status === 1 && asProducer.status === 0 && r.refused === 3 && r.hold?.cmd === PASS && r.hold?.by === 'prod-1' && r.set?.includes('prod-1'),
      JSON.stringify({ r, w: out(asWorker).slice(-300), c: out(clearWorker).slice(-200), h: out(asHolder).slice(-300), p: out(asProducer).slice(-300), claim: out(claim).slice(-200) })]);
  }
  // ================= d5: an engine landing =================
  {
    const r = lands([{ name: 'eng', repo: E, cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'engine-only.txt\') ? 1 : 0)"' }, { name: 'engok', repo: E, cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'engine-only.txt\') ? 0 : 1)"' }], ON);
    const e = r.eng || {};
    const k = r.engok || {};
    await guard('3.40 (q-d5) an engine-train landing whose condition fails on the engine target\'s landed head lands the lane (close ok, nothing dropped or held) and leaves the task open with the failed event naming that head; the same condition reading the engine tree passes there (it ran in the engine repository, not the studio) (fails on 3.3x: it closed)', () => [
      e.close?.ok === true && e.other === 0 && e.where === 'backlog' && e.done === 0 && e.failed?.[0]?.meta?.head === e.head && k.where === 'done' && k.pass?.[0]?.head === k.head,
      JSON.stringify(r)]);
  }
  // ================= adversarial =================
  {
    // d-i1: the gate on; an agent forces a done (done-check skipped) on a task whose condition fails.
    const add = task({}, 'add', 'Docs: a forced close', '--role', 'builder');
    const id = (out(add).match(/T-\d+/) || [])[0] || 'T-none';
    probe(`const th = await import(${u('harness/task-hold.mjs')}); th.setHold(${JSON.stringify(id)}, { doneWhen: { cmd: ${JSON.stringify(FAIL)}, by: 'prod-1', at: new Date().toISOString() } }); console.log('{}');`);
    const AG = { ...ON, STUDIO_LOCK_OWNER: 'claude-f', STUDIO_DONE_GAME_GATES: 'skip', STUDIO_DONE_UNCOMMITTED: 'allow' };
    node(['harness/lock.mjs', 'claim', `task:${id}`, '--owner', 'claude-f']);
    const forced = task(AG, 'done', id, '--agent', 'claude-f', '--force', '--reason', 'the check cannot run on this machine today');
    const r = probe(`const tm = await import(${u('harness/task.mjs')}); const { readRecentEvents } = await import(${u('harness/event.mjs')});
const q = tm.parseNextQueue(); const evs = readRecentEvents(50000).filter((e) => e.task === ${JSON.stringify(id)});
console.log(JSON.stringify({ done: q.done.some((t) => t.id === ${JSON.stringify(id)}), doneEv: evs.filter((e) => e.type === 'task.done').length, failed: evs.filter((e) => e.type === 'task.done_condition.failed').length }));`);
    await guard('3.40 (q-d-i1) with STUDIO_DONE_GATE=on, `task done --force --reason` by an agent on a task whose done-condition fails does not close it: exit non-zero, no task.done, one failed event (fails on 3.3x: --force closed it)', () => [
      forced.status !== 0 && r.done === false && r.doneEv === 0 && r.failed === 1,
      JSON.stringify({ r, forced: out(forced).slice(-600) })]);
  }
  {
    // d-i2: the condition passes only with an untracked file in the main checkout (where a lane's or a naive run would look).
    write(S, 'only-uncommitted-340q.txt', 'x\n');
    const r = lands([{ name: 'dirty', cmd: 'node -e "process.exit(require(\'fs\').existsSync(\'only-uncommitted-340q.txt\') ? 0 : 1)"' }], ON);
    fs.rmSync(path.join(S, 'only-uncommitted-340q.txt'), { force: true });
    const d = r.dirty || {};
    await guard('3.40 (q-d-i2) the condition runs on the landed head, not on a working folder: a condition that holds only with an uncommitted file does not close the task (fails on 3.3x: it closed)', () => [
      d.where === 'backlog' && d.done === 0 && d.failed?.length === 1, JSON.stringify(d)]);
  }
  {
    // d-i3: one train lands two lanes; one fails its condition. Both count as landed, nothing is red, held or dropped.
    const r = lands([{ name: 'redcond', cmd: FAIL }, { name: 'plain' }], ON);
    await guard('3.40 (q-d-i3) a failing done-condition never marks the landing red and never holds or drops another lane: both lanes of one train close ok (landed), the plain one closes, the failing one stays open, and no drop, hold or close_failed event is written (fails on 3.3x: the failing one closed)', () => [
      r.redcond?.close?.ok === true && r.plain?.close?.ok === true && r.plain.where === 'done' && r.redcond.where === 'backlog' && r.redcond.other === 0 && r.plain.other === 0,
      JSON.stringify(r)]);
  }
  {
    // d6: an engine whose rules.paths names one folder: its done-condition sees the rules check's sparse checkout.
    const E2 = path.join(tmpRoot, `340q-engine2-${process.pid}`);
    fs.mkdirSync(E2, { recursive: true });
    g(E2, 'init', '-q', '-b', 'main'); write(E2, 'Assets/Rules/rule.txt', 'r\n'); write(E2, 'Other/outside.txt', 'o\n'); g(E2, 'add', '-A'); g(E2, 'commit', '-qm', 'engine', '--no-verify');
    write(S, 'studio/game.json', `${JSON.stringify({ engines: { eng: { folder: E2, rules: { test: 'node -e "process.exit(0)"', paths: ['Assets/Rules'] } } } }, null, 2)}\n`);
    const has = (f) => `require('fs').existsSync('${f}')`;
    const r = lands([{ name: 'sparse', repo: E2, engine: 'eng', cmd: `node -e "process.exit(${has('Assets/Rules/rule.txt')} && !${has('Other/outside.txt')} ? 0 : 1)"` }, { name: 'outside', repo: E2, engine: 'eng', cmd: `node -e "process.exit(${has('Other/outside.txt')} ? 0 : 1)"` }], ON);
    write(S, 'studio/game.json', `${JSON.stringify({}, null, 2)}\n`);
    try { fs.rmSync(E2, { recursive: true, force: true }); } catch { /* the sweep takes it */ }
    const ut = fs.readFileSync(path.join(S, 'harness', 'unity-train.mjs'), 'utf8');
    const sp = r.sparse || {};
    const o = r.outside || {};
    await guard('3.40 (q-d6) an engine with rules.paths: the done-condition runs in the rules check\'s sparse checkout of the landed head: the folder rules.paths names is there and a file outside it is not (that condition passes and closes the task); a condition that needs the outside file fails as "exited with 1", not as a pass and not as "could not run" and the engine train\'s close passes its rules config and rulesCheckout (fails before: a full checkout, both inverted)', () => [
      /deps\.close\(lane, \{[^}]*checkout: \{ engine, cfg: rcfg \|\| \{\}, make: rulesCheckout, remove: removeCheckout \}/.test(ut) && sp.where === 'done' && sp.pass?.[0]?.head === sp.head && o.where === 'backlog' && o.done === 0 && o.failed?.length === 1 && o.failed[0].meta?.couldNotRun === false && /exited with 1/.test(String(o.failed[0].meta?.why)),
      JSON.stringify(r)]);
  }
  try { fs.rmSync(E, { recursive: true, force: true }); } catch { /* the sweep takes it */ }
}
