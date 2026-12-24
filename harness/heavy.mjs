#!/usr/bin/env node
/**
 * harness/heavy.mjs — one door for work that fills the computer: a Unity editor, a full verify, a 3D tool, a measured run. A job
 * names its kind; it goes in when there is memory for it, no more than the kind's limit is at work, and nothing measures.
 * "quiet" is a measured run: it waits until it is alone, and nothing starts beside it. A holder is one file in .studio/locks,
 * named by pid and start identity, so a job that died holds nothing. A landing goes before other waiting work.
 *   npm run studio -- heavy run --kind <kind> [--label "<text>"] -- <command>     run a command through the door
 *   npm run studio -- heavy list
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { isMain } from './is-main.mjs';
import { readJson, sleepMs, withFileLock, writeJson } from './fsafe.mjs';
import { flagOf, num } from './helpers.mjs';
import { ramFor } from './machine.mjs';
import { listProcesses, liveAs, selfIdentity } from './proc-identity.mjs';
import { mainRoot } from './main-root.mjs';

/** gb: what one job of the kind needs free; max: at work at once. studio/game.json "heavy": { "<kind>": { gb, max } } adds or changes. */
export const KINDS = Object.freeze({
  heavy: { gb: 2, max: 1 },
  unity: { gb: 6, max: 1 },
  verify: { gb: 2, max: 1 },
  browser: { gb: 1.5, max: 1 }, // a page drawn by the processor when there is no graphics card
  player: { gb: 2, max: 2 }, // a playtest, and beside it the replay or control run of what it found
  quiet: { gb: 2, max: 1 },
  'blender-preview': { gb: 2, max: 1 },
  'blender-bake': { gb: 6, max: 1 },
});
export const heavyRoot = async () => mainRoot();
export const kindOf = (kind, root = mainRoot()) => ({
  ...(KINDS[kind] || KINDS.heavy),
  ...(readJson(path.join(root, 'studio', 'game.json'), {})?.heavy?.[kind] || {}),
});
const dirOf = (root) => path.join(root, '.studio', 'locks', 'heavy');
const since = (at) => {
  const m = Math.round((Date.now() - at) / 60000);
  return m < 1 ? 'just now' : `for ${m} min`;
};
export const describeHolder = (h) => `${h.label || h.kind}${h.owner ? ` by ${h.owner}` : ''} (pid ${h.pid}, ${since(h.at)})`;

/** Who is in now, oldest first. A file whose process is gone is swept. */
export function heavyHolders(root = mainRoot()) {
  const dir = dirOf(root);
  const names = fs.existsSync(dir) ? fs.readdirSync(dir).filter((n) => n.endsWith('.json')) : [];
  return names
    .map((n) => ({ file: path.join(dir, n), ...readJson(path.join(dir, n), {}) }))
    .filter((h) => {
      if (h.pid && liveAs(h.pid, h.identity)) return true;
      fs.rmSync(h.file, { force: true });
      return false;
    })
    .sort((a, b) => a.at - b.at);
}

/** '' when `kind` may go in beside these holders, else what it waits for. */
export function whyWait(kind, holders, { needGb, max, env = process.env }) {
  const quiet = holders.find((h) => h.kind === 'quiet' && h.state === 'in');
  const at = holders.filter((h) => h.state === 'in');
  if (quiet) return `${describeHolder(quiet)} is being measured`;
  if (kind === 'quiet' && at.length) return `it must be alone, and ${describeHolder(at[0])} is at work`;
  const same = at.filter((h) => h.kind === kind);
  if (same.length >= max) return `${describeHolder(same[0])} is at work`;
  const ram = ramFor(needGb, env);
  return ram.ok ? '' : ram.why;
}

/**
 * Take a place, waiting for it. { release() }; throws { code: 'HEAVY_BUSY', floor } when it is not free in time (floor: for want
 * of memory). STUDIO_HEAVY_HELD=1: the caller's parent holds the place already.
 */
export function acquireHeavy(
  root,
  label,
  { kind = 'heavy', ramGb = null, waitMin = null, owner = null, log = () => {}, env = process.env } = {},
) {
  if (env.STUDIO_HEAVY_HELD === '1') return { release() {} };
  const k = kindOf(kind, root);
  const needGb = ramGb ?? (kind === 'unity' ? num(env.STUDIO_UNITY_MIN_FREE_GB, k.gb) : k.gb);
  const landing = env.STUDIO_GATE_PRIORITY === 'landing';
  const file = path.join(dirOf(root), `${process.pid}-${Date.now().toString(36)}-${kind}.json`);
  const me = {
    pid: process.pid,
    identity: selfIdentity(),
    kind,
    label,
    owner: owner || env.STUDIO_LOCK_OWNER || '',
    at: Date.now(),
    landing,
    needGb,
  };
  const put = (state) => writeJson(file, { ...me, state });
  fs.mkdirSync(dirOf(root), { recursive: true });
  put('waiting');
  const until = Date.now() + (waitMin ?? num(env.STUDIO_HEAVY_WAIT_MIN, 60)) * 60000;
  let told = '';
  for (;;) {
    const why = withFileLock(
      'heavy.door',
      () => {
        const others = heavyHolders(root).filter((h) => h.file !== file);
        const first = landing ? null : others.find((h) => h.state === 'waiting' && h.landing);
        const w = first ? `${describeHolder(first)} waits to land and goes first` : whyWait(kind, others, { needGb, max: k.max, env });
        if (!w) put('in');
        return w;
      },
      { dir: dirOf(root), what: 'the door' },
    );
    if (!why)
      return {
        release() {
          fs.rmSync(file, { force: true });
        },
      };
    if (why !== told) {
      log(`[heavy] ${label} waits: ${why}`);
      told = why;
    }
    if (Date.now() >= until) {
      fs.rmSync(file, { force: true });
      throw Object.assign(new Error(`[heavy] ${label} did not start: ${why}`), {
        code: 'HEAVY_BUSY',
        floor: /of memory is free/.test(why),
      });
    }
    sleepMs(Math.max(20, num(env.STUDIO_HEAVY_POLL_MS, 3000)));
  }
}

export function withHeavy(root, label, fn, opts = {}) {
  const place = acquireHeavy(root, label, opts);
  let r;
  try {
    r = fn();
  } catch (e) {
    place.release();
    throw e;
  }
  if (typeof r?.then === 'function') return r.finally(() => place.release());
  place.release();
  return r;
}

/** End a process and everything it started, only while it is still the same process. { killed: [pids], why }. */
export function killHolderTree({ pid, identity }) {
  if (!pid || !liveAs(pid, identity)) return { killed: [], why: 'it is gone already' };
  if (process.platform === 'win32') {
    const r = spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, encoding: 'utf8' });
    return r.status === 0 ? { killed: [pid], why: '' } : { killed: [], why: (r.stderr || r.stdout || '').trim() };
  }
  const all = listProcesses();
  const tree = [pid];
  for (const p of tree) tree.push(...all.filter((x) => x.ppid === p && !tree.includes(x.pid)).map((x) => x.pid));
  const killed = [];
  for (const p of tree) {
    try {
      process.kill(p, 'SIGKILL');
      killed.push(p);
    } catch (e) {
      if (e.code !== 'ESRCH') return { killed, why: e.message };
    }
  }
  return { killed, why: '' };
}

if (isMain(import.meta.url)) {
  const [cmd = 'list', ...rest] = process.argv.slice(2);
  const cut = rest.indexOf('--');
  const flag = flagOf(cut >= 0 ? rest.slice(0, cut) : rest);
  if (cmd === 'run' && cut >= 0 && rest[cut + 1]) {
    const kind = flag('kind') || 'heavy';
    try {
      process.exitCode = withHeavy(
        mainRoot(),
        flag('label') ||
          rest
            .slice(cut + 1)
            .join(' ')
            .slice(0, 60),
        () => {
          const r = spawnSync(rest.slice(cut + 1).join(' '), {
            shell: true,
            stdio: 'inherit',
            windowsHide: true,
            env: { ...process.env, STUDIO_HEAVY_HELD: '1' },
          });
          return r.status ?? 1;
        },
        { kind, log: console.error, waitMin: flag('wait-min') ? Number(flag('wait-min')) : null },
      );
    } catch (e) {
      if (e.code !== 'HEAVY_BUSY') throw e;
      console.error(e.message);
      process.exitCode = 3;
    }
  } else if (cmd === 'list') {
    const h = heavyHolders();
    console.log(
      h.length ? h.map((x) => `${x.state === 'in' ? 'at work' : 'waiting'}: ${describeHolder(x)}`).join('\n') : 'Nothing heavy runs.',
    );
  } else {
    console.error('Usage: npm run studio -- heavy list | run --kind <kind> [--label "<text>"] [--wait-min N] -- <command>');
    process.exitCode = 2;
  }
}
