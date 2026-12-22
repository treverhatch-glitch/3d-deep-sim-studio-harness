/**
 * harness/session-load.mjs — 3.70 (b): what a crew session of the `claude` tool loads besides the project's own.
 *
 * By default no user plugin and no personal skill: each start gets --settings .studio/settings/<role>.json with every
 * known plugin id false and every personal skill "off" (the project's skills and the plugins its own
 * .claude/settings.json turns on stay). studio/mcp-roles.json may let a role load more: `{ "<role>": { "mcp": [..],
 * "plugins": ["name@marketplace"], "skills": ["name"], "userSettings": bool }, "*": {...} }`. Of the user's settings
 * file only the keys of enabledPlugins are read. After a session its init record is checked: what still loaded gives
 * one agent.plugins.leak and is known from then on; two leaking starts of a role add --setting-sources project,local
 * ("userSettings": false from the start, true never). docs/RUN-UNATTENDED.md has the whole story.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR, emitEvent } from './event.mjs';
import { writeJson } from './fsafe.mjs';
import { INIT_WITHIN } from './agent-env.mjs';
import { localDate } from './helpers.mjs';

export const SOURCES_WITHOUT_USER = 'project,local';
const LEAKS_BEFORE_FALLBACK = 2;
const isObj = (j) => Boolean(j) && typeof j === 'object' && !Array.isArray(j);
const readObj = (f) => { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return isObj(j) ? j : {}; } catch { return {}; } };
const dirsIn = (d) => {
  try { return fs.readdirSync(d, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; }
};
const roleKey = (role) => String(role || 'any').toLowerCase();
const stateFile = (stateDir) => path.join(stateDir, 'session-load.json');

/** The user's Claude folder: CLAUDE_CONFIG_DIR, else ~/.claude. */
export const claudeHome = (env = process.env) => String(env.CLAUDE_CONFIG_DIR || '').trim() || path.join(os.homedir(), '.claude');

/** Only the keys of enabledPlugins in the user's settings file (never a value, never another setting). */
export function userPluginIds(env = process.env) {
  const ep = readObj(path.join(claudeHome(env), 'settings.json')).enabledPlugins;
  return ep && typeof ep === 'object' && !Array.isArray(ep) ? Object.keys(ep) : [];
}

/** The plugin ids the project's own .claude/settings.json turns on: the project's, never a user plugin. */
function projectPluginIds(root) {
  const ep = readObj(path.join(root, '.claude', 'settings.json')).enabledPlugins;
  return ep && typeof ep === 'object' ? Object.keys(ep).filter((k) => ep[k] === true) : [];
}

/** What studio/mcp-roles.json lets `role` load: { plugins, skills, userSettings (true, false or null) }. */
export function roleLoad(root, role) {
  const j = readObj(path.join(root, 'studio', 'mcp-roles.json'));
  const own = j[roleKey(role)];
  const all = j['*'];
  const list = (k) => [own, all].flatMap((x) => (x && !Array.isArray(x) && Array.isArray(x[k]) ? x[k].map(String) : []));
  const flag = [own, all].map((x) => (x && typeof x.userSettings === 'boolean' ? x.userSettings : null)).find((x) => x !== null);
  return { plugins: new Set(list('plugins')), skills: new Set(list('skills')), userSettings: flag ?? null };
}

const allows = (set, id) => set.has('*') || set.has(id) || set.has(String(id).split('@')[0]);

/** A plugin that is part of the program (source <name>@builtin): never switched off, never a leak. */
export const isBuiltin = (id) => /@builtin$/i.test(String(id || ''));
/** The prefix of the skills the account syncs (they belong to no entry in the init record's plugins). */
export const ACCOUNT_PREFIX = 'anthropic-skills:';

/**
 * A plugin's id from an init record's entry ({ name, path, source, version }): its source, which is the id
 * (name@marketplace, name@synced, name@builtin); without one, the name when it has an @, else from its folder
 * (plugins/cache/<marketplace>/<plugin>/<version>, plugins/synced/), else the bare name.
 */
export function pluginIdOf(p) {
  const source = String((p && typeof p === 'object' && p.source) || '').trim();
  if (source.includes('@')) return source;
  const name = String((p && typeof p === 'object' ? p.name : p) || '').trim();
  if (!name || name.includes('@')) return name;
  const where = String(p?.path || '');
  const m = /plugins[\\/]cache[\\/]([^\\/]+)[\\/]([^\\/]+)[\\/]/.exec(where);
  if (m) return `${m[2]}@${m[1]}`;
  return /plugins[\\/]synced[\\/]/.test(where) ? `${name}@synced` : name;
}

/** The session's init record (within its first records), or null. */
export function initRecord(log) {
  let n = 0;
  for (const line of String(log || '').split(/\r?\n/)) {
    if (!line.trim().startsWith('{')) continue;
    let o = null;
    try { o = JSON.parse(line); } catch { continue; }
    if (o?.type === 'system' && o.subtype === 'init') return o;
    if ((n += 1) >= INIT_WITHIN) return null;
  }
  return null;
}

const arr = (x) => (Array.isArray(x) ? x : []);
const personalSet = (env, state = {}) => new Set([...dirsIn(path.join(claudeHome(env), 'skills')), ...arr(state.skills)].map(String));

/**
 * A skill's kind: account (anthropic-skills:), plugin (another prefix), project (a folder of that name under the
 * working directory's .claude/skills), personal (one under the user's skills folder), bundled (the program's: the rest).
 */
export function skillKind(name, { projectSkills, personal }) {
  const s = String(name);
  if (s.startsWith(ACCOUNT_PREFIX)) return 'account';
  if (s.includes(':')) return 'plugin';
  if (projectSkills.has(s)) return 'project';
  return personal.has(s) ? 'personal' : 'bundled';
}

/** The project's skill folders, under the init record's working directory (else the studio's root). */
const skillDirs = (dir) => dirsIn(path.join(dir, '.claude', 'skills'));
const projectSkillsOf = (o, root) => new Set([...skillDirs(String(o?.cwd || root)), ...skillDirs(root)]);

/** meta.loaded: counts from the init record ({ tools, mcpTools, skills, skillsBy, plugins, slashCommands, agents }), or null. */
export function loadedCounts(log, { root = REPO_ROOT, env = process.env, state = {} } = {}) {
  const o = initRecord(log);
  if (!o) return null;
  const tools = arr(o.tools).map(String);
  const mcpTools = tools.filter((t) => t.startsWith('mcp__')).length;
  const by = { project: 0, personal: 0, plugin: 0, account: 0, bundled: 0 };
  const ctx = { projectSkills: projectSkillsOf(o, root), personal: personalSet(env, state) };
  for (const s of arr(o.skills)) by[skillKind(s, ctx)] += 1;
  const n = (x) => arr(x).length;
  const rest = { plugins: n(o.plugins), slashCommands: n(o.slash_commands), agents: n(o.agents) };
  return { tools: tools.length, mcpTools, skills: n(o.skills), skillsBy: by, ...rest };
}

/** What may and may not load for `role`: { cfg, disable: [plugin ids], hide: [skill names], state }. */
function plan({ root, stateDir, role, env }) {
  const cfg = { ...roleLoad(root, role), key: roleKey(role) };
  const state = readObj(stateFile(stateDir));
  const project = new Set(projectPluginIds(root));
  const projectSkills = new Set(dirsIn(path.join(root, '.claude', 'skills')));
  const known = new Set([...arr(state.plugins), ...userPluginIds(env)].map(String).filter(Boolean));
  const disable = [...known].filter((id) => id.includes('@') && !isBuiltin(id) && !project.has(id) && !allows(cfg.plugins, id)).sort();
  const personal = personalSet(env, state);
  const hide = [...personal].filter((s) => s && !projectSkills.has(s) && !allows(cfg.skills, s)).sort();
  return { cfg, state, disable, hide, project, projectSkills, personal };
}

/**
 * The arguments a claude start adds: --settings <the role's file>, and --setting-sources project,local when the role's
 * "userSettings" is false, or after two leaking starts unless it is true. Never --disable-slash-commands (it would
 * drop the project's skills too). Account skills are hidden by their full name: the documentation does not promise it.
 */
export function roleSettingsArgs({ root = REPO_ROOT, stateDir = STUDIO_STATE_DIR, role = null, env = process.env, bundled = [] } = {}) {
  const p = plan({ root, stateDir, role, env });
  const doc = {
    enabledPlugins: Object.fromEntries(p.disable.map((id) => [id, false])),
    // bundled: the program's own skills the crew has no use for (session-tools.mjs); a project's skill of that name stays on.
    skillOverrides: Object.fromEntries([...p.hide, ...bundled.filter((s) => !p.projectSkills.has(s) && !allows(p.cfg.skills, s))]
      .map((s) => [s, 'off'])),
  };
  const file = path.join(stateDir, 'settings', `${roleKey(role).replace(/[^\w.-]/g, '_')}.json`);
  try { writeJson(file, doc); } catch { return []; }
  return ['--settings', file, ...(fallbackOn(p) ? ['--setting-sources', SOURCES_WITHOUT_USER] : [])];
}
const fallbackOn = (p) => p.cfg.userSettings === false || (p.cfg.userSettings !== true && leaksOf(p) >= LEAKS_BEFORE_FALLBACK);
const leaksOf = (p) => Number(p.state.leaks?.[p.cfg.key]) || 0;

/** What leaked in an init record: { plugins: [ids], skills: [names], kinds: { plugins, personal, account } }. */
function leakedIn(o, p, root) {
  const ids = arr(o.plugins).map(pluginIdOf).filter(Boolean);
  const plugins = [...new Set(ids.filter((id) => !isBuiltin(id) && !p.project.has(id) && !allows(p.cfg.plugins, id)))];
  const ctx = { projectSkills: projectSkillsOf(o, root), personal: p.personal };
  const offList = (s) => ['personal', 'account'].includes(skillKind(s, ctx)) && !allows(p.cfg.skills, s);
  const skills = [...new Set(arr(o.skills).map(String).filter(offList))];
  const account = skills.filter((s) => s.startsWith(ACCOUNT_PREFIX)).length;
  return { plugins, skills, kinds: { plugins: plugins.length, personal: skills.length - account, account } };
}

const say = (emit, e) => { try { emit(e); } catch { /* an event, never a blocker */ } };
const kindsText = (c) => [[c.plugins, 'plugin(s)'], [c.personal, 'personal skill(s)'], [c.account, 'account skill(s)']]
  .filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ');

/**
 * Checks a finished session's init record against its role's list: { loaded, plugins, skills } (what leaked). A leak
 * is one agent.plugins.leak and is remembered; the second leaking start of a role turns its user settings off. Once
 * that ladder is done (the fallback is on, or two leaks with "userSettings": true), what still loads is said once a
 * day in agent.plugins.cannot_turn_off and nothing escalates further.
 */
export function verifyLoad(o0 = {}) {
  const { log, role = null, agent = null, task = null, root = REPO_ROOT, stateDir = STUDIO_STATE_DIR } = o0;
  const { env = process.env, emit = emitEvent } = o0;
  const o = initRecord(log);
  if (!o) return { loaded: null, plugins: [], skills: [] };
  const k = roleKey(role);
  const p = plan({ root, stateDir, role, env });
  const loaded = loadedCounts(log, { root, env, state: p.state });
  const { plugins, skills, kinds } = leakedIn(o, p, root);
  if (!plugins.length && !skills.length) return { loaded, plugins, skills };
  const st = p.state;
  const done = fallbackOn(p) || leaksOf(p) >= LEAKS_BEFORE_FALLBACK;
  const starts = done ? leaksOf(p) : leaksOf(p) + 1;
  const add = (key, xs) => [...new Set([...arr(st[key]), ...xs])];
  const day = localDate();
  const tell = done && st.cannot?.[k] !== day;
  const next = { ...st, plugins: add('plugins', plugins), skills: add('skills', skills), leaks: { ...(st.leaks || {}), [k]: starts } };
  if (tell) next.cannot = { ...(st.cannot || {}), [k]: day };
  try { writeJson(stateFile(stateDir), next); } catch { /* the event still says it */ }
  const who = agent || 'a session';
  if (done) {
    const how = fallbackOn(p) ? `with --setting-sources ${SOURCES_WITHOUT_USER}` : `with "userSettings": true for ${k}`;
    const msg = `${k} sessions still load ${kindsText(kinds)} ${how}: the harness cannot turn them off (said once a day)`;
    const meta = { role: k, counts: kinds, plugins, skills };
    if (tell) say(emit, { type: 'agent.plugins.cannot_turn_off', agent: who, to: 'human', status: 'warn', msg: msg.slice(0, 600), meta });
    return { loaded, plugins, skills };
  }
  const what = [plugins.length ? `plugin(s) ${plugins.join(', ')}` : '', skills.length ? `skill(s) ${skills.join(', ')}` : '']
    .filter(Boolean).join('; ');
  const msg = `${who} (${k}) loaded ${what}, which its role's list in studio/mcp-roles.json does not allow; `
    + 'they are switched off from its next start';
  const meta = { role: k, plugins, skills, counts: kinds, starts };
  const ev = { type: 'agent.plugins.leak', agent: who, task: task || undefined, to: 'producer', status: 'warn' };
  say(emit, { ...ev, msg: msg.slice(0, 600), meta });
  if (starts === LEAKS_BEFORE_FALLBACK && p.cfg.userSettings !== true) {
    const off = `${k} sessions start with --setting-sources ${SOURCES_WITHOUT_USER} from now on (no user settings): `
      + `two starts still loaded what --settings turned off. "userSettings": true for ${k} in studio/mcp-roles.json stops this`;
    say(emit, { type: 'agent.plugins.user_settings_off', agent: who, to: 'human', status: 'warn', msg: off, meta: { role: k, starts } });
  }
  return { loaded, plugins, skills };
}

/** The launcher's one call at a session's end: meta.loaded for a claude session (null otherwise), its leaks checked. */
export function sessionLoad({ agent, role, tool, log, task = null, stateDir = STUDIO_STATE_DIR, emit = emitEvent }) {
  if (tool !== 'claude') return null;
  // The counts are read first and by themselves: an error while checking for leaks must not drop meta.loaded (it did, silently:
  // every session end lacked it, so "0 leaks" was said of sessions nobody had looked at).
  let loaded = null; let why = '';
  const first = (e) => String(e?.message || e).split('\n')[0].slice(0, 160);
  try { loaded = loadedCounts(log); } catch (e) {
    why = `the init record could not be counted: ${first(e)}`;
    try { loaded = plainCounts(log); } catch { /* said below */ }
  }
  try {
    const v = verifyLoad({ log, role, agent, task });
    if (v.loaded) loaded = v.loaded;
  } catch (e) { why ||= `the leak check failed: ${first(e)}`; }
  if (!loaded) why ||= `no init record in its first ${INIT_WITHIN} records`;
  if (why) loadUnverified({ role, agent, why, log, stateDir, emit });
  return loaded;
}

/** The init record's counts with no reading of the studio's files: what is left when loadedCounts cannot run. */
function plainCounts(log) {
  const o = initRecord(log);
  if (!o) return null;
  const tools = arr(o.tools).map(String);
  return {
    tools: tools.length, mcpTools: tools.filter((t) => t.startsWith('mcp__')).length, skills: arr(o.skills).length,
    plugins: arr(o.plugins).length, slashCommands: arr(o.slash_commands).length, agents: arr(o.agents).length,
  };
}

/** The first `n` record types of a session log ("system/init", "assistant" ...; "text" for a line that is not a record). */
export function recordTypes(log, n = 20) {
  const out = [];
  for (const line of String(log || '').split(/\r?\n/)) {
    if (out.length >= n) break;
    const t = line.trim();
    if (!t) continue;
    if (!t.startsWith('{')) { out.push('text'); continue; }
    try { const o = JSON.parse(t); out.push(`${o?.type || '?'}${o?.subtype ? `/${o.subtype}` : ''}`); } catch { out.push('not-json'); }
  }
  return out;
}

/** agent.load.unverified, once per role per day: what loaded in this role's sessions is not known, so no "0 leaks" may be said of them. */
function loadUnverified({ role, agent, why, log, stateDir, emit }) {
  const k = roleKey(role);
  const day = localDate();
  try {
    const st = readObj(stateFile(stateDir));
    if (st.unverified?.[k] === day) return;
    writeJson(stateFile(stateDir), { ...st, unverified: { ...(st.unverified || {}), [k]: day } });
  } catch { /* the event still says it */ }
  const types = recordTypes(log, 20);
  const said = `what ${k} sessions load could not be verified: ${why}. `
    + `First record types: ${types.join(', ') || 'none'} (said once a day per role)`;
  emit({
    type: 'agent.load.unverified', agent: agent || 'launcher', to: 'producer', status: 'warn',
    msg: said.slice(0, 600), meta: { role: k, why, types },
  });
}
