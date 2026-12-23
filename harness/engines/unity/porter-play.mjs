/**
 * harness/engines/unity/porter-play.mjs — NGS-10 (PR-03, P1-1): porter Play access for sparse-worktree porters without cloning a
 * full Unity Library/. Routes through the shared editor-service.mjs `check` slot when healthy/enabled, or falls back
 * to the pure-C# SimCli (`tools/SimCli/SimCli.csproj`) for deterministic play-sim checks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/**
 * Execute a porter Play check via shared editor-service check slot or pure-C# SimCli.
 * Returns { ok, via: 'editor-service' | 'simcli' | 'unavailable', output, detail }.
 */
export async function porterPlayAccess({
  root, engine = 'unity', projectDir = null, mode = 'auto', filter = '', args = [],
  env = process.env, deps = {},
} = {}) {
  const wantService = mode === 'editor-service' || mode === 'playmode' || mode === 'auto';
  if (wantService) {
    const svc = deps.editorService || await import('./editor-service.mjs');
    const settings = svc.serviceSettings ? svc.serviceSettings(root, engine, env) : { off: true, check: false };
    if (!settings.off && settings.check) {
      const reqFn = deps.requestEditor || svc.requestEditor;
      if (typeof reqFn === 'function') {
        const res = await reqFn({
          root, engine, instance: 'check', kind: 'test', mode: 'PlayMode', filter, env,
        });
        if (res?.ok) return { ok: true, via: 'editor-service', output: res, detail: 'ran via shared editor-service check slot' };
        if (mode === 'editor-service' || mode === 'playmode') {
          return { ok: false, via: 'editor-service', output: res, detail: res?.why || 'editor-service check slot failed' };
        }
      }
    } else if (mode === 'editor-service') {
      return { ok: false, via: 'unavailable', output: null, detail: 'editor-service check slot is disabled (engines.unity.service.check)' };
    }
  }
  const base = projectDir ? path.resolve(root, projectDir) : path.join(root, 'engine', '_unity');
  const csproj = path.join(base, 'tools', 'SimCli', 'SimCli.csproj');
  if (!fs.existsSync(csproj)) {
    return { ok: false, via: 'unavailable', output: null, detail: `SimCli not found at ${csproj}` };
  }
  const run = deps.spawnSync || spawnSync;
  const r = run('dotnet', ['run', '--project', csproj, '--', ...args], {
    cwd: base, encoding: 'utf8', windowsHide: true, timeout: 120000,
  });
  return {
    ok: r.status === 0,
    via: 'simcli',
    output: { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' },
    detail: r.status === 0 ? 'ran via pure-C# SimCli (no Library/ clone required)' : `SimCli exited ${r.status}`,
  };
}
