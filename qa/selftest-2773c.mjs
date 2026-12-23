/**
 * qa/selftest-2773c.mjs — 2.77.3 (c): the crew's 48 h run on 2.77.1.
 *   M4         a reviewer can't run verify or the gates; a note folder (studio/reviews) can't be claimed whole by hand,
 *              and another owner's lock on a file in it doesn't refuse a commit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fileUrlIn as u, gEnvOf, gitEolLfOf, guardOf, npmShim, out, readJsonl as events } from './kit.mjs';

export async function selftest2773C({ dir, run, report, tmpRoot, root }) {
  void run;
  const WIN = process.platform === 'win32';
  const harnessRoot = root || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const nm = fs.existsSync(path.join(dir, 'node_modules')) ? path.join(dir, 'node_modules') : path.join(harnessRoot, 'node_modules');
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const gEnv = gEnvOf(ident);
  const g = gitEolLfOf(gEnv);
  const guard = guardOf(report);
  const base = {
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_MAIN_ROOT: '', STUDIO_PROTECT_BASE: '', STUDIO_PROTECT_ROOT: '',
    STUDIO_LOCK_OWNER: '', STUDIO_ROLE: '', STUDIO_AGENT: '', STUDIO_COMPACT_OUTPUT: '', STUDIO_VERIFY_DETACH: 'off', STUDIO_VERIFY_RUN: '', STUDIO_HEAVY_SLOTS: '0', STUDIO_HOOKS_CHECK: 'off',
    CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '', npm_lifecycle_event: '', NODE_OPTIONS: '', npm_config_node_options: '', STUDIO_REPORT_WEBHOOK: '', STUDIO_UPGRADE_WATCH_MIN: 'off',
    STUDIO_DRIFT: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_THREADS: 'off', STUDIO_DIGEST: '', STUDIO_LANELESS: 'shared', STUDIO_REHEARSAL: '', STUDIO_IDLE_EXIT_MIN: '0', STUDIO_AUTO_FINISH: 'off',
    STUDIO_HEARTBEAT_SEC: '1', STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_AGENT_TOOL: '', STUDIO_AGENT_CMD: '', STUDIO_BUILDER_CMD: '', STUDIO_PRODUCER_CMD: '', STUDIO_QUOTA_PROBE: 'off', STUDIO_POST_BROWSER_PLAY: 'off',
    STUDIO_TOOL_CLAUDE_CMD: '', STUDIO_LANE_INFER: 'off', STUDIO_GAME: '', STUDIO_OVERLAP: '', STUDIO_REACHABILITY: 'off',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-2773c-${process.pid}.pem`), ...ident,
  };
  const UNSET = ['STUDIO_STALL_MIN', 'STUDIO_STALL_PLAN_MIN', 'STUDIO_SESSION_MAX_MIN', 'STUDIO_STALL', 'STUDIO_STALL_RATIO', 'STUDIO_LOCK_NOTE_DIRS', 'STUDIO_ENV_FROM_FILE', 'STUDIO_WORKTREES', 'STUDIO_BUILDER_MODEL', 'STUDIO_AGENT_MODEL', 'STUDIO_BUILDER_TOOL', 'STUDIO_REVIEWER_TOOL', 'STUDIO_REVIEWER_MODEL', 'STUDIO_LOCK_STRICT'];
  const childEnv = (extra = {}) => {
    const e = { ...process.env, ...base, ...extra };
    for (const k of UNSET) if (!(k in extra)) delete e[k];
    return e;
  };
  let n = 0;
  const made = [];
  const studio = (name) => {
    const S = path.join(tmpRoot, `2773c-${name}-${process.pid}-${++n}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', '.env']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch {} }
    const ev = path.join(S, '.studio', 'events-2773c.jsonl');
    fs.mkdirSync(path.dirname(ev), { recursive: true }); fs.writeFileSync(ev, '');
    g(S, 'init', '-q', '-b', 'main'); g(S, 'config', 'core.autocrlf', 'false'); g(S, 'config', 'core.eol', 'lf');
    g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    made.push(S);
    return { S, ev, env: { AGENT_EVENTS_FILE: ev } };
  };
  const probe = (S, env, code, timeout = 120000) => {
    const f = path.join(tmpRoot, `probe-2773c-${process.pid}-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, encoding: 'utf8', env: childEnv(env), timeout });
    const t = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop();
    try { return { ...JSON.parse(t), _err: out(r).slice(-1500) }; } catch { return { _err: out(r).slice(-2500) }; }
  };

  // ---- M4 ----
  {
    const { S, env } = studio('m4');
    const gates = spawnSync(process.execPath, ['scripts/run-gates.mjs', '--no-detach', '--only', 'no-such-gate-2773c'], { windowsHide: true, cwd: S, encoding: 'utf8', env: childEnv({ ...env, STUDIO_ROLE: 'reviewer', STUDIO_LOCK_OWNER: 'reviewer-r2' }), timeout: 120000 });
    const byName = spawnSync(process.execPath, ['scripts/run-gates.mjs', '--no-detach', '--only', 'no-such-gate-2773c'], { windowsHide: true, cwd: S, encoding: 'utf8', env: childEnv({ ...env, STUDIO_LOCK_OWNER: 'reviewer-r3' }), timeout: 120000 });
    const builder = spawnSync(process.execPath, ['scripts/run-gates.mjs', '--no-detach', '--only', 'no-such-gate-2773c'], { windowsHide: true, cwd: S, encoding: 'utf8', env: childEnv({ ...env, STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-x1' }), timeout: 120000 });
    await guard('2.77.3 (M4): a reviewer session (STUDIO_ROLE=reviewer, or an agent named reviewer-…) can\'t run the gates: refused with "a reviewer … writes its review file only", nothing run; a builder\'s run is not refused for it (fails on 2.77.2: the reviewer queued a full verify)', () => [
      gates.status === 1 && /refused: reviewer-r2 is a reviewer/.test(out(gates)) && /review file only/.test(out(gates)) && byName.status === 1 && /reviewer-r3 is a reviewer/.test(out(byName)) && !/is a reviewer/.test(out(builder)),
      JSON.stringify({ g: [gates.status, out(gates).slice(-400)], n: [byName.status, out(byName).slice(-300)], b: [builder.status, out(builder).slice(-300)] })]);

    const r = probe(S, env, `import fs from 'node:fs'; import path from 'node:path';
const l = await import(${u(S, 'harness/lock.mjs')});
const folder = l.claim('path:studio/reviews', 'reviewer-r2', 3600, { byHand: true });
const file = l.claim('path:studio/reviews/2026-11-05-T-173-reviewer-r2.md', 'reviewer-r2', 3600, { byHand: true });
const other = l.claim('path:studio/reviews/2026-11-05-T-174-reviewer-r5.md', 'reviewer-r5', 3600, { byHand: true });
// A lock on another studio/ folder, and a main commit that carries a review file someone else holds.
const old = l.claim('path:studio/notes-2773c', 'reviewer-r2', 3600, {});
const staged = l.checkStaged('producer-1', { files: ['studio/reviews/2026-11-05-T-173-reviewer-r2.md', 'studio/NEXT.md'], lane: null, env: {} });
const elsewhere = l.checkStaged('producer-1', { files: ['studio/notes-2773c/x.md'], lane: null, env: {} });
const offDirs = l.checkStaged('producer-1', { files: ['studio/reviews/2026-11-05-T-173-reviewer-r2.md'], lane: null, env: { STUDIO_LOCK_NOTE_DIRS: 'off' } });
console.log(JSON.stringify({ folder: [folder.ok, folder.message || ''], file: file.ok, other: other.ok, old: old.ok, staged: { ok: staged.ok, w: staged.warnings, p: staged.problems }, elsewhere: elsewhere.ok, offDirs: offDirs.ok }));`);
    await guard('2.77.3 (M4): a by-hand claim of the whole studio/reviews folder is refused (claim the one review file); two reviewers each claim their own file; another owner\'s lock on a review file is a note at commit, not a refusal, while a lock elsewhere (and with STUDIO_LOCK_NOTE_DIRS=off) still refuses (fails on 2.77.2: the folder claim was granted, so every commit carrying a review file was refused)', () => [
      r.folder?.[0] === false && /one file per note/.test(r.folder?.[1] || '') && r.file === true && r.other === true && r.staged?.ok === true && (r.staged.w || []).some((w) => /note folder/.test(w)) && r.old === true && r.elsewhere === false && r.offDirs === false,
      JSON.stringify(r).slice(0, 2000)]);
  }

  for (const S of made) { try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {} }
}
