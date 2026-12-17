/**
 * qa/selftest-qw-echo.mjs — the land script's echo of the hints it honours: a run cut short prints only its first,
 * shorter echo, and that does not unlearn what a whole run said within the last 24 hours (U-1217b, U-1217m).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftest({ dir, report, tmpRoot }) {
  const { recordEcho, lastEcho, contractHonours, echoFile } = await import(pathToFileURL(path.join(dir, 'harness', 'land-contract.mjs')).href);
  const root = path.join(tmpRoot, 'qw-echo');
  const t0 = Date.parse('2026-12-17T08:00:00Z');
  const hour = 3600000;
  const whole = '[land-contract] honours v1: STUDIO_LAND_ONLY, STUDIO_PLAY_MODE\nwork\n[land-contract] honours v1: STUDIO_LAND_ONLY, STUDIO_PLAY_MODE, run.playTier, run.skipCompile\n';
  const cut = '[land-contract] honours v1: STUDIO_LAND_ONLY, STUDIO_PLAY_MODE\nkilled here\n';
  recordEcho(root, 'e1', whole, { now: t0 });
  report('QW-U1217m: a whole run\'s echo says the script honours run.skipCompile', contractHonours(root, 'e1', 'run.skipCompile', { now: t0 + 1000 }), JSON.stringify(lastEcho(root, 'e1', { now: t0 + 1000 })));
  recordEcho(root, 'e1', cut, { now: t0 + hour });
  const after = lastEcho(root, 'e1', { now: t0 + hour + 1000 });
  report('QW-U1217m: a run cut short an hour later (first echo only) does not unlearn it (fails before: the shorter echo replaced the record)',
    after.honoured.includes('run.skipCompile') && after.at === new Date(t0 + hour).toISOString(), JSON.stringify(after));
  report('QW-U1217m: 25 hours after the last whole run only the newest echo counts', !contractHonours(root, 'e1', 'run.skipCompile', { now: t0 + 25 * hour + 1000 })
    && contractHonours(root, 'e1', 'STUDIO_PLAY_MODE', { now: t0 + 25 * hour + 1000 }), JSON.stringify(lastEcho(root, 'e1', { now: t0 + 25 * hour + 1000 })));
  recordEcho(root, 'e1', '[land-contract] honours v2: STUDIO_LAND_ONLY\n', { now: t0 + 2 * hour });
  report('QW-U1217m: an echo of another contract version starts from its own names', !contractHonours(root, 'e1', 'run.skipCompile', { now: t0 + 2 * hour + 1000 }), '');
  report('QW-U1217m: a run with no echo changes nothing; the record ages out after 14 days', recordEcho(root, 'e1', 'no line', { now: t0 + 3 * hour }) === null
    && lastEcho(root, 'e1', { now: t0 + 15 * 24 * hour }) === null, '');
  fs.writeFileSync(echoFile(root, 'e1'), '{not json');
  report('QW-U1217m: an unreadable record reads as no echo', lastEcho(root, 'e1', { now: t0 }) === null, '');
}
