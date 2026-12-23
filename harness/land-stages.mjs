/**
 * harness/land-stages.mjs — what harness/land.mjs runs on the merged commit. Each stage takes { root, engine, cfg, env, log,
 * dir (the project in the land's worktree), project (its path in the repository), base and head (the target's commit and the
 * merged one), target, counts (what each stage counted), quarantine } and answers { ok, why, failures, total, skipped, output, kind }.
 * Nothing is skipped without a reason. A stage that could not run ends the land as well (kind "refused": the machine is
 * busy; "error": the editor gave no answer), but is not called red: nobody's work failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { unityStaticStage } from './unity-craft.mjs';
import { csharpSyntax } from './pipelines/unity-validation/adapters/unity-csharp-syntax.mjs';
import { protectedAtLand } from './base-judge.mjs';
import { build, dotnetBin, runSim, runUnityTests, simPurity, unityAllowEmpty } from './unity.mjs';
import { git, onPath } from './helpers.mjs';
import { goldenEdits, GOLDEN, rulesNotGreen, skipsMore, takenAway } from './land-kept.mjs';
import { holdoutStage } from './holdout-land.mjs';
import { JUDGES, simGate } from './sim-gates.mjs';
import { writeMissingMetas } from './unity-meta.mjs';
import { runValidatorBatchSync } from './unity-validator-batch.mjs';

const some = (list, n = 5) => `${list.slice(0, n).join('; ')}${list.length > n ? `; and ${list.length - n} more` : ''}`;

function staticStage(at) {
  const { root, dir } = at;
  const syntax = csharpSyntax(dir).problems.map((x) => `${x.file}:${x.line} ${x.what}`);
  const bare = writeMissingMetas(dir, { check: true })
    .map((f) => `${f} has no .meta: every machine would give it another guid (open the project in the editor once, or `
      + 'node harness/unity-meta.mjs <project>, and commit it)');
  for (const x of goldenEdits(at)) at.review.push(x);
  const refused = at.base === at.head ? '' : protectedAtLand({ code: root, dir: at.tree, main: root, base: at.base });
  if (refused) return { ok: false, why: refused };
  const problems = [...takenAway(at), ...simPurity(dir).problems, ...syntax, ...bare, ...unityStaticStage(dir, { root }).problems];
  return { ok: !problems.length, why: some(problems) };
}

/** The rules tests of the target itself, for a land whose lane skips some and whose target no land counted yet. */
function targetSim({ dir, base, head }) {
  const go = (commit) => git(dir, 'checkout', '-q', '-f', '--detach', commit).status === 0;
  try {
    const r = go(base) ? runSim(dir, { log: () => {} }) : null;
    return r?.total ? { total: r.total, passed: r.passed, skipped: r.skipped } : null;
  } finally { if (!go(head)) throw new Error(`the worktree could not go back to ${head}`); }
}

function simStage(at) {
  const { dir, env } = at;
  if (env.STUDIO_RULES_GREEN) {
    const why = rulesNotGreen(at, env.STUDIO_RULES_GREEN);
    if (!why) return { skipped: true, why: 'the rules check of this tree is green' };
    at.log(`[land] STUDIO_RULES_GREEN is not honoured: ${why}; the rules run`);
  }
  if (!onPath(dotnetBin())) return { skipped: true, why: 'no .NET SDK here: Edit Mode runs the sim\'s tests in the editor' };
  const r = runSim(dir, { log: () => {} });
  if (!r.ok) return { ok: false, total: r.total, why: some(r.problems || []) };
  at.counts.sim = { total: r.total, passed: r.passed, skipped: r.skipped };
  const more = skipsMore(at, 'sim', at.counts.sim, () => targetSim(at));
  if (more) return { ok: false, total: r.total, why: more };
  // Every rules gate too: a rule that changed without anyone meaning it passes every test nobody wrote for it. A game from
  // before these gates has no program that plays them (one that had it cannot lose it: takenAway).
  if (!fs.existsSync(path.join(dir, 'tools', 'SimCli', 'Play.cs'))) {
    return { ok: true, total: r.total, why: 'no tools/SimCli/Play.cs: no game was played' };
  }
  let { total } = r;
  for (const gate of Object.keys(JUDGES)) {
    if (gate === 'golden' && !fs.existsSync(path.join(dir, GOLDEN))) continue;
    const played = simGate(gate, dir, { env });
    total += played.games.length;
    if (!played.ok) return { ok: false, total, why: `${gate}: ${some(played.problems)}` };
  }
  return { ok: true, total };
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
  const failures = (r.results?.failures || []).map((f) => f.name);
  if (!r.ok) return { ok: false, ...(r.busy ? { kind: 'refused' } : {}), total: r.results?.total, failures, why: some(r.problems || []) };
  const { total = 0, passed = 0, skipped = 0 } = r.results || {};
  if (!args.length) at.counts[platform] = { total, passed, skipped };
  const more = args.length ? '' : skipsMore(at, platform, at.counts[platform]);
  return { ok: !more, total, failures, why: more };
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

export const STAGES = Object.freeze({ static: staticStage, sim: simStage, holdout: holdoutStage, validators: validatorStage,
  edit: editStage, play: playStage, build: buildStage });
