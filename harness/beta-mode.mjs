/**
 * harness/beta-mode.mjs — beta mode: one switch that lets named agents and planning sessions act as the owner.
 *   npm run beta -- on --by <owner> [--agents opus-1,patch] [--roles none|producer,director] [--why "…"] [--permission "<the owner's words or a link>"]
 *   npm run beta -- off --by <owner>           the owner's own (harness/owner-acts.mjs), in their own terminal
 *   npm run beta -- status [--json]
 * studio/beta.json { on, by, at, why, agents, roles, signature? | recordedBy+permission? } as committed in the main
 * checkout. While on, named outside agents and launched Producer/Director sessions act as the owner without the key.
 * Every use is logged. Stays on: the game's tests, the full verify, no deletes; workers never act as the owner.
 * Who decides what: permission.mjs mayDecide; betaRecordVerdict judges every record; standInMay covers the overseer.
 * Imports only owner-proxy.mjs, hash.mjs, event.mjs, permission.mjs (used inside functions).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { canonicalBytes } from './hash.mjs';
import { REPO_ROOT, emitEvent, readRecentEvents } from './event.mjs';
import { mainCheckout, ownerPubAt, proxyShell, inLane, ownerKeyPath } from './owner-proxy.mjs';
import { WORKER_NAME as WORKER, AGENT_SHELL, mayDecide, actorOf, recordTier, decisionClass, outsideSigners, selfNamingShell } from './permission.mjs';
import { OWNER_ONLY_ACTIONS, ownerOnlyAction, ownerOnlyWhy } from './owner-acts.mjs';
import { git, optValueOf, shortIso16 as short } from './helpers.mjs';

export const BETA_REL = 'studio/beta.json';
export const BETA_ROLES = ['producer', 'director'];
// 2.79 (c): the owner's own acts (harness/owner-acts.mjs, the one list): deleting data, keys and credentials,
// publishing outside the PC, an owner tool, turning beta mode off.
export const BETA_NEVER = OWNER_ONLY_ACTIONS;
const FIELDS = ['on', 'by', 'at', 'why', 'agents', 'roles'];
const body = (d) => Object.fromEntries(FIELDS.map((k) => [k, d?.[k]]));

function verifyBeta(doc, pub) {
  try { return Boolean(doc?.signature && pub) && crypto.verify(null, Buffer.from(canonicalBytes(body(doc))), crypto.createPublicKey(pub), Buffer.from(String(doc.signature), 'base64')); } catch { return false; }
}

/**
 * Beta mode as committed in the main checkout: { on, doc, why, signed, setBy }. Never throws. `on` needs the file
 * committed with on: true, not from a worker's commit, and, where the studio has an owner key, the key's valid signature
 * over it (3.40 (g); an unsigned or edited file is off, a beta.invalid event once per content). A studio with NO owner
 * key: as before, the owner proxy's recorded yes or a person's or outside agent's commit turns it on.
 */
export function readBeta({ root = mainCheckout(), now = Date.now() } = {}) {
  const shown = git(root, 'show', `HEAD:${BETA_REL}`);
  if (shown.status !== 0) return { on: false, doc: null, why: 'beta mode is off (no studio/beta.json committed)' };
  let doc;
  try { doc = JSON.parse(shown.stdout); } catch { return { on: false, doc: null, why: `${BETA_REL} isn't valid JSON` }; }
  if (doc?.on !== true) return { on: false, doc, why: `beta mode is off (${BETA_REL} by ${doc?.by || '?'} at ${short(doc?.at)})` };
  if (!String(doc.by || '').trim() || !Number.isFinite(Date.parse(doc.at))) return { on: false, doc, why: `${BETA_REL} doesn't say who set it and when` };
  const pub = ownerPubAt(root);
  const signed = pub ? verifyBeta(doc, pub) : false;
  const log = git(root, 'log', '-1', '--format=%H%x09%(trailers:key=Studio-Agent,valueonly,separator=%x2C)', 'HEAD', '--', BETA_REL);
  const [sha = '', agent = ''] = String(log.stdout || '').trim().split('\t');
  const committer = agent.trim();
  if (committer && WORKER.test(committer)) return { on: false, doc, why: `${BETA_REL} was set in a worker's commit (${committer}); only the owner or the owner's proxy turns beta mode on` };
  if (doc.recordedBy && String(doc.permission || '').trim().length < 10) return { on: false, doc, why: `${BETA_REL} was recorded by ${doc.recordedBy} without the owner's yes (--permission)` };
  if (pub && !signed) {
    const why = doc.signature ? 'the signature does not match the file: it was edited after signing' : 'it carries no owner signature, and this studio has an owner key';
    betaInvalid(root, shown.stdout, why);
    return { on: false, doc, invalid: true, why: `beta mode is off: ${BETA_REL} ${why} (the owner turns it on where the key is: npm run beta -- on --by <owner>)` };
  }
  void now;
  return { on: true, doc, signed, commit: sha.slice(0, 8), setBy: committer || 'a person', why: '' };
}
/** One beta.invalid event per content of an invalid beta.json (.studio/beta-invalid.json keeps the last hash). */
function betaInvalid(root, text, why) {
  try {
    const hash = crypto.createHash('sha256').update(String(text)).digest('hex');
    const f = path.join(root, '.studio', 'beta-invalid.json');
    let last = '';
    try { last = JSON.parse(fs.readFileSync(f, 'utf8')).hash; } catch { /* none yet */ }
    if (last === hash) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, JSON.stringify({ hash, at: new Date().toISOString() }));
    emitEvent({ type: 'beta.invalid', agent: 'beta-mode', to: 'human', status: 'warn', msg: `${BETA_REL} says on, but beta mode is off: ${why}`, meta: { hash, why } });
  } catch { /* the status line says it */ }
}
export const betaWords = (doc) => `beta mode: set by ${doc.by} at ${short(doc.at)} (${BETA_REL}${doc.why ? `: ${String(doc.why).slice(0, 120)}` : ''})`;

/**
 * Is this caller one beta mode lets act as the owner? { ok, who, via, doc, words, why }. A named outside agent or a
 * launched Producer/Director session (STUDIO_ROLE); never a worker. A lane copy counts only with allowLane.
 * `kind` is the decision (default a board decision): a protected one is refused to a Producer/Director session unless
 * the owner's switch is on (mayDecide).
 */
export function betaActor({ env = process.env, from = REPO_ROOT, allowLane = false, kind = 'board', by = '' } = {}) {
  let root = from;
  try { root = mainCheckout(from); } catch {}
  const b = readBeta({ root });
  if (!b.on) return { ok: false, why: '' };
  const role = String(env.STUDIO_ROLE || '').trim().toLowerCase();
  let me = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (me && WORKER.test(me)) return { ok: false, why: `${me} is a worker agent; beta mode never lets a worker act as the owner` };
  // 2.79 (c): what stays the owner's own is refused to every stand-in, whoever it is (harness/owner-acts.mjs).
  const own = ownerOnlyAction(kind);
  if (own) return { ok: false, refused: true, ownerOnly: own.act, why: `Refused: ${ownerOnlyWhy(own)}.` };
  if (role && !(b.doc.roles || BETA_ROLES).includes(role)) return { ok: false, why: `a launched ${role} session doesn't act as the owner in beta mode` };
  let lane = false;
  try { lane = !allowLane && inLane(from); } catch { lane = true; }
  if (lane) return { ok: false, why: 'a lane copy doesn\'t act as the owner in beta mode' };
  // 2.79 (c): beta mode's named agents, plus the outside signers the owner lists (STUDIO_OUTSIDE_SIGNERS in the main
  // checkout's .env: permission.mjs outsideSigners), plus the owner proxy's agent.
  const agents = [...(b.doc.agents || []), ...outsideSigners(root)].map((a) => String(a).toLowerCase());
  let proxyAgent = '';
  try { const p = proxyShell({ env: me ? env : { ...env, STUDIO_LOCK_OWNER: String(by || '').trim() }, from, allowLane: true }); if (p.ok) proxyAgent = String(p.doc.agent); } catch {}
  const isNamed = (n) => Boolean(n) && (agents.includes(n.toLowerCase()) || n.toLowerCase() === proxyAgent.toLowerCase());
  // 2.79 (c): a shell the harness didn't launch and that names nobody (no STUDIO_ROLE, no STUDIO_LOCK_OWNER) is the beta
  // agent its --by names, when beta mode names it (grokbot on the owner's PC signs as itself: --by grokbot).
  const said = String(by || '').trim();
  if (!me && selfNamingShell(env) && said && !WORKER.test(said) && isNamed(said)) me = said;
  const named = isNamed(me);
  const actEnv = me === String(env.STUDIO_LOCK_OWNER || '').trim() ? env : { ...env, STUDIO_LOCK_OWNER: me };
  const decide = () => mayDecide(kind, actorOf({ env: actEnv, root: from }), { root, agents: b.doc.agents || [] });
  if (role && (b.doc.roles || BETA_ROLES).includes(role)) {
    const d = decide();
    if (!d.ok) return { ok: false, refused: true, why: `Refused: ${d.why}.` };
    return { ok: true, who: me || `a ${role} session`, via: `beta ${role}`, doc: b.doc, words: betaWords(b.doc), why: '', decides: d.cls };
  }
  if (named) {
    const d = decide();
    if (!d.ok) return { ok: false, refused: true, why: `Refused: ${d.why}.` };
    return { ok: true, who: me, via: 'beta agent', doc: b.doc, words: betaWords(b.doc), why: '', decides: d.cls };
  }
  return { ok: false, why: '' };
}

/**
 * Beta mode: a named agent (the overseer) or outside signer decides 'release', 'force', 'protected', 'unpark',
 * 'crew-resume', 'engine-train' or 'outside' (3.10 (p): approving outside work) without the owner key. { ok, via, who, why, doc, words }; via is 'beta agent' or
 * 'signer'. Never: an owner-only act (harness/owner-acts.mjs), a launched or task-pinned session, a worker, beta mode
 * off. The name is STUDIO_LOCK_OWNER, or --by in a shell naming nobody. Log each use with recordStandInUse.
 */
export const STAND_IN_KINDS = Object.freeze(['release', 'force', 'protected', 'unpark', 'crew-resume', 'engine-train', 'outside']);
export function standInMay(kind, { by = '', env = process.env, root = REPO_ROOT, allowLane = true } = {}) {
  const no = (why, extra = {}) => ({ ok: false, via: null, who: '', why, ...extra });
  const k = String(kind || '').trim().toLowerCase();
  const own = ownerOnlyAction(k);
  if (own) return no(`Refused: ${ownerOnlyWhy(own)}.`, { ownerOnly: own.act });
  if (!STAND_IN_KINDS.includes(k)) return no(`"${kind}" isn't a decision the owner's stand-ins make (${STAND_IN_KINDS.join(', ')})`);
  const role = String(env.STUDIO_ROLE || '').trim();
  if (role) return no(`a launched ${role} session is never the owner's stand-in, whatever --by says`);
  const pin = String(env.STUDIO_TASK_PIN || '').trim();
  if (pin) return no(`a session pinned to ${pin} (STUDIO_TASK_PIN) is never the owner's stand-in, whatever --by says`);
  const lock = String(env.STUDIO_LOCK_OWNER || '').trim();
  const said = String(by || '').trim();
  const worker = [lock, said].find((n) => n && WORKER.test(n));
  if (worker) return no(`${worker} is a worker agent; workers never make the owner's decisions`);
  let main = root;
  try { main = mainCheckout(root); } catch { /* root as given */ }
  if (!allowLane) { let lane = false; try { lane = inLane(root); } catch { lane = true; } if (lane) return no('a lane copy is never the owner\'s stand-in'); }
  const b = readBeta({ root: main });
  if (!b.on) return no(`beta mode is off (${b.why || 'no beta record'}): this is the owner's own decision, in their own terminal`);
  const me = lock || (selfNamingShell(env) ? said : '');
  if (!me) return no('say who decides: --by <your name>');
  const same = (x) => String(x).trim().toLowerCase() === me.toLowerCase();
  const via = (b.doc.agents || []).some(same) ? 'beta agent' : outsideSigners(main).some(same) ? 'signer' : null;
  if (!via) return no(`${me} is neither one of beta mode's agents (${(b.doc.agents || []).join(', ') || 'none'}) nor an outside signer (STUDIO_OUTSIDE_SIGNERS)`);
  return { ok: true, via, who: me, why: '', doc: b.doc, words: betaWords(b.doc), kind: k };
}

/**
 * 2.84 (q): one beta.use event per stand-in decision, the owner's review afterwards (the digest's beta section and the
 * War Room read it): { type: 'beta.use', agent, task?, msg, meta: { kind, by, via, self?, why?, subject? } }.
 */
export function recordStandInUse(si, { kind = si?.kind, task = null, msg = '', self = false, why = '', subject = '', act = null } = {}) {
  try {
    emitEvent({ type: 'beta.use', agent: String(si.who).slice(0, 60), ...(task ? { task } : {}), msg: String(msg || `${si.who} made the owner's ${kind} decision in beta mode`).slice(0, 400), meta: { kind, by: String(si.who).slice(0, 60), via: si.via, actor: String(si.who).slice(0, 60), onBehalfOf: si.doc?.by ? String(si.doc.by).slice(0, 60) : null, ...(act ? { act } : {}), ...(self ? { self: true } : {}), ...(why ? { why: String(why).slice(0, 200) } : {}), ...(subject ? { subject: String(subject).slice(0, 160) } : {}) } });
  } catch { /* the decision's own record is written by the command */ }
}

/** { actor, onBehalfOf } for an event of a command `by` ran: the owner's name when `by` is a beta-mode stand-in or the owner's proxy. Never throws. */
export function whoActed(by, { env = process.env, root = REPO_ROOT, kind = 'engine-train' } = {}) {
  const actor = String(by || '') || null;
  try { const si = standInMay(kind, { by, env, root }); if (si.ok && si.doc?.by) return { actor, onBehalfOf: String(si.doc.by) }; } catch { /* the proxy next */ }
  try { const p = proxyShell({ env, from: root, allowLane: true }); return { actor, onBehalfOf: p.ok && p.doc?.by ? String(p.doc.by) : null }; } catch { return { actor, onBehalfOf: null }; }
}

/**
 * An approval made in beta mode (no signature, beta.json embedded): counts while beta mode is still on with that file.
 * atBase (3.40 (g)): an approval the check's base already holds still counts when beta.json reads off only for want of
 * the owner's signature (a studio upgrading to 3.40), so the upgrade turns nothing already judged red.
 */
export function betaApprovalOk(doc, { root = null, atBase = false } = {}) {
  const e = doc?.beta;
  if (!e || doc?.signature) return false;
  const cur = readBeta({ root: root || mainCheckout() });
  if (!cur.on && !(atBase && cur.invalid && cur.doc?.on === true)) return false;
  // 3.40 (g): a record made as a launched role beta mode no longer lets act (--roles) doesn't count.
  const role = (String(doc.approval?.via || '').match(/^beta (producer|director)$/i) || [])[1];
  if (role && Array.isArray(cur.doc.roles) && !cur.doc.roles.includes(role.toLowerCase())) return false;
  return String(cur.doc.at) === String(e.at) && String(cur.doc.by) === String(e.by) && String(doc.approval?.recordedBy || '').trim() !== '' && !WORKER.test(String(doc.approval.recordedBy));
}

/**
 * 2.78.2 (h): the repository that holds a studio/ record: a lane copy's studio/ is a link to the main checkout's
 * (harness/worktree.mjs), so a record there is committed (or not) in the main checkout, never in the lane's own history.
 */
export function recordRepo(root, rel) {
  try {
    const top = String(rel || '').replace(/\\/g, '/').split('/')[0];
    const real = (p) => { const r = fs.realpathSync.native(p); return process.platform === 'win32' ? r.toLowerCase() : r; };
    if (top && fs.existsSync(path.join(root, top)) && real(path.join(root, top)) !== path.join(real(root), top)) return mainCheckout(root);
  } catch { /* root as given */ }
  return root;
}

/**
 * The one predicate for every beta-format record (approval with no signature). { ok, why, grandfathered }. It counts
 * when: betaApprovalOk accepts it (current beta session, recordedBy set, not a worker); it is committed with exactly
 * this content in the repository that holds it; and its maker may decide that kind (permission.mjs mayDecide). Never
 * throws.
 */
export function betaRecordVerdict(root, rel, doc, { atBase = false } = {}) {
  const no = (why) => ({ ok: false, why, grandfathered: false });
  try {
    if (!doc || doc.signature || !doc.beta) return no('not a beta record');
    const { file: _file, ...rec } = doc; // readApprovals adds the file name; it isn't part of what was committed
    if (!betaApprovalOk(rec, { root: mainCheckout(root), atBase })) return no('not made under the beta session that is on now, or recorded by no one or by a worker');
    const r = String(rel || '').replace(/\\/g, '/');
    if (!r) return no('no file to find its commit');
    const repo = recordRepo(root, r);
    const log = git(repo, 'log', '-1', '--format=%H%x09%(trailers:key=Studio-Agent,valueonly,separator=%x2C)', 'HEAD', '--', r);
    const [sha = '', agent = ''] = String(log.stdout || '').trim().split('\t');
    if (log.status !== 0 || !/^[0-9a-f]{40}$/.test(sha)) return no(`${r} isn't committed (a beta record counts only once committed)`);
    const committers = agent.split(',').map((a) => a.trim()).filter(Boolean);
    const shown = git(repo, 'show', `HEAD:${r}`);
    if (shown.status !== 0) return no(`${r} isn't committed`);
    if (!Buffer.from(canonicalBytes(JSON.parse(shown.stdout))).equals(Buffer.from(canonicalBytes(rec)))) return no(`${r} was changed after its commit`);
    const a = rec.approval || {};
    const tier = recordTier({ via: a.via, recordedBy: a.recordedBy, committers }, repo);
    const d = mayDecide(a.kind, { tier }, { root: repo });
    if (d.ok) return { ok: true, why: '', grandfathered: false };
    if (tier === 'decider' && decisionClass(a.kind) === 'protected' && !a.decides) return { ok: true, why: `recorded by a Producer/Director session before 2.78.2; counts until beta mode's session changes`, grandfathered: true };
    return no(d.why);
  } catch (e) { return no(`unreadable (${e.message})`); }
}
export const betaRecordCommitted = (root, rel, doc) => betaRecordVerdict(root, rel, doc).ok;

/** `beta on|off`. Returns { ok, message, doc? }. */
export function setBeta({ on, by, agents = '', why = '', permission = '', roles = null, env = process.env, root = mainCheckout(), commit = true, now = Date.now() } = {}) {
  const who = String(by || '').trim();
  const refuse = (m) => ({ ok: false, message: `Beta mode not changed: ${m}.` });
  if (!who) return refuse('say who: --by <your name>');
  const role = String(env.STUDIO_ROLE || '').trim();
  const me = String(env.STUDIO_LOCK_OWNER || '').trim();
  if (on) {
    if (role) return refuse(`a launched ${role} session can't turn beta mode on; the owner does, or the owner's proxy with the owner's yes`);
    if (me && WORKER.test(me)) return refuse(`${me} is a worker agent`);
    const marker = AGENT_SHELL.find((k) => String(env[k] || '').trim());
    const p = proxyShell({ env, from: root });
    const yes = String(permission || '').trim();
    const viaProxy = p.ok;
    if ((marker || me) && !viaProxy) return refuse(`this shell is an agent's (${marker || `STUDIO_LOCK_OWNER=${me}`}) and not the owner proxy's; the owner turns beta mode on in their own terminal, or the proxy records the owner's yes`);
    if (viaProxy && yes.length < 10) return refuse(`the owner proxy (${p.doc.agent}) turns beta mode on only with the owner's yes recorded: --permission "<their words or a link to the message>"`);
    const list = [...new Set([...(String(agents || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean)), ...(viaProxy ? [String(p.doc.agent)] : [])])];
    const bad = list.find((a) => !/^[\w.-]{1,60}$/.test(a) || WORKER.test(a));
    if (bad) return refuse(`${bad} isn't an outside agent's name (workers never act as the owner)`);
    const rl = parseRoles(roles);
    if (rl.error) return refuse(rl.error);
    const doc = { on: true, by: viaProxy ? String(p.doc.by) : who.slice(0, 60), at: new Date(now).toISOString(), why: String(why || '').trim().slice(0, 300) || 'beta: the harness is still being built; the owner reviews afterwards', agents: list, roles: rl.roles };
    if (viaProxy) Object.assign(doc, { recordedBy: String(p.doc.agent), permission: yes.slice(0, 500) });
    const pub = ownerPubAt(root);
    const kf = ownerKeyPath(env);
    // 3.40 (g): with an owner key only a signed file turns beta mode on (readBeta), so nothing unsigned is written.
    if (pub && (viaProxy || !fs.existsSync(kf))) return refuse(`this studio has an owner key, and beta mode is on only with the owner's signature: the owner runs this where the key is (${viaProxy ? `the owner proxy ${p.doc.agent} has no key` : `no key at ${kf}`})`);
    if (pub) {
      try { doc.signature = crypto.sign(null, Buffer.from(canonicalBytes(body(doc))), crypto.createPrivateKey(fs.readFileSync(kf, 'utf8'))).toString('base64'); } catch (e) { return refuse(`signing failed (${e.message})`); }
      if (!verifyBeta(doc, pub)) return refuse(`the private key at ${kf} doesn't match the studio's owner key`);
    }
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.writeFileSync(path.join(root, BETA_REL), `${JSON.stringify(doc, null, 2)}\n`);
    const c = commit ? commitBeta(root, `beta: on (by ${doc.by}${viaProxy ? `, recorded by ${doc.recordedBy}` : ''})`, doc.why) : { committed: false, note: ' Not committed (--no-commit).' };
    emitEvent({ type: 'beta.on', agent: viaProxy ? doc.recordedBy : doc.by, msg: `beta mode on: ${actorsWords(list, rl.roles)} act as the owner (${doc.why})`.slice(0, 400), meta: { agents: list, roles: rl.roles, by: doc.by, recordedBy: doc.recordedBy || null, signed: Boolean(doc.signature) } });
    logBeta({ action: 'beta-on', by: doc.by, why: doc.why, evidence: `${actorsWords(list, rl.roles)}${viaProxy ? `; recorded by ${doc.recordedBy}: ${yes.slice(0, 160)}` : ''}`, root });
    return { ok: true, doc, committed: c.committed, message: `Beta mode is on${c.committed ? ` (committed ${BETA_REL})` : ''}.${c.note || ''} ${actorsWords(list, rl.roles)} now act as the owner, with --by <their name>, no owner key and no --permission: every owner action, owner asks and golden releases; approvals of protected files, weakened tests, hooks, forced dones and protected config changes are the outside agents' only (Producer/Director sessions too with STUDIO_PRODUCER_APPROVES=protected), and count once committed. Every use is logged (npm run decisions; the digest; the War Room). Tests and the train's full verify stay on; the owner's own acts (deleting data, keys and credentials, publishing outside the PC, an owner tool, turning beta mode off: harness/owner-acts.mjs) stay the owner's. The owner ends it in their own terminal: npm run beta -- off --by <owner>.`.replace(/\s+/g, ' ').trim() };
  }
  // 2.79 (c): turning beta mode off is the owner's own (harness/owner-acts.mjs): never a launched session, an agent's
  // shell (STUDIO_LOCK_OWNER or a coding agent's marker), nor --by naming beta mode's agents, an outside signer or the proxy.
  {
    const own = ownerOnlyAction('beta-off');
    const marker = AGENT_SHELL.find((k) => String(env[k] || '').trim());
    let standIn = '';
    try {
      const cur = readBeta({ root });
      const names = [...(cur.doc?.agents || []), ...outsideSigners(root)];
      try { const p = proxyShell({ env: { ...env, STUDIO_LOCK_OWNER: me || who }, from: root, allowLane: true }); if (p.doc?.agent) names.push(String(p.doc.agent)); } catch {}
      standIn = names.find((n) => String(n).toLowerCase() === who.toLowerCase()) || '';
    } catch {}
    const agentWhy = role ? `a launched ${role} session` : me ? `this shell is an agent's (STUDIO_LOCK_OWNER=${me})` : marker ? `this shell is a coding agent's (${marker} is set)` : standIn ? `${standIn} is one of beta mode's outside agents` : '';
    if (agentWhy) return refuse(`${ownerOnlyWhy(own)} (${agentWhy})`);
  }
  if (!fs.existsSync(path.join(root, BETA_REL))) return { ok: true, message: 'Beta mode is already off.' };
  let old = {};
  try { old = JSON.parse(fs.readFileSync(path.join(root, BETA_REL), 'utf8')); } catch {}
  const doc = { on: false, by: who.slice(0, 60), at: new Date(now).toISOString(), why: String(why || '').trim().slice(0, 300) || 'beta mode off', agents: [], roles: [] };
  fs.writeFileSync(path.join(root, BETA_REL), `${JSON.stringify(doc, null, 2)}\n`);
  const c = commit ? commitBeta(root, `beta: off (by ${who})`, doc.why) : { committed: false, note: ' Not committed (--no-commit).' };
  emitEvent({ type: 'beta.off', agent: who.slice(0, 60), msg: `beta mode off by ${who}${old.on ? ` (it was on since ${short(old.at)})` : ''}`, meta: { by: who } });
  logBeta({ action: 'beta-off', by: who, why: doc.why, evidence: 'off', root });
  return { ok: true, doc, committed: c.committed, message: `Beta mode is off${c.committed ? ` (committed ${BETA_REL})` : ''}.${c.note || ''} The owner gates are back: protected files, gates and approvals need the owner key (or the owner proxy with the owner's yes).`.replace(/\s+/g, ' ').trim() };
}
/** --roles: none, or a list of producer/director; omitted: both (as before). { roles } or { error }. */
export function parseRoles(v) {
  if (v === null || v === undefined || v === true || String(v).trim() === '') return { roles: [...BETA_ROLES] };
  const t = String(v).trim().toLowerCase();
  if (t === 'none') return { roles: [] };
  const list = [...new Set(t.split(/[,\s]+/).filter(Boolean))];
  const bad = list.find((r) => !BETA_ROLES.includes(r));
  return bad ? { error: `--roles takes none or ${BETA_ROLES.join(',')} (not ${bad})` } : { roles: list };
}
const actorsWords = (agents, roles) => [...agents, ...(roles.length ? [`${roles.map((r) => `${r[0].toUpperCase()}${r.slice(1)}`).join('/')} sessions`] : [])].join(', ') || 'no one';
function commitBeta(root, msg, why) {
  if (git(root, 'rev-parse', '--verify', 'HEAD').status !== 0) return { committed: false, note: ' Not a git checkout: nothing committed.' };
  git(root, 'add', '--', BETA_REL);
  const r = git(root, 'commit', '--only', '-m', msg, '-m', `Why: ${why}`, '--', BETA_REL);
  return r.status === 0 ? { committed: true, note: '' } : { committed: false, note: ` Committing it failed (${String(r.stderr || r.stdout).trim().split('\n').pop() || `exit ${r.status}`}): commit ${BETA_REL} yourself.` };
}
function logBeta({ action, by, why, evidence, root }) {
  import('./decisions-log.mjs').then((dm) => dm.logDecision({ action, subject: BETA_REL, by: String(by).slice(0, 60), as: 'person', why: String(why).slice(0, 300), evidence: String(evidence).slice(0, 300), undo: action === 'beta-on' ? { kind: 'text', text: 'npm run beta -- off --by <name>' } : null, root })).catch(() => {});
}

/** One beta-mode use, for the digest and the War Room (a delegation.used event with meta.beta). */
export function recordBetaUse(actor, { action, subject = '', why = '', act = null } = {}) {
  try { emitEvent({ type: 'delegation.used', agent: String(actor.who || 'beta').slice(0, 60), msg: `${actor.who} ${action}${subject ? ` ${subject}` : ''} in beta mode${why ? `: ${String(why).slice(0, 160)}` : ''}`.slice(0, 400), meta: { beta: true, action, via: actor.via, actor: String(actor.who || 'beta').slice(0, 60), onBehalfOf: actor.doc?.by ? String(actor.doc.by).slice(0, 60) : null, ...(act ? { act } : {}), subject: String(subject || '').slice(0, 120), why: String(why || '').slice(0, 160) } }); } catch {}
}

export const BETA_DIGEST_LINES = 30;
const DAYMS = 86400000;
/**
 * 2.77.0 (f, P1.1): the daily digest's "Beta mode" section, as an array of lines for the digest's period (24 h):
 * whether beta was on, who turned it on or off and when (the beta.on / beta.off events and the decisions log), and each
 * use (who, action, subject, why; the delegation.used events with meta.beta), at most `max` lines with a count of the
 * rest. [] when there were no uses, no switch and beta is off. Never throws.
 */
export async function betaDigestLines({ events = null, now = Date.now(), root = mainCheckout(), max = BETA_DIGEST_LINES, since = now - DAYMS } = {}) {
  try {
    let ev = events;
    if (!ev) { try { ev = readRecentEvents(20000); } catch { ev = []; } }
    const inP = (t) => { const ms = Date.parse(t); return Number.isFinite(ms) && ms >= since && ms <= now + 60000; };
    // 2.84 (q): and the stand-ins' own decisions (beta.use: release, force, protected, unpark, crew-resume, engine-train).
    const uses = (ev || []).filter((e) => ((e?.type === 'delegation.used' && e.meta?.beta) || e?.type === 'beta.use') && inP(e.ts));
    const sw = (ev || []).filter((e) => (e?.type === 'beta.on' || e?.type === 'beta.off') && inP(e.ts))
      .map((e) => ({ on: e.type === 'beta.on', at: e.ts, by: e.meta?.by || e.agent, rec: e.meta?.recordedBy || '', why: '' }));
    try {
      const { decisions } = (await import('./decisions-log.mjs')).readLog(root);
      for (const d of decisions) {
        if ((d.action !== 'beta-on' && d.action !== 'beta-off') || !inP(d.at)) continue;
        const on = d.action === 'beta-on';
        const hit = sw.find((x) => x.on === on && Math.abs(Date.parse(x.at) - Date.parse(d.at)) < 120000);
        if (hit) hit.why = d.why || ''; else sw.push({ on, at: d.at, by: d.by, rec: '', why: d.why || '' });
      }
    } catch {}
    sw.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    const cur = readBeta({ root });
    if (!uses.length && !sw.length && !cur.on) return [];
    const L = [];
    L.push(cur.on ? `Beta mode: ON now (set by ${cur.doc.by} at ${short(cur.doc.at)}${cur.doc.why ? `: ${String(cur.doc.why).slice(0, 100)}` : ''}).` : `Beta mode: off now${sw.length ? '' : ' (it was on while these uses ran)'}.`);
    for (const x of sw) L.push(`  ${short(x.at)} turned ${x.on ? 'ON' : 'OFF'} by ${x.by}${x.rec ? ` (recorded by ${x.rec})` : ''}${x.why ? `: ${String(x.why).slice(0, 100)}` : ''}`);
    L.push(`${uses.length} beta use${uses.length === 1 ? '' : 's'} in 24 h${uses.length ? ' (who, action, subject, why)' : ''}:`);
    const room = Math.max(0, max - L.length);
    const shown = uses.length > room ? Math.max(0, room - 1) : uses.length;
    for (const e of uses.slice(0, shown)) {
      const m = e.meta || {};
      // 2.84 (q): a stand-in's decision in its own words; one that approved its own change says so first, in capitals.
      if (e.type === 'beta.use') { L.push(`  ${short(e.ts)} ${m.self ? 'SELF-APPROVED: ' : ''}${e.agent} (${m.via || 'beta'}, ${m.kind || 'decision'}${e.task ? ` ${e.task}` : ''}): ${String(e.msg || '').slice(0, 160)}${m.why ? ` (${String(m.why).slice(0, 100)})` : ''}`); continue; }
      const subject = m.subject || '';
      const why = m.why || (String(e.msg || '').match(/in beta mode: (.*)$/) || [])[1] || '';
      L.push(`  ${short(e.ts)} ${e.agent}: ${m.action || 'action'}${subject ? ` ${subject}` : ''}${why ? ` (${String(why).slice(0, 100)})` : ' (no reason given)'}`);
    }
    if (uses.length > shown) L.push(`  ... and ${uses.length - shown} more (npm run events -- --type beta.use; --type delegation.used)`);
    return L.slice(0, Math.max(max, 1));
  } catch { return []; }
}


if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const opt = optValueOf(argv);
  const cmd = argv[0] || 'status';
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: npm run beta -- on --by <owner> [--agents a,b] [--roles none|producer,director] [--why "…"] [--permission "<the owner\'s yes>"] [--no-commit]\n       npm run beta -- off --by <name> [--why "…"] [--no-commit]\n       npm run beta -- status [--json]');
    process.exit(0);
  }
  if (cmd === 'on' || cmd === 'off') {
    const r = setBeta({ on: cmd === 'on', by: opt('--by'), agents: opt('--agents') || '', why: opt('--why') || '', permission: opt('--permission') || '', roles: opt('--roles'), commit: !argv.includes('--no-commit') });
    (r.ok ? console.log : console.error)(r.message);
    process.exit(r.ok ? 0 : 1);
  }
  const b = readBeta();
  if (argv.includes('--json')) { console.log(JSON.stringify(b, null, 2)); process.exit(0); }
  console.log(b.on ? `Beta mode is ON: ${betaWords(b.doc)}; acting as the owner: ${actorsWords(b.doc.agents || [], Array.isArray(b.doc.roles) ? b.doc.roles : BETA_ROLES)}${b.signed ? ' (signed)' : b.doc.recordedBy ? ` (recorded by ${b.doc.recordedBy} on the owner's yes)` : ''}.` : `Beta mode is off. ${b.why}`);
  process.exit(0);
}
