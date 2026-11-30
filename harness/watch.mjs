#!/usr/bin/env node
/**
 * harness/watch.mjs — the studio's watcher. A script, not a model: it costs no tokens.
 *   npm run watch                        one pass: report, requeue abandoned work, ping the Producer if needed
 *   node harness/watch.mjs --loop 300    a pass every 5 minutes
 *   node harness/watch.mjs --dry-run     report only, change nothing
 * Options: --stall <min> (default 30) before an agent counts as stalled; --wait <min> (default 60) before the Producer
 * hears of handed-back work. On its own: an expired claim's task goes back to the top of the queue; a claim on a done,
 * waiting or gone task is released after STUDIO_CLAIM_LEAK_GRACE_SEC (60); a task in both NEXT.md and DONE.md is
 * settled; temp files older than STUDIO_TEMP_SWEEP_MIN (5) are removed; a session with a heartbeat older than
 * STUDIO_STALL_RELEASE_MIN (30; 0 = off) hands its task back (nothing killed). Auto-start: npm run mode -- autostart
 * on --by <name>.
 */
import fs from 'node:fs';
import { producerWake, producerLaunched } from './producer-wake.mjs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, STUDIO_STATE_DIR, readRecentEvents, emitEvent } from './event.mjs';
import { emitOnChange } from './telemetry.mjs';
import { parseNextQueue, writeNextQueue, pauseTask, addTask, readTaskHandoff, withBoard, releaseLeakedClaim, claimLeakGraceMs, boardChangedAt } from './task.mjs';
import { holdReason, inAnyTrain, readHolds, afterWaits } from './task-hold.mjs';
import { queueNotice } from './comm-notice.mjs';
import { numPos } from './helpers.mjs';
import { listLocks, release, sweepBrokenLocks } from './lock.mjs';
import { writeAtomic, sweepTempsDeep } from './fsafe.mjs';
import { doneRunning, claimActive, keepClaim } from './busy.mjs';
import { codeStamp, noteRunning, noticeNewCode } from './code-stamp.mjs';
import { mainRoot } from './worktree.mjs';
import { collectIdeas } from './ideas.mjs';
import { sessions, fillAgents, startAgent, markGone, saveWorkOf, AGENTS_DIR } from './agent.mjs';
import { effectiveMode, AUTOSTART_OFF } from './mode.mjs';
import { expireAsks } from './ask.mjs';
import { expireDesigns } from './art.mjs';
import { reloadEnvIfChanged } from './env-reload.mjs';
import { producerWakeBackoff } from './line-producer.mjs';

const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? Number(process.argv[i + 1]) : fallback;
};
const ago = (ms) => `${Math.max(0, Math.round((Date.now() - ms) / 60000))} min`;

// A free, mechanical summary for the next agent: what the last one said, and what is uncommitted.
function trail(events, agent) {
  const said = events.filter((e) => e.agent === agent && e.msg).slice(-3).map((e) => `- ${e.ts.slice(11, 16)} ${e.type}: ${e.msg}${e.target ? ` (${e.target})` : ''}`);
  const st = spawnSync('git', ['status', '--porcelain'], { windowsHide: true, cwd: REPO_ROOT, encoding: 'utf8' });
  const dirty = st.status === 0 ? st.stdout.split('\n').filter(Boolean).filter((l) => !/\s(\.studio|studio\/(NEXT\.md|DONE\.md|CURRENT_TASK\.md|handoffs|producer|meetings|game|memory\/retros|balance\/latest|fun\/latest))/.test(l)) : [];
  return [
    said.length ? `Its last words:\n${said.join('\n')}` : 'It left no messages.',
    dirty.length ? `Uncommitted changes in the repo (check before you continue):\n${dirty.slice(0, 8).map((l) => `- ${l.trim()}`).join('\n')}${dirty.length > 8 ? `\n- …and ${dirty.length - 8} more` : ''}` : 'No uncommitted changes.',
  ].join('\n');
}

/** When the watcher's last pass ran (.studio/watch-last.json), or NaN when it never ran here. */
/**
 * 2.85 (h): write a standing finding's `watch.report` event: one record per report text (digits left out), so two findings
 * taking turns (a parked task, a queued one) are not each "new" against the other every pass; a text written within
 * STUDIO_EVENT_REPEAT_MIN (60) minutes is not written again. Retro counts the reports and reads their words. Returns true when written.
 */
export function recordReport(wmsg, opts = {}) {
  return emitOnChange({ type: 'watch.report', agent: 'watch', msg: wmsg }, `watch.report|${String(wmsg).replace(/\d+/g, '#').slice(0, 200)}`, '', { repeatMin: 60, repeatEnv: true, ...opts });
}

export function lastPassAt() {
  try {
    return Date.parse(JSON.parse(fs.readFileSync(path.join(STUDIO_STATE_DIR, 'watch-last.json'), 'utf8')).at);
  } catch {
    return NaN;
  }
}

/** STUDIO_STALL_RELEASE_MIN (default 30): minutes of heartbeat silence before a live session's task is freed; 0 turns it off. */
export function stallReleaseMin(env = process.env) {
  const v = env.STUDIO_STALL_RELEASE_MIN;
  if (v === undefined || v === '') return 30;
  if (/^(off|no|false|none)$/i.test(String(v))) return 0;
  return Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 30;
}

/**
 * A launcher session whose process is alive but whose heartbeat is older than STUDIO_STALL_RELEASE_MIN: the watcher
 * saves its uncommitted work, hands its tasks back, frees its claims, marks the session ended ("stalled") and emits an
 * event. It kills NOTHING. If the watcher's own last pass (`prevPassAt`, .studio/watch-last.json) is older than the
 * threshold (a machine that slept), nothing is freed.
 */
export function releaseStalled({ now = Date.now(), dryRun = false, events = readRecentEvents(2000), list = sessions(), prevPassAt = lastPassAt() } = {}) {
  const min = stallReleaseMin();
  if (!(min > 0)) return [];
  const away = Number.isFinite(prevPassAt) && now - prevPassAt > min * 60000 ? Math.round((now - prevPassAt) / 60000) : 0;
  const out = [];
  for (const s of list) {
    // 2.73.2 (B-72): an ending session (its agent exited; its launcher is handing the work back) isn't silent: freeing
    // its task now would hand the same work back twice.
    if (!s.running || s.ending) continue;
    const beat = Date.parse(s.lastBeat || s.startedAt || '');
    if (!Number.isFinite(beat) || now - beat < min * 60000) continue;
    const age = Math.round((now - beat) / 60000);
    if (away) {
      out.push({ agent: s.agent, tasks: [], age, patches: [], skipped: true, msg: `${s.agent}'s heartbeat is ${age} min old, but the watcher itself last ran ${away} min ago (the machine may have slept): not freed this pass` });
      continue;
    }
    const mine = listLocks().filter((l) => l.owner === s.agent);
    const held = mine.filter((l) => l.key.startsWith('task:')).map((l) => l.key.slice(5));
    const pids = [...new Set([s.pid, s.supervisor].filter(Boolean))].join(', ') || 'unknown';
    if (dryRun) {
      out.push({ agent: s.agent, tasks: held, age, patches: [], msg: `Would free ${s.agent}: silent ${age} min with its process alive (pid ${pids})${held.length ? `; would hand back ${held.join(', ')}` : ''}; nothing would be killed` });
      continue;
    }
    const patches = [];
    for (const t of held) {
      let patch = null;
      try {
        patch = saveWorkOf(s.agent, t, mine, s);
      } catch {
        // saving the work is a help, never a blocker
      }
      if (patch) patches.push(patch);
      const note = `${s.agent} (${s.role}, ${s.tool}/${s.model}) went silent: its process is still alive (pid ${pids}) but its last heartbeat was ${age} min ago (STUDIO_STALL_RELEASE_MIN=${min}). The watcher handed ${t} back and freed its claims; nothing was killed.${patch ? ` Its uncommitted work is saved to ${patch} (git apply it to continue).` : ' No uncommitted work under its claims.'} If it wakes up it may still commit: check git log --grep ${t} before redoing anything.\n${trail(events, s.agent)}`;
      pauseTask(t, s.agent, note, { force: true });
    }
    // Its other claims (folders, files) go too, so its lane is free.
    for (const l of listLocks().filter((x) => x.owner === s.agent)) release(l.key, s.agent);
    const file = path.join(AGENTS_DIR, `${s.agent}.json`);
    const reason = `stalled: no heartbeat for ${age} min while its process was alive; the watcher freed its task and slot and killed nothing`;
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      writeAtomic(file, `${JSON.stringify({ ...raw, status: 'ended', endedAt: new Date(now).toISOString(), reason, stalledRelease: { at: new Date(now).toISOString(), beatAgeMin: age, tasks: held, killed: false } }, null, 2)}\n`, { fsync: false });
    } catch {
      // the record is gone already: nothing holds the slot
    }
    const msg = `${s.agent} was silent ${age} min with its process alive (pid ${pids}): ${held.length ? `handed back ${held.join(', ')}, ` : ''}freed its claims and its slot. Nothing was killed: the process is left running; end it by hand if it is stuck.`;
    emitEvent({ type: 'agent.stall_released', agent: 'watch', to: 'producer', status: 'warn', task: held[0], msg, meta: { stalledAgent: s.agent, role: s.role, pid: s.pid || null, supervisor: s.supervisor || null, beatAgeMin: age, thresholdMin: min, tasks: held, patches, killed: false } });
    out.push({ agent: s.agent, tasks: held, age, patches, msg });
  }
  return out;
}

/**
 * 2.83: is task `id`'s lane queued for the game merge train (.studio/train/queue.json), queued for an engine train
 * (<engine>-queue.json), or in a train that is running now (its lock's batch)? A builder whose task is done and waiting in
 * a train is silent on purpose: it was called "stalled" at least 5 times in one run (98 min queued), each time filing a
 * "Watch: 1 stalled" task for the Producer. Never throws.
 */
export function laneInTrain(id, { stateDir = STUDIO_STATE_DIR } = {}) {
  try {
    const q = JSON.parse(fs.readFileSync(path.join(stateDir, 'train', 'queue.json'), 'utf8'));
    if (Array.isArray(q) && q.some((e) => e?.task === id)) return true;
  } catch { /* no game queue */ }
  try { return Boolean(inAnyTrain(id, { stateDir })); } catch { return false; }
}

/**
 * 3.20 (d): a task that waits (task add --after) for a task stuck for more than STUDIO_STALE_DEP_HOURS (12) is named once a
 * day per chain (a warn event task.dep_stale and one notice), with the fix. Stuck: parked, paused, marked impossible or
 * obsolete, dropped from the board, or not moved for that long. Only the head of a chain speaks. Returns the lines.
 */
export function staleDepPass({ now = Date.now(), dryRun = false, q = parseNextQueue(), holds = readHolds(), events = readRecentEvents(20000), env = process.env, file = path.join(STUDIO_STATE_DIR, 'stale-dep.json') } = {}) {
  const limit = (numPos(env.STUDIO_STALE_DEP_HOURS, 12) || 12) * 3600000;
  const waiting = q.backlog.filter((t) => afterWaits(t.id, q, holds).length);
  const waited = new Set(waiting.flatMap((t) => afterWaits(t.id, q, holds)));
  const open = new Map([...q.inProgress, ...q.backlog].map((t) => [t.id, t]));
  const last = new Map();
  for (const e of events) if (e.task && e.ts) last.set(e.task, e);
  const stuck = (id) => {
    const p = holds[id]?.parked;
    const e = last.get(id);
    const at = (x) => Date.parse(x) || now;
    if (!open.has(id)) return { at: e ? at(e.ts) : now, by: e?.agent || 'someone', what: 'dropped from the board', fix: `npm run task -- after <waiting> --remove ${id}` };
    if (q.inProgress.some((t) => t.id === id)) return null;
    if (p) return { at: at(p.at), by: p.by || 'someone', why: p.why, what: 'parked', fix: `npm run task -- unpark ${id} --by <name>` };
    const what = { 'task.impossible': 'marked impossible', 'task.obsolete': 'marked obsolete', 'task.paused': 'paused' }[e?.type] || 'not moved';
    return { at: e ? at(e.ts) : now, by: e?.agent || 'nobody', what, fix: what === 'not moved' || what === 'paused' ? `npm run task -- start ${id} --agent <name>` : `npm run task -- after <waiting> --remove ${id}` };
  };
  const walk = (id, seen) => {
    if (seen.includes(id)) return null;
    const own = open.has(id) ? afterWaits(id, q, holds) : [];
    for (const d of own) { const r = walk(d, [...seen, id]); if (r) return { path: [id, ...r.path], s: r.s }; }
    const s = !own.length || !open.has(id) ? stuck(id) : (holds[id]?.parked || last.get(id)?.type === 'task.impossible' ? stuck(id) : null);
    return s && now - s.at > limit ? { path: [id], s } : null;
  };
  let seen = {};
  try { seen = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
  const day = new Date(now).toISOString().slice(0, 10);
  const lines = [];
  for (const t of waiting.filter((x) => !waited.has(x.id))) {
    const r = walk(t.id, []);
    if (!r) continue;
    const blocker = r.path.at(-1);
    const key = `${t.id}>${blocker}`;
    if (seen[key] === day) continue;
    const hours = Math.round((now - r.s.at) / 3600000);
    const chain = `${r.path[0]} waits for ${r.path[1]}${r.path.slice(2).map((id) => `, which waits for ${id}`).join('')}`;
    const msg = `${chain} (${r.s.what} ${hours} h ago by ${r.s.by}${r.s.why ? `: "${String(r.s.why).slice(0, 120)}"` : ''}). Fix: ${r.s.fix.replace('<waiting>', r.path.at(-2) || t.id)}`;
    lines.push(msg);
    if (dryRun) continue;
    seen[key] = day;
    emitEvent({ type: 'task.dep_stale', agent: 'watch', to: 'producer', status: 'warn', task: t.id, msg: msg.slice(0, 600), meta: { chain: r.path, hours, what: r.s.what } });
    try { queueNotice({ key: `stale-dep:${key}:${day}`, kind: 'watch', text: msg }); } catch { /* the event stands */ }
  }
  if (lines.length && !dryRun) { for (const [k, d] of Object.entries(seen)) if (d !== day) delete seen[k]; try { writeAtomic(file, `${JSON.stringify(seen)}\n`, { fsync: false }); } catch { /* next pass says it again */ } }
  return lines;
}

export function watchPass({ stallMin = 30, waitMin = 60, dryRun = false } = {}) {
  // 2.73.2 (B-74): settings changed in .env since the last pass apply from this pass (harness/env-reload.mjs).
  if (!dryRun) reloadEnvIfChanged({ by: 'watch' });
  const now = Date.now();
  const findings = [];
  // 2.57.0 (PU-16, P-037): lock files nobody can read (an agent killed while writing one) are set aside to
  // .studio/locks/broken/ once they are older than STUDIO_BROKEN_LOCK_GRACE_SEC (10), so no claim trips on them.
  for (const f of sweepBrokenLocks({ dryRun })) findings.push({ kind: 'lock', msg: `${dryRun ? 'Would set aside' : 'Set aside'} the unreadable lock file .studio/locks/${f} (in .studio/locks/broken/)`, producer: false });
  // 2.58.0 (P-060): temp files from writes killed between writing and renaming (gitignored, full size each).
  const tempAge = Number(process.env.STUDIO_TEMP_SWEEP_MIN ?? 5);
  const temps = sweepTempsDeep([path.join(REPO_ROOT, 'studio'), STUDIO_STATE_DIR], { maxAgeMs: (Number.isFinite(tempAge) ? Math.max(0, tempAge) : 5) * 60000, dryRun });
  if (temps.length) findings.push({ kind: 'temps', msg: `${dryRun ? 'Would remove' : 'Removed'} ${temps.length} temp file(s) left by killed writes: ${temps.slice(0, 5).join(', ')}${temps.length > 5 ? ` and ${temps.length - 5} more` : ''}`, producer: false });
  // When the board last changed before this pass touched it (the claim-leak grace below).
  const boardAt = boardChangedAt();
  // 2.58.0 (PU-39): a live but long-silent session gives its task and its slot back (nothing is killed).
  for (const r of releaseStalled({ now, dryRun })) findings.push({ kind: r.skipped ? 'stalled' : 'released', agent: r.agent, task: r.tasks[0], msg: r.msg, producer: false });
  let q = parseNextQueue();
  // 2.78.0 (PU-60): the waves plan in shadow mode: one waves.shadow event at most every STUDIO_WAVES_MIN minutes. It
  // only measures (harness/plan-waves.mjs); it never changes which task starts, and a failure here is ignored.
  if (!dryRun) import('./plan-waves.mjs').then((m) => m.shadowPass({ now, deps: { q } })).catch(() => {});
  // 2.58.0 (P-052): a task in both board files (a `task done` or reopen killed between its two writes) reads once
  // already; one write under the board lock keeps only that copy.
  if (q.duplicates.length) {
    const ids = q.duplicates;
    if (!dryRun) {
      withBoard(() => writeNextQueue(parseNextQueue()));
      q = parseNextQueue();
    }
    const now2 = new Set(q.done.map((t) => t.id));
    findings.push({ kind: 'board', msg: `${dryRun ? 'Would settle' : 'Settled'} ${ids.join(', ')}: in both studio/NEXT.md and studio/DONE.md (a board write was cut off); ${ids.map((id) => `${id} ${now2.has(id) ? 'done' : 'open'}`).join(', ')}`, producer: false });
  }
  const locks = listLocks();
  const events = readRecentEvents(2000);
  const heard = new Map(); // agent -> last event time
  const lastOnTask = new Map(); // task -> { agent, at }
  for (const e of events) {
    const at = Date.parse(e.ts) || 0;
    if (e.agent) heard.set(e.agent, Math.max(heard.get(e.agent) || 0, at));
    if (e.task) lastOnTask.set(e.task, { agent: e.agent, at, type: e.type });
  }
  const holder = new Map(locks.filter((l) => l.key.startsWith('task:')).map((l) => [l.key.slice(5), l]));
  if (!dryRun) for (const a of markGone()) findings.push({ kind: 'gone', agent: a, msg: `${a}'s process is gone; its session is marked ended`, producer: false });
  const agentSessions = sessions();
  for (const s of agentSessions.filter((x) => x.stalled)) findings.push({ kind: 'stalled', agent: s.agent, msg: `${s.agent} (${s.role}) is running but its heartbeat stopped ${s.beatAgeMin} min ago`, producer: true });

  let bigEvents = null; // read once, only when a claim ran out (N2)
  for (const t of q.inProgress) {
    const lock = holder.get(t.id);
    const last = lastOnTask.get(t.id);
    if (!lock) {
      // Nobody holds it any more: put it back where any agent can take it.
      if (/^Check forced done|^Watch:/i.test(t.title) || t.role === 'producer' || t.role === 'human') continue;
      // 2.58.3 (N2): the claim ran out, but its owner (an agent working outside the launcher) is still active, or a
      // task done for it is running: it isn't abandoned, so it isn't handed to a new agent (harness/busy.mjs).
      {
        let sd = STUDIO_STATE_DIR;
        let root = REPO_ROOT;
        try { root = mainRoot(); sd = path.join(root, '.studio'); } catch { /* this checkout's own */ }
        const d = doneRunning(t.id, { dir: sd });
        const a = d ? null : claimActive(t.id, { root, now, events: (bigEvents ||= readRecentEvents(20000)) });
        // 2.58.5 (H-5): kept, and its claim made again in the owner's name (a crew builder's `task start` took it otherwise).
        if (a?.busy && a.owner && !dryRun) keepClaim(t.id, a.owner, { by: 'watch', why: a.short || a.why });
        if (d || a?.busy) { findings.push({ kind: 'kept', task: t.id, msg: `${t.id} not requeued: ${d ? `task done is running for it (${d.agent || `pid ${d.pid}`})` : a.why}`, producer: false }); continue; }
      }
      const note = last ? `The claim ran out. Last heard from ${last.agent} ${ago(last.at)} ago (${last.type}).\n${trail(events, last.agent)}` : 'In progress with no claim and no activity on record.';
      // 2.58.0 (P-054): handed back only if it is still unclaimed (an agent may have re-claimed it during trail()).
      const r = dryRun ? null : pauseTask(t.id, 'watch', note, { force: true, expect: 'none' });
      if (r?.error === 'claim-changed') { findings.push({ kind: 'kept', task: t.id, msg: `${t.id} not requeued: ${r.lock ? `${r.lock.owner} claimed it` : 'its claim changed'} while this pass was deciding`, producer: false }); continue; }
      findings.push({ kind: 'requeued', task: t.id, msg: `${t.id} requeued: ${note}`, producer: false });
      continue;
    }
    // A launcher session that has ended but still holds the task: hand it back now (test #2: the
    // watcher called agents "silent 34 min" that agent list already showed as ended).
    const session = agentSessions.find((s) => s.agent === lock.owner);
    // 2.55.0 (P-028): a session that ended before this claim was made isn't its holder (a chat bot claiming under
    // the same name later); the claim stays, and the silence check below still applies.
    const staleRecord = session && !session.running && session.endedAt && Date.parse(lock.claimedAt || '') > Date.parse(session.endedAt);
    if (session && !session.running && !staleRecord) {
      const note = `${lock.owner}'s session ended (${session.reason || 'no reason recorded'}) while it held ${t.id}.\n${trail(events, lock.owner)}`;
      const r = dryRun ? null : pauseTask(t.id, 'watch', note, { force: true, expect: { owner: lock.owner, claimedAt: lock.claimedAt } });
      if (r?.error === 'claim-changed') { findings.push({ kind: 'kept', task: t.id, msg: `${t.id} not requeued: its claim changed while this pass was deciding`, producer: false }); continue; }
      findings.push({ kind: 'requeued', task: t.id, msg: `${t.id} requeued: ${lock.owner} ended without handing it back`, producer: false });
      continue;
    }
    // A launcher heartbeat counts as being heard from, even if the agent is quiet in the log.
    const lastHeard = Math.max(heard.get(lock.owner) || 0, session?.running && session.lastBeat ? Date.parse(session.lastBeat) : 0);
    if (now - lastHeard > stallMin * 60000) {
      // 2.83: a lane waiting in (or landing through) a train is silent on purpose, not stalled.
      let trainDir = STUDIO_STATE_DIR;
      try { trainDir = path.join(mainRoot(), '.studio'); } catch { /* this checkout's own */ }
      if (laneInTrain(t.id, { stateDir: trainDir })) continue;
      findings.push({ kind: 'stalled', task: t.id, agent: lock.owner, msg: `${lock.owner} holds ${t.id} but has been silent ${lastHeard ? `for ${ago(lastHeard)}` : 'since it claimed it'}`, producer: true });
    }
  }

  // 2.58.0 (P-053): task claims nobody can be using: the task is done (a `task done` killed after its board write;
  // the heartbeat kept renewing the claim, and after a reopen nobody could start it), waiting (a start or pause
  // killed between claim and board), or gone from the board. Not while a `task done` for it is running, not for a
  // claim younger than the grace, and not while the board changed within it; checked again under the board lock.
  {
    const grace = claimLeakGraceMs();
    const open = new Set(q.inProgress.map((t) => t.id));
    const doneIds = new Set(q.done.map((t) => t.id));
    const waiting = new Set(q.backlog.map((t) => t.id));
    const quiet = Date.now() - boardAt >= grace;
    let stateDir = STUDIO_STATE_DIR;
    try { stateDir = path.join(mainRoot(), '.studio'); } catch { /* this checkout's own */ }
    for (const l of locks) {
      if (!l.key.startsWith('task:')) continue;
      const id = l.key.slice(5);
      if (open.has(id) || !quiet || now - (Date.parse(l.claimedAt || '') || 0) < grace) continue;
      if (doneRunning(id, { dir: stateDir })) continue;
      const where = doneIds.has(id) ? 'done' : waiting.has(id) ? 'waiting' : 'not on the board';
      if (dryRun) { findings.push({ kind: 'released', task: id, agent: l.owner, msg: `Would release task:${id} (${l.owner}): the task is ${where}`, producer: false }); continue; }
      let r = null;
      try { r = releaseLeakedClaim(id, { owner: l.owner, claimedAt: l.claimedAt }); } catch { r = null; }
      if (!r?.released) continue;
      const msg = `Released ${l.owner}'s claim on ${id}: the task is ${r.where}${r.where === 'done' ? ' (its task done was probably cut off after the board write)' : ''}`;
      findings.push({ kind: 'released', task: id, agent: l.owner, msg, producer: false });
      try { emitEvent({ type: 'lock.released', agent: 'watch', task: id, status: 'warn', msg, meta: { owner: l.owner, claimedAt: l.claimedAt, where: r.where } }); } catch { /* the finding is in watch-last.json */ }
    }
  }

  // Path claims left behind by a launcher session that has ended (crashed, killed, out of usage) block
  // every other agent from that folder until they expire. Release them now (Jed's run).
  for (const l of locks) {
    if (l.key.startsWith('task:')) continue;
    const s = agentSessions.find((x) => x.agent === l.owner);
    if (!s || s.running) continue;
    // Only claims from that session: a person reusing the name later keeps theirs.
    if (s.endedAt && Date.parse(l.claimedAt) > Date.parse(s.endedAt)) continue;
    if (!dryRun) release(l.key, l.owner);
    findings.push({ kind: 'released', agent: l.owner, msg: `Released ${l.key}: ${l.owner}'s session has ended`, producer: false });
  }

  for (const t of q.backlog) {
    const last = lastOnTask.get(t.id);
    // Held on purpose (after another task, blocked, parked, cooling down): not waiting for an agent.
    const held = holdReason(t.id, q, now);
    if (held) {
      if (last && now - last.at >= waitMin * 60000 && readTaskHandoff(t.id)) findings.push({ kind: 'held', task: t.id, msg: `${t.id} is held: ${held}`, producer: false });
      continue;
    }
    if (last?.type === 'task.paused' && now - last.at > waitMin * 60000 && readTaskHandoff(t.id)) {
      const wip = fs.existsSync(path.join(STUDIO_STATE_DIR, 'wip')) ? fs.readdirSync(path.join(STUDIO_STATE_DIR, 'wip')).find((f) => f.startsWith(`${t.id}-`)) : null;
      findings.push({ kind: 'waiting', task: t.id, msg: `${t.id} was handed back ${ago(last.at)} ago and is waiting for a ${t.role || 'free'} agent (npm run agent -- start --role ${t.role || 'builder'} --agent <name>)${wip ? `; saved work in .studio/wip/${wip}` : ''}`, producer: true });
    }
  }

  try { for (const msg of staleDepPass({ now, dryRun, q })) findings.push({ kind: 'stale-dep', msg, producer: false }); } catch { /* a help, never a stop */ }

  const capped = events.filter((e) => e.type === 'route.capped' && now - Date.parse(e.ts) < 3600000);
  if (capped.length) findings.push({ kind: 'exhausted', msg: `The daily spend cap stopped ${capped.length} model call(s) in the last hour (STUDIO_DAILY_TOKEN_CAP)`, producer: true });
  // An outage the Producer already closed never pages again, and one failed call isn't an outage
  // (test #2: two reviewer 503s on a done task opened four Watch tasks, about 12 Producer sessions).
  const closedWatch = events.filter((e) => e.type === 'task.done' && /Watch:/.test(e.msg || '')).map((e) => Date.parse(e.ts)).pop() || 0;
  const exhausted = events.filter((e) => e.type === 'route.exhausted' && now - Date.parse(e.ts) < 3600000 && Date.parse(e.ts) > closedWatch);
  if (exhausted.length >= 2) findings.push({ kind: 'exhausted', msg: `Every provider was busy or out ${exhausted.length} time(s) in the last hour (${[...new Set(exhausted.map((e) => e.agent))].join(', ')})`, producer: true });

  // One ping for the Producer, only when something needs a decision and no Watch task is open yet.
  const forProducer = findings.filter((f) => f.producer);
  const open = [...q.inProgress, ...q.backlog].find((t) => /^Watch:/.test(t.title));
  let pinged = null;
  // 2.83: the "N stalled" Watch task wakes the Producer; while the only blocker is a running train or a chain gate it waits (one per STUDIO_PRODUCER_BLOCKED_WAKE_MIN).
  const wakeBack = forProducer.length && !open && !dryRun ? producerWakeBackoff({ now, kind: 'stalled' }) : { skip: false };
  if (forProducer.length && !open && !dryRun && !wakeBack.skip) {
    const counts = ['stalled', 'waiting', 'exhausted'].map((k) => [k, forProducer.filter((f) => f.kind === k).length]).filter(([, n]) => n);
    const words = { stalled: 'stalled', waiting: 'waiting for an agent', exhausted: 'provider outage' };
    pinged = addTask({ agent: 'watch', title: `Watch: ${counts.map(([k, n]) => `${n} ${words[k]}`).join(', ')} (run npm run watch for details)`, role: 'producer', priority: 'P1' });
    emitEvent({ type: 'watch.alert', agent: 'watch', to: 'producer', task: pinged.id, msg: forProducer.map((f) => f.msg).join('; ').slice(0, 300) });
  } else if (findings.length && !dryRun) {
    // 2.80 (d): a finding that stands is said again at most hourly (2,179 in a week); retro needs that it was seen and its words.
    const wmsg = findings.map((f) => f.msg).join('; ').slice(0, 300);
    recordReport(wmsg);
  }
  // A Watch task nobody has started, whose findings have all cleared: close it, so no Producer session
  // is spent confirming "all quiet" (test #2, T-197).
  if (open && !forProducer.length && !dryRun && q.backlog.some((t) => t.id === open.id)) {
    const closed = withBoard(() => {
      const q2 = parseNextQueue();
      const i = q2.backlog.findIndex((t) => t.id === open.id);
      if (i < 0) return null;
      const [t] = q2.backlog.splice(i, 1);
      t.status = 'done';
      q2.done.unshift(t);
      writeNextQueue(q2);
      return t;
    });
    if (closed) emitEvent({ type: 'task.done', agent: 'watch', task: closed.id, msg: `${closed.id} closed by the watcher: what it reported (Watch:) has cleared` });
  }
  // New ideas from the Idea Board: one "Ideas:" task for the Producer, never one per idea.
  const ideas = dryRun ? null : collectIdeas();
  // A game made before 2.25 gets its ID here, without anyone asking.
  if (!dryRun) import('./game-id.mjs').then(({ ensureGameId }) => import('./cartridge.mjs').then(({ activeCartridge }) => ensureGameId(activeCartridge().name, { by: 'watch' }))).catch(() => {});
  // The mode decides whether agents start on their own, and how often the Producer checks in.
  const decided = dryRun ? [] : expireAsks(now);
  // Designs left waiting past the pace's limit: the Producer approves them provisionally (logged).
  if (!dryRun) expireDesigns(now).catch(() => {});
  // Owed reviews (no reviewer of another family answered): try each again once its reviewer resets.
  if (!dryRun) {
    import('./review.mjs')
      .then(({ dueOwed, markTried }) => {
        for (const o of dueOwed(now)) {
          markTried(o.task);
          const c = spawn(process.execPath, [path.join(REPO_ROOT, 'harness', 'review.mjs'), o.task], { windowsHide: true, cwd: REPO_ROOT, detached: true, stdio: 'ignore' });
          c.unref();
          emitEvent({ type: 'review.retry', agent: 'watch', task: o.task, msg: `Trying the owed review of ${o.task} again` });
        }
      })
      .catch(() => {});
  }
  // The launcher answers asynchronously; its result lands in watch-last.json and the event log.
  if (!dryRun) {
    fillAgents()
      .then((r) => {
        if (r.started.length) console.log(`[watch] started ${r.started.join(', ')}`);
        try {
          const f = path.join(STUDIO_STATE_DIR, 'watch-last.json');
          writeAtomic(f, `${JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), launched: r.started, launchWhy: r.why || null }, null, 2)}\n`, { fsync: false });
        } catch {
          // the pass hasn't written yet
        }
      })
      .catch(() => {});
  }
  const launched = null;
  // 2.30 (G1): the opt-in watchdog (off unless the dev turned it on).
  if (!dryRun) import('./watchdog.mjs').then(({ watchdogPass }) => watchdogPass(now)).catch(() => {});
  const checkin = dryRun ? null : producerCheckinIfDue(now, events);
  const report = { at: new Date(now).toISOString(), findings, pinged: pinged?.id || null, openWatchTask: open?.id || null, ideas, launched: launched?.started || [], checkin, decided };
  if (!dryRun) {
    writeAtomic(path.join(STUDIO_STATE_DIR, 'watch-last.json'), JSON.stringify(report, null, 2) + '\n', { fsync: false });
  }
  return report;
}

/**
 * Every mode.producerEveryHours: tell the Producer to check in, and start a Producer agent if one can start on its own
 * and auto-start is on (npm run mode -- autostart on --by <name>; off by default since 2.58.0).
 */
export function producerCheckinIfDue(now = Date.now(), events = readRecentEvents(3000)) {
  const mode = effectiveMode();
  const last = events.filter((e) => e.type === 'producer.checkin').at(-1);
  if (last && now - Date.parse(last.ts) < mode.producerEveryHours * 3600000) return null;
  const running = sessions().some((s) => s.running && s.role === 'producer');
  const could = !running && (process.env.STUDIO_PRODUCER_CMD || process.env.STUDIO_PRODUCER_TOOL || (mode.autoLaunch && process.env.STUDIO_AGENT_TOOL));
  // 2.58.0 (crew report): with auto-start off (the default) the check-in still pings and logs, and starts nothing.
  const off = could && !mode.autostart;
  emitEvent({ type: 'producer.checkin', agent: 'watch', to: 'producer', msg: `Producer check-in (${mode.label}${mode.boost ? ' + MAX SPEED' : ''}, every ${mode.producerEveryHours} h): read the handoff, accept or reopen forced work, unblock stalled agents, keep the queue fed${off ? `. No Producer session was started: ${AUTOSTART_OFF}` : ''}`, ...(off ? { meta: { autostart: false } } : {}) });
  if (off) return { pinged: true, started: null, autostartOff: true, why: `not started: ${AUTOSTART_OFF}` };
  // 2.30c (#11): the check-in is logged on its clock, but a Producer session starts only when something happened.
  const wake = !running ? producerWake({ now, events: readRecentEvents(5000), queue: parseNextQueue(), commit: true }) : null;
  if (wake && !wake.wake) return { pinged: true, started: null, why: `not started: ${wake.why}` };
  if (could) {
    producerLaunched(now);
    const r = startAgent({ role: 'producer', agent: process.env.STUDIO_PRODUCER_NAME || 'producer-1' }, { detach: true });
    return { pinged: true, started: r.ok ? r.agent : null, why: r.ok ? null : r.message };
  }
  return { pinged: true, started: null };
}

function print(r) {
  if (!r.findings.length) console.log(`[watch] ${r.at} all quiet`);
  for (const f of r.findings) console.log(`[watch] ${f.kind.padEnd(9)} ${f.msg}`);
  if (r.pinged) console.log(`[watch] Producer pinged: ${r.pinged}`);
  else if (r.openWatchTask && r.findings.some((f) => f.producer)) console.log(`[watch] Producer already has ${r.openWatchTask} open; not pinging again`);
  if (r.launched?.length) console.log(`[watch] started ${r.launched.join(', ')}`);
  if (r.checkin) console.log(`[watch] Producer check-in${r.checkin.started ? `: started ${r.checkin.started}` : r.checkin.autostartOff ? ` (${r.checkin.why})` : ''}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const opts = { stallMin: arg('stall', 30), waitMin: arg('wait', 60), dryRun: process.argv.includes('--dry-run') };
  const loop = arg('loop', 0);
  print(watchPass(opts));
  if (loop > 0) {
    // 2.86: a watcher loop keeps the code it started with. It notes its code in .studio/running/ (health and upgrade name
    // it while it is old) and says once, loudly, when new harness code is installed; a person restarts it (it keeps no state).
    const byHand = `stop it (Ctrl+C) and run node harness/watch.mjs --loop ${loop} again`;
    const code = codeStamp({ root: REPO_ROOT, fresh: true });
    const rec = {};
    noteRunning(STUDIO_STATE_DIR, { name: 'watcher', code, byHand });
    setInterval(() => {
      print(watchPass(opts));
      noticeNewCode(rec, { name: 'watcher', running: code, installed: codeStamp({ root: REPO_ROOT }), how: { how: null, why: 'the watcher loop does not restart itself', byHand }, emit: emitEvent });
    }, loop * 1000);
  }
}
