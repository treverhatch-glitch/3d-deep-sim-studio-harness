#!/usr/bin/env node
/**
 * harness/task.mjs — `npm run task -- <command>`: the board, for agents and people. The moves are in harness/board.mjs, what
 * "done" means in harness/task-done.mjs, landing in harness/train.mjs.
 */
import { isMain } from './is-main.mjs';
import { REPO_ROOT, emitEvent, actor } from './event.mjs';
import {
  addNote,
  addTask,
  addedMeta,
  dropTask,
  nextFor,
  parseNextQueue,
  pauseTask,
  readTaskHandoff,
  reopenTask,
  reorderTask,
  whoAmI,
} from './board.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { drainLine, landingNow, readDrain, runningLoop, setDrain, wakeLoop } from './busy.mjs';
import { checkDone } from './done-check.mjs';
import { engineNames, engineRepo, engineTarget, engineTask, setEngineTask } from './engine-tracks.mjs';
import { lanePrecheck } from './lane-precheck.mjs';
import { releaseLane } from './lane-release.mjs';
import { status as lockStatus } from './lock.mjs';
import { closePending, listPending } from './pending-review.mjs';
import { closeHere, readyToLand, trainDeps } from './task-done.mjs';
import { startHere } from './task-start.mjs';
import { holdReason, holdRefusal, laneOf, laneRefusal, readHolds, setHold, unparkRefusal, waitsFor } from './task-hold.mjs';
import { autoOffWhy, cancelTrain, enqueueLane, runTrain, setAuto, startDue, startTrain, statusText, trainTracks } from './train.mjs';
import { STUDIO, dequeue, hasHold, holdLane, liftHold, trackOf } from './train-queue.mjs';
import { inLaneCopy, mainRoot } from './main-root.mjs';
import { gitOut, isOff, parseUntil } from './helpers.mjs';
import { unmerged } from './worktree.mjs';

// The names other modules know this file by.
export {
  addTask,
  parseNextQueue,
  writeNextQueue,
  withBoard,
  pauseTask,
  reopenTask,
  nextFor,
  readStop,
  setStop,
  clearStop,
  readTaskHandoff,
  startTask,
  startRefusal,
  waitsForTrain,
} from './board.mjs';
export { trainDeps } from './task-done.mjs';

const TYPES = ['bug', 'chore', 'study', 'research', 'balance', 'fun', 'playtest', 'review', 'docs', 'system'];
const HELP = `npm run task -- <command>
  next [--role builder] [--agent you]     the most urgent task you could start
  show <ID> | list                        everything about one task; the whole board
  start <ID> --agent <you>                claim it
  done <ID> --agent <you> [--check]       finish it: the checks, then its branch is queued to land (--check: only say what is missing)
       [--branch <name>] [--alone] [--again] [--note "…"] [--no-op "<why nothing changed>"]
  pause <ID> --note "where you stopped"   hand it back
  impossible <ID> --why "…"               it contradicts itself or can't be done as written: it waits for the Producer
  note <ID> "…"                           leave a note for whoever works on it next
  train [run|status|hold|release|dequeue|cancel|auto on|off] [<ID>] [--track studio|unity] [--by <name>] [--why "…"]
 for planners and people:
  add "<Title>" [--role builder] [--priority P1] [--type ${TYPES.join('|')}] [--lane <folders>] [--track studio|engine:<name>]
       [--branch <name>] [--phase 1|2|3 --serves pillar:<name>|layer:<id>] [--after T-1,T-2] [--why "…"] [--effort low|medium] [--model <m>]
  after <ID> <T-x,…> | after <ID> none    what it waits for            lane <ID> <folders|none> --by <name>
  hold|unhold <ID> --by <name> --why "…"  off trains and out of the claim clock
  park|unpark <ID> --by <name> --why "…"  nobody starts it             yes <ID> --by <name>   agree to an agent's proposal
  reopen <ID> --reason "…"   drop <ID> --why "…"   top <ID>   before <ID> <T-x>   pending [<ID> --close|--reopen --by <name>]
  drain on|off|status --by <name>         running work ends, nothing new starts or lands`;

/** A command that cannot do what was asked: said on stderr, exit 1 (2: it was typed wrong). */
class Refused extends Error {
  constructor(message, code = 1) {
    super(message);
    this.code = code;
  }
}
const no = (message, code = 1) => {
  throw new Refused(message, code);
};
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');
const ids = (v) =>
  String(v || '')
    .split(/[,\s]+/)
    .filter(Boolean);

function parseFlags(argv) {
  const f = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (!argv[i].startsWith('--')) {
      f._.push(argv[i]);
      continue;
    }
    const value = argv[i + 1] !== undefined && !argv[i + 1].startsWith('--') ? argv[(i += 1)] : true;
    f[argv[i - (value === true ? 0 : 1)].slice(2)] = value;
  }
  return f;
}

/** The track a task's branch lands on: its engine's, else the studio's. */
const trackFor = (id) => engineTask(id)?.engine || STUDIO;

/** A new task's track when none is given: a studio with one game engine means that game, unless the lane says studio files. */
export function trackAsked(flags, role, root = mainRoot()) {
  const asked = str(flags.track).toLowerCase();
  if (asked) {
    if (['studio', 'web', 'main'].includes(asked)) return null;
    const name = asked.replace(/^engine:/, '');
    return engineNames(root).includes(name)
      ? `engine:${name}`
      : no(
          `There is no engine "${name}" in studio/game.json (known: ${engineNames(root).join(', ') || 'none'}). --track studio is the studio's own files.`,
        );
  }
  const lands = engineNames(root);
  const other =
    ['study', 'research', 'playtest', 'review', 'docs'].includes(str(flags.type)) ||
    /^(docs|study|review|research|plan)\b/i.test(flags._[1] || '');
  const own = /^(harness|scripts|studio|docs|qa|tools)(\/|$)/.test(str(flags.lane));
  return lands.length === 1 && ['builder', 'engine-porter'].includes(role) && !other && !own ? `engine:${lands[0]}` : null;
}

const describe = (t) => `${t.id} [${t.priority}] (${t.role}) ${t.title}`;
function show(id) {
  const q = parseNextQueue();
  const where = [
    ['in progress', q.inProgress],
    ['waiting', q.backlog],
    ['done', q.done],
  ].find(([, l]) => l.some((t) => t.id === id));
  if (!where) no(`${id} is not on the board.`);
  const t = where[1].find((x) => x.id === id);
  const check = where[0] === 'done' ? null : checkDone(t);
  const waits = where[0] === 'waiting' ? holdReason(id, q) : '';
  return {
    ...t,
    state: where[0],
    owner: lockStatus(`task:${id}`).lock?.owner || null,
    ...(waits ? { waits } : {}),
    lane: laneOf(id) || null,
    ...(engineTask(id) ? { engine: engineTask(id) } : {}),
    train: trackOf(mainRoot(), id),
    meta: addedMeta(id),
    handoff: readTaskHandoff(id),
    checklist: check?.checks?.map((c) => `[${c.ok ? 'x' : ' '}] ${c.label}${c.ok ? '' : `: ${c.why}`}`) || null,
  };
}

/** Why "nothing had to change" is not true: commits of this task that landed nowhere. '' when there are none. */
function unlanded(id, track, asked) {
  if (track === STUDIO) {
    const own = inLaneCopy() ? gitOut(REPO_ROOT, 'symbolic-ref', '--short', 'HEAD') : '';
    return own && unmerged(own) ? `${own} has ${unmerged(own)} commit(s) that main does not have` : '';
  }
  const { cfg } = engineTarget(track);
  const repo = engineRepo(track);
  const branch = asked || engineTask(id)?.branch;
  if (!repo || !cfg?.target) return `where ${track} work lands cannot be read (studio/game.json engines.${track})`;
  const n = branch ? Number(gitOut(repo, 'rev-list', '--count', `refs/heads/${cfg.target}..refs/heads/${branch}`)) : 0;
  return n ? `${branch} has ${n} commit(s) that ${cfg.target} does not have` : '';
}

/** Finish a task: its branch is checked and queued, and a train is started; with nothing to land it closes here. */
async function done(id, flags) {
  const agent = whoAmI(flags);
  const noop = str(flags['no-op']);
  const track = trackFor(id);
  // Written down before the checks: they ask for it.
  if (track !== STUDIO && str(flags.branch)) setEngineTask(id, { branch: str(flags.branch) });
  const left = noop && !flags.force ? unlanded(id, track, str(flags.branch)) : '';
  if (left) no(`${id} is not closed as "nothing had to change": ${left}. Land them (without --no-op), or drop the branch.`);
  const land = !noop && (track !== STUDIO || inLaneCopy());
  const early = land && track !== STUDIO && !flags.force ? lanePrecheck(id, track) : '';
  if (early) no(`${id} is not ready: ${early}.`);
  const pre = readyToLand(id, agent, {
    checkOnly: Boolean(flags.check),
    force: Boolean(flags.force),
    reason: str(flags.reason),
    noop,
    land,
  });
  if (!pre) no(`${id} is not on the board as open work.`);
  if (pre.error) no(pre.message);
  if (flags.check) return pre.message;
  if (!land) {
    if (noop) emitEvent({ type: 'task.noop', agent, task: id, msg: `${id} closed as no-op: ${noop}` });
    return JSON.stringify(closeHere(pre, agent, [str(flags.note), noop && `no-op: ${noop}`].filter(Boolean).join('; ')), null, 2);
  }
  const branch = track === STUDIO ? pre.branch : engineTask(id)?.branch;
  if (!branch) no(`Which branch is ${id}'s work on? task done ${id} --branch <name>`);
  const r = await enqueueLane(
    mainRoot(),
    track,
    { task: id, agent, branch, head: track === STUDIO ? pre.head : null, dir: pre.dir, note: str(flags.note), alone: Boolean(flags.alone) },
    { again: Boolean(flags.again) },
  );
  if (!r.ok) no(r.message);
  console.log(r.message);
  if (flags.train) return '';
  // A person's or a test's own shell may run the train itself; an agent's never waits for it.
  if (isOff(process.env.STUDIO_TRAIN_DETACH)) {
    const t = await runTrain({ track, by: agent || 'task done', deps: trainDeps() });
    if (!t.landed.includes(id)) no(`${id} did not land: ${t.message}`);
    return t.message;
  }
  // The loop starts it, in the owner's environment: a train that judges an agent's work does not inherit that agent's.
  if (runningLoop()) {
    wakeLoop();
    return `The studio's loop starts the train for it. It closes ${id} when it lands, or hands it back with the reason. You are done here.`;
  }
  const s = startDue(mainRoot(), { by: agent || 'task done', deps: trainDeps() }).find((x) => x.track === track);
  return s?.pid
    ? `A train started for it (pid ${s.pid}). It closes ${id} when it lands, or hands it back with the reason. You are done here.`
    : `No train was started: ${s?.why || 'nothing waits'}.`;
}

async function train(flags) {
  const [, sub = 'run', id] = flags._;
  const root = mainRoot();
  const by = str(flags.by) || whoAmI(flags) || '';
  const track = str(flags.track || flags.engine).replace(/^engine:/, '') || (id && trackOf(root, id)) || STUDIO;
  if (!trainTracks(root).includes(track)) no(`There is no track "${track}": ${trainTracks(root).join(', ')}.`, 2);
  const mustSay = () => {
    if (!by) no('Say who: --by <name>.', 2);
  };
  if (sub === 'status') return statusText(root, { done: new Set(parseNextQueue().done.map((t) => t.id)) });
  if (sub === 'run') {
    const r = await runTrain({
      root,
      track,
      by: by || 'human',
      only: ids(str(flags.only)),
      dryRun: Boolean(flags['dry-run']),
      waitMs: Number(flags.wait || 0) * 60000,
      deps: trainDeps(),
    });
    console.log(
      JSON.stringify({
        train: r.id,
        track,
        landed: r.landed,
        dropped: r.dropped.map((d) => d.task),
        deferred: r.deferred.map((d) => d.task),
        runs: r.runs,
      }),
    );
    // Nothing here, but maybe on another track: say so, or the lane looks lost.
    const others = r.runs || flags.track || flags.engine ? [] : trainTracks(root).filter((t) => t !== track);
    const more = others.length ? `\n${statusText(root, { tracks: others })}` : '';
    return r.ok ? r.message + more : no(r.message, r.drained || r.busy ? 3 : 1);
  }
  if (sub === 'start')
    return `Started a ${track} train (pid ${startTrain(root, track, { by: by || 'human' })}); its log: .studio/train/${track}.log`;
  if (sub === 'cancel' || sub === 'dequeue' || sub === 'auto') {
    mustSay();
    const refused = holdRefusal(by);
    if (refused) no(refused);
  }
  const say = (r) => (r.ok ? r.message : no(r.message));
  if (sub === 'cancel') return say(cancelTrain(root, { track, by, why: str(flags.why) }));
  if (sub === 'auto') {
    if (!['on', 'off'].includes(id)) return autoOffWhy(root) || 'Automatic trains are on.';
    setAuto(root, id === 'on', { by, why: str(flags.why) });
    return `Automatic trains are ${id}.`;
  }
  if (!id) no(`Which task? npm run task -- train ${sub} <ID> --by <name>`, 2);
  if (sub === 'hold') return say(await holdLane(root, { task: id, why: str(flags.why), until: flags.until || null, by }));
  if (sub === 'release')
    return say(
      hasHold(root, id) ? await liftHold(root, { task: id, by }) : releaseLane(root, id, { by, permission: str(flags.permission) }),
    );
  if (sub !== 'dequeue')
    no(
      `"${sub}" is no train command. ${HELP.split('\n')
        .find((l) => l.includes(' train ['))
        ?.trim()}`,
      2,
    );
  const e = trackOf(root, id) && dequeue(root, track, id);
  if (!e) no(`${id} waits for no train.`);
  pauseTask(id, e.agent, `Taken out of the ${track} queue by ${by}; nothing failed.`, { force: true, fixedCause: 'person' });
  return `${id} is out of the ${track} queue and back on the board.`;
}

function add(flags) {
  const title = str(flags._[1]);
  if (!title) no(HELP, 2);
  const role = str(flags.role) || 'builder';
  const type = str(flags.type).toLowerCase();
  if (type && !TYPES.includes(type)) no(`--type is one of ${TYPES.join(', ')}.`, 2);
  const track = trackAsked(flags, role);
  const meta = {
    ...(type ? { type } : {}),
    ...(track ? { track } : { track: 'studio' }),
    ...(flags.phase ? { phase: Number(flags.phase) } : {}),
    ...(flags.infra ? { infra: true } : {}),
    ...(str(flags.after) ? { after: ids(flags.after) } : {}),
    ...Object.fromEntries(
      ['lane', 'branch', 'serves', 'scope', 'why', 'effort', 'model', 'paths'].filter((k) => str(flags[k])).map((k) => [k, str(flags[k])]),
    ),
  };
  const r = addTask({ title, role, priority: str(flags.priority) || 'P1', agent: whoAmI(flags) || actor(), meta });
  if (r.error) no(r.message);
  // The event log keeps the last ones only, and a task may wait for months: its edit limits are kept with its holds.
  if (r.id && (meta.lane || meta.paths)) setHold(r.id, { lane: meta.lane || meta.paths });
  return JSON.stringify(r, null, 2);
}

/** The board's small moves: what a planner or a person says about a waiting task. */
function decide(cmd, flags) {
  const id = flags._[1];
  const by = str(flags.by) || actor();
  const why = str(flags.why) || str(flags.reason);
  const q = parseNextQueue();
  const t = [...q.inProgress, ...q.backlog, ...q.done].find((x) => x.id === id);
  if (!t) no(`${id || 'That'} is not on the board.`);
  const needWhy = () => {
    if (!why) no(`Say why: npm run task -- ${cmd} ${id} --by <name> --why "…"`, 2);
  };
  const allowed = (refusal) => {
    if (refusal) no(refusal);
  };
  if (cmd === 'after') {
    const list = flags._[2] === 'none' ? [] : ids(flags._.slice(2).join(','));
    if (!flags._[2]) no(`${id} waits for ${readHolds()[id]?.after?.join(', ') || 'nothing'}.`, 0);
    const bad = list.filter((x) => x === id || ![...q.inProgress, ...q.backlog, ...q.done].some((y) => y.id === x));
    if (bad.length) no(`Not on the board: ${bad.join(', ')}`);
    const round = list.find((x) => waitsFor(x, id));
    if (round) no(`${round} waits for ${id} already: neither could ever start.`);
    setHold(
      id,
      { after: list.length ? [...new Set([...(readHolds()[id]?.after || []), ...list])] : null },
      { by, msg: `${id} waits for ${list.join(', ') || 'nothing now'}` },
    );
    return `${id} waits for ${readHolds()[id]?.after?.join(', ') || 'nothing'}.`;
  }
  if (cmd === 'lane') {
    allowed(laneRefusal(by, process.env, { task: id }));
    const lane = flags._[2] === 'none' ? null : flags._[2];
    if (lane === undefined) no(`${id}'s lane: ${laneOf(id) || 'none'}`, 0);
    setHold(id, { lane }, { by, msg: `${id}'s lane is ${lane || 'none'}` });
    return `${id}'s lane is ${lane || 'none'}.`;
  }
  if (cmd === 'hold') {
    needWhy();
    allowed(holdRefusal(by));
    setHold(id, { held: { by, why, at: new Date().toISOString() } }, { by, msg: `${by} holds ${id}: ${why}` });
    return `${id} is held: no train takes it and its claim clock stands still. npm run task -- unhold ${id} --by <name>`;
  }
  if (cmd === 'unhold') {
    allowed(holdRefusal(by));
    setHold(id, { held: null }, { by, msg: `${by} let ${id} go` });
    return `${id} is no longer held.`;
  }
  if (cmd === 'park') {
    needWhy();
    allowed(holdRefusal(by));
    const until = flags.until ? (/^T-\d+$/.test(flags.until) ? flags.until : new Date(parseUntil(flags.until).ms).toISOString()) : null;
    setHold(
      id,
      { parked: { by, why, at: new Date().toISOString(), ...(until ? { until } : {}) } },
      { by, msg: `${by} parked ${id}: ${why}` },
    );
    return `${id} is parked: nobody starts it${until ? ` until ${until}` : ''}.`;
  }
  if (cmd === 'unpark') {
    allowed(unparkRefusal(id, { by }));
    setHold(id, { parked: null });
    emitEvent({ type: 'task.unparked', agent: by, task: id, msg: `${by} unparked ${id}` });
    return `${id} may be started again.`;
  }
  if (cmd === 'yes') {
    allowed(holdRefusal(by));
    if (!readHolds()[id]?.needsYes) no(`${id} waits for nobody's yes.`);
    setHold(id, { needsYes: null }, { by, msg: `${by} agreed to ${id}` });
    return `${id} may be started.`;
  }
  if (cmd === 'drop') {
    const r = dropTask(id, { by, why });
    return r.ok ? r.message : no(r.message);
  }
  const before = cmd === 'before' ? flags._[2] : null;
  return reorderTask(id, { before, by, priority: str(flags.priority) || null })
    ? `${id} is ${before ? `before ${before}` : 'on top'}.`
    : no(`${id}${before ? ` or ${before}` : ''} is not waiting.`);
}

async function run(argv) {
  const flags = parseFlags(argv);
  const [cmd = 'next', id] = flags._;
  const agent = whoAmI(flags);
  if (cmd === 'next') {
    const { task, held } = nextFor({ role: str(flags.role) || process.env.STUDIO_ROLE || null, agent });
    return task
      ? `${held ? 'You hold' : 'Next'}: ${describe(task)}\nStart it: npm run task -- start ${task.id} --agent ${agent || '<you>'}`
      : 'No task you could start now. npm run task -- list shows what waits and why.';
  }
  if (cmd === 'list') {
    const q = parseNextQueue();
    if (flags.json) return JSON.stringify(q, null, 2);
    const line = (t) => {
      const why = holdReason(t.id, q);
      return `  ${describe(t)}${why ? `\n      ${why}` : ''}`;
    };
    return [
      `In progress (${q.inProgress.length})`,
      ...q.inProgress.map(
        (t) =>
          `  ${describe(t)} — ${lockStatus(`task:${t.id}`).lock?.owner || (trackOf(mainRoot(), t.id) ? 'waits for a train' : 'nobody holds it')}`,
      ),
      `Waiting (${q.backlog.length})`,
      ...q.backlog.map(line),
      `Done: ${q.done.length}`,
    ].join('\n');
  }
  if (cmd === 'train') return train(flags);
  if (cmd === 'add') return add(flags);
  if (cmd === 'drain') {
    if (['on', 'off'].includes(id)) {
      const r = setDrain(id === 'on', str(flags.by) || agent || 'human', str(flags.why));
      emitEvent({ type: 'studio.drain', agent: r.by, to: 'producer', msg: `Drain ${id} (${r.by})` });
      if (id === 'off') startDue(mainRoot(), { by: r.by, deps: trainDeps() });
    }
    const n = landingNow();
    return `${drainLine() || 'The drain is off.'} ${n.length} landing(s) running.${readDrain().on && id === 'status' ? no('The drain is on.', 3) : ''}`;
  }
  if (cmd === 'pending' || cmd === 'review') {
    if (!id)
      return (
        listPending()
          .map((p) => `${p.task}: forced by ${p.by}: ${p.reason} (missing: ${p.missing})`)
          .join('\n') || 'No forced task waits for a look.'
      );
    const r = closePending(id, {
      by: str(flags.by) || null,
      model: str(flags.model) || null,
      verdict: flags.reopen ? 'reopen' : flags.close ? 'close' : null,
      note: str(flags.note),
    });
    if (!r.ok) no(r.message);
    if (r.verdict === 'reopen') reopenTask(id, `Forced done reviewed and reopened by ${r.by}: ${r.note || r.reason}`, r.by);
    return r.message;
  }
  if (['help', '--help'].includes(cmd) || flags.help) return HELP;
  if (!id) no(HELP, 2);
  if (cmd === 'show') return JSON.stringify(show(id), null, 2);
  if (cmd === 'start') return startHere(id, agent, flags, no);
  if (cmd === 'done') return done(id, flags);
  if (cmd === 'pause') {
    const r = pauseTask(id, agent, str(flags.note), {
      force: Boolean(flags.force),
      fixedCause: str(flags.cause) || null,
      failed: Boolean(flags.failed),
    });
    if (!r) no(`${id} is not in progress, so there is nothing to hand back.`);
    return r.error
      ? no(r.message)
      : `${id} is back on top of the queue${r.waitsFor.length ? `, waiting for ${r.waitsFor.join(', ')} (from your note)` : ''}${r.parked ? `, parked: ${r.parked}` : ''}. Notes: ${r.handoffFile}`;
  }
  if (cmd === 'impossible') {
    const why = str(flags.why);
    if (why.length < 10) no(`Say what contradicts what: npm run task -- impossible ${id} --why "…"`, 2);
    const r = pauseTask(id, agent, `Impossible as written: ${why}`, { fixedCause: 'impossible' });
    if (!r || r.error) no(r?.message || `${id} is not in progress.`);
    setHold(id, {
      parked: {
        by: 'producer',
        why: `impossible as written (${agent}): ${why}`.slice(0, 400),
        at: new Date().toISOString(),
        impossible: true,
      },
    });
    emitEvent({
      type: 'task.impossible',
      agent,
      to: 'producer',
      task: id,
      status: 'blocked',
      msg: `${id} is impossible as written (${agent}): ${why}`.slice(0, 600),
    });
    return `${id} waits for the Producer. It counts as no failure. Pick another: npm run task -- next`;
  }
  if (cmd === 'note') {
    const f = addNote(id, agent || actor(), str(flags._[2]) || str(flags.note));
    return f ? `Noted in ${f}` : no(`${id} is not on the board.`);
  }
  if (cmd === 'reopen') {
    const r = reopenTask(id, str(flags.reason) || str(flags.why), agent || actor());
    return r ? `${id} is back on top of the queue.` : no(`${id} is not done, so it can't be reopened.`);
  }
  if (['after', 'lane', 'hold', 'unhold', 'park', 'unpark', 'yes', 'drop', 'top', 'before'].includes(cmd)) return decide(cmd, flags);
  return no(`"${cmd}" is no command.\n${HELP}`, 2);
}

if (isMain(import.meta.url)) {
  run(process.argv.slice(2)).then(
    (said) => {
      if (said) console.log(said);
    },
    (e) => {
      if (!(e instanceof Refused)) throw e;
      (e.code ? console.error : console.log)(e.message);
      process.exitCode = e.code;
    },
  );
}
