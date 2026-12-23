/**
 * harness/studio-facts.mjs — what the studio is doing now, read once (commFacts), the alerts that are open (alertsNow, with
 * who must act), and both as text (statusText). No AI session, no tokens. harness/report-post.mjs posts the alerts to the
 * owner's webhook; harness/owner-page.mjs prints them; `node harness/studio-facts.mjs` prints the whole status.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, readRecentEvents } from './event.mjs';
import { pidAlive as alive, readJson } from './fsafe.mjs';
import { cut as short, hhmm, listCut as cut } from './helpers.mjs';
import { isMain } from './is-main.mjs';

const LOW_BUILDERS_MS = 10 * 60000;
/** When a wait becomes an alert: free disk (GB), crashes in an hour, everything blocked or a lane stuck (minutes). */
const LIMITS = { diskGb: 30, crashes: 3, blockedMin: 60, stuckMin: 120 };
const LINE_FRESH_MS = 10 * 60000;
const mins = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 90 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`; };
/** Harness data put into a post can't ping anyone: no raw mentions, no @everyone/@here. */
const quiet = (s) => String(s ?? '').replace(/<@[!&]?(\d+)>/g, '@$1').replace(/<!(channel|here|everyone)>/g, '!$1').replace(/@(everyone|here)\b/g, '@​$1');

// ---- facts ---------------------------------------------------------------------------------------------------------

/** 2.77.2 (B-106): how long a train's heartbeat may be silent before it counts as stopped (as harness/train-life.mjs). */
const trainDeadMs = () => 30 * 60000;

/** The Line Producer's status (.studio/line/status.json), normalized: { running, target, text, blocked, fresh } or null. */
export function readLineStatus(root = REPO_ROOT, now = Date.now()) {
  const f = path.join(root, '.studio', 'line', 'status.json');
  const s = readJson(f, null);
  if (!s || typeof s !== 'object') return null;
  let at = Date.parse(s.at || s.ts || '');
  if (!Number.isFinite(at)) { try { at = fs.statSync(f).mtimeMs; } catch { at = 0; } }
  const b = s.builders && typeof s.builders === 'object' ? s.builders : s;
  const pick = (...ks) => { for (const k of ks) { const v = Number(b[k]); if (b[k] !== undefined && b[k] !== null && Number.isFinite(v)) return v; } return null; };
  const running = pick('running', 'busy', 'active', 'now');
  const target = pick('target', 'want', 'wanted', 'n', 'goal');
  const ready = pick('ready');
  const blocked = (Array.isArray(s.blocked) ? s.blocked : []).slice(0, 5).map((x) => (typeof x === 'string' ? x : `${x?.task || x?.id || '?'}: ${x?.why || x?.reason || '?'}`)).map((x) => short(x, 100));
  return { running, target, ready, text: short(s.text || s.line || s.summary || '', 200), lead: short(typeof s.lead === 'string' ? s.lead : '', 260), blocked, at, fresh: now - at <= LINE_FRESH_MS && now - at >= -60000 };
}

/**
 * Everything a post is built from, read once. deps (tests): { events, needs, beta, delegated, machine }. Never throws on
 * a missing source: each one that can't be read is left out.
 */
export async function commFacts({ root = REPO_ROOT, env = process.env, now = Date.now(), state = {}, deps = {} } = {}) {
  const events = deps.events || readRecentEvents(20000);
  const sup = readJson(path.join(root, '.studio', 'supervisor.json'), null);
  const supRunning = sup?.status === 'running' && (!sup.pid || alive(sup.pid));
  const supT0 = Date.parse(sup?.startedAt || '');
  const t0 = supRunning && Number.isFinite(supT0) ? supT0 : Number.isFinite(Date.parse(state.t0 || '')) ? Date.parse(state.t0) : now;
  let brief = null;
  try { brief = await (await import('./brief-status.mjs')).briefFacts({ root, since: new Date(t0).toISOString(), now, events, env }); } catch {}
  const f = { now, t0, supRunning, sup, events, brief, workers: brief?.workers || [], landed: brief?.landed || [], blockers: brief?.blockers || [] };
  f.perHour = Math.round((f.landed.length / Math.max(0.25, (now - t0) / 3600000)) * 10) / 10;
  // The train: the running one, else the last one's end; the queue.
  f.train = brief?.train || null;
  const lock = readJson(path.join(root, '.studio', 'locks', 'train.lock'), null);
  f.trainLock = lock && lock.pid ? { ...lock, dead: !alive(lock.pid) } : null;
  // 2.85 (e): the rest of what is running (an engine train, an engine land or rules check, other heavy work).
  f.inProgress = deps.inProgress !== undefined ? deps.inProgress : await workInProgress(root, { env });
  f.engines = deps.engines !== undefined ? deps.engines : await engineTrains(root);
  f.ladders = await (await import('./truth-qw.mjs')).ladderLines(root, f.engines);
  const starts = events.filter((e) => e.type === 'task.train.start' && e.meta?.train);
  const ends = events.filter((e) => /^task\.train\.(done|died|dead|crashed)$/.test(e.type) && e.meta?.train);
  const lastEnd = ends[ends.length - 1] || null;
  if (lastEnd) { const st = starts.filter((e) => e.meta.train === lastEnd.meta.train).pop(); f.lastTrain = { id: lastEnd.meta.train, at: Date.parse(lastEnd.ts) || 0, ms: st ? (Date.parse(lastEnd.ts) || 0) - (Date.parse(st.ts) || 0) : null, msg: short(String(lastEnd.msg || '').replace(/^train \S+:\s*/, ''), 110), died: lastEnd.type !== 'task.train.done' }; }
  const endedIds = new Set(ends.map((e) => e.meta.train));
  // 2.78.1 (d, B-106): a speculative train that was discarded ended on purpose (task.train.next_discarded, then its life
  // record's normal end), not "died silently"; so did any train whose life record (.studio/train/<id>/life.json) ended.
  for (const e of events) if (e.type === 'task.train.next_discarded' && e.meta?.train) endedIds.add(e.meta.train);
  const lifeEnded = (id) => { const l = readJson(path.join(root, '.studio', 'train', String(id), 'life.json'), null); return Boolean(l && l.ended); };
  // 2.77.2 (B-106): a train still beating (its .studio/train/<id>/beat, rewritten every 30 s while it runs) is alive, with
  // or without a lock: a speculative train verifies before it takes train-next.lock, and it was called "died silently".
  const beating = (id) => { try { return now - (Number(fs.readFileSync(path.join(root, '.studio', 'train', String(id), 'beat'), 'utf8')) || 0) <= trainDeadMs(env); } catch { return false; } };
  const nextLock = readJson(path.join(root, '.studio', 'locks', 'train-next.lock'), null);
  f.unendedTrains = starts.filter((e) => !endedIds.has(e.meta.train) && (!lock?.id || lock.id !== e.meta.train) && (!nextLock?.id || nextLock.id !== e.meta.train) && !beating(e.meta.train) && !lifeEnded(e.meta.train) && now - (Date.parse(e.ts) || 0) > 2 * 60000 && now - (Date.parse(e.ts) || 0) < 12 * 3600000).map((e) => ({ id: e.meta.train, at: Date.parse(e.ts) || 0 }));
  const q = readJson(path.join(root, '.studio', 'train', 'queue.json'), []);
  f.queue = Array.isArray(q) ? q.filter((e) => e && e.task) : [];
  f.held = f.queue.filter((e) => e.held && !(e.released && e.released.head === e.head));
  // The rig: the last scan (the supervisor's pass sampled it just before), never a new one from here.
  let machine = deps.machine;
  if (machine === undefined) { try { const m = await import('./machine.mjs'); machine = m.readMachine({ root, env, scan: false, maxAgeMs: 30 * 60000, now }); f.rigLine = m.machineLine(machine); const d = m.diskBudget({ root, env, profile: machine }); f.diskFreeGb = d.freeGb; } catch { machine = null; } }
  else { try { const m = await import('./machine.mjs'); f.rigLine = machine ? m.machineLine(machine) : ''; } catch {} f.diskFreeGb = machine?.disk?.freeGb ?? null; }
  if (!f.rigLine && brief?.machine) f.rigLine = brief.machine;
  // API $ since T0, when the sessions report it or studio/prices.json prices them.
  try {
    const a = await import('./autonomy.mjs');
    const se = events.filter((e) => e.type === 'agent.session.end' && (Date.parse(e.ts) || 0) > t0);
    const d = a.dollarsOf(se, a.readPrices(root), a.readPriceMultipliers(root));
    if (d.reported + d.priced > 0) f.api = { usd: Math.round(d.usd * 100) / 100, sessions: d.reported + d.priced, unpriced: d.unpriced };
  } catch {}
  // Waiting on a yes.
  try { f.needs = deps.needs || await (await import('./digest.mjs')).needsPerson({ now, root, events }); } catch { f.needs = []; }
  try { f.asks = fs.readdirSync(path.join(root, 'studio', 'asks')).filter((n) => /^A-\d+\.json$/.test(n)).sort().map((n) => readJson(path.join(root, 'studio', 'asks', n))).filter((x) => x && x.status === 'open'); } catch { f.asks = []; }
  // Beta mode and delegation: may the orchestrator do it itself?
  try { f.beta = deps.beta !== undefined ? deps.beta : (await import('./beta-mode.mjs')).readBeta({ root }); } catch { f.beta = { on: false }; }
  f.delegatedRelease = false;
  if (deps.delegated !== undefined) f.delegatedRelease = Boolean(deps.delegated);
  // 2.96 (d): how many open builder tasks can start now (harness/producer-refill.mjs); null when it cannot be read.
  try { f.stuck = deps.stuck !== undefined ? deps.stuck : await (await import('./producer-refill.mjs')).stuckCounts(); } catch { f.stuck = null; }
  Object.assign(f, (await import('./status-truth.mjs')).truthFacts(readLineStatus(root, now), f));
  // 3.30 (z): the builders-held line (supervisor.json ramHeld) and the running named jobs, each only when there is one.
  try { const h = await import('./heavy.mjs'); const hr = await h.heavyRoot(); f.heldLines = deps.heldLines || [(await import('./heavy-jobs.mjs')).namedJobsLine(hr, h.heavyHolders(hr), now), sup?.ramHeld?.line, ...(await import('./land-waits.mjs')).landWaitSaid(root, now)].filter(Boolean); } catch { f.heldLines = []; }
  f.stopFiles = [];
  const stopJson = readJson(path.join(root, '.studio', 'STOP.json'), null) || (fs.existsSync(path.join(root, '.studio', 'STOP.json')) ? { by: 'unknown' } : null);
  if (stopJson) f.stopFiles.push({ key: 'studio', text: `the studio is stopped${stopJson.by ? ` by ${short(stopJson.by, 40)}` : ''}${stopJson.reason ? `: ${short(stopJson.reason, 100)}` : ''} (no new tasks start)` });
  if (fs.existsSync(path.join(root, '.studio', 'supervisor-stop'))) f.stopFiles.push({ key: 'supervisor', text: 'npm run studio:stop was asked: the supervisor is stopping (agents finish their task)' });
  f.crewPaused = Object.entries(readJson(path.join(root, '.studio', 'crew-paused.json'), {})?.roles || {}).map(([role, p]) => ({ role, why: short(p?.why || '', 120) }));
  return f;
}

/**
 * 2.90: each engine train: [{ engine, label, running, batch, queued, tasks }] (label from studio/game.json, queue and
 * lock files as harness/unity-train.mjs writes them). Only engines that can land. Never throws.
 */
export async function engineTrains(root) {
  try {
    const et = await import('./engine-tracks.mjs');
    return et.engineTargets({ root }).filter((t) => t.land).map((t) => {
      const q = readJson(path.join(root, '.studio', 'train', et.engineFiles(t.name).queue), []);
      const lock = readJson(path.join(root, '.studio', 'locks', et.engineFiles(t.name).lock), null);
      const running = Boolean(lock && lock.pid && alive(lock.pid));
      const batch = running && Array.isArray(lock.lanes) ? lock.lanes.map(String) : [];
      const queued = (Array.isArray(q) ? q : []).filter((e) => e && e.task && !batch.includes(e.task)).map((e) => String(e.task));
      return { engine: t.name, label: t.label || t.name, running, batch: batch.length, queued: queued.length, tasks: [...batch, ...queued] };
    });
  } catch { return []; }
}

/** 2.90: the tasks that wait on an engine train (queued or in its batch): { n, label } or null. */
export function engineWait(f) {
  const on = (f.engines || []).filter((e) => e.tasks?.length);
  if (!on.length) return null;
  const tasks = new Set(on.flatMap((e) => e.tasks));
  return { n: tasks.size, label: on.map((e) => e.label).join(' and ') };
}

/**
 * 2.85 (e): what runs besides agents and the web train: [{ text, work }]. work true: a train or a landing step (an engine
 * train holding its lock, an engine land, a rules check, a land run): progress, so "everything is blocked" doesn't fire
 * (it fired while an engine train ran for hours). Other heavy work (a playtest, a builder's verify after its session) is
 * named in the alert's text but is not a train. Never throws.
 */
export async function workInProgress(root, { env = process.env } = {}) {
  const out = [];
  const dir = path.join(root, '.studio', 'locks');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { names = []; }
  for (const n of names) {
    const m = /^([a-z][a-z0-9-]*)-train\.lock$/.exec(n);
    if (!m) continue;
    const h = readJson(path.join(dir, n), null);
    if (h && h.pid && alive(h.pid)) out.push({ text: `the ${m[1]} train ${h.id || ''}`.replace(/\s+$/, ''), work: true });
  }
  try {
    const hv = await import('./heavy.mjs');
    for (const h of hv.heavyHolders(root, { env })) {
      const label = short(h.label || h.claim?.kind || 'heavy work', 80);
      const work = Boolean(h.claim?.engine) || Boolean(h.landing) || /\b(land|rules|train)\b/i.test(`${h.label || ''} ${h.claim?.kind || ''}`);
      out.push({ text: `${label}${h.owner ? ` (${short(h.owner, 30)})` : ''}`, work });
    }
  } catch { /* no heavy holders known */ }
  return out;
}

// ---- alerts ----------------------------------------------------------------------------------------------------------

const PATCH_CAN = (f) => Boolean(f.beta?.on);
const OWNER_TOPIC = /\b(delete|remove|wipe|direction|vision|pillars?|scope|bible|signature|sign(?:ing)? (?:the )?bible)\b/i;

/**
 * Who must act on an alert. kind: 'fix' (the orchestrator), 'key' (an owner-key step), 'decision' or 'disaster' (the
 * owner). The rule the owner set: never the owner for something the orchestrator can fix.
 */
export function routeAlert(a) {
  if (a.kind === 'disaster') return ['owner', 'orchestrator'];
  if (a.kind === 'decision') return ['owner'];
  if (a.kind === 'key') return ['keys'];
  return ['orchestrator'];
}

/** The alerts open now: [{ key, kind, text }] (text without mentions). */
export function alertsNow(f, { state = {}, passWhy = [] } = {}) {
  const s = LIMITS;
  const out = [];
  const add = (key, kind, text) => { if (!out.some((x) => x.key === key)) out.push({ key, kind, text: quiet(short(text, 380)) }); };
  const since = Date.parse(state.cursor || '') || f.now - 10 * 60000;
  const fresh = f.events.filter((e) => { const t = Date.parse(e.ts) || 0; return t > since && t <= f.now + 60000; });
  // Trains.
  if (f.trainLock?.dead) add(`train-dead:${f.trainLock.id || 'lock'}`, 'fix', `Train ${f.trainLock.id || '?'} died: its lock is held by pid ${f.trainLock.pid}, which is gone${f.trainLock.at ? ` (started ${hhmm(Number(f.trainLock.at) || Date.parse(f.trainLock.at))})` : ''}. The lanes wait until it is cleared: npm run lanes, then start the train again.`);
  for (const t of f.unendedTrains || []) add(`train-dead:${t.id}`, 'fix', `Train ${t.id} started at ${hhmm(t.at)} and never ended (no done event, no lock): it died silently. npm run lanes`);
  for (const e of fresh) {
    const id = e.meta?.train || '?';
    if (/^task\.train\.(died|dead|crashed)$/.test(e.type)) add(`train-dead:${id}`, 'fix', `Train ${id} died: ${short(String(e.msg || '').replace(/^train \S+:\s*/, ''), 200)}`);
    else if (/^task\.train\.[a-z][a-z0-9-]*\.red$/.test(e.type) && Date.parse(e.meta?.window?.until || '') > f.now) add(`train-window:${id}`, 'fix', `Train ${id} is red on ${short((e.meta.tests || []).slice(0, 3).join(', '), 120)} and waits for the overseer ${mins(Date.parse(e.meta.window.until) - f.now)} more: ${short(e.meta.window.cmd, 160)}`);
    else if (/^task\.train\.[a-z][a-z0-9-]*\.merge_failed$/.test(e.type)) add(`merge-failed:${id}`, 'fix', `Train ${id} could not merge its batch (the queue is kept): ${short(String(e.msg || '').replace(/^.*?train \S+:\s*/, ''), 240)}`); else if (e.type === 'task.train.red_main') add('train-red-main', 'fix', `Main is red: ${short(String(e.msg || '').replace(/^train \S+:\s*/, ''), 240)}`); else if (e.type === 'signal.rules_timeout') add(`rules-timeout:${id}`, 'fix', short(e.msg, 380));
    else if (e.type === 'task.train.red' && !e.meta?.infra && !e.meta?.infrastructure && !e.meta?.flaky && !/flaky|infrastructure|lane copy (?:is )?missing|crlf|re-?queue/i.test(String(e.msg || ''))) add(`train-red:${id}`, 'fix', `Train ${id} is red on real failures: ${short(String(e.msg || '').replace(/^train \S+:\s*/, ''), 240)}`);
    else if (e.type === 'task.owner_only') add(`owner-only:${e.task || '?'}`, 'fix', `${e.task || 'A task'} waits for the owner (parked, no builder relaunched): ${short(String(e.msg || '').replace(/^T-\d+ waits for the owner:\s*/, ''), 220)}`);
    else if (e.type === 'session.stall') add(`stall:${e.task || e.meta?.target || '?'}`, 'fix', `Stuck: ${short(e.msg, 240)}`);
  }
  const err = (passWhy || []).find((w) => /^error:/i.test(String(w)));
  if (err) add('harness-error:supervisor', 'fix', `Harness error: the supervisor's pass failed (${short(String(err).replace(/^error:\s*/i, ''), 200)}). npm run studio:status`);
  // Builders.
  const builders = f.builders ?? f.workers.filter((w) => /^builder/i.test(w.role || '')).length;
  const stopped = f.stopFiles.length > 0 || Boolean(f.sup?.halted) || f.blockers.some((b) => b.kind === 'winddown');
  let low = null;
  if (f.line?.fresh && Number.isFinite(f.line.target) && Number.isFinite(f.line.running) && f.line.running < f.line.target) low = { have: f.line.running, want: f.line.target, from: 'the Line Producer' };
  // 2.90: idle builders while the ready work waits on an engine train are not "low".
  const wait = engineWait(f);
  if (low && wait && !(f.line?.fresh && f.line.ready > 0)) low = null;
  // 2.96 (d): when no open task can start, say so: idle builders are then no fault.
  const noStart = Boolean(f.stuck && f.stuck.open > 0 && f.stuck.startable === 0);
  if (low && !stopped && noStart && Date.parse(state.lowSince || '') && f.now - Date.parse(state.lowSince) >= LOW_BUILDERS_MS) add('builders-low', 'fix', `${low.have} of ${low.want} builders busy for ${mins(f.now - Date.parse(state.lowSince))}: nothing can start. ${f.stuck.open} open task${f.stuck.open === 1 ? ' waits' : 's wait'} for the engine train or for another task, so this is not a fault. The Producer is asked for new work.`);
  else if (low && !stopped && Date.parse(state.lowSince || '') && f.now - Date.parse(state.lowSince) >= LOW_BUILDERS_MS) add('builders-low', 'fix', f.line?.lead && low.from === 'the Line Producer' ? `${low.have} of ${low.want} builders busy for ${mins(f.now - Date.parse(state.lowSince))}: ${f.line.lead}.` : `Only ${low.have} of ${low.want} builders busy (${low.from}) for ${mins(f.now - Date.parse(state.lowSince))}${f.line?.blocked?.length ? `; blocked: ${f.line.blocked.slice(0, 3).join('; ')}` : ''}.`); // 2.83: the planner's own reason leads, when it has one
  f.lowNow = Boolean(low && !stopped);
  // The crew breaker, a halt, stop files.
  for (const c of f.crewPaused) add(`breaker:${c.role}`, 'fix', `Crew breaker: launching ${c.role} is paused${c.why ? ` (${c.why})` : ''}. New work clears it, or: npm run crew -- resume ${c.role} --by <name>`);
  if (f.sup?.halted && f.supRunning) add('halted', 'fix', `The supervisor is halted: ${short(f.sup.halted.why || 'no reason recorded', 200)}. npm run studio:resume -- --by <name>`);
  for (const st of f.stopFiles) add(`stop:${st.key}`, 'fix', `Stop file: ${st.text}.`);
  // Stuck lanes: queued, not held, past LIMITS.stuckMin, no train running.
  if (!f.train) for (const e of f.queue) { const t = Date.parse(e.at || '') || 0; if (!e.held && t && f.now - t >= s.stuckMin * 60000) add(`stuck:${e.task}`, 'fix', `Stuck lane: ${e.task} has waited for the train ${mins(f.now - t)}${e.waitTold ? ` (${short(e.waitTold, 60)})` : ''} and no train is running. npm run lanes`); }
  // Owner-key steps (none in beta mode; the orchestrator's own when it holds a delegation for releases).
  for (const e of f.held) {
    const text = `${e.task} waits for the owner's release (tier ${e.held.tier || 'C'}${e.held.why ? `: ${short(e.held.why, 80)}` : ''}): npm run task -- train release ${e.task} --by <owner>`;
    add(`held:${e.task}`, PATCH_CAN(f) || f.delegatedRelease ? 'fix' : 'key', PATCH_CAN(f) ? `${text} (beta mode: release it --by <your name>)` : text);
  }
  for (const n of f.needs || []) if (n.kind === 'gate' && /protected files/i.test(n.line)) add('protected', PATCH_CAN(f) ? 'fix' : 'key', `Owner-key step: ${n.line}`);
  // Owner decisions.
  for (const a of f.asks) {
    const ownerTopic = OWNER_TOPIC.test(`${a.question || ''} ${a.why || ''}`);
    add(`ask:${a.id}`, PATCH_CAN(f) && !ownerTopic ? 'fix' : 'decision', `Question ${a.id}${a.by ? ` from ${short(a.by, 30)}` : ''}: "${short(a.question, 160)}"${Array.isArray(a.options) && a.options.length ? ` (${cut(a.options.map(String), 4)}${a.default ? `; default ${a.default}` : ''})` : ''}: npm run ask -- answer ${a.id} "<answer>" --by <name>`);
  }
  for (const n of f.needs || []) {
    if (n.kind === 'spend') add('spend', 'decision', `Spend budget: ${n.line}`);
    else if (n.kind === 'policy') add('policy', 'decision', `Decision: ${n.line}`);
  }
  // Disasters.
  if (Number.isFinite(f.diskFreeGb) && s.diskGb > 0 && f.diskFreeGb < s.diskGb) add('disk-low', 'disaster', `Disk low: ${f.diskFreeGb} GB free (under ${s.diskGb} GB). npm run janitor frees old lane copies.`);
  const hour = f.events.filter((e) => (Date.parse(e.ts) || 0) > f.now - 3600000 && (e.type === 'supervisor.halted' || /^task\.train\.(died|dead|crashed)$/.test(e.type)));
  if (hour.length >= s.crashes) add('crashes', 'disaster', `Repeated crashes: ${hour.length} in the last hour (${cut([...new Set(hour.map((e) => e.type.replace(/^supervisor\.|^task\./, '')))], 4)}).`);
  const trainRunning = Boolean(f.train) || Boolean(f.trainLock && !f.trainLock.dead);
  // 2.85 (e): an engine train, an engine land or a rules check in progress is work too (the alert fired during one).
  const inProg = Array.isArray(f.inProgress) ? f.inProgress : [];
  const working = inProg.filter((x) => x.work);
  f.blockedNow = f.supRunning && f.workers.length === 0 && !trainRunning && !working.length && (f.blockers.length > 0 || f.stopFiles.length > 0);
  const still = inProg.filter((x) => !x.work).map((x) => x.text);
  if (f.blockedNow && Date.parse(state.blockedSince || '') && f.now - Date.parse(state.blockedSince) >= s.blockedMin * 60000) add('all-blocked', 'disaster', `Everything is blocked for ${mins(f.now - Date.parse(state.blockedSince))}: no agent, no train and no land or rules check running${still.length ? ` (running, not landing work: ${cut(still, 3)})` : ' (nothing else running)'}; ${short(f.blockers.map((b) => (b.ids ? `${b.text}: ${cut(b.ids, 3)}` : b.text)).join('; ') || f.stopFiles.map((x) => x.text).join('; '), 200)}.`);
  return out;
}

// ---- text ---
/** The fixed-format status post (no mentions). */
export function statusText(f, { alerts = [] } = {}) {
  const L = [];
  L.push(`Studio status ${hhmm(f.now)} (run since ${hhmm(f.t0)}, ${mins(f.now - f.t0)}${f.supRunning ? '' : '; no supervisor running'})`);
  L.push(f.workers.length ? `Agents (${f.workers.length}): ${cut(f.workers.map((w) => `${w.agent}${w.task ? ` ${w.task}` : ''}`), 8)}` : 'Agents: none running');
  L.push(`Landed since ${hhmm(f.t0)}: ${f.landed.length} (${f.perHour}/h)${f.landed[0] ? `: ${cut(f.landed, 8)}` : ''}${f.landedAge||''}`);
  const qn = f.queue.length; const hn = f.held.length;
  const queue = qn ? `; ${qn} lane${qn === 1 ? '' : 's'} queued${hn ? ` (${hn} held)` : ''}` : '';
  if (f.train) L.push(`Train ${f.train.train}${f.train.lanes ? ` (${f.train.lanes} lanes)` : ''}: ${short(String(f.train.text || f.train.step || '').split(';')[0], 80)}${f.train.since ? `, since ${hhmm(Date.parse(f.train.since))}` : ''}${f.train.eta?.text ? `; ${String(f.train.eta.text).replace(/\s*\(.*\)$/, '')}` : ''}${queue}`);
  else if (f.trainLock?.dead) L.push(`Train ${f.trainLock.id || '?'}: dead (its process is gone)${queue}`);
  else L.push(`Train: idle${queue}${f.lastTrain ? `; last ${f.lastTrain.id} ${f.lastTrain.died ? 'died' : 'ended'} ${hhmm(f.lastTrain.at)}${f.lastTrain.ms ? ` after ${mins(f.lastTrain.ms)}` : ''}${f.lastTrain.msg ? `: ${f.lastTrain.msg}` : ''}` : ''}`);
  // 2.90: an engine train that runs or has branches queued, beside the web train (its name from studio/game.json).
  const eng = (f.engines || []).filter((e) => e.running || e.queued || e.batch).map((e) => `${e.label} train: ${e.running ? 'running' : 'not running'}${e.batch ? `, ${e.batch} branch${e.batch === 1 ? '' : 'es'}` : ''}${e.queued ? `, ${e.queued} queued` : ''}`);
  if (eng.length) L[L.length - 1] += `; ${eng.join('; ')}`; for (const l of f.ladders || []) L.push(short(l, 300));
  if (f.culpritVerdict) L.push(f.culpritVerdict); if (f.restartReuse) L.push(f.restartReuse);
  L.push(f.rigLine ? f.rigLine.replace(/^Machine:/, 'Rig:') : 'Rig: no recent machine scan');
  if (f.api) L.push(`API: $${f.api.usd.toFixed(2)} since ${hhmm(f.t0)} (${f.api.sessions} session${f.api.sessions === 1 ? '' : 's'}${f.api.unpriced ? `; ${f.api.unpriced} unpriced` : ''})`);
  if (f.line && (f.line.text || Number.isFinite(f.line.target))) {
    // 2.90: idle builders with the ready work queued for an engine train say so.
    const w = engineWait(f);
    const idle = w && Number.isFinite(f.line.target) && f.line.running < f.line.target && !(f.line.fresh && f.line.ready > 0);
    const why = idle ? `${f.line.text ? '; ' : ': '}${w.n} task${w.n === 1 ? ' waits' : 's wait'} on the ${w.label} train` : '';
    L.push(`Line Producer: ${f.line.text || `${f.line.running ?? '?'} of ${f.line.target} builders busy`}${why}${f.line.fresh ? '' : ' (stale)'}`);
  }
  for (const l of f.heldLines || []) L.push(short(l, 300));
  const bl = f.blockers.map((b) => (b.ids ? `${b.text}: ${cut(b.ids, 4)}` : b.text));
  for (const b of f.line?.blocked || []) bl.push(b);
  L.push(bl.length ? `Blocked: ${short(bl.join('; '), 400)}` : 'Blocked: nothing');
  const needs = f.needs || [];
  L.push(needs.length ? `Waiting on yes (${needs.length}): ${short(needs.slice(0, 3).map((n) => short(n.line, 110)).join('; '), 400)}${needs.length > 3 ? ` +${needs.length - 3} more` : ''}` : 'Waiting on yes: nothing');
  L.push(f.beta?.on ? `Beta mode: on (set by ${short(f.beta.doc?.by || '?', 30)}${Number.isFinite(Date.parse(f.beta.doc?.at || '')) ? ` at ${hhmm(Date.parse(f.beta.doc.at))}` : ''}; owner gates off, every use logged)` : 'Beta mode: off');
  if (alerts.length) L.push(`Open alerts (${alerts.length}): ${cut(alerts.map((a) => a.key), 6)}`);
  return quiet(L.join('\n'));
}

/** The notices of the past day in .studio/comm/notices.jsonl (harness/comm-notice.mjs) that `sent` (keys) doesn't hold: 20 at most. */
export function pendingNotices(root = REPO_ROOT, sent = [], now = Date.now()) {
  let lines = [];
  try { lines = fs.readFileSync(path.join(root, '.studio', 'comm', 'notices.jsonl'), 'utf8').split('\n').filter(Boolean); } catch { return []; }
  const had = new Set(sent);
  const out = [];
  for (const l of lines.slice(-200)) { try { const n = JSON.parse(l); if (n?.key && n.text && !had.has(n.key) && now - (Date.parse(n.at) || 0) < 86400000 && !out.some((x) => x.key === n.key)) out.push(n); } catch {} }
  return out.slice(-20);
}

if (isMain(import.meta.url)) {
  const f = await commFacts({});
  console.log(statusText(f, { alerts: alertsNow(f) }));
}
