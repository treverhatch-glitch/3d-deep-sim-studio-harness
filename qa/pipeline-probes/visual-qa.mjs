/**
 * qa/pipeline-probes/visual-qa.mjs — R9 of the visual row: a real engine train (harness/unity-train.mjs runUnityTrain)
 * lands a changed material in a temp studio whose game.json sets no visual key and no afterLand step; its detached child
 * runs the visual pipeline. Bad: no build of the landing: record fail, an alert, and the train has landed all the same.
 * Good: a build whose player draws the tour, answers the mailbox and quits: record pass, all from the real child.
 * The player is a stand-in script behind a real executable; landStudio and putPlayer are also qa/verify-pipe-visual.mjs's.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { mediaStudio } from './asset.mjs';

const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
/** The train's own waits and machine rules, which this is not about, and the memory probe's stand-in: any machine will do. */
const TRAIN_ENV = { STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }),
  STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_TRAIN_DETACH: 'off',
  STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_VERIFY_DETACH: 'off' };
const fwd = (p) => p.replaceAll('\\', '/');

/**
 * The stand-in player. how.json beside it: frames (good, magenta, toned, black, frozen), log (lines added to its log),
 * exit (its exit code), and for the mailbox: stall (the clock stands still), mute (no answer), hang (it never quits).
 */
const PLAYER = (root) => `import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng } from ${JSON.stringify(pathToFileURL(path.join(root, 'harness', 'png.mjs')).href)};
const how = JSON.parse(fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'how.json'), 'utf8'));
const arg = (k) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : ''; };
fs.appendFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'starts.jsonl'), JSON.stringify(process.argv.slice(2)) + '\\n');
fs.writeFileSync(arg('-logFile'), ['player started', ...(how.log || [])].join('\\n') + '\\n');
const [W, H] = [320, 180];
function picture(k) {
  const rgba = new Uint8Array(W * H * 4);
  const f = how.frames || 'good';
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const s = f === 'frozen' ? 0 : k * 23;
    let c = [(x + s) % 200 + 20, (y * 2 + s) % 180 + 30, ((x >> 4) + (y >> 4)) % 2 ? 190 : 60];
    if (f === 'magenta' && k === 1 && x < 40 && y < 40) c = [255, 0, 255];
    if (f === 'toned' && k === 1 && x < 40 && y < 40) c = [228, 52, 226];
    if (f === 'black' && k === 1) c = [0, 0, 0];
    rgba.set([...c, 255], (y * W + x) * 4);
  }
  return encodePng({ width: W, height: H, rgba });
}
const out = arg('-sliceShotTour');
if (out) {
  fs.mkdirSync(out, { recursive: true });
  const shots = JSON.parse(fs.readFileSync(arg('-studioShotList'), 'utf8')).presets.map((s, k) => {
    fs.writeFileSync(path.join(out, s.preset + '.png'), picture(k));
    return { preset: s.preset, file: s.preset + '.png', ok: true, w: W, h: H, timeScale: 1, framesAdvanced: 4, p95FrameMs: 8, drawCalls: 90, textureVramMB: 100 };
  });
  fs.writeFileSync(path.join(out, 'shots.json'), JSON.stringify({ rendered: true, timeScale: 1, shots }));
}
const box = arg('-studioBridge');
if (box) {
  let tick = 10;
  const buttons = how.buttons || [{ name: 'Play', rect: [500, 300, 200, 60] }, { name: 'Quit', rect: [500, 400, 200, 60] }];
  fs.mkdirSync(path.join(box, 'out'), { recursive: true });
  for (const f of how.mute ? [] : fs.readdirSync(path.join(box, 'in')).sort()) {
    const q = JSON.parse(fs.readFileSync(path.join(box, 'in', f), 'utf8'));
    if (q.cmd === 'wait' && !how.stall) tick += 50;
    const a = { ping: { tick }, ui: { screen: { w: 1280, h: 720 }, buttons, labels: [] }, wait: { tick }, key: { tick },
      perf: how.perf || (q.op === 'stop' ? { windows: Array.from({ length: 4 }, () => ({ frames: 60, frameMs: { p95: 8 }, gcAllocKbPerFrame: 2,
        memory: { textureMb: 100 }, draw: { calls: 90, setPass: 20 } })) } : {}) }[q.cmd] || {};
    const no = q.cmd === 'wait' && how.stall ? { ok: false, error: 'the clock did not move for 5 s' }
      : q.cmd === 'press' && !buttons.some((b) => b.name === q.name) ? { ok: false, error: 'no button ' + q.name + ' on the screen' } : null;
    fs.writeFileSync(path.join(box, 'out', f), JSON.stringify(no || { ok: true, ...a }));
  }
}
if (how.hang) setTimeout(() => {}, 60000); else process.exitCode = how.exit || 0;
`;

/** Windows needs a real .exe: the .NET Framework's own compiler (part of Windows) makes one that starts node. */
const LAUNCHER = (script) => `using System; using System.Diagnostics; using System.Linq;
static class P { static int Main(string[] a) {
  var s = new ProcessStartInfo(@"${process.execPath}", string.Join(" ", new[] { @"${script}" }.Concat(a).Select(x => "\\"" + x + "\\"")));
  s.UseShellExecute = false; s.CreateNoWindow = true;
  using (var p = Process.Start(s)) { p.WaitForExit(); return p.ExitCode; } } }
`;

/** Makes dir a build whose player behaves as `how` says; returns the player's path. */
export function putPlayer(root, dir, how = {}, info = null) {
  fs.mkdirSync(dir, { recursive: true });
  const script = path.join(dir, 'player.mjs');
  fs.writeFileSync(script, PLAYER(root));
  fs.writeFileSync(path.join(dir, 'how.json'), JSON.stringify(how));
  if (info) fs.writeFileSync(path.join(dir, 'studio-build.json'), JSON.stringify(info));
  if (process.platform !== 'win32') {
    const exe = path.join(dir, 'Game.x86_64');
    fs.writeFileSync(exe, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 });
    return exe;
  }
  const exe = path.join(dir, 'Game.exe');
  fs.writeFileSync(path.join(dir, 'launcher.cs'), LAUNCHER(script));
  const csc = path.join(process.env.SystemRoot || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
  const r = spawnSync(csc, ['/nologo', '/r:System.Core.dll', `/out:${exe}`, path.join(dir, 'launcher.cs')], { encoding: 'utf8', windowsHide: true });
  if (r.status !== 0) throw new Error(`the stand-in player was not compiled: ${r.error?.message || r.stdout}`);
  return exe;
}

const LAND = `import { spawnSync } from 'node:child_process';
const [gate, lane] = process.argv.slice(2);
const r = spawnSync('git', ['merge', '--no-ff', '-m', 'land', 'refs/heads/' + lane], { cwd: gate, encoding: 'utf8', windowsHide: true });
console.log(r.status === 0 ? 'landed ' + lane : 'conflict');
process.exit(r.status === 0 ? 0 : 1);
`;
const DRIVER = `import { runUnityTrain } from './harness/unity-train.mjs';
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: {} });
console.log('TRAIN ' + JSON.stringify({ ok: r.ok, landed: r.landed, id: r.id }));
`;
const META = 'fileFormatVersion: 2\nguid: ';
const PROJECT = {
  'ProjectSettings/ProjectVersion.txt': 'm_EditorVersion: 6000.6.7f1\n',
  'Assets/Game/Tour.cs': '// reads -sliceShotTour and -studioBridge\n',
  'Assets/Game/Tour.cs.meta': `${META}11111111111111111111111111111111\n`,
  'Assets/Game.meta': `${META}33333333333333333333333333333333\nfolderAsset: yes\n`,
  'Assets/Look.meta': `${META}44444444444444444444444444444444\nfolderAsset: yes\n`,
  'Assets/Look/readme.txt': 'art\n',
  'Assets/Look/readme.txt.meta': `${META}55555555555555555555555555555555\n`,
};
/** The lane's change: a material, which can change the picture. */
export const MATERIAL = { 'Assets/Look/hull.mat': '%YAML 1.1\n%TAG !u! tag:unity3d.com,2011:\n--- !u!21 &2100000\nMaterial:\n  m_Name: hull\n',
  'Assets/Look/hull.mat.meta': `${META}22222222222222222222222222222222\n` };

/**
 * A temp studio and an engine repo with one queued lane that adds `files`:
 * { s (mediaStudio), repo, builds, base, head, env, git, events, record(id), end }.
 */
export function landStudio(root, { files = MATERIAL, game = {}, engine = {} } = {}) {
  const s = mediaStudio(root);
  const [repo, gate, builds] = ['repo', 'gate', 'builds'].map((n) => `${s.dir}-${n}`);
  const events = path.join(s.dir, '.studio', 'visual-events.jsonl');
  const env = { ...s.env, ...IDENT, ...TRAIN_ENV, AGENT_EVENTS_FILE: events, STUDIO_MAIN_ROOT: s.dir };
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8', windowsHide: true, env });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr || r.error?.message}`);
    return r.stdout.trim();
  };
  const put = (set) => {
    for (const [rel, text] of Object.entries(set)) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), text);
    }
    git('add', '-A');
    git('commit', '-qm', Object.keys(set)[0]);
    return git('rev-parse', 'HEAD');
  };
  fs.mkdirSync(repo, { recursive: true });
  git('init', '-q', '-b', 'port/main');
  const base = put(PROJECT);
  git('checkout', '-q', '-b', 'dev');
  git('worktree', 'add', '-q', gate, 'port/main');
  git('checkout', '-q', '-B', 'feat/a', 'port/main');
  const head = put(files);
  git('checkout', '-q', 'dev');
  s.write('land.mjs', LAND);
  s.write('drive-train.mjs', DRIVER);
  s.json('.studio/train/unity-queue.json', [{ task: 'T-901', agent: 'a', branch: 'feat/a', head, at: new Date().toISOString() }]);
  s.json('studio/game.json', { ...game, engines: { unity: { land: `node "${fwd(path.join(s.dir, 'land.mjs'))}" "${fwd(gate)}" {branch}`,
    target: 'port/main', cwd: fwd(repo), gateWorktree: fwd(gate), timeoutMin: 5, rules: false, builds: { dir: fwd(builds) }, ...engine } } });
  const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
  const end = () => { for (const d of [s.dir, repo, gate, builds]) fs.rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }); };
  return { s, repo, builds, base, head, env, git, end,
    record: (id) => read(path.join(s.dir, '.studio', 'records', 'visual-qa', `${id}.json`)),
    events: () => (fs.existsSync(events) ? fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []) };
}

export const until = async (fn, ms = 90000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => { setTimeout(r, 150); })) { const v = fn(); if (v) return v; }
  return fn();
};

/** One train: what it said, and the record and alert its detached child left. */
export async function landOne(l) {
  const r = l.s.node(['drive-train.mjs'], l.env);
  const line = r.text.split('\n').find((x) => x.startsWith('TRAIN '));
  const train = line ? JSON.parse(line.slice(6)) : null;
  const dir = path.join(l.s.dir, '.studio', 'records', 'visual-qa');
  const file = await until(() => (fs.existsSync(dir) ? fs.readdirSync(dir).find((n) => n.endsWith('.json')) : null), train?.landed?.length ? 90000 : 0);
  const record = file ? l.record(file.slice(0, -5)) : null;
  await until(() => !fs.existsSync(path.join(l.s.dir, '.studio', 'engine', 'unity-after-land', 'running.json')), 30000);
  return { train, record, verdict: record?.verdict || 'no record', alerts: l.events().filter((e) => e.meta?.kind === 'visual').map((e) => e.msg),
    text: train ? '' : r.text.slice(-1200) };
}

export async function probe({ root }) {
  const said = (x) => JSON.stringify({ verdict: x.verdict, train: x.train, failures: x.record?.failures, alerts: x.alerts, text: x.text }).slice(0, 1500);
  const [one, two] = [landStudio(root), landStudio(root)];
  try {
    const bad = await landOne(one);
    putPlayer(root, path.join(two.builds, 'gate-1'));
    const good = await landOne(two);
    const ran = (id) => good.record?.stages.find((s) => s.id === id)?.status === 'pass';
    return {
      bad: { ok: bad.train?.landed?.join() === 'T-901' && bad.verdict === 'fail' && /tour: no build/.test(bad.alerts.join()), detail: said(bad) },
      good: { ok: good.train?.landed?.join() === 'T-901' && good.verdict === 'pass' && ran('tour') && ran('smoke') && ran('rubric'), detail: said(good) },
    };
  } finally {
    one.end();
    two.end();
  }
}
