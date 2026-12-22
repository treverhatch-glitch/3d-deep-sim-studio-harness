#!/usr/bin/env node
/**
 * harness/unity-validator-batch.mjs: many C# validators (engine/_unity/Assets/Editor/Validators, IStudioValidator) in
 * one Unity editor. A warm editor service that has this project open answers; else one batch-mode editor starts.
 *   runValidatorBatch({ root, dir, ids })       async
 *   runValidatorBatchSync({ root, dir, ids })   the same in a child process, for a caller that cannot wait
 *   node harness/unity-validator-batch.mjs --dir <project> [--ids a,b] [--root <studio>] [--timeout-min n]
 * -> { ok, ran, via: warm | headless, results: [{ id, ok, problems, ms }], missing, why, ms }. ran false: the editor gave
 * no verdict (busy, no RAM figure, timed out, compile errors), so nobody's project is at fault, and ok is false too.
 * A validator that was asked for, or that the project's own code declares, and is not in the answer has failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { editorAlive, editorCommand, healthy, INSTANCES, readInstance, sendRequest } from './editor-service.mjs';
import { flagValueOf, num, realOrResolved, walkFiles } from './helpers.mjs';
import { liveFreeRamGb } from './machine-headroom.mjs';
import { assertSafeUnityArgs, underHeavy } from './unity.mjs';
import { mainRoot } from './worktree.mjs';

const SELF = fileURLToPath(import.meta.url);
const ID = /^[a-z0-9][a-z0-9.-]*$/;
const TIMEOUT_MIN = 30;
/** How long a start may wait for the machine:heavy lock (STUDIO_HEAVY_WAIT_MIN's default), with room to spare. */
const LOCK_WAIT_MIN = 65;
const say = (m) => process.stderr.write(`[unity-validators] ${m}\n`);

/** The ids the project's own editor code declares: `string Id => "..."` in a file that names IStudioValidator. */
export function declaredValidators(dir) {
  const ids = new Set();
  for (const file of walkFiles(path.join(dir, 'Assets'), (f) => f.endsWith('.cs'))) {
    const text = fs.readFileSync(file, 'utf8');
    if (!/:\s*[^{]*\bIStudioValidator\b/.test(text)) continue;
    for (const m of text.matchAll(/\bstring\s+Id\s*(?:=>|\{\s*get\s*(?:=>|\{\s*return))\s*"([^"]+)"/g)) ids.add(m[1]);
  }
  return [...ids].sort();
}

/** One verdict per expected id and per id that answered; null when the answer has no results list. */
export function judgeBatch(answer, expected) {
  if (!Array.isArray(answer?.results)) return null;
  const byId = new Map();
  for (const r of answer.results) {
    const id = String(r?.id || '(no id)');
    const problems = (Array.isArray(r?.problems) ? r.problems : ['its result has no problems list']).map(String);
    if (r?.ok !== true && !problems.length) problems.push('it failed and gave no reason');
    if (byId.has(id)) problems.push('it answered more than once');
    const all = [...(byId.get(id)?.problems || []), ...problems];
    byId.set(id, { id, ok: !all.length, problems: all, ms: Number(r?.ms) || 0 });
  }
  const missing = expected.filter((id) => !byId.has(id));
  for (const id of missing) byId.set(id, { id, ok: false, problems: ['no result: it is not in the editor\'s answer'], ms: 0 });
  return { results: [...byId.values()], missing };
}

/** The service instance with this project open in a live editor: { instance, healthy, why } or null. */
function warmInstance(root, engine, dir, env) {
  for (const instance of INSTANCES) {
    const rec = readInstance(root, engine, instance);
    if (!rec?.pid || !rec.project || realOrResolved(rec.project) !== realOrResolved(dir) || !editorAlive(rec)) continue;
    const h = healthy(engine, { root, instance, env });
    return { instance, healthy: h.ok, why: h.why };
  }
  return null;
}

/** Asks the warm editor. { asked, why, timedOut, held }: held means it still has the project open, so no second may start. */
async function askWarm({ root, engine, dir, ids, out, timeoutMs, env }) {
  const warm = warmInstance(root, engine, dir, env);
  if (!warm) return { asked: false, why: 'no warm editor has this project open' };
  if (!warm.healthy) return { asked: false, held: true, why: `the warm editor (${warm.instance}) is not well: ${warm.why}` };
  const opts = { root, instance: warm.instance, env, timeoutMs, log: say };
  const r = await sendRequest(engine, 'validate-batch', { validators: ids, out }, opts);
  return { asked: true, why: r.why || '', timedOut: r.timedOut === true, held: editorAlive(readInstance(root, engine, warm.instance)) };
}

/** The headless editor's arguments. No -quit (RunBatch ends the editor), and no -runTests, so not buildUnityBatchArgs. */
export const headlessArgs = ({ dir, ids, out }) => assertSafeUnityArgs(['-batchmode', '-nographics', '-projectPath', dir,
  '-executeMethod', 'StudioValidatorRunner.RunBatch', '-studioValidators', ids.join(','), '-studioValidatorOut', out, '-logFile', '-']);

/** One batch-mode editor under machine:heavy, whose floor measures free RAM; an unreadable figure starts nothing. */
function startHeadless({ root, dir, args, timeoutMs, env, freeRam }) {
  const free = freeRam({ env });
  if (!Number.isFinite(free)) return { busy: 'free RAM is unknown: no editor is started' };
  const [cmd, pre] = editorCommand();
  const opts = { windowsHide: true, cwd: dir, encoding: 'utf8', env, timeout: Math.round(timeoutMs), maxBuffer: 256 * 1024 * 1024 };
  const start = () => spawnSync(cmd, [...pre, ...args], opts);
  const h = underHeavy(`unity validators (${path.basename(dir)})`, start, { heavyRoot: root, log: say });
  return h.busy ? { busy: h.busy } : h.value;
}

/** Why a finished headless run counts as no verdict, or ''. RunBatch exits 0 (all passed) or 1 (one failed). */
function headlessFault(r, timeoutMs) {
  if (r.busy) return `the editor did not start: ${r.busy}`;
  if (r.error?.code === 'ETIMEDOUT') return `the editor did not finish within ${Math.round(timeoutMs / 1000)} s and was ended`;
  if (r.error) return `the editor could not start: ${r.error.message}`;
  if (r.status === 0 || r.status === 1) return '';
  const log = `${r.stdout || ''}${r.stderr || ''}`;
  const lines = log.match(/[^\s]+\.cs\(\d+,\d+\): error CS\d+:[^\n]*|\[studio-validators\][^\n]*/g) || [];
  const said = [...new Set(lines)].slice(0, 3);
  return `the editor ended with ${r.signal || `exit ${r.status}`}${said.length ? `: ${said.join(' | ')}` : ''}`;
}

function readAnswer(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    return { unread: e.code === 'ENOENT' ? 'it wrote no report' : `its report is unreadable: ${e.message}` };
  }
}

/** service(o) and runner(o) replace the warm client and the headless start; service false goes straight to headless. */
export async function runValidatorBatch({ dir, ids = 'all', service = askWarm, runner = startHeadless, root = mainRoot(),
  engine = 'unity', timeoutMs = TIMEOUT_MIN * 60000, env = process.env, freeRam = liveFreeRamGb } = {}) {
  const t0 = Date.now();
  const no = (why, extra = {}) => ({ ok: false, ran: false, via: null, results: [], missing: [], why, ms: Date.now() - t0, ...extra });
  if (!dir || !fs.existsSync(path.join(dir, 'Assets'))) return no(`${dir || '(no folder)'} is not a Unity project folder`);
  const asked = ids === 'all' || !ids ? ['all'] : [...new Set([ids].flat().map(String))];
  const bad = asked.filter((id) => !ID.test(id));
  if (bad.length || !asked.length) return no(`not a validator id: ${bad.join(', ') || '(none given)'}`);
  const folder = path.join(root, '.studio', 'validator-batch');
  const project = path.resolve(dir);
  const name = `${Date.now()}-${process.pid}-${randomBytes(4).toString('hex')}`;
  const o = { root, engine, dir: project, ids: asked, timeoutMs, env, freeRam };
  const files = [];
  const outFile = (via) => { files.push(path.join(folder, `${name}-${via}.json`)); return files.at(-1); };
  try {
    const expected = asked.includes('all') ? declaredValidators(project) : asked;
    fs.mkdirSync(folder, { recursive: true });
    const done = (via, answer) => {
      const j = judgeBatch(answer, expected);
      if (!j || !j.results.length) return null;
      const red = j.results.filter((r) => !r.ok);
      return { ok: !red.length, ran: true, via, ...j, why: red.map((r) => `${r.id}: ${r.problems[0]}`).join('; '), ms: Date.now() - t0 };
    };
    let warmWhy = '';
    if (service) {
      const out = outFile('warm');
      const w = await service({ ...o, out });
      const answer = w.asked && !w.timedOut ? readAnswer(out) : null;
      const r = answer && done('warm', answer);
      if (r) return r;
      warmWhy = [w.why, answer?.unread].filter(Boolean).join('; ');
      const held = `${warmWhy}; it holds the project, so no other editor can open it`;
      if (w.held) return no(held, { via: 'warm', timedOut: Boolean(w.timedOut) });
    }
    const out = outFile('headless');
    const run = await runner({ ...o, out, args: headlessArgs({ dir: project, ids: asked, out }) });
    const fault = headlessFault(run, timeoutMs);
    const extra = { via: 'headless', timedOut: run.error?.code === 'ETIMEDOUT', ...(warmWhy ? { warm: warmWhy } : {}) };
    if (fault) return no(fault, extra);
    const answer = readAnswer(out);
    const r = done('headless', answer);
    if (r) return { ...r, ...extra };
    return no(`the editor ended with exit ${run.status}, but ${answer.unread || 'its report lists no validator'}`, extra);
  } catch (e) {
    return no(`the validator batch could not run: ${e.message}`);
  } finally {
    for (const f of files) fs.rmSync(f, { force: true });
  }
}

/** runValidatorBatch in a child process; a child that gives no answer is { ok: false, ran: false }. */
export function runValidatorBatchSync({ dir, ids = 'all', root = mainRoot(), engine = 'unity',
  timeoutMs = TIMEOUT_MIN * 60000, env = process.env } = {}) {
  const args = [SELF, '--dir', path.resolve(dir), '--ids', [ids].flat().join(','), '--root', root, '--engine', engine,
    '--timeout-min', String(timeoutMs / 60000)];
  // A warm try, the lock and a headless try, each with its own limit inside the child.
  const limit = Math.round(2 * timeoutMs + LOCK_WAIT_MIN * 60000);
  const r = spawnSync(process.execPath, args, { windowsHide: true, encoding: 'utf8', timeout: limit, env, maxBuffer: 64 * 1024 * 1024 });
  if (r.stderr) process.stderr.write(r.stderr);
  try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch (e) {
    const said = String(r.stderr || e.message).trim().slice(-300);
    return { ok: false, ran: false, via: null, results: [], missing: [],
      why: `the validator batch gave no answer (${r.error?.message || `exit ${r.status}`}): ${said}` };
  }
}

async function main() {
  const flag = flagValueOf(process.argv.slice(2));
  const dir = flag('dir');
  if (!dir) {
    say('usage: --dir <project> [--ids a,b] [--root <studio>] [--engine unity] [--timeout-min 30]');
    process.exitCode = 2;
    return;
  }
  const ids = String(flag('ids') || 'all').split(',').map((s) => s.trim()).filter(Boolean);
  const root = flag('root');
  const r = await runValidatorBatch({ dir: path.resolve(dir), ids, engine: flag('engine') || 'unity',
    timeoutMs: num(flag('timeout-min'), TIMEOUT_MIN) * 60000, ...(root ? { root: path.resolve(root) } : {}) });
  console.log(JSON.stringify(r));
  process.exitCode = r.ok ? 0 : r.ran ? 1 : 3;
}

if (process.argv[1] && path.resolve(process.argv[1]) === SELF) {
  main().catch((e) => { say(e.stack || e.message); process.exitCode = 3; });
}
