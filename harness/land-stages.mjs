/**
 * harness/land-stages.mjs — what harness/land.mjs runs on the merged commit. Each stage takes { root, engine, cfg, env, log,
 * dir (the project in the land's worktree), quarantine } and answers { ok, why, failures, total, skipped, output, kind }.
 * Nothing is skipped without a reason. A stage that could not run ends the land as well (kind "refused": the machine is
 * busy; "error": the editor gave no answer), but is not called red: nobody's work failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { unityStaticStage } from './unity-craft.mjs';
import { csharpSyntax } from './pipelines/unity-validation/adapters/unity-csharp-syntax.mjs';
import { build, dotnetBin, runSim, runUnityTests, simPurity, unityAllowEmpty } from './unity.mjs';
import { onPath } from './helpers.mjs';
import { simGate } from './sim-gates.mjs';
import { writeMissingMetas } from './unity-meta.mjs';
import { runValidatorBatchSync } from './unity-validator-batch.mjs';

const some = (list, n = 5) => `${list.slice(0, n).join('; ')}${list.length > n ? `; and ${list.length - n} more` : ''}`;

function staticStage({ root, dir }) {
  const syntax = csharpSyntax(dir).problems.map((x) => `${x.file}:${x.line} ${x.what}`);
  const bare = writeMissingMetas(dir, { check: true })
    .map((f) => `${f} has no .meta: every machine would give it another guid (node harness/unity-meta.mjs <project>)`);
  const problems = [...simPurity(dir).problems, ...syntax, ...bare, ...unityStaticStage(dir, { root }).problems];
  return { ok: !problems.length, why: some(problems) };
}

function simStage({ dir, env }) {
  if (env.STUDIO_RULES_GREEN) return { skipped: true, why: 'the rules check of this tree is green' };
  if (!onPath(dotnetBin())) return { skipped: true, why: 'no .NET SDK here: Edit Mode runs the sim\'s tests in the editor' };
  const r = runSim(dir, { log: () => {} });
  if (!r.ok) return { ok: false, total: r.total, why: some(r.problems || []) };
  // The recorded games too: a rule that changed without anyone meaning it passes every test nobody wrote for it.
  if (!fs.existsSync(path.join(dir, 'golden.json'))) return { ok: true, total: r.total };
  const played = simGate('golden', dir, { env });
  return { ok: played.ok, total: r.total + played.games.length, why: some(played.problems) };
}

/** The first editor start on this commit: the project imports, its scripts compile and every C# validator answers. */
function validatorStage({ root, engine, dir, env }) {
  const r = runValidatorBatchSync({ dir, root, engine, env });
  if (!r.ran) {
    const kind = /error CS\d+/.test(r.why) ? 'red' : /did not start|busy/.test(r.why) ? 'refused' : 'error';
    return { ok: false, kind, why: kind === 'red' ? r.why : `the C# validators did not run: ${r.why}` };
  }
  const failures = r.results.flatMap((v) => v.problems.map((x) => `${v.id}: ${x}`));
  if (!r.results.length) return { ok: false, why: 'the editor ran no C# validator' };
  return { ok: !failures.length, total: r.results.length, failures, why: some(failures) };
}

function tests(at, platform, extraArgs) {
  const named = extraArgs.includes('-testFilter');
  if (at.quarantine && named) at.log('[quarantine] not honoured: this run already has a -testFilter');
  else if (at.quarantine) at.log('[quarantine] honoured');
  const args = at.quarantine && !named ? [...extraArgs, '-testFilter', at.quarantine] : extraArgs;
  const allowEmpty = unityAllowEmpty(platform, { root: at.root });
  const r = runUnityTests(at.dir, platform, { extraArgs: args, allowEmpty, heavyRoot: at.root, log: at.log });
  return { ok: r.ok, ...(r.busy ? { kind: 'refused' } : {}), total: r.results?.total, failures: (r.results?.failures || [])
    .map((f) => f.name), why: some(r.problems || []) };
}

const words = (s) => (String(s || '').match(/"[^"]*"|\S+/g) || []).map((w) => w.replace(/^"|"$/g, ''));

function editStage(at) {
  const asked = at.env.STUDIO_UNITY_EDITMODE_ARGS || '';
  return asked === 'SKIP' ? { skipped: true, why: 'its tests ran already for this tree' } : tests(at, 'EditMode', words(asked));
}

function playStage(at) {
  const mode = at.env.STUDIO_PLAY_MODE || 'full';
  if (mode === 'skip') return { skipped: true, why: 'the train says this change reaches no Play Mode test' };
  const filter = mode === 'focus' ? at.env.STUDIO_UNITY_PLAYMODE_ARGS || at.env.STUDIO_PLAY_FILTER || '' : '';
  if (mode === 'focus' && !filter) return { ok: false, why: 'Play Mode focus with no list of tests' };
  if (!filter) return tests(at, 'PlayMode', []);
  return tests(at, 'PlayMode', filter.includes('-testFilter') ? words(filter) : ['-testFilter', filter]);
}

function buildStage(at) {
  const r = build(at.dir, at.cfg.landBuild, { env: at.env, heavyRoot: at.root, log: at.log });
  at.log(`[post-land] build ${r.ok ? 'green' : 'red'}`);
  const output = r.out && path.resolve(at.dir, at.cfg.landBuild === 'windows' ? 'Build/Windows/Game.exe' : 'Build/WebGL/index.html');
  return { ok: r.ok, why: some(r.problems || []), ...(r.ok ? { output } : {}) };
}

export const STAGES = Object.freeze({ static: staticStage, sim: simStage, validators: validatorStage, edit: editStage, play: playStage,
  build: buildStage });
