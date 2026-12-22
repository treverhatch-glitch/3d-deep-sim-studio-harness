#!/usr/bin/env node
/**
 * harness/heartbeat.mjs — notices when a named agent (the overseer) goes dark, and catches it up when it is back.
 * Set it in studio/game.json: "watch": { "heartbeats": [ { "name": "overseer", "staleMin": 20, "say": "what a person does" } ] }.
 * Nothing set: nothing is watched and nothing runs. A beat is the newest event of that agent (agent or meta.by) or
 * `npm run heartbeat -- beat --as <name>` (.studio/heartbeat/<name>.json); the later one counts.
 * The supervisor's timed pass (studio-passes.mjs) posts one notice when a beat is older than staleMin, and one when
 * it is back (events studio.heartbeat.stale / .back; the post goes out with the Communicator when a webhook is set).
 * 3.10: watch.heartbeats[].wake starts a studio command on events (harness/wake.mjs). A dispatcher's silence is judged
 * by its schedule (harness/dispatcher-watch.mjs silentNow): quiet between runs, an alert only when offline.
 * Commands: status | beat --as <name> [--note ".."] | catch-up --as <name> [--since <ISO>]. State: state.json beside the beats.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitEvent, readRecentEvents, boardRoot } from './event.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { queueNotice } from './comm-notice.mjs';
import { landings, landedMeasure } from './landings.mjs';
import { wakeOf, wakePass, wakeLine, dir as dirOf } from './wake.mjs';
import { silentNow, actedBy } from './dispatcher-watch.mjs';
import { activityAt } from './status-truth.mjs';
import { cut, hhmm, tsMs, flagValueOf, minutesOf as mins, fileSafe, opsBasicsOn } from './helpers.mjs';

const MIN = 60000;
const MAX_LINES = 40;
const fileOf = (root, name) => path.join(dirOf(root), `${fileSafe(name)}.json`);

/** The names the studio watches: [{ name, staleMin, say }]. [] when nothing is set. */
export function watched(root) {
  const list = readJson(path.join(root, 'studio', 'game.json'), {})?.watch?.heartbeats;
  return (Array.isArray(list) ? list : []).filter((w) => w && typeof w.name === 'string' && w.name.trim())
    .map((w) => ({ name: w.name.trim(), staleMin: Number(w.staleMin) > 0 ? Number(w.staleMin) : 20, say: String(w.say || '').trim(), wake: wakeOf(w.wake) }));
}

/** The latest beat of `name`: { at (ms), via: 'event' | 'beat', note } or null. */
export function lastBeat(name, { events = [], root }) {
  const me = name.toLowerCase();
  let at = 0;
  for (const e of events) {
    if (String(e.type || '').startsWith('studio.heartbeat') || e.meta?.onBehalf) continue;
    if (actedBy(e, me)) at = Math.max(at, tsMs(e));
  }
  at = activityAt({ root, name, boardEventAt: at });
  const b = readJson(fileOf(root, name), null);
  const bAt = Date.parse(b?.at) || 0;
  if (!at && !bAt) return null;
  return bAt >= at ? { at: bAt, via: 'beat', note: b?.note || '' } : { at, via: 'event', note: '' };
}

const stateFile = (root) => path.join(dirOf(root), 'state.json');
const saveState = (root, st) => { fs.mkdirSync(dirOf(root), { recursive: true }); writeAtomic(stateFile(root), `${JSON.stringify(st, null, 2)}\n`, { fsync: false }); };

/** STUDIO_OPS_BASICS: the log back to `sinceMs` by time (the last 5000 events are not enough in a busy log). */
function eventsSince(sinceMs) {
  for (let n = 5000; ; n *= 4) {
    const ev = readRecentEvents(n);
    if (ev.length < n || tsMs(ev[0]) <= sinceMs || n >= 320000) return ev;
  }
}

/**
 * STUDIO_OPS_BASICS: lanes wait for an engine train (.studio/train/<engine>-queue.json) and nothing landed for
 * 12 hours: one studio.landing_gap warn event a day (again once a landing has come and gone).
 */
function landingGap({ now, root, events, emit }) {
  const queued = [];
  try { for (const f of fs.readdirSync(path.join(root, '.studio', 'train')).filter((n) => /-queue\.json$/.test(n))) for (const q of readJson(path.join(root, '.studio', 'train', f), [])) if (q?.task) queued.push(q); } catch { /* no train */ }
  const hours = 12;
  const last = Math.max(0, ...landings(events, 'landed').map((l) => l.at).filter((at) => at <= now));
  const since = last || Math.min(...queued.map((q) => Date.parse(q.at) || now));
  if (!queued.length || now - since < hours * 3600000) return null;
  const file = path.join(dirOf(root), 'landing-gap.json');
  const mark = readJson(file, null);
  if (mark && mark.last === last && now - mark.at < 86400000) return null;
  fs.mkdirSync(dirOf(root), { recursive: true });
  writeAtomic(file, `${JSON.stringify({ at: now, last })}\n`, { fsync: false });
  const text = `Landing gap: ${queued.length} queued lane${queued.length === 1 ? '' : 's'} wait for an engine train and nothing has landed for ${mins(now - since)} min (${last ? `last landing ${new Date(last).toISOString().slice(0, 16)}Z` : 'no landing seen'}).`;
  emit({ type: 'studio.landing_gap', agent: 'heartbeat', to: 'producer', status: 'warn', msg: text, ts: new Date(now).toISOString(), meta: { queued: queued.length, lastLanding: last ? new Date(last).toISOString() : null, hours } });
  return text;
}

/**
 * One check of every watched name. Returns { ran, actions: [msg] }. deps (tests): { events, emit, notice }. Never throws.
 */
export function heartbeatPass({ now = Date.now(), root = boardRoot(), deps = {} } = {}) {
  const list = watched(root);
  const ops = opsBasicsOn();
  const actions = [];
  if (ops) { try { const g = landingGap({ now, root, events: deps.events || readRecentEvents(20000), emit: deps.emit || emitEvent }); if (g) actions.push(g); } catch { /* the notices below stand */ } }
  if (!list.length) return { ran: actions.length > 0, actions };
  try {
    const events = deps.events || (ops ? eventsSince(now - Math.max(...list.map((w) => w.staleMin)) * MIN) : readRecentEvents(5000));
    const emit = deps.emit || emitEvent;
    const notice = deps.notice || queueNotice;
    const st = readJson(stateFile(root), {}) || {};
    const staleNow = new Set();
    for (const w of list) {
      const s = st[w.name] || {};
      const beat = lastBeat(w.name, { events, root });
      const last = Math.max(beat?.at || 0, s.last || 0);
      if (!last) continue;
      s.last = last;
      const say = (type, status, text, meta) => { emit({ type, agent: 'heartbeat', to: 'producer', status, msg: text, ts: new Date(now).toISOString(), meta: { name: w.name, ...meta } }); try { notice({ key: `${type}:${w.name}:${s.open?.since || s.lastOutage?.since}`, kind: 'heartbeat', text, root }); } catch { /* the event stays */ } actions.push(text); };
      if (s.open && last > s.open.since) {
        const n = mins(last - s.open.since);
        s.lastOutage = { since: s.open.since, back: last };
        s.open = null;
        say('studio.heartbeat.back', 'ok', `${w.name} is back after ${n} min`, { minutes: n });
      } else if (!s.open && silentNow(root, w, last, now)) {
        s.open = { since: last, at: now };
        staleNow.add(w.name);
        const n = mins(now - last);
        say('studio.heartbeat.stale', 'warn', `${w.name} has been silent since ${hhmm(last)} (${n} min).${w.say ? ` ${w.say}` : ''}`, { minutes: n, since: new Date(last).toISOString() });
      }
      st[w.name] = s;
    }
    saveState(root, st);
    const wakers = list.filter((x) => x.wake);
    const all = wakers.length ? deps.events || readRecentEvents(20000) : [];
    for (const w of wakers) {
      const line = wakePass({ name: w.name, wake: w.wake, now, root, events: all, stale: staleNow.has(w.name), catchUp: (since) => catchUp({ since, now, root, events: all }), deps: { emit, ...deps.wake } });
      if (line) actions.push(line);
    }
  } catch (e) { actions.push(`heartbeat pass failed: ${e.message}`); }
  return { ran: true, actions };
}

const titlesOf = (root) => {
  const t = {};
  for (const f of ['NEXT.md', 'DONE.md']) {
    let text = '';
    try { text = fs.readFileSync(path.join(root, 'studio', f), 'utf8').replace(/\r\n/g, '\n'); } catch { continue; }
    for (const m of text.matchAll(/^- \[.\] \*\*(\S+)\*\*.*?—\s*(.+)$/gm)) t[m[1]] = cut(m[2], 70);
  }
  return t;
};

/** What happened since `since` (ms): at most 40 plain lines. */
export function catchUp({ since, now = Date.now(), root = boardRoot(), events = readRecentEvents(20000) } = {}) {
  const win = events.filter((e) => tsMs(e) >= since && tsMs(e) <= now + MIN);
  const titles = titlesOf(root);
  const L = [];
  const section = (head, items) => { if (!items.length) return; L.push(`${head}:`); for (const i of items.slice(0, 5)) L.push(`- ${cut(i, 150)}`); if (items.length > 5) L.push(`- and ${items.length - 5} more`); };
  const named = (id) => `${id}${titles[id] ? ` ${titles[id]}` : ''}`;
  const byTrain = new Map();
  for (const l of landings(win, landedMeasure(events), { since })) {
    const k = l.e.meta?.train ? `train ${l.e.meta.train}` : l.engine ? `${l.engine} train` : 'direct';
    byTrain.set(k, [...(byTrain.get(k) || []), named(l.task)]);
  }
  section('Landed', [...byTrain].map(([k, ids]) => `${k}: ${ids.join('; ')}`));
  const of = (re) => win.filter((e) => re.test(e.type));
  section('Handed back', of(/^task\.paused$/).map((e) => `${e.task || '?'} by ${e.agent}: ${String(e.msg || '').replace(/^Handed back \S+:\s*/, '')}`));
  section('Red', of(/^task\.train\.(red|red_main)$/).map((e) => String(e.msg || '')));
  section('Parked by the breaker', of(/^task\.breaker$/).map((e) => String(e.msg || '')));
  section('Trains that ended', of(/^task\.train\.(done|died|dead|crashed)$/).map((e) => `${hhmm(tsMs(e))} ${e.msg}`));
  const queued = [];
  try { for (const f of fs.readdirSync(path.join(root, '.studio', 'train')).filter((n) => /-queue\.json$/.test(n))) for (const q of readJson(path.join(root, '.studio', 'train', f), [])) if (q?.task) queued.push(q.task); } catch { /* no train */ }
  if (queued.length) L.push(`Queued for a train now: ${queued.slice(0, 12).join(', ')}${queued.length > 12 ? ` and ${queued.length - 12} more` : ''}`);
  section('Asks and alerts opened', of(/^(agent\.ask|alert\.sent)$/).map((e) => `${e.type === 'agent.ask' ? 'ask' : 'alert'}${e.task ? ` ${e.task}` : ''}: ${e.msg}`));
  const head = `Since ${hhmm(since)} (${mins(now - since)} min ago):`;
  if (!L.length) return `${head} nothing landed, nothing was handed back, no train ran.`;
  const body = L.length > MAX_LINES - 1 ? [...L.slice(0, MAX_LINES - 2), `... and ${L.length - (MAX_LINES - 2)} more lines (npm run events)`] : L;
  return [head, ...body].join('\n');
}

/** An explicit beat. Returns { at, away: text or '' } (away: the catch-up when the previous beat was older than staleMin). */
export function beat(name, { note = '', now = Date.now(), root = boardRoot(), events } = {}) {
  const w = watched(root).find((x) => x.name === name);
  const prev = lastBeat(name, { events: events || readRecentEvents(20000), root });
  fs.mkdirSync(dirOf(root), { recursive: true });
  writeAtomic(fileOf(root, name), `${JSON.stringify({ name, at: new Date(now).toISOString(), note: cut(note, 200) })}\n`, { fsync: false });
  const stale = (w?.staleMin || 20) * MIN;
  if (!prev || now - prev.at <= stale) return { at: now, away: '' };
  return { at: now, away: `You were away ${mins(now - prev.at)} min:\n${catchUp({ since: prev.at, now, root, events })}` };
}

/** Each watched name with its last beat: [{ name, text }]. */
export function status({ now = Date.now(), root = boardRoot(), events = readRecentEvents(5000) } = {}) {
  return watched(root).map((w) => {
    const b = lastBeat(w.name, { events, root });
    const age = b ? mins(now - b.at) : 0;
    const wk = w.wake ? `\n${wakeLine({ name: w.name, root, now })}` : '';
    return { name: w.name, text: `${b ? `${w.name}: last beat ${hhmm(b.at)} (${age} min ago, by ${b.via})${silentNow(root, w, b.at, now) ? ` - silent for more than ${w.staleMin} min` : ''}` : `${w.name}: no beat seen yet`}${wk}` };
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const flag = flagValueOf(argv);
  const root = flag('root') ? path.resolve(flag('root')) : boardRoot();
  if (flag('root') && !process.env.AGENT_EVENTS_FILE) process.env.AGENT_EVENTS_FILE = path.join(root, '.studio', 'events.jsonl');
  const cmd = argv[0];
  const name = flag('as');
  if (cmd === 'status') {
    const rows = status({ root });
    console.log(rows.length ? rows.map((r) => r.text).join('\n') : 'Nothing is watched. Set watch.heartbeats in studio/game.json (see docs/HEARTBEAT.md).');
  } else if (cmd === 'beat' && name) {
    const r = beat(name, { note: flag('note') || '', root });
    console.log(`Beat recorded for ${name} at ${hhmm(r.at)}.`);
    if (r.away) console.log(r.away);
  } else if (cmd === 'catch-up' && name) {
    const s = readJson(stateFile(root), {})?.[name] || {};
    const given = flag('since') ? Date.parse(flag('since')) : NaN;
    const from = Number.isFinite(given) ? given : s.open?.since || s.lastOutage?.since || lastBeat(name, { events: readRecentEvents(20000), root })?.at;
    console.log(from ? catchUp({ since: from, root }) : `${name} has no beat yet. Give a start: --since <ISO time>.`);
  } else {
    console.error('Usage: npm run heartbeat -- status | beat --as <name> [--note "..."] | catch-up --as <name> [--since <ISO>]');
    process.exit(1);
  }
}
