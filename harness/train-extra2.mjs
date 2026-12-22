/**
 * harness/train-extra2.mjs — the engine train's calls into the cost and speed modules, kept out of harness/unity-train.mjs
 * so each call there stays one statement: the ignore-only rules skip (rules-skip.mjs), one compile per tree
 * (compile-reuse.mjs), the facts the instant culprit reads (culprit-facts.mjs), the hand-in pre-verify (pre-verify.mjs),
 * batch shaping (batch-shape.mjs) and the Play selection with play.focus.auto and the graphics tier (play-auto.mjs,
 * play-tiers.mjs). Each switch is the module's own (engines.<x>.*: false turns it off, and the train acts as before).
 */
import { settleRulesOwed } from './rules-skip.mjs';
import { fullRulesRun } from './engine-rules.mjs';
import { compileKeyFor, compileReuse, compileReuseOf, noteCompileKey, skipCompileHint } from './compile-reuse.mjs';
import { signal as emitSignal } from './signals.mjs';
import { playPartsHint } from './test-split.mjs';
import { culpritFacts } from './culprit-facts.mjs';
import { preVerifyLane } from './pre-verify.mjs';
import { autoPlaySelection } from './play-auto.mjs';
import { withTier, tierRunHint } from './play-tiers.mjs';
import { noteCompiled, crowdedSay } from './queue-compile.mjs';

export { withRulesSkip } from './rules-skip.mjs';
export { shapePick } from './batch-shape.mjs';
export { laneRank, loneWindow, leftOutHolder, staleStep, testParts, rankReady } from './train-qw.mjs';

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
 * ({ tree, command }: the land run's tree and land command) compiled green under the same key (tree, engine version,
 * defines) and the land script echoes run.skipCompile. {} when neither applies. A key part that cannot be read is
 * signal compile_key_error; a green under the key is signal compile_key_hit (sent says whether the hint went).
 */
export function costHints(px, play = null, built = null) {
  const { s } = px;
  const h = {};
  try { Object.assign(h, tierRunHint(play, s.cfg), playPartsHint({ root: px.root, engine: px.engine, play, cfg: s.cfg })); } catch (e) {
    process.stderr.write(`[train-extra] no tier hint: ${e?.message || e}\n`);
  }
  if (built?.tree && compileReuseOf(s.cfg).on) Object.assign(h, skipHintOf(px, built));
  return h;
}

/** run.skipCompile for the land run of built.tree, or {}: an unreadable key and a found green are signalled. */
function skipHintOf(px, built) {
  const { root, engine, repo, s } = px;
  const say = px.deps?.signal || emitSignal;
  const k = compileKeyFor({ root, engine, repo, tree: built.tree, cfg: s.cfg });
  if (!k.ok) {
    say('compile_key_error', { engine, tree: built.tree, missing: k.missing, why: k.why, at: 'land-run' }, { agent: 'unity-train' });
    return {};
  }
  const g = compileReuse({ root, engine, tree: built.tree, version: k.version, defines: k.defines, command: built.command,
    maxAgeH: compileReuseOf(s.cfg).maxAgeH });
  if (!g) return {};
  const r = skipCompileHint({ root, engine, cfg: s.cfg, tree: built.tree, command: built.command, version: k.version, defines: k.defines });
  const sent = r.hints.skipCompile === true;
  const savedFrom = /^train /.test(g.by || '') ? 'compile-check' : 'recorded-compile';
  say('compile_key_hit', { engine, tree: built.tree, key: k.key, savedFrom, by: g.by || null, sent, why: r.why }, { agent: 'unity-train' });
  return r.hints;
}

/**
 * A compile-first green: queue-compile's record, then its key (tree, engine version, defines) so the land run of the same
 * tree (this train's, or a restart's) skips its compile. A key part that cannot be read is signal compile_key_error and
 * no key is written: the land run compiles.
 */
export function compiledKeyed(px, o) {
  const { root, engine, repo, s } = px;
  noteCompiled(root, engine, o);
  if (!compileReuseOf(s.cfg).on) return;
  const k = compileKeyFor({ root, engine, repo, tree: o.tree, cfg: s.cfg });
  if (!k.ok) {
    (px.deps?.signal || emitSignal)('compile_key_error', { engine, tree: o.tree, missing: k.missing, why: k.why, at: 'compile-check' },
      { agent: 'unity-train' });
    return;
  }
  if (!noteCompileKey(root, engine, { tree: o.tree, command: o.command, version: k.version, defines: k.defines, by: o.by })) {
    process.stderr.write(`[train-extra] ${engine}: the compile key of ${String(o.tree).slice(0, 10)} was not kept\n`);
  }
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
