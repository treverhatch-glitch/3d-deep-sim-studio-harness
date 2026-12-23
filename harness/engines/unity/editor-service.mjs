#!/usr/bin/env node
/**
 * harness/engines/unity/editor-service.mjs — a Unity editor that stays open: what takes a cold start minutes takes it seconds.
 *   npm run engine -- editor check [--branch <b>] [--capture <scene>[:<camera>]]   does this branch compile (and what does it look like)?
 *   npm run engine -- editor start [--project <dir>] | status | stop | request <compile|test|capture|…>   [--engine x] [--instance check|land]
 * Two editors at most: "check" has a checkout of its own (.studio/editor-service/<engine>-tree) for whoever asks, one at a time and in the
 * machine's Unity place, so never beside a land; "land" has the land's folder open, and the land's validators ask it instead of starting
 * one. Not well, or none: the caller starts an editor of its own. What a client needs is in editor-client.mjs. Exit 1: no; 3: not run.
 * STUDIO_EDITOR_SERVICE=off: never one that stays open. Its checks use a stand-in editor (qa/fixtures/fake-editor.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isMain } from '../../is-main.mjs';
import { mainRoot } from '../../main-root.mjs';
import { writeJson } from '../../fsafe.mjs';
import { spawnedIdentity } from '../../proc-identity.mjs';
import { unityBin } from './unity.mjs';
import { editorCommand as commandOf, editorMatch } from './run.mjs';
import {
  enginesOf,
  serviceSettings,
  stateDir,
  serviceFolder,
  readInstance,
  patchInstance,
  readHeartbeat,
  unityLockFile,
  healthy,
  recycleDue,
  editorAlive,
  killOwn,
  STOPPED,
  stopEditor,
  sendRequest,
  INSTANCES,
  safeName,
} from './editor-client.mjs';
import { safeRefName } from '../../engine-land.mjs';
import { engineRepo } from '../../engine-tracks.mjs';
import { withHeavy } from '../../heavy.mjs';
import { git, num, slash as fwd, stdoutOf as gitOut, sleep } from '../../helpers.mjs';
import { formatError, logErrors } from './editor-errors.mjs';
import { readyForCheckout } from './editor-checkout.mjs';
/** How to run the editor binary: [command, args before ours]. A .mjs/.js path is the stand-in editor, run with node. */
export const editorCommand = (bin = unityBin()) => commandOf(bin);

/**
 * Start the editor detached on `project` and wait for its first heartbeat. { ok, rec } or { ok: false, why, refused? }.
 * Refused when Unity's lock file shows another editor has the project open (a leftover of OUR dead editor is removed).
 */
export async function startEditor(
  engine = 'unity',
  { root = mainRoot(), instance = 'check', project, env = process.env, log = () => {} } = {},
) {
  const s = serviceSettings(root, engine, env);
  if (s.off) return { ok: false, off: true, why: 'STUDIO_EDITOR_SERVICE=off' };
  if (!project || !fs.existsSync(project)) return { ok: false, why: `the project folder ${fwd(project) || '(none)'} does not exist` };
  project = path.resolve(project);
  const old = readInstance(root, engine, instance);
  if (editorAlive(old)) return { ok: true, already: true, rec: old };
  const lockF = unityLockFile(project);
  if (fs.existsSync(lockF)) {
    const ours = old && path.resolve(old.project || '') === project;
    if (!ours)
      return {
        ok: false,
        refused: true,
        why: `another editor has ${fwd(project)} open (Temp/UnityLockfile exists); Unity allows one editor per project. If none is open, delete that file.`,
      };
    try {
      fs.rmSync(lockF, { force: true });
    } catch {
      /* the editor reports it */
    }
  }
  const folder = serviceFolder(project);
  // A request left from before (a hung one) must not be picked up by the new editor.
  for (const d of ['requests', 'responses']) {
    fs.rmSync(path.join(folder, d), { recursive: true, force: true });
    fs.mkdirSync(path.join(folder, d), { recursive: true });
  }
  fs.rmSync(path.join(folder, 'heartbeat.json'), { force: true });
  const logFile = path.join(stateDir(root), 'logs', `${safeName(engine)}-${instance}-${Date.now()}.log`);
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  const match = editorMatch(project, { bin: unityBin() });
  if (!match.ok) return { ok: false, refused: true, why: match.why };
  const [cmd, pre] = editorCommand();
  // -ignoreCompilerErrors: without it a batch editor quits on the script errors this service is there to report.
  const args = [
    ...pre,
    '-batchmode',
    '-ignoreCompilerErrors',
    '-projectPath',
    project,
    '-studioService',
    folder,
    '-studioHeartbeatSec',
    String(s.heartbeatSec),
    '-logFile',
    logFile,
  ];
  const startedAt = Date.now();
  let child;
  try {
    child = spawn(cmd, args, { detached: true, stdio: 'ignore', windowsHide: true, cwd: project, env });
  } catch (e) {
    return { ok: false, why: `could not start the editor (${cmd}): ${e.message}` };
  }
  let spawnError = null;
  child.on('error', (e) => {
    spawnError = e;
  });
  child.unref();
  if (!child.pid) {
    await sleep(50);
    return { ok: false, why: `could not start the editor (${cmd}): ${spawnError?.message || 'no process'}` };
  }
  const rec = {
    instance,
    pid: child.pid,
    identity: spawnedIdentity(child.pid, cmd, startedAt),
    project,
    folder,
    logFile,
    startedAt,
    requests: 0,
    recycle: null,
    lastSentAt: null,
  };
  patchInstance(root, engine, instance, { ...rec, recycle: null });
  log(`[editor-service] ${engine}/${instance}: started the editor (pid ${child.pid}) on ${fwd(project)}; waiting for its first heartbeat`);
  const end = startedAt + s.startTimeoutMin * 60000;
  while (Date.now() < end) {
    if (spawnError) break;
    const hb = readHeartbeat(folder);
    if (hb && hb.at >= startedAt - 1000) return { ok: true, rec: readInstance(root, engine, instance), hb };
    if (!editorAlive(rec)) {
      const l = logErrors(logFile, project);
      return { ok: false, rec, errors: l.errors, why: `the editor exited before its first heartbeat${l.said} (log: ${fwd(logFile)})` };
    }
    await sleep(100);
  }
  killOwn(rec);
  return {
    ok: false,
    why: spawnError
      ? `could not start the editor (${cmd}): ${spawnError.message}`
      : `no heartbeat within ${s.startTimeoutMin} min (log: ${fwd(logFile)})`,
    rec,
  };
}

/**
 * ensure(engine): a healthy editor for this instance, restarted ONCE when it is not healthy or is due a recycle.
 * A second failure (the restart) returns { ok: false, why } and leaves no editor of ours holding the project, so a
 * caller's cold path can open it.
 */
export async function ensure(
  engine = 'unity',
  { root = mainRoot(), instance = 'check', project = null, env = process.env, log = () => {} } = {},
) {
  const s = serviceSettings(root, engine, env);
  if (s.off) return { ok: false, off: true, why: 'STUDIO_EDITOR_SERVICE=off' };
  const h = healthy(engine, { root, instance, env });
  const rec = h.rec;
  const proj = project ? path.resolve(project) : rec?.project || null;
  const moved = rec && proj && path.resolve(rec.project || '') !== proj;
  const due = recycleDue(rec, s);
  if (h.ok && !due && !moved) return { ok: true, rec, why: h.why };
  const reason = moved ? 'its project changed' : due ? `recycle: ${due}` : `not healthy: ${h.why}`;
  if (rec?.pid) await stopEditor(engine, { root, instance, env, log, why: reason });
  if (!proj) return { ok: false, why: 'no project folder to open' };
  const st = await startEditor(engine, { root, instance, project: proj, env, log });
  if (!st.ok) {
    const r = readInstance(root, engine, instance);
    if (r?.pid) {
      killOwn(r);
      patchInstance(root, engine, instance, STOPPED);
    }
    return { ok: false, refused: st.refused, why: `${reason}; the restart failed: ${st.why}` };
  }
  return { ok: true, rec: st.rec, restarted: Boolean(rec?.pid) || undefined, why: reason };
}

/** ensure, then send. */
export async function request(engine, kind, args = {}, opts = {}) {
  const e = await ensure(engine, opts);
  if (!e.ok) return { ok: false, kind, down: true, errors: [], why: e.why };
  return sendRequest(engine, kind, args, opts);
}

// ---- one branch, looked at now ------------------------------------------------------------------------------------

/** The folder the land merges and tests in: engines.<x>.gateWorktree, folder or cwd (the first that exists). */
const landTree = (root, cfg = {}) =>
  [cfg.gateWorktree, cfg.folder, cfg.cwd]
    .filter((d) => typeof d === 'string' && d.trim())
    .map((d) => path.resolve(root, d))
    .find((d) => fs.existsSync(d)) || null;

/** The "check" editor's own checkout, at `head`: engines.<x>.service.dir, else a git worktree under .studio/editor-service/. */
async function checkTree(engine, { root, s, repo, head, env, log }) {
  const dir = s.dir ? path.resolve(root, s.dir) : path.join(stateDir(root), `${safeName(engine)}-tree`);
  const must = (r, what) => {
    if (r.status !== 0)
      throw new Error(
        `${what}: ${
          String(r.stderr || '')
            .trim()
            .split('\n')[0]
        }`,
      );
  };
  if (s.dir && !fs.existsSync(dir)) throw new Error(`engines.${engine}.service.dir ${fwd(s.dir)} does not exist`);
  if (!fs.existsSync(path.join(dir, '.git'))) {
    git(repo, 'worktree', 'prune');
    must(git(repo, 'worktree', 'add', '--detach', dir, head), "could not make the editor's checkout");
  }
  if (gitOut(git(dir, 'rev-parse', 'HEAD')) === head && !gitOut(git(dir, 'status', '--porcelain'))) return dir;
  await readyForCheckout(engine, { root, dir, env, log });
  must(git(dir, 'checkout', '-q', '-f', '--detach', head), `could not check out ${head.slice(0, 8)} in the editor's checkout`);
  return dir;
}

/** Compile a branch in the "check" editor, and take a picture of a scene. { ok, notRun?, head, errors, images, why, ms }. */
export async function checkBranch(engine = 'unity', { root = mainRoot(), branch, capture = null, env = process.env, log = () => {} } = {}) {
  const t0 = Date.now();
  const out = { ok: false, engine, branch, head: null, errors: [], images: [], why: '', ms: 0 };
  const s = serviceSettings(root, engine, env);
  const repo = engineRepo(engine, { root });
  if (s.off) return { ...out, notRun: true, why: 'STUDIO_EDITOR_SERVICE=off' };
  if (!safeRefName(branch || '')) return { ...out, why: `not a branch name: ${JSON.stringify(branch ?? null)} (--branch <b>)` };
  out.head = repo && gitOut(git(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`));
  if (!out.head)
    return {
      ...out,
      why: repo ? `the ${engine} game's repository has no branch ${branch}` : `the ${engine} game's repository was not found`,
    };
  const look = async () => {
    const opts = { root, instance: 'check', project: await checkTree(engine, { root, s, repo, head: out.head, env, log }), env, log };
    const e = await ensure(engine, opts);
    if (!e.ok) return Object.assign(out, { notRun: true, why: e.why });
    const c = await sendRequest(engine, 'compile', {}, opts);
    out.errors = c.errors || [];
    if (!c.ok && !out.errors.length)
      return Object.assign(out, { notRun: Boolean(c.down || c.timedOut || c.died), why: c.why || 'the compile request failed' });
    if (c.ok && capture?.scene) {
      const png = path.join(
        stateDir(root),
        'out',
        `${out.head.slice(0, 8)}-${safeName(path.basename(capture.scene, path.extname(capture.scene)))}.png`,
      );
      fs.mkdirSync(path.dirname(png), { recursive: true });
      const shot = await sendRequest(
        engine,
        'capture',
        { scene: capture.scene, camera: capture.camera || '', width: 1280, height: 720, out: png },
        opts,
      );
      if (!shot.ok) out.why = `no picture: ${shot.why || 'failed'}`;
      out.images = (shot.images?.length ? shot.images : fs.existsSync(png) ? [png] : []).map(fwd);
    }
    out.ok = c.ok && !out.errors.length && !out.why;
    return out;
  };
  try {
    await withHeavy(root, `editor check of ${branch}`, look, { kind: 'unity', env, log });
  } catch (e) {
    Object.assign(out, { notRun: e.code === 'HEAVY_BUSY', why: e.message });
  }
  out.ms = Date.now() - t0;
  writeJson(path.join(stateDir(root), 'last-check.json'), { ...out, at: new Date().toISOString() });
  return out;
}

/** A check as lines: a summary, `file(line): code message` per error, the path of a picture. */
export const checkText = (r) =>
  [
    `[editor] ${r.ok ? 'PASS' : r.notRun ? 'NOT RUN' : 'FAIL'} ${r.branch} at ${String(r.head || '?').slice(0, 8)} (${(r.ms / 1000).toFixed(1)} s)${r.why ? `: ${r.why}` : r.errors.length ? `: ${r.errors.length} compiler error(s)` : ': compiles'}`,
    ...r.errors.map(formatError),
    ...r.images.map((f) => `picture: ${f}`),
  ].join('\n');

// ---- command line ---------------------------------------------------------------------------------------------------

function parseArgs(argv) {
  const o = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const [a, v] = [argv[i], argv[i + 1]];
    if (!a.startsWith('--')) o._.push(a);
    else if (v === undefined || v.startsWith('--')) o[a.slice(2)] = true;
    else {
      o[a.slice(2)] = v;
      i += 1;
    }
  }
  return o;
}
const text = (v, d = '') => (typeof v === 'string' ? v : d);

/** The arguments of one request, as the editor's side reads them. */
function requestArgs(kind, o) {
  if (kind === 'test')
    return {
      mode: text(o.mode, 'EditMode'),
      ...(text(o.filter) ? { filter: o.filter } : {}),
      ...(text(o.assemblies) ? { assemblyNames: o.assemblies.split(';').filter(Boolean) } : {}),
      resultsPath: path.resolve(text(o.results, `TestResults-service-${Date.now()}.xml`)),
    };
  if (kind === 'capture')
    return {
      scene: text(o.scene),
      camera: text(o.camera),
      width: num(o.width, 1280),
      height: num(o.height, 720),
      out: path.resolve(text(o.out, `capture-${Date.now()}.png`)),
    };
  return {};
}

const COMMANDS = {
  async start({ o, root, engine, instance, log }) {
    const s = serviceSettings(root, engine);
    const project = text(o.project)
      ? path.resolve(o.project)
      : instance === 'land'
        ? landTree(root, s.cfg)
        : s.dir
          ? path.resolve(root, s.dir)
          : null;
    if (!project) {
      console.error('[editor] which project? --project <dir> (or engines.<x>.service.dir in studio/game.json)');
      return 2;
    }
    const r = await startEditor(engine, { root, instance, project, log });
    console.log(
      r.ok ? `[editor] ${r.already ? 'open already' : 'open'}: pid ${r.rec.pid}, ${fwd(r.rec.project)}` : `[editor] not started: ${r.why}`,
    );
    return r.ok ? 0 : r.refused ? 3 : 1;
  },
  status({ root, engine }) {
    if (serviceSettings(root, engine).off) console.log('No editor stays open: STUDIO_EDITOR_SERVICE=off');
    for (const i of INSTANCES) {
      const h = healthy(engine, { root, instance: i });
      console.log(
        `${i}: ${h.ok ? 'open and well' : h.why}${h.rec?.pid ? ` (pid ${h.rec.pid}, ${h.rec.requests} request(s), ${fwd(h.rec.project)})` : ''}`,
      );
    }
    return 0;
  },
  async stop({ root, engine, instance, log }) {
    const r = await stopEditor(engine, { root, instance, log });
    console.log(r.ok ? '[editor] stopped' : `[editor] not stopped: ${r.why}`);
    return r.ok ? 0 : 1;
  },
  async request({ o, root, engine, instance, log }) {
    const kind = o._[1];
    const h = healthy(engine, { root, instance });
    if (!h.ok) {
      if (h.rec?.pid) await stopEditor(engine, { root, instance, log, why: `not healthy: ${h.why}` });
      console.log(JSON.stringify({ ok: false, kind, down: true, why: `no healthy editor (${h.why})` }));
      return 3;
    }
    const timeoutMs = o['timeout-min'] ? num(o['timeout-min'], 30) * 60000 : null;
    const r = await sendRequest(engine, kind, requestArgs(kind, o), { root, instance, log, timeoutMs });
    console.log(JSON.stringify(r, null, 2));
    return r.ok ? 0 : r.down || r.timedOut || r.died ? 3 : 1;
  },
  async check({ o, root, engine, log }) {
    const branch = text(o.branch) || gitOut(git(process.cwd(), 'rev-parse', '--abbrev-ref', 'HEAD'));
    const [scene, camera] = text(o.capture).split(':');
    const r = await checkBranch(engine, { root, branch, capture: scene ? { scene, camera } : null, log });
    console.log(checkText(r));
    return r.ok ? 0 : r.notRun ? 3 : 1;
  },
};

async function main(argv = process.argv.slice(2)) {
  const o = parseArgs(argv);
  const run = COMMANDS[o._[0] || 'status'];
  const instance = text(o.instance, 'check');
  if (!run || !INSTANCES.includes(instance)) {
    console.error(
      `usage: npm run engine -- editor ${Object.keys(COMMANDS).join('|')} [--engine x] [--instance ${INSTANCES.join('|')}] (docs/ENGINE.md)`,
    );
    return 2;
  }
  return run({ o, root: mainRoot(), engine: text(o.engine, 'unity'), instance, log: (m) => console.error(m) });
}
if (isMain(import.meta.url)) {
  main().then(
    (c) => {
      process.exitCode = c;
    },
    (e) => {
      console.error(`[editor] ${e?.stack || e}`);
      process.exitCode = 1;
    },
  );
}
