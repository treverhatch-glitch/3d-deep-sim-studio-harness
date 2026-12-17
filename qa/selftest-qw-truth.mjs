/**
 * qa/selftest-qw-truth.mjs — truth in telemetry: a cancelled run's red is `cancelled` (QW-U1217e), a red rules part gets a
 * verdict with its failing tests (QW-N8), the status post counts every builder and says when the last landing was (QW-N9),
 * and an automatic-start OFF cannot outlive its reason (QW-item18). Pure or on stand-in files under tmpRoot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOUR = 3600000;

export async function selftest({ dir, report, tmpRoot, root }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const real = root || process.env.UNIT_ROOT || dir;
  const ir = await imp('infra-red.mjs');
  const cn = await imp('train-cancel-note.mjs');
  const fixture = JSON.parse(fs.readFileSync(path.join(real, 'studio', 'handoff', 'replay', 'cancelled-reds-1217.json'), 'utf8'));
  const seen = [];
  const sig = (name, meta, o) => { seen.push({ name, meta, o }); return { name, meta }; };

  // ---- U-1217e
  const crash = 'Test host process crashed\nThe active test run was aborted';
  report('QW-U1217e: the same crash log without the cancel fact is infra_testhost, as before',
    ir.classifyRed({ tail: crash, exit: 1 }).cat === 'infra_testhost');
  const c = ir.classifyRed({ tail: crash, exit: 1, cancelled: true });
  report('QW-U1217e: the same log with { cancelled: true } is `cancelled`, never infra_*', c.cat === 'cancelled' && c.infra === false, JSON.stringify(c));
  const recorded = fixture.reds.map((r) => ({ was: r.fail_category, now: ir.partCategory({ status: 'error', notJudged: r.why, cancelled: true }),
    old: ir.partCategory({ status: 'error', notJudged: r.why }) }));
  report('QW-U1217e: the recorded cancelled reds (source: ' + fixture.source.reds.slice(0, 30) + ') were infra_testhost, and are cancelled now',
    recorded.length === fixture.expect.cancelledReds && recorded.every((r) => r.was === 'infra_testhost' && r.now === 'cancelled' && r.old === 'infra_testhost'),
    JSON.stringify(recorded));
  report('QW-U1217e: every recorded red belongs to a train a person cancelled',
    fixture.reds.every((r) => fixture.cancels.some((x) => x.train === r.train_id.replace(/-again$/, ''))));
  report('QW-U1217e: a cancelled red is not infra, is not retried and is charged to no lane',
    !ir.isInfraCat('cancelled') && ir.retryPlan({ cat: 'cancelled' }).retry === false && !ir.retryPlan({ cat: 'cancelled' }).label
      && ir.finalCategory({ cat: 'cancelled' }) === 'cancelled' && ir.finalCategory({ cat: 'lane_or_main' }) === 'lane_own');
  const rootC = path.join(tmpRoot, 'cancel-root');
  fs.mkdirSync(path.join(rootC, '.studio', 'train'), { recursive: true });
  fs.writeFileSync(cn.cancelFileOf(rootC, 'unity'), JSON.stringify({ train: 'tr-a', by: 'disp', why: 'restart', at: '2026-12-17T08:00:00Z' }));
  const f1 = cn.cancelFact(rootC, 'unity', 'tr-a');
  const f2 = cn.cancelFact(rootC, 'unity', 'tr-b');
  const f3 = cn.cancelFactFromEnv({ STUDIO_TRAIN_CANCEL: `${cn.cancelFileOf(rootC, 'unity')}|tr-a` });
  report('QW-U1217e: the cancel file names the cancelled train; another train is not cancelled',
    f1.cancelled && f1.by === 'disp' && f1.why === 'restart' && !f2.cancelled && f3.cancelled && !cn.cancelFactFromEnv({}).cancelled, JSON.stringify([f1, f2, f3]));
  cn.noteTrainCancelled({ engine: 'unity', train: 'tr-a', by: 'disp', why: 'restart', stage: 'rules' }, { signal: sig });
  const tc = seen.find((s) => s.name === 'train_cancelled');
  report('QW-U1217e: each cancel writes signal train_cancelled { engine, train, by, why, stage }',
    tc && tc.meta.engine === 'unity' && tc.meta.train === 'tr-a' && tc.meta.by === 'disp' && tc.meta.why === 'restart' && tc.meta.stage === 'rules', JSON.stringify(tc));

  // ---- N8
  const rv = await imp('rules-red-verdict.mjs');
  const kr = ['A.One', 'A.Two']; const fl = ['B.Flaky'];
  const v = (names) => rv.classifyRedRulesPart({ failingTests: names, knownRedSet: new Set(kr), flakySet: new Set(fl) });
  report('QW-N8: every failing test already red on the target is known-red, with the list each matched',
    v(['A.One', 'A.Two']).verdict === 'known-red' && v(['A.One']).lists['A.One'] === 'known-red');
  report('QW-N8: every failing test on the flaky list is flaky', v(['B.Flaky']).verdict === 'flaky' && v(['B.Flaky']).lists['B.Flaky'] === 'flaky');
  report('QW-N8: a mixed red (known and flaky, or one unlisted) is stop', v(['A.One', 'B.Flaky']).verdict === 'stop' && v(['A.One', 'C.New']).verdict === 'stop'
    && v(['A.One', 'C.New']).why.includes('1 of 2'));
  const none = v([]);
  report('QW-N8: a red with no test names is stop with reason red_without_test_names', none.verdict === 'stop' && none.reason === 'red_without_test_names');
  report('QW-N8: a dotted prefix matches the same test', rv.classifyRedRulesPart({ failingTests: ['Ns.Sub.A.One'], knownRedSet: kr }).verdict === 'known-red');
  const many = Array.from({ length: 30 }, (_, i) => `X.T${i}`);
  const big = v(many);
  const lines = []; const sigs = [];
  rv.noteRedVerdict({ engine: 'unity', train: 'TR', part: 'Career', result: big }, { log: (m) => lines.push(m), signal: (n, m) => sigs.push([n, m]) });
  report('QW-N8: one log line and signal rules_red_verdict { engine, train, part, verdict, why, failingTests (20), total }',
    lines.length === 1 && /verdict stop/.test(lines[0]) && sigs[0][0] === 'rules_red_verdict' && sigs[0][1].failingTests.length === 20
      && sigs[0][1].total === 30 && sigs[0][1].part === 'Career' && sigs[0][1].why === 'unlisted_failures', lines.join('|'));
  const rootN = path.join(tmpRoot, 'n8-root');
  fs.mkdirSync(path.join(rootN, '.studio', 'engine'), { recursive: true }); fs.mkdirSync(path.join(rootN, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(rootN, '.studio', 'engine', 'unity-target-red.json'), JSON.stringify({ reds: [{ tests: ['A.One'] }] }));
  fs.writeFileSync(path.join(rootN, 'studio', 'quarantine.json'), JSON.stringify([{ test: 'B.Flaky' }, { test: 'C.Off', status: 'proposed' }]));
  const lists = rv.redListsOf(rootN, 'unity');
  report('QW-N8: the lists come from the target-red record and the active quarantine entries',
    lists.knownRed.join() === 'A.One' && lists.flaky.join() === 'B.Flaky', JSON.stringify(lists));

  // ---- N9
  const st = await imp('status-truth.mjs');
  const hand = [{ role: 'engine-porter' }, { role: 'engine-porter' }, { role: 'engine-porter' }, { role: 'producer' }];
  const tf = st.truthFacts({ running: 0, target: 6, text: '0 of 6 builders busy' }, { workers: hand, events: [], now: 0 });
  report('QW-N9: three hand-started builders are counted (not "0 of 6")', tf.builders === 3 && tf.line.running === 3 && tf.line.text === '3 of 6 builders busy', JSON.stringify(tf));
  report('QW-N9: the Line Producer\'s higher count is kept', st.withAllBuilders({ running: 5, target: 6 }, 3).running === 5);
  const now = Date.parse('2026-12-17T10:00:00Z');
  const ev = [{ type: 'task.train.unity.landed', ts: '2026-12-17T07:55:00Z', task: 'X-1', meta: { lanes: ['X-1'] } }];
  report('QW-N9: the landed line carries the age of the last landing', st.landedAgeText(ev, now) === ' (last one 2 h ago)' && /no landing/.test(st.landedAgeText([], now)), st.landedAgeText(ev, now));
  const comm = await imp('communicator.mjs');
  const text = comm.statusText({ now, t0: now - 2 * HOUR, supRunning: true, workers: [], landed: ['X-1'], perHour: 0.5, landedAge: tf.landedAge, queue: [], held: [],
    blockers: [], engines: [], heldLines: [] });
  report('QW-N9: the Studio Status landed line shows the age', /Landed since \d\d:\d\d: 1 \(0.5\/h\) \(last one|Landed since .*\(no landing seen\)/.test(text), text.split('\n').find((l) => /^Landed/.test(l)));

  const hb = await imp('heartbeat.mjs');
  const dw = await imp('dispatcher-watch.mjs');
  const rootH = path.join(tmpRoot, 'hb-root');
  fs.mkdirSync(path.join(rootH, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(rootH, 'studio', 'game.json'), JSON.stringify({}));
  const w = { name: 'disp', staleMin: 30 };
  const t = (min) => new Date(now - min * 60000).toISOString();
  const quiet = [{ type: 'task.train.unity.cancelled', agent: 'disp', ts: t(40) }];
  const chat = [...quiet, { type: 'chat.reply', agent: 'communicator', ts: t(10), meta: { by: 'Disp' } }];
  const hired = [...quiet, { type: 'agent.session.start', agent: 'engine-porter-541', ts: t(11), meta: { hiredBy: 'disp', byHand: true } }];
  const silent = (events) => dw.silentNow(rootH, w, hb.lastBeat('disp', { events, root: rootH })?.at || 0, now);
  report('QW-N9: with no act for 40 min the dispatcher is silent (as before)', silent(quiet) === true);
  report('QW-N9: a chat reply by the dispatcher inside the period is not offline', silent(chat) === false);
  report('QW-N9: a builder the dispatcher started by hand is a heartbeat', silent(hired) === false);
  report('QW-N9: dispatcherState counts activityAt as a beat',
    dw.dispatcherState({ lastBeatAt: now - 3 * HOUR, activityAt: now - 10 * 60000, cronPeriodMs: 30 * 60000, now }) !== 'offline'
      && dw.dispatcherState({ lastBeatAt: now - 3 * HOUR, cronPeriodMs: 30 * 60000, now }) === 'offline');

  // ---- item 18
  const ex = await imp('auto-off-expiry.mjs');
  const status = (m) => (id) => m[id] || null;
  const at = (h) => new Date(now - h * HOUR).toISOString();
  const base = { off: true, by: 'hatch', at: at(2) };
  const x1 = ex.autoOffExpiry({ record: { ...base, why: 'K-5 main-red blocks trains' }, now, status: status({ 'K-5': 'done' }) });
  const x2 = ex.autoOffExpiry({ record: { ...base, why: 'K-5 main-red blocks trains' }, now, status: status({ 'K-5': 'open' }) });
  const x3 = ex.autoOffExpiry({ record: { ...base, why: 'later', untilTask: 'K-6' }, now, status: status({ 'K-6': 'done' }) });
  report('QW-item18: an OFF whose reason names a task expires when that task is done, and stays while it is open',
    x1.expired && x1.reason === 'task_done' && !x2.expired && x3.expired && x3.reason === 'task_done', JSON.stringify([x1, x2, x3]));
  const old = { off: true, by: 'hatch', at: at(25), why: '' };
  report('QW-item18: an OFF with no reason and no end expires after the maximum (24 h), not before',
    ex.autoOffExpiry({ record: old, now }).reason === 'max_hours' && !ex.autoOffExpiry({ record: { ...old, at: at(23) }, now }).expired);
  report('QW-item18: --keep does not expire; autoOffMaxHours 0 is never; a set maximum is used',
    !ex.autoOffExpiry({ record: { ...old, keep: true }, now }).expired && !ex.autoOffExpiry({ record: old, cfg: { autoOffMaxHours: 0 }, now }).expired
      && ex.autoOffExpiry({ record: { ...old, at: at(3) }, cfg: { autoOffMaxHours: 2 }, now }).expired);
  report('QW-item18: --hours (until) keeps its meaning', ex.autoOffExpiry({ record: { ...base, until: at(1) }, now }).reason === 'until'
    && !ex.autoOffExpiry({ record: { ...old, until: new Date(now + HOUR).toISOString() }, now }).expired);
  report('QW-item18: a task the board does not know never expires the OFF by task',
    !ex.autoOffExpiry({ record: { ...base, why: 'K-9 only' }, now, status: status({}) }).expired);

  const ctl = await imp('engine-train-control.mjs');
  const rootA = path.join(tmpRoot, 'auto-root');
  fs.mkdirSync(path.join(rootA, '.studio', 'train'), { recursive: true }); fs.mkdirSync(path.join(rootA, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(rootA, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { label: 'Unity' } } }));
  fs.writeFileSync(path.join(rootA, 'studio', 'DONE.md'), '- [x] **K-5** the fix\n');
  fs.writeFileSync(ctl.autoFile(rootA, 'unity'), JSON.stringify({ ...base, why: 'K-5 main-red blocks trains' }));
  const env = { PATH: process.env.PATH };
  const a1 = ctl.engineAutoState(rootA, 'unity', { env, now });
  fs.writeFileSync(ctl.autoFile(rootA, 'unity'), JSON.stringify({ ...old, keep: true }));
  const a2 = ctl.engineAutoState(rootA, 'unity', { env, now });
  fs.writeFileSync(ctl.autoFile(rootA, 'unity'), JSON.stringify(old));
  const a3 = ctl.engineAutoState(rootA, 'unity', { env, now });
  report('QW-item18: the automatic start reads the expiry (task done: on with expiry; keep: still off; old and no reason: on)',
    a1.on && a1.expiry?.reason === 'task_done' && !a2.on && a3.on && a3.expiry?.reason === 'max_hours', JSON.stringify([a1, a2, a3]));
  const events = []; const logs = []; const sigs2 = []; const removed = [];
  const r = ex.expireAutoOff({ root: rootA, engine: 'unity', label: 'Unity', file: ctl.autoFile(rootA, 'unity'), record: old, expiry: a3.expiry },
    { emit: (e) => events.push(e), log: (m) => logs.push(m), signal: (n, m) => sigs2.push([n, m]), rm: (f) => removed.push(f) });
  report('QW-item18: each expiry is removed, logged, an event, and signal auto_start_expired { engine, by, at, why, reason }',
    r.ok && removed.length === 1 && logs.length === 1 && events[0].type === 'task.train.unity.auto_on' && sigs2[0][0] === 'auto_start_expired'
      && sigs2[0][1].reason === 'max_hours' && sigs2[0][1].by === 'hatch' && sigs2[0][1].engine === 'unity' && 'at' in sigs2[0][1] && 'why' in sigs2[0][1], JSON.stringify(sigs2));
}
