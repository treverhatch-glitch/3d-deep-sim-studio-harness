/**
 * harness/session-cost.mjs — 3.70 (b): what a session costs before it does anything, by role.
 *
 *   npm run agent -- cost [--role <role>]
 *
 * From agent.session.end events: the median first-call total (meta.firstCall.total: the tokens of the session's first
 * request) over the last 24 hours against the last 7 days, and what the latest session of the role loaded
 * (meta.loaded: tools, MCP tools, skills, plugins, slash commands, counted from its init record). The daily digest has
 * the same line per role.
 */
import { readRecentEvents } from './event.mjs';
import { median } from './helpers.mjs';

const DAY = 86400000;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One row per role: { role, day: { median, n }, week: { median, n }, loaded }. */
export function costRows(events, now = Date.now(), role = null) {
  const by = new Map();
  for (const e of events || []) {
    if (e?.type !== 'agent.session.end' || !Number.isFinite(e.meta?.firstCall?.total)) continue;
    const at = Date.parse(e.ts) || 0;
    if (at < now - 7 * DAY || at > now + DAY) continue;
    const r = String(e.meta.role || 'unknown');
    if (role && r !== role) continue;
    const row = by.get(r) || { role: r, day: [], week: [], loaded: null, loadedAt: 0 };
    row.week.push(e.meta.firstCall.total);
    if (at >= now - DAY) row.day.push(e.meta.firstCall.total);
    if (e.meta.loaded && at >= row.loadedAt) { row.loaded = e.meta.loaded; row.loadedAt = at; }
    by.set(r, row);
  }
  const m = (xs) => ({ median: xs.length ? Math.round(median(xs)) : null, n: xs.length });
  return [...by.values()].sort((a, b) => a.role.localeCompare(b.role))
    .map((r) => ({ role: r.role, day: m(r.day), week: m(r.week), loaded: r.loaded }));
}

/** "loaded 54 tools (12 MCP), 9 skills (5 project, 4 bundled), 0 plugins, 30 slash commands, 3 agents", or ''. */
export function loadedText(l) {
  if (!l) return '';
  const n = (k) => (Number.isFinite(l[k]) ? l[k] : 0);
  const kinds = l.skillsBy && typeof l.skillsBy === 'object' ? Object.entries(l.skillsBy) : [];
  const by = kinds.filter(([, v]) => v > 0).map(([k, v]) => `${v} ${k}`).join(', ');
  return `loaded ${plural(n('tools'), 'tool')} (${n('mcpTools')} MCP), ${plural(n('skills'), 'skill')}${by ? ` (${by})` : ''}, `
    + `${plural(n('plugins'), 'plugin')}, ${plural(n('slashCommands'), 'slash command')}, ${plural(n('agents'), 'agent')}`;
}

const rowLine = (r) => {
  const day = r.day.n ? `median ${r.day.median} tokens in the last 24 h (${r.day.n})` : 'no session in the last 24 h';
  return `first call, ${r.role}: ${day} against ${r.week.median} over 7 days (${r.week.n})${r.loaded ? `; ${loadedText(r.loaded)}` : ''}`;
};

/** The digest's lines: one per role with a first call in 7 days. */
export const costDigestLines = (events, now = Date.now()) => costRows(events, now).map(rowLine);

/** `agent cost [--role <r>]`: prints the rows; returns the exit code. */
export function costCli(argv = [], { events = null, now = Date.now(), log = console.log } = {}) {
  const i = argv.indexOf('--role');
  const role = i >= 0 && argv[i + 1] ? String(argv[i + 1]).toLowerCase() : null;
  const rows = costRows(events || readRecentEvents(20000), now, role);
  if (!rows.length) { log(`No session end with a first call in 7 days${role ? ` for ${role}` : ''}.`); return 0; }
  log('What a session costs before it does anything (first call, total tokens), and what it loaded:');
  for (const r of rows) log(`  ${rowLine(r)}`);
  return 0;
}
