/**
 * harness/machine.mjs — how much room this computer has: free memory, free disk, how busy it is. Asked fresh, kept nowhere.
 * STUDIO_TEST_LIVE_MEM ({ "freeGb": 64 }) answers for the memory in tests.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mainRoot } from './main-root.mjs';
import { num } from './helpers.mjs';
import { sleepMs } from './fsafe.mjs';

const GB = 1024 ** 3;
const r1 = (x) => Math.round(x * 10) / 10;

/** Memory a new program can have, in GB. Linux counts what it can give back (MemAvailable); macOS and Windows say it themselves. */
export function freeRamGb(env = process.env) {
  if (env.STUDIO_TEST_LIVE_MEM) return Number(JSON.parse(env.STUDIO_TEST_LIVE_MEM).freeGb);
  if (process.platform === 'linux') {
    const kb = Number(/^MemAvailable:\s+(\d+)/m.exec(fs.readFileSync('/proc/meminfo', 'utf8'))?.[1]);
    if (kb) return r1((kb * 1024) / GB);
  }
  return r1(os.freemem() / GB);
}
export const totalRamGb = () => r1(os.totalmem() / GB);

/** GB kept free of anything the studio starts, so the person's own programs go on working. */
export const reserveGb = (env = process.env) => num(env.STUDIO_RESERVE_RAM_GB, Math.min(4, Math.max(1, Math.round(totalRamGb() * 0.1))));

/** Is there room for `needGb`? { ok, why }. */
export function ramFor(needGb, env = process.env) {
  const free = freeRamGb(env);
  const want = r1(needGb + reserveGb(env));
  return {
    ok: free >= want,
    free,
    why:
      free >= want
        ? ''
        : `${free} GB of memory is free and ${want} GB is needed (${needGb} GB, and ${reserveGb(env)} GB kept for the computer; STUDIO_RESERVE_RAM_GB)`,
  };
}

export const freeDiskGb = (dir = mainRoot()) => {
  const s = fs.statfsSync(dir);
  return r1((s.bavail * s.bsize) / GB);
};
/** Under this much free disk nothing starts that writes a lot. */
export const diskFloorGb = (env = process.env) => num(env.STUDIO_DISK_MIN_FREE_GB, 10);
/** '' or why a start that needs `needGb` of disk must wait. */
export function diskRefusal(needGb = 0, { dir = mainRoot(), env = process.env } = {}) {
  const free = freeDiskGb(dir);
  const floor = diskFloorGb(env);
  return free - needGb >= floor
    ? ''
    : `${free} GB of disk is free under ${path.parse(dir).root}, and ${needGb ? `${needGb} GB more would leave less than` : 'at least'} ${floor} GB must stay (STUDIO_DISK_MIN_FREE_GB; npm run studio -- clean shows what can go)`;
}
export const diskWarning = (env = process.env) => {
  const free = freeDiskGb();
  return free < diskFloorGb(env) * 2 ? `only ${free} GB of disk is free` : '';
};

/** The share of all processors at work over `ms`, 0 to 1. */
export function cpuBusy(ms = 250) {
  const read = () =>
    os.cpus().reduce(
      (t, c) => {
        const all = Object.values(c.times).reduce((a, b) => a + b, 0);
        return { all: t.all + all, idle: t.idle + c.times.idle };
      },
      { all: 0, idle: 0 },
    );
  const a = read();
  sleepMs(ms);
  const b = read();
  return b.all > a.all ? 1 - (b.idle - a.idle) / (b.all - a.all) : 0;
}
/** Sessions this computer can hold beside what runs already. */
export const sessionsThatFit = (env = process.env, eachGb = 1) => Math.max(0, Math.floor((freeRamGb(env) - reserveGb(env)) / eachGb));
