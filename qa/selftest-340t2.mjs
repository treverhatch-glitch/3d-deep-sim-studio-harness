/**
 * qa/selftest-340t2.mjs — 3.40 (t2): STUDIO_FAILURE_CLASS (default off). With it on, every event that records a hold, a
 * drop, a deferral or a hand-back carries meta.class (code, machine, waiting, scope, person, unknown), written where
 * the harness knows the cause and never read from prose; the launch text names `--cause`; the digest counts by class.
 * A label decides nothing: the same scenario gives the same holds, drops, queue and exit codes with it on and off.
 * The scenario is the small studio of qa/selftest-259a.mjs (a check that fails on a note that says BROKEN).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf, gitAsT as g, out, queueDoneOf, queueTasksOf, writeIn as write } from './kit.mjs';

export async function selftest340T2({ dir, run, report, tmpRoot }) {
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const guard = async (name, fn) => { try { const [ok, detail] = await fn(); report(name, Boolean(ok), ok ? '' : String(detail || '').slice(0, 3000)); } catch (e) { report(name, false, String(e?.stack || e).slice(0, 1500)); } };
  const url = (rel) => pathToFileURL(path.join(dir, rel)).href;
  const base = { STUDIO_DONE_QUEUE: '0', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_MAIN_ROOT: '', STUDIO_PROTECT_BASE: '', GITHUB_BASE_REF: '', STUDIO_GAME: 'demo', STUDIO_REACHABILITY: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_DONE_REUSE_VERIFY: '', STUDIO_GATE_INCOMING_FILE: '', STUDIO_GATE_PRIORITY: '', STUDIO_GATE_CHANGED: '', STUDIO_GATE_PATHS: '', STUDIO_TRAIN: '', STUDIO_HOOKS_CHECK: 'on', STUDIO_LANE_LIVE_MIN: '0', STUDIO_COMPACT_OUTPUT: '', STUDIO_FAILURE_CLASS: '', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340t2-${process.pid}.pem`), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const bc = await import(url('harness/breaker.mjs'));
  const dg = await import(url('harness/digest.mjs'));
  const ON = { STUDIO_FAILURE_CLASS: 'on' };
  const OFF = { STUDIO_FAILURE_CLASS: 'off' };
  const has = (o, k) => Boolean(o) && typeof o === 'object' && k in o;

  // ---- the studio (as selftest-259a) ----
  write(dir, 'studio/gates.json', `${JSON.stringify({ gates: [
    { id: 'protected', command: 'node qa/protected-check.mjs', required: true, lite: true },
    { id: 'secrets', command: 'node scripts/secret-scan.mjs', required: true, lite: true },
    { id: 'hooks', command: 'node harness/hook-stamp.mjs check', required: true, lite: true, cache: false },
    { id: 'game', command: 'node harness/game-gates.mjs', required: true, lite: true, cache: false },
  ] }, null, 2)}\n`);
  write(dir, 'game/demo/studio.gates.json', `${JSON.stringify({ gates: [{ id: 'check', command: 'node game/demo/check.mjs' }] }, null, 2)}\n`);
  write(dir, 'game/demo/check.mjs', [
    "import fs from 'node:fs'; import path from 'node:path';",
    "const d = 'game/demo/notes';",
    "const bad = fs.existsSync(d) ? fs.readdirSync(d).filter((f) => fs.readFileSync(path.join(d, f), 'utf8').includes('BROKEN')) : [];",
    "if (bad.length) { console.error(`FAIL notes: ${bad.map((f) => `${f}: ${fs.readFileSync(path.join(d, f), 'utf8').split('\\n').find((l) => l.includes('BROKEN'))}`).join('; ')}`); process.exit(1); }",
    "console.log('notes ok');", ''].join('\n'));
  write(dir, 'game/demo/notes/seed.md', '# Seed\n');
  for (const tag of ['off', 'on']) write(dir, `game/demo/notes/shared-${tag}.md`, '# Shared\n\nline one\n');
  g(dir, 'init', '-q', '-b', 'main'); g(dir, 'config', 'core.autocrlf', 'false');
  g(dir, 'add', '-A'); g(dir, 'commit', '-qm', 'studio', '--no-verify');
  g(dir, 'config', 'core.hooksPath', 'scripts/hooks');

  const laneProbe = path.join(tmpRoot, `lane-340t2-${process.pid}.mjs`);
  fs.writeFileSync(laneProbe, `import { createLaneCopy } from ${JSON.stringify(url('harness/worktree.mjs'))};\nconsole.log(JSON.stringify(createLaneCopy(process.argv[2], { task: process.argv[3] })));\n`);
  const pauseProbe = path.join(tmpRoot, `pause-340t2-${process.pid}.mjs`);
  fs.writeFileSync(pauseProbe, `import { pauseTask } from ${JSON.stringify(url('harness/task.mjs'))};\nconst r = pauseTask(process.argv[2], process.argv[3], process.argv[4], { force: true, ...JSON.parse(process.argv[5] || '{}') });\nconsole.log(JSON.stringify({ ok: Boolean(r) && !r.error }));\n`);

  // One run of the scenario with its own events file: { evs, codes, main, queue, holds }.
  const scenario = async (tag, extraEnv) => {
    const events = path.join(dir, '.studio', `events-340t2-${tag}.jsonl`);
    const env = { ...base, ...extraEnv, AGENT_EVENTS_FILE: events };
    const evs = eventsOf(events);
    const addTask = (title) => (out(run(dir, `node harness/task.mjs add "${title}" --role builder --priority P1`, env)).match(/"id": "(T-\d+)"/) || [])[1];
    const lane = (agent, title, rel, text) => {
      const id = addTask(title);
      run(dir, `node "${laneProbe}" ${agent} ${id}`, env);
      const ld = path.join(dir, '.lanes', agent);
      const as = { ...env, STUDIO_MAIN_ROOT: dir, STUDIO_LOCK_OWNER: agent };
      const st = run(ld, `node harness/task.mjs start ${id} --agent ${agent}`, as);
      write(ld, rel, text); g(ld, 'add', rel);
      const c = spawnSync('git', ['commit', '-qm', `${id}: ${title}`], { windowsHide: true, cwd: ld, encoding: 'utf8', env: { ...process.env, ...as } });
      return { id, agent, dir: ld, as, ok: fs.existsSync(ld) && st.status === 0 && c.status === 0 };
    };
    const queueIt = queueDoneOf(run);
    const train = () => run(dir, 'node harness/task.mjs train --by tester', env);
    const good = lane(`t2-good-${tag}`, `Docs: good ${tag}`, `game/demo/notes/good-${tag}.md`, '# Good\n');
    const bad = lane(`t2-bad-${tag}`, `Docs: bad ${tag}`, `game/demo/notes/bad-${tag}.md`, '# Bad\n\nBROKEN: timeout, out of memory, licence expired\n');
    queueIt(good); queueIt(bad);
    const codes = [train().status];
    const e = lane(`t2-e-${tag}`, `Docs: e ${tag}`, `game/demo/notes/shared-${tag}.md`, '# Shared\n\nline one, as e says\n');
    const f = lane(`t2-f-${tag}`, `Docs: f ${tag}`, `game/demo/notes/shared-${tag}.md`, '# Shared\n\nline one, as f says\n');
    queueIt(e); queueIt(f);
    codes.push(train().status, train().status);
    const names = { [good.id]: 'good', [bad.id]: 'bad', [e.id]: 'e', [f.id]: 'f' };
    const holds = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'task-holds.json'), 'utf8')); } catch { return {}; } })();
    const q = queueTasksOf(dir)().map((t) => names[t] || t);
    const mainHas = (rel) => g(dir, 'cat-file', '-e', `main:${rel}`).status === 0;
    return { ok: [good, bad, e, f].every((l) => l.ok), evs: evs(), names, codes, queue: q, mainFiles: ['good', 'bad', 'shared'].map((n) => mainHas(`game/demo/notes/${n}-${tag}.md`) && g(dir, 'show', `main:game/demo/notes/${n}-${tag}.md`).stdout.length), holdKeys: Object.keys(holds.tasks || holds).map((t) => names[t] || t).sort(), tasks: { good: good.id, bad: bad.id, e: e.id, f: f.id } };
  };
  const trainEv = (s, re) => s.evs.filter((x) => re.test(x.type) && s.names[x.task]);
  const sig = (s, { keepClass = false } = {}) => s.evs.filter((x) => /^task\.(train\.|paused)/.test(x.type)).map((x) => ({ t: x.type, task: s.names[x.task] || null, st: x.status || null, cause: x.meta?.cause ?? null, hb: x.meta?.handBackCause ?? null, keys: Object.keys(x.meta || {}).filter((k) => keepClass || k !== 'class').sort().join(',') }));

  const off = await scenario('off', OFF);
  const on = await scenario('on', ON);
  const offDrops = trainEv(off, /^task\.train\.dropped$/);
  const onDrops = trainEv(on, /^task\.train\.dropped$/);
  const onDefer = trainEv(on, /^task\.train\.deferred$/);
  const onPaused = trainEv(on, /^task\.paused$/);
  const cls = (list, who) => list.filter((x) => on.names[x.task] === who).map((x) => x.meta?.class);

  // g1: the harness's own records get their class from what it knows.
  await guard('3.40 (t2-1) switch on: the train\'s own records carry meta.class: a lane red with the batch (drop, its note full of "timeout", "out of memory" and "licence") is code, a lane that conflicts with main is code, a lane left for the next train is waiting, and the hand-back of the red lane is code (fails before this change: no meta.class)', () => [
    off.ok && on.ok && J(cls(onDrops, 'bad')) === '["code"]' && J(cls(onDrops, 'f')) === '["code"]' && J(cls(onDefer, 'f')) === '["waiting"]' && J(cls(onPaused, 'bad')) === '["code"]' && J(cls(onPaused, 'f')) === '["code"]',
    J({ ok: [off.ok, on.ok], drops: onDrops.map((x) => [on.names[x.task], x.meta]), defer: onDefer.map((x) => [on.names[x.task], x.meta]), paused: onPaused.map((x) => [on.names[x.task], x.meta]) })]);

  // g1 (fixtures): the records only an engine train or a time-out writes, through the one function that labels them.
  const fx = (type, meta, klass) => bc.classMeta?.(type, meta, klass, ON);
  await guard('3.40 (t2-1b) switch on: an infrastructure abort (a train drop with infra), a conflict drop, an own-test hold (a drop for the lane\'s own tests), a lane queued behind a train, and a task over its budget each get their class from structured fields: machine, code, code, waiting, scope; a tier C hold is person, a train that stalled twice holds as machine (fails before this change: no classMeta)', () => {
    const got = [fx('task.train.unity.dropped', { cause: 'infra', infra: true }), fx('task.train.dropped', { cause: 'conflict' }), fx('task.train.unity.dropped', { cause: 'own-tests' }), fx('task.train.unity.deferred', {}), fx('task.budget', { spend: 1 }), fx('task.train.held', { tier: 'C', why: 'x' }), fx('task.train.held', { tier: 'B', why: 'stalled' }, 'machine')].map((x) => x?.class);
    return [J(got) === '["machine","code","code","waiting","scope","person","machine"]', J(got)];
  });
  await guard('3.40 (t2-1c) a hand-back the harness made when a claim ran out (pauseTask with klass machine) carries class machine with the switch on, and no class with it off (fails before this change)', () => {
    const mk = (tag, env) => {
      const ev = path.join(dir, '.studio', `events-340t2-claim-${tag}.jsonl`); const e = { ...base, ...env, AGENT_EVENTS_FILE: ev };
      const id = (out(run(dir, 'node harness/task.mjs add "Docs: claim" --role builder --priority P1', e)).match(/"id": "(T-\d+)"/) || [])[1];
      run(dir, `node harness/task.mjs start ${id} --agent claim-${tag}`, e);
      run(dir, `node "${pauseProbe}" ${id} watch "The claim ran out." ${JSON.stringify(JSON.stringify({ klass: 'machine' }))}`, e);
      return eventsOf(ev)().filter((x) => x.type === 'task.paused' && x.task === id);
    };
    const a = mk('on', ON); const b = mk('off', OFF);
    return [a.length === 1 && a[0].meta?.class === 'machine' && b.length === 1 && !has(b[0].meta, 'class'), J({ a: a.map((x) => x.meta), b: b.map((x) => x.meta) })];
  });

  // g2: an agent's hand-back takes its class from --cause, else unknown.
  const handBack = (tag, flags, env = ON) => {
    const ev = path.join(dir, '.studio', `events-340t2-hb-${tag}.jsonl`); const e = { ...base, ...env, AGENT_EVENTS_FILE: ev };
    const id = (out(run(dir, `node harness/task.mjs add "Docs: hb ${tag}" --role builder --priority P1`, e)).match(/"id": "(T-\d+)"/) || [])[1];
    run(dir, `node harness/task.mjs start ${id} --agent hb-${tag}`, e);
    const r = run(dir, `node harness/task.mjs pause ${id} --agent hb-${tag} --note "please ask the owner about the timeout" ${flags}`, e);
    return { r, ev: eventsOf(ev)().filter((x) => x.type === 'task.paused' && x.task === id) };
  };
  await guard('3.40 (t2-2) switch on: task pause --cause env/blocked/train/scope gives machine/waiting/waiting/scope, --cause other and no --cause give unknown (a note that says "ask" and "timeout" decides nothing)', () => {
    const rows = ['env', 'blocked', 'train', 'scope', 'other', ''].map((c) => handBack(`c${c || 'none'}`, c ? `--cause ${c}` : ''));
    const got = rows.map((x) => x.ev[0]?.meta?.class);
    return [J(got) === '["machine","waiting","waiting","scope","unknown","unknown"]' && rows.every((x) => x.r.status === 0), J({ got, st: rows.map((x) => x.r.status), say: rows.map((x) => out(x.r).slice(-160)) })];
  });

  // g3: the launch text (one start time for every build of it: since 3.70 its last line is the session's clock).
  const ag = await import(url('harness/agent.mjs'));
  const prompt = (env) => { const was = process.env.STUDIO_FAILURE_CLASS; if (env) process.env.STUDIO_FAILURE_CLASS = env; else delete process.env.STUDIO_FAILURE_CLASS; try { const p = ag.sessionPromptParts({ role: 'builder', agent: 'b-1', model: 'm', task: 'T-001', now: 1796731200000 }); return `${p.stable}\n${p.volatile}`; } finally { if (was === undefined) delete process.env.STUDIO_FAILURE_CLASS; else process.env.STUDIO_FAILURE_CLASS = was; } };
  const pOff = prompt('off'); const pUnset = prompt(''); const pOn = prompt('on'); const pOff2 = prompt('0');
  const hint = pOn.split('\n').filter((l) => /pass --cause/.test(l));
  await guard('3.40 (t2-3) the launch text names --cause with its values (env, scope, blocked, train, other) in one line only with the switch on; with it off or 0 the text is unchanged, and unset is as on (fails before this change: no line)', () => [
    hint.length === 1 && /env/.test(hint[0]) && /scope/.test(hint[0]) && /blocked/.test(hint[0]) && /train/.test(hint[0]) && /other/.test(hint[0]) && !/pass --cause/.test(pOff) && pUnset === pOn && pOff === pOff2 && pOn.replace(hint[0], '').replace(/\n\n+/g, '\n') === pOff.replace(/\n\n+/g, '\n'),
    J({ hint, same: pOff === pOff2, onLen: pOn.length, offLen: pOff.length })]);

  // g4: the digest line.
  const now = Date.parse('2026-12-08T12:00:00Z');
  const at = (h) => new Date(now - h * 3600000).toISOString();
  const fxEvents = [
    { type: 'task.paused', ts: at(1), task: 'T-1', meta: { class: 'code' } }, { type: 'task.paused', ts: at(2), task: 'T-2', meta: { cause: 'env' } }, { type: 'task.paused', ts: at(3), task: 'T-3', meta: {} },
    { type: 'task.train.dropped', ts: at(4), task: 'T-4', meta: { cause: 'conflict' } }, { type: 'task.train.held', ts: at(5), task: 'T-5', meta: { tier: 'C' } },
    { type: 'task.paused', ts: at(30), task: 'T-6', meta: { class: 'person' } }, { type: 'task.done', ts: at(1), task: 'T-7' },
  ];
  const line = String(bc.failureDigestLine?.(fxEvents, now));
  await guard('3.40 (t2-4) the digest line counts the last 24 hours by class (hand-backs, train holds and drops; older and other events left out) and says the share that is unknown (fails before this change: no failureDigestLine)', () => [
    /code 2/.test(line) && /machine 1/.test(line) && /person 1/.test(line) && /unknown 1/.test(line) && /20%/.test(line) && !/waiting/.test(line) && bc.failureDigestLine?.([], now) === '', J(line)]);
  const dOn = await dg.buildDigest({ now, events: fxEvents, root: dir, env: ON });
  const dOff = await dg.buildDigest({ now, events: fxEvents, root: dir, env: OFF });
  await guard('3.40 (t2-4b) buildDigest puts that line in the digest only with the switch on (fails before this change)', () => [/by class/.test(dOn.text) && !/by class/.test(dOff.text), J({ on: /by class/.test(dOn.text), off: /by class/.test(dOff.text) })]);

  // g5: failureClass on events of today's shape (no meta.class), from structured fields only.
  const fc = (type, meta, msg = '') => bc.failureClass?.({ type, meta, msg });
  const rows = [
    ['task.paused', { cause: 'env' }, 'machine'], ['task.paused', { cause: 'blocked' }, 'waiting'], ['task.paused', { cause: 'train' }, 'waiting'], ['task.paused', { cause: 'scope' }, 'scope'], ['task.paused', { cause: 'other' }, 'unknown'],
    ['task.paused', { cause: 'person' }, 'person'], ['task.paused', { cause: 'impossible' }, 'scope'], ['task.paused', { handBackCause: 'red' }, 'code'], ['task.paused', { handBackCause: 'conflict' }, 'code'], ['task.paused', { handBackCause: 'infra' }, 'machine'],
    ['task.paused', { handBackCause: 'red', cause: 'env' }, 'code'], ['task.paused', { reasonKey: 'abc' }, 'unknown'], ['task.paused', {}, 'unknown'],
    ['task.train.dropped', { cause: 'land-red' }, 'code'], ['task.train.dropped', { cause: 'conflict' }, 'code'], ['task.train.dropped', { cause: 'infra', infra: true }, 'machine'], ['task.train.unity.dropped', { cause: 'own-tests' }, 'code'], ['task.train.dropped', { cause: 'empty' }, 'scope'], ['task.train.dropped', {}, 'unknown'],
    ['task.train.held', { tier: 'C' }, 'person'], ['task.train.held', { tier: 'B', beta: true }, 'scope'], ['task.train.unity.held', { why: 'x', when: 'pick' }, 'waiting'], ['task.train.held', { tier: 'B' }, 'unknown'],
    ['task.train.deferred', {}, 'waiting'], ['task.train.unity.deferred', {}, 'waiting'], ['task.budget', {}, 'scope'], ['task.train.unity.dropped', { kind: 'licence', cause: 'x' }, 'machine'], ['task.train.red', { kind: 'busy' }, 'machine'],
    ['task.done', {}, 'unknown'], ['task.paused', { class: 'person', cause: 'env' }, 'person'],
  ];
  const bad = rows.filter(([t, m, want]) => fc(t, m) !== want).map(([t, m, want]) => [t, m, want, fc(t, m)]);
  await guard('3.40 (t2-5) failureClass(event) labels events of today\'s log (no meta.class) from event type, cause, handBackCause, tier, infra and INFRA kind; unknown when it cannot tell; a note that says "ask", "timeout" or "licence" changes nothing (fails before this change: no failureClass)', () => [
    !bad.length && fc('task.paused', {}, 'ask the owner; timeout; out of memory; licence') === 'unknown' && J(Object.keys(bc.FAILURE_CLASSES || {})) === '["code","machine","waiting","scope","person","unknown"]' && Object.values(bc.FAILURE_CLASSES || {}).every((x) => typeof x === 'string' && x.length > 8 && !x.includes('\n')),
    J(bad)]);

  // g-off: with the switch off nothing is different from today.
  await guard('3.40 (t2-off) switch off: no event of the scenario or of a hand-back carries meta.class; with it on every event has the same type, task, status, causes and meta keys as with it off, plus class only on the drops, deferrals and hand-backs (the old events are the same)', () => {
    const none = !off.evs.some((x) => has(x.meta, 'class')) && !handBack('off1', '--cause env', OFF).ev.some((x) => has(x.meta, 'class'));
    const a = J(sig(off)); const b = J(sig(on));
    const added = on.evs.filter((x) => has(x.meta, 'class')).every((x) => /^task\.(train\.(dropped|deferred|held)|paused)$/.test(x.type));
    return [none && a === b && added && on.evs.some((x) => has(x.meta, 'class')), J({ none, same: a === b, added, a: a.slice(0, 700), b: b.slice(0, 700) })];
  });

  // g-i1 (adversarial): a class is a label and decides nothing.
  await guard('3.40 (t2-i1) ADVERSARIAL: the same scenario (a good lane, a red lane, two lanes that conflict, three trains) with the switch on and off gives the same exit codes, the same lanes landed on main, the same queue, the same holds and the same drops, deferrals and hand-backs in the same order (a label that decided anything would change one of them)', () => {
    const state = (s) => J({ codes: s.codes, queue: s.queue, main: s.mainFiles.map((x) => Boolean(x)), holds: s.holdKeys, drops: trainEv(s, /^task\.train\.dropped$/).map((x) => s.names[x.task]), defers: trainEv(s, /^task\.train\.deferred$/).map((x) => s.names[x.task]), paused: trainEv(s, /^task\.paused$/).map((x) => s.names[x.task]) });
    const a = state(off); const b = state(on);
    return [a === b && J(off.mainFiles.map(Boolean)) === '[true,false,true]' && /"drops":\["bad","f"\]/.test(a), `${a}\n${b}`];
  });

  // g-i2 (adversarial): a red test is never machine on its words.
  await guard('3.40 (t2-i2) ADVERSARIAL: a lane whose failing check prints "timeout", "out of memory" and "licence" is code in every record (its drop, its hand-back), not machine; only the harness\'s own infrastructure detection (infra, an INFRA kind) makes machine', () => {
    const recs = [...onDrops, ...onPaused].filter((x) => on.names[x.task] === 'bad');
    const words = recs.some((x) => /timeout|out of memory|licen[cs]e/i.test(`${x.msg} ${JSON.stringify(x.meta)}`)) || /timeout/.test(fs.readFileSync(path.join(dir, 'studio', 'handoffs', `${on.tasks.bad}.md`), 'utf8'));
    return [recs.length >= 2 && recs.every((x) => x.meta?.class === 'code') && words && fc('task.train.dropped', { cause: 'land-red' }, 'out of memory timeout licence') === 'code' && fc('task.paused', { handBackCause: 'red' }, 'timeout') === 'code' && fc('task.train.dropped', { cause: 'land-red', infra: true }) === 'machine', J({ n: recs.length, words, c: recs.map((x) => x.meta?.class) })];
  });

  // g-i3 (adversarial): an agent cannot relabel a harness-made record.
  await guard('3.40 (t2-i3) ADVERSARIAL: --cause on a hand-back never changes the class of a record the train made: the train\'s drop and hand-back of the red lane stay code, a hand-back the harness labelled (handBackCause red) stays code even when --cause env comes with it, and failureClass of an event that has a class returns it', () => {
    const e = { ...base, ...ON, AGENT_EVENTS_FILE: path.join(dir, '.studio', 'events-340t2-i3.jsonl') };
    const id = (out(run(dir, 'node harness/task.mjs add "Docs: relabel" --role builder --priority P1', e)).match(/"id": "(T-\d+)"/) || [])[1];
    run(dir, `node harness/task.mjs start ${id} --agent i3`, e);
    run(dir, `node "${pauseProbe}" ${id} train "Not landed by merge train x: red" ${JSON.stringify(JSON.stringify({ handBackCause: 'red', fixedCause: 'env' }))}`, e);
    const p = eventsOf(e.AGENT_EVENTS_FILE)().filter((x) => x.type === 'task.paused' && x.task === id);
    const still = [...onDrops, ...onPaused].filter((x) => on.names[x.task] === 'bad').map((x) => x.meta?.class);
    return [p.length === 1 && p[0].meta?.class === 'code' && J(still) === '["code","code"]' && fc('task.paused', { class: 'code', cause: 'env' }) === 'code', J({ p: p.map((x) => x.meta), still })];
  });
}
