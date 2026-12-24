/**
 * harness/session.mjs — one agent session from start to end, run by its own launcher process (harness/agent.mjs start): a place to
 * work, a prompt, the program, a heartbeat, and a clean end. Its record is .studio/agents/<agent>.json, its output <agent>.log.
 * A session ends when its program does, or when it wrote nothing for a while, passed its time, or its task used its budget.
 * Whatever ends it, what it held is handed back with a note, and its commits stay on its branch.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { agentEnv } from './agent-env.mjs';
import { parseNextQueue, pauseTask, waitsForTrain } from './board.mjs';
import { engineLane } from './engine-lane.mjs';
import { emitEvent, REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeAtomic, writeJson } from './fsafe.mjs';
import { killHolderTree } from './heavy.mjs';
import { num, roleKey } from './helpers.mjs';
import { fillCommand, launchPlan, spawnPlan } from './launch.mjs';
import { claim, listLocks, release, renewOwner } from './lock.mjs';
import { costOf } from './models.mjs';
import { clearRunOut, noteRunOut } from './money.mjs';
import { pitfallsForPrompt } from './pitfalls.mjs';
import { recordAlive, selfIdentity, spawnedIdentity } from './proc-identity.mjs';
import { usageOf } from './session-usage.mjs';
import { overBudget } from './task-budget.mjs';
import { laneList, laneOf } from './task-hold.mjs';
import { toolCommand } from './tool-adapters.mjs';
import { untrustedBlock } from './untrusted.mjs';
import { createLaneCopy, laneDirty, laneShareDirs, lanelessWantsCopy, laneWantsCopy, removeLaneCopy, unmerged } from './worktree.mjs';

export const AGENTS_DIR = path.join(STUDIO_STATE_DIR, 'agents');
const BEAT_MS = 30000;
const fileOf = (agent) => path.join(AGENTS_DIR, `${agent}.json`);
export const readSession = (agent) => readJson(fileOf(agent), null);
const saveSession = (agent, patch) => writeJson(fileOf(agent), { ...readSession(agent), ...patch });

/** Every session there is a record of, newest first; running: its launcher or its program lives. */
export function sessions() {
  const names = fs.existsSync(AGENTS_DIR) ? fs.readdirSync(AGENTS_DIR).filter((f) => f.endsWith('.json')) : [];
  return names
    .map((f) => readJson(path.join(AGENTS_DIR, f), null))
    .filter((s) => s?.agent)
    .map((s) => ({ ...s, running: s.status === 'running' && recordAlive(s) }))
    .sort((a, b) => String(b.startedAt).localeCompare(String(a.startedAt)));
}

/** The prompt. The part that is the same for every session of a role comes first, so it is read from the model's cache. */
export function promptParts({ role, agent, model, task = null, lane = null, copy = null, engine = null, note = '', by = '' }) {
  const card = path.join(REPO_ROOT, 'studio', 'roles', `${role}.md`);
  const stable = [
    "You are one agent of a small game studio. The studio's files are the memory, not this chat: commit as you go, in small steps.",
    'The rules are in CLAUDE.md and the file it names; read that file first unless it is in your context already.',
    fs.existsSync(card) ? fs.readFileSync(card, 'utf8').trim() : `Your role is ${role}.`,
    "To find code: `npm run map -- find <name>` gives the file, the lines and the arguments. A failing check's whole output is in .studio/gates/out/.",
    'When you are done: `npm run task -- done <ID> --agent <you> --check` first, then without --check. It queues your branch and you are finished: never wait for the train.',
    'If you are stuck after three tries, or the task cannot be done as written: `npm run task -- pause <ID> --note "…"` or `impossible <ID> --why "…"`, then end.',
    pitfallsForPrompt(role).trim(),
  ]
    .filter(Boolean)
    .join('\n\n');
  const own = [
    `You are ${agent} (role ${role}, model ${model}). Where a command says <you>, write ${agent}.`,
    task
      ? `Your one task is ${task}. Start with: npm run task -- start ${task} --agent ${agent}\nIt prints the task, its brief (.studio/briefs/${task}.md) and the notes of whoever worked on it before.`
      : `Find your work with: npm run ${role === 'overseer' ? 'studio -- overseer' : 'task -- next'}`,
    lane ? `Edit only under: ${lane}. Work outside it is another task.` : '',
    copy
      ? `You work in your own copy of the repository (.lanes/${agent}, branch ${copy.branch}); studio/ and .studio/ in it are the main checkout's. Commit here: the train lands your branch.`
      : '',
    engine?.note || '',
    note ? untrustedBlock([{ label: `Note from ${by || 'whoever started you'}`, text: note }]) : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  return { stable, own };
}

/** Limits of one session, in minutes. Planners think longer without writing. */
export const limitsFor = (role, env = process.env) => ({
  silentMin: ['producer', 'director', 'planner', 'overseer'].includes(role) ? 30 : 20,
  maxMin: num(env.STUDIO_SESSION_MAX_MIN, 180),
});

/** Hand back what a session still holds and free its claims. A task whose branch waits for a train is the train's. */
export function letGo(agent, why, { failed = false } = {}) {
  const locks = listLocks().filter((l) => l.owner === agent);
  const handed = [];
  for (const id of locks.filter((l) => l.key.startsWith('task:')).map((l) => l.key.slice(5))) {
    if (waitsForTrain(id) || !parseNextQueue().inProgress.some((t) => t.id === id)) continue;
    const r = pauseTask(id, agent, why, { force: true, failed });
    if (r && !r.error) handed.push(id);
  }
  for (const l of listLocks().filter((x) => x.owner === agent)) release(l.key, agent);
  return handed;
}

/** End a session for good: its record says so once, its copy goes unless it holds work or a train lands from it. */
export function closeSession(agent, { status, reason, usage = null, exit = null, failed = false }) {
  const s = readSession(agent);
  if (!s || s.status !== 'running') return null;
  const handed = letGo(agent, `The session ended: ${reason}.`, { failed });
  const costUsd = costOf(usage, { model: s.model, tool: s.tool });
  saveSession(agent, { status: 'ended', endedAt: new Date().toISOString(), reason, handed, usage, costUsd });
  emitEvent({
    type: 'agent.session.end',
    agent,
    model: s.model,
    task: s.task || undefined,
    status,
    to: status === 'error' ? 'producer' : undefined,
    durationMs: Date.now() - Date.parse(s.startedAt),
    tokensIn: usage?.tokensIn || 0,
    tokensOut: usage?.tokensOut || 0,
    msg: `${agent} ended: ${reason}${handed.length ? `; handed back ${handed.join(', ')}` : ''}`,
    meta: {
      role: s.role,
      tool: s.tool,
      keys: s.keys || [],
      costUsd,
      cacheRead: usage?.cacheRead || 0,
      turns: usage?.turns || null,
      exit,
      handed,
    },
  });
  // What it committed is on its branch, also when a train is to land it. A copy with uncommitted work stays for a person to look at.
  const left = s.copy ? laneDirty(path.join(REPO_ROOT, s.copy.dir)).dirty.length : 0;
  if (s.copy && !left) removeLaneCopy(agent, { keepBranch: unmerged(s.copy.branch) > 0, ended: true });
  return { handed, costUsd };
}

/** Run the session here, to its end. opts: { role, agent, tool, model, effort, task, lane, note, by }. */
export async function runSession({
  role,
  agent,
  tool,
  model,
  effort = null,
  task = null,
  lane = task ? laneOf(task) : null,
  note = '',
  by = '',
}) {
  const fail = (why) => {
    for (const l of listLocks().filter((x) => x.owner === agent)) release(l.key, agent);
    saveSession(agent, { status: 'ended', reason: why, endedAt: new Date().toISOString() });
    emitEvent({
      type: 'agent.start.refused',
      agent,
      task: task || undefined,
      to: 'producer',
      status: 'warn',
      msg: `${agent} not started: ${why}`,
    });
    return { ok: false, message: `${agent} not started: ${why}` };
  };
  const startedAt = new Date().toISOString();
  writeJson(fileOf(agent), {
    agent,
    role,
    tool,
    model,
    effort,
    task,
    lane,
    startedAt,
    status: 'running',
    supervisor: process.pid,
    identity: { supervisor: selfIdentity() },
    lastBeat: startedAt,
  });
  for (const p of laneList(lane)) {
    const c = claim(`path:${p}`, agent, 6 * 3600, { wide: `the lane of ${task || role}` });
    if (c?.ok === false) return fail(c.lock ? `${p} is held by ${c.lock.owner}` : c.message || `${p} could not be claimed`);
  }
  let engine = null;
  if (task) {
    engine = engineLane(task, { agent });
    if (engine?.error) return fail(`its game worktree could not be made: ${engine.error}`);
  }
  let copy = null;
  if (!engine && (laneWantsCopy(lane) || lanelessWantsCopy({ role, lane, task }))) {
    copy = createLaneCopy(agent, { task, lane });
    if (copy.error) return fail(`its copy could not be made: ${copy.error}`);
  }
  const { stable, own } = promptParts({ role, agent, model, task, lane, copy, engine, note, by });
  const prompt = `${stable}\n\n---\n\n${own}\n`;
  const kickoff = path.join(STUDIO_STATE_DIR, 'kickoff', `${agent}.md`);
  fs.mkdirSync(path.dirname(kickoff), { recursive: true });
  writeAtomic(kickoff, prompt);
  const cwd = copy ? copy.dir : engine ? engine.dir : REPO_ROOT;
  const dirs = [...(copy ? laneShareDirs() : []), ...(engine ? [REPO_ROOT] : [])];
  const env = {
    ...agentEnv({
      tool,
      role,
      model,
      agent,
      extra: {
        STUDIO_LOCK_OWNER: agent,
        STUDIO_ROLE: role,
        STUDIO_AGENT_MODEL: model,
        STUDIO_MAIN_ROOT: REPO_ROOT,
        ...(task ? { STUDIO_TASK_PIN: task } : {}),
        ...(engine ? { STUDIO_ENGINE_LANE_DIR: engine.dir } : {}),
      },
    }),
    BASH_DEFAULT_TIMEOUT_MS: process.env.BASH_DEFAULT_TIMEOUT_MS || '600000',
    BASH_MAX_TIMEOUT_MS: process.env.BASH_MAX_TIMEOUT_MS || '1200000',
  };
  const own1 = process.env[`STUDIO_${roleKey(role)}_CMD`] || (tool === 'custom' ? process.env.STUDIO_AGENT_CMD : '');
  const logFile = path.join(AGENTS_DIR, `${agent}.log`);
  const from = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  const out = fs.openSync(logFile, 'a');
  let child;
  try {
    if (own1)
      child = spawn(
        fillCommand(own1, {
          kickoff,
          agent,
          model,
          role,
          task: task || '',
          mainRoot: REPO_ROOT,
          addDirs: dirs.flatMap((d) => ['--add-dir', d]),
        }),
        { shell: true, cwd, env, windowsHide: true, stdio: ['ignore', out, out] },
      );
    else {
      const cmd = toolCommand(tool, { model, prompt, effort, addDirs: dirs, engineDir: engine?.dir || null, role });
      if (!cmd)
        throw new Error(`no program is known for the tool "${tool}": claude, codex, cursor or grok, or set STUDIO_${roleKey(role)}_CMD`);
      child = spawnPlan(launchPlan(cmd.argv, { env, cwd, promptAt: cmd.promptAt, promptFile: kickoff }), {
        cwd,
        env,
        stdio: [cmd.stdin ? 'pipe' : 'ignore', out, out],
      });
      if (cmd.stdin) {
        child.stdin.on('error', () => {});
        child.stdin.end(cmd.stdin);
      }
    }
  } catch (e) {
    fs.closeSync(out);
    if (copy) removeLaneCopy(agent, { keepBranch: unmerged(copy.branch) > 0 });
    return fail(e.message);
  }
  const identity = { pid: spawnedIdentity(child.pid), supervisor: selfIdentity() };
  saveSession(agent, {
    pid: child.pid,
    identity,
    ...(copy ? { copy: { dir: path.relative(REPO_ROOT, copy.dir), branch: copy.branch } } : {}),
    ...(engine ? { engineDir: engine.dir } : {}),
  });
  emitEvent({
    type: 'agent.session.start',
    agent,
    model,
    task: task || undefined,
    status: 'running',
    msg: `${agent} started (${role}, ${tool}, ${model})${task ? ` on ${task}` : ''}`,
    meta: { role, tool, effort },
  });
  const lim = limitsFor(role);
  let ended = null;
  let size = from;
  let heard = Date.now();
  const end = (reason, more = {}) => {
    if (!ended) {
      ended = { reason, ...more };
      killHolderTree({ pid: child.pid, identity: identity.pid });
    }
  };
  const beat = setInterval(() => {
    const now = Date.now();
    const n = fs.fstatSync(out).size;
    if (n !== size) {
      size = n;
      heard = now;
    }
    renewOwner(agent);
    const cur = readSession(agent);
    saveSession(agent, { lastBeat: new Date().toISOString() });
    if (cur?.stop) end(`stopped by ${cur.stop.by}${cur.stop.why ? `: ${cur.stop.why}` : ''}`, { asked: true });
    else if (lim.silentMin && now - heard > lim.silentMin * 60000) end(`it said nothing for ${lim.silentMin} min`, { failed: true });
    else if (lim.maxMin && now - Date.parse(startedAt) > lim.maxMin * 60000)
      end(`it ran ${lim.maxMin} min, the most one session gets (STUDIO_SESSION_MAX_MIN)`);
    else if (task) {
      const b = overBudget(task);
      if (b.over) end(b.why, { failed: true });
    }
  }, BEAT_MS);
  const exit = await new Promise((done) => {
    child.on('error', (e) => done({ code: 127, error: e.message }));
    child.on('exit', (code, signal) => done({ code, signal }));
  });
  clearInterval(beat);
  fs.closeSync(out);
  const text = fs.readFileSync(logFile).subarray(from).toString('utf8');
  const usage = usageOf(text);
  const good = exit.code === 0 && !ended;
  const ranOut = good || ended ? '' : noteRunOut(tool, text.slice(-20000));
  if (good && usage?.turns) clearRunOut(tool);
  const reason =
    ended?.reason ||
    (good
      ? 'its program finished'
      : ranOut
        ? `${tool} ran out: ${ranOut}`
        : exit.error || `its program ended with ${exit.signal || exit.code}`);
  const r = closeSession(agent, {
    status: good || ended?.asked ? 'ok' : ranOut ? 'warn' : 'error',
    reason,
    usage,
    exit: exit.code,
    failed: Boolean(ended?.failed),
  });
  return { ok: true, code: exit.code, reason, ...r };
}
