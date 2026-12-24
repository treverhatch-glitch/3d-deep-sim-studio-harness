#!/usr/bin/env node
/**
 * harness/agent.mjs — `npm run agent -- <command>`: start, watch and stop agent sessions. Every start, by a person or by the
 * studio's loop, passes the same questions here: is there room, money, a program, and may this task be started?
 *   start --role <role> [--task <ID>] [--tool claude|codex|cursor|grok] [--model <m>] [--effort low|medium|high] [--note "…"] [--attach] [--dry-run]
 *   list | logs <agent> [--lines 60] | stop <agent> --by <name> [--why "…"] | stop-all --by <name>
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { addedMeta, readStop, startTask } from './board.mjs';
import { emitEvent, readRecentEvents, REPO_ROOT } from './event.mjs';
import { flagOf, num, onPath, roleKey, sleep } from './helpers.mjs';
import { diskRefusal, sessionsThatFit } from './machine.mjs';
import { effectiveMode } from './mode.mjs';
import { modelFor, STRONG } from './models.mjs';
import { spendStop } from './money.mjs';
import { stopIfOverBudget } from './task-budget.mjs';
import { laneOf } from './task-hold.mjs';
import { AGENTS_DIR, closeSession, readSession, runSession, sessions } from './session.mjs';
import { LAUNCHABLE } from './tool-adapters.mjs';
import { writeJson } from './fsafe.mjs';
import { stageRefusal } from './direction.mjs';

export { AGENTS_DIR, sessions } from './session.mjs';
const PLANNERS = ['producer', 'director', 'overseer'];
const ownCommand = (role) => process.env[`STUDIO_${roleKey(role)}_CMD`] || '';
export const toolFor = (role) => process.env[`STUDIO_${roleKey(role)}_TOOL`] || process.env.STUDIO_AGENT_TOOL || 'claude';
/** The roles of these that a program is there for. */
export const launchableRoles = (roles) =>
  roles.filter(
    (r) =>
      ownCommand(r) ||
      (toolFor(r) === 'custom'
        ? process.env.STUDIO_AGENT_CMD
        : LAUNCHABLE.includes(toolFor(r)) && onPath(toolFor(r) === 'cursor' ? 'agent' : toolFor(r))),
  );

/** A name nobody has: builder-3. */
export function nextAgentName(role) {
  const used = new Set(sessions().map((s) => s.agent));
  let n = 1;
  while (used.has(`${role}-${n}`) || fs.existsSync(path.join(REPO_ROOT, '.lanes', `${role}-${n}`))) n += 1;
  return `${role}-${n}`;
}

/** '' or why there is no room for one more session of this role. */
function noRoom(role) {
  const mode = effectiveMode();
  const live = sessions().filter((s) => s.running);
  const same = live.filter((s) => s.role === role).length;
  const most = PLANNERS.includes(role) ? 1 : (mode.perRole?.[role] ?? Math.max(1, Math.floor(mode.maxAgents / 2)));
  // The overseer comes when something is stuck: it does not wait for a place.
  if (live.length >= mode.maxAgents && role !== 'overseer')
    return `${live.length} agents already running; the ${mode.label} mode allows ${mode.maxAgents}`;
  if (same >= most) return `${same} ${role} agent(s) already running; the mode allows ${most}`;
  if (sessionsThatFit() < 1) return 'no memory is left for another session';
  return diskRefusal();
}

/**
 * Start a session. detach: in a process of its own, answered at once; else run it here to its end (a promise).
 * { ok, agent, tool, model, message } or { ok: false, message }.
 */
export function startAgent(opts, { detach = false, dryRun = false } = {}) {
  const { role, task = null, note = '', by = '' } = opts;
  const agent = opts.agent || (role ? nextAgentName(role) : null);
  const no = (why) => ({ ok: false, agent, message: `Not started: ${why}` });
  if (!role) return no('say which role: --role builder');
  if (!/^[a-z0-9][\w-]{1,60}$/i.test(agent)) return no(`"${agent}" is not a plain name`);
  const stop = readStop();
  if (stop) return no(`the studio is stopped by ${stop.by} (npm run studio -- resume --by <name>)`);
  if (readSession(agent)?.status === 'running' && sessions().find((s) => s.agent === agent)?.running)
    return no(`${agent} is already running`);
  const tool = opts.tool || (ownCommand(role) ? 'custom' : toolFor(role));
  const meta = task ? addedMeta(task) : {};
  const pick = modelFor(role, { model: opts.model || meta.model, effort: opts.effort || meta.effort });
  // Work that failed once goes to the strong model: a second try on the same one mostly fails the same way.
  const failed =
    task &&
    !opts.model &&
    !meta.model &&
    readRecentEvents(20000).some((e) => e.type === 'task.paused' && e.task === task && e.meta?.failed);
  const model = failed && tool === 'claude' ? STRONG : pick.model;
  const room = noRoom(role);
  if (room) return no(room);
  if (!launchableRoles([role]).length && !opts.tool)
    return no(
      `no program is there to run a ${role} (${toolFor(role)} is not on the PATH; STUDIO_AGENT_TOOL or STUDIO_${roleKey(role)}_CMD)`,
    );
  const stage = stageRefusal('crew');
  if (stage) return no(stage);
  const money = spendStop([tool]);
  if (money) return no(`the budget says no: ${money}`);
  if (task) {
    if (sessions().some((s) => s.running && s.task === task)) return no(`an agent is on ${task} already`);
    const r = startTask(task, agent, { dryRun: true });
    if (!r) return no(`${task} is not open on the board`);
    if (r.error) {
      if (!dryRun) stopIfOverBudget(task); // parks it, and tells the Producer
      return no(r.message);
    }
    const lane = laneOf(task);
    const clash = lane && sessions().find((s) => s.running && s.lane && s.lane === lane);
    if (clash) return no(`${clash.agent} works in ${lane}`);
  }
  const session = { role, agent, tool, model, effort: pick.effort, task, note, by };
  if (dryRun)
    return {
      ok: true,
      dryRun: true,
      ...session,
      message: `Would start ${agent} (${role}, ${tool}, ${model}, effort ${pick.effort})${task ? ` on ${task}` : ''}.`,
    };
  if (!detach) return runSession(session);
  fs.mkdirSync(AGENTS_DIR, { recursive: true });
  const now = new Date().toISOString();
  const child = spawn(process.execPath, [path.join(REPO_ROOT, 'harness', 'agent.mjs'), 'run', JSON.stringify(session)], {
    cwd: REPO_ROOT,
    detached: true,
    windowsHide: true,
    stdio: 'ignore',
    env: { ...process.env, STUDIO_LOCK_OWNER: '', STUDIO_TASK_PIN: '' },
  });
  child.on('error', (e) => console.error(`[agent] ${agent}: ${e.message}`));
  child.unref();
  // Counted from this moment: the next start must see it, before its launcher has written its own record.
  writeJson(path.join(AGENTS_DIR, `${agent}.json`), {
    ...session,
    status: 'running',
    startedAt: now,
    lastBeat: now,
    supervisor: child.pid,
  });
  return {
    ok: true,
    ...session,
    message: `${agent} starts (${role}, ${tool}, ${model})${task ? ` on ${task}` : ''}. npm run agent -- logs ${agent}`,
  };
}

/** Somebody should look now: start that role unless one works. { started, next }: one sentence for a person. */
export function wake(role, { task = null, note = '', why = '' } = {}) {
  const live = sessions().find((s) => s.role === role && s.running);
  if (live) return { started: false, next: `${live.agent} works already${task ? ` and finds ${task} in the queue` : ''}.` };
  const r = startAgent({ role, task, note, by: 'studio' }, { detach: true });
  if (r.ok)
    emitEvent({ type: 'agent.wake', agent: 'studio', to: role, task: task || undefined, msg: `Woke ${r.agent}${why ? `: ${why}` : ''}` });
  return { started: r.ok, agent: r.agent, next: r.message };
}

/** Sessions whose record says running but whose processes are gone: ended, their work handed back. Their names. */
export function markGone() {
  return sessions()
    .filter((s) => s.status === 'running' && !s.running && Date.now() - Date.parse(s.startedAt) > 15000)
    .filter((s) => closeSession(s.agent, { status: 'error', reason: 'its process is gone (killed, crashed, or the computer restarted)' }))
    .map((s) => s.agent);
}

/** Ask a session to end: its launcher ends the program and hands the work back. Waits for it a moment. */
export async function stopAgentNamed(agent, by = 'a person', why = '') {
  const s = sessions().find((x) => x.agent === agent && x.status === 'running');
  if (!s) return { ok: false, message: `${agent} is not running.` };
  if (!s.running) {
    markGone();
    return { ok: true, message: `${agent} was gone already; its work is handed back.` };
  }
  writeJson(path.join(AGENTS_DIR, `${agent}.json`), { ...readSession(agent), stop: { by, why } });
  emitEvent({ type: 'agent.stopped', agent: by, to: 'producer', msg: `${by} stopped ${agent}${why ? `: ${why}` : ''}` });
  for (let i = 0; i < 90 && readSession(agent)?.status === 'running'; i += 1) await sleep(500);
  return readSession(agent)?.status === 'running'
    ? { ok: true, message: `${agent} was told to end; it does at its next heartbeat.` }
    : { ok: true, message: `${agent} ended; its work is handed back.` };
}
export const stopAllAgents = async (by, why = '') => {
  const live = sessions()
    .filter((s) => s.running)
    .map((s) => s.agent);
  await Promise.all(live.map((a) => stopAgentNamed(a, by, why)));
  return live;
};

const line = (s) =>
  `${s.agent}  ${s.running ? 'works' : 'ended'}  ${s.role}  ${s.model}${s.task ? `  ${s.task}` : ''}  ${s.running ? `since ${String(s.startedAt).slice(11, 16)}` : s.reason || ''}`;

async function main([cmd = 'list', ...rest]) {
  const flag = flagOf(rest);
  if (cmd === 'run') {
    const r = await runSession(JSON.parse(rest[0]));
    return r.ok ? 0 : 1;
  }
  if (cmd === 'start') {
    const opts = Object.fromEntries(
      ['role', 'agent', 'task', 'tool', 'model', 'effort', 'note', 'by'].map((k) => [k, flag(k) || undefined]),
    );
    if (rest[0] && !rest[0].startsWith('--')) opts.role ||= rest[0];
    const r = await startAgent(opts, { detach: !rest.includes('--attach'), dryRun: rest.includes('--dry-run') });
    (r.ok ? console.log : console.error)(r.message || `${opts.agent || 'The session'} ended: ${r.reason}`);
    return r.ok && !r.code ? 0 : 1;
  }
  if (cmd === 'list') {
    const all = sessions();
    console.log(
      all.length
        ? all
            .slice(0, rest.includes('--all') ? undefined : 20)
            .map(line)
            .join('\n')
        : 'No agent has run here yet.',
    );
    return 0;
  }
  if (cmd === 'logs') {
    const f = path.join(AGENTS_DIR, `${rest[0]}.log`);
    if (!fs.existsSync(f)) {
      console.error(`${rest[0]} has no log.`);
      return 1;
    }
    console.log(
      fs
        .readFileSync(f, 'utf8')
        .split('\n')
        .slice(-num(flag('lines'), 60))
        .join('\n'),
    );
    return 0;
  }
  if ((cmd === 'stop' && rest[0]) || cmd === 'stop-all') {
    const by = flag('by');
    if (!by) {
      console.error('Say who: --by <name>');
      return 2;
    }
    if (cmd === 'stop-all') {
      console.log(`Ended: ${(await stopAllAgents(by, flag('why') || '')).join(', ') || 'nobody was working'}`);
      return 0;
    }
    const r = await stopAgentNamed(rest[0], by, flag('why') || '');
    (r.ok ? console.log : console.error)(r.message);
    return r.ok ? 0 : 1;
  }
  console.error(
    'Usage: npm run agent -- start --role <role> [--task <ID>] [--model <m>] | list | logs <agent> | stop <agent> --by <name> | stop-all --by <name>',
  );
  return 2;
}

if (isMain(import.meta.url))
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
