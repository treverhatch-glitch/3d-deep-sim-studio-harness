#!/usr/bin/env node
/**
 * qa/verify-v4-13-unity-phase2.mjs — the two opt-in Unity helpers are off until the studio asks for them, and the package
 * audit: the shared import cache from studio/game.json (a real local listener stands in for the Accelerator), the agent's
 * bridge into an open editor, and packages that are missing, idle or not allowed in a commit.
 */
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import phase2, { isEndpoint } from '../harness/config-schemas/unity-phase2.mjs';
import { acceleratorEndpoint } from '../harness/engines/unity/accelerator.mjs';
import { manifestRules, mcpVerdict } from '../harness/engines/unity/mcp-guard.mjs';
import { checker, laneKit } from './verify-v4-10-save-migration.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TPL = path.join(ROOT, 'engine', '_unity');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v413-'));
const { ok, end } = checker();
const write = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const studio = (name, unity) => { const root = path.join(T, name); write(path.join(root, 'studio/game.json'), JSON.stringify({ engines: { unity } })); return root; };

function settings() {
  const good = ['127.0.0.1:10080', 'cache.local:10080', '[::1]:10080'];
  const bad = ['127.0.0.1', 'http://a:1', '-x:1', 'a:0', 'a:70000', 'a b:1', 'a:1 -quit', 'u@a:1', '', null, 5];
  ok('V413-01: an endpoint is host:port and nothing that a command line could read otherwise', good.every(isEndpoint) && !bad.some(isEndpoint), bad.filter(isEndpoint));
  const said = [];
  const off = acceleratorEndpoint({ root: studio('a', {}) });
  const wrong = acceleratorEndpoint({ root: studio('b', { accelerator: { endpoint: '-quit' } }), say: (m) => said.push(m) });
  const on = acceleratorEndpoint({ root: studio('c', { accelerator: { endpoint: good[0] } }) });
  ok('V413-02: the shared cache is off when it is not set, off and said when it is wrong, on when it is set', off === '' && wrong === '' && said.length === 1 && on === good[0], { off, wrong, said, on });
  const v = phase2.validate({ engines: { unity: { accelerator: { endpoint: 'x', port: 1 }, mcp: { enabled: 'yes' } } } });
  ok('V413-03: the settings are checked, and both are off in a new game', v.length === 3 && !Object.keys(phase2.starterDefaults).length
    && !phase2.validate({ engines: { unity: { mcp: { enabled: true } } } }).length, v);
}

/** harness/engines/unity/unity.mjs in a copy of the harness whose studio sets the endpoint: what two work copies of a project get. */
async function wiring() {
  const kit = path.join(T, 'kit');
  for (const d of ['harness', 'scripts', 'package.json']) fs.cpSync(path.join(ROOT, d), path.join(kit, d), { recursive: true });
  const server = net.createServer((s) => s.end());
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const endpoint = `127.0.0.1:${server.address().port}`;
  write(path.join(kit, 'studio/game.json'), JSON.stringify({ engines: { unity: { accelerator: { endpoint } } } }));
  for (const c of ['one', 'two']) write(path.join(T, c, 'ProjectSettings/ProjectVersion.txt'), 'm_EditorVersion: 6000.3.0f1\n');
  const code = `import { accelerator } from ${JSON.stringify(pathToFileURL(path.join(kit, 'harness/engines/unity/unity.mjs')).href)};
    const [a, b] = ${JSON.stringify([path.join(T, 'one'), path.join(T, 'two')])};
    const env = {};
    console.log('OUT' + JSON.stringify({ one: accelerator(a, { env }), two: accelerator(b, { env }), off: accelerator(a, { env: { STUDIO_UNITY_ACCELERATOR: 'off' } }),
      own: accelerator(a, { env: { STUDIO_UNITY_ACCELERATOR: 'other:1' }, probe: () => ({ ok: true, ms: 1 }) }), dead: accelerator(a, { env, probe: () => ({ ok: false, why: 'no answer' }) }) }));`;
  const said = await new Promise((resolve) => { // not spawnSync: the listener lives in this process and must be able to answer
    const child = spawn(process.execPath, ['--input-type=module', '-e', code], { cwd: kit, windowsHide: true });
    let text = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { text += d; });
    child.on('close', () => resolve(text));
  });
  server.close();
  const line = said.split('\n').find((l) => l.startsWith('OUT'));
  const r = line ? JSON.parse(line.slice(3)) : {};
  ok('V413-04: with the endpoint in studio/game.json every work copy\'s editor gets the same cache and namespace', r.one?.on === true
    && r.one.args.includes(endpoint) && r.one.args.includes('6000.3.0f1') && JSON.stringify(r.one.args) === JSON.stringify(r.two.args), r.one || said.slice(-600));
  ok('V413-05: the env setting still wins, also to turn it off, and a cache that does not answer only means no cache',
    r.off?.on === false && r.own?.endpoint === 'other:1' && r.dead?.on === false && r.dead.args.length === 0, r);
}

function bridge() {
  const dir = path.join(T, 'one');
  const on = { mcp: { enabled: true } };
  const ask = (name, unity, env = {}) => mcpVerdict({ root: studio(name, unity), dir, env });
  const seen = { unset: ask('d', {}), text: ask('e', { mcp: { enabled: 'true' } }), ci: ask('f', on, { CI: 'true' }),
    gate: ask('g', { ...on, gateWorktree: dir }), none: mcpVerdict({ root: studio('h', on), dir: T, env: {} }), person: ask('i', on, { CI: 'false' }) };
  ok('V413-06: an agent\'s bridge may drive an editor only when it is set, on no CI machine, and never in the gate\'s work copy',
    ['unset', 'text', 'ci', 'gate', 'none'].every((k) => seen[k].ok === false && seen[k].why) && seen.person.ok === true, seen);
}

function packages() {
  const shipped = manifestRules(TPL);
  const must = ['com.unity.test-framework', 'com.unity.inputsystem', 'com.unity.render-pipelines.universal', 'com.unity.ugui', 'com.unity.modules.ui'];
  ok('V413-07: the shipped template lacks nothing its code uses, and none of its core packages counts as idle', !shipped.problems.length && !shipped.unused.some((p) => must.includes(p)), shipped);
  const dir = path.join(T, 'game');
  fs.cpSync(path.join(TPL, 'Assets'), path.join(dir, 'Assets'), { recursive: true });
  const deps = JSON.parse(fs.readFileSync(path.join(TPL, 'Packages/manifest.json'), 'utf8')).dependencies;
  const judge = (d) => { write(path.join(dir, 'Packages/manifest.json'), JSON.stringify({ dependencies: d })); return manifestRules(dir); };
  const idle = judge({ ...deps, 'com.unity.visualscripting': '1.9.0', 'com.unity.timeline': '1.8.0', 'com.studio.mine': '1.0.0' });
  ok('V413-08: packages nothing uses are named; one the audit does not know is left alone', ['com.unity.visualscripting', 'com.unity.timeline'].every((p) => idle.unused.includes(p))
    && !idle.unused.includes('com.studio.mine') && !idle.problems.length, idle);
  write(path.join(dir, 'Assets/Game/Cut.cs'), 'using UnityEngine.Timeline; class Cut {}');
  const used = judge({ ...deps, 'com.unity.timeline': '1.8.0' });
  write(path.join(dir, 'Assets/Game/Cut.cs'), '// using UnityEngine.Timeline;\nclass Cut {}');
  const noted = judge({ ...deps, 'com.unity.timeline': '1.8.0' });
  ok('V413-09: a package the code uses is kept; a comment is no use', !used.unused.includes('com.unity.timeline') && noted.unused.includes('com.unity.timeline'), { used, noted });
  const { 'com.unity.test-framework': _t, 'com.unity.inputsystem': _i, ...less } = deps;
  const short = judge(less);
  const agent = [{ 'com.coplaydev.unity-mcp': '1.0.0' }, { 'com.some.bridge': 'https://github.com/x/unity-mcp.git' }].map((x) => judge({ ...deps, ...x }).problems.length);
  ok('V413-10: a manifest without the test framework or the Input System the code uses is refused, and so is an agent\'s bridge by name or address',
    short.problems.length === 2 && agent.join() === '1,1', { short, agent });
}

function lanes() {
  const lane = laneKit(path.join(T, 'lane'));
  const add = (o) => ({ 'Packages/manifest.json': (t) => { const m = JSON.parse(t); Object.assign(m.dependencies, o); return `${JSON.stringify(m, null, 2)}\n`; } });
  const bad = lane(add({ 'com.coplaydev.unity-mcp': '1.0.0' }), { engines: { unity: { mcp: { enabled: true } } } });
  const idle = lane(add({ 'com.unity.modules.cloth': '1.0.0' }));
  ok('V413-11: the engine train\'s lane check hands back a lane that commits the bridge, also when it is allowed on a desk', bad.ok === false && /editor bridge for agents/.test(bad.why), bad);
  ok('V413-12: an idle package is a warning to the lane that adds it', idle.ok === true && idle.warnings.some((w) => /nothing in the project uses com\.unity\.modules\.cloth/.test(w)), idle);
}

try { settings(); await wiring(); bridge(); packages(); lanes(); } catch (err) { ok('V413-99: the script runs to its end', false, err.stack); } finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
end('V4-13');
