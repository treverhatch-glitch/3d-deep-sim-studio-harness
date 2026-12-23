#!/usr/bin/env node
/**
 * qa/verify-holder-lock.mjs — harness/holder-lock.mjs, the lock of a land and of both merge trains, with real processes: many
 * start at the same moment on a free lock and on one a dead process left, and no two may hold it at once. A holder that lives
 * keeps it however old it is; a process that got a dead holder's number does not count as that holder.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { takeLock } from '../harness/holder-lock.mjs';
import { selfIdentity } from '../harness/proc-identity.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-lock-')));
const RACERS = 8;
const ROUNDS = process.platform === 'win32' ? 6 : 15;
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 900)}`);
};

// A racer waits for the starting time, tries once, and while it holds the lock nobody else may be inside.
const racer = path.join(T, 'racer.mjs');
fs.writeFileSync(racer, `import fs from 'node:fs';
import { takeLock } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'harness', 'holder-lock.mjs')).href)};
const [file, inside, at] = process.argv.slice(2);
while (Date.now() < Number(at)) { /* together */ }
const lock = takeLock(file, { what: 'race' });
if (lock.busy) { console.log('busy'); process.exit(0); }
let alone = true;
try { fs.writeFileSync(inside, String(process.pid), { flag: 'wx' }); } catch { alone = false; }
const end = Date.now() + 150; while (Date.now() < end) { /* at work */ }
if (alone) fs.rmSync(inside);
lock.release();
console.log(alone ? 'held' : 'TWO');
`);

async function race(name, before) {
  const answers = [];
  for (let n = 0; n < ROUNDS; n += 1) {
    const file = path.join(T, `${name}-${n}.lock`);
    before(file);
    const at = String(Date.now() + 900);
    const one = () => new Promise((done) => {
      const c = spawn(process.execPath, [racer, file, `${file}.inside`, at], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
      let said = ''; c.stdout.on('data', (d) => { said += d; }); c.on('close', () => done(said.trim()));
    });
    answers.push(await Promise.all(Array.from({ length: RACERS }, one)));
  }
  return answers;
}

const dead = () => ({ pid: spawnSync(process.execPath, ['-e', ''], { windowsHide: true }).pid, at: Date.now() - 1000, id: 'gone' });
try {
  const free = await race('free', () => {});
  ok(`${ROUNDS} times ${RACERS} processes on a free lock: somebody holds it, and never two at once`, free.every((r) => r.includes('held') && !r.includes('TWO')), free);
  const left = await race('left', (file) => fs.writeFileSync(file, JSON.stringify(dead())));
  ok('the same on a lock a dead process left', left.every((r) => r.includes('held') && !r.includes('TWO')), left);
  const file = path.join(T, 'old.lock');
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, identity: selfIdentity(), at: Date.now() - 72 * 3600000, id: 'three days' }));
  ok('a holder that lives keeps the lock after three days', takeLock(file).busy?.id === 'three days');
  fs.writeFileSync(file, JSON.stringify({ pid: process.pid, identity: { start: 1000, proc: 'linux:1@another-boot' }, at: Date.now(), id: 'reused' }));
  const taken = takeLock(file, { id: 'new' });
  ok('a living process that only has the dead holder\'s number does not keep it, and whose lock it was is said', taken.ok && taken.took?.id === 'reused', taken);
  taken.update({ stage: 'edit' });
  const now = JSON.parse(fs.readFileSync(file, 'utf8'));
  ok('what the holder does now is in the file for others to read', now.stage === 'edit' && now.id === 'new' && now.pid === process.pid, now);
  fs.writeFileSync(file, JSON.stringify({ ...now, nonce: 'another' }));
  taken.update({ stage: 'mine' }); taken.release();
  ok('a holder never changes or removes a lock that is not its own any more', JSON.parse(fs.readFileSync(file, 'utf8')).stage === 'edit');
  fs.writeFileSync(file, '{');
  const torn = takeLock(file);
  fs.utimesSync(file, new Date(Date.now() - 60000), new Date(Date.now() - 60000));
  ok('a torn lock is waited for, and after a while it is nobody\'s', Boolean(torn.busy) && takeLock(file).ok === true);
} catch (e) { ok('the suite ran to its end', false, e.stack); } finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(`HOLDER-LOCK verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
