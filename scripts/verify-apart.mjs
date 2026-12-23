/**
 * scripts/verify-apart.mjs — `npm run verify` in a process of its own: an agent's shell is ended after some minutes, and a run that
 * dies with it is time and tokens for nothing. The run writes a log and its exit code under .studio/verify-running/; the caller shows
 * the log as it grows and ends with that code. A second call by the same owner, or --wait, shows the run that is there.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, withFileLock, writeJson } from '../harness/fsafe.mjs';
import { sleep, slash } from '../harness/helpers.mjs';
import { liveAs, selfIdentity } from '../harness/proc-identity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, '.studio', 'verify-running');
const owner = /^[\w.-]+$/.test(process.env.STUDIO_LOCK_OWNER || '') ? process.env.STUDIO_LOCK_OWNER : '_default';
const fileOf = (name) => path.join(dir, `${name}.json`);
const read = () => readJson(fileOf(owner), null);
/** Started a moment ago and not up yet counts as running. */
const running = (r) => Boolean(r) && r.code === undefined && (r.pid ? liveAs(r.pid, r.identity) : Date.now() - r.at < 60000);

/** Show the run's log from its start until it has ended. Its exit code. */
async function follow(id) {
  let at = 0;
  const pump = (file) => {
    const size = fs.statSync(file, { throwIfNoEntry: false })?.size || 0;
    if (size <= at) return;
    const buf = Buffer.alloc(size - at);
    const fd = fs.openSync(file, 'r');
    at += fs.readSync(fd, buf, 0, buf.length, at);
    fs.closeSync(fd);
    process.stdout.write(buf);
  };
  for (;;) {
    const r = read();
    if (r?.id !== id) {
      console.error('[verify] another run took its place');
      return 1;
    }
    const over = r.code !== undefined || !running(r);
    pump(r.log);
    if (over) {
      if (r.code === undefined)
        console.error(`[verify] the run was ended before it finished; its log: ${slash(path.relative(root, r.log))}`);
      return r.code ?? 1;
    }
    await sleep(200);
  }
}

/** The run itself, away from the shell that asked: this file as `host <owner> <id>`. */
function host(name, id) {
  const r = readJson(fileOf(name));
  if (r?.id !== id) return;
  const put = (more) => writeJson(fileOf(name), { ...readJson(fileOf(name)), ...more });
  put({ pid: process.pid, identity: selfIdentity() });
  const fd = fs.openSync(r.log, 'a');
  // Pipes, not the file itself: on Windows a child with no inherited handle opens no console window.
  const c = spawn(process.execPath, [path.join(root, 'scripts', 'run-gates.mjs'), '--no-detach', ...r.args], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, STUDIO_VERIFY_RUN: id },
  });
  for (const s of [c.stdout, c.stderr]) s.on('data', (d) => fs.writeSync(fd, d));
  c.on('error', (e) => {
    fs.writeSync(fd, `${e.message}\n`);
    put({ code: 1 });
  });
  c.on('exit', (code, signal) =>
    setTimeout(() => {
      put({ code: code ?? 1, ...(signal ? { signal } : {}) });
      process.exit(0);
    }, 100),
  );
}

/** Start a run, or show the one this owner has. wait: only show. The exit code. */
export async function verifyApart(args, { wait = false } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  const r = withFileLock(
    `verify-${owner}`,
    () => {
      const now = read();
      if (wait || running(now)) return now;
      const id = `${Date.now().toString(36)}-${process.pid}`;
      for (const f of fs.readdirSync(dir))
        if (f.startsWith(`${owner}.`) && f.endsWith('.log')) fs.rmSync(path.join(dir, f), { force: true });
      const next = { id, owner, args, at: Date.now(), log: path.join(dir, `${owner}.${id}.log`) };
      fs.writeFileSync(next.log, '');
      writeJson(fileOf(owner), next);
      return { ...next, fresh: true };
    },
    { dir },
  );
  if (!r) {
    console.error(`[verify] no run of ${owner} to show`);
    return 1;
  }
  if (r.fresh)
    spawn(process.execPath, [fileURLToPath(import.meta.url), 'host', owner, r.id], {
      cwd: root,
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
  else if (!wait) console.log(`[verify] this owner's run (${r.args.join(' ') || 'no options'}) goes on already; showing it`);
  if (r.fresh) console.log('[verify] if this shell ends, the run goes on: npm run verify -- --wait shows it');
  return follow(r.id);
}

if (process.argv[2] === 'host') host(process.argv[3], process.argv[4]);
