/**
 * qa/selftest-qw-upgrade.mjs — `upgrade --merge` keeps the studio's uncommitted edits and stops, before it changes
 * anything, when the update would collide with one. Uses a real throwaway git repository (git only).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export async function selftest({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|VERTEX|INVOCATION_ID$|XPC_SERVICE_NAME$)/i.test(k)) clean[k] = '';
  if (process.platform === 'win32') for (const k of ['SystemRoot', 'SYSTEMROOT', 'windir', 'WINDIR', 'ComSpec', 'PATHEXT', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ProgramData']) if (process.env[k]) clean[k] = process.env[k];
  const env = { ...process.env, ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_UPGRADE_REFRESH: 'off', STUDIO_UPGRADE_WATCH_MIN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-key-qwup-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '' };
  const g = (cwd, ...a) => spawnSync('git', ['-c', 'core.autocrlf=false', ...a], { windowsHide: true, cwd, encoding: 'utf8', env });
  const w = (S, rel, text) => { fs.mkdirSync(path.dirname(path.join(S, rel)), { recursive: true }); fs.writeFileSync(path.join(S, rel), text); };
  const rd = (S, rel) => fs.readFileSync(path.join(S, rel));
  let n = 0;
  const GAME = { engines: { unity: { twoPhase: { maxUnverified: 4 }, rules: { focus: { ignore: ['^Library/'] } } } }, other: 1 };
  const LOCAL = { engines: { unity: { twoPhase: { maxUnverified: 8, _patch_1217_ladder: 'ladder note' }, rules: { focus: { ignore: ['^Library/', '^Assets/ThirdParty-CCBY/'] } } } }, other: 1, budget: { hourlyUsdCap: 50, dailyUsdCap: 300 }, quarantineTrustNames: true };
  // A studio: the harness as it is, an update branch `release`, then the local edits on main.
  const studio = (name, update) => {
    const S = path.join(tmpRoot, `qwup-${name}-${process.pid}-${++n}`);
    // The harness and its settings only: a studio's game, art and proof folders (gigabytes on a real studio) play no part here.
    const lean = (src) => { const rel = path.relative(dir, src).split(path.sep).join('/'); return !/^(game|assets|web|engine|cartridges|templates|skills|bench|studio\/(notes|proof))$/.test(rel); };
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio)$/.test(src) && lean(src) });
    w(S, '.env', ''); w(S, 'studio/game.json', `${JSON.stringify(GAME, null, 2)}\n`);
    g(S, 'init', '-q', '-b', 'main'); g(S, 'config', 'core.autocrlf', 'false'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    g(S, 'checkout', '-q', '-b', 'release');
    const pkg = JSON.parse(rd(S, 'package.json'));
    w(S, 'package.json', `${JSON.stringify({ ...pkg, version: '9.9.9' }, null, 2)}\n`);
    update(S);
    g(S, 'add', '-A'); g(S, 'commit', '-qm', 'release 9.9.9', '--no-verify');
    g(S, 'checkout', '-q', 'main');
    w(S, 'studio/game.json', `${JSON.stringify(LOCAL, null, 2)}\n`);
    w(S, 'studio/policy.json', '{"routing":{"dataDriven":false}}\n');
    w(S, 'studio/notes/2026-12-17.md', 'owner note\n');
    return S;
  };
  const merge = (S, args = '') => {
    const f = path.join(tmpRoot, `probe-qwup-${process.pid}-${++n}.mjs`);
    fs.writeFileSync(f, `import { upgradeMerge } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness', 'upgrade-guard.mjs')).href)};
const res = await upgradeMerge({ ref: 'release', by: 'Dana', root: process.cwd(), cont: ${args === 'cont'} });
console.log(JSON.stringify({ ok: res.ok, lines: res.lines, commit: res.commit }));`);
    const r = spawnSync(process.execPath, [f], { windowsHide: true, cwd: S, encoding: 'utf8', env, timeout: 300000 });
    fs.rmSync(f, { force: true });
    const l = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { ok: false, lines: [], raw: `${r.stdout}${r.stderr}`.slice(-1500) }; }
  };
  const heads = (S) => g(S, 'rev-parse', 'HEAD').stdout.trim();
  const backups = (S) => g(S, 'branch', '--list', 'backup/*').stdout.trim();
  const sameBytes = (a, b) => Buffer.compare(a, b) === 0;

  // 1. an update that touches none of the local edits
  {
    const S = studio('keep', (R) => w(R, 'harness/zz-qwup-update.mjs', 'export const updated = true;\n'));
    const before = { game: rd(S, 'studio/game.json'), policy: rd(S, 'studio/policy.json'), note: rd(S, 'studio/notes/2026-12-17.md') };
    const r = merge(S);
    const text = (r.lines || []).join('\n');
    report('QW-D9: an update that touches none of the local edits merges', r.ok === true && g(S, 'log', '-1', '--format=%P').stdout.trim().split(' ').length === 2, (r.raw || text).slice(-1500));
    report('QW-D9: the edited settings file, the untracked policy file and the untracked notes file are byte-identical afterwards',
      sameBytes(rd(S, 'studio/game.json'), before.game) && sameBytes(rd(S, 'studio/policy.json'), before.policy) && sameBytes(rd(S, 'studio/notes/2026-12-17.md'), before.note)
        && JSON.parse(rd(S, 'studio/game.json')).engines.unity.twoPhase.maxUnverified === 8);
    report('QW-D9: the output names the kept edits (tracked settings file, untracked policy and notes)',
      /stay exactly as they are/.test(text) && /studio\/game\.json/.test(text) && /studio\/policy\.json/.test(text) && /studio\/notes\/2026-12-17\.md/.test(text), text.slice(0, 1500));
    const evf = path.join(S, '.studio', 'events.jsonl');
    const ev = fs.existsSync(evf) ? fs.readFileSync(evf, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }).filter((e) => e.type === 'upgrade.merged') : [];
    report('QW-D9: the upgrade.merged event records the kept counts (localEdits.tracked 1, untracked at least 2)',
      ev.length === 1 && ev[0].meta?.localEdits?.tracked === 1 && ev[0].meta.localEdits.untracked >= 2, JSON.stringify(ev.map((e) => e.meta?.localEdits)));
  }
  // 2. the update changes the locally edited tracked file
  {
    const S = studio('collide-t', (R) => w(R, 'studio/game.json', `${JSON.stringify({ ...GAME, fromUpdate: true }, null, 2)}\n`));
    const h = heads(S);
    const r = merge(S);
    const text = (r.lines || []).join('\n');
    report('QW-D9: an update that changes the locally edited file stops and names it', r.ok === false && /Not merged/.test(text) && /studio\/game\.json/.test(text) && /commit these files first/.test(text) && /put them aside by hand/.test(text), (r.raw || text).slice(-1500));
    report('QW-D9: that stop happens before the board commit and the backup branch (no new commit, no backup branch, no merge)',
      heads(S) === h && backups(S) === '' && g(S, 'rev-parse', '-q', '--verify', 'MERGE_HEAD').status !== 0, `${heads(S)} ${h} ${backups(S)}`);
    report('QW-D9: the collision leaves the local edit as it was', JSON.parse(rd(S, 'studio/game.json')).budget?.hourlyUsdCap === 50);
  }
  // 3. the update adds a path that exists untracked locally
  {
    const S = studio('collide-u', (R) => w(R, 'studio/policy.json', '{"routing":{"dataDriven":true}}\n'));
    const h = heads(S);
    const r = merge(S);
    const text = (r.lines || []).join('\n');
    report('QW-D9: an update that adds a path existing untracked locally stops, names it, and changes nothing',
      r.ok === false && /studio\/policy\.json/.test(text) && /untracked here/.test(text) && heads(S) === h && backups(S) === ''
        && rd(S, 'studio/policy.json').toString() === '{"routing":{"dataDriven":false}}\n', (r.raw || text).slice(-1500));
    // 4. --continue does not run the check (no merge in progress: it says so, not a local-edit collision)
    const c = merge(S, 'cont');
    const ct = (c.lines || []).join('\n');
    report('QW-D9: --continue does not run the local-edit check', c.ok === false && /no merge in progress/.test(ct) && !/collide|stay exactly/.test(ct), (c.raw || ct).slice(-800));
  }
  // 5. copy-compress
  const cc = await import(pathToFileURL(path.join(dir, 'harness', 'copy-compress.mjs')).href);
  const D = path.join(tmpRoot, `qwup-cc-${process.pid}`);
  fs.mkdirSync(path.join(D, 'tools', 'rules-port'), { recursive: true });
  fs.mkdirSync(path.join(D, 'tools', 'other'), { recursive: true });
  const cfg = { sparse: { compress: ['tools/rules-port', 'tools/other', 'tools/missing'] } };
  report('QW-D9: compressCopy returns null off Windows and with the list unset',
    cc.compressCopy(D, cfg, { platform: 'linux', launch: () => { throw new Error('no'); } }) === null && cc.compressCopy(D, {}, { platform: 'win32' }) === null);
  const jobs = [];
  const launch = (cmd, args, opts) => { jobs.push({ cmd, args, opts }); return { on() {}, unref() {} }; };
  const ok = cc.compressCopy(D, cfg, { platform: 'win32', launch, log: () => {} });
  report('QW-D9: on win32 it starts one hidden background job per existing folder', jobs.length === 2 && ok?.folders?.length === 2 && jobs.every((j) => j.opts.windowsHide === true && j.cmd === 'compact.exe') && ok.failed.length === 0, JSON.stringify(ok));
  const logs = [];
  const bad = cc.compressCopy(D, { sparse: { compress: ['../x', '/abs', 'C:\\x', 'tools/rules-port', 'a/../../b'] } }, { platform: 'win32', launch, log: (m) => logs.push(m) });
  report('QW-D9: it refuses .. and absolute paths and says so', bad?.refused?.length === 4 && bad.folders.length === 1 && logs.length === 4, JSON.stringify({ bad, logs }));
  const logs2 = [];
  let handler = null;
  const thrower = cc.compressCopy(D, cfg, { platform: 'win32', launch: () => { throw new Error('spawn denied'); }, log: (m) => logs2.push(m) });
  report('QW-D9: a launcher that throws is logged and listed in failed', thrower?.failed?.length === 2 && /spawn denied/.test(thrower.failed[0].why) && logs2.length === 2, JSON.stringify(thrower));
  const emitter = cc.compressCopy(D, { sparse: { compress: ['tools/other'] } }, { platform: 'win32', launch: () => ({ on: (ev, f) => { if (ev === 'error') handler = f; }, unref() {} }), log: (m) => logs2.push(m) });
  handler?.(new Error('ENOENT compact'));
  report('QW-D9: a job that emits error is reported through log and failed', emitter?.failed?.length === 1 && /ENOENT compact/.test(emitter.failed[0].why) && logs2.some((m) => /ENOENT compact/.test(m)), JSON.stringify(emitter));
}
