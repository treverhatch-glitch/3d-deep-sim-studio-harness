/**
 * harness/config-schemas/autonomy.mjs: studio/game.json `autonomy`, what the harness decides by itself, and its watch over
 * its own supervisor (harness/decision-policy.mjs, harness/self-watchdog.mjs):
 *   decisions               { "<class>": "auto" | "notify" | "owner" }: only stricter than DECISION_CLASSES says. What is the
 *                           owner's stays the owner's here; the owner opens more in studio/policy.json, which is protected
 *   ownerOnly               task ids nothing automatic ever decides about: they always become a question to the owner
 *   ownerTimeoutMin (30), blockingTimeoutMin (10)   minutes before an unanswered question of a `timeout` class falls to
 *                           the overseer named in the owner's policy (10 when its task is queued on a train)
 *   selfWatch               { on true, everySec 60, silentMin 30, maxRestarts 3, windowMin 60 }
 */
const LEVELS = Object.freeze(['auto', 'notify', 'owner']);

/**
 * level: auto (done and logged), notify (and one Studio Status line), owner (a question). action: the policy's word for it
 * (harness/policy-rules.mjs). rx: how an agent's question names it; the owner's classes are read first, in this order.
 * timeout: silence may decide it, only while the owner's policy gives `action` to its named agent. advice: what the
 * question recommends, the path that changes nothing.
 */
const words = (...parts) => new RegExp(parts.join('|'), 'i');
const CHANGE = '(?:skip|remove|loosen|weaken|lower|raise|relax|change)';
const BAR = '(?:bar|threshold|tolerance|timeout|limit)';
export const DECISION_CLASSES = Object.freeze({
  'suspend-resume': { level: 'owner', what: 'suspending or resuming the engine pipeline', advice: 'leave it off',
    rx: /\b(suspendCmd|resumeCmd)\b|\bsuspend(?:s|ing)?\b[^.\n]{0,40}\bresum(?:e|es|ing)\b/i },
  spend: { level: 'owner', what: 'spending money', advice: 'do not spend; go on without it',
    rx: /\b(buy|purchase|pay|paid|spend(?:ing)?|subscri(?:be|ption)|licen[cs]e fee|credit card)\b|[$€£]\s?\d/i },
  outward: { level: 'owner', what: 'something outside the PC, or that cannot be taken back', advice: 'do not do it; keep what is there',
    rx: words('\\b(?:publish|deploy|upload|force[- ]?push|go public|make (?:it )?public|store page|irreversibl[ey])\\b',
      '\\bpush to (?:the )?(?:remote|origin|store)\\b') },
  'delete-work': { level: 'owner', what: 'deleting work', action: 'deletes', advice: 'keep it; move it aside if it is in the way',
    rx: /\b(delet(?:e|es|ing)|wip(?:e|ing)|eras(?:e|ing)|purg(?:e|ing)|discard|throw away|rm -r|reset --hard)\b/i },
  credentials: { level: 'owner', what: 'keys and credentials', action: 'keys', advice: 'do without; nothing prints or moves a key',
    rx: /\b(api[- ]?keys?|tokens? (?:for|to)|credentials?|passwords?|secrets?|private keys?)\b/i },
  protected: { level: 'owner', what: 'a protected file or a gate', action: 'protected-files',
    advice: 'leave it as it is and hand the task back with the reason',
    rx: /\b(protected|re-?pin|golden|regressions?\/|gates?\.json|approv(?:e|al)|sign(?:ed|ing|ature)?|--force|--no-verify)\b/i },
  'test-bar': { level: 'owner', what: 'a test\'s bar', action: 'gates', advice: 'keep the bar and fix what it measures',
    rx: words(`\\b(?:test|check|gate|assert\\w*)s?\\b[^.\\n]{0,60}\\b(?:${BAR}|${CHANGE})\\b`,
      `\\b${CHANGE}\\b[^.\\n]{0,60}\\b(?:tests?|assert\\w*|threshold|tolerance)\\b`) },
  upgrade: { level: 'owner', what: 'an upgrade', action: 'upgrade-auto', advice: 'stay on the version in use',
    rx: /\bupgrad(?:e|es|ing)\b/i },
  'release-lane': { level: 'owner', what: 'releasing what is held', action: 'train-release', advice: 'leave it held',
    rx: /\b(releas(?:e|ing)|unhold|unpark|lift)\b[^.\n]{0,40}\b(lane|hold|held|task|branch|[A-Z]+-\d+)\b/i },
  'hold-task': { level: 'owner', timeout: true, what: 'holding a task', action: 'hold', advice: 'hold it',
    rx: /\bhold\b[^.\n]{0,40}\b(lane|task|branch|back|[A-Z]+-\d+)\b/i },
  'answer-landed': { level: 'auto', what: 'telling an agent its task has landed', advice: 'look at the landing, then answer the agent',
    rx: /\balready (?:been )?(?:landed|merged|done|on main)\b|\b(?:has|did) .{0,40}\bland(?:ed)?\b/i },
  'rebase-own-lane': { level: 'auto', what: 'telling an agent to merge the target into its own lane',
    advice: 'let it merge the target into its lane',
    rx: /\b(rebase|stale lane|behind (?:main|the target)|merge (?:main|the target) into)\b/i },
  'restart-own-process': { level: 'notify', what: 'starting the supervisor again', action: 'restart',
    advice: 'read its log, then npm run studio:boot' },
});

const AUTONOMY_DEFAULTS = Object.freeze({
  ownerTimeoutMin: 30, blockingTimeoutMin: 10,
  selfWatch: Object.freeze({ on: true, everySec: 60, silentMin: 30, maxRestarts: 3, windowMin: 60 }),
});
const RANGE = { ownerTimeoutMin: [5, 1440], blockingTimeoutMin: [5, 1440] };
const WATCH_RANGE = { everySec: [10, 600], silentMin: [15, 720], maxRestarts: [0, 10], windowMin: [10, 1440] };

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const said = (v) => String(JSON.stringify(v)).slice(0, 40);
const rank = (l) => LEVELS.indexOf(l);
const within = (v, [lo, hi]) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const inRange = (o, ranges, d) => Object.fromEntries(Object.keys(ranges).map((k) => [k, within(o?.[k], ranges[k]) ? o[k] : d[k]]));

/** `autonomy` laid over the defaults: a value that does not count is left out, and a level is never looser than its class. */
export function autonomyOf(cfg) {
  const a = isObj(cfg?.autonomy) ? cfg.autonomy : {};
  const asked = isObj(a.decisions) ? a.decisions : {};
  const levels = Object.fromEntries(Object.entries(DECISION_CLASSES)
    .map(([k, c]) => [k, rank(asked[k]) > rank(c.level) ? asked[k] : c.level]));
  const w = isObj(a.selfWatch) ? a.selfWatch : {};
  return { levels, ownerOnly: Array.isArray(a.ownerOnly) ? a.ownerOnly.map(String) : [], ...inRange(a, RANGE, AUTONOMY_DEFAULTS),
    selfWatch: { on: w.on !== false, ...inRange(w, WATCH_RANGE, AUTONOMY_DEFAULTS.selfWatch) } };
}

function rangeProblems(at, o, ranges) {
  return Object.entries(ranges).filter(([k, r]) => o[k] !== undefined && !within(o[k], r))
    .map(([k, r]) => `${at}.${k} ${said(o[k])} is not a number from ${r[0]} to ${r[1]}`);
}

function decisionProblems(d) {
  if (d === undefined) return [];
  if (!isObj(d)) return ['autonomy.decisions is not an object of class: level'];
  return Object.entries(d).flatMap(([k, v]) => {
    const c = DECISION_CLASSES[k];
    if (!c) return [`autonomy.decisions.${k} is not a decision class (${Object.keys(DECISION_CLASSES).join(', ')})`];
    if (!LEVELS.includes(v)) return [`autonomy.decisions.${k} ${said(v)} is not one of ${LEVELS.join(', ')}`];
    if (rank(v) >= rank(c.level)) return [];
    const why = 'this file only makes a decision stricter; the owner opens more in studio/policy.json';
    return [`autonomy.decisions.${k} "${v}" is looser than "${c.level}": ${why}`];
  });
}

export default {
  id: 'autonomy',
  keys: ['decisions', 'ownerOnly', 'ownerTimeoutMin', 'blockingTimeoutMin', 'selfWatch'].map((k) => `autonomy.${k}`),
  starterDefaults: {},
  validate(cfg) {
    const a = cfg?.autonomy;
    if (a === undefined) return [];
    if (!isObj(a)) return ['autonomy is not an object'];
    const out = [...decisionProblems(a.decisions), ...rangeProblems('autonomy', a, RANGE)];
    if (a.ownerOnly !== undefined && !(Array.isArray(a.ownerOnly) && a.ownerOnly.every((t) => /^[A-Z]+-\d+$/.test(String(t))))) {
      out.push(`autonomy.ownerOnly ${said(a.ownerOnly)} is not a list of task ids`);
    }
    if (a.selfWatch !== undefined && !isObj(a.selfWatch)) return [...out, 'autonomy.selfWatch is not an object'];
    const w = a.selfWatch || {};
    if (w.on !== undefined && typeof w.on !== 'boolean') out.push(`autonomy.selfWatch.on ${said(w.on)} is not true or false`);
    return [...out, ...rangeProblems('autonomy.selfWatch', w, WATCH_RANGE)];
  },
};
