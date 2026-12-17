/**
 * harness/rules-skip.mjs — the rules check skipped on an ignore-only batch, with a carried debt. A batch whose every
 * changed path matches engines.<x>.rules.focus.ignore (an art-only batch) runs no rules test, even where the studio asks
 * for the full suite every time (fullEveryHours 0): it owes a full run instead (.studio/engine/<x>-rules-owed.json).
 * The next batch that touches a path the ignore list does not match pays it with the full rules run, and only a green
 * full run clears it. An empty change list, a mixed batch or an unknown change list is never a skip; an invalid ignore
 * pattern matches nothing (engine-rules.mjs ignoreSplit). Off: engines.<x>.rules.focus.skipIgnoreOnly false.
 * Before the gate, a train's batch check (repo and tip given) records its lane heads and keeps what a shrink-only restart
 * may keep (train-restart.mjs restartReuseAt; off: engines.<x>.restartReuse false).
 */
import { readJson, writeJson } from './fsafe.mjs';
import { engineFileOf } from './helpers.mjs';
import { ignoreSplit, ownPaths } from './engine-rules.mjs';
import { engineTarget } from './engine-tracks.mjs';
import { mainRoot } from './worktree.mjs';
import { restartReuseAt } from './train-restart.mjs';

export const owedFile = engineFileOf('rules-owed.json');
const TRAINS_KEPT = 20;

/** engines.<x>.rules.focus.skipIgnoreOnly as the studio wrote it (rulesConfig does not carry it): false turns the skip off. */
export function skipIgnoreOnlyOn(root, engine) {
  try { return engineTarget(engine, { root })?.cfg?.rules?.focus?.skipIgnoreOnly !== false; } catch { return true; }
}

/**
 * The decision for one batch. changed: its changed repo paths (null: unknown); cfg: rulesConfig's result; owed: the debt
 * record (or true) when a full run is owed. { skip: true, shards: 0, owe: 'full', why, since } or { skip: false, runFull }.
 */
export function rulesSkip({ changed = null, cfg = null, owed = null, now = Date.now(), on = true } = {}) {
  const runFull = Boolean(owed);
  const no = (why) => ({ skip: false, runFull, why });
  if (on === false || cfg?.focus?.skipIgnoreOnly === false) return no('the skip is off (rules.focus.skipIgnoreOnly false)');
  if (!cfg?.focus) return no('no rules.focus, so no ignore list');
  if (!Array.isArray(changed)) return no('the batch\'s changed paths are not known');
  const paths = [...new Set(changed.map((p) => String(p || '').replace(/\\/g, '/')).filter(Boolean))];
  if (!paths.length) return no('the batch changes no path');
  const ig = ignoreSplit(paths, cfg.focus.ignore || []);
  if (ig.kept.length || ig.ignored.length !== paths.length) return no(`${ig.kept.length} changed path(s) not under rules.focus.ignore`);
  const why = `every changed path (${paths.length}) matches rules.focus.ignore: no rules test runs; `
    + 'a full rules run is owed by the next batch that touches a rules path';
  return { skip: true, shards: 0, owe: 'full', why, since: new Date(now).toISOString() };
}

/** The debt: { owe: 'full', since, trains: [ids] } or null. */
export function readRulesOwed(root, engine) {
  const j = readJson(owedFile(root, engine), null);
  return j && j.owe === 'full' && typeof j.since === 'string' ? j : null;
}

/** Record (or extend) the debt for a skipped train; `since` stays the first skip's time. */
export function noteRulesOwed(root, engine, { train = '', now = Date.now() } = {}) {
  const was = readRulesOwed(root, engine);
  const trains = [...(was?.trains || []), String(train || '')].filter(Boolean).slice(-TRAINS_KEPT);
  const rec = { owe: 'full', since: was?.since || new Date(now).toISOString(), trains };
  try { writeJson(owedFile(root, engine), rec); } catch { /* the next batch runs as it would without the record */ }
  return rec;
}

/** Did a rules result run the whole suite green? rulesGate's (green, mode 'full') or fullRulesRun's (status pass, not notFull). */
export const greenFull = (r) => Boolean(r) && r.mode === 'full' && !r.skipped && !r.notFull && (Boolean(r.green) || r.status === 'pass');

/** After a rules run: a green full run clears the debt; anything else keeps it. { cleared, owed }. */
export function settleRulesOwed(root, engine, result) {
  const owed = readRulesOwed(root, engine);
  if (!owed) return { cleared: false, owed: null };
  if (!greenFull(result)) return { cleared: false, owed };
  const paid = { owe: 'none', paidAt: new Date().toISOString(), trains: owed.trains };
  try { writeJson(owedFile(root, engine), paid); } catch { return { cleared: false, owed }; }
  return { cleared: true, owed: null };
}

const changedOfLanes = (o) => {
  try { return [...new Set((o.lanes || []).flatMap((l) => ownPaths(o.repo, o.tip, l.head) || []))]; } catch { return null; }
};

/** engines.<x>.restartReuse as the studio wrote it: false turns the restart reuse off. */
export function restartReuseOn(root, engine) {
  try { return engineTarget(engine, { root })?.cfg?.restartReuse !== false; } catch (e) {
    process.stderr.write(`[rules-skip] ${engine}: engines.${engine}.restartReuse not read (${e?.message || e}): on\n`);
    return true;
  }
}
/** The restart reuse before a batch check; a failure is said and the check runs as before. */
function restartStep(restart, o) {
  try { restart(o, { on: restartReuseOn(o.root, o.engine) }); } catch (e) {
    (o.log || (() => {}))(`[engine-rules] ${o.engine}: restart reuse not applied: ${String(e?.message || e).slice(0, 200)}`);
    process.stderr.write(`[rules-skip] restart reuse not applied: ${e?.message || e}\n`);
  }
}

/**
 * rulesGate (engine-rules.mjs) with the skip in front: an ignore-only batch returns a skipped result with no shard run and
 * records the debt; an owed debt makes the batch's check a full run; a green full run pays it. Same arguments and result
 * shape as rulesGate. changedOf(o) gives the batch's changed paths (default: the union of each lane's own paths).
 */
export function withRulesSkip(gate, { changedOf = changedOfLanes, now = () => Date.now(), restart = restartReuseAt } = {}) {
  return (o = {}) => {
    const root = o.root || mainRoot();
    const engine = o.engine || 'unity';
    if (o.repo && o.tip && o.id && (o.lanes || []).length) restartStep(restart, { ...o, root, engine });
    // With rules.shards.ignore the shard keys leave the ignored paths out already: such a batch reuses every green
    // shard at no cost and owes nothing, so the gate answers as it always has.
    if (!o.cfg || !(o.lanes || []).length || o.cfg.shards?.ignore) return gate(o);
    const owed = readRulesOwed(root, engine);
    const d = rulesSkip({ changed: changedOf(o), cfg: o.cfg, owed, now: now(), on: skipIgnoreOnlyOn(root, engine) });
    const log = o.log || (() => {});
    if (d.skip) {
      const rec = noteRulesOwed(root, engine, { train: o.id, now: now() });
      log(`[engine-rules] ${engine}: rules check skipped: ${d.why} (owed since ${rec.since.slice(0, 16)})`);
      const none = { kept: o.lanes.slice(), dropped: [], owned: [], runs: 0, ms: 0, mode: 'skip', filter: '' };
      return { ran: false, skipped: true, ignoreOnly: true, shards: 0, owe: 'full', why: d.why, ...none };
    }
    if (!d.runFull) return gate(o);
    log(`[engine-rules] ${engine}: a full rules run is owed since ${owed.since.slice(0, 16)} (an ignore-only batch skipped it): `
      + 'this batch\'s check runs in full');
    const r = gate({ ...o, full: true });
    const st = settleRulesOwed(root, engine, r);
    log(`[engine-rules] ${engine}: the owed full rules run ${st.cleared ? 'is paid (green)' : 'is still owed (not a green full run)'}`);
    return { ...r, owedFull: true, owedPaid: st.cleared };
  };
}
