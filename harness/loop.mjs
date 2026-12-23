#!/usr/bin/env node
/**
 * harness/loop.mjs — the one loop that runs the studio while nobody watches. Code only: no model, no tokens. Once a minute:
 *   tidy    a session whose process is gone is ended, its claims freed and its task handed back; a claim that ran out too
 *   land    a queue with a lane that may land and no train at work gets a train (harness/train.mjs startDue)
 *   start   the most urgent ready task that has room gets a session (harness/agent.mjs startAgent decides, with its own words)
 *   plan    with no ready work and no planner at work, the Producer is woken, at most every half hour and only after a change
 *   daily   the clean-up and the digest
 * It never judges work and never lands: a task it cannot start waits with a reason, shown by `npm run studio -- status`.
 *   npm run studio -- start [--hours 8 | --until 07:00] [--foreground] | stop | status | pause --by <name> | resume --by <name>
 *                     clean [--apply] | install | uninstall     start it at login (launchd, Task Scheduler or systemd)
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { emitEvent, readRecentEvents, STUDIO_STATE_DIR } from './event.mjs';
import { liveAs, selfIdentity } from './proc-identity.mjs';
import { readJson, writeJson, sleepMs } from './fsafe.mjs';
import { flagOf, hhmm, parseUntil } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';

const EVERY_MS = 60000;
const WAKE_MS = 30 * 60000;
const HOUR = 3600000;
const PLANNERS = ['producer', 'director'];
const statusFile = (root = mainRoot()) => path.join(root, '.studio', 'loop.json');
const askFile = (root = mainRoot()) => path.join(root, '.studio', 'loop-ask.json');

/** The loop's own record while it works ({ pid, at, until, halted, started, why }), else null. */
export function runningLoop(root = mainRoot()) {
  const s = readJson(statusFile(root), null);
  return s?.pid && s.status === 'running' && liveAs(s.pid, s.identity) ? s : null;
}
export const lastLoop = (root = mainRoot()) => readJson(statusFile(root), null);

/** Sessions that ended badly within two minutes, one after another: starting more would only cost money. '' or what the last said. */
export function crashStreak(events, since, { runs = 3 } = {}) {
  const ends = events.filter((e) => e.type === 'agent.session.end' && Date.parse(e.ts) > since).slice(-runs);
  const startOf = (e) =>
    events.findLast((x) => x.type === 'agent.session.start' && x.agent === e.agent && Date.parse(x.ts) <= Date.parse(e.ts));
  const dead = ends.filter((e) => e.status === 'error' && Date.parse(e.ts) - Date.parse(startOf(e)?.ts || 0) < 120000);
  return ends.length === runs && dead.length === runs ? String(dead[runs - 1].msg || 'no reason given').slice(0, 300) : '';
}

/** Claims that ran out with no word from their owner, and tasks in progress that nobody holds: back to the queue. */
function tidy({ agent, task, lock }) {
  const gone = agent.markGone();
  const list = agent.sessions();
  const live = new Set(
    list
      .filter((s) => s.running)
      .map((s) => s.task)
      .filter(Boolean),
  );
  const held = new Set(lock.listLocks().map((l) => l.key));
  const back = [];
  for (const t of task.parseNextQueue().inProgress) {
    if (live.has(t.id) || held.has(`task:${t.id}`) || task.waitsForTrain(t.id)) continue;
    const r = task.pauseTask(t.id, null, 'Its claim ran out with no word from its agent. What was committed is on its branch.', {
      force: true,
      fixedCause: 'other',
    });
    if (r && !r.error) back.push(t.id);
  }
  return { gone, back };
}

/** Start sessions for ready tasks, most urgent first, until there is no room. state.wait: when a refused task is tried again. */
function fill({ agent, task, state, now, why }) {
  const started = [];
  const q = task.parseNextQueue();
  // Of two equally urgent tasks the one with fewer sessions behind it goes first, and one whose last session ended without closing it
  // waits longer each time: a task that cannot be done never keeps the others from starting.
  const ends = readRecentEvents(5000).filter(
    (e) => e.type === 'agent.session.end' && e.task && Date.parse(e.ts) > Math.max(now - 24 * HOUR, state.lookFrom || 0),
  );
  const tried = (id) => ends.filter((e) => e.task === id).length;
  const ready = q.backlog
    .filter((t) => t.role && !['human', 'outside'].includes(t.role))
    .sort((a, b) => String(a.priority).localeCompare(String(b.priority)) || tried(a.id) - tried(b.id));
  const canStart = new Set(agent.launchableRoles([...new Set(ready.map((t) => t.role))]));
  state.wait ||= {};
  for (const t of ready) {
    const w = state.wait[t.id];
    if (w && now < w.until) {
      why.push(`${t.id}: ${w.why}`);
      continue;
    }
    const n0 = tried(t.id);
    const rest = n0 && Date.parse(ends.findLast((e) => e.task === t.id).ts) + Math.min(60, 2 ** (n0 - 1)) * 60000;
    if (rest > now) {
      why.push(`${t.id}: ${n0} session(s) ended without closing it; the next starts after ${hhmm(rest)}`);
      continue;
    }
    if (!canStart.has(t.role)) {
      why.push(`${t.id}: no tool is set to start a ${t.role} (STUDIO_AGENT_TOOL)`);
      continue;
    }
    const r = agent.startAgent({ role: t.role, task: t.id, by: 'loop' }, { detach: true });
    if (r.ok) {
      started.push(`${r.agent} on ${t.id}`);
      delete state.wait[t.id];
      continue;
    }
    const said = String(r.message || '').replace(/^Not started: /, '');
    why.push(`${t.id}: ${said}`);
    if (/already running; the .* mode allows|agents already running|budget|out of quota/i.test(said)) break; // no room or no money for any
    const n = (w?.n || 0) + 1;
    state.wait[t.id] = { n, why: said.slice(0, 200), until: now + Math.min(60, 2 ** n) * 60000 };
  }
  return { started, ready: ready.length, blocked: ready.filter((t) => state.wait[t.id]).length };
}

/** Nothing can start and nobody plans: the Producer looks at it, once the board or the target changed since last time. */
function plan({ agent, task, state, now, why }) {
  if (now - (state.wokeAt || 0) < WAKE_MS || agent.sessions().some((s) => s.running && PLANNERS.includes(s.role))) return;
  const q = task.parseNextQueue();
  const sign = JSON.stringify([q.done.length, q.inProgress.map((t) => t.id), q.backlog.map((t) => t.id)]);
  if (sign === state.wokeFor) {
    why.push('the Producer was asked already and nothing changed since');
    return;
  }
  const r = agent.wake('producer', { why: 'no task can start' });
  why.push(r.next);
  if (r.started) Object.assign(state, { wokeAt: now, wokeFor: sign });
}

/** One look. Returns { stop?, started, why }. */
export async function pass(state, { now = Date.now(), until = null, deps = {} } = {}) {
  const agent = deps.agent || (await import('./agent.mjs'));
  const task = deps.task || (await import('./task.mjs'));
  const lock = deps.lock || (await import('./lock.mjs'));
  const train = deps.train || (await import('./train.mjs'));
  const busy = await import('./busy.mjs');
  const why = [];
  const t = tidy({ agent, task, lock });
  if (t.gone.length || t.back.length) why.push(`tidied: ${[...t.gone, ...t.back].join(', ')}`);
  const stop = task.readStop();
  const drain = busy.readDrain();
  if (stop) return { started: [], why: [...why, `the studio is stopped by ${stop.by} (npm run studio -- resume --by <name>)`] };
  if (!drain.on)
    for (const x of train.startDue(mainRoot(), { by: 'loop', deps: { board: task.parseNextQueue } }))
      why.push(x.pid ? `started the ${x.track} train` : `${x.track} train: ${x.why}`);
  if (until && now >= until) return { stop: true, started: [], why: [...why, `the time is up (${hhmm(until)})`] };
  if (drain.on) return { started: [], why: [...why, `the drain is on (by ${drain.by}): running work ends, nothing new starts`] };
  if (state.halted) return { started: [], why: [...why, `halted: ${state.halted}`] };
  const bad = crashStreak(readRecentEvents(2000), state.lookFrom || state.startedAt || 0);
  if (bad) {
    state.halted = `three sessions in a row ended at once: ${bad}`;
    emitEvent({
      type: 'loop.halted',
      agent: 'loop',
      to: 'human',
      status: 'blocked',
      msg: `The studio stopped starting agents: ${state.halted}. Fix it, then npm run studio -- resume --by <name>`,
    });
    return { started: [], why: [...why, state.halted] };
  }
  await (deps.alerts || (await import('./digest.mjs')).postAlerts)({ now });
  const f = fill({ agent, task, state, now, why });
  if (!f.started.length && f.ready === f.blocked) plan({ agent, task, state, now, why });
  if (now - (state.tidiedAt || 0) > 24 * HOUR) {
    state.tidiedAt = now;
    try {
      (await import('./clean.mjs')).clean({ apply: true, now });
      await (await import('./digest.mjs')).postDigest({ now });
    } catch (e) {
      why.push(`the daily clean-up or digest failed: ${e.message}`);
    }
  }
  return { started: f.started, why };
}

async function run({ until }) {
  const root = mainRoot();
  const other = runningLoop(root);
  if (other) {
    console.error(`The studio's loop runs already (pid ${other.pid}).`);
    return 1;
  }
  const state = { startedAt: Date.now() };
  const record = (more) =>
    writeJson(statusFile(root), {
      ...state,
      pid: process.pid,
      identity: selfIdentity(),
      until,
      at: new Date().toISOString(),
      status: 'running',
      ...more,
    });
  record({});
  emitEvent({ type: 'loop.start', agent: 'loop', to: 'producer', msg: `The studio's loop started${until ? ` until ${hhmm(until)}` : ''}` });
  let ended = '';
  for (const sig of ['SIGINT', 'SIGTERM'])
    process.on(sig, () => {
      ended ||= `stopped by ${sig}`;
    });
  while (!ended) {
    const asked = readJson(askFile(root), null);
    fs.rmSync(askFile(root), { force: true });
    if (asked?.ask === 'stop') {
      ended = `stopped by ${asked.by || 'a person'}`;
      break;
    }
    if (asked?.ask === 'resume') {
      state.halted = null;
      state.wait = {};
      state.lookFrom = Date.now();
    }
    let r;
    try {
      r = await pass(state, { until });
    } catch (e) {
      r = { started: [], why: [`this look failed: ${e.message}`] };
      emitEvent({
        type: 'loop.error',
        agent: 'loop',
        to: 'human',
        status: 'warn',
        msg: `One look of the studio's loop failed: ${e.stack?.split('\n').slice(0, 3).join(' ')}`,
      });
    }
    record({ started: r.started, why: r.why });
    if (r.started.length) console.log(`[loop] started ${r.started.join(', ')}`);
    if (r.stop) {
      ended = r.why.at(-1);
      break;
    }
    for (let i = 0; i < EVERY_MS / 1000 && !ended && !fs.existsSync(askFile(root)); i += 1)
      await new Promise((ok) => {
        setTimeout(ok, 1000);
      });
  }
  record({ status: 'ended', why: [ended], ended });
  emitEvent({
    type: 'loop.stop',
    agent: 'loop',
    to: 'producer',
    msg: `The studio's loop ended: ${ended}. Running agents finish their task.`,
  });
  return 0;
}

/** Start at login: the system's own way of keeping a program there. */
function install(remove) {
  const root = mainRoot();
  const slug = path
    .basename(root)
    .replace(/[^a-z0-9-]/gi, '-')
    .toLowerCase();
  const args = [process.execPath, path.join(root, 'harness', 'loop.mjs'), 'start', '--foreground'];
  const xml = (a) => String(a).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const os1 = (c, ...a) => spawnSync(c, a, { windowsHide: true, encoding: 'utf8' });
  if (process.platform === 'win32') {
    const r = remove
      ? os1('schtasks', '/Delete', '/F', '/TN', `Studio ${slug}`)
      : os1('schtasks', '/Create', '/F', '/SC', 'ONLOGON', '/TN', `Studio ${slug}`, '/TR', args.map((a) => `"${a}"`).join(' '));
    return r.status === 0
      ? `Scheduled task "Studio ${slug}" ${remove ? 'removed' : 'made: the loop starts when you log in'}.`
      : `Task Scheduler said: ${(r.stderr || r.stdout).trim()}`;
  }
  const mac = process.platform === 'darwin';
  const file = mac
    ? path.join(os.homedir(), 'Library', 'LaunchAgents', `com.studio.${slug}.plist`)
    : path.join(os.homedir(), '.config', 'systemd', 'user', `studio-${slug}.service`);
  if (mac) os1('launchctl', 'unload', '-w', file);
  else if (remove) os1('systemctl', '--user', 'disable', '--now', path.basename(file));
  if (remove) {
    fs.rmSync(file, { force: true });
    return `Removed ${file}.`;
  }
  const env = { PATH: process.env.PATH || '', HOME: os.homedir() };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    mac
      ? `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>com.studio.${slug}</string><key>ProgramArguments</key><array>${args.map((a) => `<string>${xml(a)}</string>`).join('')}</array><key>WorkingDirectory</key><string>${xml(root)}</string><key>EnvironmentVariables</key><dict>${Object.entries(
          env,
        )
          .map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`)
          .join('')}</dict><key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict></dict></plist>\n`
      : `[Unit]\nDescription=Game studio (${slug})\n\n[Service]\nWorkingDirectory=${root}\nEnvironment="PATH=${env.PATH}" "HOME=${env.HOME}"\nExecStart=${args.map((a) => `"${a}"`).join(' ')}\nRestart=on-failure\n\n[Install]\nWantedBy=default.target\n`,
  );
  if (mac) os1('launchctl', 'load', '-w', file);
  else {
    os1('systemctl', '--user', 'daemon-reload');
    os1('systemctl', '--user', 'enable', '--now', path.basename(file));
  }
  return `Installed ${file}: the loop starts at login. npm run studio -- uninstall removes it.`;
}

async function main([cmd = 'status', ...rest]) {
  const root = mainRoot();
  const flag = flagOf(rest);
  const by = flag('by') || '';
  if (cmd === 'clean') {
    const r = (await import('./clean.mjs')).clean({ apply: rest.includes('--apply') });
    console.log(
      [
        `${rest.includes('--apply') ? 'Removed' : 'Would remove'}: ${r.removed.join(', ') || 'nothing'}`,
        ...r.stay.map((x) => `  stays: ${x.name}: ${x.why}`),
      ].join('\n'),
    );
    return 0;
  }
  if (cmd === 'install' || cmd === 'uninstall') {
    console.log(install(cmd === 'uninstall'));
    return 0;
  }
  if (cmd === 'start') {
    const hours = Number(flag('hours'));
    const until = flag('until') ? parseUntil(flag('until')).ms : hours > 0 ? Date.now() + hours * HOUR : null;
    if (flag('until') && !(until > Date.now())) {
      console.error('--until takes a time ahead: 07:00, or 2026-12-24T07:00');
      return 2;
    }
    if (rest.includes('--foreground')) return run({ until });
    const live = runningLoop(root);
    if (live) {
      console.error(`The studio's loop runs already (pid ${live.pid}).`);
      return 1;
    }
    const log = path.join(STUDIO_STATE_DIR, 'loop.log');
    const fd = fs.openSync(log, 'a');
    const child = spawn(process.execPath, [path.join(root, 'harness', 'loop.mjs'), 'start', '--foreground', ...rest], {
      cwd: root,
      detached: true,
      windowsHide: true,
      stdio: ['ignore', fd, fd],
    });
    child.unref();
    for (let i = 0; i < 50 && !runningLoop(root); i += 1) sleepMs(100);
    const up = runningLoop(root);
    if (!up) {
      console.error(`The loop did not start; see ${log}`);
      return 1;
    }
    console.log(`The studio runs (pid ${up.pid})${until ? ` until ${hhmm(until)}` : ''}. npm run studio -- status shows it, stop ends it.`);
    return 0;
  }
  const live = runningLoop(root);
  if (cmd === 'stop' || cmd === 'resume') {
    if (cmd === 'resume') {
      (await import('./task.mjs')).clearStop(by || 'a person');
    }
    if (live) writeJson(askFile(root), { ask: cmd, by: by || 'a person' });
    console.log(
      cmd === 'stop'
        ? live
          ? 'The loop ends within a second; running agents finish their task. To end them too: npm run studio -- pause --by <name>.'
          : 'No loop runs.'
        : `Agents may start again${live ? '' : ' (no loop runs: npm run studio -- start)'}.`,
    );
    return 0;
  }
  if (cmd === 'pause') {
    if (!by) {
      console.error('Usage: npm run studio -- pause --by <name> [--why "…"]');
      return 2;
    }
    (await import('./task.mjs')).setStop(by, flag('why') || '');
    const ended = await (await import('./agent.mjs')).stopAllAgents(by, flag('why') || '');
    console.log(
      `Stopped${ended.length ? `: ${ended.join(', ')} handed back their work` : ''}. Nothing starts until npm run studio -- resume --by <name>.`,
    );
    return 0;
  }
  if (cmd !== 'status') {
    console.error(
      'Usage: npm run studio -- start [--hours <n> | --until <time>] | stop | status | pause --by <name> | resume --by <name> | install | uninstall',
    );
    return 2;
  }
  const last = lastLoop(root);
  console.log(
    live
      ? `The studio runs (pid ${live.pid})${live.until ? ` until ${hhmm(live.until)}` : ''}; last look ${hhmm(Date.parse(live.at))}.`
      : `The studio's loop does not run${last?.ended ? ` (${last.ended})` : ''}.`,
  );
  for (const w of (live || last)?.why || []) console.log(`  ${w}`);
  return 0;
}

if (isMain(import.meta.url))
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
