/**
 * harness/studio-cmd.mjs — how the harness starts a command the studio wrote in studio/game.json.
 * The command gets the caller's environment minus the harness's secrets (the chat webhooks) and minus STUDIO_ROLE and
 * STUDIO_TASK_PIN, so a session it starts is bound by exactly what the rules give its own name. A leaf: node built-ins only.
 */
import fs from 'node:fs';
import { spawn } from 'node:child_process';

export const SECRETS = ['STUDIO_REPORT_WEBHOOK', 'STUDIO_COMM_WEBHOOK'];

/** The environment a studio command runs with. */
export function studioEnv(env = process.env) {
  const clean = { ...env };
  for (const k of [...SECRETS, 'STUDIO_ROLE', 'STUDIO_TASK_PIN']) delete clean[k];
  return clean;
}

/** `{name}` placeholders replaced by vars. */
export const fill = (cmd, vars) => Object.entries(vars).reduce((c, [k, v]) => c.split(`{${k}}`).join(v), cmd);

/** Start `cmd` detached in `cwd`, its output in `logFile`. Returns the pid; throws when it cannot start. deps: { spawn }. */
export function startDetached({ cmd, cwd, env = process.env, logFile, onError, deps = {} }) {
  const fd = fs.openSync(logFile, 'a');
  try {
    const child = (deps.spawn || spawn)(cmd, { shell: true, cwd, env: studioEnv(env), detached: true, stdio: ['ignore', fd, fd], windowsHide: true });
    child.on?.('error', (e) => onError?.(e));
    child.unref?.();
    if (!child.pid) throw new Error('it did not start');
    return child.pid;
  } finally { fs.closeSync(fd); }
}
