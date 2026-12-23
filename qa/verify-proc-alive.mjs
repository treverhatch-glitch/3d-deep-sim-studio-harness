#!/usr/bin/env node
/**
 * qa/verify-proc-alive.mjs — harness/proc-identity.mjs pidAlive: which processes count as running.
 * A process that ended and that its parent has not collected keeps its number on Linux; nothing runs in it. Off Linux
 * that case prints SKIP (Windows has none; macOS keeps the rule "a number in use is alive").
 *   node qa/verify-proc-alive.mjs      Exit 0 when every check passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { liveAs, pidAlive, recordAlive, selfIdentity, spawnedIdentity } = await import(pathToFileURL(path.join(REPO, 'harness', 'proc-identity.mjs')).href);
const { endChild } = await import(pathToFileURL(path.join(REPO, 'harness', 'self-watchdog.mjs')).href);

const count = { pass: 0, fail: 0 };
async function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = await fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${JSON.stringify(seen)}`}`);
}
const nap = (ms) => new Promise((r) => { setTimeout(r, ms); });
const stateOf = (pid) => { const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'); return s.slice(s.lastIndexOf(')') + 2)[0]; };
const answers = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const live = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
let holder = null;
try {
  await check('ALIVE-01', 'this process and a running child are alive, with and without their identity', () => {
    const id = spawnedIdentity(live.pid, process.execPath);
    const seen = [pidAlive(process.pid), pidAlive(process.pid, selfIdentity()), pidAlive(live.pid), pidAlive(live.pid, id), recordAlive({ pid: live.pid, identity: { pid: id } })];
    return [seen.every((x) => x === true), seen];
  });
  await check('ALIVE-02', 'no number, a number no process can have, and a child that ended and was collected are not alive', () => {
    const past = spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid;
    const seen = [pidAlive(null), pidAlive(0), pidAlive(2 ** 30), pidAlive(past)];
    return [seen.every((x) => x === false), seen];
  });
  if (process.platform !== 'linux') console.log(`SKIP ALIVE-03..05: an ended process that was not collected is a Linux case (this is ${process.platform})`);
  else {
    // sh starts a child that outlives it by half a second (one that ends at once is sometimes collected), then becomes a program that never collects it: the child stays in state Z.
    holder = spawn('/bin/sh', ['-c', '/bin/sh -c "sleep 0.5" & echo $!; exec "$0" -e "setInterval(() => {}, 1000)"', process.execPath], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    const zombie = Number(String(await new Promise((r) => { holder.stdout.once('data', r); })).trim());
    for (let i = 0; i < 100 && stateOf(zombie) !== 'Z'; i++) await nap(50);
    await nap(200);
    await check('ALIVE-03', 'a child that ended and is not collected still answers signal 0, and is not alive', () => {
      const seen = { state: stateOf(zombie), answers: answers(zombie), alive: pidAlive(zombie), number: pidAlive(String(zombie)), as: liveAs(zombie, null), holder: pidAlive(holder.pid) };
      return [seen.state === 'Z' && seen.answers && !seen.alive && !seen.number && !seen.as && seen.holder, seen];
    });
    await check('ALIVE-04', 'with the start on record that really is its own, it is still not alive; nor is a session record that names it', () => {
      const id = spawnedIdentity(zombie);
      const seen = [pidAlive(zombie, id), recordAlive({ supervisor: zombie, identity: { supervisor: id } }), recordAlive({ pid: zombie })];
      return [Boolean(id.proc) && seen.every((x) => x === false), { id, seen }];
    });
    await check('ALIVE-05', 'the self-watch, with no check of its own: such a child is gone already, and no signal is sent', async () => {
      const kills = [];
      const r = await endChild({ pid: zombie, identity: spawnedIdentity(zombie) }, { kill: (...a) => kills.push(a) });
      const own = fs.readFileSync(path.join(REPO, 'harness', 'self-watchdog.mjs'), 'utf8').includes('/proc/');
      return [r.ok && /gone already/.test(r.why) && kills.length === 0 && !own, { r, kills, own }];
    });
  }
} finally {
  live.kill('SIGKILL');
  holder?.kill('SIGKILL');
}
console.log(`PROC-ALIVE verify summary: ${count.pass}/${count.pass + count.fail} PASS`);
process.exitCode = count.fail ? 1 : 0;
