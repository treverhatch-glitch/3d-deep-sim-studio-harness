#!/usr/bin/env node
/**
 * qa/verify-v4-04-visual-rubric-smoke.mjs — the six-field rubric (harness/visual-rubric.mjs) on made-up frames and the
 * player smoke run (harness/engines/unity/smoke.mjs) on a stand-in player that is really started. The editor scripts under
 * engine/_unity/Assets/Editor/StudioSmoke*.cs are only read as text here: no Unity editor compiles them.
 *   node qa/verify-v4-04-visual-rubric-smoke.mjs [--root <checkout>]      exit 0 only when every check passes
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { putPlayer } from './pipeline-probes/visual-qa.mjs';

const at = process.argv.indexOf('--root');
const ROOT = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'v4-04-'));
process.env.AGENT_EVENTS_FILE = path.join(TMP, 'events.jsonl');
process.env.STUDIO_TEST_LIVE_MEM = JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 });
const imp = (rel) => import(pathToFileURL(path.join(ROOT, 'harness', rel)).href);
const J = (x) => JSON.stringify(x);
let n = 0;
let passed = 0;
async function check(id, what, fn) {
  n += 1;
  let ok = false;
  let detail = '';
  try { [ok, detail] = await fn(); } catch (err) { detail = err.stack; }
  if (ok) passed += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof detail === 'string' ? detail : J(detail)).slice(0, 1500)}`);
}

const [W, H] = [160, 90];
/** A frame from a colour per pixel, measured as the pipeline measures it. */
async function frame(preset, colour) {
  const { encodePng } = await imp('png.mjs');
  const { measureFrame } = await imp('visual-rubric.mjs');
  const rgba = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) rgba.set([...colour(x, y), 255], (y * W + x) * 4);
  return { preset, file: `${preset}.png`, framesAdvanced: 4, facts: measureFrame(encodePng({ width: W, height: H, rgba })) };
}
const look = (k) => (x, y) => [60 + ((x + k * 9) % 120), 90 + ((y * 2 + k * 13) % 100), ((x >> 3) + (y >> 3)) % 2 ? 150 : 70];
const night = (x, y) => [8 + (x % 12), 10 + (y % 14), ((x >> 3) + (y >> 3)) % 2 ? 40 : 14];
const spot = (base, c) => (x, y) => (x < 20 && y < 20 ? c : base(x, y));
const UI = { screen: { w: 1280, h: 720 }, buttons: [{ name: 'Play', rect: [500, 300, 200, 60] }, { name: 'Quit', rect: [500, 400, 200, 60] }] };

async function rubric() {
  const R = await imp('visual-rubric.mjs');
  const good = [await frame('hero-closeup-day', look(0)), await frame('hero-closeup-night', night), await frame('ui-hud-and-menus', look(2))];
  const swap = async (colour) => [good[0], await frame('hero-closeup-night', colour), good[2]];
  await check('RUB-1', 'stylized frames, a night one among them, pass with six fields in a well-formed report', () => {
    const r = R.gradeTour({ frames: good, ui: UI });
    return [r.ok && !R.reportProblems(r).length && Object.keys(r.fields).length === 6 && Object.values(r.fields).every((f) => f.score >= 3.5), r];
  });
  await check('RUB-2', 'an error-shader spot is a hard fail, also after tone mapping; the black frame and the frozen tour too', async () => {
    const seen = [];
    for (const c of [spot(look(1), [255, 0, 255]), spot(look(1), [228, 52, 226]), () => [0, 0, 0]]) {
      const r = R.gradeTour({ frames: await swap(c), ui: UI });
      seen.push([r.ok, r.hardFails.map((h) => `${h.preset} ${h.field} ${h.why}`).join(), r.fields.artifactAbsence.score]);
    }
    const still = await Promise.all(['a', 'b', 'ui-c'].map((p) => frame(p, look(0))));
    const frozen = R.gradeTour({ frames: still, ui: UI });
    return [seen.every(([ok, why, score]) => !ok && /^hero-closeup-night artifactAbsence/.test(why) && score === 0) && /magenta/.test(seen[0][1])
      && /tone-mapped/.test(seen[1][1]) && /black/.test(seen[2][1]) && !frozen.ok && /frozen/.test(frozen.hardFails[0].why), { seen, frozen: frozen.hardFails }];
  });
  await check('RUB-3', 'a purple look is no error shader, and one pixel of the pure error colour is', async () => {
    const purple = R.gradeTour({ frames: await swap(spot(look(1), [150, 60, 190])), ui: UI });
    const one = R.gradeTour({ frames: await swap((x, y) => (x === 5 && y === 5 ? [255, 0, 255] : look(1)(x, y))), ui: UI });
    return [purple.ok && !one.ok, { purple: purple.hardFails, one: one.hardFails }];
  });
  await check('RUB-4', 'flat, blown-out and empty 3D views score low; the same flat art passes those fields in a 2D game', async () => {
    const art = (x, y) => (x > 60 && x < 100 && y > 30 && y < 60 ? [200, 80, 40] : [70, 130, 160]);
    const frames = await swap(art);
    const [deep, flat] = ['3d', '2d'].map((dimension) => R.gradeTour({ frames, ui: UI, dimension }));
    const blown = R.gradeTour({ frames: await swap((x) => (x < 90 ? [255, 255, 255] : [40, 40, 40])), ui: UI });
    const empty = R.gradeTour({ frames: await swap((x, y) => (x < 8 && y < 60 ? look(1)(x, y) : [90, 140, 200])), ui: UI });
    const pal = 'paletteLightingFidelity';
    return [deep.fields[pal].score === 1 && !deep.ok && flat.fields[pal].score === 5 && blown.fields[pal].score === 0
      && empty.fields.framingCameraBounds.score < 3.5, { deep: deep.fields, flat: flat.fields, blown: blown.fields[pal], empty: empty.fields.framingCameraBounds }];
  });
  await check('RUB-5', 'the palette is compared with the locked style frames, a frame unlike them scores low', async () => {
    const style = [{ id: 'sheet', facts: good[0].facts }];
    const [same, other] = [good[0], await frame('x', () => [250, 240, 20])].map((f) => R.gradeTour({ frames: [f], style }).fields.paletteLightingFidelity);
    return [same.score === 5 && other.score < 3.5 && same.metrics.styleFrame === 'sheet', { same, other }];
  });
  await check('RUB-6', 'overlapping and off-screen buttons fail the UI field; with no list from the player it is not measured, never a pass', () => {
    const buttons = [...UI.buttons, { name: 'Buy', rect: [510, 310, 200, 60] }, { name: 'Map', rect: [1200, 10, 200, 60] }];
    const bad = R.gradeTour({ frames: good, ui: { ...UI, buttons } }).fields.uiHudLegibility;
    const none = R.gradeTour({ frames: good }).fields.uiHudLegibility;
    return [bad.ok === false && /Play and Buy overlap/.test(bad.why) && /Map leaves/.test(bad.why) && none.score === null && none.ok === null
      && /not measured/.test(none.why), { bad, none }];
  });
  await check('RUB-7', 'minScore comes from the setting; a malformed report is refused; no frames is not a pass', () => {
    const strict = R.gradeTour({ frames: good, ui: UI, rubric: { minScore: 5 } });
    const broken = { ...strict, fields: { ...strict.fields, uiHudLegibility: { score: 7, why: 'x' } } };
    let threw = '';
    try { R.writeReport(TMP, broken); } catch (err) { threw = err.message; }
    return [strict.minScore === 5 && /malformed/.test(threw) && !fs.existsSync(path.join(TMP, '.studio', 'visual-report.json')) && !R.gradeTour({ frames: [] }).ok, threw];
  });
  await check('RUB-8', 'each failing field and smoke check is one task with preset, picture, score and figures; no other board is written', async () => {
    const report = R.gradeTour({ frames: await swap(spot(look(1), [255, 0, 255])), ui: UI });
    const smoke = { kind: 'ended', logPath: 'x/player.log', checks: [{ id: 'log', ok: false, why: 'NullReferenceException' }, { id: 'input', ok: null, why: '' }] };
    const fixes = R.fixesOf({ report, smoke, train: 'tr-1' });
    const refused = R.fixesOf({ smoke: { ...smoke, kind: 'refused' } });
    const elsewhere = await R.fileFixTasks({ root: TMP, engine: 'unity', fixes });
    const f = fixes[0]?.visualFix;
    return [fixes.length === 2 && f.preset === 'hero-closeup-night' && f.shot === 'hero-closeup-night.png' && f.score === 0 && f.metrics.magentaPct > 0
      && fixes[1].visualFix.field === 'smoke.log' && !refused.length && !elsewhere.filed.length && elsewhere.notFiled.length === 1, { fixes, elsewhere }];
  });
}

/**
 * The stand-in is started as `node player.mjs` on every system. putPlayer's Windows launcher (Game.exe) starts node as its
 * child: a player stopped at its time limit would leave that child running in the temp folder, which then cannot go.
 */
const direct = { spawnSync: (exe, args, opts) => spawnSync(process.execPath, [path.join(path.dirname(exe), 'player.mjs'), ...args], { ...opts, windowsHide: true }) };
/** putPlayer's build. Its launcher is not used here, so a Windows without the compiler for it is no reason to stop. */
function build(dir, how, info) {
  try { return putPlayer(ROOT, dir, how, info); } catch (err) {
    if (process.platform !== 'win32' || !fs.existsSync(path.join(dir, 'player.mjs'))) throw err;
    console.error(`[v4-04] no launcher (${err.message}): the stand-in runs as node player.mjs`);
    return path.join(dir, 'Game.exe');
  }
}

let made = 0;
async function smoke(how = {}, { info = null, ...more } = {}) {
  const { runUnitySmoke } = await imp('engines/unity/smoke.mjs');
  const dir = path.join(TMP, `b${made += 1}`);
  const player = build(dir, how, info);
  const r = runUnitySmoke({ root: TMP, player, deps: direct, outDir: path.join(dir, 'runs'), ...more });
  const args = fs.readFileSync(path.join(dir, 'starts.jsonl'), 'utf8').trim().split('\n').map((x) => JSON.parse(x)).at(-1);
  return { ...r, dir, player, args, of: (id) => r.checks.find((c) => c.id === id) };
}

async function player() {
  await check('SMK-1', 'a healthy player passes: it boots in time, lists its screen, its clock runs, takes keys, logs no error and quits', async () => {
    const r = await smoke({}, { cfg: { press: ['Play'] } });
    return [r.ok && r.contract === 'bridge' && ['boot', 'menu', 'playable', 'input', 'log', 'exit'].every((k) => r.of(k)?.ok) && r.ui.buttons.length === 2, r];
  });
  await check('SMK-2', 'every start has its own -logFile inside its own folder, and an older run\'s exception is not read', async () => {
    const { runUnitySmoke } = await imp('engines/unity/smoke.mjs');
    const a = await smoke({ log: ['NullReferenceException: old'] });
    fs.writeFileSync(path.join(a.dir, 'how.json'), '{}');
    await new Promise((r) => { setTimeout(r, 5); });
    const b = runUnitySmoke({ root: TMP, player: a.player, deps: direct, outDir: path.join(a.dir, 'runs') });
    return [!a.ok && b.ok && a.logPath !== b.logPath && a.args[a.args.indexOf('-logFile') + 1] === a.logPath
      && path.dirname(b.logPath).startsWith(path.join(a.dir, 'runs')), { a: a.logPath, b: b.logPath, checks: b.checks }];
  });
  await check('SMK-3', 'an exception, a native crash or a shader error in the log fails it; talk about exceptions does not', async () => {
    const { logProblems } = await imp('engines/unity/smoke.mjs');
    const bad = ['NullReferenceException: Object reference not set', 'System.IO.IOException: disk', 'Crash!!!', 'Shader error in \'X\': bad', 'Unhandled exception'];
    const fine = ['0 unhandled exceptions', 'ExceptionHandler ready', 'no Exception was seen'];
    const r = await smoke({ log: [bad[0]] });
    return [bad.every((x) => logProblems(x).length === 1) && !logProblems(fine.join('\n')).length && !r.ok && /NullReference/.test(r.of('log').why), { bad: bad.map(logProblems), fine: logProblems(fine.join('\n')), log: r.of('log') }];
  });
  await check('SMK-4', 'a mute player, one whose clock stands still, a missing button, a bad exit code and one that never quits each fail by name', async () => {
    const mute = await smoke({ mute: true });
    const stall = await smoke({ stall: true });
    const button = await smoke({}, { cfg: { press: ['Continue'] } });
    const exit = await smoke({ exit: 3 });
    const hang = await smoke({ hang: true }, { cfg: { timeoutSec: 2 } });
    return [!mute.of('boot').ok && !stall.of('playable').ok && /Continue/.test(button.of('playable').why) && !exit.of('exit').ok
      && /exit code 3/.test(exit.of('exit').why) && !hang.of('exit').ok && hang.kind === 'timeout', [mute, stall, button, exit, hang].map((x) => x.checks)];
  });
  await check('SMK-5', 'a release build is only toured and says its input was not tested; a dev door left in it warns, and fails a ship build', async () => {
    const info = { development: false };
    const door = (r, text) => { fs.mkdirSync(path.join(r.dir, 'Game_Data', 'Managed'), { recursive: true }); fs.writeFileSync(path.join(r.dir, 'Game_Data', 'Managed', 'Game.dll'), Buffer.from(text, 'utf16le')); };
    const { runUnitySmoke } = await imp('engines/unity/smoke.mjs');
    const a = await smoke({}, { info });
    const again = (ship) => runUnitySmoke({ root: TMP, player: a.player, deps: direct, outDir: path.join(a.dir, `r-${ship}-${made += 1}`), ship });
    const blind = again(true);
    door(a, 'xx-studioBridge needs a folder');
    const [open, ship] = [again(false), again(true)];
    door(a, 'nothing here');
    const clean = again(true);
    const why = (r) => r.checks.find((c) => c.id === 'dev-doors');
    return [a.ok && a.contract === 'release' && a.args.includes('-sliceShotTour') && !a.args.includes('-studioBridge') && a.of('input').ok === null
      && open.ok && why(open).ok === null && !ship.ok && /-studioBridge in Game\.dll/.test(why(ship).why) && clean.ok && !blind.ok, { a: a.checks, open: why(open), ship: why(ship), clean: clean.checks, blind: why(blind) }];
  });
}

async function text() {
  const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
  await check('CS-1', 'the editor scripts write the build info the smoke reads and refuse a release build with the cheat define, and ship with their .meta (as text)', async () => {
    const { BUILD_INFO } = await imp('engines/unity/smoke.mjs');
    const dir = 'engine/_unity/Assets/Editor';
    const [info, guard] = [read(`${dir}/StudioSmokeBuildInfo.cs`), read(`${dir}/StudioSmokeReleaseGuard.cs`)];
    return [info.includes(`"${BUILD_INFO}"`) && /public bool development;/.test(info) && /IPostprocessBuildWithReport/.test(info)
      && /IPreprocessBuildWithReport/.test(guard) && /throw new BuildFailedException/.test(guard) && /BuildOptions\.Development\) != 0\) return;/.test(guard)
      && !/STUDIO_\w+/.test(guard) && fs.readdirSync(path.join(ROOT, dir)).filter((f) => /^StudioSmoke.*\.cs\.meta$/.test(f)).length === 2, 'see the two files'];
  });
  await check('CS-2', 'the smoke script sends only commands of the bridge\'s wire, and the template knows both flags', async () => {
    const { DEV_DOORS, smokeConfig, smokeScript } = await imp('engines/unity/smoke.mjs');
    const wire = JSON.parse(read('harness/playthrough-wire.json')).commands.filter((c) => c.unity && !c.red).map((c) => c.name);
    const sent = smokeScript(smokeConfig({ press: ['Play'] })).map(([, q]) => q.cmd);
    return [sent.every((c) => wire.includes(c)) && sent.at(-1) === 'quit' && read('engine/_unity/Assets/Game/StudioBridge.cs').includes(`"${DEV_DOORS[0]}"`)
      && read('engine/_unity/Assets/Game/StudioShotTour.cs').includes('"-sliceShotTour"'), { sent, wire }];
  });
  await check('CFG-1', 'the visual settings: wrong kinds and a mistyped rubric or smoke key are named, another feature\'s key is left alone', async () => {
    const { default: f } = await imp('config-schemas/visual.mjs');
    const bad = f.validate({ visual: { postLand: 'no', rubric: { minScore: 9, minscore: 3 }, smoke: { press: 'Play' } } });
    return [bad.length === 4 && !f.validate({}).length && !f.validate({ visual: { lookRubricId: null, styleLock: {}, rubric: { minScore: 3 } } }).length, bad];
  });
}

for (const part of [rubric, player, text]) await part();
await check('END-1', 'every stand-in player has ended: the temp folder they ran in can be removed', () => {
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  return [!fs.existsSync(TMP), TMP];
});
console.log(`V4-04 verify summary: ${passed}/${n} PASS`);
process.exitCode = passed === n ? 0 : 1;
