#!/usr/bin/env node
/**
 * scripts/check-unity-template.mjs — prove the shipped Unity template (engine/_unity) without the editor, once for each genre kit
 * (harness/engines/unity/kit.mjs): the bridge's files are whole, the project passes the static checks of its dimension, the
 * sim is pure and its tests pass with .NET, the recorded games end as recorded and eight seeds are won. And that these
 * checks can fail: engine time and randomness planted in a sim, and a rule broken in one, are both caught.
 *
 *   node scripts/check-unity-template.mjs [<kit> ...]     (needs the .NET 8 SDK: dotnet, or STUDIO_DOTNET)
 *
 * CI's engine-unity-sim job runs this. The editor's own run (Edit Mode and Play Mode, the controls test, the bridge's tests)
 * is the engine-unity-editor job, which runs once the licence secrets exist.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readJson } from '../harness/fsafe.mjs';
import { spawnSync } from 'node:child_process';
import { REPO_ROOT } from '../harness/event.mjs';
import { onPath } from '../harness/helpers.mjs';
import { kits, makeProject } from '../harness/engines/unity/kit.mjs';
import { dotnetBin, runSim, simPurity } from '../harness/engines/unity/unity.mjs';
import { unityStaticStage } from '../harness/engines/unity/craft.mjs';
import { BRIDGE_FILES, bridgeProblems, gameNames } from './unity-bridge-check.mjs';

const T = fs.mkdtempSync(path.join(os.tmpdir(), 'unity-template-'));
const problems = [];
const say = (text) => console.log(`[unity-template] ${text}`);
const dotnet = onPath(dotnetBin());
const asked = process.argv.slice(2);

/** What a rules gate of a game says of this project (harness/sim-gates.mjs, by its command: it is the layer above). */
function rulesGate(gate, dir) {
  const r = spawnSync(process.execPath, [path.join(REPO_ROOT, 'harness', 'sim-gates.mjs'), gate, dir], {
    encoding: 'utf8',
    windowsHide: true,
  });
  return r.status === 0
    ? []
    : `${r.stdout}${r.stderr}`
        .trim()
        .split('\n')
        .map((l) => `${gate}: ${l}`);
}

/** The list a new game's Bible gets names what the kit's own test presses, no more and no less. */
function controlProblems(dir) {
  const test = fs.readFileSync(path.join(dir, 'Assets', 'Tests', 'PlayMode', 'Kit', 'ControlsTests.cs'), 'utf8');
  const pressed = [...test.matchAll(/\bReport\("([\w-]+)"/g)].map((m) => m[1]).sort();
  const listed = (readJson(path.join(dir, 'controls.json'), {}).controls || []).map((c) => c.id).sort();
  return pressed.join() === listed.join()
    ? []
    : [`controls.json lists ${listed.join(', ')}; ControlsTests.cs presses ${pressed.join(', ')}`];
}

function checkKit(kit) {
  const dir = path.join(T, kit.id);
  makeProject({ kit: kit.id, dir });
  const bad = bridgeProblems(dir, { names: gameNames(REPO_ROOT) }).map((p) => `bridge: ${p}`);
  const stat = unityStaticStage(dir, { config: { game: kit.game, dimension: kit.dimension, expectedPipeline: 'URP', problems: [] } });
  for (const w of stat.warnings) console.error(`[unity-template] WARN ${kit.id}: ${w}`);
  bad.push(...stat.problems, ...controlProblems(dir));
  if (dotnet) {
    const sim = runSim(dir, { log: () => {} });
    if (!sim.ok) bad.push(...sim.problems.map((p) => `sim: ${p}`));
    for (const gate of ['golden', 'playtest', 'soak']) bad.push(...rulesGate(gate, dir));
    if (!bad.length)
      say(
        `${kit.id}: ${BRIDGE_FILES.length} bridge files, static checks (${kit.dimension}), ${sim.total} .NET tests, recorded games and 8 seeds won`,
      );
  } else if (!bad.length) say(`${kit.id}: bridge and static checks (${kit.dimension})`);
  problems.push(...bad.map((p) => `${kit.id}: ${p}`));
}

/** The checks can say no: the self-tests' own small game, broken twice. */
function checkTheChecks() {
  const dir = path.join(T, 'ledger');
  makeProject({ kit: path.join(REPO_ROOT, 'qa', 'fixtures', 'kits', 'ledger'), dir });
  const rules = path.join(dir, 'Assets', 'Sim', 'Rules.cs');
  const whole = fs.readFileSync(rules, 'utf8');
  const plant = (from, to) => {
    if (!whole.includes(from)) problems.push(`nothing to plant a fault in: ${from}`);
    fs.writeFileSync(rules, whole.replace(from, to));
  };

  plant('int drift = JsRound(', 'int drift = (int)(UnityEngine.Random.value * Time.deltaTime) + JsRound(');
  const asm = path.join(dir, 'Assets', 'Sim', 'Sim.asmdef');
  const asmWhole = fs.readFileSync(asm, 'utf8');
  fs.writeFileSync(asm, asmWhole.replace('"noEngineReferences": true', '"noEngineReferences": false'));
  const dirty = simPurity(dir);
  const caught = ['UnityEngine', 'Unity time', 'noEngineReferences'].filter((k) => dirty.problems.some((p) => p.includes(k)));
  if (dirty.ok || caught.length !== 3)
    problems.push(`the purity check missed planted engine code in the sim (caught: ${caught.join(', ') || 'nothing'})`);
  else say('purity: a planted UnityEngine.Random, Time.deltaTime and noEngineReferences=false are all caught');
  fs.writeFileSync(asm, asmWhole);
  if (!dotnet) return;

  plant('state.Credits -= cost;', 'state.Credits -= 0; // planted: buying is free');
  const r = runSim(dir, { log: () => {} });
  if (r.ok || !r.failed)
    problems.push(`a sim where buying is free still passed its tests (${r.problems.join('; ') || 'no failure counted'})`);
  else say(`tests: a planted rule break fails ${r.failed} of ${r.total} sim test(s)`);
}

try {
  if (!dotnet) say('no .NET SDK here (install .NET 8, or set STUDIO_DOTNET): the rules were not played');
  for (const kit of kits().filter((k) => !asked.length || asked.includes(k.id))) checkKit(kit);
  if (!asked.length) checkTheChecks();
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
for (const p of problems) console.error(`[unity-template] FAIL ${p}`);
if (problems.length) process.exitCode = 1;
else say('PASS');
