/**
 * harness/truth-qw.mjs — the small calls the supervisor, the rules check and the stats records make into the spend and
 * telemetry modules, kept here so the big files carry one line each:
 *   notePoolStart      a Line Producer pool start that used the task's tier says tier_model_picked (task-tier.mjs);
 *   statsTickOrThrow   the daemon's stats tick (stats/tick.mjs); a failed tick throws, so the pass's line says it;
 *   verdictRun         every red rules part gets its verdict line and rules_red_verdict (rules-red-verdict.mjs);
 *   redBeforeTimeout   parts that ended red with named tests are judged although a later part timed out;
 *   cancelledEnv, cancelledTrainOf   the cancel fact of a train (train-cancel-note.mjs) for a red's category.
 * Nothing here decides more than its caller already did: a verdict says what the check does with the red.
 */
import fs from 'node:fs';
import path from 'node:path';
import { notePoolTierStart } from './task-tier.mjs';
import { classifyRedRulesPart, redListsOf, noteRedVerdict } from './rules-red-verdict.mjs';
import { cancelFactFromEnv } from './train-cancel-note.mjs';
import { failingTests } from './test-names.mjs';
import { judged as qJudged, namesInForce } from './engine-quarantine.mjs';
import { mainRoot } from './worktree.mjs';
import { readJson } from './fsafe.mjs';

const say = (m) => console.error(m);

/** After a pool start (supervisor): tier_model_picked when the start kept its tier's model. Never throws. */
export async function notePoolStart(taskId, lr, deps = {}) {
  try {
    const events = deps.events || (await import('./event.mjs')).readRecentEvents(20000);
    return notePoolTierStart(taskId, lr, { events, ...(deps.signal ? { signal: deps.signal } : {}) });
  } catch (err) {
    say(`[supervisor] ${taskId}: the tier signal was not written (${err.message})`);
    return null;
  }
}

/** One stats tick for the daemon. now: ms. A tick that reports ok false throws its why (already said by the tick). */
export async function statsTickOrThrow(root, now, deps = {}) {
  const tick = deps.statsTick || (await import('./stats/tick.mjs')).statsTick;
  const r = await tick(root, { now, ...(deps.tickDeps ? { deps: deps.tickDeps } : {}) });
  if (r && r.ok === false) throw new Error(String(r.why || 'the stats tick failed').slice(0, 200));
  return r;
}

/**
 * The verdict today's check gives a red: the classifier's known-red or flaky only where the check lets the red pass
 * here (every failing test quarantined and engines.<x>.quarantineTrustNames on); otherwise stop (the red is narrowed
 * and judged), with the classifier's reason kept. qn: the engine's quarantined names in force.
 */
export function effectiveVerdict(c, { qn = [], failures = [], trust = false } = {}) {
  const passes = Boolean(trust) && qn.length > 0 && failures.length > 0 && qJudged(failures, qn).only;
  if (passes || c.verdict === 'stop') return c;
  return { ...c, verdict: 'stop', reason: `${c.reason}_not_passed`,
    why: `${c.why}, but the check still narrows this red (it lets only a red on quarantined tests pass, with quarantineTrustNames)` };
}

/**
 * The rules gate's run with a verdict on each red part: one line and one rules_red_verdict per part filter per gate.
 * Runs on the target itself (sha === o.tip) are the target's red, not a lane's: no verdict. run: the gate's runner.
 */
export function verdictRun(o, qn, run) {
  const seen = new Set();
  const engine = o.engine || 'unity';
  return (a) => {
    const r = run(a);
    if (r?.status !== 'red' || (o.tip && a?.sha === o.tip)) return r;
    const part = String(r.part?.filter || a?.sel?.filter || 'whole');
    if (seen.has(part)) return r;
    seen.add(part);
    try {
      const lists = redListsOf(o.root || process.cwd(), engine);
      const failures = Array.isArray(r.failures) ? r.failures : [];
      const c = classifyRedRulesPart({ failingTests: failures, knownRedSet: lists.knownRed, flakySet: [...lists.flaky, ...qn] });
      const v = effectiveVerdict(c, { qn, failures, trust: o.cfg?.quarantineTrustNames });
      const deps = { log: o.log || say, ...(o.signal ? { signal: o.signal } : {}) };
      noteRedVerdict({ engine, train: String(o.id || ''), part, result: v }, deps);
    } catch (err) {
      (o.log || say)(`[engine-rules] ${engine}: no verdict for the red part ${part} (${err.message})`);
    }
    return r;
  };
}

/** The rules gate's quarantined names (with a cfg) and its runner with verdicts: { qn, run0 }. run: runRulesAt. */
export function gateRunners(o, run) {
  const qn = o.cfg ? namesInForce(o.root || mainRoot(), o.engine || 'unity', o.env || process.env) : [];
  return { qn, run0: verdictRun(o, qn, o.run || run) };
}

/**
 * The parallel parts' results (rules-parts.mjs): true when every part that did not finish timed out and at least one
 * part ended red with named failing tests. The timeout excuses only the unfinished parts: the red is judged.
 */
export function redBeforeTimeout(rs = [], log = say, engine = 'engine') {
  const errs = rs.filter((r) => r?.status === 'error');
  if (!errs.length || errs.some((r) => !r.timedOut || r.notJudged || r.cancelled)) return false;
  const reds = rs.filter((r) => r?.status === 'red' && failingTests(String(r.text || '')).length);
  if (!reds.length) return false;
  log(`[engine-rules] ${engine}: ${errs.length} part(s) timed out, but ${reds.map((r) => r.filter).join(', ')} ended red with named `
    + 'failing tests before that: the red is judged; the timeout excuses only the parts that did not finish');
  return true;
}

/** The train a run belongs to was cancelled by a person (its STUDIO_TRAIN_CANCEL handle). */
export const cancelledEnv = (env = process.env) => cancelFactFromEnv(env).cancelled === true;

/**
 * The cancel record of the train a red row belongs to: { engine, train } or null. trainId may carry the rules check's
 * suffix (<train>-whole, <train>-s1, ...): a cancel of <train> covers it. Reads .studio/train/<engine>-cancel.json.
 */
export function cancelledTrainOf(root, trainId) {
  const id = String(trainId || '');
  const dir = path.join(root || '', '.studio', 'train');
  if (!root || !id || !fs.existsSync(dir)) return null;
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('-cancel.json'))) {
    const j = readJson(path.join(dir, f), null);
    const t = String(j?.train ?? j?.id ?? j?.trainId ?? '');
    if (t && (id === t || id.startsWith(`${t}-`))) return { engine: f.slice(0, -'-cancel.json'.length), train: t };
  }
  return null;
}

/** Studio Status's post-land ladder lines (post-land-ladder.mjs ladderLine), one per engine that has one to say. */
export async function ladderLines(root, engines = []) {
  const out = [];
  for (const e of engines || []) {
    try {
      const l = (await import('./post-land-ladder.mjs')).ladderLine(root, e.engine || e.name);
      if (l) out.push(l);
    } catch (err) { say(`[communicator] the ${e.engine || e.name} ladder line is unreadable (${err.message})`); }
  }
  return out;
}
