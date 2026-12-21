/**
 * harness/agent-start-extra.mjs: checks the agent CLI makes before a start or hire writes anything (flags that need a
 * value, unknown flags, and the --dry-run report). Split out of harness/agent.mjs; it exits the process on a refusal.
 */
import path from 'node:path';
import { REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { roleKey } from './helpers.mjs';
import { sessionEndedClean } from './budget.mjs';
import { laneOf, laneList } from './task-hold.mjs';
import { engineTask, engineHandIn } from './engine-tracks.mjs';
import { exactCasePaths, sessionDirFor } from './lane-paths.mjs';
import { startGate } from './start-gate.mjs';
import { promptCharsOf as statsPromptChars } from './stats/hooks.mjs';
import { spool } from './stats/spool.mjs';
import { recordRoleStart } from './role-assembly.mjs';
import { startRefusal } from './attempts.mjs';
import { parseNextQueue } from './task.mjs';
import { taskType } from './done-check.mjs';
import { rescueOf, rescueModelFor } from './rescue.mjs';

/** Checks the flags of a start or hire (exit 2 on a bad one); with --dry-run prints what would start and exits 0. */
export function startPreflight(argv, cmd, flag) {
  // C2: checked before anything is written. A value flag with no value (PowerShell drops the empty word) and an unknown flag exit 2.
  const START_VALUE_FLAGS = ['role', 'agent', 'tool', 'model', 'task', 'lane', 'fallback', 'extra',
    'division', 'note', 'by', 'loop', 'why', 'pool'];
  const START_SWITCHES = ['open', 'next', 'one-task', 'approved', 'force-model', 'over-budget', 'auto-name',
    'attach', 'foreground', 'detach', 'from-detach', 'by-hand', 'dry-run'];
  for (const k of ['task', 'agent', 'role', 'tool', 'model']) {
    const i = argv.indexOf(`--${k}`);
    if (i < 0) continue;
    const v = argv[i + 1];
    if (v === undefined || v === '' || v.startsWith('--')) {
      console.error(`agent ${cmd}: --${k} needs a value (got ${v === undefined ? 'nothing' : `"${v}"`})`);
      process.exit(2);
    }
  }
  const knownFlags = new Set([...START_VALUE_FLAGS, ...START_SWITCHES].map((k) => `--${k}`));
  const unknownFlags = argv.slice(1).filter((t) => t.startsWith('--') && !knownFlags.has(t));
  if (unknownFlags.length) {
    console.error(`agent ${cmd}: unknown flag${unknownFlags.length > 1 ? 's' : ''}: ${unknownFlags.join(', ')}`);
    process.exit(2);
  }
  if (argv.includes('--dry-run')) {
    // Writes nothing: no name reservation, lock, event or spawn. The agent name is picked only by a real start.
    const dryRole = flag('role');
    if (!dryRole) { console.error(`agent ${cmd}: --role is needed`); process.exit(2); }
    const dryTool = flag('tool') || process.env[`STUDIO_${roleKey(dryRole)}_TOOL`] || process.env.STUDIO_AGENT_TOOL || 'claude';
    const dryModel = flag('model') || process.env[`STUDIO_${roleKey(dryRole)}_MODEL`] || process.env.STUDIO_AGENT_MODEL || 'unknown';
    const dryTask = flag('task') || null;
    console.log(`dry run: role=${dryRole} agent=${flag('agent') || '(next free name, picked by a real start)'}` +
      ` tool=${dryTool} model=${dryModel} task=${dryTask || 'none'}`);
    try {
      const g = startGate({ role: dryRole, tool: dryTool, model: dryModel, caller: 'dry-run', byHand: true });
      console.log(`dry run: start gate: ${g.allow ? 'allow' : `deny (${g.reasons.join('; ')})`}`);
    } catch (err) { console.log(`dry run: start gate: n/a (${err.message})`); }
    if (dryTask) {
      try {
        const v = startRefusal(dryTask, { agent: flag('agent') || null, role: dryRole, q: parseNextQueue() });
        console.log(`dry run: task check: ${v ? `deny (${v.message})` : 'allow'}`);
      } catch (err) { console.log(`dry run: task check: n/a (${err.message})`); }
    }
    console.log('dry run: budget stop: n/a (a real stop writes a file and an event)');
    process.exit(0);
  }
}

/** A real session that ended without a limit clears its tool's quota mark (a one-word probe never does: harness/budget.mjs). */
export function clearQuotaOnCleanEnd({ firstEnd, limit, tool, tok, agent }) {
  try {
    if (firstEnd && !limit && sessionEndedClean(tool, { limited: false, turns: tok.turns })) {
      const msg = `${tool}'s quota mark is cleared: ${agent} ended a real session on it without a limit`;
      emitEvent({ type: 'tool.quota.cleared', agent, to: 'producer', msg });
    }
  } catch { /* the mark stays until its reset */ }
}

/**
 * Where an aider session runs and which lane paths it is given. On an engine track it starts in its engine lane worktree
 * (lane-paths.mjs sessionDirFor), with its lane paths in the casing on disk there; the protocol's own steps stay in the copy.
 */
export function engineSession({ aiderRun, driven, engineLane, copy, task, lane, agent, tool }) {
  const aiderNow = aiderRun || driven.on;
  const track = aiderNow && engineLane?.dir && task ? (engineTask(task)?.track || null) : null;
  const sessionDir = sessionDirFor({
    aider: aiderNow, track, laneDir: engineLane?.dir || null, copyDir: copy?.dir || null, mainRoot: REPO_ROOT,
  });
  let driveLane = [];
  if (driven.on) {
    let laneNow = lane;
    if (!laneNow) { try { laneNow = laneOf(task); } catch { laneNow = null; } }
    driveLane = exactCasePaths(sessionDir, laneList(laneNow || ''));
  }
  if (aiderNow && engineLane?.dir && sessionDir === engineLane.dir) {
    emitEvent({
      type: 'agent.lane.engine', agent, task,
      msg: `${agent} (${tool}) starts in the engine lane ${sessionDir.split(path.sep).join('/')} with exact-case paths`.slice(0, 400),
      meta: { tool, track, dir: sessionDir, paths: driveLane },
    });
  }
  return { sessionDir, driveLane };
}

/** An engine pass's hand-in note for an aider edit brief: the Claude note's wording (engineHandIn); aider runs no commands. */
export function engineHandInNote(engineLane, task, agent) {
  return engineLane?.dir
    ? `\nHand-in for this engine pass: ${engineHandIn(task, agent)} (the studio runs it when you stop; you do not run it).\n`
    : '';
}

/** A rescue runs on the rescue model: a different family from the models that got stuck (harness/rescue.mjs). Returns the model. */
export function rescueStartModel(opts, model) {
  if (!(opts.task && !opts.model)) return model;
  try {
    const t = [...parseNextQueue().inProgress, ...parseNextQueue().backlog].find((x) => x.id === opts.task);
    const stuck = t ? rescueOf(t.title) : null;
    if (stuck) {
      // A later step skips the models earlier steps used, so the same blind spot isn't asked twice.
      const earlier = readRecentEvents(20000)
        .filter((e) => e.type === 'task.rescue' && e.task === stuck && e.meta?.rescue !== opts.task)
        .map((e) => e.meta?.model).filter(Boolean);
      const m = rescueModelFor(stuck, { exclude: earlier });
      if (m.model) {
        model = m.model;
        opts.model = m.model;
        const family = m.differentFamily ? `, not ${m.usedFamilies.join('/') || 'the stuck task'}'s family` : '';
        const msg = `${opts.task} (rescue of ${stuck}) runs on ${m.model}${family}`;
        emitEvent({ type: 'model.rescue', agent: opts.by || 'launcher', task: opts.task, msg });
      }
    }
  } catch {
    // the rescue model is a preference, never a blocker
  }
  return model;
}

/** The exact sizes of a session's first prompt for its session.start event (the stats logbook); undefined with stats off. */
export function promptCharsOf({ stable, volatile, task, role = null, agent = null }) {
  const pc = statsPromptChars({ stable, volatile, task, root: REPO_ROOT });
  // W2: the role arm (compact or the legacy shadow), its alias note and its prompt_arms row (harness/role-assembly.mjs).
  let title = '';
  let type = '';
  try {
    const q = task ? parseNextQueue() : null;
    const rec = q ? [...q.inProgress, ...q.backlog].find((t) => t.id === task) : null;
    title = rec?.title || '';
    if (rec) type = taskType(rec) || '';
  } catch { title = ''; type = ''; }
  const arm = role
    ? recordRoleStart({ root: REPO_ROOT, role, agent, task, title, type, deps: { emit: emitEvent, spool } })
    : null;
  return pc && arm ? { ...pc, arm: arm.arm } : pc;
}
