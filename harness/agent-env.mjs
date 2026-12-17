/**
 * harness/agent-env.mjs — what a launched agent's process may see of the environment.
 *
 * An agent gets: the system basics (PATH, HOME, locale, temp, proxy and certificate settings, display); the studio's
 * own settings (STUDIO_, AGENT_, PLAYTEST_, PLAYWRIGHT_, NODE_, npm_ names) minus STUDIO_OWNER_KEY,
 * STUDIO_REPORT_WEBHOOK and STUDIO_COMM_WEBHOOK; the credentials of the tool it runs on and nothing else (claude:
 * ANTHROPIC_ and CLAUDE_, codex: OPENAI_ and CODEX_, grok: XAI_ and GROK_, agy: GEMINI_ and GOOGLE_, cursor: CURSOR_,
 * aider: OLLAMA_; nim: only OPENAI_API_KEY and AIDER_OPENAI_API_KEY, set from NVIDIA_API_KEY, never the owner's own
 * OPENAI_ names); names in STUDIO_AGENT_ENV_PASS (every agent) or STUDIO_<ROLE>_ENV (one role). STUDIO_AGENT_ENV=full
 * gives everything. A per-role or per-agent key mapping (STUDIO_KEYMAP_<ROLE>, STUDIO_KEYMAP_AGENT_<NAME>): see
 * keyMapped().
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readEnvFile } from './dotenv.mjs';
import { roleKey, isOff } from './helpers.mjs';

const HARNESS_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BASICS = /^(PATH|Path|PATHEXT|HOME|USER|USERNAME|LOGNAME|SHELL|TERM|COLORTERM|LANG|LANGUAGE|LC_[A-Z]+|TZ|TMP|TEMP|TMPDIR|PWD|SystemRoot|SystemDrive|ComSpec|WINDIR|windir|OS|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|APPDATA|LOCALAPPDATA|USERPROFILE|HOMEDRIVE|HOMEPATH|ProgramFiles|ProgramFiles\(x86\)|ProgramData|CommonProgramFiles|PUBLIC|XDG_[A-Z_]+|DISPLAY|WAYLAND_DISPLAY|DBUS_SESSION_BUS_ADDRESS|HTTPS?_PROXY|https?_proxy|NO_PROXY|no_proxy|ALL_PROXY|SSL_CERT_FILE|SSL_CERT_DIR|NODE_EXTRA_CA_CERTS|REQUESTS_CA_BUNDLE|CI|GIT_(AUTHOR|COMMITTER)_(NAME|EMAIL)|EDITOR|VISUAL)$/;
const STUDIO = /^(STUDIO_|AGENT_|PLAYTEST_|PLAYWRIGHT_|NODE_|npm_|GODOT|BLENDER)/;
// 2.71.0 (y): the owner's report webhook (harness/report-post.mjs) is a secret only the supervisor and the owner use.
const NEVER = /^(STUDIO_OWNER_KEY|HUB_TOKEN|STUDIO_REPORT_WEBHOOK|STUDIO_COMM_WEBHOOK)$/;
const TOOL_KEYS = {
  claude: /^(ANTHROPIC_|CLAUDE_)/,
  codex: /^(OPENAI_|CODEX_)/,
  grok: /^(XAI_|GROK_)/,
  agy: /^(GEMINI_|GOOGLE_)/,
  gemini: /^(GEMINI_|GOOGLE_)/,
  cursor: /^CURSOR_/,
  aider: /^OLLAMA_/,
  nim: /(?!)/, // nothing by prefix: nimMapped() below sets OPENAI_API_KEY alone
  vertex: /(?!)/, // 2.79.1 (a): nothing: the Vertex proxy holds the key; vertexMapped() sets the session tag
};
/**
 * 2.79.1 (a): keys only a harness proxy holds (harness/vertex-proxy.mjs reads VERTEX_API_KEY from the studio's .env itself).
 * No launched session gets them, not even through STUDIO_AGENT_ENV_PASS or STUDIO_AGENT_ENV=full.
 */
export const PROXY_HELD = Object.freeze(['VERTEX_API_KEY']);

const FAMILY = [[/^(claude|anthropic)/i, 'claude'], [/^(gpt|o\d|codex|openai)/i, 'codex'], [/^(grok|xai)/i, 'grok'], [/^(gemini|google)/i, 'gemini'], [/^(qwen|llama|ollama|deepseek)/i, 'aider']];

/** The environment a launched agent gets. extra: values the launcher sets for this session. A custom
 * launcher's credentials follow its model's family (a gemini-3.1-pro model gets the GEMINI_ and GOOGLE_ names). */
export function agentEnv({ tool = null, role = null, model = null, agent = null, extra = {}, env = process.env, notes = null, keys = null, proxy = null } = {}) {
  // 2.79.1 (a): a tool from studio/tools.json (harness/tool-registry.mjs) gets exactly the key names its entry lists (keys),
  // never another family's by its model; a proxied one (proxy "vertex") gets the session tag like a vertex session.
  const own = Array.isArray(keys) ? new Set(keys.map(String)) : null;
  const finish = (o, t) => cleanMapped(dropHeld(vertexMapped(keyMapped(nimMapped(o, t, env), { role, agent, tool: t, env, notes }), t === 'vertex' || proxy === 'vertex' ? agent : null)), t, env);
  if (/^full$/i.test(env.STUDIO_AGENT_ENV || '')) return finish({ ...env, ...extra }, String(tool || '').toLowerCase());
  const pass = new Set([...String(env.STUDIO_AGENT_ENV_PASS || '').split(','), ...String(env[`STUDIO_${roleKey(role)}_ENV`] || '').split(',')].map((s) => s.trim()).filter(Boolean));
  let t = String(tool || '').toLowerCase();
  if (!own && !TOOL_KEYS[t] && model) t = (FAMILY.find(([re]) => re.test(String(model))) || [])[1] || t;
  const toolRe = own ? { test: (k) => own.has(k) } : TOOL_KEYS[t] || null;
  const out = {};
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) continue;
    if (NEVER.test(k) && !pass.has(k)) continue;
    if (BASICS.test(k) || STUDIO.test(k) || pass.has(k) || (toolRe && toolRe.test(k))) out[k] = v;
  }
  return finish({ ...out, ...extra }, t);
}
// 3.40 (r2) K4: a claude session under STUDIO_AGENT_CLEAN does not fetch the vendor's hosted connectors.
const cleanMapped = (out, t, env) => { if (t === 'claude' && agentClean(env)) out.ENABLE_CLAUDEAI_MCP_SERVERS = 'false'; return out; };
/** 3.40 (r2) K4: STUDIO_AGENT_CLEAN: 'strict', 'on' (unset, or any word but strict and the off words), or null (off, 0, false, no). */
export const agentClean = (env = process.env) => { const v = String(env.STUDIO_AGENT_CLEAN ?? '').trim(); return /^strict$/i.test(v) ? 'strict' : isOff(v) ? null : 'on'; };
/** A server name as Claude Code writes it in a tool name (mcp__<name>__<tool>). */
const mcpName = (n) => String(n ?? '').replace(/[^A-Za-z0-9_-]/g, '_');
/**
 * The MCP file a clean session is given: the project's .mcp.json when it parses, else an empty one in the state folder.
 * servers: the file's servers plus the role's STUDIO_<ROLE>_MCP_ALLOW names. 3.51 (e): with studio/mcp-roles.json
 * ({ "<role>": [..], "*": [..] }) it is a copy in the state folder (mcp/<role>.json) with only the role's, "*" and the
 * allow-listed servers; the project's file is never written.
 */
export function cleanMcp({ root, stateDir, role = null, env = process.env }) {
  const allow = String(env[`STUDIO_${roleKey(role)}_MCP_ALLOW`] || '').split(',').map((x) => x.trim()).filter(Boolean);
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
      // Written only when it differs: the launcher asks again right after the launch, and a rewrite
      // at that moment is a file the new session can read empty.
      if (!fs.existsSync(copy) || fs.readFileSync(copy, 'utf8') !== text) {
        fs.mkdirSync(path.dirname(copy), { recursive: true });
        fs.writeFileSync(copy, text);
      }
      return { file: copy, servers: [...Object.keys(keep), ...allow.filter((x) => !(x in keep))] };
    }
  } catch {}
  const empty = path.join(stateDir, 'mcp-empty.json');
  try { fs.mkdirSync(stateDir, { recursive: true }); fs.writeFileSync(empty, '{"mcpServers":{}}\n'); } catch {}
  return { file: empty, servers: allow };
}
/** 3.51 (e): the servers studio/mcp-roles.json gives a role (its own and "*"), or null with no usable file. */
function roleServers(root, role) {
  let j = null;
  try { j = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'mcp-roles.json'), 'utf8')); } catch { return null; }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return null;
  // 3.70 (b): a role's entry is its servers (an array) or what it may load ({ mcp, plugins, skills, userSettings }).
  const list = (k) => { const v = Array.isArray(j[k]?.mcp) ? j[k].mcp : j[k]; return Array.isArray(v) ? v.map(String) : []; };
  return new Set([...list(String(role || '').toLowerCase()), ...list('*')]);
}
/** 3.70 (b): how many records may come before the init record (a hook's or another system record: normal). */
export const INIT_WITHIN = 20;
/**
 * K4: what a stream-json log's init record proves: null (not yet), { unproven } (a non-system record first, no init
 * in the first INIT_WITHIN, or it will not parse), or { leaks: [{ name, tools }] }; another system record first is
 * normal (3.70 b). A tool's server: the longest listed server its name starts with (mcp__<server>__); a tool of an
 * unlisted server, and a listed server that did not fail, count too.
 */
export function toolsVerdict(log, allowed = []) {
  const ok = new Set(allowed.map(mcpName));
  let seen = 0;
  for (const line of String(log || '').split('\n').slice(0, -1)) {
    if (!line.trim().startsWith('{')) continue;
    let o = null;
    try { o = JSON.parse(line); } catch { if (/"subtype"\s*:\s*"init"/.test(line)) return { unproven: 'its init record would not parse' }; continue; }
    if (o?.type === 'system' && o.subtype !== 'init') {
      if ((seen += 1) >= INIT_WITHIN) return { unproven: `no init record in its first ${INIT_WITHIN} records` };
      continue;
    }
    if (o?.type !== 'system') return { unproven: `a record of type ${String(o?.type || 'unknown').slice(0, 30)} came before any init record` };
    const listed = (Array.isArray(o.mcp_servers) ? o.mcp_servers : []).map((x) => ({ name: mcpName(x?.name), failed: /^(failed|disabled)$/i.test(String(x?.status || '')) })).filter((x) => x.name);
    const count = new Map();
    for (const t of Array.isArray(o.tools) ? o.tools : []) {
      const rest = /^mcp__(.+)$/.exec(String(t))?.[1];
      if (!rest) continue;
      const srv = listed.map((x) => x.name).filter((n) => rest.startsWith(`${n}__`)).sort((a, b) => b.length - a.length)[0] || `${rest.split('__')[0]} (not listed)`;
      if (!ok.has(srv)) count.set(srv, (count.get(srv) || 0) + 1);
    }
    for (const x of listed) if (!x.failed && !ok.has(x.name) && !count.has(x.name)) count.set(x.name, 0);
    return { leaks: [...count].map(([name, tools]) => ({ name, tools })) };
  }
  return null;
}
const dropHeld = (out) => { for (const k of Object.keys(out)) if (PROXY_HELD.some((h) => h.toUpperCase() === k.toUpperCase())) delete out[k]; return out; };
/**
 * 2.79.1 (a): a session on the Vertex proxy: no OPENAI_ or AIDER_OPENAI_ name of the owner's (any letter case, as for nim),
 * and the session tag (session-<agent>, which the proxy reads as the session's name, never a key) as OPENAI_API_KEY and
 * AIDER_OPENAI_API_KEY, so a .env aider loads can't put another key in its place. aider also gets it as --openai-api-key.
 */
function vertexMapped(out, agent) {
  if (!agent) return out;
  for (const k of Object.keys(out)) if (/^(AIDER_)?OPENAI_/i.test(k)) delete out[k];
  out.OPENAI_API_KEY = `session-${agent}`;
  out.AIDER_OPENAI_API_KEY = `session-${agent}`;
  return out;
}

/**
 * H-1 (2.58.5): the NIM model a `nim` session runs when neither --model nor STUDIO_NIM_MODEL names one. The 2.58.3
 * default (qwen/qwen3-coder-480b-a35b-instruct) answered 410 Gone (end of life 2026-06-11). UNVERIFIED from here: taken
 * from NIM's public model list as the crew read it on 2026-11-01 (moonshotai/kimi-k2.6, deepseek-ai/deepseek-v4.1-flash,
 * z-ai/glm-5.3-flash); check `npm run models:check` and set STUDIO_NIM_MODEL.
 */
export const NIM_DEFAULT_MODEL = 'moonshotai/kimi-k2.6';
/** A NIM model id is `<org>/<model>` (an `openai/` prefix, aider's provider, is dropped). */
export const isNimModelId = (m) => /^[\w.-]+\/[\w.:+-]+$/.test(String(m || '').trim().replace(/^openai\//, ''));
/**
 * The model a `nim` session runs. H-1: never a role's or Claude's model: without --model the launcher passed the role
 * model (STUDIO_BUILDER_MODEL=claude-sonnet-5-5), and aider asked NIM for openai/claude-sonnet-5-5. So a model that
 * isn't a NIM id (`<org>/<model>`) gives way to STUDIO_NIM_MODEL, else NIM_DEFAULT_MODEL.
 */
export function nimModel(m, env = process.env) {
  const own = String(m || '').trim().replace(/^openai\//, '');
  if (isNimModelId(own)) return own;
  return String(env.STUDIO_NIM_MODEL || '').trim().replace(/^openai\//, '') || NIM_DEFAULT_MODEL;
}

/** M4 (2.58.3): the NIM key a `nim` session uses: NVIDIA_API_KEY (first of a comma-separated list), else NVIDIA_API_KEY_2. */
export function nimKey(env = process.env) {
  for (const k of ['NVIDIA_API_KEY', 'NVIDIA_API_KEY_2']) {
    const v = String(env[k] || '').split(',').map((x) => x.trim()).find(Boolean);
    if (v) return v;
  }
  return null;
}
/**
 * A `nim` child's environment: aider reads OPENAI_API_KEY for an openai/ model, so it is the NIM key or nothing.
 * H-8 (2.58.5): any OPENAI_ or AIDER_OPENAI_ name in any letter case goes first (on Windows `OpenAI_Api_Key` and
 * `OPENAI_API_KEY` are one variable, and which of two the child sees is up to the OS), then the key is set twice:
 * OPENAI_API_KEY, and AIDER_OPENAI_API_KEY, which aider applies after loading .env files that would otherwise blank it.
 */
function nimMapped(out, tool, env) {
  if (tool !== 'nim') return out;
  for (const k of Object.keys(out)) if (/^(AIDER_)?OPENAI_/i.test(k)) delete out[k];
  const key = nimKey(env);
  if (key) {
    out.OPENAI_API_KEY = key;
    out.AIDER_OPENAI_API_KEY = key;
  }
  return out;
}
/** True when a `nim` child's environment (agentEnv's result) has no key to use. */
export const nimKeyMissing = (childEnv = {}) => !childEnv.OPENAI_API_KEY;

/** Names the launcher held back from an agent (for the log; values never printed). */
export function heldBack(args) {
  const kept = agentEnv(args);
  const env = args?.env || process.env;
  return Object.keys(env).filter((k) => !(k in kept));
}

/**
 * 2.59.0: a name that is an agent's, not a person's: the harness's role, tool and model words (builder-s3, claude-a,
 * opus-bot), a name a launched session used (.studio/agents/<name>.json), or one the launcher hands out
 * (.studio/agent-names.json counters: builder-s<n>). Empty counts as an agent's (nobody said who).
 */
export const AGENTISH = /^(prod|producer|director|builder|rnd|qa|qa-playtester|playtester|reviewer|planner|art|artist|scout|designer|balancer|agent|watch|supervisor|launcher|unknown|codex|claude|gemini|agy|gpt|grok|opus|sonnet|haiku|cursor|aider|hermes|nim|sound|composer|writer)\b/i;
export function agentLikeName(name, { stateDir = path.join(HARNESS_ROOT, '.studio') } = {}) {
  const who = String(name || '').trim();
  if (!who || AGENTISH.test(who)) return true;
  if (/^[\w.-]+$/.test(who) && fs.existsSync(path.join(stateDir, 'agents', `${who}.json`))) return true;
  let counters = {};
  try { counters = JSON.parse(fs.readFileSync(path.join(stateDir, 'agent-names.json'), 'utf8')) || {}; } catch {}
  return Object.keys(counters).some((k) => new RegExp(`^${k.replace(/[^\w-]/g, '').replace(/-/g, '\\-')}\\d+$`, 'i').test(who));
}
/**
 * 2.59.0: why this process runs on an agent's behalf, or null: inside a session the launcher started (it sets
 * STUDIO_ROLE), or in a shell whose STUDIO_LOCK_OWNER is an agent's name (an agent working by hand, AGENTS.md).
 */
export function launchedSession(env = process.env) {
  const role = String(env.STUDIO_ROLE || '').trim();
  if (role) return `this runs inside a launched ${role} session (STUDIO_ROLE is set)`;
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (owner && AGENTISH.test(owner)) return `this runs in an agent's shell (STUDIO_LOCK_OWNER=${owner})`;
  return null;
}

/**
 * The owner's per-agent key mapping. STUDIO_KEYMAP_<ROLE> and STUDIO_KEYMAP_AGENT_<NAME> (NAME in capitals, `-` as
 * `_`) hold `TARGET:SOURCE[,TARGET:SOURCE]`: that child gets SOURCE's value under TARGET. The agent's mapping beats
 * the role's. Names must be …_API_KEY or …_TOKEN, never STUDIO_, HUB_ or the owner key. SOURCE unset or empty: TARGET
 * is left unset. In a launched session only a mapping in the studio's .env counts. Names go to `notes`, values never.
 */
export const KEY_NAME = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:API_KEY|TOKEN)(?:_[A-Z0-9]+)*$/;
const KEY_NEVER = /^(STUDIO_|HUB_|AGENT_|NODE_|npm_)/;
export const keyNameOk = (n) => KEY_NAME.test(String(n || '')) && !KEY_NEVER.test(n) && !NEVER.test(n);
// A refused entry is echoed only when it is plainly a variable's name: key-shaped (…_API_KEY, …_TOKEN), a system or
// studio setting (PATH, STUDIO_…, HUB_…), or a variable that exists. A key pasted by mistake is never printed.
const shownIn = (env) => (x) => {
  const t = String(x || '');
  const named = t.length <= 64 && (KEY_NAME.test(t) || BASICS.test(t) || /^(STUDIO|HUB|AGENT)_[A-Z0-9_]+$/.test(t) || (/^[A-Za-z_]\w*$/.test(t) && Object.prototype.hasOwnProperty.call(env, t)));
  return named ? t : '(not a name; not shown)';
};

/** The STUDIO_KEYMAP_ lines of the studio's .env (the main checkout's): the last non-empty one for a name wins. */
function keymapsInDotEnv(env) {
  const root = String(env.STUDIO_MAIN_ROOT || '').trim() ? path.resolve(env.STUDIO_MAIN_ROOT) : HARNESS_ROOT;
  return Object.fromEntries(Object.entries(readEnvFile(path.join(root, '.env'))).filter(([k]) => /^STUDIO_KEYMAP_[A-Z0-9_]+$/.test(k)));
}

/** The mapping for one child: { pairs: [{ target, source, from }], refused: [line] } (names only). */
export function keymapFor({ role = null, agent = null, env = process.env } = {}) {
  const vars = [role ? `STUDIO_KEYMAP_${roleKey(role)}` : null, agent ? `STUDIO_KEYMAP_AGENT_${roleKey(agent)}` : null].filter(Boolean);
  const inSession = launchedSession(env);
  const fromFile = inSession ? keymapsInDotEnv(env) : null;
  const byTarget = new Map();
  const refused = [];
  const shown = shownIn(env);
  for (const v of vars) {
    const raw = String(env[v] ?? '').trim();
    if (!raw) continue;
    if (inSession && String(fromFile[v] ?? '').trim() !== raw) {
      refused.push(`${v}: refused, ${inSession}, and the studio's .env doesn't set it so; the owner sets key mappings in .env or the shell that starts the supervisor`);
      continue;
    }
    for (const part of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
      const m = part.match(/^([^:\s]+)\s*:\s*([^:\s]+)$/);
      if (!m) { refused.push(`${v}: refused an entry that isn't TARGET:SOURCE (${shown(part)})`); continue; }
      const [, target, source] = m;
      const bad = [target, source].filter((n) => !keyNameOk(n));
      if (bad.length) { refused.push(`${v}: refused ${shown(target)}:${shown(source)}: ${bad.map(shown).join(' and ')} ${bad.length > 1 ? "aren't key names" : "isn't a key name"} (…_API_KEY or …_TOKEN, not STUDIO_/HUB_ or the owner key)`); continue; }
      byTarget.set(target, { target, source, from: v });
    }
  }
  return { pairs: [...byTarget.values()], refused };
}

function keyMapped(out, { role, agent, tool, env, notes }) {
  for (const k of Object.keys(out)) if (/^STUDIO_KEYMAP_/i.test(k)) delete out[k];
  const { pairs, refused } = keymapFor({ role, agent, env });
  const say = (line) => { if (Array.isArray(notes)) notes.push(line); };
  for (const r of refused) say(`key map ${r}`);
  for (const { target, source, from } of pairs) {
    const value = String(env[source] ?? '');
    // nim: aider applies AIDER_OPENAI_API_KEY after the .env files it loads (H-8), so the mapped key goes there too.
    const names = tool === 'nim' && target === 'OPENAI_API_KEY' ? [target, 'AIDER_OPENAI_API_KEY'] : [target];
    if (!value.trim()) {
      for (const n of names) delete out[n];
      say(`key map ${from}: ${source} is not set, so ${names.join(' and ')} ${names.length > 1 ? 'are' : 'is'} left unset for this session (not the shared key)`);
      continue;
    }
    for (const n of names) out[n] = value;
    say(`key map ${from}: ${names.join(' and ')} ${names.length > 1 ? 'get' : 'gets'} the value of ${source} (value not shown)`);
  }
  return out;
}
