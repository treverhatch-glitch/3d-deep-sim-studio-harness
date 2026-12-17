/**
 * harness/media-job.mjs — pictures and a short film of the kept build, made by the game's own commands and posted.
 * studio/game.json engines.<x>.media = { tour, cut, post } (false: off). tour and cut: { cmd, files, timeoutMin } (files: the
 * globs under {out} the command promises); post: { files, text } (the harness posts them through the Communicator's
 * webhook) or { cmd }. Commands may use {build} {exe} {out} {run} {tour} {cut} {commit} {mark}. The harness only
 * sequences the steps, checks that every promised file exists and reports: a missing file fails the run loudly and
 * nothing is posted. The build is the newest runnable one kept (playtest.mjs newestPlayable), red or not; its mark is
 * named in the post. Run as a program job (`npm run job -- media`), so it waits for RAM like a train:
 *   node harness/media-job.mjs --engine <x> [--json]    prints one JSON result; exit 0 ok, 1 failed, 2 not set up
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagOf, nameGlobRe, slash } from './helpers.mjs';
import { newestPlayable } from './playtest.mjs';

const STEPS = ['tour', 'cut'];
const KEEP_RUNS = 5;
const RUN_RE = /^\d{8}-\d{6}$/;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const globs = (f) => (Array.isArray(f) ? f : typeof f === 'string' && f ? [f] : []).map(String).filter(Boolean);

/** engines.<x>.media checked: { off } | { bad } | { tour, cut, post } with each step's cmd, files and timeoutMin. */
export function mediaConfig(root, engine) {
  const m = readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.[engine]?.media;
  const at = `engines.${engine}.media`;
  if (m === false) return { off: true, why: `${at} is false` };
  if (!isObj(m)) return { bad: `${at} is not set: { "tour": { "cmd", "files" }, "cut": { "cmd", "files" }, "post": { "files" } }` };
  const out = {};
  for (const name of STEPS) {
    const s = typeof m[name] === 'string' ? { cmd: m[name] } : m[name];
    if (!isObj(s) || typeof s.cmd !== 'string' || !s.cmd.trim()) return { bad: `${at}.${name}.cmd is missing` };
    if (!globs(s.files).length) return { bad: `${at}.${name}.files is missing: the files its command promises (globs under {out})` };
    out[name] = { cmd: s.cmd.trim(), files: globs(s.files), timeoutMin: Number(s.timeoutMin) > 0 ? Number(s.timeoutMin) : 10 };
  }
  const p = typeof m.post === 'string' ? { cmd: m.post } : m.post;
  if (!isObj(p) || (!globs(p.files).length && !(typeof p.cmd === 'string' && p.cmd.trim()))) {
    return { bad: `${at}.post needs files (posted through the webhook) or a cmd` };
  }
  const text = typeof p.text === 'string' ? p.text : '{label}: tour and cut of {commit} ({mark})';
  out.post = { cmd: typeof p.cmd === 'string' && p.cmd.trim() ? p.cmd.trim() : null, files: globs(p.files), text,
    timeoutMin: Number(p.timeoutMin) > 0 ? Number(p.timeoutMin) : 5 };
  return out;
}

/** {name} placeholders filled from vars; unknown names stay as they are. */
export const fill = (text, vars) => String(text).replace(/\{(\w+)\}/g, (all, k) => (vars[k] !== undefined ? String(vars[k]) : all));

/** The files a glob names: an absolute pattern, or one under `base`; the glob is in the last part only. Sorted paths. */
export function matchFiles(pattern, base) {
  const abs = path.isAbsolute(pattern) ? pattern : path.join(base, pattern);
  const dir = path.dirname(abs);
  const re = nameGlobRe(path.basename(abs));
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  return names.filter((n) => re.test(n)).map((n) => path.join(dir, n)).filter((f) => fs.statSync(f).isFile()).sort();
}

/** One command under its time limit, its output in <out>/step.log: { code, why }. */
function defaultExec(cmd, { cwd, out, timeoutMin, env }) {
  const r = spawnSync(cmd, { cwd, shell: true, windowsHide: true, encoding: 'utf8', env, maxBuffer: 64 * 1024 * 1024,
    timeout: Math.round(timeoutMin * 60000) });
  fs.writeFileSync(path.join(out, 'step.log'), `${r.stdout || ''}${r.stderr || ''}`);
  if (r.error?.code === 'ETIMEDOUT') return { code: null, why: `ran over its ${timeoutMin} min limit` };
  if (r.error) return { code: null, why: r.error.message };
  return { code: r.status, why: r.status === 0 ? '' : `exited ${r.status ?? r.signal}` };
}

/** The run folder <root>/.studio/engine/<x>-media/<stamp>; older runs past KEEP_RUNS go. */
function runFolder(root, engine, now) {
  const base = path.join(root, '.studio', 'engine', `${engine}-media`);
  const run = path.join(base, new Date(now).toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15));
  fs.mkdirSync(run, { recursive: true });
  const old = fs.readdirSync(base).filter((n) => RUN_RE.test(n)).sort().slice(0, -KEEP_RUNS);
  for (const n of old) fs.rmSync(path.join(base, n), { recursive: true, force: true });
  return run;
}

/** The post step: the game's own command, or the promised files through the Communicator's webhook. { ok, why, sent } */
async function postStep({ root, cfg, vars, run, env, deps }) {
  if (cfg.cmd) {
    fs.mkdirSync(path.join(run, 'post'), { recursive: true });
    const opts = { cwd: root, out: path.join(run, 'post'), timeoutMin: cfg.timeoutMin, env };
    const x = (deps.exec || defaultExec)(fill(cfg.cmd, vars), opts);
    return { ok: x.code === 0, why: x.why ? `post: ${x.why}` : '' };
  }
  const files = cfg.files.flatMap((g) => matchFiles(fill(g, vars), run));
  if (!files.length) return { ok: false, why: `post: no file matches ${cfg.files.join(', ')}` };
  const hook = deps.hook !== undefined ? deps.hook : (await import('./communicator.mjs')).commWebhook(env, root);
  if (!hook?.url) return { ok: false, why: `post: no webhook is set; the files are in ${slash(run)}` };
  const post = deps.postFiles || (await import('./report-post.mjs')).postFiles;
  const list = files.map((f) => ({ name: path.basename(f), path: f }));
  const r = await post(hook.url, { content: fill(cfg.text, vars), files: list }, { root });
  return { ok: Boolean(r?.ok), why: r?.ok ? '' : `post: ${r?.why || 'failed'}`, sent: r?.sent || 0 };
}

/**
 * Tour, cut, post. { ok, why, build, mark, commit, run, steps: [{ name, code, files, why }], posted }. Never throws for a
 * step: a failed command or a missing promised file ends the run (ok false) before the post. deps: { exec, hook, postFiles, emit }.
 */
export async function runMedia({ root = REPO_ROOT, engine, now = Date.now(), env = process.env, deps = {} } = {}) {
  const cfg = mediaConfig(root, engine);
  if (cfg.off || cfg.bad) return { ok: false, setup: true, why: cfg.why || cfg.bad, steps: [] };
  const b = newestPlayable(root, engine);
  const none = `no runnable ${engine} build is kept (engines.${engine}.builds.dir, the land builds): nothing to film`;
  if (!b) return { ok: false, why: none, steps: [] };
  const run = runFolder(root, engine, now);
  const vars = { build: path.dirname(b.output), exe: b.output, run, commit: String(b.commit || 'unknown').slice(0, 8),
    mark: b.mark === 'fail' ? 'MARKED RED' : b.mark || 'unmarked', label: engine };
  for (const s of STEPS) vars[s] = path.join(run, s);
  const res = { ok: true, why: '', build: vars.build, mark: b.mark || null, commit: b.commit || null, run, steps: [], posted: false };
  for (const name of STEPS) {
    fs.mkdirSync(vars[name], { recursive: true });
    const s = cfg[name];
    const opts = { cwd: root, out: vars[name], timeoutMin: s.timeoutMin, env };
    const x = (deps.exec || defaultExec)(fill(s.cmd, { ...vars, out: vars[name] }), opts);
    const found = s.files.map((g) => matchFiles(fill(g, vars), vars[name]));
    const missing = s.files.filter((g, i) => !found[i].length);
    const files = found.flat().map((f) => slash(path.relative(run, f)));
    const gone = `${name}: a promised file is missing: ${missing.join(', ')} in ${slash(vars[name])}`;
    const why = x.code !== 0 ? `${name}: ${x.why}` : missing.length ? gone : '';
    res.steps.push({ name, code: x.code, files, why });
    if (why) { Object.assign(res, { ok: false, why }); break; }
  }
  if (res.ok) {
    const p = await postStep({ root, cfg: cfg.post, vars, run, env, deps });
    Object.assign(res, { ok: p.ok, why: p.why, posted: p.ok, sent: p.sent || 0 });
  }
  writeJson(path.join(run, 'media.json'), res);
  const msg = `${engine} media of ${vars.commit} (${vars.mark}): ${res.ok ? `posted (${res.sent || 0} file(s))` : `FAILED: ${res.why}`}`;
  try {
    const steps = res.steps.map((s) => ({ name: s.name, code: s.code, files: s.files.length }));
    const meta = { engine, ok: res.ok, mark: res.mark, commit: res.commit, run: slash(run), steps };
    (deps.emit || emitEvent)({ type: 'engine.media', agent: 'media-job', track: `engine:${engine}`, status: res.ok ? 'ok' : 'error',
      msg: msg.slice(0, 400), meta });
  } catch (e) { process.stderr.write(`[media] not recorded: ${e.message}\n`); }
  return res;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const argv = process.argv.slice(2);
    const engine = flagOf(argv)('engine');
    if (!engine) { console.error('Usage: node harness/media-job.mjs --engine <x> [--json]'); process.exit(2); }
    const r = await runMedia({ engine });
    console.log(argv.includes('--json') ? JSON.stringify(r) : `[media] ${r.ok ? `done: ${r.run}` : `FAILED: ${r.why}`}`);
    process.exit(r.ok ? 0 : r.setup ? 2 : 1);
  })();
}
