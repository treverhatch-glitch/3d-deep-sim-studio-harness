/**
 * harness/train-replay.mjs — a throughput MODEL on recorded minutes, not a measurement. replayTrain(record, measured,
 * features) takes one recorded engine train ({ train: { minutes, compileRuns, landRuns, dropped, playMode, ... } }) and
 * the studio's measured stage times, and gives the train's virtual end-to-end minutes had the named features been on:
 * compileReuse, rulesAhead, preVerify, playAuto, rulesSkip. Each feature states its assumption in words and the minutes
 * it moves; nothing is assumed that the record or the measured table does not carry (a missing figure moves nothing).
 * Features apply in a fixed order, each on what the ones before it left, so their savings add up to the total's change.
 */

const r2 = (x) => Math.round(x * 100) / 100;
const fmt = (x) => r2(x).toFixed(2);
export const FEATURES = Object.freeze(['preVerify', 'rulesSkip', 'rulesAhead', 'compileReuse', 'playAuto']);
const CAUGHT_BEFORE_LAND = new Set(['rules', 'compile', 'queue-compile']);

/** The recorded stages: per-compile and per-land-run minutes, and the share of a land run each measured stage takes. */
function stateOf(t, m) {
  const mm = t.minutes || {};
  const n = (x) => Number(x) || 0;
  const total = n(mm.total);
  const compileRuns = Math.max(0, n(t.compileRuns));
  const landRuns = Math.max(0, n(t.landRuns));
  const named = n(mm.compile) + n(mm.rules) + n(mm.wait) + n(mm.land);
  const whole = n(m.compileCheck) + n(m.editMode) + n(m.playFull);
  return {
    total, compileRuns, landRuns,
    perCompile: compileRuns ? n(mm.compile) / compileRuns : 0,
    perLand: landRuns ? n(mm.land) / landRuns : 0,
    rules: n(mm.rules), wait: n(mm.wait), other: Math.max(0, total - named),
    share: whole > 0 ? { compile: m.compileCheck / whole, edit: m.editMode / whole, play: m.playFull / whole } : null,
    compilesHidden: 0, rulesHidden: false, rulesGone: false, landCompileGone: false, playScale: 1,
  };
}

const zero = (why) => ({ saves: 0, says: `${why}: -0.00 min` });

function preVerify(s, t) {
  const own = (t.dropped || []).filter((d) => d && !CAUGHT_BEFORE_LAND.has(String(d.cause)));
  const k = Math.min(own.length, Math.max(0, s.landRuns - 1), s.compileRuns);
  if (!k) return zero('no lane was dropped by a red of its own in a land run that a second round followed: nothing removed');
  const saves = k * (s.perLand + s.perCompile);
  s.landRuns -= k;
  s.compileRuns -= k;
  const who = `${own.map((d) => d.task).join(', ')} (dropped for a red of its own: ${own.map((d) => d.cause).join(', ')})`;
  return { saves, says: `${who} is caught before boarding: the extra round it caused is removed, one land run of `
    + `${fmt(s.perLand)} min (the record's land minutes over its land runs) and one compile check of ${fmt(s.perCompile)} min: `
    + `-${fmt(saves)} min` };
}

function rulesSkip(s, t) {
  if (t.ignoreOnly !== true) return zero('the record does not mark the batch ignore-only (ignoreOnly): the rules run stays');
  s.rulesGone = true;
  return { saves: s.rules, says: `the batch is ignore-only: no rules test runs, a full run is owed: -${fmt(s.rules)} min` };
}

function rulesAhead(s, t) {
  if (t.rulesOwed === 'full') return zero('the record\'s rules stage was the owed full run after a skip: it stays on the critical path');
  const rules = s.rulesGone ? 0 : s.rules;
  const comp = s.compileRuns > 0 ? s.perCompile : 0;
  s.rulesHidden = true;
  s.compilesHidden = comp ? 1 : 0;
  return { saves: rules + comp, says: `the rules run (${fmt(rules)} min) and the first compile check (${fmt(comp)} min) run in a `
    + 'second work copy while the previous batch holds the GPU, taken to hold it at least that long (the record does not carry '
    + `the previous batch): hidden, -${fmt(rules + comp)} min` };
}

function compileReuse(s, t, m) {
  if (!s.share) return zero('the measured table lacks compileCheck, editMode or playFull: nothing assumed');
  const saves = s.landRuns * s.perLand * s.share.compile;
  s.landCompileGone = true;
  return { saves, says: `each of the ${s.landRuns} land run(s) compiles the tree its compile check had just compiled green; `
    + `a land run splits as the measured stages (compile ${m.compileCheck} of ${fmt(m.compileCheck + m.editMode + m.playFull)} min), `
    + `so told to skip its compile it saves: -${fmt(saves)} min` };
}

function playAuto(s, t, m) {
  const why = t.playFullWhy && t.playFullWhy !== 'unmatched';
  if (t.playMode !== 'full' || !(t.playUnmatched || []).length || why) return zero('the full Play stage had another reason (or none)');
  if (!s.share || !(m.playSelected > 0)) return zero('the measured table lacks playSelected or the stage times: nothing assumed');
  const scale = m.playSelected / m.playFull;
  const saves = s.landRuns * s.perLand * s.share.play * (1 - scale);
  s.playScale = scale;
  return { saves, says: `the full Play stage ran only because ${t.playUnmatched.length} path(s) matched no play.focus entry `
    + `(${t.playUnmatched[0]}); selected by impact, Play takes ${m.playSelected} of ${m.playFull} measured min, applied to `
    + `Play's measured share of the ${s.landRuns} land run(s): -${fmt(saves)} min` };
}

const STEP = { preVerify, rulesSkip, rulesAhead, compileReuse, playAuto };

/** The parts of the replayed train; a hidden part runs off the critical path and is not in the total. */
function partsOf(s) {
  const land = s.landRuns * s.perLand;
  const sh = s.share;
  const part = (name, minutes, hidden = false) => ({ name, minutes: r2(minutes), hidden });
  return [
    part('compile check (first)', s.compileRuns ? s.perCompile : 0, s.compilesHidden > 0),
    part('compile checks (later rounds)', Math.max(0, s.compileRuns - 1) * s.perCompile),
    part('rules', s.rulesGone ? 0 : s.rules, s.rulesHidden),
    ...(sh ? [part('land: compile', s.landCompileGone ? 0 : land * sh.compile), part('land: edit mode', land * sh.edit),
      part('land: play', land * sh.play * s.playScale)] : [part('land', land)]),
    part('wait', s.wait),
    part('other (recorded minutes outside the named stages)', s.other),
  ];
}

/**
 * The virtual minutes of a recorded train. features: { compileReuse, rulesAhead, preVerify, playAuto, rulesSkip }
 * (true: on). { minutes, recorded, parts: [{ name, minutes, hidden }], assumptions: [{ feature, saves, says }] }.
 */
export function replayTrain(record, measured = {}, features = {}) {
  const t = record?.train || record || {};
  const m = measured && typeof measured === 'object' ? measured : {};
  const s = stateOf(t, m);
  const assumptions = [{ feature: 'model', saves: 0, says: 'a model on the recorded minutes, not a measurement: the record '
    + 'keeps stage sums only, so a land run is taken as the record\'s land minutes over its land runs' }];
  let saved = 0;
  for (const f of FEATURES) {
    if (!features?.[f]) continue;
    const a = STEP[f](s, t, m);
    a.saves = r2(a.saves);
    saved += a.saves;
    assumptions.push({ feature: f, ...a });
  }
  return { minutes: r2(s.total - saved), recorded: s.total, parts: partsOf(s), assumptions };
}
