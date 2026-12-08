/**
 * harness/permission.mjs — an owner decision an agent records on a person's direct permission. A high-level agent (a
 * Producer or Director session, or an outside agent such as the crew's orchestrator) may use the owner-only commands
 * (`npm run task -- type`, `npm run studio:resume`) when it says who gave permission (--by, a person's name) and where
 * (--permission "<the person's words, or a link>", 10+ characters). The record keeps both and every output shows both.
 * A builder or other worker never qualifies. Without --permission those commands still refuse agents.
 * This is not proof: until the studio has an owner key nothing an agent writes is proof; with one, a decision that
 * needs the key's signature still needs it.
 */

import fs from 'node:fs';
import path from 'node:path';
import { proxyShell, mainCheckout } from './owner-proxy.mjs';
import { parseStudioEnv } from './dotenv.mjs';
import { betaActor, standInMay } from './beta-mode.mjs';
import { readJson } from './fsafe.mjs';
import { fileSafe } from './helpers.mjs';
// 2.84 (q): the one rule for the owner's decisions a stand-in makes in beta mode (defined in beta-mode.mjs, beside readBeta).
export { standInMay, STAND_IN_KINDS, recordStandInUse } from './beta-mode.mjs';

// Launched sessions that may act on a person's permission.
export const DECIDER_ROLES = /^(producer|director)$/i;
// Worker agents: never, with or without permission (names as the launcher hands them out: builder-s3, qa-playtester-s2).
export const WORKER_NAME = /^(builder|rnd|qa|qa-playtester|playtester|reviewer|art|artist|art-director|designer|designer-calibrator|balancer|fun-tester|scout|reference-scout|engine-porter|planner)(-|_|\d|$)/i;
// A coding agent's own shell (outside the harness).
export const AGENT_SHELL = ['CLAUDECODE', 'AI_AGENT', 'CODEX_SANDBOX', 'GEMINI_CLI'];

/**
 * 2.73.1 (B-67): in the owner proxy's own shell (harness/owner-proxy.mjs: STUDIO_LOCK_OWNER=<agent>, a signed proxy
 * grant on file, not a launched session or a lane copy) the standing grant stands in for --permission when none is given,
 * so every "a person's direct permission" command works for the proxy with --by <the owner>. Anywhere else: as before.
 */
export const permissionText = (p, env = process.env) => {
  const t = String(p || '').trim();
  if (t) return t;
  try { const s = proxyShell({ env }); if (s.ok) return s.words; } catch { /* not the proxy */ }
  // 2.76.0: in beta mode the owner's stand-ins (harness/beta-mode.mjs) need no per-step words either.
  try { const b = betaActor({ env }); return b.ok ? b.words : ''; } catch { return ''; }
};

/**
 * May this caller record a person's decision on their permission? { ok, recordedBy, via, why }.
 * via: 'producer' | 'director' (a launched session), 'outside agent' (a coding agent's shell or an agent's name in
 * STUDIO_LOCK_OWNER outside a launched session), or 'person' (no agent marker: a person's own terminal).
 */
export function agentOnPermission({ permission, env = process.env } = {}) {
  const text = permissionText(permission);
  const role = String(env.STUDIO_ROLE || '').trim();
  const owner = String(env.STUDIO_LOCK_OWNER || '').trim();
  const marker = AGENT_SHELL.find((k) => String(env[k] || '').trim());
  if (text.length < 10) return { ok: false, why: 'say where the person gave permission: --permission "<their words, or a link to the message>" (10+ characters)' };
  if (role && !DECIDER_ROLES.test(role)) return { ok: false, why: `a launched ${role} session can't act on permission; only a Producer or Director session, or an agent outside the harness, can` };
  if (owner && WORKER_NAME.test(owner)) return { ok: false, why: `${owner} is a worker agent; only a Producer or Director session, or an agent outside the harness, can act on permission` };
  const via = role ? role.toLowerCase() : (marker || owner) ? 'outside agent' : 'person';
  const recordedBy = owner || (role ? `a ${role.toLowerCase()} session` : marker ? `a coding agent (${marker})` : 'a person\'s terminal');
  return { ok: true, recordedBy, via, why: '' };
}

/**
 * 3.40 (w2): '' when the caller is a person or the named overseer (--by and STUDIO_LOCK_OWNER both its name, no launched
 * role), else the refusal for `what`. Never another agent shell. `probe on` and `accept-tests` ask it.
 * 3.42 (f) producer: a Producer session (STUDIO_ROLE producer, not a worker's name, not pinned to a task) may too (`engine speed`).
 */
export function personOrOverseer({ by = '', env = process.env, overseer = '', what = 'do this', producer = false } = {}) {
  const self = String(env.STUDIO_LOCK_OWNER || env.STUDIO_AGENT || '').trim();
  const pinned = Boolean(String(env.STUDIO_TASK_PIN || '').trim()); // a session pinned to a task is a launched agent, whatever else it says
  const ok = !pinned && ((Boolean(overseer) && [String(by).trim(), self].every((x) => x.toLowerCase() === overseer.toLowerCase()) && /^(overseer)?$/i.test(String(env.STUDIO_ROLE || '').trim()))
    || (producer && /^producer$/i.test(String(env.STUDIO_ROLE || '').trim()) && !WORKER_NAME.test(self)));
  const agent = ['STUDIO_ROLE', 'STUDIO_LOCK_OWNER', 'STUDIO_AGENT', 'STUDIO_TASK_PIN', ...AGENT_SHELL].some((k) => String(env[k] || '').trim()); // as decisions-log asCaller
  return agent && !ok ? `Refused: an agent shell can't ${what}; a person or the overseer${overseer ? ` (${overseer}, with STUDIO_LOCK_OWNER=${overseer})` : ''}${producer ? ' or a Producer session' : ''} can.` : '';
}

/** May an agent commit that set such a record count? (The commit-msg hook writes Studio-Agent: <name> for agents.) */
export const permittedSetter = (agent) => !WORKER_NAME.test(String(agent || '').trim());

// ---- who may make which beta decision ----
// Board decisions (task type, visual off, lanes, parks, stacking, a lane release, a non-protected config change): the
// owner, the outside orchestrator and a Producer/Director session. Protected decisions (protected files, weakened
// tests, hooks, task done --force, a protected config change): the owner and outside agents only, unless
// STUDIO_PRODUCER_APPROVES=protected (default off; docs/SECURITY.md). Workers make neither. One answer: mayDecide.

/** Decision kinds (approval kinds and the beta actions that decide one). Anything not listed is judged protected. */
export const BOARD_DECISIONS = Object.freeze(['board', 'type', 'visual', 'lane', 'lanes', 'park', 'unpark', 'stack', 'config', 'train-release', 'hold', 'yes']);
export const decisionClass = (kind) => (BOARD_DECISIONS.includes(String(kind || '').trim().toLowerCase()) ? 'board' : 'protected');
/**
 * The owner's switch, STUDIO_PRODUCER_APPROVES=protected: a Producer/Director session may also make protected decisions.
 * Default off. Read from the main checkout's .env only (the owner's file), wherever the decision is made or checked: a
 * session's own environment, or a lane copy's, never turns it on.
 */
export function producerApprovesProtected(root = process.cwd()) {
  let main = root;
  try { main = mainCheckout(root); } catch { /* root as given */ }
  try { return /^protected$/i.test(String(parseStudioEnv(fs.readFileSync(path.join(main, '.env'), 'utf8')).STUDIO_PRODUCER_APPROVES || '').trim()); } catch { return false; }
}

// ---- 2.79 (c): what stays the owner's own, and outside signers ----
export { OWNER_ONLY, OWNER_ONLY_ACTIONS, ownerOnlyAction, ownerOnlyTopic, ownerOnlyWhy } from './owner-acts.mjs';

/**
 * The outside agents the owner lets sign as themselves while beta mode is on (the owner's words, 2026-11-06: "Grokbot and
 * Patch can approve as me"): STUDIO_OUTSIDE_SIGNERS (comma-separated names) in the main checkout's .env only, the owner's
 * file, like STUDIO_PRODUCER_APPROVES: a session's own environment or a lane copy's .env never adds one. A worker-shaped
 * name is never one. beta-mode.mjs adds these to beta mode's named agents.
 */
export function outsideSigners(root = process.cwd()) {
  let main = root;
  try { main = mainCheckout(root); } catch { /* root as given */ }
  let raw = '';
  try { raw = String(parseStudioEnv(fs.readFileSync(path.join(main, '.env'), 'utf8')).STUDIO_OUTSIDE_SIGNERS || ''); } catch { return []; }
  return [...new Set(raw.split(/[,\s]+/).map((x) => x.trim()).filter((x) => /^[\w.-]{1,60}$/.test(x) && !WORKER_NAME.test(x)))];
}

/**
 * May this shell name itself with --by? Only one the harness didn't launch (no STUDIO_ROLE: every launched session,
 * worker or not, has it) and that names nobody else (no STUDIO_LOCK_OWNER). actorOf already judges such a shell "outside
 * the harness"; 2.79 (c): an outside agent that runs commands there (grokbot on the owner's PC, the orchestrator's chat
 * shell) is then the beta agent its --by names, if beta mode names it, and nobody else.
 */
// 2.84 (q): nor a session pinned to a task (STUDIO_TASK_PIN, set by the launcher): it never names itself a stand-in with --by.
export const selfNamingShell = (env = process.env) => !String(env.STUDIO_ROLE || '').trim() && !String(env.STUDIO_LOCK_OWNER || '').trim() && !String(env.STUDIO_TASK_PIN || '').trim();

/**
 * The role a launched session ran under ('' when the name isn't one): its session record (.studio/agents/<name>.json,
 * written by the launcher, here or in the main checkout), else the launcher's name shape (producer-s1, director-2), else
 * "a producer session" (what a launched session without STUDIO_LOCK_OWNER records).
 */
export function launchedRole(name, root = process.cwd()) {
  const n = String(name || '').trim();
  if (!n) return '';
  const said = n.match(/^a (\w[\w-]*) session$/i);
  if (said) return said[1].toLowerCase();
  let main = root;
  try { main = mainCheckout(root); } catch { /* root as given */ }
  for (const r of new Set([root, main])) {
    const s = readJson(path.join(r, '.studio', 'agents', `${fileSafe(n)}.json`));
    if (s && String(s.role || '').trim()) return String(s.role).trim().toLowerCase();
  }
  const shape = n.match(/^(producer|director)(?:-|_|\d|$)/i);
  return shape ? shape[1].toLowerCase() : '';
}
const RANK = { outside: 0, decider: 1, worker: 2 };
const worst = (tiers) => tiers.reduce((a, t) => (RANK[t] > RANK[a] ? t : a), 'outside');
/** 'worker' | 'decider' | 'outside' for a name (an agent name, a commit's Studio-Agent trailer, a record's recordedBy). */
export function nameTier(name, root) {
  const n = String(name || '').trim();
  if (!n) return 'outside';
  if (WORKER_NAME.test(n)) return 'worker';
  const role = launchedRole(n, root);
  if (!role) return 'outside';
  return DECIDER_ROLES.test(role) ? 'decider' : 'worker';
}
/**
 * Who this caller is, for a beta decision: { tier, name, role }. A launched session (STUDIO_ROLE, which the launcher
 * sets, or a name that is a launched session's) is a decider (Producer, Director) or a worker (any other role); anyone
 * else is outside the harness: the owner's own terminal or an outside agent (the orchestrator).
 */
export function actorOf({ env = process.env, root = process.cwd() } = {}) {
  const role = String(env.STUDIO_ROLE || '').trim().toLowerCase();
  const name = String(env.STUDIO_LOCK_OWNER || '').trim();
  const byRole = role ? (DECIDER_ROLES.test(role) ? 'decider' : 'worker') : 'outside';
  return { tier: worst([byRole, nameTier(name, root)]), name, role: role || launchedRole(name, root) };
}
/**
 * Who made a beta record: the worst of the role it says it was made under (approval.via "beta <role>"), who recorded it
 * and the Studio-Agent trailers of the commit that holds it.
 */
export function recordTier({ via = '', recordedBy = '', committers = [] } = {}, root = process.cwd()) {
  // "beta producer" / "beta director" (betaActor's launched session), "beta agent" or "beta mode" (an outside agent).
  const m = String(via || '').trim().match(/^beta (\w[\w-]*)$/i);
  const byVia = !m ? 'outside' : DECIDER_ROLES.test(m[1]) ? 'decider' : WORKER_NAME.test(m[1]) ? 'worker' : 'outside';
  return worst([byVia, nameTier(recordedBy, root), ...[].concat(committers).map((c) => nameTier(c, root))]);
}
const askWho = (agents = []) => {
  const names = [].concat(agents).map((a) => String(a).trim()).filter(Boolean);
  return `ask the orchestrator${names.length ? ` (${names.join(', ')})` : ''} or the owner`;
};
/**
 * May this actor ({ tier } from actorOf or recordTier) make this kind of beta decision? { ok, cls, why }. `root`: the
 * checkout whose main checkout's .env holds the owner's switch. `agents`: the outside agents beta mode names, for the
 * refusal's "ask …".
 */
export function mayDecide(kind, actor, { root = process.cwd(), agents = [] } = {}) {
  const cls = decisionClass(kind);
  const tier = actor?.tier || 'worker';
  const what = cls === 'protected' ? 'protected decisions (protected files, weakened tests, hooks, task done --force, a protected config change)' : 'board decisions';
  if (tier === 'outside') return { ok: true, cls, why: '' };
  if (tier === 'worker') return { ok: false, cls, why: `a worker session makes no beta decisions, ${what} included: hand the task back (npm run task -- pause <ID> --note "…") and ${askWho(agents)}` };
  if (cls === 'board') return { ok: true, cls, why: '' };
  if (producerApprovesProtected(root)) return { ok: true, cls, why: '' };
  return { ok: false, cls, why: `a launched Producer/Director session doesn't make ${what} in beta mode: ${askWho(agents)}. The owner's switch STUDIO_PRODUCER_APPROVES=protected in the main checkout's .env (off by default; docs/SECURITY.md) lets Producer/Director sessions make them` };
}

/**
 * 2.84 (n): is this shell one of the owner's stand-ins outside the harness: 'owner proxy' (harness/owner-proxy.mjs), 'beta
 * agent' (a beta-mode named agent or an outside signer, harness/beta-mode.mjs), or null. Never a launched session (STUDIO_ROLE)
 * or a worker's name. `by` names the agent in a shell that names nobody (selfNamingShell), as ask.mjs ownerStandIn reads it.
 * The park rank (task-hold.mjs parkRank) and the decisions log (decisions-log.mjs: the planning back-off's strong news) use it.
 */
export function ownerStandInRole({ by = '', env = process.env } = {}) {
  if (String(env.STUDIO_ROLE || '').trim() || String(env.STUDIO_TASK_PIN || '').trim()) return null;
  const said = selfNamingShell(env) && String(by || '').trim() ? { ...env, STUDIO_LOCK_OWNER: String(by).trim() } : env;
  const me = String(said.STUDIO_LOCK_OWNER || '').trim();
  if (!me || WORKER_NAME.test(me)) return null;
  try { if (proxyShell({ env: said }).ok) return 'owner proxy'; } catch { /* not the proxy */ }
  // 2.84 (q): a beta-mode named agent or an outside signer, by the one rule (beta-mode.mjs standInMay; never a pinned session).
  try { if (standInMay('unpark', { by, env }).ok) return 'beta agent'; } catch { /* not a beta agent */ }
  return null;
}
