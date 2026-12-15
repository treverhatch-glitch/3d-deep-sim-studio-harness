/**
 * harness/train-extra2.mjs — the engine train's calls into the cost and speed modules, kept out of harness/unity-train.mjs
 * so each call there stays one statement: the ignore-only rules skip (rules-skip.mjs), one compile per tree
 * (compile-reuse.mjs), the facts the instant culprit reads (culprit-facts.mjs), the hand-in pre-verify (pre-verify.mjs),
 * batch shaping (batch-shape.mjs) and the Play selection with play.focus.auto and the graphics tier (play-auto.mjs,
 * play-tiers.mjs). Each switch is the module's own (engines.<x>.*: false turns it off, and the train acts as before).
 */
import { settleRulesOwed } from './rules-skip.mjs';
import { fullRulesRun } from './engine-rules.mjs';
import { compileKeyNow, noteCompileKey, skipCompileHint } from './compile-reuse.mjs';
import { culpritFacts } from './culprit-facts.mjs';
import { preVerifyLane } from './pre-verify.mjs';
import { autoPlaySelection } from './play-auto.mjs';
import { withTier, tierRunHint } from './play-tiers.mjs';
import { noteCompiled, crowdedSay } from './queue-compile.mjs';

export { withRulesSkip } from './rules-skip.mjs';
export { shapePick } from './batch-shape.mjs';

/**
 * A red's owners carry `capped` and, read on first use only (git reads per lane), `facts` for the instant culprit
 * (engine-steps.mjs culpritOf). f: culpritFacts's arguments. Returns owners.
 */
export function ownersWith(owners, capped, f) {
  let facts;
  const read = () => {
    if (facts === undefined) { try { facts = culpritFacts(f); } catch { facts = {}; } }
    return facts;
  };
  Object.defineProperty(owners, 'capped', { value: capped });
  Object.defineProperty(owners, 'facts', { get: read });
  return owners;
}

/** The Play selection: play.focus.auto's (playSelection's own when auto is not set), with its graphics tier added. */
export function playPick(o = {}) {
  const sel = autoPlaySelection(o);
  try { return withTier(sel, { changed: o.changed, cfg: o.cfg }); } catch { return sel; }
}

/**
 * The train's Play selection call, call(select): `select` takes playSelection's arguments and gives playPick's result,
 * with play.focus.auto's manifests read from `dir`.
 */
export const playVia = (dir, call) => call((o) => playPick({ ...o, dir }));

/**
 * The run hints of the cost modules: run.playTier for a Play selection with a tier, and run.skipCompile when `built`
 * ({ tree, command }: the land run's tree and land command) compiled green with this version and defines and the land
 * script echoes run.skipCompile. {} when neither applies.
 */
export function costHints(px, play = null, built = null) {
  const { root, engine, repo, s } = px;
  const h = {};
  try { Object.assign(h, tierRunHint(play, s.cfg)); } catch { /* no tier hint */ }
  if (built?.tree) {
    try {
      const key = compileKeyNow({ root, engine, repo, tree: built.tree, cfg: s.cfg });
      Object.assign(h, skipCompileHint({ root, engine, cfg: s.cfg, tree: built.tree, command: built.command, ...key }).hints);
    } catch { /* the land run compiles */ }
  }
  return h;
}

/** A compile-first green: queue-compile's record, then its key (engine version and defines) for the land run's skip. */
export function compiledKeyed(px, o) {
  const { root, engine, repo, s } = px;
  noteCompiled(root, engine, o);
  try {
    noteCompileKey(root, engine, { tree: o.tree, command: o.command, ...compileKeyNow({ root, engine, repo, tree: o.tree, cfg: s.cfg }),
      by: o.by });
  } catch { /* the next land run compiles */ }
}

/** The periodic full rules run (deps.fullRulesRun or fullRulesRun); its result settles the ignore-only debt first. */
export function settledFull(deps, o) {
  const fr = (deps?.fullRulesRun || fullRulesRun)(o);
  try { settleRulesOwed(o.root, o.engine, { ...fr, mode: fr?.notFull ? 'shards' : 'full' }); } catch { /* the debt stays */ }
  return fr;
}

/**
 * The hand-in's last words: pre-verify (only where the queueTests door did not run: qt is null) and the crowded files.
 * { stop } is the refusal to return (the lane is red on the target with it alone); else { say } to append.
 * train: { chainOnTarget, unionOf } of the engine train.
 */
export function handInVerify({ root, engine, task, br, s, qt, crowded }, train) {
  let say = '';
  if (!qt) {
    const pv = preVerifyLane({ root, engine, task, branch: br, target: s.target, cfg: s.cfg, deps: { settings: s, train } });
    if (!pv.queue) return { stop: { ok: false, error: 'pre-verify', message: `${task} was not queued: ${pv.note}` }, say };
    if (pv.verdict !== 'off') say += `\n${pv.note}`;
  }
  if (crowded && Object.keys(crowded).length) say += `\n${crowdedSay(crowded)}`;
  return { stop: null, say };
}
