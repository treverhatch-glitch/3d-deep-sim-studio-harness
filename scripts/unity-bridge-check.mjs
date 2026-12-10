/**
 * scripts/unity-bridge-check.mjs — the Unity template's playthrough bridge, checked as text (docs/UNITY-TRACK.md "The
 * playthrough bridge"). Its files; exactly the wire's commands the template answers (the one list, harness/playthrough-wire.json);
 * a handler for each; the blue refusal in the game's own code; no eval; no game's name anywhere and no template game
 * type in the generic files; the capture modules in the manifest; the Play Mode tests under the test assembly.
 * scripts/check-unity-template.mjs runs it with or without .NET. The online Unity job compiles and runs the C#.
 */
import fs from 'node:fs';
import path from 'node:path';
import { loadWire } from '../harness/playthrough-wire-list.mjs';

const GAME = 'Assets/Game';
const GENERIC = ['StudioBridge.cs', 'StudioBridge.Screen.cs', 'StudioBridge.State.cs', 'StudioBridgeJson.cs', 'StudioBridgeHooks.cs',
  'StudioPlainImage.cs', 'StudioBridge.Perf.cs', 'StudioBridge.World.cs'].map((f) => `${GAME}/${f}`);
const TEMPLATE_SIDE = [`${GAME}/GameDriver.Bridge.cs`];
const TESTS = 'Assets/Tests/PlayMode/StudioBridgeTests.cs';
export const BRIDGE_FILES = [...GENERIC, ...TEMPLATE_SIDE, TESTS];
const CASES = ['PingListsItsCaps', 'BlueRefusesStateAndAct', 'RedAnswersStateAndAct', 'PressBuyChangesTheSim',
  'UiReportsTheButtonsOnScreen', 'DumpWritesTheTick', 'EntityWithNoRendererDumpsANullScreenRect', 'MalformedRequestGetsOkFalse',
  'BurstTakesFramesAtTickSteps', 'StartsFromASaveFile', 'SaveLoadMatchesTheUnbrokenRun'];
const TEMPLATE_TYPES = /\b(GameDriver|SimState|Studio\.Sim)\b/;
const MODULES = ['com.unity.modules.screencapture', 'com.unity.modules.imageconversion'];
const REFUSAL = /if \(IsRedOnly\(cmd\) && !Red\) \{ r\.Fail\("blue mode"\);/;

const read = (f) => { try { return fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n'); } catch { return null; } };
const listIn = (text, name) => {
  const m = text.match(new RegExp(`\\b${name}\\s*=\\s*\\{([^}]*)\\}`));
  return m ? [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]) : null;
};
const same = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

/** The studio's game folder names (game/, web/, cartridges/, engine/; not the templates or the example), lower case. */
export function gameNames(repo) {
  const out = new Set();
  for (const top of ['game', 'web', 'cartridges', 'engine']) {
    let list = [];
    try { list = fs.readdirSync(path.join(repo, top), { withFileTypes: true }); } catch { continue; }
    for (const e of list) {
      if (e.isDirectory() && !/^[_.]/.test(e.name) && e.name !== 'example-sim' && e.name.length >= 4) out.add(e.name.toLowerCase());
    }
  }
  return [...out];
}

/** The test file's assembly: the nearest .asmdef at or above its folder inside the template, or null. */
function testAssembly(tpl) {
  for (let d = path.dirname(path.join(tpl, TESTS)); d.startsWith(tpl); d = path.dirname(d)) {
    const f = (fs.readdirSync(d, { withFileTypes: true }).find((e) => e.isFile() && e.name.endsWith('.asmdef')) || {}).name;
    if (f) return path.join(d, f);
    if (d === tpl) break;
  }
  return null;
}

function testProblems(tpl, text) {
  const out = [];
  for (const c of CASES) {
    if (!new RegExp(`\\[UnityTest\\]\\s*public IEnumerator ${c}\\(`).test(text)) out.push(`${TESTS} has no [UnityTest] ${c}`);
  }
  const asm = testAssembly(tpl);
  if (!asm) return [...out, `${TESTS} is in no test assembly (no .asmdef at or above its folder)`];
  let def = null;
  try { def = JSON.parse(read(asm)); } catch {}
  const refs = def?.references || [];
  const rel = path.relative(tpl, asm).split(path.sep).join('/');
  if (!refs.includes('Game') || !refs.includes('UnityEngine.TestRunner')) {
    out.push(`${rel} references ${JSON.stringify(refs)}: it needs Game and UnityEngine.TestRunner`);
  }
  if (!(def?.defineConstraints || []).includes('UNITY_INCLUDE_TESTS')) out.push(`${rel} is not a test assembly (no UNITY_INCLUDE_TESTS)`);
  return out;
}

/** What is wrong with the playthrough bridge in the Unity template at tpl: [] when it is whole. */
export function bridgeProblems(tpl, { names = [], wire = loadWire() } = {}) {
  const COMMANDS = wire.unityBlue; const RED = wire.unityRed;
  const out = [];
  const text = {};
  for (const f of BRIDGE_FILES) {
    const t = read(path.join(tpl, f));
    if (t == null) out.push(`${f} is missing`);
    else text[f] = t;
  }
  const core = text[GENERIC[0]] || '';
  const cmds = listIn(core, 'Commands');
  const red = listIn(core, 'RedCommands');
  if (!same(cmds, COMMANDS)) {
    out.push(`StudioBridge.cs Commands is ${JSON.stringify(cmds)}; the wire's template list (harness/playthrough-wire.json)` +
      ` is ${COMMANDS.join(', ')}`);
  }
  if (!same(red, RED)) out.push(`StudioBridge.cs RedCommands is ${JSON.stringify(red)}; red only is ${RED.join(', ')}`);
  if (!/"-studioBridgeSave"/.test(core)) out.push('StudioBridge.cs does not read -studioBridgeSave');
  if (!/Field\("saveLoaded"/.test(core)) out.push('StudioBridge.cs ping does not report saveLoaded');
  const hooks = text[`${GAME}/StudioBridgeHooks.cs`] || '';
  if (!/string LoadFile\(string file\)/.test(hooks)) out.push('IStudioSaveHooks has no LoadFile(string file)');
  const generic = GENERIC.map((f) => text[f] || '').join('\n');
  for (const c of [...COMMANDS, ...RED]) {
    if (!generic.includes(`case "${c}":`)) out.push(`no handler for "${c}" in the bridge (case "${c}":)`);
  }
  if (/"eval"/.test(generic + (text[TEMPLATE_SIDE[0]] || ''))) out.push('the template bridge names eval: it has none');
  if (!REFUSAL.test(core)) out.push('StudioBridge.cs does not refuse state and act in blue mode in its own code ("blue mode")');
  for (const f of GENERIC) {
    const m = (text[f] || '').match(TEMPLATE_TYPES);
    if (m) out.push(`${f} names the template game (${m[0]}): the bridge knows no game`);
  }
  for (const f of BRIDGE_FILES) for (const n of names) if ((text[f] || '').toLowerCase().includes(n)) out.push(`${f} names a game (${n})`);
  const manifest = read(path.join(tpl, 'Packages', 'manifest.json')) || '';
  for (const m of MODULES) if (!manifest.includes(`"${m}"`)) out.push(`Packages/manifest.json lacks ${m} (shot and burst use it)`);
  if (text[TESTS] != null) out.push(...testProblems(tpl, text[TESTS]));
  return out;
}
