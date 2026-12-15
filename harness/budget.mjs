#!/usr/bin/env node
/**
 * harness/budget.mjs — how much of each tool's plan the studio has used, against a target.
 *
 *   npm run budget                                   per tool: used this week, target by now, what to do
 *   npm run budget -- set claude --weekly 40000000 --reset thursday [--hour 9] [--target 100%]
 *   npm run budget -- order claude,codex,agy         which tool takes over when one runs out
 *   npm run budget -- probe [tool]                   ask the tool with one tiny call; clears a wrong mark
 *   npm run budget -- clear <tool>                   drop a tool's quota mark by hand
 * Usage is what agents reported in agent.session.end events since the weekly reset. The supervisor (npm run
 * studio:start) reads this: under target it may start up to two extra lanes; over target nothing new; a tool at its
 * limit (usage limit, 429) is skipped until its reset and its lanes move to the next in `order`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, STUDIO_STATE_DIR, readRecentEvents } from './event.mjs';
import { spawnAgentSync } from './launch.mjs';
import { cacheReadWeight, weightedTokens } from './token-weight.mjs';
import { cutFor } from './spend-budget.mjs';
import { flagOf, isOff } from './helpers.mjs';
import { readJson } from './fsafe.mjs';

export const BUDGET_FILE = path.join(REPO_ROOT, 'studio', 'budget.json');
export const QUOTA_FILE = path.join(STUDIO_STATE_DIR, 'tool-quota.json');
const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
export const readBudget = () => readJson(BUDGET_FILE, { order: ['claude', 'codex', 'agy'], tools: {} });
const saveBudget = (b) => {
  fs.mkdirSync(path.dirname(BUDGET_FILE), { recursive: true });
  fs.writeFileSync(BUDGET_FILE, `${JSON.stringify(b, null, 2)}\n`);
};

/** When this tool's current week started (its last weekly reset). */
export function weekStart(cfg = {}, now = Date.now()) {
  const day = DAYS.indexOf(String(cfg.resetDay || 'monday').toLowerCase());
  const d = new Date(now);
  d.setHours(Number(cfg.resetHour ?? 0), 0, 0, 0);
  const back = (d.getDay() - (day < 0 ? 1 : day) + 7) % 7;
  d.setDate(d.getDate() - back);
  if (d.getTime() > now) d.setDate(d.getDate() - 7);
  return d.getTime();
}

/**
 * Cache reads count at a weight: STUDIO_CACHE_READ_WEIGHT, or cacheReadWeight in studio/budget.json, default 0.1.
 * Both functions live in harness/token-weight.mjs (imports only event.mjs) so the scorecard can use them without loading this file.
 */
export { cacheReadWeight, weightedTokens };
/** The daily token cap (weighted tokens since midnight UTC). Default 50,000,000; STUDIO_DAILY_TOKEN_CAP sets it, off or 0 turns it off. */
export const DEFAULT_DAILY_TOKEN_CAP = 50000000;
export function dailyCap(env = process.env) {
  const v = env.STUDIO_DAILY_TOKEN_CAP;
  if (v === undefined || v === '') return DEFAULT_DAILY_TOKEN_CAP;
  if (/^(off|no|false|none)$/i.test(String(v))) return 0;
  return Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : DEFAULT_DAILY_TOKEN_CAP;
}

/** Tokens agents reported for a tool since a time (cache reads weighted). */
export function usedSince(tool, since, events = readRecentEvents(50000)) {
  const w = cacheReadWeight();
  return Math.round(events.filter((e) => e.type === 'agent.session.end' && (e.meta?.tool || 'unknown') === tool && Date.parse(e.ts) >= since).reduce((n, e) => n + weightedTokens(e, w), 0));
}
/** Raw cache reads and their models for a tool since a time (comparable only within a model). */
export function cacheSince(tool, since, events = readRecentEvents(50000)) {
  const ends = events.filter((e) => e.type === 'agent.session.end' && (e.meta?.tool || 'unknown') === tool && Date.parse(e.ts) >= since);
  return { cacheRead: ends.reduce((n, e) => n + (Number(e.meta?.cacheRead) || 0), 0), models: [...new Set(ends.map((e) => e.model).filter((m) => m && m !== 'unknown'))] };
}

// Wall-clock times in a named time zone, with Intl only. An empty zone is this machine's.
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WALL_FMT = new Map();
function wallParts(ms, zone) {
  const k = zone || '';
  if (!WALL_FMT.has(k)) WALL_FMT.set(k, new Intl.DateTimeFormat('en-US', { timeZone: zone || undefined, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', weekday: 'short' }));
  const p = Object.fromEntries(WALL_FMT.get(k).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), mo: Number(p.month) - 1, d: Number(p.day), h: Number(p.hour) % 24, mi: Number(p.minute), s: Number(p.second), wd: WEEKDAYS.indexOf(String(p.weekday).toLowerCase().slice(0, 3)) };
}
/** The instant a wall-clock time names in a zone; day overflow rolls on, as Date.UTC does. */
function fromWall(y, mo, d, h, mi, zone) {
  const guess = Date.UTC(y, mo, d, h, mi);
  const offset = (ms) => {
    const w = wallParts(ms, zone);
    return Date.UTC(w.y, w.mo, w.d, w.h, w.mi, w.s) - Math.floor(ms / 1000) * 1000;
  };
  const first = guess - offset(guess);
  return guess - offset(first); // a second look, in case a DST change lies between the guess and the answer
}
/** An IANA zone in brackets, "(Asia/Bangkok)", that this Node knows, else null. */
function zoneIn(t) {
  const m = String(t).match(/\(\s*((?:[A-Za-z_]+\/)+[A-Za-z0-9_+-]+|UTC|GMT)\s*\)/);
  if (!m) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: m[1] });
    return m[1];
  } catch {
    return null;
  }
}
/** Hours and minutes from "9am", "9:30 pm", "14:00"; null for an impossible time. */
function clock(hs, ms, ap) {
  let h = Number(hs);
  const mi = Number(ms || 0);
  if (ap && (h < 1 || h > 12)) return null;
  if (h > 23 || mi > 59) return null;
  if (ap && /p/i.test(ap) && h < 12) h += 12;
  if (ap && /a/i.test(ap) && h === 12) h = 0;
  return [h, mi];
}

/**
 * When a provider's limit resets, from its own words ("Resets in 80h54m54s", "try again in 45 minutes", "resets 06:12",
 * "try again at 3pm", an ISO time, "usage limit reached|1761962400" in unix seconds or 13-digit ms, a weekday, a date
 * more than 45 days off is not believed, a zone in brackets). Without a zone a clock time is read in local time.
 * Null when it doesn't say or the time is past. The wording of Claude Code's limit lines is not verified live.
 */
export function parseReset(text = '', now = Date.now()) {
  const t = String(text);
  const iso = t.match(/\b(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2}))/);
  if (iso && /reset|until|try again|available/i.test(t) && Date.parse(iso[1]) > now) return Date.parse(iso[1]);
  const epoch = t.match(/\blimit\b[^|\n]{0,40}\|\s*(\d{13}|\d{10})(?!\d)/i);
  if (epoch) {
    const at = epoch[1].length === 13 ? Number(epoch[1]) : Number(epoch[1]) * 1000;
    return at > now ? at : null;
  }
  const rel = t.match(/(?:resets?|try again|retry|available)\s+(?:in|after)\s+((?:\d+(?:\.\d+)?\s*(?:days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])[\s,]*(?:and\s+)?)+)/i);
  if (rel) {
    const unit = { d: 86400000, h: 3600000, m: 60000, s: 1000 };
    let ms = 0;
    for (const m of rel[1].matchAll(/(\d+(?:\.\d+)?)\s*([dhms])/gi)) ms += Number(m[1]) * unit[m[2].toLowerCase()];
    if (ms > 0) return now + ms;
  }
  const zone = zoneIn(t);
  const w = wallParts(now, zone);
  const KEY = String.raw`(?:resets?|try again|available(?: again)?)(?:\s+(?:on|at))?\s+`;
  const TIME = String.raw`(\d{1,2})(?::(\d{2}))?\s*([ap])?\.?m?\.?`;
  const WD = String.raw`(sun|mon|tue|wed|thu|fri|sat)[a-z]*\.?`;
  const MON = String.raw`(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?`;
  const wd = t.match(new RegExp(`${KEY}${WD},?\\s+(?:at\\s+)?${TIME}(?![\\w:])`, 'i'));
  if (wd && (wd[3] || wd[4])) {
    const hm = clock(wd[2], wd[3], wd[4]);
    if (hm) {
      const ahead = (WEEKDAYS.indexOf(wd[1].toLowerCase()) - w.wd + 7) % 7;
      let at = fromWall(w.y, w.mo, w.d + ahead, hm[0], hm[1], zone);
      if (at <= now) at = fromWall(w.y, w.mo, w.d + ahead + 7, hm[0], hm[1], zone);
      return at;
    }
  }
  const md = t.match(new RegExp(`${KEY}${MON}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:,?\\s+(?:at\\s+)?${TIME}(?![\\w:]))?`, 'i'));
  const dm = md ? null : t.match(new RegExp(`${KEY}(\\d{1,2})(?:st|nd|rd|th)?\\s+${MON}(?![a-z])(?:,?\\s+(?:at\\s+)?${TIME}(?![\\w:]))?`, 'i'));
  if (md || dm) {
    const [mon, day, hs, ms, ap] = md ? [md[1], md[2], md[3], md[4], md[5]] : [dm[2], dm[1], dm[3], dm[4], dm[5]];
    const hm = hs ? clock(hs, ms, ap) : [0, 0];
    const mo = MONTHS.indexOf(mon.toLowerCase());
    if (hm && Number(day) >= 1 && Number(day) <= 31) {
      for (const y of [w.y, w.y + 1]) {
        const at = fromWall(y, mo, Number(day), hm[0], hm[1], zone);
        if (at > now) return at - now <= 45 * 86400000 ? at : null;
      }
    }
  }
  const m = t.match(/(?:resets?|try again)(?: at| after)?\s*(\d{1,2})(?::(\d{2}))?\s*([ap]m)?\b/i);
  if (m && (m[2] || m[3])) {
    const hm = clock(m[1], m[2], m[3]) || [Number(m[1]) % 24, Number(m[2] || 0)];
    let at = fromWall(w.y, w.mo, w.d, hm[0], hm[1], zone);
    if (at <= now) at = fromWall(w.y, w.mo, w.d + 1, hm[0], hm[1], zone);
    return at;
  }
  return null;
}

let VERSION = null;
const harnessVersion = () => {
  if (VERSION) return VERSION;
  try {
    VERSION = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).version;
  } catch {
    VERSION = 'unknown';
  }
  return VERSION;
};

// Only a real limit message from a provider (shared with the launcher, the probe and the reviewer).
// Claude Code's window limits: "5-hour limit reached ∙ resets 3pm", "Weekly limit reached", "You've reached your weekly
// limit", and any "… limit reached" followed by a reset time or "|<unix time>". A usage-window word (5-hour, session,
// daily, weekly, monthly, usage, plan, Opus, Sonnet, model) or a reset time is required, so "recursion limit reached" in
// a stack trace is not a usage limit. The wordings come from user reports, not a live Claude Code run.
const LIMIT_WINDOW = String.raw`(?:(?:\d+|five)[- ]?hours?|hourly|hours?|session|daily|weekly|monthly|usage|plan|opus|sonnet|model)`;
const LIMIT_RESET = String.raw`resets?\s+(?:(?:in|at|on)\s+)?(?:\d|(?:sun|mon|tue|wed|thu|fri|sat|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|today|tomorrow)`;
const WINDOW_LIMIT = String.raw`\b${LIMIT_WINDOW}(?:[ -](?:${LIMIT_WINDOW}|\d+(?:\.\d+)?))*[ -]limit (?:reached|exceeded|hit)\b|(?:hit|reached) (?:your|the) (?:(?:${LIMIT_WINDOW}|rate|\d+(?:\.\d+)?)[ -])*limit\b|\blimit (?:reached|exceeded|hit)(?:\|\d{10,13}\b|\b[^\w\n]{0,6}(?:(?:it|and|which|will) )?${LIMIT_RESET})`;
const PROVIDER_LIMIT = /usage limit (?:reached|exceeded|hit)|(?:hit|reached) (?:your|the) (?:usage |rate )?limit|\b429\b|too many requests|rate[ _-]?limit(?:ed| exceeded| reached| error)|quota (?:exceeded|exhausted)|insufficient[_ ]quota|credit balance is too low|insufficient[_ ]credits?|out of (?:credits|quota)|credits? (?:refused|exhausted|depleted)|payment required|\b402\b|spend(?:ing)? (?:limit|cap|guard) (?:reached|exceeded|hit)|budget (?:exceeded|exhausted)|token (?:cap|limit|budget) (?:reached|exceeded|hit)/i;
export const QUOTA_ERROR = new RegExp(`${PROVIDER_LIMIT.source}|${WINDOW_LIMIT}`, 'i');
/** The hand-back note of a session that stopped at its usage limit. Not a failure: the circuit breaker, loop park, model escalation and supervisor halt skip it. */
export const LIMIT_STOP = /\bstopped at its usage limit\b/i;
/** The provider's limit line in a failed command's stderr (or stdout when it printed nothing else), or null. */
export function limitLine(stderr = '', stdout = '', code = 1) {
  if (code === 0) return null;
  const lines = `${stderr || ''}`.trim() ? String(stderr).split('\n') : String(stdout || '').split('\n').slice(-5);
  return lines.reverse().find((l) => QUOTA_ERROR.test(l) && !/"type"\s*:\s*"(?:user|assistant|system|stream_event)"/.test(l)) || null;
}
/**
 * 2.98: did the session reach the model? true: some usage or API time above zero; false: the tool reported usage and it
 * was all zero (a session that never got a model answer); null: the log reports no usage (plain stderr, agy).
 */
export function reachedModel(log = '') {
  const pos = (u) => Object.values(u).some((v) => (v && typeof v === 'object' ? pos(v) : Number(v) > 0));
  let seen = false;
  for (const l of String(log).split(/\r?\n/)) {
    if (!l.trim().startsWith('{')) continue;
    let o;
    try { o = JSON.parse(l); } catch { continue; }
    if (o?.duration_api_ms !== undefined) { seen = true; if (Number(o.duration_api_ms) > 0) return true; }
    for (const u of [o?.usage, o?.message?.usage]) if (u && typeof u === 'object') { seen = true; if (pos(u)) return true; }
  }
  return seen ? false : null;
}
export const SHORT_WINDOW_MS = 5 * 3600000;
export const LONG_WINDOW_MS = 7 * 86400000;
export const CONFIRM_MS = 15 * 60000;
/** How long a limit line holds: its own reset time; else the short window, or the weekly one when the text says weekly or names a date. */
export function limitWindow(text = '', now = Date.now()) {
  const at = parseReset(text, now);
  if (at) return { until: at, resetKnown: true, window: 'its own reset time' };
  const long = /\bweek(?:ly)?\b|\b\d{4}-\d{2}-\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:st|nd|rd|th)?\b|\b\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/i.test(String(text));
  return { until: now + (long ? LONG_WINDOW_MS : SHORT_WINDOW_MS), resetKnown: false, window: long ? 'the weekly window (no reset time given)' : 'the 5-hour window (no reset time given)' };
}
/**
 * Marks a tool out until its window (limitWindow), keeping the provider's line word for word. opts.reached false (the
 * session's usage was all zero) keeps the line as "suspected", not obeyed, unless the same key was suspected within
 * CONFIRM_MS: then it is marked. opts.hours holds a mark that is not a provider limit (a spend guard); opts.flag tags it.
 */
export function markExhausted(tool, text = '', now = Date.now(), { reached = null, hours = null, flag = null } = {}) {
  const q = readJson(QUOTA_FILE, {});
  const prev = q[tool];
  const line = String(text).replace(/\s+/g, ' ').trim().slice(0, 240);
  const w = hours ? { until: now + hours * 3600000, resetKnown: true, window: `${hours} h` } : limitWindow(text, now);
  const save = () => { fs.mkdirSync(path.dirname(QUOTA_FILE), { recursive: true }); fs.writeFileSync(QUOTA_FILE, `${JSON.stringify(q, null, 2)}\n`); return q[tool]; };
  const confirmed = reached === false && prev?.suspected && now - Date.parse(prev.at) <= CONFIRM_MS;
  if (reached === false && !confirmed) {
    if (prev && Date.parse(prev.until) > now) return prev;
    q[tool] = { suspected: true, at: new Date(now).toISOString(), why: String(text).slice(0, 160), line, window: w.window, version: harnessVersion() };
    return save();
  }
  // A stop records the tokens counted in the last 5 h, by model.
  let used = null;
  try {
    const ev = readRecentEvents(20000);
    const c = cacheSince(tool, now - 5 * 3600000, ev);
    used = { last5h: usedSince(tool, now - 5 * 3600000, ev), models: c.models };
  } catch {}
  q[tool] = { until: new Date(w.until).toISOString(), why: String(text).slice(0, 160), line, resetKnown: w.resetKnown, window: w.window, at: new Date(now).toISOString(), version: harnessVersion(), ...(confirmed ? { confirmed: `a second start failed the same way within ${CONFIRM_MS / 60000} minutes (first at ${prev.at})` } : {}), ...(flag ? { [flag]: true } : {}), ...(used ? { used } : {}) };
  return save();
}
/** A mark in words, for a hand-back or a session's end. */
export const markText = (key, m) => (m?.suspected
  ? `${key} is not marked out: the session never reached the model (all usage zero), so its line is only suspected; a second such stop within ${CONFIRM_MS / 60000} minutes marks it`
  : `${key} is out until ${m?.until} (${m?.window || 'its own reset time'})`);
/** The marks that stand ({ key, until, line, confirmed }) and the suspected ones ({ key, at, line }), for the status lines. */
export function quotaSummary(now = Date.now()) {
  const q = readJson(QUOTA_FILE, {});
  const out = [];
  const suspected = [];
  for (const [key, m] of Object.entries(q)) {
    if (m?.suspected) { if (now - Date.parse(m.at) <= CONFIRM_MS) suspected.push({ key, at: m.at, line: m.line || m.why || '' }); }
    else if (m && Date.parse(m.until) > now) out.push({ key, until: m.until, line: m.line || m.why || '', confirmed: m.confirmed || null });
  }
  return { out, suspected };
}
/** One line: what is marked out, until when, from which line (unless short), and what is only suspected. '' when nothing. */
export function quotaLine(s = quotaSummary(), { short = false } = {}) {
  const q = (l) => (short ? '' : ` from "${String(l).slice(0, 100)}"`);
  const parts = [...s.out.map((o) => `${o.key} out until ${o.until.slice(5, 16).replace('T', ' ')} UTC${q(o.line)}`), ...s.suspected.map((o) => `${o.key} suspected, not obeyed${q(o.line)}`)];
  return parts.length ? `Quota: ${parts.join('; ')}` : '';
}
/**
 * The key a usage-limit stop is saved under: `tool:model` for a tool that keeps a quota per model (agy runs Gemini
 * models side by side), otherwise the tool; tool-wide errors (auth, binary missing) pass only the tool.
 * STUDIO_QUOTA_MODEL_TOOLS lists the tools with per-model keys (default "agy,gemini"; "all", or "off" for none).
 */
export function quotaKeyFor(tool, model = '', env = process.env) {
  const t = String(tool || '');
  const m = String(model || '').trim();
  if (!t || !m || /^(unknown|custom)$/i.test(m) || t.includes(':') || t === 'custom') return t;
  const list = String(env.STUDIO_QUOTA_MODEL_TOOLS || 'agy,gemini').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (list.includes('off') || list.includes('none')) return t;
  return list.includes('all') || list.includes(t.toLowerCase()) ? `${t}:${m}` : t;
}
export function clearQuota(tool) {
  const q = readJson(QUOTA_FILE, {});
  if (!q[tool]) return false;
  delete q[tool];
  fs.writeFileSync(QUOTA_FILE, `${JSON.stringify(q, null, 2)}\n`);
  return true;
}
/** The tool a provider error names, if it names one (an error printed by another program in this session). */
export function toolNamed(line = '') {
  const l = String(line);
  if (/\bhermes\b/i.test(l)) return 'hermes';
  if (/\bgrokbot\b/i.test(l)) return 'grokbot';
  if (/AGY_ERROR|antigravity|\bagy\b/i.test(l)) return 'agy';
  if (/gemini/i.test(l)) return (readBudget().order || []).includes('gemini') ? 'gemini' : 'agy';
  // A NIM session (aider on NVIDIA's OpenAI-compatible endpoint) is nim's, not codex's.
  if (/integrate\.api\.nvidia|\bnvidia\b|\bnim\b/i.test(l)) return 'nim';
  if (/\bcodex\b|chatgpt|openai/i.test(l)) return 'codex';
  if (/\bclaude\b|anthropic/i.test(l)) return 'claude';
  if (/\bgrok\b|x\.ai\b/i.test(l)) return 'grok';
  if (/\bcursor\b/i.test(l)) return 'cursor';
  return null;
}
/** Drops marks we can't trust (written before 2.26, expired, or quoting another tool's error). Returns what was dropped and what stands. */
export function cleanQuotaMarks(now = Date.now()) {
  const q = readJson(QUOTA_FILE, {});
  const dropped = [];
  const kept = [];
  for (const [tool, m] of Object.entries(q)) {
    if (m?.suspected) {
      if (!(now - Date.parse(m.at) <= CONFIRM_MS)) { delete q[tool]; dropped.push({ tool, why: 'it was only suspected and no second start confirmed it' }); }
      continue;
    }
    const other = toolNamed(m.line || m.why);
    // A tool:model mark is its tool's mark.
    const base = tool.startsWith('custom:') ? tool : tool.split(':')[0];
    const why = Date.parse(m.until) <= now ? 'it had expired' : !m.version ? `it was written by a harness before 2.26 (said: "${String(m.why || '').slice(0, 80)}")` : other && other !== base ? `the error it quoted was ${other}'s, not ${tool}'s` : null;
    if (why) {
      delete q[tool];
      dropped.push({ tool, why });
    } else kept.push({ tool, until: m.until, line: m.line || m.why || '' });
  }
  if (dropped.length) {
    fs.mkdirSync(path.dirname(QUOTA_FILE), { recursive: true });
    fs.writeFileSync(QUOTA_FILE, `${JSON.stringify(q, null, 2)}\n`);
  }
  return { dropped, kept };
}
const AGY_PROBE_PROMPT = 'Reply with the word OK.';
/** agy's probe call: the prompt on stdin; STUDIO_AGY_PROMPT=arg uses `-p <prompt>` as for sessions. */
export const agyProbeArgv = () => (/^(arg|argument|p)$/i.test(process.env.STUDIO_AGY_PROMPT || '')
  ? ['agy', '-p', AGY_PROBE_PROMPT, '--print-timeout', '60s'] : ['agy', '--print-timeout', '60s']);
/** Asks the tool itself ("reply OK") before believing an old mark; an answer clears it. STUDIO_QUOTA_PROBE=off turns it off; STUDIO_<TOOL>_PROBE_CMD replaces the call. */
export function probeTool(tool, { timeoutMs = 90000 } = {}) {
  const custom = process.env[`STUDIO_${String(tool).toUpperCase()}_PROBE_CMD`];
  const argv = custom ? null : { claude: ['claude', '-p', 'Reply with the word OK.', '--output-format', 'json', '--max-turns', '1'], codex: ['codex', 'exec', '--json', ...(process.env.STUDIO_AGENT_MODEL ? ['-m', process.env.STUDIO_AGENT_MODEL] : []), 'Reply with the word OK.'], agy: agyProbeArgv() }[tool];
  if (!custom && !argv) return { ok: null, why: `no probe for ${tool}` };
  // No shell for the tool (harness/launch.mjs): on Windows the prompt reached claude word by word.
  // agy reads the prompt on stdin like a session's kickoff (agy.exe splits -p's text on spaces).
  const input = tool === 'agy' && !argv.includes('-p') ? AGY_PROBE_PROMPT : null;
  const r = custom ? spawnSync(custom, { windowsHide: true, shell: true, encoding: 'utf8', timeout: timeoutMs, cwd: REPO_ROOT }) : spawnAgentSync(argv, { encoding: 'utf8', timeout: timeoutMs, cwd: REPO_ROOT, ...(input === null ? { stdio: ['ignore', 'pipe', 'pipe'] } : { input, stdio: ['pipe', 'pipe', 'pipe'] }) });
  const out = `${r.stdout || ''}\n${r.stderr || ''}`;
  // Only the provider's own limit message counts; a word like "quota" in the answer isn't one.
  const said = limitLine(r.stderr, r.stdout, r.status);
  const limited = Boolean(said);
  const ok = r.status === 0 && !/"is_error"\s*:\s*true/.test(out);
  // A one-word answer does not clear a quota mark (one pool can answer a probe and still refuse a session): the mark goes at
  // its recorded reset, or when a real session on the tool ends without a limit (sessionEndedClean).
  if (!ok && limited) markExhausted(tool, said);
  return { ok, limited, code: r.status, why: ok ? `${tool} answered a one-word probe; its quota mark stays until its reset or a real session ends without a limit` : limited ? `${tool} is really out: ${out.trim().split('\n').pop().slice(0, 160)}` : `${tool} didn't answer (exit ${r.status ?? 'timeout'})` };
}
/** A real session on `tool` ended without a limit error and did work: its quota mark, if any, is cleared. True when one was. */
export function sessionEndedClean(tool, { limited = false, turns = 0 } = {}) {
  return !limited && Number(turns) > 0 && Boolean(quotaMark(tool)) && clearQuota(tool);
}
export const exhaustedUntil = (tool, now = Date.now()) => {
  const q = readJson(QUOTA_FILE, {})[tool];
  return q && Date.parse(q.until) > now ? q.until : null;
};
export const quotaMark = (tool) => readJson(QUOTA_FILE, {})[tool] || null;
/** Until when this tool's model is out: the `tool:model` mark first, then the tool-wide mark. Null when neither stands. */
export const exhaustedFor = (tool, model = '', now = Date.now()) => {
  const m = String(model || '').trim();
  return (m && !String(tool).includes(':') ? exhaustedUntil(`${tool}:${m}`, now) : null) || exhaustedUntil(tool, now);
};
/** The first tool in the order that isn't out of quota, starting from the preferred one. */
export function pickTool(preferred, now = Date.now()) {
  const order = [...new Set([preferred, ...(readBudget().order || [])].filter(Boolean))];
  // An entry may be tool or tool:model; it is out when either it or its tool is marked.
  // A tool cut by its spend budget (harness/spend-budget.mjs) is passed over like one out of quota.
  return order.find((t) => !exhaustedUntil(t, now) && !(t.includes(':') && exhaustedUntil(t.split(':')[0], now)) && !cutFor([t.split(':')[0]])) || null;
}

/**
 * The key a usage limit on a custom command (STUDIO_<ROLE>_CMD, STUDIO_AGENT_CMD ...) is saved under: `custom:<program>`,
 * the program's base name without extension, lower case. For an interpreter (node, python, bash, cmd /c, powershell
 * -File, npx ...) the script it runs names it. Quotes, Windows paths and leading NAME=value settings are handled.
 * Per program, so two custom commands don't hold each other and a launch check can match the mark. Null for an empty command.
 */
const INTERPRETERS = new Set(['node', 'nodejs', 'bun', 'deno', 'python', 'python3', 'py', 'bash', 'sh', 'zsh', 'dash', 'pwsh', 'powershell', 'cmd', 'npx', 'pnpx', 'bunx', 'env', 'call', 'start', 'exec', 'uv', 'uvx', 'ruby', 'perl']);
export function customKey(cmd = '') {
  const words = (String(cmd).match(/"[^"]*"|'[^']*'|\S+/g) || []).map((w) => w.replace(/^["']|["']$/g, ''));
  const base = (w) => String(w).split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat|ps1|sh|mjs|cjs|js|ts|py|rb|pl)$/i, '').replace(/^\.+/, '');
  const setting = (w) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(w);
  // A flag: -x, --x, or cmd.exe's /c (a word starting with / is a path when it has another / or a dot).
  const flag = (w) => /^-/.test(w) || /^\/[^/\\.]*$/.test(w);
  let i = 0;
  while (i < words.length && setting(words[i])) i++;
  let prog = words[i] ? base(words[i]) : '';
  // An interpreter runs the program: skip its flags to the script. -c/-e/--eval/-Command run inline code
  // (the interpreter names it); -m and -File name the module or script next.
  for (let hops = 0; INTERPRETERS.has(prog) && hops < 3; hops++) {
    let j = i + 1;
    let inline = false;
    while (j < words.length && (flag(words[j]) || setting(words[j]))) {
      const w = words[j];
      if (/^(-c|-e|--eval|-Command)$/i.test(w)) { inline = true; break; }
      j++;
      if (/^(-m|-File)$/i.test(w)) break; // the module or the script is the next word
    }
    if (inline || j >= words.length || /^\{/.test(words[j])) break;
    i = j;
    prog = base(words[i]);
  }
  prog = prog.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '');
  return prog ? `custom:${prog}` : null;
}

/**
 * Is this launch stopped by a budget mark? A launch is stopped when any active mark (quota or spend guard) names its
 * tool, its tool:model, its model's family (gemini-3.1-pro-preview -> gemini) or a word of its launch command (a custom
 * command can wrap another tool), or a .studio/credit.json meter for one of those is at its guard.
 * Returns { stopped, by, until, why } (stopped false when nothing applies).
 */
export function budgetStopFor({ tool = '', model = '', cmd = '', keys = [] } = {}, now = Date.now(), env = process.env) {
  // A spend budget at 100% (harness/spend-budget.mjs) cuts new sessions on its tool or key. It is a money cap an owner
  // set, so STUDIO_BUDGET_STOP=off doesn't lift it (raise or resume the budget).
  { const cut = cutFor([tool, ...(keys || [])]); if (cut) return { stopped: true, by: 'spend budget', until: null, why: cut }; }
  if (isOff(env.STUDIO_BUDGET_STOP)) return { stopped: false };
  const names = new Set();
  const add = (x) => { const v = String(x || '').toLowerCase().trim(); if (v && v !== 'unknown' && v !== 'custom') names.add(v); };
  add(tool); add(model); if (tool && model) add(`${tool}:${model}`);
  const fam = String(model || '').toLowerCase().match(/^[a-z]+/); if (fam) add(fam[0]);
  // A launch through a command honours a limit saved for that program (custom:<program>).
  const ck = cmd ? customKey(cmd) : null; if (ck) add(ck);
  const words = String(cmd || '').toLowerCase().split(/[^a-z0-9.:_-]+/).filter(Boolean);
  const hit = (key) => {
    const k = String(key).toLowerCase();
    if (k.includes(':')) return names.has(k);
    return names.has(k) || words.some((w) => w === k || w.startsWith(`${k}-`) || w.endsWith(`/${k}`));
  };
  const q = readJson(QUOTA_FILE, {});
  for (const [key, m] of Object.entries(q)) {
    if (!m || !(Date.parse(m.until) > now)) continue;
    if (hit(key)) return { stopped: true, by: key, until: m.until, why: `${key} is marked out until ${m.until}: ${String(m.why || m.line || '').slice(0, 120)}` };
  }
  const at = 0.95;
  const credit = readJson(path.join(STUDIO_STATE_DIR, 'credit.json'), {});
  for (const [key, c] of Object.entries(credit)) {
    if (!(Number(c?.guard) > 0) || Number(c.used) / Number(c.guard) < at) continue;
    if (hit(key)) return { stopped: true, by: key, until: null, why: `${key} is at ${Math.round((Number(c.used) / Number(c.guard)) * 100)}% of its credit guard` };
  }
  return { stopped: false };
}

/** Per tool: used, the week's tokens if known, the target by now, and a verdict. */
export function budgetStatus(now = Date.now(), events = readRecentEvents(50000)) {
  const b = readBudget();
  const seen = new Set(events.filter((e) => e.type === 'agent.session.end' && e.meta?.tool).map((e) => e.meta.tool));
  const tools = [...new Set([...Object.keys(b.tools || {}), ...seen, ...Object.keys(readJson(QUOTA_FILE, {}))])];
  return tools.map((tool) => {
    const cfg = (b.tools || {})[tool] || {};
    const start = weekStart(cfg, now);
    const used = usedSince(tool, start, events);
    const weekly = Number(cfg.weeklyTokens) || null;
    const elapsed = Math.min(1, (now - start) / (7 * 86400000));
    const target = Math.min(1, Number(cfg.target ?? 1));
    const pct = weekly ? used / weekly : null;
    const targetPct = target * elapsed;
    const verdict = !weekly ? 'unknown' : pct < targetPct - 0.1 ? 'under' : pct > targetPct + 0.1 ? 'over' : 'on';
    const out = exhaustedUntil(tool, now);
    const mark = out ? quotaMark(tool) : null;
    // The short window (Claude's is 5 hours) apart from the week: a stop is usually the short one.
    const recent = usedSince(tool, now - 5 * 3600000, events);
    const cache = cacheSince(tool, start, events);
    const w = cacheReadWeight();
    const when = out ? (Date.parse(out) - now > 20 * 3600000 ? `${out.slice(5, 10)} ${out.slice(11, 16)} UTC` : `${out.slice(11, 16)} UTC`) : '';
    return { tool, used, recent, weekly, pct, targetPct, verdict, cacheRead: cache.cacheRead, cacheWeight: w, models: cache.models, exhaustedUntil: out, quotaLine: mark?.line || mark?.why || null, resets: new Date(start + 7 * 86400000).toISOString(), text: `${tool}${cache.models.length ? ` (${cache.models.join(', ')})` : ''}: ${recent.toLocaleString()} tokens in the last 5 h, ${used.toLocaleString()} this week, cache reads counted at ${w}x (${cache.cacheRead.toLocaleString()} read)${weekly ? ` (${Math.round(pct * 100)}% of ${weekly.toLocaleString()}; target ${Math.round(targetPct * 100)}% by now: ${verdict === 'under' ? 'under, start more lanes' : verdict === 'over' ? 'over, slow down' : 'on track'})` : ' (set --weekly to pace)'}${out ? `; out of quota until ${when}${mark?.used ? ` (it stopped at ${mark.used.last5h.toLocaleString()} counted tokens in the last 5 h${mark.used.models?.length ? `, ${mark.used.models.join(', ')}` : ''})` : ''}${mark?.resetKnown === false ? ` (the provider gave no reset time: ${mark.window || 'the 5-hour window'})` : ''}. The provider said: "${(mark?.line || mark?.why || '').slice(0, 160)}". Wrong? npm run budget -- probe ${tool}` : ''}` };
  });
}

// ---- ccusage (opt-in plugin): Claude Code's own usage log, kept beside the harness's count ----
export const CCUSAGE_FILE = path.join(STUDIO_STATE_DIR, 'ccusage.json');
/** Runs ccusage (plugin on only) and keeps its daily totals per model. */
export function importCcusage({ run = spawnSync, now = Date.now() } = {}) {
  let plugin = null;
  try {
    plugin = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'studio', 'plugins.json'), 'utf8')).plugins.find((p) => p.id === 'ccusage');
  } catch {}
  if (!plugin?.enabled) return { ok: false, message: 'The ccusage plugin is off. Turn it on first: set "enabled": true for ccusage in studio/plugins.json' };
  const custom = process.env.STUDIO_CCUSAGE_CMD;
  const r = custom ? run(custom, { shell: true, encoding: 'utf8', timeout: 120000, cwd: REPO_ROOT }) : run(plugin.ledger.command, plugin.ledger.args, { encoding: 'utf8', timeout: 120000, cwd: REPO_ROOT, shell: process.platform === 'win32' });
  let data;
  try {
    data = JSON.parse(String(r.stdout || '').slice(String(r.stdout || '').indexOf('{')));
  } catch {
    return { ok: false, message: `ccusage gave no JSON (exit ${r.status ?? 'timeout'}).` };
  }
  const days = (data.daily || []).map((d) => ({ date: d.date, input: d.inputTokens || 0, output: d.outputTokens || 0, cacheRead: d.cacheReadTokens || 0, cacheWrite: d.cacheCreationTokens || 0, total: d.totalTokens || 0, models: d.modelsUsed || (d.modelBreakdowns || []).map((m) => m.modelName).filter(Boolean) }));
  const out = { at: new Date(now).toISOString(), source: 'ccusage', days: days.slice(-14) };
  fs.mkdirSync(path.dirname(CCUSAGE_FILE), { recursive: true });
  fs.writeFileSync(CCUSAGE_FILE, `${JSON.stringify(out, null, 2)}\n`);
  return { ok: true, ledger: out };
}

// The command line runs in an async function, not at the top level: other modules import this one and the commands
// below import modules that import those, so a top-level await left the cycle unsettled (exit 13, no output).
if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) (async () => {
  const argv = process.argv.slice(2);
  const flag = flagOf(argv);
  // Spend budgets per tool or key (harness/spend-budget.mjs): set <name> <usd> | clear <name> | resume <name>,
  // each with --by <who> --why "<the owner's order>". `set <tool> --weekly ...` and `clear <tool>` without --by are the quota forms.
  const spendCmd = (argv[0] === 'set' && /^\$?\d+(\.\d+)?$/.test(String(argv[2] || ''))) || argv[0] === 'resume' || (argv[0] === 'clear' && flag('by') && (await import('./spend-budget.mjs')).readBudgets().budgets[argv[1]]);
  if (spendCmd) {
    const r = await (await import('./spend-budget.mjs')).budgetCommand(argv[0], { name: argv[1], usd: argv[2], by: flag('by'), why: flag('why'), since: flag('since') });
    (r.ok ? console.log : console.error)(r.text);
    process.exit(r.ok ? 0 : 1);
  }
  if (argv[0] === 'set') {
    const b = readBudget();
    const t = argv[1];
    if (!t) {
      console.error('npm run budget -- set <tool> --weekly <tokens> --reset <day> [--hour 9] [--target 100%]');
      process.exit(1);
    }
    b.tools = b.tools || {};
    b.tools[t] = { ...(b.tools[t] || {}), ...(flag('weekly') ? { weeklyTokens: Number(flag('weekly')) } : {}), ...(flag('reset') ? { resetDay: flag('reset').toLowerCase() } : {}), ...(flag('hour') ? { resetHour: Number(flag('hour')) } : {}), ...(flag('target') ? { target: Number(String(flag('target')).replace('%', '')) / (String(flag('target')).includes('%') ? 100 : 1) } : {}) };
    saveBudget(b);
  } else if (argv[0] === 'order') {
    const b = readBudget();
    b.order = String(argv[1] || '').split(',').map((s) => s.trim()).filter(Boolean);
    saveBudget(b);
  }
  if (argv[0] === 'probe') {
    const tools = argv[1] ? [argv[1]] : Object.keys(readJson(QUOTA_FILE, {}));
    if (!tools.length) console.log('No tool is marked out of quota.');
    for (const t of tools) console.log(probeTool(t).why);
    process.exit(0);
  }
  if (argv[0] === 'ccusage') {
    const r = importCcusage();
    if (!r.ok) {
      console.error(r.message);
      process.exit(1);
    }
    const d = r.ledger.days.at(-1);
    console.log(d ? `ccusage, ${d.date}: ${d.total.toLocaleString()} tokens (in ${d.input.toLocaleString()}, out ${d.output.toLocaleString()}, cache reads ${d.cacheRead.toLocaleString()}, cache writes ${d.cacheWrite.toLocaleString()}; ${d.models.join(', ') || 'model not named'}). Kept in .studio/ccusage.json beside the harness's own count.` : 'ccusage has no days yet.');
    process.exit(0);
  }
  if (argv[0] === 'clear') {
    console.log(clearQuota(argv[1]) ? `Cleared ${argv[1]}'s quota mark.` : `${argv[1] || '(no tool)'} has no quota mark.`);
    process.exit(0);
  }
  const st = budgetStatus();
  const cap = dailyCap();
  console.log(cap ? `Daily cap: ${cap.toLocaleString()} tokens (input + output + cache reads at ${cacheReadWeight()}x); STUDIO_DAILY_TOKEN_CAP changes it, off turns it off.` : 'Daily cap: off (STUDIO_DAILY_TOKEN_CAP=off).');
  console.log(st.length ? st.map((s) => s.text).join('\n') : 'No tool has reported usage yet. Agents started with npm run agent or npm run studio:start report it.');
  console.log(quotaLine() || 'Quota: no tool is marked out and none is suspected.');
  console.log(`Order when a tool runs out: ${(readBudget().order || []).join(' → ')}`);
  // Spend in dollars per tool and key (Vertex's live usage log too), and each spend budget (none by default).
  try { const sb = await import('./spend-budget.mjs'); await sb.spendPass(); for (const l of await sb.spendLines()) console.log(l); } catch (e) { console.log(`Spend: couldn't be read (${e.message})`); }
})().catch((e) => { console.error(e?.stack || String(e)); process.exit(1); });
