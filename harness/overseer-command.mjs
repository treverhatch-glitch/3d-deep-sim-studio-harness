/**
 * harness/overseer-command.mjs — one command for every action an overseer takes (harness/overseer.mjs runs it):
 *   npm run -s overseer -- clear|cancel|hold|release|decide|quarantine|close [<subject>] --evidence <file|text> --by <name>
 * so one allow rule in a coding agent's settings covers them all. It adds no right: the action is the existing command, run
 * as a child, whose own check decides. It asks for evidence, and writes who, what and why to .studio/overseer.jsonl first: an
 * action whose line cannot be written does not run. A file given as evidence is named with its size and hash, never copied.
 * Each action takes the flags in ACTIONS and no other, so the one rule cannot carry anything else.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { appendLine } from './fsafe.mjs';
import { actId, realOrResolved, sha256File, slash } from './helpers.mjs';
import { holdRefusal } from './task-hold.mjs';

/** Replaces key=value secrets, bearer values and well-known token prefixes. */
function scrubSecrets(text) {
  return String(text ?? '')
    .replace(/\b(key|token|secret|password|api[_-]?key)\s*[=:]\s*["']?[A-Za-z0-9+/_=-]{20,}["']?/gi, '$1=[removed]')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [removed]')
    .replace(/\bsk-[A-Za-z0-9_-]{8,}/g, '[removed]')
    .replace(/\bghp_[A-Za-z0-9]{8,}/g, '[removed]')
    .replace(/\bAIza[A-Za-z0-9_-]{8,}/g, '[removed]');
}

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIN_WORDS = 10;
const WHY_MAX = 300;
const overseerLog = (root) => path.join(root, '.studio', 'overseer.jsonl');

const train = (verb) => (a) => ['task.mjs', 'train', verb, ...a.subjects];
/** Each action: run (script and words), subject (what it is about; '?' optional), values and switches (its own flags). */
const ACTIONS = Object.freeze({
  clear: { run: () => ['two-phase.mjs', 'clear'], subject: '', values: ['engine'], switches: ['all', 'accept-quarantined-risk'] },
  cancel: { run: train('cancel'), subject: '?<train id>', values: ['engine'], switches: [] },
  hold: { run: train('hold'), subject: '<task>', values: ['engine', 'until'], switches: [] },
  release: { run: train('release'), subject: '<task>', values: ['engine', 'permission'], switches: [] },
  decide: { run: train('decide'), subject: '<train id>', values: ['engine', 'hold'], switches: ['restart'] },
  quarantine: { run: (a) => ['engine-quarantine.mjs', ...a.subjects], subject: 'add|lift', values: ['engine', 'test', 'task', 'until'],
    switches: [] },
  close: { run: null, subject: '<task>', values: [], switches: [] },
});
const COMMON = ['evidence', 'by', 'why'];

function overseerUsage() {
  const one = ([name, a]) => [name, a.subject.replace(/^\?(.*)$/, '[$1]'), ...a.values.map((v) => `[--${v} <${v}>]`),
    ...a.switches.map((v) => `[--${v}]`)].filter(Boolean).join(' ');
  return ['Usage: npm run -s overseer -- <action> --evidence <file|text> --by <name> [--why "…"]',
    ...Object.entries(ACTIONS).map((x) => `  ${one(x)}`)].join('\n');
}

/** The words of the command: { action, subjects, flags } or { error }. An unknown flag is an error, not passed on. */
function parseAction(argv) {
  const [action, ...rest] = argv;
  const def = ACTIONS[action];
  const [subjects, flags] = [[], {}];
  for (let i = 0; i < rest.length; i += 1) {
    if (!rest[i].startsWith('--')) { subjects.push(rest[i]); continue; }
    const name = rest[i].slice(2);
    if (def.switches.includes(name)) { flags[name] = true; continue; }
    if (!COMMON.includes(name) && !def.values.includes(name)) return { error: `${action} takes no --${name}` };
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--') || !v.trim()) return { error: `--${name} needs a value` };
    if (flags[name] !== undefined) return { error: `--${name} is given twice` };
    flags[name] = v;
    i += 1;
  }
  const want = def.subject && !def.subject.startsWith('?') ? 1 : 0;
  if (subjects.length < want) return { error: `${action} needs ${def.subject}` };
  if (subjects.length > (def.subject ? 1 : 0)) return { error: `${action} got words it does not take: ${subjects.slice(want).join(' ')}` };
  if (action === 'quarantine' && !['add', 'lift'].includes(subjects[0])) return { error: 'quarantine takes add or lift' };
  return { action, subjects, flags };
}

/** What --evidence stands for: { kind: 'file', path, bytes, sha256 } or { kind: 'text', text }, or { error }. */
function readEvidence(value, cwd = process.cwd()) {
  const said = String(value || '').trim();
  if (!said) return { error: 'it needs --evidence <file|text>: what shows that this action is right' };
  const file = path.resolve(cwd, said);
  if (fs.existsSync(file)) {
    const st = fs.statSync(file);
    if (!st.isFile() || !st.size) return { error: `--evidence ${said} is not a file with something in it` };
    return { kind: 'file', path: slash(realOrResolved(file)), bytes: st.size, sha256: sha256File(file) };
  }
  if (!/\s/.test(said) && /[\\/]|\.\w{1,5}$/.test(said)) return { error: `--evidence ${said}: there is no such file` };
  const short = `--evidence "${said}" is too short: say what you saw (${MIN_WORDS} characters or more), or name a file`;
  if (said.length < MIN_WORDS) return { error: short };
  return { kind: 'text', text: scrubSecrets(said).slice(0, 1000) };
}

const shellOf = (env) => env.STUDIO_LOCK_OWNER || env.STUDIO_AGENT || (env.STUDIO_ROLE ? `a ${env.STUDIO_ROLE} session` : 'a terminal');

/** The child's arguments: the action's words, its own flags, then --by and --why (the evidence when no --why is given). */
function childArgs({ action, subjects, flags }, why) {
  const def = ACTIONS[action];
  const [script, ...words] = def.run({ subjects });
  const own = [...def.values.filter((k) => flags[k] !== undefined).flatMap((k) => [`--${k}`, flags[k]]),
    ...def.switches.filter((k) => flags[k]).map((k) => `--${k}`)];
  return [path.join(HERE, script), ...words, ...own, '--by', flags.by, '--why', why];
}

async function closeTask(root, { subjects, flags }) {
  const r = await (await import('./auto-close.mjs')).closeLanded({ root, task: subjects[0], by: flags.by });
  const line = r.closed ? `${subjects[0]} is closed: ${r.why}.`
    : `${subjects[0]} is not closed: ${r.why}. Only work that is on the target already closes this way.`;
  (r.closed ? console.log : console.error)(line);
  return r.closed ? 0 : 1;
}

function runChild(root, args) {
  const r = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit', windowsHide: true });
  if (r.error) console.error(`[overseer] the command did not start: ${r.error.message}`);
  return r.status ?? 1;
}

/**
 * Runs one action: its exit code, or null when argv names none of ACTIONS. Refused with 2 (words) or 1 (who, or no log
 * line) before anything runs. deps (tests): { run(args), close(root, action) }.
 */
export async function overseerCommand(argv, { root = null, env = process.env, deps = {} } = {}) {
  if (!Object.hasOwn(ACTIONS, argv[0] || '')) return null;
  const at = root || (await import('./worktree.mjs')).mainRoot();
  const refuse = (code, why) => { console.error(`Refused, nothing ran: ${why}${code === 2 ? `\n${overseerUsage()}` : ''}`); return code; };
  const a = parseAction(argv);
  if (a.error) return refuse(2, a.error);
  const evidence = readEvidence(a.flags.evidence);
  if (evidence.error) return refuse(2, evidence.error);
  const no = holdRefusal(a.flags.by, env);
  if (no) return refuse(1, no.replace('Say who holds it', 'Say who acts').replace(/hold a lane|holds lanes/g, 'use the overseer command'));
  const why = scrubSecrets(a.flags.why || evidence.text || `evidence: ${evidence.path}`).slice(0, WHY_MAX);
  const row = { id: actId(), action: a.action, subject: a.subjects.join(' ') || null, by: a.flags.by, shell: shellOf(env) };
  const say = (more) => {
    fs.mkdirSync(path.dirname(overseerLog(at)), { recursive: true });
    appendLine(overseerLog(at), JSON.stringify({ ...row, ...more }));
  };
  const { evidence: _e, by: _b, why: _w, ...flags } = a.flags;
  try { say({ phase: 'start', at: new Date().toISOString(), evidence, why, flags }); } catch (err) {
    return refuse(1, `the action could not be written to ${slash(overseerLog(at))} (${err.message})`);
  }
  const t0 = Date.now();
  let code = 1;
  try {
    code = a.action === 'close' ? await (deps.close || closeTask)(at, a) : (deps.run || ((args) => runChild(at, args)))(childArgs(a, why));
  } catch (err) { console.error(`[overseer] ${a.action} failed: ${err.message}`); }
  try { say({ phase: 'end', at: new Date().toISOString(), code, ms: Date.now() - t0 }); } catch (err) {
    console.error(`[overseer] the result could not be written to the log: ${err.message}`);
  }
  return code;
}
