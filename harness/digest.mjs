#!/usr/bin/env node
/**
 * harness/digest.mjs — `npm run status`: what the studio is doing, what waits for a person, what it cost. The studio's loop also
 * sends it once a day, and every event addressed to a person as it comes, to STUDIO_REPORT_WEBHOOK when that is set (a Discord or
 * Slack incoming webhook), each thing once. Read from the studio's own files; no model.
 *   npm run status [-- --json]
 */
import path from 'node:path';
import { checkProtected } from './approve.mjs';
import { pendingReviewsLine } from './asset-review.mjs';
import { waitingDesigns } from './art.mjs';
import { readBible } from './bible.mjs';
import { parseNextQueue, readStop } from './board.mjs';
import { drainLine, runningLoop } from './busy.mjs';
import { readRecentEvents, STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { activeGame } from './game.mjs';
import { cut, hhmm, sha1Hex } from './helpers.mjs';
import { isMain } from './is-main.mjs';
import { describeMode } from './mode.mjs';
import { dayLimits, spent } from './money.mjs';
import { listPending } from './pending-review.mjs';
import { scrub } from './secrets.mjs';
import { sessions } from './session.mjs';
import { readHolds } from './task-hold.mjs';
import { readQueue, trackOf } from './train-queue.mjs';
import { redTargets } from './train-red.mjs';
import { runningTrain, trainTracks } from './train.mjs';
import { mainRoot } from './main-root.mjs';
import { decisions, dueAt, readItems } from './overseer.mjs';

const DAY = 86400000;
/** What only a person moves on: [{ kind, line, task? }], each line with its command. */
export function needsPerson({ root = mainRoot() } = {}) {
  const out = [];
  const q = parseNextQueue();
  const open = new Map([...q.inProgress, ...q.backlog].map((t) => [t.id, t.title]));
  const b = readBible();
  if (b && !b.signed)
    out.push({ kind: 'bible', line: 'The Game Bible waits for your signature: npm run bible -- check, then sign --by <name>' });
  for (const track of trainTracks(root))
    for (const e of readQueue(root, track))
      if (e.held && !e.released)
        out.push({
          kind: 'release',
          task: e.task,
          line: `${e.task} (${cut(e.held.why, 100)}) lands when you release it: npm run task -- train release ${e.task} --by <name>`,
        });
  const halted = runningLoop(root)?.halted;
  if (halted)
    out.push({ kind: 'halted', line: `No agent starts: ${cut(halted, 200)} (mend it, then npm run studio -- resume --by <name>)` });
  for (const r of redTargets(root, trainTracks(root)))
    out.push({ kind: 'red', track: r.track, line: `${r.target} (${r.track}) is red by itself, so nothing lands: ${cut(r.why, 160)}` });
  for (const t of q.backlog.filter((x) => x.role === 'human' && !readHolds()[x.id]?.parked))
    out.push({
      kind: 'question',
      task: t.id,
      line: `${t.id} asks you: ${cut(t.title, 200)} (npm run task -- answer ${t.id} "…" --by <name>)`,
    });
  const p = checkProtected();
  if (p.enforced && !p.ok)
    out.push({
      kind: 'gate',
      line: `Protected files changed without your approval: ${p.changes
        .slice(0, 3)
        .map((c) => c.path)
        .join(', ')} (npm run approve)`,
    });
  for (const [id, h] of Object.entries(readHolds())) {
    if (!open.has(id)) continue;
    if (h.trainHold?.weakening && trackOf(root, id))
      out.push({
        kind: 'hold',
        task: id,
        line: `${id} changes a test or a check (${cut(h.trainHold.first, 90)}): npm run task -- train release|dequeue ${id} --by <name>`,
      });
    if (h.needsYes)
      out.push({
        kind: 'idea',
        task: id,
        line: `${id} "${cut(open.get(id), 80)}" is an agent's idea: npm run task -- yes ${id} --by <name>, or drop it`,
      });
    else if (h.parked && !h.parked.until)
      out.push({
        kind: 'parked',
        task: id,
        line: `${id} "${cut(open.get(id), 60)}" is parked: ${cut(h.parked.why, 160)} (npm run task -- unpark ${id} --by <name>)`,
      });
  }
  const designs = waitingDesigns();
  if (designs.length) out.push({ kind: 'design', line: `${designs.length} design(s) wait for your yes or no: npm run console` });
  const looks = pendingReviewsLine(root);
  if (looks) out.push({ kind: 'review', line: looks });
  for (const x of listPending())
    out.push({
      kind: 'forced',
      task: x.task,
      line: `${x.task} was closed past a check (${cut(x.missing, 80)}): npm run task -- pending ${x.task} --close|--reopen --by <name>`,
    });
  return out;
}

export function status({ root = mainRoot(), now = Date.now() } = {}) {
  const q = parseNextQueue();
  const events = readRecentEvents(50000);
  const done = events.filter((e) => e.type === 'task.done' && now - Date.parse(e.ts) < DAY);
  const loop = runningLoop(root);
  const stop = readStop();
  return {
    game: activeGame().name,
    pace: describeMode(),
    loop: loop ? { pid: loop.pid, why: loop.why || [], until: loop.until || null } : null,
    stopped: stop ? stop.by : '',
    drain: drainLine(),
    agents: sessions()
      .filter((s) => s.running)
      .map((s) => ({ name: s.agent, role: s.role, task: s.task || null, since: s.startedAt })),
    trains: trainTracks(root).map((t) => ({
      track: t,
      running: Boolean(runningTrain(root, t)),
      waiting: readQueue(root, t).map((e) => e.task),
    })),
    board: { inProgress: q.inProgress.length, waiting: q.backlog.length, done: q.done.length },
    today: { done: done.map((e) => e.task), ...spent({ events }), limit: dayLimits() },
    needs: needsPerson({ root }),
    waits: readItems(root),
    decided: decisions(events, now),
  };
}
const untilOf = (s, n) => {
  const at = dueAt(Object.values(s.waits).find((x) => x.line === n.line));
  return at && s.loop ? `; the overseer decides after ${hhmm(at)}` : '';
};
export function statusText(s) {
  const usd = (x) => `$${x.toFixed(2)}`;
  return [
    `${s.game || 'No game yet (npm run new-game)'}. ${s.pace}`,
    s.stopped
      ? `Stopped by ${s.stopped}: npm run studio -- resume --by <name>`
      : s.loop
        ? `The studio works by itself${s.loop.until ? ` until ${hhmm(s.loop.until)}` : ''}.${s.loop.why.length ? ` ${s.loop.why.slice(-2).join('; ')}` : ''}`
        : 'The studio does not work by itself now: npm run studio -- start',
    s.drain,
    `Agents: ${s.agents.map((a) => `${a.name}${a.task ? ` (${a.task})` : ''}`).join(', ') || 'none'}`,
    `Board: ${s.board.inProgress} in progress, ${s.board.waiting} waiting, ${s.board.done} done; in the last 24 hours: ${s.today.done.join(', ') || 'none'}`,
    ...s.trains
      .filter((t) => t.running || t.waiting.length)
      .map(
        (t) => `${t.track} train: ${t.running ? 'landing now' : 'waiting'}${t.waiting.length ? `; in line: ${t.waiting.join(', ')}` : ''}`,
      ),
    `Spent today: ${usd(s.today.usd)}${s.today.limit.usd ? ` of ${usd(s.today.limit.usd)}` : ''}, ${(s.today.tokens / 1e6).toFixed(1)} million tokens`,
    s.needs.length ? `\nWaits for you:\n${s.needs.map((n) => `  - ${n.line}${untilOf(s, n)}`).join('\n')}` : '\nNothing waits for you.',
    s.decided.length
      ? `\nDecided without you in the last day (npm run studio -- overseer):\n${s.decided.map((l) => `  - ${l}`).join('\n')}`
      : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** Send a text to the owner's webhook, tagging nobody. false: none is set, or it did not take it. */
async function post(text, { fetchImpl = globalThis.fetch, env = process.env } = {}) {
  const url = String(env.STUDIO_REPORT_WEBHOOK || '').trim();
  if (!/^https:\/\//.test(url)) return false;
  const body = scrub(text).text.slice(0, 1900);
  try {
    return (
      await fetchImpl(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ content: body, text: body, allowed_mentions: { parse: [] } }),
      })
    ).ok;
  } catch {
    return false;
  }
}
const sentFile = path.join(STUDIO_STATE_DIR, 'alerts-sent.json');
/** Every event for a person since the last look, in one message; the same words at most once a day. How many went out. */
export async function postAlerts({ now = Date.now(), ...o } = {}) {
  const sent = readJson(sentFile, {});
  const since = Math.max(sent.at || now, now - DAY);
  const told = Object.fromEntries(Object.entries(sent.told || {}).filter(([, t]) => now - t < DAY));
  const fresh = readRecentEvents(5000).filter((e) => e.to === 'human' && Date.parse(e.ts) > since && !told[sha1Hex(e.msg || '', 12)]);
  const lines = [...new Set(fresh.map((e) => cut(e.msg, 300)))];
  if (
    lines.length &&
    !(await post(lines.slice(0, 8).join('\n') + (lines.length > 8 ? `\n… and ${lines.length - 8} more: npm run status` : ''), o))
  )
    return 0;
  for (const e of fresh) told[sha1Hex(e.msg || '', 12)] = now;
  writeJson(sentFile, { at: now, told });
  return lines.length;
}
export const postDigest = (o = {}) => post(statusText(status(o)), o);

if (isMain(import.meta.url)) {
  const s = status();
  console.log(process.argv.includes('--json') ? JSON.stringify(s, null, 2) : statusText(s));
}
