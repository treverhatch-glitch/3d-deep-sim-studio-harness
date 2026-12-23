#!/usr/bin/env node
/**
 * qa/verify-units.mjs [name …] — the units of qa/units/, each in a small studio of its own: the playtest bridge, the 3D and audio factories, the
 * walk map, the speed probe, the secret scan. A unit's default export gets { dir, run(dir, command, env), report(what, good, seen), tmpRoot }.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const { ok, end } = checks();
const wanted = process.argv.slice(2);
const units = fs
  .readdirSync(path.join(HERE, 'units'))
  .filter((f) => /^export default /m.test(fs.readFileSync(path.join(HERE, 'units', f), 'utf8')))
  .map((f) => f.slice(0, -4))
  .filter((n) => !wanted.length || wanted.includes(n));
for (const name of units) {
  const s = smallStudio(`unit-${name}`);
  Object.assign(process.env, Object.fromEntries(Object.entries(s.env).filter(([k]) => k.startsWith('STUDIO_'))));
  const run = (dir, cmd, env = {}) =>
    spawnSync(cmd, { cwd: dir, shell: true, encoding: 'utf8', windowsHide: true, env: { ...s.env, ...env } });
  const report = (what, good, seen = '') => ok(`${name}: ${what}`, good, seen);
  fs.cpSync(path.join(HERE, 'fixtures'), s.at('qa/fixtures'), { recursive: true });
  try {
    await (await import(pathToFileURL(path.join(HERE, 'units', `${name}.mjs`)).href)).default({ dir: s.dir, run, report, tmpRoot: s.top });
  } catch (e) {
    report('it ran to its end', false, e.stack);
  }
  s.end();
}
end('UNITS');
