/**
 * qa/selftest-qw-slow-part.mjs: H-1218f, one slow part of a rules check (unit qw-slow-part). The limit of a check is
 * sized to the game's own record and to the machine's load (harness/rules-limits.mjs); parts that ran out of time run
 * once more by themselves and the green parts are kept (harness/rules-finish.mjs); a check that still has no verdict
 * is an alert with the land run's extra cost from the studio's record. The replay reads
 * studio/handoff/replay/slow-part-1218.json (the PC's logs of 18 Dec); what a check derives from it is modelled.
 * The last part runs the real parts runner on stand-in commands (node files).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fwd } from './kit.mjs';

const J = (x) => JSON.stringify(x);
const CAREER = 'FullyQualifiedName~Career&FullyQualifiedName!~CareerPlaythrough';

export async function selftest({ dir, report, tmpRoot, root }) {
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const lim = await imp('harness/rules-limits.mjs');
  const fin = await imp('harness/rules-finish.mjs');
  const fx = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'handoff', 'replay', 'slow-part-1218.json'), 'utf8'));
  const check = (name, ok, detail) => report(name, Boolean(ok), ok ? '' : String(detail).slice(0, 3000));
  limits({ lim, fx, check, dir });
  replay({ lim, fin, fx, check, dir });
  refusals({ fin, check, dir, tmpRoot });
  alert({ fin, fx, check, dir });
  await realRunner({ fin, check, dir, tmpRoot });
}

const median = (xs) => [...xs].sort((a, b) => a - b)[xs.length >> 1];

/** D: the limit follows the suite, the longest part and the load; a studio's own number and a new game are left alone. */
function limits({ lim, fx, check, dir }) {
  const sigs = [];
  const deps = (factor, why = 'CPU 85% busy') => ({ loadNow: () => ({ factor, why }), signal: (n, m) => sigs.push({ n, m }) });
  const S = lim.limitSettings(undefined);
  check('H-1218f D: rules.limits defaults: load on, 3 x the longest part, no fixed floor, 120 min ceiling, second run on at 2 x; false turns all of it off',
    S.load && S.poleTimes === 3 && S.floorMin === 0 && S.capMin === 120 && S.finish && S.finishTimes === 2 && S.finishMaxParts === null
      && !lim.limitSettings(false).load && !lim.limitSettings(false).finish && lim.limitSettings(false).poleTimes === 0, J(S));
  const set = { min: 55, set: true, why: 'engines.unity.rules.timeoutMin, the studio\'s' };
  const kept = lim.runLimit(set, { root: dir, engine: 'unity', cfg: {}, parts: [{ filter: 'A', usual: 5000 }], deps: deps(3) });
  check('H-1218f D: a limit the studio set itself stands as it is, whatever the load', kept === set, J(kept));
  // A game that starts from nothing: no record of any part, a quiet machine.
  const fresh = { min: 30, set: false, why: 'the default 30 min' };
  const small = lim.runLimit(fresh, { root: dir, engine: 'unity', cfg: {}, parts: [{ filter: 'A' }, { filter: 'B' }], usual: () => null, deps: deps(1) });
  check('H-1218f D: a new game with nothing on record keeps the default limit on a quiet machine, and nothing is logged', small.min === 30 && !sigs.length, J({ small, sigs }));
  // The PC's record of 18 Dec: 1.5 x the longest pass was 30.38 min; the longest part usually takes about 20.7 min.
  const t = fx.trains[0];
  const usualOf = (f) => (f === CAREER ? median(fx.usualSeconds[CAREER].runs) : f === 'POLE' ? median(Object.values(fx.usualSeconds)[1].runs) : 100);
  const parts = [{ filter: CAREER }, { filter: 'POLE' }, { filter: 'X' }];
  const base = { min: t.limitMin, set: false, why: t.limitWhy };
  const logs = [];
  const big = lim.runLimit(base, { root: `${dir}-a`, engine: 'unity', cfg: {}, parts, usual: usualOf, log: (m) => logs.push(m), deps: deps(1) });
  check('H-1218f D: the big game\'s limit is 3 x the usual time of its longest part (62.05 min here), not the 30.38 min that cut the 30-min part off; the log and rules_limit say why (fails before: 30.38)',
    big.min === 62.05 && big.base === 30.38 && /3 x the usual 20\.68 min of its longest part \(POLE\)/.test(big.why) && logs.length === 1
      && sigs.at(-1)?.n === 'rules_limit' && sigs.at(-1).m.min === 62.05 && sigs.at(-1).m.baseMin === 30.38, J({ big, logs, sigs }));
  const busy = lim.runLimit(base, { root: `${dir}-b`, engine: 'unity', cfg: { limits: { poleTimes: 0 } }, parts, usual: usualOf, deps: deps(2) });
  const capped = lim.runLimit(base, { root: `${dir}-c`, engine: 'unity', cfg: {}, parts, usual: usualOf, deps: deps(2.4) });
  check('H-1218f D: a busy machine scales the limit by its load factor (30.38 x 2 = 60.76), never past rules.limits.capMin (62.05 x 2.4 is held at 120)',
    busy.min === 60.76 && busy.load === 2 && /x 2 for the machine's load now \(CPU 85% busy\)/.test(busy.why) && capped.min === 120 && /held at rules\.limits\.capMin 120/.test(capped.why), J({ busy, capped }));
  const floor = lim.runLimit(fresh, { root: `${dir}-d`, engine: 'unity', cfg: { limits: { floorMin: 45 } }, parts: [], deps: deps(1) });
  const off = lim.runLimit(base, { root: `${dir}-e`, engine: 'unity', cfg: { limits: false }, parts, usual: usualOf, deps: deps(3) });
  check('H-1218f D: rules.limits.floorMin is a floor (45), and rules.limits false leaves the limit as it was (30.38 under any load)',
    floor.min === 45 && /floorMin 45/.test(floor.why) && off === base, J({ floor, off }));
  const seen = [];
  const read = (r, o) => { seen.push(o); return { factor: 1.7, why: 'x' }; };
  lim.loadNow(dir, { env: { STUDIO_CPU_PROBE: 'off' }, read });
  lim.loadNow(dir, { env: { STUDIO_CPU_PROBE: 'off', STUDIO_TEST_CPU_BUSY: '0.9' }, read });
  lim.loadNow(dir, { env: {}, read });
  check('H-1218f D: with STUDIO_CPU_PROBE off no CPU or load-average reading is taken (the load factor is given a load of 0), so a check\'s limit does not move with the test machine',
    seen[0].loadavg === 0 && !('loadavg' in seen[1]) && !('loadavg' in seen[2]), J(seen));
  const one = lim.finishLimit([{ filter: CAREER, usual: 831, seconds: 1797 }], { wholeMin: 30.38, atOnce: 24 });
  const none = lim.finishLimit([{ filter: 'New', usual: null, seconds: 600 }], { wholeMin: 30, atOnce: 4 });
  const many = lim.finishLimit([{ usual: 600 }, { usual: 600 }, { usual: 600 }, { usual: 600 }], { wholeMin: 60, atOnce: 2 });
  check('H-1218f A: the second run\'s limit is 2 x what the parts usually take (27.7 min for the 13.85-min part), at least half the check\'s limit, never over it; several parts are sized by how many run at once',
    one.min === 27.7 && one.estMin === 13.85 && none.min === 20 && many.min === 40 && many.estMin === 20, J({ one, none, many }));
}

/** A+B on the PC's two checks of 18 Dec: 81 green parts and one part cut off at the limit. */
function replay({ lim, fin, fx, check, dir }) {
  for (const t of fx.trains) {
    const usual = (f) => (f === CAREER ? median(fx.usualSeconds[CAREER].runs) : null);
    const job = { parts: t.parts.map((p) => ({ filter: p.filter, command: 'x', usual: usual(p.filter) })), root: null, engine: 'unity', train: t.id, max: t.atOnce, timeoutMs: t.limitMin * 60000, env: {} };
    const ran = { results: t.parts.map((p) => (p.status === 'pass' ? { ...p } : { filter: p.filter, status: 'error', timedOut: true, seconds: p.seconds })), atOnce: t.atOnce, decisions: [] };
    const calls = []; const kept = []; const sigs = []; const logs = [];
    const run = (j) => { calls.push(j); return { ran: { results: j.parts.map((p) => ({ filter: p.filter, status: 'pass', seconds: 840 })), atOnce: 1, decisions: ['part 1 of 1 starts'] } }; };
    const out = fin.finishRun(ran, job, { cfg: {}, wholeMin: t.limitMin, log: (m) => logs.push(m), keep: (g) => kept.push(...g), deps: { run, signal: (n, m) => sigs.push({ n, m }) } });
    const want = lim.finishLimit([{ usual: usual(CAREER), seconds: 0 }], { wholeMin: t.limitMin, atOnce: 1 }).min;
    check(`H-1218f A (replay ${t.id}, modelled): the one part cut off after ${t.parts.find((p) => p.status !== 'pass').seconds} s runs once more alone with its own ${want} min limit, the 81 green parts are kept first, and the check has all 82 green (fails before: "timed out ... judges no lane", 81 greens unused by the land run)`,
      t.notUsed && calls.length === 1 && calls[0].parts.length === 1 && calls[0].parts[0].filter === CAREER && calls[0].max === 1 && calls[0].timeoutMs === Math.round(want * 60000)
        && kept.length === 81 && kept.every((g) => g.status === 'pass') && out.results.length === 82 && out.results.every((r) => r.status === 'pass')
        && out.finish.result === 'pass' && out.finishNote === '' && sigs.length === 1 && sigs[0].n === 'rules_finish_run' && sigs[0].m.kept === 81 && sigs[0].m.parts[0] === CAREER
        && sigs[0].m.train === t.id && out.results.find((r) => r.filter === CAREER).firstSeconds > 1700 && logs.some((l) => /1 of 82 part\(s\) ran out of time/.test(l) && /alone/.test(l)),
      J({ calls: calls.map((c) => ({ n: c.parts.length, max: c.max, ms: c.timeoutMs })), kept: kept.length, finish: out.finish, logs, dir }));
  }
}

/** When a second run is not made, and what a second timeout leaves. */
function refusals({ fin, check, dir, tmpRoot }) {
  const parts = (n) => Array.from({ length: n }, (_, i) => ({ filter: `P${i}`, command: 'x', usual: 60 }));
  const pass = (f) => ({ filter: f, status: 'pass', seconds: 50 });
  const tmo = (f) => ({ filter: f, status: 'error', timedOut: true, seconds: 120 });
  const go = (results, o = {}) => {
    const calls = []; const logs = []; const notes = [];
    const run = o.run || ((j) => { calls.push(j); return { ran: { results: j.parts.map((p) => pass(p.filter)), atOnce: 1, decisions: [] } }; });
    const job = { parts: parts(results.length), root: o.root || null, engine: 'unity', train: 't1', max: 4, env: o.env || {} };
    const out = fin.finishRun({ results, atOnce: 4, decisions: [] }, job, { cfg: o.cfg || {}, wholeMin: 2, log: (m) => logs.push(m), deps: { run, signal: () => {}, notice: (n) => notes.push(n) } });
    return { out, calls, logs, notes };
  };
  const red = go([pass('P0'), { filter: 'P1', status: 'red', seconds: 3 }, tmo('P2'), pass('P3')]);
  const nj = go([pass('P0'), { filter: 'P1', status: 'error', notJudged: 'a build fault', seconds: 3 }, tmo('P2'), pass('P3')]);
  const off = go([pass('P0'), tmo('P1'), pass('P2'), pass('P3')], { cfg: { limits: { finish: false } } });
  const cf = path.join(tmpRoot, `slow-cancel-${process.pid}.json`);
  fs.writeFileSync(cf, J({ train: 't1', by: 'patch', why: 'test', at: new Date().toISOString() }));
  const cancelled = go([pass('P0'), tmo('P1'), pass('P2'), pass('P3')], { env: { STUDIO_TRAIN_CANCEL: `${cf}|t1` } });
  const many = go([pass('P0'), tmo('P1'), tmo('P2'), null, pass('P4'), pass('P5'), pass('P6'), pass('P7')]);
  const none = go([pass('P0'), pass('P1')]);
  check('H-1218f A: no second run when a part is red (the check has its verdict), a part was not judged, the train was cancelled, rules.limits.finish is false, or more parts are unfinished than a second run takes (3 of 8, the most is 2): each case says why and leaves the result as it was',
    [red, nj, off, cancelled, many].every((x) => !x.calls.length && !x.out.finish && x.logs.length === 1 && /no second run: /.test(x.logs[0]))
      && /is red/.test(red.logs[0]) && /was not judged \(a build fault\)/.test(nj.logs[0]) && /finish is off/.test(off.logs[0]) && /cancelled/.test(cancelled.logs[0])
      && /3 of 8 parts did not finish, more than the 2/.test(many.logs[0]) && !none.calls.length && !none.logs.length, J({ red: red.logs, nj: nj.logs, off: off.logs, c: cancelled.logs, many: many.logs }));
  // A part never started (the runner starts none after a timeout) is unfinished too, and rides the second run.
  const two = go([pass('P0'), tmo('P1'), null, pass('P3'), pass('P4'), pass('P5'), pass('P6'), pass('P7')], { root: dir });
  check('H-1218f A: a part that was never started rides the second run with the one that timed out (2 of 8), both at once, and one notice is queued for the Communicator when it settles the check',
    two.calls.length === 1 && J(two.calls[0].parts.map((p) => p.filter)) === '["P1","P2"]' && two.calls[0].max === 2 && two.out.results.every((r) => r?.status === 'pass')
      && two.notes.length === 1 && /^rules-finish:unity:t1$/.test(two.notes[0].key) && /ran past the 2 min limit/.test(two.notes[0].text) && /does not repeat the rules tests/.test(two.notes[0].text), J({ c: two.calls.length, n: two.notes, l: two.logs }));
  const again = go([pass('P0'), tmo('P1'), pass('P2'), pass('P3')], { root: dir, run: (j) => ({ ran: { results: j.parts.map((p) => tmo(p.filter)), atOnce: 1, decisions: [] } }) });
  const dead = go([pass('P0'), tmo('P1'), pass('P2'), pass('P3')], { run: () => ({ ran: null, status: 1, noResult: 'Unexpected end of JSON input' }) });
  check('H-1218f A: a second run that times out too leaves the timeout (finish.result timeout, the message adds "run again by itself ..., timed out again"), posts no notice, and a runner that gives no result is said, not swallowed',
    again.out.finish.result === 'timeout' && /run again by itself for up to 2 min, timed out again/.test(again.out.finishNote) && again.out.results[1].timedOut && !again.notes.length
      && !dead.out.finish && dead.logs.some((l) => /the second run gave no result \(Unexpected end of JSON input\): the timeout stands/.test(l)), J({ again: again.out.finish, note: again.out.finishNote, dead: dead.logs }));
}

/** C: the alert, with the land run's extra cost from the studio's own record. */
function alert({ fin, fx, check, dir }) {
  const fold = () => ({ kinds: Object.fromEntries(Object.entries(fx.landRecord).filter(([k]) => !k.startsWith('_'))) });
  const extra = fin.landExtraMin(dir, 'unity', { fold });
  const sigs = []; const logs = [];
  const t = fx.trains[0];
  const no = { timedOut: true, timeoutMin: t.limitMin, why: 'x', groups: t.parts.map((p) => ({ filter: p.filter, seconds: p.seconds, status: p.status })) };
  const deps = { extraMin: () => extra, signal: (n, m, o) => sigs.push({ n, m, o }) };
  const text = fin.timeoutAlert({ root: dir, engine: 'unity', train: t.id, no, log: (m) => logs.push(m), deps });
  check('H-1218f C: the land run\'s extra cost comes from the studio\'s own land runs (whole runs that ended: 126.9 min with its own rules tests against a median of 31.9 without = about +95 min), not from a fixed number; no record gives none',
    extra === 95 && fin.landExtraMin(dir, 'unity', { fold: () => ({ kinds: {} }) }) === null, J({ extra }));
  check('H-1218f C: a rules check that timed out without a verdict is an alert: the signal rules_timeout names the train, the part, the limit, the 81 of 82 green parts and the extra land time (fails before: one log line, no event)',
    typeof text === 'string' && text.includes(t.id) && text.includes(CAREER.slice(0, 40)) && /timed out after 30\.38 min/.test(text) && /about \+95 min by this studio's record/.test(text) && /81 of 82 part\(s\) were green/.test(text)
      && sigs.length === 1 && sigs[0].n === 'rules_timeout' && sigs[0].m.train === t.id && sigs[0].m.extraMin === 95 && sigs[0].m.kept === 81 && sigs[0].o.msg === text && logs.some((l) => /ALERT/.test(l)), J({ text, sigs }));
  const before = sigs.length;
  const ahead = fin.timeoutAlert({ root: dir, engine: 'unity', train: `${t.id}-ahead`, no, deps });
  const told = fin.timeoutAlert({ root: dir, engine: 'unity', train: t.id, no, ahead: true, deps });
  const red = fin.timeoutAlert({ root: dir, engine: 'unity', train: t.id, no: { status: 'red' }, deps });
  const twice = fin.timeoutAlert({ root: dir, engine: 'unity', train: t.id, no: { ...no, finish: { result: 'timeout' } }, deps: { ...deps, extraMin: () => { throw new Error('unreadable'); } }, log: (m) => logs.push(m) });
  check('H-1218f C: no alert for a check ahead (no land run waits for it) or a check that did not time out; after a second timeout the text says "and again when run alone"; a record that cannot be read is said and the alert still goes out',
    ahead === null && told === null && red === null && sigs.length === before + 1 && /and again when run alone/.test(twice) && !/about \+/.test(twice) && logs.some((l) => /could not be read \(unreadable\)/.test(l)), J({ ahead, told, red, twice }));
}

/** The real parts runner on stand-in commands: one part sleeps past the limit the first time and is quick the second. */
async function realRunner({ fin, check, dir, tmpRoot }) {
  const T = path.join(tmpRoot, `slow-part-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const stub = path.join(T, 'part.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs';
const [name, mark] = process.argv.slice(2);
console.log('  Passed ' + name + 'Tests.Runs [1 ms]');
if (name !== 'Slow' && name !== 'Stuck') process.exit(0);
const first = !fs.existsSync(mark);
fs.writeFileSync(mark, 'ran');
if (first || name === 'Stuck') setTimeout(() => process.exit(0), 120000); else process.exit(0);
`);
  const cmd = (name, mark) => `"${fwd(process.execPath)}" "${fwd(stub)}" ${name} "${fwd(path.join(T, mark))}"`;
  const env = { ...process.env, STUDIO_TRAIN_CANCEL: '' };
  const job = (slow, mark) => ({ parts: [{ filter: 'Quick1', command: cmd('Quick1', 'q') }, { filter: slow, command: cmd(slow, mark) }, { filter: 'Quick2', command: cmd('Quick2', 'q') }],
    engine: 'unity', train: 'slow-part', cwd: T, env, timeoutMs: 12000, infra: [], max: 3, gb: 0.01, floorGb: 0, freeGb: 64 });
  const run = (slow, mark) => {
    const j = job(slow, mark);
    const logs = []; const kept = []; const sigs = [];
    const t0 = Date.now();
    const w = fin.partsJob(j);
    const first = w.ran ? w.ran.results.map((r) => r && { f: r.filter, s: r.status, t: Boolean(r.timedOut) }) : w.noResult || String(w.stderr || '').slice(-400);
    const out = fin.finishRun(w.ran, j, { cfg: {}, wholeMin: j.timeoutMs / 60000, log: (m) => logs.push(m), keep: (g) => kept.push(...g), deps: { signal: (n, m) => sigs.push({ n, m }) } });
    return { first, out, logs, kept, sigs, ms: Date.now() - t0 };
  };
  const a = run('Slow', 'slow-mark');
  check('H-1218f A (the real parts runner): a part that runs past the limit is ended, the two green parts are kept, and it alone runs once more: green, so the whole check is green (fails before: an error with timedOut, no verdict)',
    Array.isArray(a.first) && a.first[1]?.t === true && a.first[0]?.s === 'pass' && a.first[2]?.s === 'pass' && a.kept.length === 2
      && a.out?.results?.every((r) => r?.status === 'pass') && a.out.finish?.result === 'pass' && a.out.results[1].again === true && a.sigs[0]?.n === 'rules_finish_run', J({ first: a.first, finish: a.out?.finish, logs: a.logs, ms: a.ms }));
  const b = run('Stuck', 'stuck-mark');
  check('H-1218f A (the real parts runner): a part that runs past its second limit too stays a timeout (the check gives no verdict), and its two green siblings stay green',
    Array.isArray(b.first) && b.first[1]?.t === true && b.out?.finish?.result === 'timeout' && b.out.results[1].status === 'error' && b.out.results[1].timedOut === true
      && b.out.results[0].status === 'pass' && b.out.results[2].status === 'pass' && /timed out again/.test(b.out.finishNote), J({ first: b.first, finish: b.out?.finish, logs: b.logs, ms: b.ms, dir }));
}
