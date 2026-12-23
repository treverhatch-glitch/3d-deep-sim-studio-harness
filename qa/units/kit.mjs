/** qa/units/kit.mjs — what several units share. */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';

export const eventsLenientOf = (events) => () => {
  try {
    return fs
      .readFileSync(events, 'utf8')
      .trim()
      .split('\n')
      .map((l) => {
        try {
          return JSON.parse(l);
        } catch {
          return {};
        }
      });
  } catch {
    return [];
  }
};
export const gitDirOf =
  (dir) =>
  (...a) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { windowsHide: true, cwd: dir, encoding: 'utf8' });
export const guardOf = (report) => async (name, fn) => {
  try {
    const [ok, detail] = await fn();
    report(name, Boolean(ok), detail);
  } catch (e) {
    report(name, false, e.stack || String(e));
  }
};
export const guardSyncBoolOf = (report) => (name, fn) => {
  try {
    const [ok, detail] = fn();
    report(name, Boolean(ok), detail);
  } catch (e) {
    report(name, false, e.stack || String(e));
  }
};
export const headOf = (g) => () => g('rev-parse', 'HEAD').stdout.trim();
export const lastLineJsonOf = (out) => (r) => {
  try {
    return JSON.parse(String(r.stdout).trim().split('\n').pop());
  } catch {
    return { _raw: out(r).slice(-1500) };
  }
};
export const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
export const pinnedMachine = () => ({ STUDIO_TEST_MACHINE: 'none', STUDIO_TEST_FREEMEM_MB: '64000' });
