/**
 * harness/playthrough-wire.mjs — the playthrough lane's side of the file mailbox (docs/PLAYTHROUGH.md): the studio's
 * settings (studio/playthrough.json over the defaults here), one command per request file, the caps rule (a command the
 * bridge does not list is never sent), the persona rules (blue: no state, act or eval, no speed over 3) and the launch
 * of the game through the machine's heavy lock (harness/heavy.mjs start: a detached job that holds a slot while the
 * game runs). The harness, not the agent, talks to the game: every request goes through send().
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './event.mjs';
import { readJson, sleepMs } from './fsafe.mjs';
import { enginesConfig } from './engine-tracks.mjs';
import { isObj, realOrResolved } from './helpers.mjs';
import { loadWire } from './playthrough-wire-list.mjs';

export const CONFIG_REL = 'studio/playthrough.json';
export const WIRE = loadWire();
export const INPUTS = ['press', 'click', 'key', 'drag', 'scroll'];
export const BLUE_SPEED_MAX = 3;
const DEFAULTS = {
  box: '.studio/playthrough-box', launch: '', project: '.', startModes: ['new'], seed: 1, kind: 'gpu-playtest',
  milestones: [], world: {}, speedCap: 0, stuckTicks: 50, fpsFloor: 0, overlapShare: 0.2, minPixelChange: 0.0002,
  pausedMaxSteps: 3, saveEvery: 5, effects: [], autoDismiss: [], sev: {}, answerWaitSec: 30, pingWaitSec: 60,
  judge: { models: [], tool: 'vertex', frames: 8, inlineMaxMb: 15 },
};

/** studio/playthrough.json over the defaults: { ...cfg, exists }. A wrong-typed value keeps its default. */
export function playthroughConfig(root = REPO_ROOT) {
  const own = readJson(path.join(root, CONFIG_REL));
  const o = isObj(own) ? own : {};
  const out = { ...DEFAULTS, exists: isObj(own) };
  for (const [k, d] of Object.entries(DEFAULTS)) {
    if (o[k] === undefined || o[k] === null) continue;
    if (Array.isArray(d) ? Array.isArray(o[k]) : isObj(d) ? isObj(o[k]) : typeof o[k] === typeof d) out[k] = isObj(d) ? { ...d,
      ...o[k] } : o[k];
  }
  return out;
}

/** Why `start` may not run in this project folder (the engine train's gate folder), or ''. */
export function gateFolderRefusal(cfg, root = REPO_ROOT) {
  const project = realOrResolved(path.resolve(root, cfg.project || '.'));
  for (const [engine, e] of Object.entries(enginesConfig(root))) {
    const g = typeof e?.gateWorktree === 'string' && e.gateWorktree.trim() ? realOrResolved(path.resolve(root, e.gateWorktree)) : null;
    if (g && g === project) return `The project folder ${cfg.project} is the ${engine} train's gate folder (studio/game.json` +
      ` engines.${engine}.gateWorktree): a playtest never runs on the merge gate. Point "project" in ${CONFIG_REL} at a play copy.`;
  }
  return '';
}

/** Why the harness will not send this command for this run, or '' (the caps rule, then the persona rules). */
export function refusal(cmd, args, { caps = [], persona = 'blue', wire = WIRE } = {}) {
  if (!wire.commands.includes(cmd)) return `"${cmd}" is not a command of the wire (${wire.commands.join(', ')}).`;
  if ((wire.harnessOnly || []).includes(cmd)) return `"${cmd}" is the harness's own: it sends it itself (the walk map at a run's start,` +
    ' docs/WORLD.md); a player does not.';
  if (persona === 'blue'
    && wire.redOnly.includes(cmd)) return `A blue run plays from the screen only: ${cmd} is for red runs. Use press, click, key, wait` +
      ` and what you see.`;
  if (persona === 'blue' && cmd === 'speed'
    && Number(args?.x) > BLUE_SPEED_MAX) return `A blue run keeps the speed at ${BLUE_SPEED_MAX} or under (motion and confusion` +
      ` vanish at high speed).`;
  if (!caps.includes(cmd)) return `The bridge does not list "${cmd}" in its caps (${caps.join(', ') || 'none'}): the harness did` +
    ` not send it.`;
  return '';
}

let seq = 0;
/** Puts one request in the mailbox. look(): its answer, or null for not yet. giveUp(waitSec): takes it back. */
function post(box, cmd, args) {
  const id = `${Date.now().toString(36)}-${process.pid.toString(36)}-${(seq++).toString(36)}`;
  const inDir = path.join(box, 'in'); const outFile = path.join(box, 'out', `${id}.json`);
  fs.mkdirSync(inDir, { recursive: true });
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(path.join(inDir, `${id}.tmp`), JSON.stringify({ cmd, ...args }));
  fs.renameSync(path.join(inDir, `${id}.tmp`), path.join(inDir, `${id}.json`));
  return {
    look() {
      if (!fs.existsSync(outFile)) return null;
      let a = null;
      try { a = JSON.parse(fs.readFileSync(outFile, 'utf8')); } catch { return null; }
      try { fs.rmSync(outFile, { force: true }); } catch { /* the next sweep */ }
      return a && typeof a === 'object' ? a : { ok: false, error: 'the bridge answered with something that is not an object' };
    },
    giveUp(waitSec) {
      try { fs.rmSync(path.join(inDir, `${id}.json`), { force: true }); } catch { /* the bridge took it late */ }
      return { ok: false, timeout: true,
        error: `no answer to ${cmd} in ${waitSec} s (is the game running and reading ${path.relative(REPO_ROOT, inDir) || inDir}?)` };
    },
  };
}

/** One request through the mailbox: writes in/<id>.tmp, renames it, waits for out/<id>.json. { ok, ... } or { ok: false, error }. */
export function send(box, cmd, args = {}, { waitSec = 30 } = {}) {
  const sent = post(box, cmd, args);
  const until = Date.now() + waitSec * 1000;
  while (Date.now() < until) {
    const a = sent.look();
    if (a) return a;
    sleepMs(15);
  }
  return sent.giveUp(waitSec);
}

/** send without holding the process: for a server that has others to answer meanwhile. */
export async function sendAsync(box, cmd, args = {}, { waitSec = 30 } = {}) {
  const sent = post(box, cmd, args);
  const until = Date.now() + waitSec * 1000;
  while (Date.now() < until) {
    const a = sent.look();
    if (a) return a;
    await delay(15);
  }
  return sent.giveUp(waitSec);
}

/** The launch command's program when it is named by a path (not looked up on PATH) and no file is there, or ''. */
function missingProgram(command, cwd) {
  const m = /^\s*(?:"([^"]+)"|(\S+))/.exec(command);
  const program = m?.[1] || m?.[2] || '';
  return /[\\/]/.test(program) && !/[{}$%]/.test(program) && !fs.existsSync(path.resolve(cwd, program)) ? program : '';
}

const quoteFor = (s) => (/^[\w./:\\-]*$/.test(s) ? s : `"${String(s).replace(/"/g, '\\"')}"`);

/**
 * Launch the game for one session through the heavy lock: `heavy.mjs start --kind <cfg.kind>`. The launch command's
 * {box}, {seed}, {start} and {save} are filled in. { job, pid, box } or { error }.
 */
export function launch(cfg, { box, seed, start, save = '', label, root = REPO_ROOT }) {
  if (!cfg.launch) return { error: `No launch command: set "launch" in ${CONFIG_REL}.` };
  if (save && !cfg.launch.includes('{save}')) return { error: `Starting from a save needs {save} in the launch command (${CONFIG_REL}).` };
  const cmd = cfg.launch.replaceAll('{box}', quoteFor(box)).replaceAll('{seed}', String(seed)).replaceAll('{start}', quoteFor(start))
    .replaceAll('{save}', save ? quoteFor(save) : '');
  const gone = missingProgram(cfg.launch, path.resolve(root, cfg.project || '.'));
  if (gone) return { error: `The launch command in ${CONFIG_REL} starts ${gone}, which is not there: build the game first`
    + ' (npm run engine:build).' };
  fs.rmSync(box, { recursive: true, force: true });
  fs.mkdirSync(box, { recursive: true });
  const heavy = path.join(path.dirname(fileURLToPath(import.meta.url)), 'heavy.mjs');
  const r = spawnSync(process.execPath, [heavy, 'start', '--kind', cfg.kind, '--label', label, '--json', '--', cmd],
    { cwd: path.resolve(root, cfg.project || '.'), encoding: 'utf8', windowsHide: true });
  let j = null;
  try { j = JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { /* below */ }
  if (r.status !== 0
    || !j?.id) return { error: `The launch through the heavy lock failed: ${String(r.stderr || r.stdout).trim().slice(-300)}` };
  return { job: j.id, pid: j.pid, box };
}

/** Ping until the bridge answers (cfg.pingWaitSec). The ping answer, or { ok: false, error }. */
export function pingUntil(box, cfg) {
  const until = Date.now() + cfg.pingWaitSec * 1000;
  let last = null;
  while (Date.now() < until) {
    last = send(box, 'ping', {}, { waitSec: Math.min(5, cfg.pingWaitSec) });
    if (last.ok) return last;
  }
  return { ok: false, error: `The game did not answer a ping in ${cfg.pingWaitSec} s: ${last?.error || ''}` };
}

/** Stop a launched session's heavy job (after quit, or when the game did not answer). */
export function stopJob(job, by, root = REPO_ROOT) {
  if (!job) return;
  const heavy = path.join(path.dirname(fileURLToPath(import.meta.url)), 'heavy.mjs');
  spawnSync(process.execPath, [heavy, 'wait', job, '--timeout-min', '0.1'], { cwd: root, encoding: 'utf8', windowsHide: true });
  spawnSync(process.execPath, [heavy, 'stop', job, '--by', by || 'playthrough'], { cwd: root, encoding: 'utf8', windowsHide: true });
}
