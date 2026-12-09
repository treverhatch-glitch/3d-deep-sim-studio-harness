/**
 * qa/selftest-340l.mjs — 3.40 (l): STUDIO_CLAIM_WIDTH=on: a `path:` claim on a top-level folder of any repo the studio
 * works in (this checkout, an engine's own repo), or on a folder of over STUDIO_LOCK_MAX_FILES tracked files, is refused
 * as a whole-folder claim is today (too-wide, --wide lets a person through). Unset: as before. Stand-in studio and a
 * made-up engine repo beside it; the real harness/lock.mjs in child processes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { gEnvOf, gitUserCrlfOf, guardCap3000Of, writeIn as write } from './kit.mjs';

export async function selftest340L({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitUserCrlfOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const S = path.join(tmpRoot, `340l-studio-${process.pid}`);
  const P = path.join(tmpRoot, `340l-port-${process.pid}`);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = { ...process.env, ...clean, ...ident, CI: '', NODE_OPTIONS: '' };
  const many = (root, rel, n) => { for (let i = 0; i < n; i++) write(root, `${rel}/f${i}.txt`, `${i}\n`); };

  // The stand-in studio: its own harness, a folder no fixed list names (zeta), a feature folder and a big one.
  fs.mkdirSync(S, { recursive: true });
  fs.cpSync(path.join(dir, 'harness'), path.join(S, 'harness'), { recursive: true });
  write(S, 'package.json', '{ "type": "module" }\n');
  write(S, 'docs/a.md', 'a\n'); write(S, 'studio/x.md', 'x\n');
  many(S, 'zeta', 3); many(S, 'feat/small', 10); many(S, 'feat/deep/big/alpha', 40); many(S, 'feat/deep/big/beta', 21);
  write(S, 'studio/game.json', `${JSON.stringify({ engines: { unity: { folder: `../${path.basename(P)}` } } }, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio');
  // The engine's own repo, beside it: an asset root (Assets), a second top folder, a root file.
  fs.mkdirSync(P, { recursive: true });
  many(P, 'Assets/Art', 12); many(P, 'Assets/Scripts', 8); write(P, 'ProjectSettings/v.txt', 'v\n'); write(P, 'README.md', 'r\n');
  g(P, 'init', '-q', '-b', 'main'); g(P, 'add', '-A'); g(P, 'commit', '-qm', 'port');

  const port = `../${path.basename(P)}`;
  const cli = (args, env = {}) => spawnSync(process.execPath, [path.join(S, 'harness', 'lock.mjs'), ...args], { windowsHide: true, cwd: S, env: { ...base, ...env }, encoding: 'utf8', timeout: 120000 });
  const claim = (key, owner, extra = [], env = {}) => cli(['claim', key, '--owner', owner, ...extra], env);
  const ON = { STUDIO_CLAIM_WIDTH: 'on' };
  const OFF = { STUDIO_CLAIM_WIDTH: 'off' };
  const refused = (r) => r.status === 1 && /"reason": "too-wide"/.test(r.stdout);
  const held = () => JSON.parse(cli(['list']).stdout).locks.map((l) => l.key);
  const freeAll = () => { for (const l of JSON.parse(cli(['list']).stdout).locks) cli(['release', l.key, '--owner', l.owner]); };

  await guard(`3.40 (l1) an engine repo's top-level folder is refused with the switch on, found from the repo's own tree: the asset root, the repo root, and a studio folder no fixed list names (before: all granted)`, () => {
    const a = claim(`path:${port}/Assets`, 'builder-l1', [], ON);
    const b = claim(`path:${port}/ProjectSettings`, 'builder-l2', [], ON);
    const c = claim(`path:${port}`, 'builder-l3', [], ON);
    const z = claim('path:zeta', 'builder-l4', [], ON);
    const file = claim(`path:${port}/README.md`, 'builder-l5', [], ON);
    const ok = refused(a) && refused(b) && refused(c) && refused(z) && /whole top-level folder/.test(a.stdout) && /path:\.\.\/[^"]*\/Assets\/(Art|Scripts)/.test(a.stdout) && file.status === 0;
    freeAll();
    return [ok, JSON.stringify({ a: a.stdout.slice(-400), b: b.status, c: c.status, z: z.status, file: file.status })];
  });

  await guard('3.40 (l2) a deep folder of over 50 tracked files is refused naming its largest child; a feature folder under 50 is granted', () => {
    const big = claim('path:feat/deep/big', 'builder-l6', [], ON);
    const small = claim('path:feat/small', 'builder-l7', [], ON);
    const child = claim('path:feat/deep/big/alpha', 'builder-l8', [], ON);
    const ok = refused(big) && /61 tracked files/.test(big.stdout) && /feat\/deep\/big\/alpha/.test(big.stdout) && small.status === 0 && child.status === 0;
    freeAll();
    return [ok, JSON.stringify({ big: big.stdout.slice(-400), small: small.status, child: child.status })];
  });

  await guard('3.40 (l3) --wide "<why>" still lets a person claim an engine top folder or a big folder; the launcher still sees them as too broad (it refuses an agent-named --wide, as before)', async () => {
    const a = claim(`path:${port}/Assets`, 'builder-l9', ['--wide', 'moving the whole asset root'], ON);
    const b = claim('path:feat/deep/big', 'builder-l10', ['--wide', 'one refactor'], ON);
    freeAll();
    const mod = await import(pathToFileURL(path.join(S, 'harness', 'lock.mjs')).href);
    const sees = mod.tooBroad(`${port}/Assets`, { cwd: S, env: ON });
    return [a.status === 0 && b.status === 0 && typeof sees === 'string' && /top-level/.test(sees), JSON.stringify({ a: a.stdout.slice(-200), b: b.stdout.slice(-200), sees })];
  });

  await guard('3.40 (l-off) the switch off (or 0): the engine top folder and the unlisted studio folder are granted, a listed one and a folder of over 50 files are refused as before', () => {
    const rows = ['off', '0'].map((v) => {
      const env = { STUDIO_CLAIM_WIDTH: v };
      const a = claim(`path:${port}/Assets`, 'builder-l11', [], env);
      const z = claim('path:zeta', 'builder-l12', [], env);
      const d = claim('path:docs', 'builder-l13', [], env);
      const big = claim('path:feat/deep/big', 'builder-l14', [], env);
      const r = { a: a.status === 0, z: z.status === 0, d: refused(d) && /whole top-level folder and would block every other agent\. Claim the narrowest folder or file you will edit \(for example path:docs\/<subfolder or file>\)/.test(d.stdout), big: refused(big) && /61 tracked files \(more than STUDIO_LOCK_MAX_FILES, 50\)/.test(big.stdout) };
      freeAll();
      return r;
    });
    return [rows.every((r) => r.a && r.z && r.d && r.big), JSON.stringify(rows)];
  });

  await guard('3.40 (l-i1) ADVERSARIAL: no spelling reaches a refused wide claim: trailing slash, ./, backslashes, other case, a path through .. , for the studio\'s own folders and the engine repo\'s; nothing is left claimed', () => {
    const p = port;
    const spell = ['docs/', './docs', 'docs\\', 'DOCS', 'Docs/', 'docs/../harness', 'feat/small/../deep/big', './Zeta/', 'zeta/./', 'zeta/', 'ZETA',
      `${p}/Assets/`, `./${p}/Assets`, `${p}\\Assets`, `${p}/ASSETS`, `${p}/assets/`, `${p}/Assets/Art/..`, `${p}/Assets/./`, `${p}/ProjectSettings/../Assets`, p, `${p}/`, 'feat/DEEP/Big/', 'feat\\deep\\big'];
    const bad = spell.filter((s, i) => { const r = claim(`path:${s}`, `builder-i${i}`, [], ON); return !refused(r); });
    const left = held();
    freeAll();
    return [bad.length === 0 && left.length === 0, JSON.stringify({ granted: bad, left })];
  });

  await guard('3.40 (l-i2) a claim granted before the switch went on stays: listed, covering its files, renewed by its owner, released as always', () => {
    const first = claim(`path:${port}/Assets`, 'builder-l20', [], OFF);
    const again = claim(`path:${port}/Assets`, 'builder-l20', [], ON);
    const stays = held().some((k) => /Assets$/.test(k));
    const other = claim(`path:${port}/Assets/Art`, 'builder-l21', [], ON);
    const rel = cli(['release', `path:${port}/Assets`, '--owner', 'builder-l20'], ON);
    const gone = !held().some((k) => /Assets$/.test(k));
    freeAll();
    return [first.status === 0 && again.status === 0 && stays && other.status === 1 && /claimed/.test(other.stdout) && !/too-wide/.test(other.stdout) && rel.status === 0 && gone, JSON.stringify({ first: first.status, again: again.stdout.slice(-200), stays, other: other.stdout.slice(-200), rel: rel.status, gone })];
  });

  try { fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); fs.rmSync(P, { recursive: true, force: true, maxRetries: 8, retryDelay: 300 }); } catch {}
}
