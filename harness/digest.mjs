#!/usr/bin/env node
/**
 * harness/digest.mjs — one daily digest of what still needs a person, instead of approval pings (no model, no tokens).
 *   npm run digest [-- --print] [--date YYYY-MM-DD]   write studio/digest/<date>.md now (--print: also show it)
 * The watchdog writes it once a day, on its first pass at or after STUDIO_DIGEST_HOUR (9) local time
 * (STUDIO_DIGEST=off: never automatically), in under 200 words: safety-gate and protected-file changes waiting; Bible
 * and phase decisions (npm run ask); spend over a weekly target (npm run budget); stops; fuzz findings; Unity Play
 * Mode flakes; the latest build and clip; paused roles and the latest upgrade's verdict; assets awaiting review
 * (harness/asset-review.mjs); autonomous decisions (harness/decisions.mjs); research tasks; workarounds
 * (harness/workaround.mjs); the top 5 blocked commands as allowlist candidates (harness/denials.mjs; never added to
 * any settings file); the autonomy scorecard and self-triage fixes. Nothing needing a person: one line says so. One
 * digest.written event. Every source is read-only and optional.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, STUDIO_STATE_DIR, emitEvent, readRecentEvents } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { costDigestLines } from './session-cost.mjs';
import { isOff, localDate, median, wordCount as words, sessionSchemaOn, failureClassOn, switchOf, earlyRedOn, devSpeedOn } from './helpers.mjs';

export const DIGEST_DIR_REL = 'studio/digest';
export const MAX_WORDS = 200;
const DAY = 86400000;
/** 3.40 (k) STUDIO_INTERVENTIONS: the digest's interventions line; on unless the variable says off. */
export const interventionsOn = switchOf('STUDIO_INTERVENTIONS');
export { localDate };
export const digestFile = (date, root = REPO_ROOT) => path.join(root, DIGEST_DIR_REL, `${date}.md`);

/** 2.90: close the open asks (both kinds) whose task is done, before they are counted. Never throws. */
async function closeAsksOfDoneTasks(now) {
  try {
    const { parseNextQueue } = await import('./task.mjs');
    const done = new Set(parseNextQueue().done.map((t) => t.id));
    (await import('./ask-post.mjs')).closeStaleAsks({ done: (t) => done.has(t), now });
  } catch { /* counted as they are */ }
}

/** One warning line while the required holdout gate has no held-out cases (it is not run at the train), else ''. */
async function holdoutLine(root) {
  const g = (readJson(path.join(root, 'studio', 'gates.json'))?.gates || []).find((x) => x.id === 'holdout');
  if (!g || g.required === false) return '';
  const { loadCases } = await import('./holdout.mjs');
  return loadCases((await import('./holdout-dir.mjs')).holdoutDir(root)).length ? '' : 'Warning: the required holdout gate has no held-out cases, so it is not run at the train (docs/HOLDOUT.md).';
}

/** What needs a person now: [{ kind, line }]. Each source is optional. */
export async function needsPerson({ now = Date.now(), root = REPO_ROOT, events = null } = {}) {
  const out = [];
  const ev = events || readRecentEvents(20000);
  const tryAdd = async (fn) => { try { await fn(); } catch { /* a source that can't be read is skipped */ } };
  // Safety gates: lanes held for a person's release (the train queue, in the main checkout).
  await tryAdd(async () => {
    let qroot = root;
    try { qroot = (await import('./worktree.mjs')).mainRoot(); } catch {}
    const q = readJson(path.join(qroot, '.studio', 'train', 'queue.json'));
    for (const e of Array.isArray(q) ? q : []) {
      if (!e?.held || (e.released && e.released.head === e.head)) continue;
      out.push({ kind: 'gate', line: `${e.task} waits for your release (tier ${e.held.tier || 'C'}: ${String(e.held.why || '').slice(0, 80)}): npm run task -- train release ${e.task} --by <you>` });
    }
  });
  await tryAdd(async () => {
    const { checkProtected } = await import('./approve.mjs');
    const p = checkProtected();
    if (p.enforced && !p.ok) out.push({ kind: 'gate', line: `protected files changed on main without your approval: ${p.changes.slice(0, 3).map((c) => c.path).join(', ')}${p.changes.length > 3 ? ' …' : ''} (npm run approve -- protected)` });
  });
  // Bible and phase decisions.
  await tryAdd(async () => {
    const b = await import('./bible.mjs');
    if (b.hasBible() && !b.readBible().signed) out.push({ kind: 'bible', line: 'the Game Bible is waiting for your signature (npm run bible)' });
  });
  await tryAdd(async () => {
    const { waitingAsks, askOwnerTopic } = await import('./ask.mjs');
    // 2.85: the owner's own asks (harness/owner-acts.mjs: no stand-in and no timer answers them) are listed apart.
    // 2.90: only asks that still wait for a person: one whose default time has passed is applied by the watcher.
    await closeAsksOfDoneTasks(now);
    const all = waitingAsks(now);
    const owners = all.filter((a) => askOwnerTopic(a));
    const open = all.filter((a) => !askOwnerTopic(a));
    if (owners.length) out.push({ kind: 'bible', line: `${owners.length} ask${owners.length === 1 ? '' : 's'} waiting for the owner (only you answer these: ${[...new Set(owners.map((a) => askOwnerTopic(a).act))].join(', ')}): ${owners.slice(0, 6).map((a) => a.id).join(', ')}${owners.length > 6 ? ' …' : ''} (npm run ask -- list --open)` });
    if (open.length) out.push({ kind: 'bible', line: `${open.length} open question${open.length === 1 ? '' : 's'} for you${open[0]?.question ? `, first: "${String(open[0].question).slice(0, 80)}"` : ''} (npm run ask)` });
  });
  // 2.79 (c): the harness's own asks still open (harness/ask-post.mjs): posted once, then listed here once a day instead of
  // posted again, with how often each came back.
  await tryAdd(async () => {
    const ap = await import('./ask-post.mjs');
    await closeAsksOfDoneTasks(now);
    const open = ap.openPostedAsks();
    if (open.length) out.push({ kind: 'ask', line: `${open.length} open ask${open.length === 1 ? '' : 's'} from the harness (each posted once; repeats are counted here): ${open.slice(0, 3).map((x) => `${String(x.msg).slice(0, 90)}${x.repeats ? ` (again ${x.repeats}x)` : ''}`).join('; ')}${open.length > 3 ? ' …' : ''}` });
  });
  // Money: a tool over its weekly target.
  await tryAdd(async () => {
    const { budgetStatus } = await import('./budget.mjs');
    const over = budgetStatus(now).filter((t) => t.verdict === 'over');
    if (over.length) out.push({ kind: 'spend', line: `spend over budget: ${over.map((t) => `${t.tool} ${Math.round(t.pct * 100)}% of its week (target ${Math.round(t.targetPct * 100)}%)`).join(', ')} (npm run budget)` });
  });
  // Stops self-triage didn't (or may not) fix.
  await tryAdd(async () => {
    const { readStatus } = await import('./supervisor.mjs');
    const s = readStatus();
    const pending = fs.existsSync(path.join(STUDIO_STATE_DIR, 'supervisor-resume'));
    if (s?.status === 'running' && s.halted && !pending) out.push({ kind: 'halt', line: `the supervisor is halted: ${String(s.halted.why || 'no reason recorded').slice(0, 120)} (npm run studio:resume -- --by <you>)` });
  });
  // 2.86: a long-running process still on old harness code (a supervisor whose self-restart is off, a watcher loop).
  await tryAdd(async () => { for (const l of await (await import('./health.mjs')).oldCodeLines()) out.push({ kind: 'code', line: `old harness code: ${l}` }); });
  // 2.68.0: roles the crew watchdog paused (harness/crew-watch.mjs): new work or a landing clears it, else a person.
  await tryAdd(async () => {
    const { pausedLines } = await import('./crew-watch.mjs');
    for (const p of pausedLines()) out.push({ kind: 'crew', line: `crew: ${p.line}` });
  });
  // 2.70.0 (v): assets whose previews passed the checks and wait for a look, oldest first (harness/asset-review.mjs).
  await tryAdd(async () => {
    const line = (await import('./asset-review.mjs')).pendingReviewsLine(root);
    if (line) out.push({ kind: 'review', line });
  });
  // 2.71.0 (x): autonomous decisions past the policy's reviewWithinH (harness/decisions.mjs); work never waited for them.
  await tryAdd(async () => { out.push(...await (await import('./decisions-log.mjs')).overdueNeeds({ now })); });
  await tryAdd(async () => {
    const pol = await import('./policy-rules.mjs');
    const p = readJson(path.join((await import('./worktree.mjs')).mainRoot(), pol.PROPOSAL_REL));
    if (p?.autonomous?.agent) out.push({ kind: 'policy', line: `${p.by} proposes autonomous mode for ${p.autonomous.agent} (${(p.autonomous.actions || []).join(', ')}): npm run policy -- confirm --by <you> (or decline)` });
  });
  out.push(...fuzzSuggestions(ev, now));
  const declined = ev.filter((e) => e.type === 'selftriage.declined' && (Date.parse(e.ts) || 0) >= now - DAY);
  for (const e of declined.slice(-3)) { const why = String(e.meta?.why || e.msg || ''); out.push({ kind: 'halt', line: `self-triage left for you (${e.meta?.fix || 'a fix'}, ${e.meta?.cause || 'a cause'}): ${why.length > 110 ? `${why.slice(0, 109)}…` : why}` }); }
  return out;
}

/**
 * 2.66.0 (npm run fuzz): fuzz findings of the last 24 h. Suggested ones (the shadow week) need a person to file or
 * ignore them: [{ kind: 'fuzz', line }]. Filed ones are only counted (fuzzFiledLine).
 */
function fuzzSuggestions(ev, now = Date.now()) {
  const recent = ev.filter((e) => e.type === 'fuzz.finding' && e.meta?.mode === 'suggest' && (Date.parse(e.ts) || 0) >= now - DAY);
  if (!recent.length) return [];
  const ids = [...new Set(recent.map((e) => e.meta?.id).filter(Boolean))];
  const until = recent.map((e) => e.meta?.until).filter(Boolean).pop();
  return [{ kind: 'fuzz', line: `fuzz found ${ids.length} new bug${ids.length === 1 ? '' : 's'} (${ids.slice(0, 3).join(', ')}${ids.length > 3 ? ' …' : ''}), suggested, not filed${until ? ` until ${String(until).slice(0, 10)}` : ''}: .studio/fuzz/suggestions.md (npm run fuzz -- file <id> --by <you>, or ignore it with a why in studio/fuzz.ignore.json)` }];
}
export function fuzzFiledLine(ev, now = Date.now()) {
  const filed = ev.filter((e) => e.type === 'fuzz.finding' && e.meta?.mode === 'file' && (Date.parse(e.ts) || 0) >= now - DAY);
  return filed.length ? `Fuzz filed ${filed.length} bug task${filed.length === 1 ? '' : 's'} in 24 h: ${filed.map((e) => e.meta?.task).filter(Boolean).slice(0, 4).join(', ')}.` : '';
}

/** 2.67.1 (k): Unity Play Mode tests that failed once and passed on retry in the last 24 h (harness/unity.mjs gate). */
export function unityFlakeLine(ev, now = Date.now()) {
  const fl = ev.filter((e) => e.type === 'unity.flake' && (Date.parse(e.ts) || 0) >= now - DAY);
  if (!fl.length) return '';
  const tests = [...new Set(fl.flatMap((e) => e.meta?.tests || []))];
  return `Unity Play Mode flaked ${fl.length} time${fl.length === 1 ? '' : 's'} in 24 h (failed, then passed on retry; counted green): ${tests.slice(0, 3).join(', ') || '?'}${tests.length > 3 ? ' …' : ''} (.studio/unity-flakes.jsonl).`;
}

/** 3.40 (n): "$ per finished task, 7 days" and the median first-call tokens by role, from session ends; [] with no data. */
export function sessionCostLines(ev, now = Date.now()) {
  const win = ev.filter((e) => (Date.parse(e.ts) || 0) >= now - 7 * DAY);
  const ends = win.filter((e) => e.type === 'agent.session.end');
  const done = new Set(win.filter((e) => e.type === 'task.done' && e.task).map((e) => e.task));
  const costs = ends.map((e) => e.meta?.costUsd).filter((c) => typeof c === 'number' && Number.isFinite(c));
  const byRole = {};
  for (const e of ends) if (Number.isFinite(e.meta?.firstCall?.total)) (byRole[e.meta.role || 'unknown'] ||= []).push(e.meta.firstCall.total);
  const roles = Object.entries(byRole).map(([r, xs]) => `${r} ${Math.round(median(xs))}`);
  const d0 = new Date(now);
  d0.setHours(0, 0, 0, 0);
  const d1 = new Date(d0);
  d1.setDate(d1.getDate() + 1);
  const day = costPerLandedPoint({ events: ev, sizeOf: sizeMapOf(ev), dayStart: d0.getTime(), dayEnd: d1.getTime() });
  const perPointLine = day.perPoint === null
    ? '$ per landed point: MISSING TELEMETRY (no sized task finished today)'
    : `$ per landed point, today: $${day.perPoint.toFixed(2)} ($${day.usd.toFixed(2)} over ${day.points} point`
      + `${day.points === 1 ? '' : 's'})`;
  const perTask = costs.length && done.size
    ? [`$ per finished task, 7 days: $${(costs.reduce((a, b) => a + b, 0) / done.size).toFixed(2)} (${done.size} done)`] : [];
  // no session cost today: no line (nothing to divide)
  return [...perTask, ...(roles.length ? [`start-up tokens (first call), median by role: ${roles.join(', ')}`] : []),
    ...(day.usd > 0 ? [perPointLine] : [])];
}

/** A task's size points from its task.added meta.size (as harness/focus.mjs reads it): sizeOf(id) -> number | null. */
export function sizeMapOf(events = []) {
  const m = new Map();
  for (const e of events) if (e.type === 'task.added' && e.task && Number(e.meta?.size) > 0) m.set(e.task, Number(e.meta.size));
  return (t) => m.get(t) ?? null;
}

/**
 * $ per landed point over [dayStart, dayEnd): the session costs (agent.session.end meta.costUsd) divided by the summed size
 * points of the distinct tasks with a task.done in the day and a known size. { usd, points, perPoint } (perPoint null at 0 points).
 */
export function costPerLandedPoint({ events = [], sizeOf = () => null, dayStart, dayEnd }) {
  const inDay = (e) => { const t = Date.parse(e.ts) || 0; return t >= dayStart && t < dayEnd; };
  const usd = events.filter((e) => e.type === 'agent.session.end' && inDay(e)).map((e) => e.meta?.costUsd)
    .filter((c) => typeof c === 'number' && Number.isFinite(c)).reduce((a, b) => a + b, 0);
  const done = [...new Set(events.filter((e) => e.type === 'task.done' && e.task && inDay(e)).map((e) => e.task))];
  const points = done.reduce((a, t) => { const s = Number(sizeOf(t)); return Number.isFinite(s) && s > 0 ? a + s : a; }, 0);
  return { usd, points, perPoint: points ? usd / points : null };
}

/** The digest's text (markdown) and its parts. */
export async function buildDigest({ now = Date.now(), root = REPO_ROOT, events = null, date = null, env = process.env } = {}) {
  const ev = events || readRecentEvents(20000);
  const need = await needsPerson({ now, root, events: ev });
  let line = '';
  try { line = (await (await import('./autonomy.mjs')).autonomyReport({ now, events: ev, withAttempts: false })).line; } catch { line = ''; }
  const fixes = ev.filter((e) => /^selftriage\./.test(e.type || '') && e.type !== 'selftriage.declined' && (Date.parse(e.ts) || 0) >= now - DAY);
  const byFix = {};
  for (const e of fixes) { const k = e.type.slice('selftriage.'.length); byFix[k] = (byFix[k] || 0) + 1; }
  const d = date || localDate(now);
  const head = `# Studio digest ${d}`;
  const tri = fixes.length ? `Self-triage fixed ${fixes.length} routine stop${fixes.length === 1 ? '' : 's'} in 24 h: ${Object.entries(byFix).map(([k, v]) => `${k} ${v}`).join(', ')}.` : 'Self-triage: nothing to fix in 24 h.';
  const fuzzLine = fuzzFiledLine(ev, now);
  const flakeLine = unityFlakeLine(ev, now); // 2.67.1 (k)
  let canaryLine = ''; // 2.72.0 (b): the newest must-fail canary run (harness/canaries.mjs): silently green checks
  try { canaryLine = (await import('./canaries.mjs')).canaryDigestLine(ev, now); } catch { canaryLine = ''; }
  let holdLine = ''; // 3.4.0: a required holdout gate with no cases tests nothing at the train (harness/holdout.mjs)
  try { holdLine = await holdoutLine(root); } catch { holdLine = ''; }
  let diskLine = ''; // 2.68.0 (m): the studio's disk under STUDIO_DISK_MIN_FREE_GB in the last 24 h
  try { diskLine = (await import('./machine.mjs')).diskDigestLine(ev, now); } catch { diskLine = ''; }
  // 2.68.0: the latest harness upgrade's verdict, once enough data exists on both sides (harness/impact.mjs).
  let lanesLine = ''; // 2.70.0 (w): stale lane copies the janitor proposed (harness/lane-disk.mjs), never deleted here
  try { const l = (await import('./lane-disk.mjs')).staleLanesLine({ root, now }); lanesLine = l ? `${l[0].toUpperCase()}${l.slice(1)}.` : ''; } catch { lanesLine = ''; }
  let impactLine = '';
  try { impactLine = (await import('./impact.mjs')).impactDigestLine({ events: ev, now, root }); } catch { impactLine = ''; }
  // 2.67.0: owner actions an outside agent ran under the owner's standing delegation (harness/delegation.mjs).
  let delegLine = '';
  try { delegLine = (await import('./delegation.mjs')).delegationDigestLine({ events: ev, now }); } catch { delegLine = ''; }
  // 2.77.0 (f, P1.1): beta mode: whether it was on, who switched it, and each use (harness/beta-mode.mjs). Not counted
  // in MAX_WORDS: it is the owner's after-the-fact review list, capped by its own line count.
  let betaLines = [];
  try { betaLines = await (await import('./beta-mode.mjs')).betaDigestLines({ events: ev, now, root }); } catch { betaLines = []; }
  // 2.71.0 (x): autonomous mode: decisions per day, approved vs reverted, the review list, time saved (harness/decisions.mjs).
  let autoLine = '';
  try { autoLine = await (await import('./decisions-log.mjs')).autonomyDigestLine({ events: ev, now }); } catch { autoLine = ''; }
  let auditLine = ''; // 2.73.0 (e): audit items picked, waiting, passed and failed (harness/audit.mjs)
  try { auditLine = await (await import('./audit.mjs')).auditDigestLine({ events: ev, now }); } catch { auditLine = ''; }
  // 2.66.0 (c): the top blocked commands (harness/denials.mjs) as allowlist candidates; a person decides, nothing is added.
  let cands = [];
  try { cands = (await import('./denials.mjs')).allowlistCandidates({ n: 5, now }); } catch { cands = []; }
  let candLine = cands.length ? `Allowlist candidates (blocked commands, 7 days; suggestions only, never added to any settings or permission file automatically): ${cands.map((c) => `\`${c.key.length > 48 ? `${c.key.slice(0, 47)}…` : c.key}\` ${c.n}`).join(', ')} (npm run denials).` : '';
  let quarLine = ''; // 2.69.0 (r): tests the flake triager quarantined (harness/flakes.mjs), with their evidence
  try { quarLine = (await import('./flakes.mjs')).quarantineDigestLine(ev, { now, root }); } catch { quarLine = ''; }
  let researchLine = ''; // 2.71.0 (y): research tasks finished in the last 24 h, with their write-ups (harness/research.mjs)
  try { researchLine = (await import('./research.mjs')).researchDigestLine(ev, { now, root }); } catch { researchLine = ''; }
  let buildLine = ''; // 2.70.0 (t): the latest playable build and clip after a landing in the last 24 h
  try { const l = (await import('./landing-build.mjs')).landingLine(ev, { since: now - DAY }); buildLine = l ? `${l} (npm run play).` : ''; } catch { buildLine = ''; }
  // 2.71.0 (z): workarounds per day, the top signatures, the trend after the latest upgrade and the open harness tasks
  // (harness/workaround.mjs; the harness maintainer's queue, never a game task).
  let workMod = null; let workPts = []; let workLine = '';
  try { workMod = await import('./workaround.mjs'); workPts = await workMod.upgradesSeen({ events: ev, now, root }); workLine = workMod.workaroundDigestLine({ events: ev, now, points: workPts }); } catch { workLine = ''; }
  // 2.96 (d): what the rules tests cost (harness/rules-times.mjs): at most 2 lines, the long form is a command.
  let costLines = [];
  try { let mroot = root; try { mroot = (await import('./worktree.mjs')).mainRoot(); } catch {} costLines = await (await import('./rules-times.mjs')).costDigestLines(mroot, { now, events: ev }); } catch { costLines = []; }
  let gapLine = ''; // 2.96 (d): Play Mode ran in full for paths no play.focus.map entry takes (harness/play-gaps.mjs)
  try { let mroot = root; try { mroot = (await import('./worktree.mjs')).mainRoot(); } catch {} gapLine = (await import('./play-gaps.mjs')).gapsDigestLine(mroot, { now }); } catch { gapLine = ''; }
  let beatLine = ''; // 3.00: a watched agent that is silent (harness/heartbeat.mjs status), one line, only when there is one
  try { const q = (await import('./heartbeat.mjs')).status({ now, root, events: ev }).filter((r) => /silent for more than/.test(r.text)); beatLine = q.length ? `Silent: ${q.map((r) => r.text).join('; ')}.` : ''; } catch { beatLine = ''; }
  let weakLine = ''; // 3.40 (h): lanes with weakened tests in the engine repo (harness/engine-weakening.mjs)
  try { weakLine = (await import('./engine-weakening.mjs')).weakeningDigestLine(ev, now); } catch { weakLine = ''; }
  let shadowLine = ''; // 3.40 (s): the queue core in shadow beside the trains (harness/train-shadow.mjs)
  try { let mroot = root; try { mroot = (await import('./worktree.mjs')).mainRoot(); } catch {} shadowLine = (await import('./train-shadow.mjs')).shadowDigestLine(mroot, now); } catch { shadowLine = ''; }
  let looseLine = ''; // 3.40 (w): files no shard owns made every mapped shard run again (harness/engine-rules.mjs)
  try { looseLine = (await import('./engine-rules.mjs')).looseDigestLine(ev, now); } catch { looseLine = ''; }
  let doorLine = ''; // 3.40 (y): the queue door's own-tests verdicts (harness/queue-compile.mjs)
  try { doorLine = (await import('./queue-compile.mjs')).doorDigestLine(ev, now); } catch { doorLine = ''; }
  let sessLines = []; // 3.40 (n): STUDIO_SESSION_SCHEMA, STUDIO_INTERVENTIONS (default off)
  if (sessionSchemaOn()) { try { sessLines = [...sessionCostLines(ev, now), ...costDigestLines(ev, now)]; } catch { sessLines = []; } }
  if (failureClassOn(env)) { try { const l = (await import('./breaker.mjs')).failureDigestLine(ev, now); if (l) sessLines.push(l); } catch { /* a line, never a blocker */ } } // 3.40 (t2)
  if (earlyRedOn(env)) { try { const l = (await import('./land-watch.mjs')).earlyDigestLine(ev, now); if (l) sessLines.push(l); } catch { /* a line, never a blocker */ } } // 3.41 (a)
  if (devSpeedOn(env)) { try { let mroot = root; try { mroot = (await import('./worktree.mjs')).mainRoot(); } catch { /* root */ } const l = (await import('./land-watch.mjs')).speedDigestLine(ev, mroot, now); if (l) sessLines.push(l); } catch { /* a line, never a blocker */ } } sessLines.push(...(await (await import('./dormant-doctor.mjs')).dormantDigestLines({ root }))); // 3.42 (f)
  if (interventionsOn()) {
    try { const a = await import('./autonomy.mjs'); const l = a.interventionsLine(ev, { now, overseers: [(await import('./overseer.mjs')).readOverseer(root).agent].filter(Boolean), isPersonName: await a.personClassifier() }); if (l) sessLines.push(l); } catch { /* optional */ }
  }
  // 3.40 (p), STUDIO_DOOR_V2: a Play Mode probe that is off (revoked or not shown honoured), one line per engine and one warn a day.
  try { const ut = await import('./unity-train.mjs'); const ug = await import('./unity-gate.mjs'); const po = (await import('./engine-tracks.mjs')).engineNames(root).map((e) => ut.probeOff(root, e, { cfg: ug.unityConfig(root, e) || {}, now, warn: true })).filter(Boolean); if (po.length) doorLine = [doorLine, ...po].filter(Boolean).join('\n'); } catch { /* the status says it */ }
  const usageL = await (await import('./winddown.mjs')).usageLine({ now }); // 3.40 (u2): STUDIO_OPS_BASICS
  const compose = (items) => [head, ...(usageL ? ['', usageL] : []), '', items.length ? `Needs you (${need.length}):` : 'Nothing needs you today.', ...items.map((x) => `- ${x.line}`), '', ...(candLine ? [candLine] : []), line, tri, ...(fuzzLine ? [fuzzLine] : []), ...(flakeLine ? [flakeLine] : []), ...(canaryLine ? [canaryLine] : []), ...(holdLine ? [holdLine] : []), ...(quarLine ? [quarLine] : []), ...(diskLine ? [diskLine] : []), ...(buildLine ? [buildLine] : []), ...(lanesLine ? [lanesLine] : []), ...(impactLine ? [impactLine] : []), ...(researchLine ? [researchLine] : []), ...(workLine ? [workLine] : []), ...(delegLine ? [delegLine] : []), ...(autoLine ? [autoLine] : []), ...(auditLine ? [auditLine] : []), ...costLines, ...(gapLine ? [gapLine] : []), ...(beatLine ? [beatLine] : []), ...(weakLine ? [weakLine] : []), ...(shadowLine ? [shadowLine] : []), ...(looseLine ? [looseLine] : []), ...(doorLine ? [doorLine] : []), ...sessLines, ''].filter((x, i, a) => !(x === '' && a[i - 1] === '')).join('\n');
  // Under MAX_WORDS: drop list items from the end, then shorten the scorecard line.
  let items = [...need];
  let text = compose(items);
  if (words(text) >= MAX_WORDS && workLine && workMod) { workLine = workMod.workaroundDigestLine({ events: ev, now, points: workPts, brief: true }); text = compose(items); }
  if (words(text) >= MAX_WORDS && candLine) { candLine = `Allowlist candidates: ${cands.length} (npm run denials; never added automatically).`; text = compose(items); }
  if (words(text) >= MAX_WORDS && costLines.length > 1) { costLines = costLines.slice(0, 1); text = compose(items); }
  if (words(text) >= MAX_WORDS && (costLines.length || gapLine || beatLine || shadowLine || looseLine || doorLine || sessLines.length)) { costLines = []; sessLines = []; gapLine = ''; beatLine = ''; shadowLine = ''; looseLine = ''; doorLine = ''; text = compose(items); }
  while (words(text) >= MAX_WORDS && items.length > 1) { items = items.slice(0, -1); text = compose(items).replace(/Needs you \((\d+)\):/, `Needs you ($1; ${need.length - items.length} more: npm run digest -- --all):`); }
  if (words(text) >= MAX_WORDS) { line = line.split(' · ').slice(0, 3).join(' · '); text = compose(items); }
  const coreWords = words(text);
  if (betaLines.length) text = [text.replace(/\n+$/, ''), '', '## Beta mode', ...betaLines, ''].join('\n');
  return { text, need, fixes: byFix, line, candidates: cands, date: d, words: coreWords, beta: betaLines };
}

/** Write studio/digest/<date>.md and one digest.written event. */
export async function writeDigest({ now = Date.now(), root = REPO_ROOT, date = null } = {}) {
  const d = await buildDigest({ now, root, date });
  const file = digestFile(d.date, root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, d.text);
  const rel = path.relative(root, file).replace(/\\/g, '/');
  emitEvent({ type: 'digest.written', agent: 'digest', to: 'human', status: d.need.length ? 'warn' : 'ok', msg: `Daily digest ${d.date}: ${d.need.length ? `${d.need.length} thing${d.need.length === 1 ? '' : 's'} need${d.need.length === 1 ? 's' : ''} you` : 'nothing needs you'} (${rel})`, meta: { file: rel, needs: d.need.length, kinds: [...new Set(d.need.map((x) => x.kind))], selfTriage: d.fixes, words: d.words } });
  return { ...d, file: rel };
}

/** The watchdog's daily run: at or after STUDIO_DIGEST_HOUR (9) local, once per local date. Returns the digest or null. */
export async function digestIfDue({ now = Date.now(), env = process.env, root = REPO_ROOT } = {}) {
  if (isOff(env.STUDIO_DIGEST)) return null;
  const hour = Math.min(23, Math.max(0, Number.isFinite(Number(env.STUDIO_DIGEST_HOUR)) && env.STUDIO_DIGEST_HOUR !== '' && env.STUDIO_DIGEST_HOUR !== undefined ? Number(env.STUDIO_DIGEST_HOUR) : 9));
  if (new Date(now).getHours() < hour) return null;
  if (fs.existsSync(digestFile(localDate(now), root))) return null;
  return writeDigest({ now, root });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const date = argv.includes('--date') ? argv[argv.indexOf('--date') + 1] : null;
  if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('Usage: npm run digest [-- --print] [--date YYYY-MM-DD]'); process.exit(2); }
  if (argv.includes('--all')) {
    const need = await needsPerson();
    console.log(need.length ? need.map((x) => `- ${x.line}`).join('\n') : 'Nothing needs you.');
    process.exit(0);
  }
  const d = await writeDigest({ date });
  console.log(argv.includes('--print') ? d.text : `Wrote ${d.file} (${d.words} words): ${d.need.length ? `${d.need.length} thing(s) need you` : 'nothing needs you'}.`);
}
