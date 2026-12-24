/**
 * harness/overseer.mjs — what waits for the game dev waits a few minutes, and then one overseer session looks at it and decides.
 * The loop calls look() once a minute. It is plain code: while nothing is stuck there is no session and no token.
 *   npm run studio -- overseer                    what waits, since when, and who decides it
 *   npm run studio -- mine <ID> --by <name>       leave this one to me; STUDIO_OVERSEER_WAIT_MIN=off: leave everything to me
 * A script draws the line, not the prompt: a session may decide only what look() gave it, never what is the owner's own (OWNER_ONLY,
 * the signed Bible, money, the files that judge the work, its own leash), and each decision is written down with its reason.
 */
import path from 'node:path';
import { logDecision } from './decisions-log.mjs';
import { emitEvent, readRecentEvents } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { matchAny } from './globs.mjs';
import { cut, hhmm, isOff } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';
import { ownerOnlyTopic, STAND_IN_NEVER } from './owner-acts.mjs';

export const ROLE = 'overseer';
const TRIES = 2;
const file = (root) => path.join(root, '.studio', 'overseer.json');
export const isOverseer = (env = process.env) => String(env.STUDIO_ROLE || '').toLowerCase() === ROLE;

/** Minutes the game dev has to answer, or null when the overseer is off. */
export const waitMin = (env = process.env) => {
  const v = env.STUDIO_OVERSEER_WAIT_MIN;
  if (isOff(v)) return null;
  return Number(v) > 0 ? Number(v) : 5;
};

// ---- what it may decide ---------------------------------------------------------------------------------------------

/** What it does with each kind of thing that waits. A kind that is not here is the owner's: the Bible, protected files, a design. */
const MOVES = {
  parked: 'read its notes; split it, change it (drop + add) or: npm run task -- unpark <ID> --by <you> --why "…"',
  idea: 'npm run task -- yes <ID> --by <you> --why "…", or drop <ID> --by <you> --why "…"',
  question: 'npm run task -- answer <ID> "<the decision>" --by <you> --why "…"',
  release:
    'read the diff; npm run task -- train release <ID> --by <you> --why "…", or train dequeue <ID> --by <you> --why "what to change"',
  hold: 'was what it tested taken out too? npm run task -- train release <ID> --by <you> --why "…". Else: train dequeue <ID>, the same way',
  red: 'find what broke the branch; add one task that mends it: --priority P0, the role and track of that code',
  halted: 'read npm run agent -- logs <name> of the last three; mend the cause, then npm run studio -- resume --by <you> --why "…"',
};
const MONEY =
  /\b(buy|purchas\w*|pay|paid|payment|subscri\w*|licen[cs]e fee|budget|spend\w*|price|account|contract|legal|sign(?:ed|ature)?)\b/i;
/** Its own leash and the purse: no lane that touches these is released by it. */
const LEASH = [
  'overseer',
  'owner-acts',
  'permission',
  'lane-release',
  'train-queue',
  'beta-mode',
  'decisions-log',
  'money',
  'task-budget',
  'agent-env',
  'lane-tier',
  'tiers',
  'config-proposal',
]
  .map((n) => `harness/${n}.mjs`)
  .concat('studio/budget.json', 'studio/mode.json', 'studio/prices.json', 'studio/roles/overseer.md', '.env*');

/** A waiting thing as the overseer sees it: { key, kind, task, line, owner } (owner: why it is the owner's own, or ''). */
export function asItem(n) {
  const asks = n.kind === 'question';
  const topic = !asks
    ? ''
    : ownerOnlyTopic(n.line)?.what ||
      (MONEY.test(n.line) && 'money, an account or a signature') ||
      (/\b(bible|intake|vision|pillars?)\b/i.test(n.line) && 'what the game is') ||
      '';
  const owner = MOVES[n.kind] ? topic : n.kind === 'design' ? 'how it looks' : 'a signature';
  return { key: n.task || `${n.kind}${n.track ? `:${n.track}` : ''}`, kind: n.kind, task: n.task || null, line: n.line, owner };
}

/** The first file of a lane that only the owner lets through, or ''. */
export function neverFile(root, files) {
  const own = readJson(path.join(root, 'studio', 'protected.json'), {})?.globs || [];
  const globs = [...own, ...LEASH, ...STAND_IN_NEVER.filter((g) => !['harness/**', 'scripts/**'].includes(g))];
  return files.find((f) => matchAny(f, globs)) || '';
}

/**
 * '' or why this session may not decide on `subject` now. Only for an overseer session; everybody else has rules of their own.
 * kinds: what a held lane is held for; a test that went with what it tested is the one weakening it may let through.
 */
export function refusal(subject, { why = '', kinds = null, budget = false, files = [], root = mainRoot(), env = process.env } = {}) {
  if (!isOverseer(env)) return '';
  const tail = 'Leave it: it stays on the list for the game dev.';
  const x = readJson(file(root), {})?.items?.[subject];
  if (!x || x.given !== env.STUDIO_LOCK_OWNER) return `Refused: ${subject} was not given to you to decide. ${tail}`;
  if (x.owner) return `Refused: ${subject} is the owner's own (${x.owner}). ${tail}`;
  if (String(why).trim().length < 15) return 'Say why, in a sentence the game dev can check: --why "…"';
  if (budget) return `Refused: ${subject} used up its budget. Split it into smaller tasks, or drop it.`;
  const bad = kinds?.filter((k) => k !== 'test-gone') || [];
  if (kinds && (bad.length || !kinds.length))
    return `Refused: ${bad.join(', ') || 'an unread lane'} is not yours to let through: npm run task -- train dequeue ${subject}`;
  const never = neverFile(root, files);
  return never ? `Refused: it changes ${never}, which only the owner lets through. ${tail}` : '';
}

/** Writes an overseer's decision down and tells the game dev; nothing for anybody else. */
export function decided(action, subject, { why = '', undo = '', root = mainRoot(), env = process.env } = {}) {
  if (!isOverseer(env)) return;
  const by = env.STUDIO_LOCK_OWNER;
  const items = readItems(root);
  if (items[subject]) save(root, { ...items, [subject]: { ...items[subject], given: null } });
  logDecision({ action, subject, by, as: ROLE, why, undo, root });
  emitEvent({
    type: 'overseer.decided',
    agent: by,
    to: 'human',
    ...(/^T-\d+$/.test(subject) ? { task: subject } : {}),
    msg: `Decided without you: ${action} ${subject}: ${cut(why, 240)}${undo ? `. To undo: ${undo}` : ''}`,
  });
}
/** What it decided in the last day: one line each. */
export const decisions = (events = readRecentEvents(20000), now = Date.now()) =>
  events
    .filter((e) => e.type === 'overseer.decided' && now - Date.parse(e.ts) < 86400000)
    .map((e) => e.msg.replace(/^Decided without you: /, ''));

// ---- the look -------------------------------------------------------------------------------------------------------

export const readItems = (root = mainRoot()) => readJson(file(root), {})?.items || {};
/** gone: what was settled in the last day and how often it was looked at, so a thing that keeps coming back goes to the game dev. */
const save = (root, items, gone = readJson(file(root), {})?.gone || {}) => writeJson(file(root), { items, gone });
/** When an item is decided without the game dev (ms), or null: never. */
export const dueAt = (x, env = process.env) =>
  !x || x.owner || x.mine || x.left || waitMin(env) === null ? null : Math.max(x.since, x.triedAt || 0) + waitMin(env) * 60000;

/**
 * One look, by the loop: notes what is new and tells the game dev until when to answer; starts one session for what is due.
 * needs: digest.mjs needsPerson(). agent: harness/agent.mjs. Returns lines for the loop's own record.
 */
export function look({ needs, agent, root = mainRoot(), now = Date.now(), env = process.env }) {
  const wait = waitMin(env);
  if (wait === null) return [];
  const was = readItems(root);
  const items = {};
  const gone = Object.fromEntries(Object.entries(readJson(file(root), {})?.gone || {}).filter(([, x]) => now - x.at < 86400000));
  for (const n of needs.map(asItem)) {
    const old = was[n.key]?.kind === n.kind ? was[n.key] : null;
    items[n.key] = { since: now, tries: gone[n.key]?.tries || 0, ...old, ...n };
    if (!old && !n.owner)
      emitEvent({
        type: 'overseer.waits',
        agent: 'loop',
        to: 'human',
        ...(n.task ? { task: n.task } : {}),
        msg:
          `${cut(n.line, 220)}. No answer by ${hhmm(now + wait * 60000)}: ` +
          `the overseer decides, unless you say: npm run studio -- mine ${n.key} --by <you>`,
      });
  }
  for (const [k, x] of Object.entries(was)) if (!items[k] && x.tries) gone[k] = { tries: x.tries, at: now };
  const said = [];
  const busy = agent.sessions().find((s) => s.running && s.role === ROLE);
  for (const x of busy ? [] : Object.values(items).filter((y) => y.tries >= TRIES && !y.left && dueAt(y, env) <= now)) {
    x.left = true;
    emitEvent({
      type: 'overseer.left',
      agent: 'loop',
      to: 'human',
      status: 'blocked',
      msg: `The overseer looked at ${x.key} ${TRIES} times and it still waits, now for you: ${cut(x.line, 220)}`,
    });
  }
  const due = Object.values(items).filter((x) => dueAt(x, env) !== null && dueAt(x, env) <= now);
  if (due.length && !busy) {
    // Written first: the session asks for its list as soon as it starts.
    const name = agent.nextAgentName(ROLE);
    save(root, Object.fromEntries(Object.entries(items).map(([k, x]) => [k, due.includes(x) ? { ...x, given: name } : x])), gone);
    const r = agent.startAgent({ role: ROLE, agent: name, by: 'loop' }, { detach: true });
    said.push(r.ok ? `the overseer (${name}) looks at ${due.map((x) => x.key).join(', ')}` : `the overseer: ${r.message}`);
    if (r.ok) for (const x of due) Object.assign(x, { given: name, tries: x.tries + 1, triedAt: now });
  }
  save(root, items, gone);
  return said;
}

/** The game dev keeps one: nobody else decides it. */
export function keep(key, { by, root = mainRoot() }) {
  const items = readItems(root);
  if (!String(by || '').trim()) return { ok: false, message: 'Say who: --by <name>.' };
  if (!items[key]) return { ok: false, message: `${key || 'That'} is not waiting. Waiting: ${Object.keys(items).join(', ') || 'nothing'}` };
  save(root, { ...items, [key]: { ...items[key], mine: by, given: null } });
  return { ok: true, message: `${key} waits for you, ${by}. The overseer leaves it.` };
}

/** What `npm run studio -- overseer` prints: to a session its own items with the command for each, to a person all of them. */
export function overseerText({ root = mainRoot(), env = process.env } = {}) {
  const me = isOverseer(env) ? env.STUDIO_LOCK_OWNER : '';
  const all = Object.values(readItems(root));
  if (me) {
    const mine = all.filter((x) => x.given === me && !x.owner && !x.mine);
    return mine.length
      ? mine
          .map((x) => `${x.key} (${x.kind}): ${x.line}\n   → ${MOVES[x.kind].replaceAll('<ID>', x.key).replaceAll('<you>', me)}`)
          .join('\n')
      : 'Nothing is yours to decide. You are done.';
  }
  const who = (x) => {
    if (x.owner) return `yours (${x.owner})`;
    if (x.mine) return `kept by ${x.mine}`;
    if (x.left) return 'yours: the overseer could not settle it';
    return dueAt(x, env) === null ? 'yours: the overseer is off' : `the overseer decides after ${hhmm(dueAt(x, env))}`;
  };
  const past = decisions();
  return [
    waitMin(env) === null
      ? 'The overseer is off (STUDIO_OVERSEER_WAIT_MIN).'
      : `The overseer decides what nobody answers in ${waitMin(env)} minutes, while the studio runs.`,
    ...(all.length ? all.map((x) => `  ${x.key} (${x.kind}), ${who(x)}: ${cut(x.line, 160)}`) : ['  Nothing waits.']),
    ...(past.length ? ['Decided without you in the last day:', ...past.map((l) => `  ${l}`)] : []),
  ].join('\n');
}

export function command(cmd, key, by) {
  const r = cmd === 'mine' ? keep(key, { by }) : { ok: true, message: overseerText() };
  (r.ok ? console.log : console.error)(r.message);
  return r.ok ? 0 : 1;
}

/** `npm run studio -- resume`: may agents start again? Says why not. */
export async function resume({ by, why = '', env = process.env }) {
  const { clearStop, readStop } = await import('./board.mjs');
  const paused = env.STUDIO_ROLE && readStop();
  const no = paused ? `Refused: ${paused.by} paused the studio, so a person resumes it.` : refusal('halted', { why, env });
  if (no) {
    console.error(no);
    return false;
  }
  clearStop(by || 'a person');
  decided('resume', 'halted', { why, undo: 'npm run studio -- pause --by <name>', env });
  return true;
}
