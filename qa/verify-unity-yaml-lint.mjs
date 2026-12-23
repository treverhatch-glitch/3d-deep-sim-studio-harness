#!/usr/bin/env node
/**
 * qa/verify-unity-yaml-lint.mjs — the Unity pre-lint on temporary Unity-like trees, the real stop-hook process and the
 * gate's branch lint on a temporary git repository.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { indexFile, lintUnityFiles, unityPreLint } from '../harness/engines/unity/yaml-lint.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'unity-lint-'));
const CLEAN = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('STUDIO_') && k !== 'CLAUDE_PROJECT_DIR'));
const results = [];
function check(id, fn) {
  let r;
  try { r = fn(); } catch (e) { r = { ok: false, detail: `THREW: ${e?.stack || e}` }; }
  results.push(Boolean(r.ok));
  console.log(r.ok ? `PASS ${id}: ${r.note || 'ok'}` : `FAIL ${id}: ${r.note || ''} -> ${String(r.detail).slice(0, 900)}`);
}

/** Every index file of the projects made here, removed at the end: they are in the real state folder. */
const indexed = new Set();
const git = (dir, ...args) => {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'core.hooksPath=none', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
};

const guid = (n) => n.toString(16).padStart(32, 'a');
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const meta = (dir, rel, n, extra = '') => write(dir, `${rel}.meta`, `fileFormatVersion: 2\nguid: ${guid(n)}\n${extra}`);
const yaml = (ref) => `%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!114 &11400000\nMonoBehaviour:\n  m_Name: x\n  m_Script: {fileID: 11500000, guid: ${ref}, type: 3}\n`;

/** A clean project: folder metas, a script, an asmdef, a prefab and a scene that reference them, a local package. */
function project(name, sub = '') {
  const root = path.join(TMP, name);
  const dir = path.join(root, sub);
  for (const [i, f] of ['Assets/Game', 'Assets/Scenes'].entries()) { fs.mkdirSync(path.join(dir, f), { recursive: true }); meta(dir, f, 1 + i, 'folderAsset: yes\n'); }
  write(dir, 'Assets/Game/Driver.cs', 'class Driver {}\n');
  meta(dir, 'Assets/Game/Driver.cs', 3);
  write(dir, 'Assets/Game/Game.asmdef', JSON.stringify({ name: 'Game', references: [`GUID:${guid(90)}`] }));
  meta(dir, 'Assets/Game/Game.asmdef', 4);
  write(dir, 'Packages/local/Runtime/Lib.asmdef', JSON.stringify({ name: 'Lib' }));
  meta(dir, 'Packages/local/Runtime/Lib.asmdef', 90);
  write(dir, 'Assets/Game/Thing.prefab', yaml(guid(3)));
  meta(dir, 'Assets/Game/Thing.prefab', 5);
  write(dir, 'Assets/Scenes/Main.unity', `${yaml(guid(5))}  other: {fileID: 1, guid: 0000000000000000f000000000000000, type: 0}\n  more: {fileID: 1, guid: 0000000000000000e000000000000000, type: 0}\n`);
  meta(dir, 'Assets/Scenes/Main.unity', 6);
  return { root, dir };
}
const SCENE = 'Assets/Scenes/Main.unity';
const lint = (root, files) => { indexed.add(root); return lintUnityFiles(root, files); };
const has = (r, re) => ({ ok: !r.ok && r.problems.some((p) => re.test(p)), detail: JSON.stringify(r) });

check('UL-01 a clean tree passes, whole and by changed files', () => {
  const { root } = project('clean');
  const a = lint(root);
  const b = lint(root, [SCENE, 'Assets/Game/', 'Packages/local/Runtime/Lib.asmdef']);
  return { ok: a.ok && b.ok, detail: JSON.stringify([a, b]) };
});
check('UL-02 a broken guid reference fails (scene and asmdef)', () => {
  const { root } = project('broken');
  write(root, SCENE, yaml(guid(77)));
  write(root, 'Assets/Game/Game.asmdef', JSON.stringify({ name: 'Game', references: [`GUID:${guid(78)}`] }));
  const r = lint(root, [SCENE, 'Assets/Game/Game.asmdef']);
  return { ok: has(r, new RegExp(guid(77))).ok && has(r, new RegExp(guid(78))).ok, detail: JSON.stringify(r) };
});
check('UL-03 an asset without .meta fails, so does a .meta without its asset', () => {
  const { root } = project('meta');
  write(root, 'Assets/Game/New.cs', 'class New {}\n');
  const a = has(lint(root, ['Assets/Game/New.cs']), /New\.cs: has no \.meta/);
  fs.rmSync(path.join(root, 'Assets/Game/Driver.cs'));
  const b = has(lint(root, ['Assets/Game/Driver.cs']), /Driver\.cs\.meta: its asset is gone/);
  return { ok: a.ok && b.ok, detail: a.detail + b.detail };
});
check('UL-04 a deleted .meta and a folder without .meta fail', () => {
  const { root } = project('meta2');
  fs.rmSync(path.join(root, 'Assets/Scenes/Main.unity.meta'));
  const a = has(lint(root, ['Assets/Scenes/Main.unity.meta']), /Main\.unity: has no \.meta/);
  write(root, 'Assets/Art/a.txt', 'x');
  meta(root, 'Assets/Art/a.txt', 40);
  const b = has(lint(root, ['Assets/Art/']), /Assets\/Art: has no \.meta/);
  return { ok: a.ok && b.ok, detail: a.detail + b.detail };
});
check('UL-05 a duplicate guid and a malformed guid fail', () => {
  const { root } = project('dup');
  write(root, 'Assets/Game/Copy.cs', 'class Copy {}\n');
  meta(root, 'Assets/Game/Copy.cs', 3);
  write(root, 'Assets/Game/Bad.cs', 'class Bad {}\n');
  write(root, 'Assets/Game/Bad.cs.meta', 'fileFormatVersion: 2\nguid: nope\n');
  const r = lint(root, ['Assets/Game/Copy.cs.meta', 'Assets/Game/Bad.cs.meta']);
  return { ok: has(r, /duplicate guid/).ok && has(r, /not 32 hex/).ok, detail: JSON.stringify(r) };
});
check('UL-06 conflict markers (CRLF too), tabs and a missing header fail', () => {
  const { root } = project('text');
  write(root, SCENE, yaml(guid(5)).replace('  m_Name: x', '<<<<<<< HEAD\r\n  m_Name: x').replace(/\n/g, '\r\n'));
  const a = has(lint(root, [SCENE]), /merge conflict marker/);
  write(root, SCENE, yaml(guid(5)).replace('  m_Name', '\tm_Name'));
  const b = has(lint(root, [SCENE]), /tab indentation/);
  write(root, SCENE, 'MonoBehaviour:\n');
  const c = has(lint(root, [SCENE]), /%YAML header/);
  return { ok: a.ok && b.ok && c.ok, detail: a.detail + b.detail + c.detail };
});
check('UL-07 an asmdef that is not JSON, or repeats a name, fails', () => {
  const { root } = project('asm');
  write(root, 'Assets/Game/Game.asmdef', '{ nope');
  const a = has(lint(root, ['Assets/Game/Game.asmdef']), /not valid JSON/);
  write(root, 'Assets/Game/Game.asmdef', '{"name":"Lib"}');
  const b = has(lint(root, ['Assets/Game/Game.asmdef']), /"Lib" is also used by/);
  return { ok: a.ok && b.ok, detail: a.detail + b.detail };
});
check('UL-08 old breakage in an unchanged file blocks nobody; the whole-project lint still finds it', () => {
  const { root } = project('old');
  write(root, 'Assets/Game/Thing.prefab', yaml(guid(70)));
  const a = lint(root, [SCENE]);
  const b = lint(root);
  return { ok: a.ok && !b.ok, detail: JSON.stringify([a, b]) };
});
check('UL-09 package guids come from Library/PackageCache; without it a package script is unverified, a prefab ref is not', () => {
  const { root } = project('pkg');
  write(root, 'Packages/manifest.json', JSON.stringify({ dependencies: { 'com.unity.ugui': '2.0.0' } }));
  write(root, SCENE, yaml(guid(60)));
  const unread = lint(root, [SCENE]);
  write(root, SCENE, `${yaml(guid(5))}  m_SourcePrefab: {fileID: 1, guid: ${guid(61)}, type: 3}\n`);
  const prefab = lint(root, [SCENE]);
  write(root, SCENE, yaml(guid(60)));
  meta(path.join(root, 'Library/PackageCache/com.unity.ugui@1'), 'Runtime/Image.cs', 60);
  const cached = lint(root, [SCENE]);
  write(root, SCENE, yaml(guid(62)));
  const wrong = lint(root, [SCENE]);
  return { ok: unread.ok && !prefab.ok && cached.ok && !wrong.ok, detail: JSON.stringify([unread, prefab, cached, wrong]) };
});
check('UL-10 the shipped template passes (never imported: missing .meta is not judged)', () => {
  const dir = path.join(TMP, 'template');
  fs.cpSync(path.join(REPO, 'engine', '_unity'), dir, { recursive: true });
  // Committed, as a game's copy of the template is: no package cache here, so package guids are read from git.
  git(dir, 'init', '-q');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-qm', 'template');
  const r = lint(dir);
  return { ok: r.ok, detail: JSON.stringify(r) };
});
check('UL-10b without a package cache, a guid whose .meta was deleted since the commit is still broken', () => {
  const { root } = project('gone');
  write(root, 'Packages/manifest.json', JSON.stringify({ dependencies: { 'com.unity.ugui': '2.0.0' } }));
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  fs.rmSync(path.join(root, 'Assets/Game/Thing.prefab'));
  fs.rmSync(path.join(root, 'Assets/Game/Thing.prefab.meta'));
  write(root, SCENE, `${yaml(guid(3))}  m_SourcePrefab: {fileID: 1, guid: ${guid(5)}, type: 3}\n`);
  return has(lint(root, [SCENE]), new RegExp(guid(5)));
});
check('UL-11 a crash is a problem line, never a throw', () => {
  const { root } = project('crash');
  const r = lintUnityFiles(root, [null]);
  return has(r, /unity-yaml-lint crashed/);
});

function hook(dir) {
  return spawnSync(process.execPath, [path.join(dir, '.claude', 'hooks', 'stop-gate.mjs')], {
    cwd: dir, input: '{}', encoding: 'utf8', windowsHide: true, timeout: 20000,
    env: { ...CLEAN, CLAUDE_PROJECT_DIR: dir, STUDIO_LOCK_OWNER: 'builder-1' },
  });
}
check('UL-12 the real stop hook blocks on a broken guid and lets a sound change stop', () => {
  const { root } = project('hook', 'engine/demo');
  fs.mkdirSync(path.join(root, '.claude', 'hooks'), { recursive: true });
  fs.mkdirSync(path.join(root, 'harness'), { recursive: true });
  fs.copyFileSync(path.join(REPO, '.claude', 'hooks', 'stop-gate.mjs'), path.join(root, '.claude', 'hooks', 'stop-gate.mjs'));
  for (const n of fs.readdirSync(path.join(REPO, 'harness')).filter((x) => x.endsWith('.mjs') || x === 'engines')) {
    fs.cpSync(path.join(REPO, 'harness', n), path.join(root, 'harness', n), { recursive: true });
  }
  write(root, 'studio/gates.json', JSON.stringify({ gates: [{ id: 'ok', command: 'node -v', lite: true }] }));
  write(root, 'scripts/run-gates.mjs', 'process.exit(0);\n');
  write(root, '.gitignore', '.studio/\n');
  git(root, 'init', '-q');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  const file = `engine/demo/${SCENE}`;
  write(root, file, `${yaml(guid(5))}  m_Extra: 1\n`);
  const good = hook(root);
  write(root, file, yaml(guid(88)));
  const bad = hook(root);
  let out = null;
  try { out = JSON.parse(bad.stdout.trim().split('\n').pop()); } catch (e) { out = { reason: e.message }; }
  return { ok: good.status === 0 && good.stdout.trim() === '' && out.decision === 'block' && out.reason.includes(guid(88)) && out.reason.includes(file),
    detail: JSON.stringify({ good: [good.status, good.stdout, good.stderr], bad: [bad.status, bad.stdout, bad.stderr] }) };
});

check('UL-13 the gate lint reads a branch as merged onto its target, without checking it out', () => {
  const { root } = project('gate', 'unity');
  const dir = path.join(root, 'unity');
  git(root, 'init', '-q', '-b', 'main');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'base');
  git(root, 'checkout', '-qb', 'good');
  write(dir, SCENE, `${yaml(guid(5))}  m_Extra: 1\n`);
  git(root, 'commit', '-qam', 'good');
  git(root, 'checkout', '-qb', 'bad', 'main');
  write(dir, SCENE, yaml(guid(66)));
  write(dir, 'Assets/Game/NoMeta.cs', 'class NoMeta {}\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'bad');
  git(root, 'checkout', '-q', 'main');
  // Added on the target after the branch point: a branch that does not have it must still pass.
  write(dir, 'Assets/Game/Late.cs', 'class Late {}\n');
  meta(dir, 'Assets/Game/Late.cs', 30);
  git(root, 'add', '-A');
  git(root, 'commit', '-qm', 'late');
  const good = unityPreLint(dir, { branches: ['good'], target: 'main' });
  const bad = unityPreLint(dir, { branches: ['bad'], target: 'main' });
  const unknown = unityPreLint(dir, { branches: ['nope'], target: 'main' });
  return { ok: good.ok && has(bad, new RegExp(guid(66))).ok && has(bad, /NoMeta\.cs: has no \.meta/).ok && !unknown.ok, detail: JSON.stringify([good, bad, unknown]) };
});

check('UL-14 300 files lint in under 200 ms on a warm index', () => {
  const { root } = project('speed');
  const files = [];
  for (let i = 0; i < 300; i += 1) {
    const rel = `Assets/Game/P${i}.prefab`;
    write(root, rel, yaml(guid(3)) + '  m_Pad: 1\n'.repeat(200));
    meta(root, rel, 1000 + i);
    files.push(rel);
  }
  const cold = lint(root, files);
  const warm = lint(root, files);
  return { ok: cold.ok && warm.ok && warm.ms < 200, note: `cold ${cold.ms} ms, warm ${warm.ms} ms`, detail: JSON.stringify([cold.problems, warm.problems]) };
});

check('UL-15 the indexes go to the state folder, one file per project: the linted project gets no new file', () => {
  const make = (name) => {
    const { root } = project(name);
    write(root, 'Packages/manifest.json', JSON.stringify({ dependencies: { 'com.unity.ugui': '2.0.0' } }));
    write(root, SCENE, yaml(guid(60)));
    meta(path.join(root, 'Library/PackageCache/com.unity.ugui@1'), 'Runtime/Image.cs', 60);
    return root;
  };
  const list = (root) => fs.readdirSync(root, { recursive: true }).sort().join('\n');
  const roots = [make('clean-a'), make('clean-b')];
  const same = roots.map((root) => {
    const before = list(root);
    git(root, 'init', '-q');
    git(root, 'add', '-A');
    git(root, 'commit', '-qm', 'base');
    const base = String(spawnSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true }).stdout).trim();
    git(root, 'checkout', '-qb', 'lane');
    fs.appendFileSync(path.join(root, SCENE), '  m_More: 1\n');
    git(root, 'commit', '-qam', 'scene');
    git(root, 'checkout', '-q', base);
    const gate = unityPreLint(root, { branches: ['lane'], target: base });
    const whole = lint(root);
    fs.rmSync(path.join(root, '.git'), { recursive: true, force: true });
    return gate.ok && whole.ok && list(root) === before;
  });
  const files = roots.flatMap((r) => ['metas', 'packages'].map((k) => indexFile(r, k)));
  return { ok: same.every(Boolean) && new Set(files).size === 4 && files.every((f) => fs.existsSync(f)), detail: JSON.stringify({ same, files }) };
});

for (const dir of [...indexed, ...fs.readdirSync(TMP).map((n) => path.join(TMP, n))]) {
  for (const kind of ['metas', 'packages']) for (const d of [dir, path.join(dir, 'game')]) fs.rmSync(indexFile(d, kind), { force: true });
}
fs.rmSync(TMP, { recursive: true, force: true });
const passed = results.filter(Boolean).length;
console.log(`IDEA-04 verify summary: ${passed}/${results.length} PASS`);
process.exit(passed === results.length ? 0 : 1);
