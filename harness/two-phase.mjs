#!/usr/bin/env node
/**
 * harness/two-phase.mjs — two-phase landing for an engine train: land fast, verify after (docs/TWO-PHASE-LANDING.md).
 * engines.<x>.twoPhase { on, preLandPlay: "selected"|"none"|"full", maxUnverified, revert: "auto"|"propose", postPlay }.
 * On, the train tells a landing run STUDIO_LAND_ONLY=pre-land; a land script that honours it commits the merge once its
 * pre-land stages are green and prints "[post-land] deferred build". The landing is recorded here as unverified; the
 * deferred stages run later on the target's tip (two-phase-post.mjs), and a red is bisected and reverted.
 * Modules: two-phase-state (config, state), -preland (the gate), -git, -revert, -post. State: .studio/engine/<x>-post-land.json.
 *   node harness/two-phase.mjs status [--engine unity] [--json]
 *   node harness/two-phase.mjs clear  [--engine unity] --by <name> [--all] [--why "..."]
 *   node harness/two-phase.mjs apply  [--engine unity] --by <name>      (apply a proposed revert)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { short8 as short } from './helpers.mjs';
import { readState, saveState, remember, unverifiedLanes, alert, deferredOf, finishedTipVerdict } from './two-phase-state.mjs';
import { chainPrefixes, landBusy, moveTarget } from './two-phase-git.mjs';

export { PRE_LAND_PLAY, REVERT_MODES, POST_PLAY, twoPhaseOf, stateFile, readState, unverifiedLanes } from './two-phase-state.mjs';
export { deferredOf, verdictOf, preLandEnv, verifyDue, verifyStep, finishedTipVerdict } from './two-phase-state.mjs';
export { PRE_LAND_STAGES, playthroughOf, preLandStep, playthroughSays, runPlaythrough } from './two-phase-preland.mjs';
export { chainPrefixes, revertCommit, landBusy, moveTarget } from './two-phase-git.mjs';
export { twoPhaseTick } from './two-phase-post.mjs';

/**
 * After a landing run landed `lanes` (from -> to): record it as unverified when the script deferred a stage. Never throws.
 * { recorded, why }.
 */
export function recordLanding(a) {
  const { root, engine = 'unity', repo, train, from, to, lanes = [], text = '', report = null, play = null, log = () => {} } = a;
  try {
    const deferred = deferredOf(text, report);
    const st = readState(root, engine);
    if (deferred.includes('play-rest')) st.playRestAck = true;
    if (!deferred.length) {
      log('the land script ran every stage before landing (no "[post-land] deferred" line): nothing is left to check after it');
      if (st.playRestAck !== readState(root, engine).playRestAck) saveState(root, engine, st);
      return { recorded: false, why: 'nothing deferred' };
    }
    const c = chainPrefixes(repo, { from, to, lanes });
    const entry = {
      train, at: new Date().toISOString(), from, to, merge: c.merge, deferred,
      ...(play ? { play: { mode: play.mode || null, filter: play.filter || '' } } : {}),
      lanes: (c.prefixes || lanes.map((l) => ({ task: l.task, agent: l.agent || null, branch: l.branch || null, head: l.head }))),
      bisect: Boolean(c.prefixes),
      ...(c.prefixes ? {} : { bisectWhy: c.why || 'their lane commits could not be told apart' }),
    };
    st.entries.push(entry);
    saveState(root, engine, st);
    const alone = c.prefixes ? ''
      : ` (their lane commits could not be told apart: ${entry.bisectWhy}; a red is bisected around this landing as one unit)`;
    const m = `${lanes.map((l) => l.task).join(', ')} landed (${short(from)} -> ${short(to)}) before ${deferred.join(' and ')}; `
      + `${st.entries.length} landing(s) wait for the post-land check${alone}`;
    log(m);
    alert(root, engine, 'queued', 'ok', m, { train, tip: to, lanes: lanes.map((l) => l.task), deferred });
    return { recorded: true, deferred };
  } catch (e) {
    log(`could not record the landing for its post-land check: ${e.message}`);
    return { recorded: false, why: e.message };
  }
}

/** The line for `train status`, or ''. */
export function twoPhaseLine(root, engine = 'unity') {
  const st = readState(root, engine);
  if (!st.entries.length && !st.hold && !st.pending) return '';
  const lanes = unverifiedLanes(st).map((l) => l.task);
  const parts = [];
  if (st.entries.length) {
    const stages = [...new Set(st.entries.flatMap((e) => e.deferred || []))].join(' and ');
    parts.push(`${st.entries.length} landing(s) wait for their post-land check (${lanes.join(', ') || 'a revert'}; ${stages})`);
  }
  if (st.verify?.results?.length) parts.push(`checking: ${st.verify.results.length} run(s) so far`);
  if (st.pending) parts.push(`revert of ${st.pending.task} pending${st.pending.why ? ` (${st.pending.why})` : ''}`);
  if (st.hold) parts.push(`HELD: ${st.hold.why}`);
  return `Two-phase landing: ${parts.join('; ')}`;
}

// ---- the command line ----

/** Clear a post-land hold or stamp a finished red verdict cleared even when st.hold is null (H-1218c / U-1217o). */
export function clearHold(root, engine, st, by, flag) {
  const getFlag = typeof flag === 'function' ? flag : (k) => (flag && typeof flag === 'object' ? flag[k] : null);
  const whyText = typeof getFlag('why') === 'string' ? getFlag('why') : '';
  const was = { hold: st.hold, entries: st.entries.length };
  st.hold = null; st.pending = null;
  const fv = st.verify ? finishedTipVerdict(st.verify, st.verify.tip) : null;
  const red = Boolean(fv?.status === 'red' || st.verify?.results?.some((x) => x.status === 'red'));
  if (st.verify && (was.hold || red)) {
    st.verify = {
      ...st.verify, terminated: true, open: false,
      cleared: { by, at: new Date().toISOString(), ...(whyText ? { why: whyText } : {}) },
    };
  }
  if (getFlag('all')) { st.entries = []; st.verify = null; }
  remember(st, { kind: 'cleared', by, why: whyText, was });
  saveState(root, engine, st);
  alert(root, engine, 'cleared', 'ok', `cleared by ${by}${getFlag('all') ? ', with every unverified landing' : ''}`, { by });
  const tipShort = st.verify?.tip ? short(st.verify.tip) : '?';
  const held = was.hold ? `the hold (${was.hold.why}) is cleared`
    : red ? `cleared red verdict on ${tipShort} (no active hold)` : 'nothing was held';
  console.log(`Two-phase landing (${engine}): ${held}${getFlag('all') ? `; ${was.entries} unverified landing(s) dropped` : ''}.`);
  return 0;
}

async function applyRevert(root, engine, st, by) {
  const h = st.hold;
  if (!h || h.kind !== 'revert-proposed' || !st.pending?.sha) { console.error(`No proposed revert waits for ${engine}.`); return 1; }
  const { unityConfig } = await import('./unity-gate.mjs');
  const { unityRepo } = await import('./unity-train.mjs');
  const cfg = unityConfig(root, engine) || {};
  const repo = unityRepo(cfg, root, engine);
  const busy = await landBusy(root, repo, engine);
  const why = busy || moveTarget(repo, cfg.target, st.pending.sha, st.pending.tip);
  if (why) { console.error(`Not applied: ${why}. Nothing changed.`); return 1; }
  const lanes = unverifiedLanes(st);
  const gone = st.pending.tasks || [st.pending.task];
  const k = lanes.reduce((at, l, i) => (gone.includes(l.task) ? i : at), -1);
  remember(st, { kind: 'reverted', task: st.pending.task, sha: st.pending.sha, tip: st.pending.tip, by });
  st.entries = [{
    train: `revert-${st.pending.task}`,
    at: new Date().toISOString(),
    from: st.pending.tip,
    to: st.pending.sha,
    merge: null,
    deferred: [...new Set(st.entries.flatMap((e) => e.deferred || []))],
    lanes: (k >= 0 ? lanes.slice(k + 1) : []).map(({ train, ...l }) => l),
    bisect: false,
    afterRevert: st.pending.task,
  }];
  let reopened = null;
  const note = st.pending.note || 'Red after landing (two-phase landing): reverted.';
  try { reopened = (await import('./task.mjs')).reopenTask(st.pending.task, note, by); } catch { /* said below */ }
  const task = st.pending.task;
  st.hold = null; st.pending = null; st.verify = null;
  saveState(root, engine, st);
  alert(root, engine, 'reverted', 'warn', `${by} applied the proposed revert of ${task}`, { task, by });
  const back = reopened ? 'its task is reopened' : 'reopen its task by hand';
  console.log(`Applied: ${cfg.target} now carries the revert of ${task}; ${back}. The next train checks the new tip.`);
  return 0;
}

async function main(argv) {
  const flag = (n) => {
    const i = argv.indexOf(`--${n}`);
    return i >= 0 ? (argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : true) : null;
  };
  const engine = typeof flag('engine') === 'string' ? flag('engine') : 'unity';
  const { mainRoot } = await import('./worktree.mjs');
  const root = mainRoot();
  const st = readState(root, engine);
  const cmd = argv[0];
  if (!cmd || cmd === 'status') {
    if (flag('json')) { console.log(JSON.stringify(st, null, 2)); return 0; }
    console.log(twoPhaseLine(root, engine) || `Two-phase landing (${engine}): nothing unverified, nothing held.`);
    return 0;
  }
  const by = typeof flag('by') === 'string' ? flag('by') : '';
  if (!by) { console.error(`node harness/two-phase.mjs ${cmd} needs --by <name>`); return 2; }
  if (cmd === 'clear') return clearHold(root, engine, st, by, flag);
  if (cmd === 'apply') return applyRevert(root, engine, st, by);
  console.error('Usage: node harness/two-phase.mjs status|clear|apply [--engine unity] [--by <name>] [--all] [--json]');
  return 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
