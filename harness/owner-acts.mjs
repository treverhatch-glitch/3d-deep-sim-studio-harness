/**
 * harness/owner-acts.mjs — the one list of what stays the owner's own, always.
 *
 * Left to the owner: deleting data, keys and credentials, publishing outside the PC, turning beta mode off, and
 * defining the tools the harness launches (studio/tools.json). Beta mode, the owner proxy (harness/owner-proxy.mjs),
 * an outside signer and every launched session are refused these. No imports, so permission.mjs, beta-mode.mjs,
 * owner-proxy.mjs, delegation.mjs and ask.mjs read the same list.
 *   act       the name a refusal and the decisions log use
 *   actions   delegation action names it covers (delegationFor refuses them to the proxy and beta mode)
 *   rx        how an ask's question (and why) names it: kept narrow, so a token budget or a protected file isn't one
 *   unless    words that match rx but are plainly something else: returns why, or null (then it is the owner's)
 */
// 2.83: what tells removing code from deleting data. A crew's owner was paged for a task that removed three unwired
// modules: that is not what this list is for. The reading is narrow on purpose: the words must say what it is, and one
// word of the real thing keeps it the owner's.
const HARD_DELETE = /\b(wip(?:e|es|ed|ing)|eras(?:e|es|ed|ing)|purg(?:e|es|ed|ing)|destroy(?:s|ed|ing)?)\b|\brm -r|--force\b|\bforce[- ]push/i;
const CODE_THING = /\b(modules?|source files?|code|scripts?|class(?:es)?|functions?|components?|imports?|tests?|test files?|dead code|unused|unwired|stubs?|helpers?)\b|[\w-]+\.(?:mjs|cjs|js|jsx|ts|tsx|cs|py|gd|cpp|h|css|html|json)\b|\b[\w-]+\/(?=[\s,.;:)]|$)/i;
const DATA_THING = /\b(repo|repos|repository|repositories|history|backups?|saves?|saved games?|save files?|user data|player data|players?'? ?data|data|databases?|\bdb\b|records?|logs?|events?|ledgers?|branch(?:es)?|worktrees?|stash(?:es)?|tags?|(?<!\b(?:in|through|via|inside) (?:this|a|an|the|its|their|my|his|her) )lanes?|checkouts?|builds?|assets?|art|models|textures?|audio|uploads?|downloads?|drive|disk|folder on|accounts?|keys?|secrets?)\b|\.studio\b|\.git\b|\.env\b/i;

export const OWNER_ONLY = Object.freeze([
  Object.freeze({ act: 'delete', what: 'deleting data', actions: ['delete', 'delete-data', 'wipe'],
    rx: /\b(delet(?:e|es|ed|ing)|wip(?:e|es|ed|ing)|eras(?:e|es|ed|ing)|purg(?:e|es|ed|ing)|destroy|remove (?:the )?(?:repo|repository|history|backups?|saves?|data))\b/i,
    // 2.83: deleting code through a lane (reviewed, in git history, undone by a revert) is not deleting data. Only the
    // plain verbs (delete, remove) can be read that way, only when the words name code, and never when they name data.
    unless: (t) => (!HARD_DELETE.test(t) && CODE_THING.test(t) && !DATA_THING.test(t) ? 'it is about removing code in a lane (kept in git history), not deleting data' : null) }),
  Object.freeze({ act: 'credentials', what: 'keys and credentials', actions: ['keys', 'credentials', 'keygen', 'secrets'],
    rx: /\b(api[- ]?keys?|access tokens?|auth tokens?|credentials?|passwords?|secrets?|private keys?|owner key|ssh keys?|keymap|webhook (?:url|secret))\b/i }),
  Object.freeze({ act: 'publish', what: 'publishing outside the PC', actions: ['publish', 'deploy'],
    rx: /\b(publish(?:es|ed|ing)?|deploy(?:s|ed|ing)? (?:to|on) (?:the )?(?:web|internet|store|production|public|server)|release (?:it |the game )?(?:to|on) (?:the )?(?:store|public|steam|itch)|upload(?:s|ed|ing)? (?:it |the build )?to (?:steam|itch|the store|the web|a server))\b/i }),
  // 2.79.1 (a): defining or changing a tool the harness launches (studio/tools.json: its command, key names, models,
  // prices, roles), like keys. Launching a registered tool and setting spend budgets are not on this list.
  Object.freeze({ act: 'tools', what: 'defining or changing an owner tool (studio/tools.json: its command, keys, models or prices)', actions: ['tools', 'tool-define', 'define-tool'],
    rx: /\bstudio\/tools\.json\b|\b(?:defin|regist)(?:e|es|ed|er|ers|ing) (?:a |an |the )?(?:new )?(?:owner[- ])?tool\b|\btool registry\b/i }),
  Object.freeze({ act: 'beta-off', what: 'turning beta mode off', actions: ['beta-off'],
    rx: /\bbeta(?: mode)? off\b|\bturn(?:s|ing)? (?:off beta|beta(?: mode)? off)\b|\bend(?:s|ing)? beta mode\b/i }),
]);

/**
 * 3.40 (g): what no stand-in decides (beta agents and roles, outside signers, the owner proxy), whatever the decision
 * (release, protected, force, a config proposal): only the owner's key. Paths a lane or approval changes; keys of
 * studio/game.json a config proposal sets (a raise only, for the time limits); quarantines past 3 at once or 72 h.
 */
export const STAND_IN_NEVER = Object.freeze(['studio/protected.json', 'studio/beta.json', 'studio/keys/**', 'studio/gates.json',
  'game/*/studio.gates.json', 'web/*/studio.gates.json', 'studio/policy.json', 'studio/delegation.json', 'studio/overseer.json',
  'studio/tools.json', 'studio/allowlist.json', 'studio/secrets-allow.json', 'studio/triggers.json', '.github/workflows/**',
  'scripts/hooks/**', 'qa/regressions/**', 'harness/**', 'scripts/**', 'qa/*.mjs']);
export const STAND_IN_NEVER_KEYS = Object.freeze([['land'], ['exits'], ['rules', 'test'], ['rules', 'landGate']]);
export const STAND_IN_NEVER_RAISE = Object.freeze(['timeoutMin', 'fullLandHours', 'fullLandMaxHours']);
export const STAND_IN_QUARANTINE = Object.freeze({ max: 3, hours: 72 });
const globRx = (g) => new RegExp(`^${g.split('**').map((p) => p.split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')}$`, 'i');
const NEVER_RX = STAND_IN_NEVER.map(globRx);
const stable = (v) => JSON.stringify(v, (k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((y) => [y, x[y]])) : x)) ?? 'undefined';
const at = (o, segs) => segs.reduce((c, s) => (c && typeof c === 'object' ? c[s] : undefined), o);
/** The first path on the never-list among `paths`, or null. */
export const standInNeverPath = (paths = []) => [].concat(paths).map((p) => String(p || '').replace(/\\/g, '/').replace(/^\.\//, '')).find((p) => p && NEVER_RX.some((rx) => rx.test(p))) || null;
/**
 * The first never-key a config change touches, or null: `set` [{ file, segs, value, before }] (before: the value at
 * segs on main now). A parent key (engines, engines.<x>) counts when the never-keys under it change.
 */
export function standInNeverKey(set = []) {
  for (const c of set) {
    if (String(c?.file || '').replace(/\\/g, '/') !== 'studio/game.json' || c.segs?.[0] !== 'engines') continue;
    const engines = c.segs.length === 1 ? [...new Set([...Object.keys(c.before || {}), ...Object.keys(c.value || {})])] : [c.segs[1]];
    for (const x of engines) {
      const k = c.segs.length === 1 ? ['engines', x] : c.segs;
      const b = c.segs.length === 1 ? c.before?.[x] : c.before;
      const v = c.segs.length === 1 ? c.value?.[x] : c.value;
      const sub = (n) => { const full = ['engines', x, ...n]; const r = full.length >= k.length ? full.slice(k.length) : null; return r && k.every((s, i) => s === full[i]) ? [at(b, r), at(v, r)] : full.every((s, i) => s === k[i]) ? [b, v] : null; };
      for (const n of STAND_IN_NEVER_KEYS) { const s = sub(n); if (s && stable(s[0]) !== stable(s[1])) return `studio/game.json engines.${x}.${n.join('.')}`; }
      for (const n of STAND_IN_NEVER_RAISE) { const s = sub([n]); if (s && s[1] !== undefined && !(Number(s[1]) <= Number(s[0]))) return `studio/game.json engines.${x}.${n} (a raise)`; }
    }
  }
  return null;
}
/** A quarantine add past the stand-in's limits: why, or null. `count`: tests in force with this one; `until`: ISO. */
export const standInNeverQuarantine = ({ count = 0, until = null, now = Date.now() } = {}) => (count > STAND_IN_QUARANTINE.max ? `more than ${STAND_IN_QUARANTINE.max} quarantined tests at once (${count})` : until && Date.parse(until) - now > STAND_IN_QUARANTINE.hours * 3600000 ? `a quarantine more than ${STAND_IN_QUARANTINE.hours} h ahead (until ${String(until).slice(0, 16)})` : null);
export const standInNeverWhy = (hit) => `owner key only: ${hit} (harness/owner-acts.mjs STAND_IN_NEVER: no stand-in decides it, beta mode, an outside signer and the owner proxy included)`;

/** Every delegation action name on the list (the owner proxy and beta mode never cover these). */
export const OWNER_ONLY_ACTIONS = Object.freeze([...new Set(OWNER_ONLY.flatMap((o) => o.actions))]);

/** The entry an action name is, or null. */
export const ownerOnlyAction = (action) => OWNER_ONLY.find((o) => o.actions.includes(String(action || '').trim().toLowerCase())) || null;

const join = (texts) => texts.map((x) => String(x || '')).join('\n');

/** The entry an ask's words name (question, why), or null. */
export const ownerOnlyTopic = (...texts) => {
  const t = join(texts);
  return OWNER_ONLY.find((o) => o.rx.test(t) && !(o.unless && o.unless(t))) || null;
};

/**
 * 2.83: the owner-only words an ask uses that were read as something else (code removed in a lane): [{ act, why }]. An
 * answer by a stand-in records them, so the owner can see every such reading afterwards.
 */
export const ownerOnlyReadAs = (...texts) => {
  const t = join(texts);
  return OWNER_ONLY.filter((o) => o.rx.test(t) && o.unless && o.unless(t)).map((o) => ({ act: o.act, why: o.unless(t) }));
};

/** One sentence for a refusal: what it is and that only the owner does it. */
export const ownerOnlyWhy = (o, who = '') => `${o.what} stays the owner's own (studio rule, harness/owner-acts.mjs): ${who ? `${who} may not do it, ` : ''}even in beta mode and even as the owner's proxy; the owner does it in their own terminal`;
