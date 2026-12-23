#!/usr/bin/env node
/**
 * harness/unity-mcp-guard.mjs — two looks at the packages of a Unity project.
 *   mcpVerdict(o)       may an agent's bridge (an MCP server) drive the open editor? Only with engines.<x>.mcp.enabled, on a
 *                       person's machine (no CI), and never in the work copy the engine gate tests in
 *   manifestRules(dir)  Packages/manifest.json: a bridge in it is a problem (every headless gate editor would load it and
 *                       open its port), as is a missing test framework or Input System the code uses; a package nothing
 *                       in the project uses is a warning. The lane check runs it for every lane.
 *   node harness/unity-mcp-guard.mjs --dir <project> [--engine unity] [--root <studio>]    exit 1: the bridge may not run
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripCs } from './cs-strip.mjs';
import { readJson } from './fsafe.mjs';
import { flagValueOf, inside, isOff, realOrResolved, walkFiles } from './helpers.mjs';

const BRIDGE = /(^|[^a-z])mcp([^a-z]|$)/i;
/** Agent bridges whose names do not say so. Add a package id here to keep it out of a game's commits. */
const BRIDGE_PACKAGES = Object.freeze(['com.unity.pipeline']);
const isBridge = (name, source) => BRIDGE_PACKAGES.includes(name) || BRIDGE.test(name) || BRIDGE.test(source);
const RENDER = ['com.unity.render-pipelines.universal', 'com.unity.render-pipelines.high-definition'];
/** What the project's text holds when it uses a package: code, assembly references, or the class number of a component. */
const M = 'com.unity.modules.';
const SIGNS = Object.freeze({
  'com.unity.inputsystem': [/UnityEngine\.InputSystem|Unity\.InputSystem/],
  'com.unity.test-framework': [/UnityEngine\.TestTools|UnityEngine\.TestRunner|UNITY_INCLUDE_TESTS/],
  'com.unity.ugui': [/UnityEngine\.(?:UI|EventSystems)\b|\bTMPro\b|Unity\.TextMeshPro/],
  'com.unity.timeline': [/UnityEngine\.Timeline|Unity\.Timeline/, [320]],
  'com.unity.visualscripting': [/Unity\.VisualScripting/],
  'com.unity.cinemachine': [/Cinemachine/],
  'com.unity.ai.navigation': [/Unity\.AI\.Navigation/],
  'com.unity.localization': [/UnityEngine\.Localization|Unity\.Localization/],
  'com.unity.addressables': [/AddressableAssets|Unity\.Addressables/],
  'com.unity.collab-proxy': [/Unity\.PlasticSCM/],
  'com.unity.multiplayer.center': [/Unity\.Multiplayer\.Center/],
  [`${M}physics`]: [/\b(?:Rigidbody|\w*Collider|Physics|RaycastHit|CharacterController|CreatePrimitive)\b/, [54, 64, 65, 135, 136, 143]],
  [`${M}physics2d`]: [/\b(?:Rigidbody2D|\w*Collider2D|Physics2D)\b/, [50, 58, 60, 61, 66, 68, 70]],
  [`${M}ai`]: [/\bNavMesh\w*/, [195, 208]],
  [`${M}ui`]: [/\bCanvas(?:Group|Renderer)?\b/, [222, 223]],
  [`${M}imgui`]: [/\bOnGUI\b|\bGUI(?:Layout|Utility)?\s*\./],
  [`${M}jsonserialize`]: [/\bJsonUtility\b/],
  [`${M}imageconversion`]: [/\bImageConversion\b|\bEncodeTo(?:PNG|JPG|EXR|TGA)\b|\bLoadImage\b/],
  [`${M}audio`]: [/\bAudio(?:Source|Clip|Mixer|Listener|Settings)\b/, [82, 241]],
  [`${M}particlesystem`]: [/\bParticleSystem\b/, [198]],
  [`${M}screencapture`]: [/\bScreenCapture\b/],
  [`${M}video`]: [/\bVideoPlayer\b/, [328]],
  [`${M}terrain`]: [/\bTerrain(?:Data)?\b/, [218]],
  [`${M}cloth`]: [/\bCloth\b/, [183]],
  [`${M}vehicles`]: [/\bWheelCollider\b/, [146]],
  [`${M}wind`]: [/\bWindZone\b/, [182]],
  [`${M}xr`]: [/UnityEngine\.XR\b/],
  [`${M}vr`]: [/UnityEngine\.VR\b/],
});
/** Needed by another package whatever the project's own text says. */
const NEEDED_BY = Object.freeze({ 'com.unity.ugui': [`${M}ui`, `${M}imgui`], 'com.unity.localization': ['com.unity.addressables'] });
const MUST = ['com.unity.test-framework', 'com.unity.inputsystem'];

/** The project's text once: its code and assembly files, and the class numbers its scenes and prefabs hold. */
function textOf(dir) {
  const code = [];
  const classes = new Set();
  const keep = (f) => /\.(?:cs|asmdef|unity|prefab|asset|mixer|controller|playable)$/i.test(f);
  for (const f of walkFiles(path.join(dir, 'Assets'), keep, (d) => /~$/.test(d))) {
    const text = fs.readFileSync(f, 'utf8');
    if (f.endsWith('.cs')) code.push(`${stripCs(text)}\n${(text.match(/^\s*#if.*$/gm) || []).join('\n')}`);
    else if (f.endsWith('.asmdef')) code.push(text);
    else for (const m of text.matchAll(/^--- !u!(\d+) /gm)) classes.add(Number(m[1]));
  }
  return { code: code.join('\n'), classes };
}

/** { problems, warnings, unused: [package] } of a project's manifest. */
export function manifestRules(dir) {
  const file = path.join(dir, 'Packages', 'manifest.json');
  if (!fs.existsSync(file)) return { problems: [], warnings: [], unused: [] }; // unity-craft.mjs says that it is missing
  const deps = readJson(file, null)?.dependencies;
  if (!deps) return { problems: ['Packages/manifest.json: no dependencies can be read'], warnings: [], unused: [] };
  const names = Object.keys(deps);
  const { code, classes } = textOf(dir);
  const uses = (p) => SIGNS[p][0].test(code) || (SIGNS[p][1] || []).some((c) => classes.has(c));
  const problems = names.filter((p) => isBridge(p, String(deps[p])))
    .map((p) => `Packages/manifest.json: ${p} is an editor bridge for agents: every gate editor would load it. Keep it out of`
      + ' the commit; engines.<x>.mcp.enabled allows it in your own editor (harness/unity-mcp-guard.mjs)');
  problems.push(...MUST.filter((p) => !deps[p] && uses(p)).map((p) => `Packages/manifest.json lacks ${p}, which the project's code uses`));
  const needed = new Set(names.flatMap((p) => NEEDED_BY[p] || []));
  const unused = names.filter((p) => SIGNS[p] && !MUST.includes(p) && !RENDER.includes(p) && !needed.has(p) && !uses(p));
  const warnings = unused.map((p) => `Packages/manifest.json: nothing in the project uses ${p}: each import and build carries it`);
  return { problems, warnings, unused };
}

/** May the bridge run against `dir`? { ok, why }. */
export function mcpVerdict({ root, dir, engine = 'unity', env = process.env }) {
  const cfg = readJson(path.join(root, 'studio', 'game.json'), null)?.engines?.[engine];
  const no = (why) => ({ ok: false, why });
  if (cfg?.mcp?.enabled !== true) return no(`engines.${engine}.mcp.enabled is not true in studio/game.json`);
  if (['CI', 'GITHUB_ACTIONS', 'BUILD_NUMBER'].some((k) => env[k] && !isOff(env[k]))) return no('this is a CI machine');
  const gate = cfg.gateWorktree ? realOrResolved(path.resolve(root, cfg.gateWorktree)) : '';
  if (gate && inside(realOrResolved(dir), gate)) return no('this is the work copy the engine gate tests in');
  if (!fs.existsSync(path.join(dir, 'ProjectSettings', 'ProjectVersion.txt'))) return no(`${dir} is not a Unity project`);
  return { ok: true, why: `engines.${engine}.mcp.enabled is true and this is a person's work copy` };
}

function main(argv) {
  const flag = flagValueOf(argv);
  const root = path.resolve(flag('root') || process.cwd());
  if (!flag('dir')) {
    console.error('usage: node harness/unity-mcp-guard.mjs --dir <project> [--engine unity] [--root <studio>]');
    return 2;
  }
  const dir = path.resolve(root, flag('dir'));
  const v = mcpVerdict({ root, dir, engine: flag('engine') || 'unity' });
  console.log(`[unity-mcp] ${v.ok ? 'the bridge may run' : 'the bridge may not run'}: ${v.why}`);
  const { problems, warnings } = manifestRules(dir);
  for (const p of [...problems, ...warnings]) console.error(`[unity-mcp] ${p}`);
  return v.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
