/**
 * harness/run-limited.mjs — a shell command with a time limit that really ends: at the limit its whole process tree goes, not
 * only the shell in front of it. Synchronous, like spawnSync, whose answer it gives (error.code 'ETIMEDOUT' at the limit).
 */
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { killHolderTree } from './heavy.mjs';
import { spawnedIdentity } from './proc-identity.mjs';

const OVER = 124;
export function runLimitedSync(command, { timeoutMs = 0, ...options } = {}) {
  if (!(timeoutMs > 0)) return spawnSync(command, { shell: true, ...options, windowsHide: true });
  const { shell: _shell, timeout: _timeout, ...rest } = options;
  const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), String(Math.ceil(timeoutMs)), command], {
    ...rest,
    windowsHide: true,
  });
  return r.status === OVER
    ? Object.assign(r, {
        status: null,
        signal: 'SIGTERM',
        error: Object.assign(new Error(`stopped after ${Math.round(timeoutMs / 60000)} min`), { code: 'ETIMEDOUT' }),
      })
    : r;
}

if (isMain(import.meta.url)) {
  const [, , ms, command] = process.argv;
  const child = spawn(command, { shell: true, stdio: 'inherit', windowsHide: true });
  const identity = spawnedIdentity(child.pid);
  const end = (code) => {
    killHolderTree({ pid: child.pid, identity });
    process.exit(code);
  };
  const timer = setTimeout(() => {
    console.error(`[run-limited] stopped after ${Math.round(Number(ms) / 1000)} s`);
    end(OVER);
  }, Number(ms));
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, () => end(130));
  child.on('error', (e) => {
    console.error(e.message);
    process.exit(1);
  });
  child.on('exit', (code, signal) => {
    clearTimeout(timer);
    process.exit(code ?? (signal ? 137 : 1));
  });
}
