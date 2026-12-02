/**
 * qa/selftest-331u.mjs — 3.31 (u): what follows an upgrade's merge commit runs in a fresh process from the merged files,
 * and a studio's own file in a harness folder is not a local patch to drop. Stand-in: the real harness copied into a
 * studio repo (release A) and a release branch (B) whose helpers.mjs gains an export that B's upgrade-trial.mjs imports.
 * Scaffolding as qa/selftest-330m.mjs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf as eventsFileOf, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, pinnedMachine, writeIn as write } from './kit.mjs';

export async function selftest331U({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s331u-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  try {
    const U = path.join(T, 'up');
    fs.cpSync(dir, U, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    fs.rmSync(path.join(U, '.studio'), { recursive: true, force: true });
    fs.writeFileSync(path.join(U, '.env'), '');
    write(U, '.studio/events-331u.jsonl', '');
    g(U, 'init', '-q', '-b', 'main'); g(U, 'config', 'core.autocrlf', 'false'); g(U, 'add', '-A'); g(U, 'commit', '-qm', 'studio', '--no-verify');
    g(U, 'checkout', '-q', '-b', 'release');
    const edit = (rel, fn) => { const f = path.join(U, rel); fs.writeFileSync(f, fn(fs.readFileSync(f, 'utf8'))); };
    edit('harness/helpers.mjs', (t) => `${t}\nexport const zz331uHex = (s) => String(s);\n`);
    edit('harness/upgrade-trial.mjs', (t) => `import { zz331uHex } from './helpers.mjs';\nvoid zz331uHex;\n${t}`);
    const pkg = JSON.parse(fs.readFileSync(path.join(U, 'package.json'), 'utf8'));
    fs.writeFileSync(path.join(U, 'package.json'), `${JSON.stringify({ ...pkg, version: '9.9.9' }, null, 2)}\n`);
    g(U, 'add', '-A'); g(U, 'commit', '-qm', 'release 9.9.9', '--no-verify');
    const bare = path.join(T, 'up-remote');
    g(T, 'init', '-q', '--bare', '-b', 'main', bare);
    g(U, 'remote', 'add', 'origin', bare); g(U, 'push', '-q', 'origin', 'release:main');
    g(U, 'checkout', '-q', 'main');
    // The studio's own script in scripts/, committed on its branch after the release was cut.
    write(U, 'scripts/studio-own-331u.mjs', 'export const own = 1;\n');
    g(U, 'add', '-A'); g(U, 'commit', '-qm', 'studio script', '--no-verify');
    const upEv = path.join(U, '.studio', 'events-331u.jsonl');
    const env = { ...clean, ...ident, ...pinnedMachine(), AGENT_EVENTS_FILE: upEv, STUDIO_UPGRADE_REFRESH: 'off', STUDIO_MAIN_ROOT: '', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '' };
    const guardRun = (cwd, args) => spawnSync(process.execPath, ['harness/upgrade-guard.mjs', ...args], { windowsHide: true, cwd, encoding: 'utf8', env, timeout: 300000 });

    // ================= u1: the fault, in a stand-in (true before and after: it is the mechanism) =================
    {
      const X = path.join(T, 'old-process');
      fs.cpSync(path.join(U, 'harness'), path.join(X, 'harness'), { recursive: true });
      const relB = (f) => g(U, 'show', `release:${f}`).stdout;
      const probe = path.join(T, 'probe-331u.mjs');
      fs.writeFileSync(probe, `import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url';
const X = ${JSON.stringify(X)}; const imp = (f) => import(pathToFileURL(path.join(X, 'harness', f)).href);
await imp('event.mjs');
fs.writeFileSync(path.join(X, 'harness', 'helpers.mjs'), ${JSON.stringify(relB('harness/helpers.mjs'))});
fs.writeFileSync(path.join(X, 'harness', 'upgrade-trial.mjs'), ${JSON.stringify(relB('harness/upgrade-trial.mjs'))});
try { await imp('upgrade-trial.mjs'); console.log('{"linked":true}'); } catch (e) { console.log(JSON.stringify({ linked: false, why: String(e.message) })); }
`);
      const r = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: T, encoding: 'utf8', env: { ...process.env, ...env }, timeout: 120000 });
      let j = null; try { j = JSON.parse(r.stdout.trim().split('\n').pop()); } catch { /* shown below */ }
      await guard('3.31 (u1) stand-in: a process that already loaded release A\'s helpers.mjs cannot link release B\'s upgrade-trial.mjs ("does not provide an export named \'zz331uHex\'"): the fault the overseer saw', () => [
        j?.linked === false && /does not provide an export named 'zz331uHex'/.test(j.why), J({ j, out: out(r).slice(-300) })]);
    }

    // ================= u5, u6: the preflight and a studio's own file =================
    {
      write(U, 'scripts/studio-own-331u.mjs', 'export const own = 2;\n');
      edit('harness/helpers.mjs', (t) => `${t}\n// local edit\n`);
      const r = guardRun(U, ['--preflight', '--ref', 'origin/main', '--json']);
      let j = null; try { j = JSON.parse(r.stdout); } catch { /* shown below */ }
      const harn = (j?.items || []).find((i) => i.id === 'long-run/harness');
      const own = (j?.items || []).find((i) => i.id === 'long-run/harness-own');
      await guard('3.31 (u5) preflight --ref: a studio-added scripts/ file with an uncommitted edit is listed apart as the studio\'s own, never as a patch to drop, and says where such files belong (fails before: it was listed as a local patch)', () => [
        own?.status === 'INFO' && /studio-own-331u\.mjs/.test(own.detail) && /game\/<name>\/tools\//.test(own.detail) && !/studio-own-331u/.test(harn?.detail || '') && !/studio-own-331u/.test(harn?.fix || ''), J({ own, harn, err: String(r.stderr).slice(-200) })]);
      await guard('3.31 (u6) preflight --ref: an edited file the release ships (harness/helpers.mjs) is still listed as a local patch, as before', () => [
        harn?.status === 'WARN' && /harness\/helpers\.mjs/.test(harn.detail) && /undo it/.test(harn.fix || ''), J({ harn })]);
      g(U, 'checkout', '--', 'harness/helpers.mjs', 'scripts/studio-own-331u.mjs');
    }

    // The same studio, before the merge, for u4 (a release whose own guard cannot start).
    const V = path.join(T, 'up-broken');
    fs.cpSync(U, V, { recursive: true });
    g(V, 'checkout', '-q', '-b', 'broken', 'release');
    fs.writeFileSync(path.join(V, 'harness', 'upgrade-guard.mjs'), 'throw new Error("broken release");\n');
    g(V, 'add', '-A'); g(V, 'commit', '-qm', 'broken guard', '--no-verify'); g(V, 'checkout', '-q', 'main');

    // ================= u2: the real merge =================
    const trialFile = path.join(U, '.studio', 'upgrade-trial.json');
    const readTrial = () => { try { return JSON.parse(fs.readFileSync(trialFile, 'utf8')); } catch { return null; } };
    {
      const r = guardRun(U, ['--merge', 'origin/main', '--by', 'Dana']);
      const t = readTrial();
      await guard('3.31 (u2) an upgrade from release A to B whose late modules need a new helper export: no "does not provide an export" WARN, the trial marker is written, the old-code report ran (fails before: the WARN, no marker)', () => [
        r.status === 0 && !/does not provide an export|WARN|not checked/.test(out(r)) && t?.to === '9.9.9' && t.by === 'Dana' && /trial: the first/.test(out(r)) && /long-running processes:/.test(out(r)), J({ status: r.status, out: out(r).slice(-900), t })]);
    }

    // ================= u3: --after-merge with no arguments =================
    {
      fs.rmSync(trialFile, { force: true });
      const r = guardRun(U, ['--after-merge']);
      const t = readTrial();
      await guard('3.31 (u3) `--after-merge` with no arguments reads the merge commit\'s trailers (versions, ref, backup, by) and does the same steps: the trial marker comes back, exit 0', () => [
        r.status === 0 && t?.to === '9.9.9' && t.by === 'Dana' && /^backup\/pre-9\.9\.9/.test(t.backup) && /trial: the first/.test(out(r)), J({ status: r.status, out: out(r).slice(-500), t })]);
    }

    // ================= u4: the fresh process cannot start =================
    {
      const before = g(V, 'rev-parse', 'HEAD').stdout.trim();
      const r = guardRun(V, ['--merge', 'broken', '--by', 'Dana']);
      const after = g(V, 'rev-parse', 'HEAD').stdout.trim();
      await guard('3.31 (u4) a fresh process that cannot run is said plainly with the by-hand command and a non-zero exit; the steps are never reported as done (no trial marker, no PASS line)', () => [
        r.status !== 0 && before !== after && /did NOT run/.test(out(r)) && /npm run upgrade -- --after-merge/.test(out(r)) && !/PASS merged/.test(out(r)) && !fs.existsSync(path.join(V, '.studio', 'upgrade-trial.json')), J({ status: r.status, out: out(r).slice(-700) })]);
    }
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
