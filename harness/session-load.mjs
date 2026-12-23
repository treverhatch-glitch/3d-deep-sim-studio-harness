/**
 * harness/session-load.mjs — what a crew session of the `claude` tool loads besides the project's own.
 *
 * By default no user plugin and no personal skill: each start gets --settings .studio/settings/<role>.json with every
 * known plugin id false and every personal skill "off" (the project's skills and the plugins its own
 * .claude/settings.json turns on stay). studio/mcp-roles.json may let a role load more: `{ "<role>": { "mcp": [..],
 * "plugins": ["name@marketplace"], "skills": ["name"], "userSettings": bool }, "*": {...} }`. Of the user's settings
 * file only the keys of enabledPlugins are read. After a session its init record is checked: what still loaded gives
 * one agent.plugins.leak and is known from then on; two leaking starts of a role add --setting-sources project,local
 * ("userSettings": false from the start, true never). docs/RUNNING.md has the whole story.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';
import { writeJson } from './fsafe.mjs';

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
const arr = (x) => (Array.isArray(x) ? x : []);
const personalSet = (env, state = {}) => new Set([...dirsIn(path.join(claudeHome(env), 'skills')), ...arr(state.skills)].map(String));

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

