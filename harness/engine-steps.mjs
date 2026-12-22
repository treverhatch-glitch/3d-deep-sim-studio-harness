/**
 * harness/engine-steps.mjs — the engine train's order of steps after a red, as pure functions (no git, no file):
 *   retryNames   the failing tests a by-name run can be told (or null: the whole land runs)
 *   nextStep     the next step of a round from the results so far
 *   bisectPlan   the steps nextStep takes for made-up outcomes (`unity-train.mjs bisect-plan`)
 *   ownVerdict   3.30: which lanes own a red's failing tests ({ unique, lanes, leave, byOwner })
 *   stackOwners  3.31: the lane that alone changes a file a failure's own text names
 *   sameTree     3.40 (j): whether a by-name landing retry would land the tree a complete run tested
 * harness/unity-train.mjs runs the steps; qa/selftest-286b.mjs, -296b, -320t and -330t check them directly.
 */
import { instantCulprit } from './culprit.mjs';

/** The characters a Play Mode filter may hold (it reaches a command line); anything else runs the stage in full. Here so the queue core imports nothing impure (harness/engine-rules.mjs re-exports it). */
export const PLAY_FILTER_SAFE = /^[A-Za-z0-9_.;|~=!()* -]+$/;
/** The failing tests a retry can be told to re-run: the names when every one is safe on a command line (PLAY_FILTER_SAFE, no ";", 50 at most), else null (the whole land runs again). */
export function retryNames(failures = []) {
  const names = [...new Set((Array.isArray(failures) ? failures : []).map((x) => String(x || '').trim()).filter(Boolean))];
  if (!names.length || names.length > 50) return null;
  return names.every((n) => !n.includes(';') && PLAY_FILTER_SAFE.test(n)) ? names : null;
}

/** 3.40 (j): two git trees are the same only when both are tree ids and equal (empty, missing or unreadable: not the same). */
export const sameTree = (a, b) => /^[0-9a-f]{40,64}$/.test(String(a ?? '')) && a === b;

/** 3.31: the most failing tests whose owners are looked for; a red with more is never judged by ownership. */
export const OWN_CAP = 200;
/**
 * 3.30: owners { test: [task] } (the lanes whose diff adds or changes the file of that test). unique: every test has an
 * owner among `lanes`; lanes: those owners, in batch order. 3.31: leave: the owners when at most `cap` tests failed (the
 * rest is judged by the next run of the lanes left); byOwner: { task: failing tests it owns }. owners.capped (lanes too
 * large to read): not unique and nobody leaves, because an unread lane may be the owner.
 */
export function ownVerdict({ tests = [], owners = {}, lanes = [], cap = OWN_CAP } = {}) {
  const of = (t) => (owners?.[t] || []).filter((x) => lanes.includes(x));
  const own = lanes.filter((x) => tests.some((t) => of(t).includes(x)));
  const ok = tests.length > 0 && tests.length <= cap && !owners?.capped?.length;
  return { unique: ok && tests.every((t) => of(t).length > 0), lanes: own, leave: ok ? own : [], byOwner: Object.fromEntries(own.map((x) => [x, tests.filter((t) => of(t).includes(x)).length])) };
}

/**
 * 3.31: paths { test: [file named by its failure's message or stack] }, changed { task: [repo paths its own commits
 * change] }. A test is owned by the one lane that changes one of its first 3 files (a file named by its path's end, letter
 * case aside); a file several lanes change owns nothing. { test: [task] }.
 */
export function stackOwners({ paths = {}, changed = {} } = {}) {
  const lanes = Object.entries(changed).map(([t, fs]) => [t, (fs || []).map((f) => String(f).toLowerCase())]);
  const who = (p) => { const q = `/${String(p).replace(/\\/g, '/').toLowerCase()}`; const by = lanes.filter(([, fs]) => fs.some((f) => q.endsWith(`/${f}`))).map(([t]) => t); return by.length === 1 ? by[0] : null; };
  return Object.fromEntries(Object.entries(paths).map(([t, ps]) => [t, [...new Set((ps || []).slice(0, 3).map(who).filter(Boolean))]]));
}

/** Kinds of step whose pass lands its group, when it is a complete run (a by-name step lands nothing). */
const LANDS = new Set(['land', 'retry', 'known-red', 'without', 'apart', 'bisect', 'confirm']);

/** The by-name run of the target alone on the tests no lane is tied to (3.20 targetCheck). */
const checkProbe = (F) => ({ step: 'probe', group: [], tests: F, run: 'name', lands: false, check: true });

/** One by-name run of the whole batch on its own tree, before a lane is ejected: green, the red was the tests' order. */
const batchAlone = (group, F) => ({ step: 'retry', group, tests: F, known: false, alone: true, n: 1, run: 'name', lands: true });
const neverAlone = (main, results) => !main.hung && !results.some((x) => x.alone || x.named);
/** Can the red be the tests' order? A failing test had another before it in the red run, and the run is no storm. */
const orderMatters = (main) => !main?.r?.storm && Object.values(main?.r?.failureFacts || {}).some((f) => f.prev);
const orderRed = (results) => results.some((x) => x.alone && x.byName && x.status === 'pass');
/** The owner to run alone next (ran: the runs so far): each in turn until one is red, then only one that owns a test no red owner owns. */
function nextOwner({ F, owners, lanes, cap, ran }) {
  const red = ran.filter((x) => x.status === 'red').map((x) => x.group[0]);
  const of = (f) => owners[f] || [];
  const left = ownVerdict({ tests: F, owners, lanes, cap }).leave.filter((t) => !ran.some((x) => x.group[0] === t));
  return { red, next: left.find((t) => !red.length || F.some((f) => of(f).includes(t) && !red.some((x) => of(f).includes(x)))) };
}

/**
 * The next step of a round: { step, group?, run, lands, ... }. Order: 3.30 owners ('hold': ownVerdict's leave, or a person's
 * `hold`, leave: 'own'), retries (timeout-only first; 3.31: no whole-batch one past retryMaxFailures tests not runnable by
 * name), the target alone, the suspect, the prefix search, a culprit alone. byNameOk: narrowing by name. 3.20 targetCheck:
 * tests no branch is tied to run by name on the target first; red there: 'stop' waits, 'past' (pastOk) quarantines them.
 */
export function nextStep({ lanes = [], results = [], ties = undefined, ownTestsRed = undefined, owners = undefined, hold = null, flaky = () => false, flakyRetries = 2, stageRetry = false, targetRed = [], knownRed = false, bisectMax = 3, namesOk = (n) => Boolean(retryNames(n)), byNameOk = false, pair = false, targetCheck = false, targetRedMode = 'stop', pastOk = false, timeoutRetry = () => false, retryMaxFailures = 5, ownCap = OWN_CAP, guilty = false, targetFirst = false, aloneCheck = false } = {}) {
  const C = { run: 'complete', lands: true };
  if (!results.length) return { step: 'land', group: lanes.slice(), ...C };
  const landed = new Set(results.filter((x) => x.status === 'pass' && LANDS.has(x.kind) && !x.byName).flatMap((x) => x.group || []));
  const left = lanes.filter((t) => !landed.has(t));
  if (!left.length) return { step: 'done' };
  const last = results[results.length - 1];
  // A lane the merge itself names is handed back for its conflict; the rest go on as a new round.
  if (last.kind !== 'probe' && last.status === 'conflict' && last.lane) return { step: 'handback', lanes: [last.lane], cause: 'conflict', red: last, rounds: [left.filter((t) => t !== last.lane)] };
  const of = (k) => results.filter((x) => x.kind === k);
  const opening = results.filter((x) => ['land', 'retry', 'known-red'].includes(x.kind));
  const main = [...opening].reverse().find((x) => x.status === 'red' || x.status === 'conflict') || results[0];
  const F = [...new Set(Array.isArray(main.failures) ? main.failures : [])];
  const flakyOnly = F.length > 0 && F.every((n) => flaky(n)) && !main.compileOnly;
  if (ownTestsRed && results.length === 1 && main.status === 'red' && !main.compileOnly && F.length && left.length > 1) {
    if (owners === undefined) return { step: 'owners', red: main, tests: F };
    const v = ownVerdict({ tests: F, owners, lanes: left, cap: ownCap }); // 3.40 (s2): ownCap, play.storm.holdsOver
    const out = hold?.length ? left.filter((t) => hold.includes(t)) : ownTestsRed === 'hold' ? v.leave : [];
    // 3.41 (b) guilty: ownership is a suspicion (the owners run alone below), but past the cap or with no names: the hold as before.
    const why = guilty && !hold?.length ? (out.length > bisectMax ? 'capped' : byNameOk && namesOk(F) ? '' : 'no-names') : null;
    if (out.length && why !== '') return { step: 'own', lanes: out, tests: F, decided: Boolean(hold?.length), rounds: [left.filter((t) => !out.includes(t))], ...(why ? { guilty: why } : {}) };
  }
  const asNamed = F.length > 0 && namesOk(F) ? { run: 'name', lands: true } : C;
  const inOpening = results.every((x) => ['land', 'retry', 'known-red', 'probe'].includes(x.kind));
  if (inOpening) {
    const retries = of('retry').length;
    const probe = of('probe')[0] || null;
    const kr = of('known-red')[0] || null;
    const proven = flakyOnly && F.every((n) => targetRed.includes(n));
    // 3.40 (b): a test the land watch ended as hung gets no quiet retry (it would hang again for as long).
    const quiet = !main.hung;
    if (quiet && main.timeoutOnly && !main.compileOnly && namesOk(F) && !results.some((x) => x.timeout) && timeoutRetry(F)) return { step: 'retry', group: left, tests: F, known: false, timeout: true, n: 1, run: 'name', lands: true };
    if (quiet && flakyOnly && !probe && !proven && retries < flakyRetries) return { step: 'retry', group: left, tests: F, known: true, n: retries + 1, ...asNamed };
    const most = Number.parseInt(retryMaxFailures, 10);
    const broad = F.length > (Number.isInteger(most) && most >= 0 ? most : 5) && !namesOk(F);
    if (quiet && !flakyOnly && !main.compileOnly && stageRetry && retries < 1 && !broad) return { step: 'retry', group: left, tests: F, known: false, n: 1, ...asNamed };
    if (flakyOnly && !probe && !proven && namesOk(F)) return { step: 'probe', group: [], tests: F, run: 'name', lands: false };
    const onTarget = proven ? F : probe?.status === 'red' ? ((probe.failures || []).filter((n) => F.includes(n)).length ? (probe.failures || []).filter((n) => F.includes(n)) : F) : [];
    if (flakyOnly && onTarget.length) {
      const otherRed = kr && kr.status === 'red' && (kr.failures || []).some((n) => !onTarget.includes(n));
      if (!otherRed) {
        if (knownRed && !kr) return { step: 'known-red', group: left, tests: F, known: onTarget, ...asNamed };
        return { step: 'wait-target', group: left, tests: onTarget, proof: probe ? 'probe' : 'earlier' };
      }
    }
    const checkRed = probe?.check && probe.status === 'red' ? ((probe.failures || []).length ? probe.failures.filter((n) => F.includes(n)) : F) : [];
    if (!flakyOnly && checkRed.length) {
      if (targetRedMode === 'past' && pastOk && !kr) return { step: 'known-red', group: left, tests: F, known: checkRed, quarantine: true, ...C };
      return { step: 'wait-target', group: left, tests: checkRed, proof: 'check', others: F.filter((n) => !checkRed.includes(n)) };
    }
  }
  // The narrowing steps: by name (land nothing) when the red names its tests and the land script honours STUDIO_LAND_PROBE.
  const byName = byNameOk && main.status === 'red' && !main.compileOnly && F.length > 0 && namesOk(F);
  const N = byName ? { run: 'name', lands: false, tests: F, byName: true } : C;
  if (orderRed(results)) return { step: 'next-round', rule: 'order', tests: F, rounds: [left] }; const w = of('without')[0];
  const a = of('apart')[0]; const unproved = aloneCheck && byName && neverAlone(main, results);
  const suspectHolds = ties?.suspect && ties.sp?.rule !== 'ranker' && left.includes(ties.suspect) && !(w && w.status !== 'pass');
  if (targetCheck && !of('probe').length && !of('bisect').length && main.status === 'red' && !main.compileOnly && F.length && namesOk(F)) {
    if (!targetFirst && left.length > 1 && ties === undefined) return { step: 'ties', red: main };
    if (targetFirst || (!suspectHolds && !ties?.compile?.length)) return checkProbe(F);
  }
  // 3.41 (b) guilty: each owner (at most bisectMax) runs the failing tests by name alone on the target; the first red one is held.
  const al = of('owner-alone');
  if (guilty && byName && owners && !hold?.length && ownTestsRed === 'hold') {
    const { red, next } = nextOwner({ F, owners, lanes: left, cap: ownCap, ran: al });
    if (next && al.length < bisectMax) return { step: 'owner-alone', group: [next], ...N };
    if (red.length) return { step: 'own', lanes: red, tests: F, decided: false, proof: 'alone', rounds: [left.filter((t) => !red.includes(t))] };
  }
  if (unproved && w?.status === 'pass' && w.byName) return batchAlone(left, F); if (w?.status === 'pass') return ties?.sp?.rule === 'ranker' ? rankedStep({ w, of, left, F, N, byName, guilty }) : { step: 'handback', lanes: [w.suspect], cause: 'evidence', red: main, rounds: byName ? [left.filter((t) => t !== w.suspect)] : [] };
  if (a?.status === 'pass' && !byName) return { step: 'next-round', rounds: [a.tied || []] };
  const bis = of('bisect');
  if (unproved && left.length === 1 && !bis.length && !of('confirm').length) return batchAlone(left, F); if (left.length === 1 && !bis.length && !of('confirm').length) return { step: 'handback', lanes: left, cause: 'red', red: main, rounds: [], proof: 'alone' };
  const apartGreen = byName && a?.status === 'pass';
  if (!bis.length && !apartGreen) {
    if (ties === undefined) return { step: 'ties', red: main };
    if (!w && !a && ties?.compile?.length) return { step: 'handback', lanes: ties.compile, cause: 'compile', red: main, rounds: [left.filter((t) => !ties.compile.includes(t))] };
    if (!w && !a && ties?.suspect && left.includes(ties.suspect)) return { step: 'without', group: left.filter((t) => t !== ties.suspect), suspect: ties.suspect, ...N };
    if (!w && !a && (ties?.tied || []).length >= 2 && (ties?.untied || []).length) return { step: 'apart', group: ties.untied.slice(), tied: ties.tied.slice(), ...N };
  }
  // The prefix search. Complete runs: a green prefix lands and the search goes on past it. By name: nothing lands, so each step
  // runs the whole prefix; an untied group found green by name is a green prefix to start from.
  const order = apartGreen ? [...a.group, ...a.tied.filter((t) => !a.group.includes(t))] : lanes.slice();
  const sig = F.length ? new Set(F) : null;
  let lo = apartGreen ? a.group.length : 0;
  let hi = order.length;
  let bad = main;
  // 2.90: a step's prefix length (n) when every step has one (two steps of one round, on two gates); else the halving order.
  if (bis.length && bis.every((b) => Number.isFinite(b.n))) {
    for (const b of bis) if (b.status !== 'pass' && b.n > lo && b.n < hi) { hi = b.n; bad = b; }
    for (const b of bis) if (b.status === 'pass' && b.n > lo && b.n < hi) lo = b.n;
  } else for (const b of bis) { const mid = Math.floor((lo + hi) / 2); if (b.status === 'pass') lo = mid; else { hi = mid; bad = b; } }
  const after = (t) => (byName ? order.filter((x) => x !== t) : order.slice(order.indexOf(t) + 1));
  if (!byName && hi - lo > 1 && sig && bis.length >= bisectMax) return { step: 'handback', lanes: order.slice(lo, hi), cause: 'capped', red: bad, rounds: [order.slice(hi)], green: order.slice(0, lo), runs: bis.length };
  // 2.90 (pair: a second gate): by name, two prefixes at a third and two thirds, run at once; neither lands.
  if (pair && byName && hi - lo >= 3) { const a = lo + Math.round((hi - lo) / 3); const b = lo + Math.round((2 * (hi - lo)) / 3); return { step: 'bisect', group: order.slice(0, a), prefix: order.slice(0, a), ...N, also: { group: order.slice(0, b), prefix: order.slice(0, b) } }; }
  if (hi - lo > 1) { const mid = Math.floor((lo + hi) / 2); return { step: 'bisect', group: byName ? order.slice(0, mid) : order.slice(lo, mid), prefix: order.slice(0, mid), ...N }; }
  const culprit = order[hi - 1];
  const conf = of('confirm')[0];
  if (conf) {
    // 3.41 (b) guilty, no single lane reproduces: the red set again by name; red: a combination (its last lane goes back), green: flaky.
    const rep = of('repeat')[0];
    if (guilty && byName && conf.status === 'pass' && bad === main && !rep) return { step: 'repeat', group: order.slice(0, hi), ...N };
    if (guilty && byName && conf.status === 'pass' && rep?.status !== 'pass') return { step: 'handback', lanes: [culprit], cause: 'combination', red: rep || bad, with: order.slice(0, hi - 1), rounds: [left.filter((t) => t !== culprit)] };
    if (guilty && byName && conf.status === 'pass') return { step: 'next-round', rule: 'flaky', tests: F, rounds: [left.slice()] };
    if (conf.status === 'pass') return { step: 'next-round', passedAlone: culprit, ...(guilty ? { rule: 'flaky', tests: F } : {}), rounds: byName ? [order.slice(0, hi - 1), [culprit], order.slice(hi)].filter((x) => x.length) : [order.slice(hi)] };
    return { step: 'handback', lanes: [culprit], cause: 'red', red: conf, rounds: [after(culprit)], proof: 'alone', green: order.slice(0, hi - 1) };
  }
  // No blame by elimination (2.83): a culprit that was not red by itself is run alone first (by name when the names are known).
  if (!((bad.group || []).length === 1 && bad.group[0] === culprit)) return { step: 'confirm', group: [culprit], ...N };
  return { step: 'handback', lanes: [culprit], cause: 'red', red: bad, rounds: [after(culprit)], proof: 'alone', green: order.slice(0, hi - 1) };
}

/** A flaky-list matcher for callers that pass none: harness/engine-flakes.mjs flakyMatcher's rule (a name, or a prefix ending in *). */
const listed = (list = []) => {
  const L = (Array.isArray(list) ? list : []).filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim());
  return (n) => L.some((p) => (p.endsWith('*') ? String(n).startsWith(p.slice(0, -1)) : String(n) === p));
};
/** The first red of a round, the lanes still in it and its failing tests, as nextStep reads them. */
function redOf(lanes, results) {
  const landed = new Set(results.filter((x) => x.status === 'pass' && LANDS.has(x.kind) && !x.byName)
    .flatMap((x) => x.group || []));
  const opening = results.filter((x) => ['land', 'retry', 'known-red'].includes(x.kind));
  const main = [...opening].reverse().find((x) => x.status === 'red' || x.status === 'conflict') || results[0] || null;
  return { left: lanes.filter((t) => !landed.has(t)), main, F: [...new Set(Array.isArray(main?.failures) ? main.failures : [])] };
}

/**
 * nextStep's input for a round: cfg is engines.<x>, state what the round did, live what only a running train has.
 * A red whose tests a lane owns goes to that owner's run alone by name. A red no lane owns, with engines.<x>.targetRed
 * "past" (the owner's standing permission), runs the target alone by name first and, red there, is quarantined (pastOk).
 * Without "past": the retry, the check of the target, then waiting for the target or a person.
 */
export function stepInput({
  cfg = {}, lanes = [], results = [], ties = undefined, owners = undefined, hold = null, state = {}, live = {},
} = {}) {
  const guilty = live.guilty ?? true;
  const byNameOk = live.byNameOk ?? (!state.nameCut && Boolean(state.probeHonoured));
  const flaky = live.flaky || listed(cfg.flakyTests);
  const ownTestsRed = cfg.ownTestsRed === 'hunt' ? 'hunt' : 'hold';
  const ownCap = Number.isFinite(state.ownCap) ? state.ownCap : OWN_CAP;
  const { left, main, F } = redOf(lanes, results);
  // W6.d: one lane alone tied to every failing test owns them all, so the existing owner path (and its proof) takes it.
  const ic = main?.status === 'red' && !main.compileOnly && owners ? culpritOf({ cfg, owners, tests: F, lanes: left, flaky }) : null;
  const own = ic?.proof === 'file'; // a namespace tie is left to the evidence step, which names the file that ties them
  if (own) owners = Object.defineProperty(Object.fromEntries(F.map((t) => [t, [ic.lane]])), 'capped', { value: [] });
  if (own && ties === undefined) ties = { tied: [ic.lane], untied: left.filter((t) => t !== ic.lane), suspect: ic.lane, rule: 'instant' };
  const proofs = byNameOk && main?.status === 'red' && !main.compileOnly && F.length > 0 && Boolean(retryNames(F))
    && !F.every((n) => flaky(n));
  const owned = proofs && owners ? ownVerdict({ tests: F, owners, lanes: left, cap: ownCap }).leave : [];
  const alone = results.filter((x) => x.kind === 'owner-alone');
  const ownerProof = guilty && ownTestsRed === 'hold' && !hold?.length && owned.length > 0
    && owned.length <= (live.bisectMax ?? 3) && !alone.some((x) => x.status === 'red')
    && owned.some((t) => !alone.some((x) => x.group?.[0] === t));
  const targetChecked = Boolean(state.targetChecked) || results.some((x) => x.kind === 'probe' && x.check);
  const past = cfg.targetRed === 'past';
  const targetFirst = past && proofs && owners !== undefined && owned.length === 0 && !targetChecked && left.length > 0;
  return {
    lanes, results, ties, ...(ownCap < OWN_CAP ? { ownCap } : {}), ownTestsRed, owners, hold, flaky,
    ...(live.flakyRetries !== undefined ? { flakyRetries: live.flakyRetries } : {}),
    // No retry of the stage while a proof is due, nor once the target alone was red on these tests (the stage is not what is wrong).
    stageRetry: (live.stageRetry ?? (!state.stageRetried && Boolean(state.stageRetryOn))) && !ownerProof && !targetFirst
      && !(past && results.some((x) => x.kind === 'probe' && x.check && x.status === 'red')),
    targetRed: live.targetRed || state.targetRed || [], knownRed: live.knownRed ?? Number(cfg.knownRedHours) > 0,
    ...(live.bisectMax !== undefined ? { bisectMax: live.bisectMax } : {}), byNameOk, pair: Boolean(live.pair),
    targetCheck: (live.targetCheck ?? !targetChecked) && !ownerProof, targetFirst, aloneCheck: byNameOk && orderMatters(main),
    targetRedMode: past ? 'past' : 'stop', pastOk: live.pastOk ?? past,
    ...(live.timeoutRetry ? { timeoutRetry: live.timeoutRetry } : {}),
    ...(cfg.retryMaxFailures !== undefined ? { retryMaxFailures: cfg.retryMaxFailures } : {}),
    ...(guilty ? { guilty: true } : {}),
  };
}

/**
 * W6.d: instantCulprit with engines.<x>.instantCulprit (false: off) and engines.<x>.flakyTests; the lanes' namespaces and
 * changed files from `facts`, else from owners.facts (harness/culprit-facts.mjs, set where the owners are found).
 */
export function culpritOf({ cfg = {}, owners = {}, tests = [], lanes = [], flaky = null, facts = {} } = {}) {
  const f = { ...(owners?.facts || {}), ...Object.fromEntries(Object.entries(facts || {}).filter(([, v]) => v)) };
  const on = cfg.instantCulprit !== false;
  return instantCulprit({ tests, lanes, owners, namespaces: f.namespaces, files: f.files, flaky: flaky || cfg.flakyTests, on });
}

/**
 * Minutes a red waits for a person's `train decide` once its owners are known (engines.<x>.overseerWindowMin). No window
 * when a lane owns a failing test (its proof runs), nor when the studio lets the train settle a red target itself
 * (engines.<x>.targetRed "past") and the tests can run by name: the harness has a proof of its own to run.
 */
export function redWaitMin({ cfg = {}, owners = {}, tests = [], lanes = [], byNameOk = true, namespaces, files } = {}) {
  const win = Number(cfg.overseerWindowMin) || 0;
  if (!(win > 0) || cfg.ownTestsRed === 'hunt') return win > 0 && cfg.ownTestsRed === 'hunt' ? win : 0;
  if (ownVerdict({ tests, owners, lanes }).leave.length > 0) return 0;
  if (culpritOf({ cfg, owners, tests, lanes, facts: { namespaces, files } })) return 0;
  return cfg.targetRed === 'past' && byNameOk && tests.length > 0 && Boolean(retryNames(tests)) ? 0 : win;
}

/**
 * 3.51 (f3): a suspect only the red ranker named (red-rank.mjs, no file tie) whose batch was green without it: no proof
 * (2.83). It runs alone; red alone hands it back. Green alone: the guilty rule, the red set again by name; red again
 * is a combination (it goes back: without it the set was green), green is flaky, next round. Complete runs: the run
 * without it landed the others, and a green alone lands it.
 */
function rankedStep({ w, of, left, F, N, byName, guilty }) {
  const s = w.suspect;
  const rest = left.filter((t) => t !== s);
  const cf = of('confirm').find((x) => (x.group || []).length === 1 && x.group[0] === s);
  if (!cf) return { step: 'confirm', group: [s], ...N };
  if (cf.status !== 'pass') return { step: 'handback', lanes: [s], cause: 'red', red: cf, rounds: [rest], proof: 'alone' };
  const rep = of('repeat')[0];
  if (guilty && byName && !rep) return { step: 'repeat', group: left.slice(), ...N };
  const back = { step: 'handback', lanes: [s], cause: 'combination', red: rep, with: rest, rounds: [rest] };
  if (guilty && byName && rep.status !== 'pass') return back;
  return { step: 'next-round', passedAlone: s, ...(guilty ? { rule: 'flaky', tests: F } : {}), rounds: [left.slice()] };
}

/**
 * `bisect-plan`: the steps nextStep would take for made-up outcomes (read-only, nothing runs). lanes: task ids in
 * order; red: lanes that break any group; flakyRed; targetRed; passOnRetry; tied; byName: the land script honours
 * STUDIO_LAND_PROBE; noNames: the red names no test. landMin / nameMin: minutes of a complete run and of a run by
 * name. targetCheck / targetRedMode: as nextStep (one check per plan). [{ step, group, status, run, lands, minutes }].
 */
export function bisectPlan({ lanes = [], red = [], flakyRed = false, targetRed = false, passOnRetry = 0, tied = [], flakyRetries = 2, bisectMax = 3, knownRed = false, byName = true, noNames = false, landMin = 60, nameMin = 5, targetCheck = false, targetRedMode = 'stop' } = {}) {
  const TF = 'Made.Up.Flaky.Test';
  const TR = 'Made.Up.Red.Test';
  const steps = [];
  const pending = [lanes.slice()];
  for (let guard = 0; guard < 80 && pending.length;) {
    const round = pending.shift();
    if (!round.length) continue;
    const results = [];
    let retry = 0;
    for (; guard < 80; guard += 1) {
      const t = results.length ? (tied.length === 1 && round.includes(tied[0]) ? { suspect: tied[0], tied, untied: round.filter((x) => !tied.includes(x)) } : tied.filter((x) => round.includes(x)).length >= 2 ? { suspect: null, tied: tied.filter((x) => round.includes(x)), untied: round.filter((x) => !tied.includes(x)) } : null) : undefined;
      const st = nextStep({ lanes: round, results, ties: t, flaky: (n) => n === TF, flakyRetries, stageRetry: false, knownRed, bisectMax, byNameOk: byName, namesOk: () => !noNames, targetCheck: targetCheck && !steps.some((x) => x.step === 'probe'), targetRedMode, pastOk: true });
      if (st.step === 'done') break;
      if (['handback', 'next-round', 'wait-target'].includes(st.step)) {
        steps.push({ step: st.step, group: st.lanes || st.group || [], ...(st.cause ? { cause: st.cause } : {}) });
        if (st.step !== 'wait-target') pending.unshift(...(st.rounds || []).filter((x) => x.length));
        else pending.length = 0;
        break;
      }
      const g = st.group || [];
      if (st.step === 'retry') retry += 1;
      const lanesRed = g.some((x) => red.includes(x));
      // Made-up outcomes: a red lane breaks every group it is in; a test red on the target breaks every run but one that leaves it
      // out (known-red); a flaky test that passes on retry N breaks the first land run and the retries before N.
      let bad = false;
      if (st.step === 'known-red') bad = lanesRed;
      else if (st.step === 'probe') bad = targetRed && (flakyRed || Boolean(st.check));
      else if (lanesRed || (targetRed && (flakyRed || targetCheck))) bad = true;
      else if (flakyRed && passOnRetry > 0) bad = (st.step === 'land' && !results.length && steps.filter((x) => x.status).length === 0) || (st.step === 'retry' && retry < passOnRetry);
      const status = bad ? 'red' : 'pass';
      steps.push({ step: st.step, group: g, status, run: st.run, lands: st.lands, minutes: st.run === 'name' ? nameMin : landMin });
      results.push({ kind: st.step, group: g, status, failures: bad ? [flakyRed ? TF : TR] : [], byName: Boolean(st.byName), ...(st.check ? { check: true } : {}), ...(st.suspect ? { suspect: st.suspect } : {}), ...(st.tied ? { tied: st.tied } : {}) });
      guard += 1;
    }
  }
  return steps;
}
