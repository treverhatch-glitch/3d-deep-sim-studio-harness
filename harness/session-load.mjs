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

/**
 * A plugin's id (name@origin) from an init record's entry ({ name, path } or a name): the name when it has an @, else
 * from its folder (plugins/cache/<marketplace>/<plugin>/<version>, plugins/synced/), else the bare name.
 */
export function pluginIdOf(p) {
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

/** meta.loaded: counts from the init record, or null without one. */
export function loadedCounts(log) {
  const o = initRecord(log);
  if (!o) return null;
  const arr = (x) => (Array.isArray(x) ? x : []);
  const tools = arr(o.tools).map(String);
  const mcpTools = tools.filter((t) => t.startsWith('mcp__')).length;
  const n = (x) => arr(x).length;
  return { tools: tools.length, mcpTools, skills: n(o.skills), plugins: n(o.plugins), slashCommands: n(o.slash_commands) };
}

/** What may and may not load for `role`: { cfg, disable: [plugin ids], hide: [skill names], state }. */
function plan({ root, stateDir, role, env }) {
  const cfg = roleLoad(root, role);
  const state = readObj(stateFile(stateDir));
  const project = new Set(projectPluginIds(root));
  const projectSkills = new Set(dirsIn(path.join(root, '.claude', 'skills')));
  const past = (k) => (Array.isArray(state[k]) ? state[k] : []);
  const known = new Set([...past('plugins'), ...userPluginIds(env)].map(String).filter(Boolean));
  const disable = [...known].filter((id) => id.includes('@') && !project.has(id) && !allows(cfg.plugins, id)).sort();
  const personal = new Set([...dirsIn(path.join(claudeHome(env), 'skills')), ...past('skills')].map(String));
  const hide = [...personal].filter((s) => s && !projectSkills.has(s) && !allows(cfg.skills, s)).sort();
  return { cfg, state, disable, hide, project, projectSkills, personal };
}

/**
 * The arguments a claude start adds: --settings <the role's file>, and --setting-sources project,local when the role's
 * "userSettings" is false, or after two leaking starts unless it is true. Never --disable-slash-commands (it would
 * drop the project's skills too).
 */
export function roleSettingsArgs({ root = REPO_ROOT, stateDir = STUDIO_STATE_DIR, role = null, env = process.env } = {}) {
  const p = plan({ root, stateDir, role, env });
  const doc = {
    enabledPlugins: Object.fromEntries(p.disable.map((id) => [id, false])),
    skillOverrides: Object.fromEntries(p.hide.map((s) => [s, 'off'])),
  };
  const file = path.join(stateDir, 'settings', `${roleKey(role).replace(/[^\w.-]/g, '_')}.json`);
  try { writeJson(file, doc); } catch { return []; }
  const leaks = Number(p.state.leaks?.[roleKey(role)]) || 0;
  const noUser = p.cfg.userSettings === false || (p.cfg.userSettings !== true && leaks >= LEAKS_BEFORE_FALLBACK);
  return ['--settings', file, ...(noUser ? ['--setting-sources', SOURCES_WITHOUT_USER] : [])];
}

/**
 * Checks a finished session's init record against its role's list: { loaded, plugins, skills } (what leaked). A leak
 * is one agent.plugins.leak and is remembered; the second leaking start of a role turns its user settings off.
 */
export function verifyLoad(o0 = {}) {
  const { log, role = null, agent = null, task = null, root = REPO_ROOT, stateDir = STUDIO_STATE_DIR } = o0;
  const { env = process.env, emit = emitEvent } = o0;
  const o = initRecord(log);
  if (!o) return { loaded: null, plugins: [], skills: [] };
  const p = plan({ root, stateDir, role, env });
  const ids = (Array.isArray(o.plugins) ? o.plugins : []).map(pluginIdOf).filter(Boolean);
  const plugins = [...new Set(ids.filter((id) => !p.project.has(id) && !allows(p.cfg.plugins, id)))];
  const names = (Array.isArray(o.skills) ? o.skills : []).map(String);
  const skills = [...new Set(names.filter((s) => p.personal.has(s) && !p.projectSkills.has(s) && !allows(p.cfg.skills, s)))];
  const loaded = loadedCounts(log);
  if (!plugins.length && !skills.length) return { loaded, plugins, skills };
  const k = roleKey(role);
  const st = p.state;
  const starts = (Number(st.leaks?.[k]) || 0) + 1;
  const add = (key, xs) => [...new Set([...(Array.isArray(st[key]) ? st[key] : []), ...xs])];
  const next = { ...st, plugins: add('plugins', plugins), skills: add('skills', skills), leaks: { ...(st.leaks || {}), [k]: starts } };
  try { writeJson(stateFile(stateDir), next); } catch { /* the event still says it */ }
  const what = [plugins.length ? `plugin(s) ${plugins.join(', ')}` : '', skills.length ? `personal skill(s) ${skills.join(', ')}` : '']
    .filter(Boolean).join('; ');
  const who = agent || 'a session';
  try {
    const msg = `${who} (${k}) loaded ${what}, which its role's list in studio/mcp-roles.json does not allow; `
      + 'they are switched off from its next start';
    const meta = { role: k, plugins, skills, starts };
    emit({ type: 'agent.plugins.leak', agent: who, task: task || undefined, to: 'producer', status: 'warn', msg: msg.slice(0, 600), meta });
  } catch { /* an event, never a blocker */ }
  if (starts === LEAKS_BEFORE_FALLBACK && p.cfg.userSettings !== true) {
    try {
      const msg = `${k} sessions start with --setting-sources ${SOURCES_WITHOUT_USER} from now on (no user settings): `
        + `two starts still loaded what --settings turned off. "userSettings": true for ${k} in studio/mcp-roles.json stops this`;
      emit({ type: 'agent.plugins.user_settings_off', agent: who, to: 'human', status: 'warn', msg, meta: { role: k, starts } });
    } catch { /* an event, never a blocker */ }
  }
  return { loaded, plugins, skills };
}

/** The launcher's one call at a session's end: meta.loaded for a claude session (null otherwise), its leaks checked. */
export function sessionLoad({ agent, role, tool, log, task = null }) {
  if (tool !== 'claude') return null;
  try { return verifyLoad({ log, role, agent, task }).loaded; } catch { return null; }
}
