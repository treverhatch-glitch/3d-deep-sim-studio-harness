#!/usr/bin/env node
/**
 * qa/verify-ci-windows-paths.mjs — what a Windows machine does to paths and text files, asked on any system: one folder
 * under two spellings (a short 8.3 name against git's long one, stood in for by a link), and a checkout with \r\n line
 * ends (core.autocrlf=true). The path questions take the platform and the real-path call as arguments.
 * A real 8.3 name and a real Windows git are only met when this runs on Windows. Run: node qa/verify-ci-windows-paths.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-ciwin-'));
for (const k of Object.keys(process.env)) if (/^(STUDIO_|AGENT_)/.test(k)) delete process.env[k];
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const J = JSON.stringify;
let pass = 0; let total = 0;
async function check(id, what, fn) {
  total += 1;
  let ok = false; let detail = '';
  try { [ok, detail] = await fn(); } catch (e) { detail = `THREW ${e?.stack || e}`; }
  if (ok) pass += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof detail === 'string' ? detail : J(detail)).slice(0, 1500)}`);
}
const git = (cwd, ...a) => {
  const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@x.invalid', ...a], { cwd, encoding: 'utf8', windowsHide: true });
  return { ...r, out: String(r.stdout || '').trim() };
};
const put = (f, text = 'x\n') => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const read = (f) => fs.readFileSync(f, 'utf8');

// ---- 1. the questions themselves, asked for Windows ----
const { insidePath, realPathOf, samePath } = await imp('harness/path-same.mjs');
const LONG = 'C:\\Users\\runneradmin';
/** Windows' real path of the folders that exist, whatever the spelling; anything else is not there. */
const realpath = (p) => {
  const long = p.replace(/^c:\\users\\(runner~1|runneradmin)/i, () => LONG);
  if (/^C:\\$|^C:\\Users$/i.test(p) || [LONG, `${LONG}\\t`, `${LONG}\\t\\.lanes`].some((d) => d.toLowerCase() === long.toLowerCase())) return long;
  throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
};
const win = { platform: 'win32', realpath };
await check('WIN-1', 'a short name, a long name, either slash and either case are one path, there or not; a neighbour is not', () => {
  const same = [['C:/Users/RUNNER~1/t', 'c:\\users\\runneradmin\\t'], ['C:\\Users\\RUNNER~1\\t\\', 'C:/Users/runneradmin/t'],
    ['C:/Users/RUNNER~1/t/gone/x', 'C:/Users/runneradmin/t/gone/X']].map(([a, b]) => samePath(a, b, win));
  const not = [['C:/Users/RUNNER~1/t', 'C:/Users/runneradmin/t2'], ['', ''], [null, 'C:/Users']].map(([a, b]) => samePath(a, b, win));
  return [same.every(Boolean) && !not.some(Boolean), { same, not }];
});
await check('WIN-2', 'git\'s long name of a lane is inside the short-named .lanes; a folder that only starts alike, or on another drive, is not', () => {
  const lanes = 'C:\\Users\\RUNNER~1\\t\\.lanes';
  const yes = ['C:/Users/runneradmin/t/.lanes/engine/T-9', 'c:/users/RUNNERADMIN/t/.lanes', 'C:/Users/runneradmin/t/.lanes/..odd'].map((p) => insidePath(p, lanes, win));
  const no = ['C:/Users/runneradmin/t/.lanes-old/x', 'C:/Users/runneradmin/t', 'D:/t/.lanes/x', ''].map((p) => insidePath(p, lanes, win));
  const byText = path.win32.relative(lanes, 'C:/Users/runneradmin/t/.lanes/engine/T-9').startsWith('..');
  return [yes.every(Boolean) && !no.some(Boolean) && byText, { yes, no, byText }];
});
await check('WIN-3', 'where no real path can be had the plain path stands; case counts on other systems', () => {
  const none = { platform: 'win32', realpath: () => { throw new Error('EPERM'); } };
  const posix = { platform: 'linux', realpath: (p) => p };
  return [realPathOf('C:/a/b', none) === 'C:\\a\\b' && samePath('C:/A/b', 'c:\\a\\B', none) && !samePath('/a/B', '/a/b', posix) && insidePath('/a/b', '/a', posix), ''];
});

// ---- 2. the janitor, its studio under two spellings ----
/** A studio and engine reached through a link: git answers with the other spelling, as Windows git does for a short name. */
function twoNames(name) {
  const real = path.join(TMP, `${name}-long`); const root = path.join(TMP, `${name}~1`, 'studio-root'); const repo = path.join(TMP, `${name}~1`, 'engine');
  fs.mkdirSync(real); fs.symlinkSync(real, path.join(TMP, `${name}~1`), 'junction');
  put(path.join(root, 'studio', 'game.json'), J({ engines: { unity: { cwd: repo, target: 'main' } }, disk: { minFreeGb: 0, hardFloorGb: 0 } }));
  put(path.join(root, 'studio', 'DONE.md'), '- [x] **T-1** done\n');
  put(path.join(root, 'studio', 'NEXT.md'), '- [ ] **T-2** open\n');
  put(path.join(repo, 'a.txt')); put(path.join(repo, '.gitignore'), 'Library/\n');
  git(repo, 'init', '-q', '-b', 'main'); git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  const lane = (task) => { const d = path.join(root, '.lanes', 'engine', task); git(repo, 'worktree', 'add', '-q', '-b', `unity/${task.toLowerCase()}`, d, 'main'); return d; };
  return { root, repo, lane, lanes: ['T-1', 'T-2'].map(lane) };
}
await check('JAN-1', 'a full janitor run keeps the clean lane copies of a done and an open task, and still removes a stray copy outside .lanes/', async () => {
  const { runJanitor } = await imp('harness/janitor.mjs');
  const s = twoNames('jan');
  const stray = path.join(s.root, '..', 'stray');
  git(s.repo, 'worktree', 'add', '-q', '--detach', stray, 'main');
  const tmp = path.join(TMP, 'no-temps'); fs.mkdirSync(tmp);
  const listed = git(s.repo, 'worktree', 'list', '--porcelain').out;
  const env = { STUDIO_JANITOR_TMPDIR: tmp };
  const r = await runJanitor({ root: s.root, yes: true, by: 't', env });
  return [listed.includes('jan-long') && s.lanes.every((d) => fs.existsSync(d)) && !fs.existsSync(stray), { there: s.lanes.map((d) => fs.existsSync(d)), stray: fs.existsSync(stray), text: r.text }];
});
await check('JAN-2', 'the big cache of a lane copy is not named as one outside .lanes/; the one of a side copy is, once', async () => {
  const { reconcileCopies } = await imp('harness/janitor-copies.mjs');
  const s = twoNames('lib');
  const side = path.join(s.root, '..', 'side');
  git(s.repo, 'worktree', 'add', '-q', '-b', 'side', side, 'main');
  for (const d of [s.lanes[1], side]) {
    put(path.join(d, 'a.txt'), 'open work\n');
    put(path.join(d, 'Library', 'cache.bin')); fs.truncateSync(path.join(d, 'Library', 'cache.bin'), 1.5 * 1024 ** 3); // sparse
  }
  const r = reconcileCopies({ root: s.root, dryRun: true, emit: () => {} });
  return [r.outsideLibraries.length === 1 && samePath(r.outsideLibraries[0].path, path.join(side, 'Library')), r.outsideLibraries];
});
await check('JAN-3', 'a copy registered under one spelling is taken off the register under the other, its folder gone', async () => {
  const { readCopiesManifest, registerCopy, unregisterCopy } = await imp('harness/janitor-copies.mjs');
  const s = twoNames('reg');
  registerCopy(s.root, { path: s.lanes[0] });
  const long = fs.realpathSync.native(s.lanes[0]);
  git(s.repo, 'worktree', 'remove', s.lanes[0]);
  const off = unregisterCopy(s.root, long);
  return [!fs.existsSync(long) && off && !readCopiesManifest(s.root).copies.length, { off, left: readCopiesManifest(s.root) }];
});

// ---- 3. an upgrade in a checkout with \r\n line ends ----
const L = await imp('harness/upgrade-local-edits.mjs');
const FILES = ['copy.mjs', 'a b/copy [1].mjs', 'a b/edit.mjs'];
/** A repo with core.autocrlf=true: main at v1, release at v2 then v3; files are written as a Windows editor does. */
function crlfRepo(name) {
  const dir = path.join(TMP, name); fs.mkdirSync(dir);
  git(dir, 'init', '-q', '-b', 'main'); git(dir, 'config', 'core.autocrlf', 'true');
  const save = (v, files = FILES) => { for (const f of files) put(path.join(dir, f), `${path.basename(f)} ${v}\r\nend\r\n`); };
  const commit = (v) => { git(dir, 'add', '-A'); git(dir, 'commit', '-qm', v); return git(dir, 'rev-parse', 'HEAD').out; };
  save('v1'); commit('v1'); git(dir, 'checkout', '-q', '-b', 'release'); save('v2'); commit('v2'); save('v3'); const sha = commit('v3');
  git(dir, 'checkout', '-q', 'main');
  return { dir, save, commit, sha };
}
await check('EOL-1', 'an uncommitted copy of the update\'s own version with \\r\\n line ends steps aside, in a folder and file name with spaces and brackets too; the edit beside it is named', () => {
  const { dir, save, sha } = crlfRepo('upgrade');
  save('v3', FILES.slice(0, 2)); save('mine', FILES.slice(2));
  const lines = [];
  const stop = L.localEditsGate({ root: dir, sha, lines });
  git(dir, 'checkout', '--', ':(literal)a b/edit.mjs');
  const go = L.localEditsGate({ root: dir, sha, lines });
  const m = git(dir, 'merge', '-q', '--no-edit', 'release');
  return [/^1 local edit\(s\).*: a b\/edit\.mjs\./.test(stop.stop) && !go.stop && m.status === 0 && read(path.join(dir, FILES[1])) === 'copy [1].mjs v3\r\nend\r\n', { stop, go, m: m.stderr, lines }];
});
await check('EOL-2', 'in a conflict a forward copy with \\r\\n line ends is known by its content; it and a side the studio never changed take the update\'s, written with the checkout\'s line ends', () => {
  const { dir, save, commit, sha } = crlfRepo('conflict');
  save('v2', FILES.slice(0, 1)); save('mine', FILES.slice(2)); commit('by hand');
  const m = git(dir, 'merge', '--no-commit', 'release');
  const blob = (rev) => git(dir, 'rev-parse', `${rev}:${FILES[1]}`).out;
  const rows = [blob('HEAD'), blob('HEAD'), blob(sha)].map((b, i) => `100644 ${b} ${i + 1}\t${FILES[1]}\n`).join('');
  spawnSync('git', ['update-index', '--index-info'], { cwd: dir, windowsHide: true, input: `0 ${'0'.repeat(40)}\t${FILES[1]}\n${rows}` });
  const r = L.resolveKnownBlobs({ root: dir, sha, files: FILES });
  return [m.status !== 0 && r.resolved.join() === FILES.slice(0, 2).join() && r.left.join() === FILES[2] && /^\[upgrade\] copy\.mjs: .*already an upstream version/m.test(r.lines.join('\n'))
    && FILES.slice(0, 2).every((f) => read(path.join(dir, f)) === `${path.basename(f)} v3\r\nend\r\n`), r];
});

// ---- 4. the project rules on a checkout with \r\n line ends ----
await check('EOL-3', 'the look-dev and 2D rules find the same in the template with \\n and with \\r\\n line ends, broken settings among it', async () => {
  const { lookDevRules } = await imp('harness/pipelines/unity-validation/adapters/unity-lookdev.mjs');
  const { dimensionRules } = await imp('harness/pipelines/unity-validation/adapters/unity-2d.mjs');
  const tpl = path.join(REPO, 'engine', '_unity');
  const day = 'Assets/Game/LookDev/Resources/StudioLookDev/Day.asset';
  const isText = (f) => /\.(asset|unity|prefab|meta|mat|json|cs|shader)$/.test(f);
  const found = ['\n', '\r\n'].map((eol, i) => {
    const dir = path.join(TMP, `project-${i}`);
    for (const d of ['Assets', 'Packages', 'ProjectSettings']) fs.cpSync(path.join(tpl, d), path.join(dir, d), { recursive: true });
    const look = path.join(dir, day);
    const bloom = read(look).replace(/(\n {2}intensity:\s+m_OverrideState: 1\s+m_Value: )[^\r\n]*/, '$12');
    put(look, bloom);
    for (const f of fs.readdirSync(dir, { recursive: true }).map((x) => path.join(dir, x)).filter((x) => isText(x) && fs.statSync(x).isFile())) put(f, read(f).replace(/\r?\n/g, eol));
    return [lookDevRules(dir, {}), ...['2d', '2.5d'].map((dimension) => dimensionRules(dir, { dimension }))];
  });
  return [J(found[0]) === J(found[1]) && /Day\.asset: it overrides .*bloomIntensity 2,/.test(found[1][0].problems.join()) && found[1][1].length > 0 && found[1][2].length > 0, found];
});

fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
console.log(`CI-WINDOWS-PATHS verify summary: ${pass}/${total} PASS`);
process.exitCode = pass === total ? 0 : 1;
