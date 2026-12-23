/**
 * qa/units/joined-runs.mjs — unit 360e's scenario checks, the ones the playthrough lane's first builder did not test: each physics
 * check, fps, a stalled clock, popups and autoDismiss, the aspect sweep, a P0 raised to the Producer, the scorecard's three verdicts and
 * a red finding made through `act`. Each runs a small stand-in scene (qa/units/joined-scenes.mjs) through the real lane.
 */
import fs from 'node:fs';
import path from 'node:path';

export async function scenarios(kit) {
  const { dir, report, pt, start, steps, findings, boxLog, evs, setConfig, runDir } = kit;
  const play = (who, scene, persona, cmds) => {
    const r = start(who, scene, persona);
    for (const c of cmds) pt(who, 'do', r.id, ...c);
    return r;
  };
  const has = (id, check, object) => findings(id).some((f) => f.check === check && (object === undefined || f.object === object));
  const checksOf = (id) => findings(id).map((f) => `${f.check}:${f.object}`);

  // e7: the physics checks, each on its own scene, and none of them on a calm one.
  const fast = play('e-7', 'fast', 'red', [['ui']]);
  const low = play('e-7', 'low', 'red', [['ui']]);
  const out = play('e-7', 'outside', 'red', [['ui']]);
  const stuck = play('e-7', 'stuck', 'red', [
    ['wait', '--ticks', '10'],
    ['wait', '--ticks', '60'],
  ]);
  const over = play('e-7', 'overlap', 'red', [['ui']]);
  const calm = play('e-7', 'calm', 'red', [['ui'], ['wait', '--ticks', '70'], ['wait', '--ticks', '5']]);
  const seen = {
    fast: has(fast.id, 'over-speed', 'cart'),
    low: has(low.id, 'under-floor', 'cart'),
    out: has(out.id, 'out-of-world', 'cart'),
    stuck: has(stuck.id, 'stuck', 'cart'),
    over: has(over.id, 'overlap', 'a+b'),
  };
  report(
    '3.60 (e7): speed over the cap, under the floor, outside the world, stuck while moving and a pair in `overlaps` are each a physics finding, and a calm scene has none',
    Object.values(seen).every(Boolean) && findings(fast.id).every((f) => f.kind === 'physics') && checksOf(calm.id).length === 0,
    JSON.stringify({ seen, calm: checksOf(calm.id), stuck: checksOf(stuck.id) }),
  );

  // e8: fps under the floor; a wait over which the clock did not advance.
  const slow = play('e-8', 'slow', 'red', [['ui']]);
  const stall = play('e-8', 'stall', 'red', [['ui'], ['wait', '--ticks', '10']]);
  const moving = play('e-8', 'calm', 'red', [['ui'], ['wait', '--ticks', '10']]);
  report(
    '3.60 (e8): fps under the floor is a visual finding, a wait over which the clock stood still is a stall, and a clock that moves is neither',
    has(slow.id, 'fps-low', 'fps') &&
      has(stall.id, 'stall', 'clock') &&
      findings(stall.id).find((f) => f.check === 'stall')?.step === 2 &&
      !has(moving.id, 'stall') &&
      !has(moving.id, 'fps-low'),
    JSON.stringify({ slow: checksOf(slow.id), stall: checksOf(stall.id), moving: checksOf(moving.id) }),
  );

  // e9: a popup held past the limit; autoDismiss answers it in a red run only.
  const three = [
    ['press', '--name', 'go'],
    ['wait', '--ticks', '2'],
    ['wait', '--ticks', '2'],
  ];
  const blue = play('e-9', 'popup', 'blue', three);
  const red = play('e-9', 'popup', 'red', three);
  const odd = play('e-9', 'odd', 'red', three);
  const pausedAtEnd = (id) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(runDir(id), 'state', `${steps(id).length}.json`), 'utf8')).pausedBy;
    } catch {
      return 'unreadable';
    }
  };
  const pressedOk = (id) => steps(id).some((x) => x.by === 'harness' && x.cmd === 'press' && x.args?.name === 'ok');
  report(
    '3.60 (e9): a popup held past the limit is a blocker finding; autoDismiss presses its configured button in a red run, not in a blue one, and not for a popup it does not match',
    has(blue.id, 'popup', 'Welcome') &&
      !pressedOk(blue.id) &&
      pausedAtEnd(blue.id) === 'Welcome' &&
      pressedOk(red.id) &&
      !has(red.id, 'popup') &&
      pausedAtEnd(red.id) === null &&
      has(odd.id, 'popup', 'Odd') &&
      !pressedOk(odd.id),
    JSON.stringify({
      blue: [checksOf(blue.id), pausedAtEnd(blue.id)],
      red: [checksOf(red.id), pausedAtEnd(red.id)],
      odd: checksOf(odd.id),
    }),
  );

  // e10: the sweep takes three aspect ratios when resize is in caps, and says plainly when it is not.
  const wide = start('e-10', 'wide');
  const sw = pt('e-10', 'sweep', wide.id);
  const resizes = boxLog(wide.id)
    .filter((l) => l.cmd === 'resize')
    .map((l) => `${l.args.w}x${l.args.h}`);
  const cuts = findings(wide.id)
    .filter((f) => f.check === 'ui-cut')
    .map((f) => f.title);
  const none = start('e-10', 'nosweep');
  const sn = pt('e-10', 'sweep', none.id);
  report(
    '3.60 (e10): sweep resizes to 16:9, 21:9 and 16:10, runs the UI checks at each and puts the size back (a control cut at two of them is named with its ratio); without resize in caps it is refused by name',
    sw.code === 0 &&
      JSON.stringify(resizes) === JSON.stringify(['1920x1080', '2560x1080', '1920x1200', '128x72']) &&
      /16:9: edge cut/.test(sw.text) &&
      /21:9: no UI finding/.test(sw.text) &&
      /16:10: edge cut/.test(sw.text) &&
      cuts.length === 2 &&
      cuts.every((t) => / at 16:(9|10)$/.test(t)) &&
      sn.code === 2 &&
      /Sweep needs resize/.test(sn.text) &&
      /does not list "resize"/.test(sn.text) &&
      !boxLog(none.id).some((l) => l.cmd === 'resize'),
    JSON.stringify({ resizes, text: sw.text, cuts, refused: sn.text }),
  );

  // e11: a P0 raises its event to the Producer and a task at P0; a P1 does not go to the Producer.
  const nan = play('e-11', 'nan', 'red', [['ui']]);
  pt('e-11', 'end', nan.id);
  pt('e-11', 'end', fast.id);
  const fe = evs().filter((e) => e.type === 'playthrough.finding');
  const p0 = fe.find((e) => e.meta?.id === nan.id && e.meta?.sev === 'P0');
  const p1 = fe.find((e) => e.meta?.id === fast.id && e.meta?.sev === 'P1');
  const done = evs().find((e) => e.type === 'playthrough.done' && e.meta?.id === nan.id);
  const board = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  report(
    '3.60 (e11): a P0 finding (a null position) raises its event to the producer, shows as P0 in the end report and is filed as a P0 task; a P1 event is not addressed to the producer',
    p0?.to === 'producer' &&
      p0.status === 'warn' &&
      p1 &&
      !p1.to &&
      done?.meta?.p0 >= 1 &&
      /\[P0\][^\n]*playthrough physics: cart position is not finite/.test(board),
    JSON.stringify({ p0, p1: p1 && p1.to, done: done?.meta }),
  );

  await scorecardRuns(kit);
  await actRuns(kit);
  setConfig();
}

/** e12: three small runs give PLAYABLE, ROUGH and BROKEN on three milestones. */
async function scorecardRuns(kit) {
  const { report, pt, start, setConfig } = kit;
  setConfig({
    milestones: [
      { name: 'alpha', budget: { ticks: 30 } },
      { name: 'beta', budget: { ticks: 30 } },
      { name: 'gamma', budget: { ticks: 12 } },
    ],
  });
  const one = (scene, cmds) => {
    const r = start('e-12', scene, 'red');
    for (const c of cmds) pt('e-12', 'do', r.id, ...c);
    pt('e-12', 'end', r.id);
    return r;
  };
  one('alpha', [
    ['press', '--name', 'go'],
    ['wait', '--ticks', '5'],
  ]);
  one('beta', [['ui'], ['press', '--name', 'go']]);
  one('gamma', [['wait', '--ticks', '20']]);
  const sc = pt('e-12', 'scorecard');
  report(
    '3.60 (e12): the scorecard rates one milestone PLAYABLE (reached, nothing on the way), one ROUGH (reached after a P1) and one BROKEN (past its budget)',
    /^PLAYABLE\s+alpha/m.test(sc.text) &&
      /^ROUGH\s+beta: reached with a P1/m.test(sc.text) &&
      /^BROKEN\s+gamma: not reached inside its budget/m.test(sc.text),
    sc.text,
  );
}

/** e13: a red finding made through `act` is investigate until --ui-repro names a UI step, then fix. */
async function actRuns(kit) {
  const { report, pt, start, findings } = kit;
  const r = start('e-13', 'popup', 'red');
  for (const c of [
    ['act', '--action', 'go'],
    ['wait', '--ticks', '2'],
    ['press', '--name', 'go'],
  ])
    pt('e-13', 'do', r.id, ...c);
  const mk = (title, ...extra) => pt('e-13', 'finding', r.id, '--kind', 'physics', '--sev', 'P1', '--title', title, ...extra);
  const viaAct = mk('the hut floats', '--step', '1');
  const badRepro = mk('the hut sinks', '--step', '1', '--ui-repro', '3');
  const goodRepro = mk('the hut spins', '--step', '1', '--ui-repro', '4');
  const byPress = mk('the hut shrinks', '--step', '4');
  const f = findings(r.id);
  const by = (t) => f.find((x) => x.title === t);
  report(
    '3.60 (e13): a red finding made through act is investigate until --ui-repro names a UI step (a wait is refused), then fix; one made by pressing is fix at once',
    by('the hut floats')?.next === 'investigate' &&
      by('the hut floats')?.via === 'act' &&
      badRepro.code === 2 &&
      !by('the hut sinks') &&
      by('the hut spins')?.next === 'fix' &&
      by('the hut spins')?.uiReproStep === 4 &&
      by('the hut shrinks')?.next === 'fix' &&
      viaAct.code === 0 &&
      goodRepro.code === 0 &&
      byPress.code === 0,
    JSON.stringify(f.map((x) => [x.title, x.next, x.via, x.uiReproStep])) + badRepro.text,
  );
  pt('e-13', 'end', r.id);
}
