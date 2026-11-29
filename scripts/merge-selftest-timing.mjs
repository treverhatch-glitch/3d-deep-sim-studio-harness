/**
 * scripts/merge-selftest-timing.mjs: refresh a committed self-test timing file from the timing files of CI shards.
 *
 *   node scripts/merge-selftest-timing.mjs qa/selftest-timing-windows.json <shard timing file>...
 *
 * Each shard job uploads `.studio/selftest-timing.json` as an artifact. A unit found in the given files gets the mean of
 * its times there; a unit not found keeps its old time. The file is written as { platform, units: [{ label, ms }] }.
 */
import fs from 'node:fs';
import path from 'node:path';

const [target, ...files] = process.argv.slice(2);
if (!target || !files.length) {
  console.error('Usage: node scripts/merge-selftest-timing.mjs <committed file> <shard timing file>...');
  process.exit(2);
}
const read = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const old = fs.existsSync(target) ? read(target) : {};
const seen = new Map();
let platform = old.platform;
for (const f of files) {
  const rep = read(f);
  platform ||= rep.platform;
  for (const u of rep.units || []) if (u.label && u.ms > 0) seen.set(u.label, [...(seen.get(u.label) || []), u.ms]);
}
const ms = new Map((old.units || []).map((u) => [u.label, u.ms]));
for (const [label, v] of seen) ms.set(label, Math.round(v.reduce((a, b) => a + b, 0) / v.length));
const units = [...ms].map(([label, t]) => ({ label, ms: t })).sort((a, b) => b.ms - a.ms);
fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true });
fs.writeFileSync(target, `{\n "platform": ${JSON.stringify(platform || null)},\n "units": [\n${units.map((u) => `  ${JSON.stringify(u)}`).join(',\n')}\n ]\n}\n`);
console.log(`[timing] ${target}: ${seen.size} unit(s) refreshed, ${units.length - seen.size} kept, ${units.length} in all`);
