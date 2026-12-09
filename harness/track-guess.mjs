/**
 * harness/track-guess.mjs — a task with no track or no lane (3.51 (e)).
 * - trackGuess: `task add` with no --track takes the track from the files the task names when they all sit under one
 *   engine's folders (studio/game.json engines.<x> folder, cwd or gateWorktree, or a path of the engine's own repository)
 *   or under the web game's (game|web|cartridges/<game>/, or a .ts, .tsx, .js or .mjs file); when they disagree it
 *   guesses web and says why.
 * - noLaneHold: an engine-track builder task with no lane (and not the whole game on purpose) is not startable by a
 *   builder; a builder's start raises one ask to the Producer ("give <ID> a lane").
 * - wholeGameWatch: one alert (event and Studio Status line) when a builder with no lane has kept more than 2 ready
 *   builder tasks waiting for 15 minutes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot, emitEvent, readRecentEvents } from './event.mjs';
import { readJson, writeAtomic } from './fsafe.mjs';
import { postAsk } from './ask-post.mjs';
import { queueNotice } from './comm-notice.mjs';
import { enginesConfig, engineNames } from './engine-tracks.mjs';
import { engineTree } from './lane-infer.mjs';
import { nativeEngine } from './native.mjs';

const WEB_FILE = /\.(tsx?|mjs|js)$/i;
const MIN = 60000;
const WAIT_MIN = 15;
const WAITING_MAX = 2;
const clean = (t) => t.replace(/[.:!?]+$/, '').replace(/\\/g, '/').replace(/^\.\//, '');
const pathLike = (t) => t && (t.includes('/') || /\.[A-Za-z0-9]{1,6}$/.test(t)) && !t.split('/').includes('..') && !/^[a-z]+:\/\//i.test(t);
const tokensOf = (text) => String(text || '').split(/[\s"'`,;()[\]{}<>]+/).map(clean).filter(pathLike);
/** The text of a new task that may name its files: title, --scope, --paths, --lane, --description, --why. */
export const addText = (title, f = {}) => [title, f.scope, f.paths, f.lane, f.description, f.desc, f.why]
  .filter((x) => typeof x === 'string').join(' ');
const asksNow = () => process.env.STUDIO_ROLE === 'builder';
const under = (p, dir) => Boolean(dir) && (p === dir || p.startsWith(`${dir}/`));

/** Where one named path sits: 'engine:<x>', 'web' or null. */
function trackOfPath(p, { engines, game, trees }) {
  for (const [name, dirs] of engines) {
    const tree = trees.get(name);
    if (dirs.some((d) => under(p, d)) || tree?.files.has(p) || tree?.dirs.has(p)) return `engine:${name}`;
  }
  if (game && ['game', 'web', 'cartridges'].some((top) => under(p, `${top}/${game}`))) return 'web';
  return WEB_FILE.test(p) && !/^(node|next|vue|react|three|d3|express)\.js$/i.test(p) ? 'web' : null;
}

/**
 * The track a new task's text points at: { track, line } (one track), { track: 'web', line } (they disagree: a web
 * file is named, so web), or null (no file of a known track, or no engine in this studio).
 */
export function trackGuess(text, root) {
  const names = engineNames(root);
  if (!names.length) return null;
  const cfg = enginesConfig(root);
  const rel = (d) => (typeof d === 'string' && d.trim() && !path.isAbsolute(d)
    ? path.posix.normalize(d.replace(/\\/g, '/')).replace(/^\.\/|\/+$/g, '') : '');
  const dirsOf = (c = {}) => [c.folder, c.cwd, c.gateWorktree].map(rel).filter((d) => d && !d.startsWith('..') && d !== '.');
  const engines = names.map((n) => [n, dirsOf(cfg[n])]);
  const trees = new Map();
  for (const n of names) { try { trees.set(n, engineTree(n, { root })); } catch { trees.set(n, null); } }
  const game = String(readJson(path.join(root, 'studio', 'game.json'), {})?.game || '').trim();
  const by = new Map();
  for (const p of tokensOf(text)) {
    const t = trackOfPath(p, { engines, game, trees });
    if (t) by.set(t, [...(by.get(t) || []), p]);
  }
  if (!by.size) return null;
  const list = (t) => by.get(t).slice(0, 3).join(', ');
  if (by.size === 1) {
    const [t] = by.keys();
    if (t === 'web' && nativeEngine(root)) return null; // a native studio's own rule says it (native.mjs webCodeNamed)
    return { track: t, line: `--track not given: it names ${list(t)}, all on the ${t} track, so it goes there (--track changes it).` };
  }
  const seen = [...by.keys()].map((t) => `${t} (${list(t)})`).join(' and ');
  const line = `--track not given and the files it names sit on more than one track: ${seen}.`;
  return { track: 'web', line: `${line} Guessed web, since it names web code; split it, or set --track engine:<name>.` };
}

/**
 * Why a builder may not start `rt` (a board row of the queue q), or null: a builder task on an engine track with no lane
 * holds the whole game. A launched builder's start (STUDIO_ROLE=builder) raises one ask to the Producer (ask-post.mjs:
 * once while it is open). laneOf and trackOf come from harness/task-hold.mjs (no import back).
 */
export function noLaneHold(rt, { role, q = null, laneOf, trackOf, events = null, holds = {}, ask = asksNow() } = {}) {
  if (role !== 'builder' || rt?.role !== 'builder' || q?.inProgress?.some((x) => x.id === rt.id)) return null;
  events = events || readRecentEvents(20000);
  const track = String(trackOf(rt.id, events) || '');
  if (!track.startsWith('engine:')) return null;
  if (laneOf(rt.id, events, holds) || (holds[rt.id] && 'lane' in holds[rt.id])) return null;
  if (events.some((e) => e.type === 'task.added' && e.task === rt.id && e.meta?.wholeGame)) return null;
  const fix = `npm run task -- lane ${rt.id} <folders> --by <you> (or --lane all on purpose)`;
  const whole = 'a builder on it would hold the whole game and no other builder could start beside it';
  const msg = `give ${rt.id} a lane: it is on ${track} with no lane, so ${whole}. ${fix}`;
  if (ask) postAsk({ agent: 'harness', to: 'producer', task: rt.id, subject: 'lane', status: 'warn', msg });
  return `it is on ${track} with no lane: a builder on it would hold the whole game; the Producer gives it a lane first (${fix})`;
}

/** The ready builder tasks of the Line Producer's rows, by id. */
export const readyBuilders = (tasks = []) => tasks.filter((t) => t.role === 'builder' && t.state === 'ready').map((t) => t.id);

/**
 * One alert per running builder with no lane that has kept more than 2 ready builder tasks waiting for 15 minutes.
 * running: [{ task }]; waiting: ready builder task ids. State: .studio/line/whole-game.json. Returns the alerted tasks.
 */
export function wholeGameWatch({ running = [], waiting = [], now = Date.now(), deps = {} } = {}) {
  const file = deps.file || path.join(boardRoot(), '.studio', 'line', 'whole-game.json');
  const emit = deps.emit || emitEvent;
  const notice = deps.notice || ((n) => queueNotice(n));
  const was = readJson(file, {}) || {};
  const st = {};
  const out = [];
  for (const r of running) {
    if (!r?.task || waiting.length <= WAITING_MAX) continue;
    const s = st[r.task] = { ...(was[r.task] || { since: now }) };
    if (s.alerted || now - s.since < WAIT_MIN * MIN) continue;
    s.alerted = now;
    out.push(r.task);
    const mins = Math.round((now - s.since) / MIN);
    const held = `${waiting.length} ready builder tasks (${waiting.slice(0, 5).join(', ')}) have waited ${mins} min`;
    const text = `${r.task} has no lane, so its builder holds the whole game: ${held}. Give it one: npm run task -- lane ${r.task} <dirs>.`;
    const ev = { type: 'line.whole_game_alert', agent: 'line-producer', to: 'producer', status: 'warn', task: r.task, msg: text };
    try { emit(ev); } catch {}
    try { notice({ key: `whole-game:${r.task}:${s.since}`, kind: 'alert', text }); } catch {}
  }
  if (JSON.stringify(st) === JSON.stringify(was)) return out;
  try { fs.mkdirSync(path.dirname(file), { recursive: true }); writeAtomic(file, `${JSON.stringify(st)}\n`); } catch { /* best effort */ }
  return out;
}
