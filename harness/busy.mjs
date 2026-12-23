/**
 * harness/busy.mjs — the drain (nothing new starts or lands while it is on, for an upgrade or a shutdown) which tasks are
 * being landed this minute, and whether the studio's loop (harness/loop.mjs) is at work.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { mainRoot } from './main-root.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { liveAs, selfIdentity } from './proc-identity.mjs';

const drainFile = path.join(STUDIO_STATE_DIR, 'drain.json');
const dir = path.join(STUDIO_STATE_DIR, 'landing');
export const loopFile = (root = mainRoot()) => path.join(root, '.studio', 'loop.json');
export const loopAskFile = (root = mainRoot()) => path.join(root, '.studio', 'loop-ask.json');
/** The loop's own record while it works ({ pid, at, until, halted, started, why }), else null. */
export function runningLoop(root = mainRoot()) {
  const s = readJson(loopFile(root), null);
  return s?.pid && s.status === 'running' && liveAs(s.pid, s.identity) ? s : null;
}
/** Have the loop look now and not at the end of its minute. What a person asked of it is never overwritten. */
export function wakeLoop(root = mainRoot()) {
  try {
    fs.writeFileSync(loopAskFile(root), '{"ask":"look"}\n', { flag: 'wx' });
  } catch {
    /* it was asked something already, and looks */
  }
}
export const readDrain = () => readJson(drainFile, null) || { on: false };
export function setDrain(on, by, why = '') {
  const d = { on: Boolean(on), by, why, at: new Date().toISOString() };
  writeJson(drainFile, d);
  return d;
}
/** Why nothing starts, or ''. */
export const drainLine = () => {
  const d = readDrain();
  return d.on ? `the drain is on (by ${d.by || '?'}${d.why ? `: ${d.why}` : ''}); npm run task -- drain off --by <name>` : '';
};
export const markLanding = (task, agent) =>
  writeJson(path.join(dir, `${task}.json`), { task, agent, pid: process.pid, identity: selfIdentity(), at: new Date().toISOString() });
export const clearLanding = (task) => fs.rmSync(path.join(dir, `${task}.json`), { force: true });
export const landingNow = () =>
  (fs.existsSync(dir) ? fs.readdirSync(dir) : [])
    .map((f) => readJson(path.join(dir, f), {}))
    .filter((x) => x.pid && liveAs(x.pid, x.identity));
