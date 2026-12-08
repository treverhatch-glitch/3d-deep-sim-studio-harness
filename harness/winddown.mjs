#!/usr/bin/env node
/**
 * harness/winddown.mjs — usage wind-down: stop starting work before the plan runs out, not at the wall.
 *   npm run studio:winddown                       is the studio winding down, and why
 *   npm run studio:winddown -- --now --by <name> [--until <time>] [--why "…"]   wind down now, on demand (an agent: --until)
 *   npm run studio:winddown -- --off --by <name> [--permission "…"]   end a wind-down before the reset
 * STUDIO_USAGE_WINDDOWN_PCT (unset: off), e.g. 90, against the highest share of a tool's week used (harness/budget.mjs
 * budgetStatus; a tool marked out of quota counts as 100% until its reset). At or above it the supervisor starts no new
 * sessions, lets running ones finish, writes .studio/restart-log.md and emits studio.winddown; when usage resets it resumes on
 * its own (studio.winddown_resumed links the restart log). Who: --now, anyone but a worker (an agent must say --until);
 * --off, a person, an agent under the owner's delegation, or a Producer/Director/outside agent on a person's permission
 * (harness/decider.mjs). State: .studio/winddown.json. Only event.mjs is imported at load.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { STUDIO_STATE_DIR, emitEvent } from './event.mjs';
import { classMeta } from './breaker.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagOf, hhmmUtc, isOn, pad2, parseUntil as parseWhen, zoneOffsetMin } from './helpers.mjs';

export const WINDDOWN_FILE = () => path.join(STUDIO_STATE_DIR, 'winddown.json');
export const RESTART_LOG = () => path.join(STUDIO_STATE_DIR, 'restart-log.md');
export const RESTART_LOG_REL = '.studio/restart-log.md';

/** STUDIO_USAGE_WINDDOWN_PCT as a percent (1-100), or null (off). */
export function winddownPct(env = process.env) {
  const raw = String(env.STUDIO_USAGE_WINDDOWN_PCT ?? '').trim().replace(/%$/, '');
  if (!raw || /^(off|no|false)$/i.test(raw)) return null;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(100, n) : null;
}

/** The usage figure from budgetStatus rows: { pct (0-1), tool, resets } or null when nothing is known. */
export function usageFigure(rows = [], now = Date.now()) {
  let best = null;
  for (const r of rows || []) {
    const out = r.exhaustedUntil && Date.parse(r.exhaustedUntil) > now;
    const pct = out ? Math.max(1, Number(r.pct) || 0) : Number.isFinite(r.pct) && r.pct !== null ? r.pct : null;
    if (pct === null) continue;
    const resets = out ? r.exhaustedUntil : r.resets || null;
    if (!best || pct > best.pct) best = { pct, tool: r.tool, resets, out: Boolean(out) };
  }
  return best;
}
export const readWinddown = () => readJson(WINDDOWN_FILE(), null);

// STUDIO_OPS_BASICS (3.40 u2): --spin starts no new session until --off; its own file, never the wind-down's, so trains keep landing.
export const SPIN_FILE = () => path.join(STUDIO_STATE_DIR, 'spin-down.json');
const readSpin = () => readJson(SPIN_FILE(), null);

/** A start refused while a spin-down is in force: the return value of startAgent, or null. One event an hour per caller. */
export function spinRefusal({ agent, role, by = null, now = Date.now() }) {
  const sp = readSpin();
  if (!sp) return null;
  const message = `Not started: the studio is spinning down (${sp.by}${sp.why ? `: ${sp.why}` : ''}, since ${sp.at}); no new session starts until npm run studio:winddown -- --off --by <name>.`;
  const key = `${by || 'start'}:${role}`;
  if (!(now - (Number(sp.shown?.[key]) || 0) < 3600000)) {
    writeJson(SPIN_FILE(), { ...sp, shown: { ...sp.shown, [key]: now } });
    emitEvent({ type: 'agent.start.refused', agent, to: 'producer', status: 'warn', msg: `${agent} ${message}`.slice(0, 600), meta: { role, kind: 'spin-down', caller: key, ...classMeta('agent.start.refused', { kind: 'spin-down' }) } });
  }
  return { ok: false, skipped: true, refused: 'spin-down', message };
}

/** STUDIO_OPS_BASICS: the one line "usage: 83% of the window, resets 09:00 UTC", or '' (switch off, or no figure known). */
export async function usageLine({ now = Date.now(), env = process.env } = {}) {
  if (!isOn(env.STUDIO_OPS_BASICS)) return '';
  try {
    const f = usageFigure((await import('./budget.mjs')).budgetStatus(now), now);
    const at = Date.parse(f?.resets);
    return f ? `usage: ${Math.round(f.pct * 100)}% of the window${at > now ? `, resets ${hhmmUtc(at)} UTC` : ''}` : '';
  } catch { return ''; }
}

/** The name of the worker an act refuses (a worker's name, or a launched session that is not a Producer/Director), or null. */
const workerOf = (who, env, WORKER_NAME) => {
  const role = String(env.STUDIO_ROLE || '').trim();
  return [String(env.STUDIO_LOCK_OWNER || '').trim(), who].find((n) => n && WORKER_NAME.test(n)) || (role && !/^(producer|director)$/i.test(role) ? `a launched ${role} session` : null);
};

/** `--spin`: no new session until --off. A person, the Producer/Director or an outside agent; never a worker. */
export async function winddownSpin({ by, why = '', env = process.env, now = Date.now() } = {}) {
  const who = String(by || '').trim();
  const usage = 'npm run studio:winddown -- --spin --by <name> [--why "…"]';
  if (!isOn(env.STUDIO_OPS_BASICS)) return { code: 1, text: 'Refused: --spin needs STUDIO_OPS_BASICS=on (it is off).' };
  if (!who) return { code: 1, text: `Say who asks: ${usage}` };
  if (String(env.STUDIO_TASK_PIN || '').trim()) return { code: 1, text: 'Refused: a session pinned to a task is an agent; a person, the Producer or Director, or an outside agent spins the studio down.' };
  const worker = workerOf(who, env, (await import('./permission.mjs')).WORKER_NAME);
  if (worker) return { code: 1, text: `Refused: ${worker} is a worker; a person, the Producer or Director, or an outside agent spins the studio down.` };
  const cur = readSpin();
  if (cur) return { code: 0, text: `Already spinning down (since ${cur.at}, ${cur.by}). End it: npm run studio:winddown -- --off --by <name>.` };
  const at = new Date(now).toISOString();
  writeJson(SPIN_FILE(), { at, by: who, why: String(why).slice(0, 200) });
  emitEvent({ type: 'studio.spin_down', agent: who, to: 'producer', status: 'warn', msg: `${who} spun the studio down${why ? `: ${String(why).slice(0, 200)}` : ''}. No new session starts; running ones finish; trains keep landing. End it: studio:winddown --off`.slice(0, 400), meta: { by: who } });
  return { code: 0, text: `Spinning down: no new session starts until --off; running sessions finish and trains keep landing.` };
}

/** The restart log's text. live: [{ agent, role, task }]; queued: [{ id, role, title }]; held: [{ id, why }]. */
export function restartLogText({ at, why, resets = null, live = [], queued = [], held = [] }) {
  const L = [`# Restart log (usage wind-down) ${at}`, '', `Why: ${why}`, `Resumes: ${resets ? `when usage resets (${resets})` : 'when usage falls back under the setting'}, by itself; its studio.winddown_resumed event links this file.`, '', `## Running (left to finish their task) (${live.length})`];
  L.push(...(live.length ? live.map((s) => `- ${s.agent} (${s.role || '?'})${s.task ? ` on ${s.task}` : ''}`) : ['- none']));
  L.push('', `## Queued (not started) (${queued.length})`, ...(queued.length ? queued.slice(0, 60).map((t) => `- ${t.id}${t.role ? ` (${t.role})` : ''}${t.title ? `: ${String(t.title).slice(0, 100)}` : ''}`) : ['- none']));
  if (queued.length > 60) L.push(`- … ${queued.length - 60} more (studio/NEXT.md)`);
  L.push('', `## Held (${held.length})`, ...(held.length ? held.map((h) => `- ${h.id}: ${String(h.why || '').slice(0, 140)}`) : ['- none']));
  L.push('', '## Next steps', '1. The sessions above finish their tasks; read their hand-backs (studio/handoffs/) when they end.', '2. At the reset the supervisor starts the queued work again in board order; nothing to do by hand.', '3. Held tasks stay held until their reason clears (npm run task -- holds).', '4. To resume before the reset: npm run studio:winddown -- --off --by <name>.', '');
  return L.join('\n');
}

function begin({ now, why, figure, threshold, manual = false, by = null, until = null, live = [], queued = [], held = [], emit = emitEvent }) {
  const at = new Date(now).toISOString();
  const resets = until || figure?.resets || null;
  fs.mkdirSync(STUDIO_STATE_DIR, { recursive: true });
  fs.writeFileSync(RESTART_LOG(), restartLogText({ at, why, resets, live, queued, held }));
  const st = { at, why, pct: figure ? Math.round(figure.pct * 1000) / 10 : null, threshold, tool: figure?.tool || null, resets, manual, by, until, file: RESTART_LOG_REL, running: live.length, queued: queued.length, held: held.length };
  writeJson(WINDDOWN_FILE(), st);
  emit({ type: 'studio.winddown', agent: by || 'supervisor', to: 'producer', status: 'warn', msg: `Winding down: ${why}. No new sessions; ${live.length} running finish their task. Restart log: ${RESTART_LOG_REL}`.slice(0, 600), meta: st });
  return st;
}

/**
 * 2.80 (c), #14: is this wind-down over? One asked with --now at its --until (or the soonest reset it knew of); an
 * automatic one when STUDIO_USAGE_WINDDOWN_PCT is now unset (the setting is read each pass, never the one it started at)
 * or, given the usage figure, when it is back under the setting.
 */
export function winddownOver(st, { env = process.env, now = Date.now(), figure } = {}) {
  if (st.manual) return st.until ? now >= Date.parse(st.until) : false;
  const threshold = winddownPct(env);
  return threshold === null || (figure !== undefined && (!figure || figure.pct * 100 < threshold));
}

/**
 * The supervisor's pass. rows: budgetStatus(now); lists: { live, queued, held } (or a function giving it, called only
 * when a wind-down starts) for the restart log. Returns { active, why, state }.
 */
export function winddownPass({ now = Date.now(), env = process.env, rows = [], lists = null, emit = emitEvent, dryRun = false } = {}) {
  const threshold = winddownPct(env);
  const st = readWinddown();
  const figure = usageFigure(rows, now);
  if (st) {
    const reset = winddownOver(st, { env, now, figure });
    if (!reset) return { active: true, why: `winding down since ${st.at.slice(11, 16)} UTC: ${st.why} (restart log ${st.file})`, state: st };
    if (!dryRun) {
      fs.rmSync(WINDDOWN_FILE(), { force: true });
      emit({ type: 'studio.winddown_resumed', agent: 'supervisor', to: 'producer', msg: `Usage reset${figure ? ` (${figure.tool} at ${Math.round(figure.pct * 100)}%)` : ''}: starting sessions again. Restart log from ${st.at}: ${st.file}`, meta: { restartLog: st.file, since: st.at, pct: figure ? Math.round(figure.pct * 1000) / 10 : null, tool: figure?.tool || null } });
    }
    return { active: false, resumed: true, restartLog: st.file };
  }
  if (threshold === null || !figure || figure.pct * 100 < threshold) return { active: false };
  const why = `usage ${Math.round(figure.pct * 100)}% (${figure.tool}${figure.out ? ', out of quota' : ''}) is at or above STUDIO_USAGE_WINDDOWN_PCT=${threshold}%`;
  if (dryRun) return { active: true, why: `would wind down: ${why}` };
  let l = {};
  try { l = (typeof lists === 'function' ? lists() : lists) || {}; } catch { l = {}; }
  const s = begin({ now, why, figure, threshold, live: l.live || [], queued: l.queued || [], held: l.held || [], emit });
  return { active: true, started: true, why: `winding down: ${why} (restart log ${s.file})`, state: s };
}

async function studioLists() {
  let live = []; let queued = []; let held = [];
  try { live = (await import('./agent.mjs')).sessions().filter((s) => s.running).map((s) => ({ agent: s.agent, role: s.role, task: s.task })); } catch {}
  try { const q = (await import('./task.mjs')).parseNextQueue(); queued = (q.backlog || []).map((t) => ({ id: t.id, role: t.role, title: t.title })); } catch {}
  try { held = Object.entries((await import('./task-hold.mjs')).readHolds()).filter(([, h]) => h?.held).map(([id, h]) => ({ id, why: h.held.why || h.held.reason || 'held' })); } catch {}
  return { live, queued, held };
}

/**
 * `--until` as an instant: an ISO time with a zone (Z, +07:00), a date and time without one or a bare clock time ("09:35",
 * "09:35+07:00", "09:35Z"). Without a zone it is read in the studio's zone (STUDIO_TZ, else UTC); a bare clock is today's, or tomorrow's when it has passed.
 * Returns { ms, echo } (echo says the zone, so nobody guesses) or { error }.
 */
export async function parseUntil(text, { env = process.env, now = Date.now() } = {}) {
  const t = String(text ?? '').trim();
  const { studioZone } = await import('./autonomy.mjs');
  const sz = studioZone(env);
  const p = parseWhen(t, { now, zone: sz.zone });
  if (p.error === 'not a time') return { error: `"${t}" is not a time: use 2026-12-01T09:35+07:00, 2026-12-01T09:35Z, 09:35 (today, studio zone) or 09:35+07:00` };
  if (p.error) return { error: `"${t}" is ${p.error}` };
  if (!('next' in p)) return { ms: p.ms, echo: `${t} = ${new Date(p.ms).toISOString()}` };
  const shown = p.off ?? zoneOffsetMin(p.ms, p.zone);
  const wall = new Date(p.ms + shown * 60000).toISOString().slice(0, 16).replace('T', ' ');
  const sign = shown === 0 ? '+00:00' : `${shown > 0 ? '+' : '-'}${pad2(Math.floor(Math.abs(shown) / 60))}:${pad2(Math.abs(shown) % 60)}`;
  return { ms: p.ms, echo: `${wall} ${sign}${p.next ? ', tomorrow' : ''}${p.zone ? ` (the studio's zone ${p.zone}${sz.source === 'default' ? ', STUDIO_TZ unset' : ''})` : ''} = ${new Date(p.ms).toISOString()}` };
}

/** `--now`: wind down on demand (until the soonest known reset; --off ends it). */
export async function winddownNow({ by, why = '', until = null, env = process.env, now = Date.now(), rows = null, lists = null } = {}) {
  const who = String(by || '').trim();
  const usage = 'npm run studio:winddown -- --now --by <name> [--until <time>] [--why "…"]';
  if (!who) return { code: 1, text: `Say who asks: ${usage}` };
  const { WORKER_NAME, AGENT_SHELL } = await import('./permission.mjs');
  let end = null; let echo = '';
  if (until) {
    const p = await parseUntil(until, { env, now });
    if (p.error) return { code: 1, text: `--until ${p.error}: ${usage}` };
    if (!(p.ms > now)) return { code: 1, text: `--until ${until} is ${p.echo}, not a time in the future: ${usage}` };
    ({ ms: end, echo } = p);
  }
  if (!until && (String(env.STUDIO_ROLE || env.STUDIO_LOCK_OWNER || '').trim() || AGENT_SHELL.some((k) => String(env[k] || '').trim()))) return { code: 1, text: `Refused: an agent winds the studio down only until a time it names, since only a person may --off: ${usage}` };
  const worker = workerOf(who, env, WORKER_NAME);
  if (worker) return { code: 1, text: `Refused: ${worker} is a worker; a person, the Producer or Director, or an outside agent winds the studio down.` };
  const cur = readWinddown();
  if (cur && end) {
    const old = cur.until || cur.resets || null;
    const next = new Date(end).toISOString();
    writeJson(WINDDOWN_FILE(), { ...cur, until: next, resets: next, manual: true });
    try { fs.writeFileSync(RESTART_LOG(), fs.readFileSync(RESTART_LOG(), 'utf8').replace(/^Resumes: .*$/m, `Resumes: when usage resets (${next}), by itself; its studio.winddown_resumed event links this file.`)); } catch {}
    emitEvent({ type: 'studio.winddown_changed', agent: who, to: 'producer', msg: `${who} changed the wind-down's end from ${old || 'the usage reset'} to ${next}`.slice(0, 400), meta: { old, until: next, by: who } });
    return { code: 0, text: `Wind-down end changed: was ${old || 'the usage reset'}, now ${echo}.` };
  }
  if (cur) return { code: 0, text: `Already winding down (since ${cur.at}); restart log ${RESTART_LOG_REL}. Change its end: --now --by <name> --until <time>.` };
  let r = rows;
  if (!r) { try { r = (await import('./budget.mjs')).budgetStatus(now); } catch { r = []; } }
  const figure = usageFigure(r, now);
  const resets = end ? new Date(end).toISOString() : (r || []).map((x) => (x.exhaustedUntil && Date.parse(x.exhaustedUntil) > now ? x.exhaustedUntil : x.resets)).filter((x) => x && Date.parse(x) > now).sort()[0] || null;
  const l = lists || (await studioLists());
  const s = begin({ now, why: `asked by ${who}${why ? `: ${String(why).slice(0, 200)}` : ''}${figure ? ` (usage ${Math.round(figure.pct * 100)}%, ${figure.tool})` : ''}`, figure, threshold: winddownPct(env), manual: true, by: who, until: resets, ...l });
  return { code: 0, text: `Winding down: no new sessions; ${l.live.length} running finish their task. Restart log: ${s.file}. ${resets ? `Resumes at ${resets}${echo ? ` (--until read as ${echo})` : ''}` : 'No reset time known: resume with npm run studio:winddown -- --off --by <name>'}.` };
}

/** `--off`: end a wind-down before the reset. */
export async function winddownOff({ by, permission = '', env = process.env } = {}) {
  const st = readWinddown();
  const spin = readSpin();
  if (!st && !spin) return { code: 0, text: 'Not winding down; nothing to end.' };
  if (spin && isOn(env.STUDIO_OPS_BASICS) && String(env.STUDIO_TASK_PIN || '').trim()) return { code: 1, text: 'Refused: a session pinned to a task is an agent and does not end a spin-down.' };
  const { deciderCheck } = await import('./decider.mjs');
  const d = await deciderCheck({ by, permission, env, what: st ? 'end a usage wind-down' : 'end a spin-down' });
  if (!d.ok) return { code: 1, text: d.why };
  if (spin) {
    fs.rmSync(SPIN_FILE(), { force: true });
    emitEvent({ type: 'studio.spin_down_off', agent: String(d.recordedBy || d.by).slice(0, 60), to: 'producer', msg: `${d.by} ended the spin-down from ${spin.at}: sessions may start again`, meta: { since: spin.at, by: d.by, via: d.via } });
    if (!st) return { code: 0, text: `Ended the spin-down (since ${spin.at}); sessions may start again on the supervisor's next pass.` };
  }
  fs.rmSync(WINDDOWN_FILE(), { force: true });
  try { const dm = await import('./decisions-log.mjs'); dm.logDecision({ action: 'winddown-end', subject: 'usage wind-down', by: d.by, as: dm.asOf(d), why: `ended the wind-down from ${st.at}`, evidence: st.file || '', undo: { kind: 'text', text: 'npm run studio:winddown -- --now --by <name>' } }); } catch {}
  emitEvent({ type: 'studio.winddown_resumed', agent: String(d.recordedBy || d.by).slice(0, 60), to: 'producer', msg: `${d.by} ended the wind-down from ${st.at} before the reset${d.via !== 'person' ? ` (recorded by ${d.recordedBy})` : ''}. Restart log: ${st.file}`, meta: { restartLog: st.file, since: st.at, by: d.by, via: d.via, recordedBy: d.recordedBy, permission: d.permission || null } });
  return { code: 0, text: `Ended the wind-down (since ${st.at}); the supervisor starts sessions again on its next pass. Restart log: ${st.file}.` };
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  let r;
  if (argv.includes('--spin')) r = await winddownSpin({ by: flag('by'), why: flag('why') || '' });
  else if (argv.includes('--now')) r = await winddownNow({ by: flag('by'), why: flag('why') || '', until: flag('until') });
  else if (argv.includes('--off')) r = await winddownOff({ by: flag('by'), permission: flag('permission') || '' });
  else if (!argv.length) { const st = readWinddown(); const sp = readSpin(); r = { code: 0, text: `${sp ? `Spinning down since ${sp.at} (${sp.by}${sp.why ? `: ${sp.why}` : ''}): no new session starts until --off.\n` : ''}${st && !winddownOver(st) ? `Winding down since ${st.at}: ${st.why}. Restart log: ${st.file}.` : `Not winding down (STUDIO_USAGE_WINDDOWN_PCT ${winddownPct() === null ? 'unset: off' : `${winddownPct()}%`}).`}` }; }
  else r = { code: 2, text: 'Usage: npm run studio:winddown [-- --now --by <name> [--until <time>] [--why "…"] | --off --by <name> [--permission "…"]]' };
  (r.code ? console.error : console.log)(r.text);
  process.exit(r.code);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main();
}
