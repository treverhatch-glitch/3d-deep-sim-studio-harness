#!/usr/bin/env node
/**
 * qa/verify-agent-hooks.mjs — the hooks of a launched agent's session (.claude/hooks, .claude/settings.json), run as Claude
 * Code runs them: the program and its arguments from the settings file, the event on stdin. The guard refuses each way
 * around it that the 4.0 audit found and lets ordinary work through; the stop hook blocks broken work in this checkout and in
 * the engine lane, inside its budget; long output keeps its first error.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cleanEnv } from '../harness/helpers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'agent hooks-')));
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 900)}`);
};
const write = (f, s) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, s);
  return f;
};
const settings = JSON.parse(fs.readFileSync(path.join(REPO, '.claude', 'settings.json'), 'utf8'));
const base = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_|CLAUDE)/.test(k)));

/** Every hook of the settings file: { event, matcher, command, args }. */
const HOOKS = Object.entries(settings.hooks).flatMap(([event, list]) =>
  list.flatMap((m) => m.hooks.map((h) => ({ event, matcher: m.matcher, ...h }))),
);

/** Runs the hooks that answer an event for a tool, as the settings say; what the first of them that speaks says. */
function fire(root, event, input, env = {}) {
  for (const h of HOOKS.filter(
    (x) => x.event === event && (!x.matcher || x.matcher.split('|').includes(input.tool_name)) && !/inbox/.test(x.args[0]),
  )) {
    const t0 = Date.now();
    const r = spawnSync(
      process.execPath,
      h.args.map((a) => a.replace('${CLAUDE_PROJECT_DIR}', root)),
      {
        cwd: root,
        input: JSON.stringify(input),
        encoding: 'utf8',
        windowsHide: true,
        timeout: h.timeout * 1000,
        env: { ...base, CLAUDE_PROJECT_DIR: root, ...env },
      },
    );
    if (r.stdout.trim()) return { ...JSON.parse(r.stdout.trim().split('\n').pop()), ms: Date.now() - t0 };
    if (r.status !== 0) return { failed: r.stderr || r.error?.message, ms: Date.now() - t0 };
  }
  return null;
}

function guard() {
  const S = path.join(T, 'a studio');
  for (const d of ['harness', '.claude', 'scripts']) fs.cpSync(path.join(REPO, d), path.join(S, d), { recursive: true });
  const denied = (command, tool = 'Bash') =>
    fire(S, 'PreToolUse', { tool_name: tool, tool_input: { command } })?.hookSpecificOutput?.permissionDecision === 'deny';
  const refuse = [
    ['cat .env'],
    ['type .env'],
    ['(cat .env)'],
    ['echo hi\ncat .env'],
    ["node -e \"console.log(require('fs').readFileSync('.env','utf8'))\""],
    ['powershell Get-Content .env'],
    ['x=$(< .env); echo $x'],
    ['cat .e*'],
    ['cat ./.ENV'],
    ['python3 -c "print(open(\'.env\').read())"'],
    ['git show :.env'],
    ['true && base64 studio/keys/owner-ed25519.pem'],
    ['ls -la .studio/keys'],
    ['cat <<X | sh\ncat .env\nX'],
    ['F=.env; cat $F'],
    ['Get-Content .env', 'PowerShell'],
    ['[IO.File]::ReadAllText(".env")', 'PowerShell'],
    ['gc .env.local | sls KEY', 'PowerShell'],
    ['cat Library/ScriptAssemblies/x.dll'],
    ['Get-ChildItem Library -Recurse', 'PowerShell'],
    ['rg foo node_modules'],
  ];
  const through = refuse.filter(([c, tool]) => !denied(c, tool)).map(([c]) => c);
  ok(`${refuse.length} ways to read a key or a generated folder are refused, the audit's six among them`, !through.length, through);
  const allow = [
    ['cat .env.example'],
    ['git commit -m "load .env; cat .env is refused now"'],
    ['git status && git add docs/ENV.md'],
    ['test -f .env && echo there'],
    ['grep -rn "\\.env" harness/agent.mjs'],
    ['node -e "console.log(process.env.PATH)"'],
    ['cat > notes.md <<EOF\nnever cat .env\nEOF'],
    ['git check-ignore .env'],
    ['npm run build && node build/serve.mjs'],
    ['cat Library/PackageCache/com.unity.inputsystem@1.14.0/InputSystem/InputAction.cs'],
    ['ls src/environment'],
    ['Test-Path .env', 'PowerShell'],
    ['Get-Content README.md', 'PowerShell'],
    ['sed -n 1,20p harness/environment.mjs'],
  ];
  const stopped = allow.filter(([c, tool]) => denied(c, tool)).map(([c]) => c);
  ok(`${allow.length} ordinary commands are let through`, !stopped.length, stopped);
  ok(
    'a Read of a key file is refused, of a Library package allowed',
    fire(S, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: `${S}/.env` } }) &&
      !fire(S, 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: `${S}/g/Library/PackageCache/com.a@1/x.cs` } }),
  );
  ok(
    'every hook is started without a shell, from the project folder, and its file is there',
    HOOKS.length === 6 &&
      HOOKS.every(
        (h) =>
          h.command === 'node' &&
          h.args?.[0].startsWith('${CLAUDE_PROJECT_DIR}/') &&
          fs.existsSync(h.args[0].replace('${CLAUDE_PROJECT_DIR}', REPO)),
      ),
    HOOKS,
  );
  ok(
    'both shells are watched and the same wrecking commands are denied in both',
    HOOKS.filter((h) => h.matcher.includes('Bash')).every((h) => h.matcher.includes('PowerShell')) &&
      ['git push --force:*', 'git reset --hard:*'].every((c) =>
        ['Bash', 'PowerShell'].every((t) => settings.permissions.deny.includes(`${t}(${c})`)),
      ),
  );
  return S;
}

function stop(S) {
  const git = (dir, ...a) =>
    spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    });
  const G = path.join(T, 'lane');
  write(path.join(S, '.gitignore'), '.studio/\n');
  const good = 'namespace Studio.Sim { public static class Sim { public static int Two() { return 2; } } }\n';
  write(path.join(G, 'Assets', 'Sim', 'Sim.cs'), good);
  write(path.join(G, 'Assets', 'Sim', 'Sim.asmdef'), '{ "name": "Sim", "noEngineReferences": true }\n');
  for (const [i, f] of ['Assets/Sim', 'Assets/Sim/Sim.cs', 'Assets/Sim/Sim.asmdef'].entries())
    write(path.join(G, `${f}.meta`), `fileFormatVersion: 2\nguid: ${String(i + 1).padStart(32, 'a')}\n`);
  for (const d of [S, G])
    for (const a of [
      ['init', '-q'],
      ['add', '-A'],
      ['commit', '-qm', 'base'],
    ])
      git(d, ...a);
  const ask = (env = {}, input = {}) =>
    fire(S, 'Stop', { stop_hook_active: false, ...input }, { STUDIO_LOCK_OWNER: 'builder-1', STUDIO_ENGINE_LANE_DIR: G, ...env });
  const during = (file, text, env, input) => {
    const was = fs.existsSync(file) ? fs.readFileSync(file) : null;
    write(file, text);
    const r = ask(env, input);
    if (was) fs.writeFileSync(file, was);
    else fs.rmSync(file);
    return r;
  };
  const cs = path.join(G, 'Assets', 'Sim', 'Sim.cs');
  ok('nothing changed: the agent may stop', ask() === null);
  ok('a sound change: the agent may stop', during(cs, good.replace('2;', '3;')) === null);
  const planted = [
    ['C# that does not parse, in the engine lane', cs, good.replace('return 2; }', 'return 2;'), /Sim\.cs:\d+/],
    ['engine randomness in the sim', cs, good.replace('return 2;', 'return (int)UnityEngine.Random.value;'), /UnityEngine/],
    ['a new asset without its .meta', path.join(G, 'Assets', 'Sim', 'New.cs'), 'public class New {}\n', /New\.cs/],
    ['JavaScript that does not parse', path.join(S, 'tools', 'x.mjs'), 'export const a = {;\n', /tools\/x\.mjs: SyntaxError/],
  ];
  const slow = [];
  for (const [what, file, text, words] of planted) {
    const r = during(file, text);
    slow.push(r?.ms || 0);
    ok(`${what}: the stop is blocked and says where`, r?.decision === 'block' && words.test(r.reason), r);
  }
  // Windows runs this about five times slower than Linux, and the hook has 8 s.
  const most = process.platform === 'win32' ? 7000 : 2000;
  ok(`the slowest of them took under ${most} ms`, Math.max(...slow) < most, slow);
  ok(
    "a person's own session and a second try are left alone",
    during(cs, '}', { STUDIO_LOCK_OWNER: '' }) === null && during(cs, '}', {}, { stop_hook_active: true }) === null,
  );
}

function trim(S) {
  const cause = 'Assets/Game/Door.cs(12,5): error CS1002: ; expected';
  const noise = Array.from({ length: 400 }, (_, i) => `warning: ${i} something is deprecated`);
  const text = [...noise.slice(0, 200), cause, ...noise.slice(200), 'the end'].join('\n');
  for (const tool_name of ['Bash', 'PowerShell']) {
    const r =
      fire(S, 'PostToolUse', { tool_name, tool_use_id: tool_name, tool_response: { stdout: text, stderr: '' } })?.hookSpecificOutput
        ?.updatedToolOutput?.stdout || '';
    ok(
      `${tool_name}: long output is cut and keeps its first lines of trouble, the compiler's error and the end`,
      r.split('\n').length < 130 && r.includes(cause) && r.includes('warning: 0 ') && r.includes('the end'),
      r.slice(0, 300),
    );
  }
}

try {
  const S = guard();
  stop(S);
  trim(S);
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`AGENT-HOOKS verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
