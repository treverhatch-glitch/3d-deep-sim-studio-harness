/**
 * harness/busy.mjs — the drain (nothing new starts or lands while it is on, for an upgrade or a shutdown) and which tasks are
 * being landed this minute.
 */
import fs from 'node:fs';
import path from 'node:path';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { liveAs, selfIdentity } from './proc-identity.mjs';

const drainFile = path.join(STUDIO_STATE_DIR, 'drain.json');
const dir = path.join(STUDIO_STATE_DIR, 'landing');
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
