/**
 * harness/agent-env.mjs — what a launched agent's process may see of the environment, and whose name is an agent's.
 * A session gets the system's basics, the studio's settings and the keys of its own tool: never another tool's, never the owner's key or
 * webhook, never a key only the harness calls with (VERTEX_API_KEY). STUDIO_AGENT_ENV_PASS and STUDIO_<ROLE>_ENV name more.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isOff, roleKey } from './helpers.mjs';

const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASICS = new RegExp(
  `^(${[
    'PATH|PATHEXT|HOME|USER|USERNAME|LOGNAME|SHELL|TERM|COLORTERM|LANG|LANGUAGE|LC_[A-Z]+|TZ|TMP|TEMP|TMPDIR|PWD|CI|EDITOR|VISUAL',
    'SystemRoot|SystemDrive|ComSpec|WINDIR|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|APPDATA|LOCALAPPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH',
    'ProgramFiles|ProgramFiles\\(x86\\)|ProgramData|CommonProgramFiles|PUBLIC|XDG_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS',
    'HTTPS?_PROXY|NO_PROXY|ALL_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|REQUESTS_CA_BUNDLE|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)',
  ].join('|')})$`,
  'i',
);
const STUDIO = /^(STUDIO_|AGENT_|NODE_|npm_|BLENDER)/;
const NEVER = /^(STUDIO_OWNER_KEY|STUDIO_REPORT_WEBHOOK)$/;
const TOOL_KEYS = {
  claude: /^(ANTHROPIC_|CLAUDE_)/,
  codex: /^(OPENAI_|CODEX_)/,
  grok: /^(XAI_|GROK_)/,
  cursor: /^CURSOR_/,
  gemini: /^(GEMINI_|GOOGLE_)/,
};
/** Keys only the harness calls with: no session gets them, not even through STUDIO_AGENT_ENV=full. */
export const PROXY_HELD = Object.freeze(['VERTEX_API_KEY']);
/** Whose keys a program of your own (tool "custom") needs: its model's family says it. */
const FAMILY = [
  [/^(claude|anthropic)/i, 'claude'],
  [/^(gpt|o\d|codex|openai)/i, 'codex'],
  [/^(grok|xai)/i, 'grok'],
  [/^(gemini|google)/i, 'gemini'],
];
const names = (v) =>
  String(v || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

/** The environment a launched agent gets. extra: what the launcher sets for this session. */
export function agentEnv({ tool = null, role = null, model = null, extra = {}, env = process.env } = {}) {
  const all = /^full$/i.test(env.STUDIO_AGENT_ENV || '');
  const pass = new Set([...names(env.STUDIO_AGENT_ENV_PASS), ...names(env[`STUDIO_${roleKey(role)}_ENV`])]);
  const known = String(tool || '').toLowerCase();
  const t = TOOL_KEYS[known] ? known : FAMILY.find(([re]) => re.test(String(model || '')))?.[1] || known;
  const mine = (k) => all || pass.has(k) || (!NEVER.test(k) && (BASICS.test(k) || STUDIO.test(k) || TOOL_KEYS[t]?.test(k)));
  const out = Object.fromEntries(Object.entries(env).filter(([k, v]) => v !== undefined && mine(k)));
  Object.assign(out, extra);
  for (const k of Object.keys(out)) if (PROXY_HELD.includes(k.toUpperCase())) delete out[k];
  // A clean Claude session does not fetch the vendor's hosted connectors.
  if (t === 'claude' && agentClean(env)) out.ENABLE_CLAUDEAI_MCP_SERVERS = 'false';
  return out;
}
/** STUDIO_AGENT_CLEAN: 'strict', 'on' (unset, or any word but strict and the off words), or null (off). */
export const agentClean = (env = process.env) => {
  const v = String(env.STUDIO_AGENT_CLEAN ?? '').trim();
  return /^strict$/i.test(v) ? 'strict' : isOff(v) ? null : 'on';
};

/** The servers studio/mcp-roles.json gives a role (its own and "*"), or null with no usable file. */
function roleServers(root, role) {
  let j = null;
  try {
    j = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'mcp-roles.json'), 'utf8'));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  // A role's entry is its servers (an array) or what it may load ({ mcp, plugins, skills, userSettings }).
  const list = (k) => {
    const v = Array.isArray(j[k]?.mcp) ? j[k].mcp : j[k];
    return Array.isArray(v) ? v.map(String) : [];
  };
  return new Set([...list(String(role || '').toLowerCase()), ...list('*')]);
}
/**
 * The MCP file a clean session is given: the project's .mcp.json, or a copy of it with only the servers studio/mcp-roles.json and
 * STUDIO_<ROLE>_MCP_ALLOW give this role, or an empty one. The project's file is never written.
 */
export function cleanMcp({ root, stateDir, role = null, env = process.env }) {
  const allow = names(env[`STUDIO_${roleKey(role)}_MCP_ALLOW`]);
  const file = path.join(root, '.mcp.json');
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const m = doc.mcpServers;
    if (m && typeof m === 'object' && !Array.isArray(m)) {
      const want = roleServers(root, role);
      if (!want) return { file, servers: [...Object.keys(m), ...allow] };
      const keep = Object.fromEntries(Object.entries(m).filter(([k]) => want.has(k) || allow.includes(k)));
      const copy = path.join(stateDir, 'mcp', `${String(role || 'any').replace(/[^\w.-]/g, '_')}.json`);
      const text = `${JSON.stringify({ ...doc, mcpServers: keep }, null, 2)}\n`;
      // Written only when it differs: a rewrite while a session starts is a file it can read empty.
      if (!fs.existsSync(copy) || fs.readFileSync(copy, 'utf8') !== text) {
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.writeFileSync(copy, text);
      }
      return { file: copy, servers: [...Object.keys(keep), ...allow.filter((x) => !(x in keep))] };
    }
  } catch {
    /* no file, or one that does not parse: an empty one */
  }
  const empty = path.join(stateDir, 'mcp-empty.json');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(empty, '{"mcpServers":{}}\n');
  return { file: empty, servers: allow };
}

/** Role, tool and model words: a name that starts with one is an agent's (builder-s3, claude-a, opus-bot). */
export const AGENTISH =
  /^(prod|producer|director|builder|rnd|qa|qa-playtester|playtester|reviewer|planner|art|artist|scout|designer|balancer|agent|watch|supervisor|launcher|unknown|codex|claude|gemini|agy|gpt|grok|opus|sonnet|haiku|cursor|aider|hermes|nim|sound|composer|writer)\b/i;
/** Is this an agent's name, not a person's? Also one a session used. Nobody named: yes. */
export function agentLikeName(name, { stateDir = path.join(HARNESS_ROOT, '.studio') } = {}) {
  const who = String(name || '').trim();
  if (!who || AGENTISH.test(who)) return true;
  return /^[\w.-]+$/.test(who) && fs.existsSync(path.join(stateDir, 'agents', `${who}.json`));
}
/** Why this process runs on an agent's behalf, or null: a session the launcher started, or a shell under an agent's name. */
export function launchedSession(env = process.env) {
  const role = String(env.STUDIO_ROLE || '').trim();
  if (role) return `this runs inside a launched ${role} session (STUDIO_ROLE is set)`;
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (owner && AGENTISH.test(owner)) return `this runs in an agent's shell (STUDIO_LOCK_OWNER=${owner})`;
  return null;
}
