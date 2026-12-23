/**
 * harness/train-land-parts.mjs — pieces of the engine train's land step (harness/unity-train.mjs) moved out of its closure
 * whole: the rules check again on the tree a group would land, the kept full rules pass of that tree, the batch's changed
 * paths and the by-name retry that ran no test. They read the train's context object `px` (see harness/train-extra.mjs)
 * and what a call passes; each returns what it decided and the caller acts on it in the same place.
 */
import fs from 'node:fs';
import path from 'node:path';
import { headOf } from './two-phase-git.mjs';
import { short8 as short } from './helpers.mjs';
import { rulesGate, perPartOn, keptFull, inputsPrint, changedPaths } from './engine-rules.mjs';

/** The folders of the lanes' own engine checkouts (or their commit), as extra rules inputs. */
export const laneSources = (root, lanes) => lanes.map((l) => {
  const d = path.join(root, '.lanes', 'engine', String(l.task));
  return fs.existsSync(path.join(d, '.git')) && l.head ? { dir: d, sha: l.head } : fs.existsSync(d) ? d : null;
}).filter(Boolean);

/** 2.96: the kept full rules pass of `group` merged on `tip` (with the lanes' own input folders), or null. */
export function treeGreenOf(px, { fromAll }, group, tip) {
  const { root, engine, id, repo, rcfg } = px;
  try {
    const c = px.chain(repo, tip, group, `${id}-green`, engine);
    if (c.error || !c.head || c.conflictTarget.length || c.deferred.length) return null;
    return keptFull(root, engine, { repo, sha: c.head, cfg: rcfg, print: inputsPrint(rcfg, [...fromAll, ...laneSources(root, group)]) });
  } catch { return null; }
}

/**
 * 2.99 (a): a land group that is part of the checked batch (a lane was dropped, or the batch lands in parts) and lost the
 * train's green is checked again on the tree it would land, the lanes as they would land. Kept shards (keep "reads") and
 * parts answer in seconds; only the others run. A studio with one whole rules command is not checked again (its land
 * script's own stage may be cheaper). { green, mode, said, dropped, rg } or null when not asked.
 */
export function recheckOf(px, { rulesGreen, fromAll }, group, tip, why0 = '') {
  const { root, engine, id, s, repo, env, deps, log, update, spent, rcfg } = px;
  const ids = new Set(String(rulesGreen?.tasks || '').split(','));
  if (!rcfg || !rulesGreen || !group.length || !group.every((l) => ids.has(l.task)) || !(rcfg.shards || perPartOn(rcfg))) return null;
  const byName = s.many || group.length === 1;
  const lanesNow = group.map((l) => (byName ? { ...l, head: headOf(repo, l.branch) || l.head } : l));
  const t0 = Date.now();
  const names = group.map((l) => l.task).join(', ');
  update({ stage: 'rules check', now: `rules check again before the land run: ${names}${why0 ? ` (${why0})` : ''}` }); // 3.40 (v)
  const rg = (deps.rulesGate || rulesGate)({
    engine, repo, tip, lanes: lanesNow, cfg: rcfg, from: fromAll, extraFrom: laneSources(root, lanesNow),
    owe: true, root, id: `${id}-again`, env, log, chain: (t, ls) => px.chain(repo, t, ls, id, engine, { union: px.union }) });
  spent.rules += Date.now() - t0;
  const n = rg.shards?.n || rg.parts || 0;
  const kept = rg.shards ? rg.shards.kept : rg.reused || 0;
  const ran = n ? `${kept} of ${n} ${rg.shards ? 'shards' : 'parts'} kept, ${Math.max(0, n - kept)} re-run` : `${rg.runs} run(s)`;
  const said = `${ran} (${Math.round((Date.now() - t0) / 6000) / 10} min)`;
  const green = Boolean(rg.green) && !rg.dropped.length;
  update({ now: `rules check again ended: ${said}: ${green ? 'green' : rg.why || 'red'}` });
  const mode = rg.mode === 'shards' ? 'focus' : rg.mode || 'full';
  return { green, mode, head: rg.green || null, said, dropped: rg.dropped, why: rg.why };
}

/**
 * The batch's changed paths against the target (as it would land), for the Play Mode focus. Null when git can't tell:
 * then the play stage runs in full.
 */
export function batchPathsOf(px, { merged, tip, group }) {
  try {
    let head = merged;
    if (!head) { const c = px.chain(px.repo, tip, group, px.id, px.engine, { union: px.union }); head = c.error ? null : c.head; }
    return head ? changedPaths(px.repo, tip, head) : null;
  } catch { return null; }
}

/**
 * 3.40 (a): a by-name landing retry whose stage report shows its named stage(s) ran no test (skipped, or a total of 0)
 * proved nothing: red on the same names, nothing is closed. A target that moved anyway stops the train (the script landed).
 * Returns the result `r`, changed when that is so.
 */
export function emptyRetryOf(px, { r, opts, redSt, tip, what, group }) {
  const { id, by, repo, target, log, ev } = px;
  const asked = opts.retry?.tests?.length ? (r.stages || []).filter((x) => redSt.includes(x.name)) : [];
  // unmoved: the gate's own word for a land command that passed and landed nothing, which is what such a retry does.
  const passed = r.status === 'pass' || r.unmoved;
  if (!(passed && !px.dryRun && asked.length && asked.every((x) => x.status === 'skipped' || x.total === 0))) return r;
  const now = headOf(repo, target);
  const ran = asked.map((x) => `${x.name} ${x.status === 'skipped' ? 'skipped' : '0 tests'}`).join(', ');
  const why = `the by-name retry ran no test (${ran}): it proves nothing`;
  const moved = `${why}, yet the land script landed it (${target} ${short(tip)} -> ${short(now)}): the script's fault, a person must look`;
  const r2 = now === tip ? { ...r, status: 'red', ok: false, failures: opts.retry.tests.slice(), why: `${why}; red, nothing landed` }
    : { ...r, status: 'error', ok: false, moved: now, why: moved };
  log(`[unity-train] ${id}: ${what}: ${r2.why}`);
  ev('empty_retry', id, `${what}: ${r2.why}`, { agent: by, to: 'producer', status: r2.moved ? 'blocked' : 'warn',
    meta: { stages: asked, tests: opts.retry.tests.slice(0, 10), lanes: group.map((l) => l.task),
      ...(r2.moved ? { from: tip, to: now } : {}) } });
  return r2;
}
