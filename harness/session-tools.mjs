/**
 * harness/session-tools.mjs — a crew session of the `claude` program loads only what its role uses. Every tool, skill and
 * server that loads is sent again with each step of the session. Measured on Claude Code 2.1.354 (qa/verify-session-tools.mjs
 * reads what the program really sends): the fixed part of a request falls from about 52,000 characters to 25,000.
 *   leanArgs({ role, root, stateDir })   ['--tools', '...'], or [] when the installed program does not know the flag
 *   BUNDLED_SKILLS                       the program's own skills, off for the crew (session-load.mjs writes them)
 * studio/mcp-roles.json may give a role more: { "<role>" or "*": { "tools": ["Agent"], "skills": ["code-review"] } }.
 * STUDIO_AGENT_CLEAN=off switches all of it off.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT, STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { spawnAgentSync } from './launch.mjs';

/** Reading, changing and running files. ToolSearch loads a server's tools when one is needed, not before. */
const CORE = ['Bash', 'PowerShell', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Skill', 'ToolSearch'];
const WEB = ['WebSearch', 'WebFetch'];
const LOOKS_OUTSIDE = new Set(['rnd', 'reference-scout', 'director', 'producer', 'planner', 'art-director', 'artist', 'art', 'asset-3d',
  'human']);
/** The project's own skills stay on; these come with the program and are about using the program. */
export const BUNDLED_SKILLS = Object.freeze(['deep-research', 'dataviz', 'update-config', 'keybindings-help', 'verify', 'debug',
  'code-review',
  'simplify', 'batch', 'fewer-permission-prompts', 'doctor', 'loop', 'claude-api', 'workflow-authoring', 'run', 'run-skill-generator',
    'plugin-authoring']);

/** The built-in tools of a role: the core, the web for the roles that look things up, and what the studio's file adds. */
export function toolsOf(role, root = REPO_ROOT) {
  const own = readJson(path.join(root, 'studio', 'mcp-roles.json'), {}) || {};
  const key = String(role || 'any').toLowerCase();
  const more = [own[key], own['*']].flatMap((x) => (Array.isArray(x?.tools) ? x.tools.map(String) : []));
  return [...new Set([...CORE, ...(LOOKS_OUTSIDE.has(key) ? WEB : []), ...more])].filter((t) => /^\w+$/.test(t));
}

/** Does the installed program know --tools? Asked once a day: an unknown flag would stop every session from starting. */
export function knowsTools({ stateDir = STUDIO_STATE_DIR, now = Date.now(), ask = spawnAgentSync } = {}) {
  const file = path.join(stateDir, 'claude-flags.json');
  const kept = readJson(file, null);
  if (kept && now - kept.at < 86400000 && now >= kept.at) return kept.tools === true;
  const r = ask(['claude', '--help'], { encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  const tools = r?.status === 0 && /^\s*--tools\b/m.test(String(r.stdout || ''));
  try { fs.mkdirSync(stateDir, { recursive: true }); writeJson(file, { at: now, tools }); } catch { /* asked again next time */ }
  return tools;
}

export function leanArgs({ role = null, root = REPO_ROOT, stateDir = STUDIO_STATE_DIR, ask } = {}) {
  return knowsTools({ stateDir, ...(ask ? { ask } : {}) }) ? ['--tools', toolsOf(role, root).join(',')] : [];
}
