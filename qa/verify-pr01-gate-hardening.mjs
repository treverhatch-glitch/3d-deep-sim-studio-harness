#!/usr/bin/env node
/**
 * qa/verify-pr01-gate-hardening.mjs — Wave 4 PR-01 (NGS-7 studio gate hardening) regression suite.
 * INV-7.1 zero silent stop-gate skips (logged; strict mode blocks); INV-7.2 same-family approval on core/sim/harness
 * paths rejected. Run: node qa/verify-pr01-gate-hardening.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr01-'));
const results = [];
const record = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1500) });
async function check(id, fn) {
  try { const r = await fn(); record(id, r?.ok, r?.detail); } catch (e) { record(id, false, `THREW: ${e?.stack || e}`); }
}
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('STUDIO_') && k !== 'CLAUDE_PROJECT_DIR'));

function project(name, strict) {
  const dir = path.join(TMP, name);
  fs.mkdirSync(path.join(dir, '.claude', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'studio'), { recursive: true });
  fs.copyFileSync(path.join(REPO, '.claude', 'hooks', 'stop-gate.mjs'), path.join(dir, '.claude', 'hooks', 'stop-gate.mjs'));
  if (strict) fs.writeFileSync(path.join(dir, 'studio', 'game.json'), JSON.stringify({ gates: { strictStopGate: true } }));
  return dir;
}
const skips = (dir) => {
  try { return fs.readFileSync(path.join(dir, '.studio', 'stop-gate-skips.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; }
};
const runHook = (dir, input, env = {}) => spawnSync(process.execPath, [path.join(dir, '.claude', 'hooks', 'stop-gate.mjs')], {
  cwd: dir, input, encoding: 'utf8', windowsHide: true, timeout: 20000, env: { ...CLEAN, CLAUDE_PROJECT_DIR: dir, ...env },
});
// stdin left open: the hook's own budget timer is the only way out (a simulated hang).
const runHanging = (dir, env = {}) => new Promise((resolve) => {
  const p = spawn(process.execPath, [path.join(dir, '.claude', 'hooks', 'stop-gate.mjs')], { cwd: dir, windowsHide: true, env: { ...CLEAN, CLAUDE_PROJECT_DIR: dir, ...env } });
  let out = '';
  p.stdout.on('data', (c) => (out += c));
  const kill = setTimeout(() => p.kill('SIGKILL'), 15000);
  p.on('close', (code) => { clearTimeout(kill); resolve({ status: code, stdout: out }); });
});
const OWNER = { STUDIO_LOCK_OWNER: 'builder-1' };

await check('PR01-01 runtime error is logged to .studio/stop-gate-skips.jsonl and still fails open by default', () => {
  const dir = project('err-default', false);
  const r = runHook(dir, '{not json', OWNER);
  const rows = skips(dir);
  const row = rows[0] || {};
  return { ok: r.status === 0 && !/"block"/.test(r.stdout) && rows.length === 1 && row.hook === 'stop-gate' && row.mode === 'fail-open' && /runtime error/.test(row.reason) && !Number.isNaN(Date.parse(row.at)),
    detail: JSON.stringify({ status: r.status, out: r.stdout, rows }) };
});

await check('PR01-02 hook budget timeout is logged (fail-open by default)', async () => {
  const dir = project('timeout-default', false);
  const r = await runHanging(dir, { ...OWNER, STUDIO_STOP_GATE_MS: '400' });
  const rows = skips(dir);
  return { ok: r.status === 0 && !/"block"/.test(r.stdout) && rows.length === 1 && /budget/.test(rows[0].reason) && rows[0].mode === 'fail-open', detail: JSON.stringify({ r, rows }) };
});

await check('PR01-03 gates.strictStopGate: true blocks on a runtime error instead of failing open', () => {
  const dir = project('err-strict', true);
  const r = runHook(dir, '{not json', OWNER);
  let out = null;
  try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  const rows = skips(dir);
  return { ok: r.status === 0 && out?.decision === 'block' && /strictStopGate/.test(out.reason) && rows.length === 1 && rows[0].mode === 'strict', detail: JSON.stringify({ r: r.stdout, rows }) };
});

await check('PR01-04 gates.strictStopGate: true blocks on a timeout', async () => {
  const dir = project('timeout-strict', true);
  const r = await runHanging(dir, { ...OWNER, STUDIO_STOP_GATE_MS: '400' });
  let out = null;
  try { out = JSON.parse(r.stdout.trim().split('\n').pop()); } catch {}
  return { ok: out?.decision === 'block' && skips(dir).length === 1 && skips(dir)[0].mode === 'strict', detail: JSON.stringify({ r, rows: skips(dir) }) };
});

await check('PR01-05 default behaviour unchanged: a person\'s session and stop_hook_active stay silent and log nothing', () => {
  const dir = project('quiet', true);
  const a = runHook(dir, JSON.stringify({ stop_hook_active: false }));
  const b = runHook(dir, JSON.stringify({ stop_hook_active: true }), OWNER);
  return { ok: a.status === 0 && a.stdout.trim() === '' && b.status === 0 && b.stdout.trim() === '' && skips(dir).length === 0, detail: JSON.stringify({ a: a.stdout, b: b.stdout }) };
});

await check('PR01-06 .claude/settings.json is valid JSON with permissions.deny and every hook kept', () => {
  const s = JSON.parse(fs.readFileSync(path.join(REPO, '.claude', 'settings.json'), 'utf8'));
  const deny = s.permissions?.deny || [];
  const want = ['Bash(git push --force:*)', 'Bash(git reset --hard:*)', 'Bash(rm -rf:*)', 'Edit(studio/protected.json)', 'Write(studio/protected.json)', 'Edit(.claude/hooks/**)', 'Write(.claude/hooks/**)'];
  const cmds = JSON.stringify(s.hooks || {});
  const hooks = ['scripts/session-start.mjs', 'scripts/pre-compact.mjs', 'guard-paths.mjs', 'lane-studio-guard.mjs', 'trim-output.mjs', 'inbox-notice.mjs', 'stop-gate.mjs'];
  return { ok: want.every((w) => deny.includes(w)) && hooks.every((h) => cmds.includes(h)) && Object.keys(s.hooks || {}).length === 5,
    detail: JSON.stringify({ missing: want.filter((w) => !deny.includes(w)), hooksMissing: hooks.filter((h) => !cmds.includes(h)) }) };
});

await check('PR01-07 core-review: change/bug on Assets/Core, Assets/Sim or harness/ needs another family; docs do not', async () => {
  const m = await import(pathToFileURL(path.join(REPO, 'harness', 'core-review.mjs')).href);
  const n = m.needsCrossFamilyReview;
  const cases = [
    n('change', ['engine/_unity/Assets/Core/Economy.cs']), n('bug', ['game/x/Assets/Sim/Tick.cs']), !n('change', ['harness\\start-gate.mjs']), // tier C: the owner releases it
    !n('change', ['docs/README.md']), !n('playtest', ['harness/x.mjs']), n('system', []),
  ];
  const note = (fam) => `T-901 approve\nmodel-family: ${fam}\nimplementer-family: claude\n`;
  const same = m.crossFamilyApprovals([note('claude-opus-4')], 'claude-sonnet-4');
  const cross = m.crossFamilyApprovals([note('gpt-5')], 'claude-sonnet-4');
  return { ok: cases.every(Boolean) && same.length === 0 && cross.length === 1, detail: JSON.stringify({ cases, same: same.length, cross: cross.length }) };
});

await check('PR01-08 done-check: a change touching Assets/Core/ is refused with a same-family review and accepted cross-family', () => {
  const dir = path.join(TMP, 'done');
  for (const rel of ['harness', 'scripts', 'qa', 'package.json']) fs.cpSync(path.join(REPO, rel), path.join(dir, rel), { recursive: true });
  fs.mkdirSync(path.join(dir, 'studio', 'reviews'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'engine', '_unity', 'Assets', 'Core'), { recursive: true });
  const env = { ...CLEAN, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid' };
  const git = (...a) => spawnSync('git', a, { cwd: dir, env, encoding: 'utf8', windowsHide: true });
  git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'init', '--no-verify');
  fs.writeFileSync(path.join(dir, 'engine', '_unity', 'Assets', 'Core', 'Economy.cs'), 'public static class Economy { }\n');
  git('add', '-A'); git('commit', '-qm', 'core change\n\nStudio-Task: T-901', '--no-verify');
  const probe = (fam) => {
    fs.writeFileSync(path.join(dir, 'studio', 'reviews', 'T-901.md'), `# Review T-901\nVerdict: approve\nmodel-family: ${fam}\nimplementer-family: claude\n`);
    const f = path.join(dir, 'probe.mjs');
    fs.writeFileSync(f, `import { checkDone } from ${JSON.stringify(pathToFileURL(path.join(dir, 'harness', 'done-check.mjs')).href)};
const r = checkDone({ id: 'T-901', title: 'Change: retune the core economy', type: 'change' }, 0);
const row = r.checks.find((c) => /another model family/.test(c.label));
console.log(JSON.stringify({ type: r.type, row: row || null }));`);
    const p = spawnSync(process.execPath, [f], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000,
      env: { ...env, STUDIO_MAIN_ROOT: dir, AGENT_EVENTS_FILE: path.join(dir, '.studio', 'events.jsonl'), STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off' } });
    const line = String(p.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    return line ? JSON.parse(line) : { err: `${p.status} ${p.stderr}`.slice(-800) };
  };
  const same = probe('claude-opus-4');
  const cross = probe('gpt-5');
  return { ok: same.row && same.row.ok === false && cross.row && cross.row.ok === true, detail: JSON.stringify({ same, cross }) };
});

await check('PR01-09 CODEOWNERS and branch-protection templates ship under studio/templates/ (not installed into .github/)', () => {
  const co = path.join(REPO, 'studio', 'templates', 'CODEOWNERS');
  const bp = path.join(REPO, 'studio', 'templates', 'branch-protection.json');
  const j = fs.existsSync(bp) ? JSON.parse(fs.readFileSync(bp, 'utf8')) : {};
  const text = fs.existsSync(co) ? fs.readFileSync(co, 'utf8') : '';
  return { ok: /Assets\/Core\//.test(text) && /studio\/protected\.json/.test(text) && j.allow_force_pushes === false && j.required_pull_request_reviews?.require_code_owner_reviews === true
    && !fs.existsSync(path.join(REPO, '.github', 'CODEOWNERS')), detail: JSON.stringify({ co: fs.existsSync(co), bp: Object.keys(j) }) };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-01 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
