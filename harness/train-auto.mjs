/**
 * harness/train-auto.mjs — is the web train's automatic start on? A leaf (no harness command imports it back), so the
 * train daemon's own command and the code it loads can both ask without the command waiting on itself.
 */
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { isOff as off } from './helpers.mjs';
import { readUpgradeLock, TRAIN_INVARIANT_CODES } from './train-invariants.mjs';

export const AUTO_FILE = (root) => path.join(root, '.studio', 'train', 'auto.json');

/** 2.85 (e): how long an agent's `train auto off` lasts without --hours (STUDIO_TRAIN_AUTO_OFF_HOURS, 4; 0: until turned on). */
export function autoOffHours(env = process.env) {
  const s = String(env.STUDIO_TRAIN_AUTO_OFF_HOURS ?? '').trim();
  const n = Number(s);
  return s !== '' && Number.isFinite(n) && n >= 0 ? n : 4;
}
/** When a recorded off switch ends (ms), or null (it lasts until turned on). 2.85 (e): an agent's off lapses. */
export function autoOffUntil(s, env = process.env) {
  if (!s?.off) return null;
  const until = Date.parse(s.until || '');
  if (Number.isFinite(until)) return until;
  const at = Date.parse(s.at || '');
  const h = autoOffHours(env);
  if (s.via && s.via !== 'person' && h > 0 && Number.isFinite(at)) return at + h * 3600000;
  return null;
}

/** Is the daemon on? { on, why, key, lapsed? }: STUDIO_TRAIN_AUTO (default on), then the recorded switch (2.85: it may have lapsed). */
export function trainAuto(root, env = process.env, now = Date.now()) {
  if (off(env.STUDIO_TRAIN_AUTO)) return { on: false, why: 'STUDIO_TRAIN_AUTO is off', key: 'env-off' };
  const up = readUpgradeLock(root);
  if (up) {
    return {
      on: false, key: 'upgrade-lock', code: TRAIN_INVARIANT_CODES.NO_TRAIN_DURING_UPGRADE,
      why: 'upgrade lock (.studio/locks/upgrade.lock) is active: auto-train waits until upgrade finishes',
    };
  }
  const s = readJson(AUTO_FILE(root));
  if (s && s.off) {
    const until = autoOffUntil(s, env);
    if (until !== null && now >= until) return { on: true, why: '', lapsed: { by: s.by || '?', at: s.at || null, until: new Date(until).toISOString() } };
    return { on: false, key: `off:${s.at || ''}`, why: `train auto is off (by ${s.by || '?'} at ${String(s.at || '').slice(0, 16)}${until !== null ? `, until ${new Date(until).toISOString().slice(0, 16)}` : ''}${s.why ? `: ${s.why}` : ''}; npm run task -- train auto on --by <name>)` };
  }
  return { on: true, why: '' };
}
