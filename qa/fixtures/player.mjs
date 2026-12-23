/** qa/fixtures/player.mjs — a stand-in for a built game: draws the tour, answers the bridge's mailbox, quits. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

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
  const r = spawnSync(csc, ['/nologo', '/r:System.Core.dll', `/out:${exe}`, path.join(dir, 'launcher.cs')], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) throw new Error(`the stand-in player was not compiled: ${r.error?.message || r.stdout}`);
  return exe;
}
