// Throwaway: what does `npx --no <a local bin>` say on this machine?
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const d = fs.mkdtempSync(path.join(os.tmpdir(), 'diag-npx-'));
fs.mkdirSync(path.join(d, 'node_modules', '.bin'), { recursive: true });
fs.writeFileSync(path.join(d, 'package.json'), JSON.stringify({ name: 'demo', private: true, scripts: { test: 'vitest run' } }));
fs.writeFileSync(path.join(d, 'fake-vitest.mjs'), "console.log('fake vitest', process.argv.slice(2).join(' '));\n");
fs.writeFileSync(path.join(d, 'node_modules', '.bin', 'vitest'), '#!/bin/sh\nexec node "$(dirname "$0")/../../fake-vitest.mjs" "$@"\n');
fs.chmodSync(path.join(d, 'node_modules', '.bin', 'vitest'), 0o755);
fs.writeFileSync(path.join(d, 'node_modules', '.bin', 'vitest.cmd'), '@node "%~dp0\\..\\..\\fake-vitest.mjs" %*\r\n');
const show = (label, cmd, env = process.env) => {
  const r = spawnSync(cmd, { cwd: d, shell: true, encoding: 'utf8', env, windowsHide: true, timeout: 120000 });
  console.log(`\n=== ${label}: ${cmd}\nexit ${r.status} signal ${r.signal} error ${r.error?.code || ''}\n--- stdout\n${r.stdout}\n--- stderr\n${r.stderr}`);
};
console.log('node', process.version, 'platform', process.platform, 'tmp', d);
show('npm version', 'npm -v');
show('npm test', 'npm test');
show('npx --no', 'npx --no vitest list --filesOnly');
show('npx --no, CI=true', 'npx --no vitest list --filesOnly', { ...process.env, CI: 'true' });
show('npx', 'npx vitest run a.test.mjs');
show('direct shim', process.platform === 'win32' ? 'node_modules\\.bin\\vitest.cmd list' : 'node_modules/.bin/vitest list');
