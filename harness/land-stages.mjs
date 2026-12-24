/**
 * harness/land-stages.mjs — what harness/land.mjs runs on the merged commit. Each stage takes { root, engine, cfg, env, log,
 * dir (the project in the land's worktree), project (its path in the repository), base and head (the target's commit and the
 * merged one), target, counts (what each stage counted), quarantine } and answers { ok, why, failures, total, skipped, output, kind }.
 * Nothing is skipped without a reason. A stage that could not run ends the land as well (kind "refused": the machine is
 * busy; "error": the editor gave no answer), but is not called red: nobody's work failed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { protectedAtLand } from './base-judge.mjs';
import { git } from './helpers.mjs';
import { goldenEdits, GOLDEN, rebuilt, seenEdits, skipsMore, takenAway } from './land-kept.mjs';
import { holdoutStage } from './holdout-land.mjs';
import { settle } from './land-warm.mjs';
import { JUDGES, simGate } from './sim-gates.mjs';
import { editorOf } from './engines/editor.mjs';
import { projectOf } from './engines/project.mjs';

const some = (list, n = 5) => `${list.slice(0, n).join('; ')}${list.length > n ? `; and ${list.length - n} more` : ''}`;

function staticStage(at) {
  const { root, dir, engine } = at;
  const syntax = projectOf(engine)
    .syntax(dir)
    .problems.map((x) => `${x.file}:${x.line} ${x.what}`);
  const bare = projectOf(engine)
    .writeIds(dir, { check: true })
    .map(
      (f) =>
        `${f} has no .meta: every machine would give it another guid (open the project in the editor once, or ` +
        'node harness/engines/unity/meta.mjs <project>, and commit it)',
    );
  for (const x of [...goldenEdits(at), ...seenEdits(at)]) at.review.push(x);
  const refused = at.base === at.head ? '' : protectedAtLand({ code: root, dir: at.tree, main: root, base: at.base });
  if (refused) return { ok: false, why: refused };
  const { purity, stage } = editorOf(engine).statics;
  const problems = [...takenAway(at), ...rebuilt(at), ...purity(dir).problems, ...syntax, ...bare, ...stage(dir, { root }).problems];
  const said = [...new Set(problems)];
  return { ok: !said.length, why: some(said) };
}

/** The rules tests of the target itself, for a land whose lane skips some and whose target no land counted yet. */
function targetSim({ dir, base, head, engine }) {
  const go = (commit) => git(dir, 'checkout', '-q', '-f', '--detach', commit).status === 0;
  try {
    const r = go(base) ? editorOf(engine).sim(dir, { log: () => {} }) : null;
    return r?.total ? { total: r.total, passed: r.passed, skipped: r.skipped } : null;
  } finally {
    if (!go(head)) throw new Error(`the worktree could not go back to ${head}`);
  }
}

function simStage(at) {
  const { dir, env } = at;
  const { rules, sim, tests: own } = editorOf(at.engine);
  const lacks = rules.ready(env);
  if (lacks) return own.runRules ? { skipped: true, why: `${lacks}. ${own.runRules}` } : { ok: false, kind: 'error', why: lacks };
  const r = sim(dir, { log: () => {} });
  if (!r.ok) return { ok: false, total: r.total, why: some(r.problems || []) };
  at.counts.sim = { total: r.total, passed: r.passed, skipped: r.skipped };
  const more = skipsMore(at, 'sim', at.counts.sim, () => targetSim(at));
  if (more) return { ok: false, total: r.total, why: more };
  // Every rules gate too: a rule that changed without anyone meaning it passes every test nobody wrote for it. A game from
  // before these gates has no program that plays them (one that had it cannot lose it: takenAway).
  const none = rules.plays(dir);
  if (none) return { ok: true, total: r.total, why: none };
  let { total } = r;
  for (const gate of Object.keys(JUDGES)) {
    if (gate === 'golden' && !fs.existsSync(path.join(dir, GOLDEN))) continue;
    const played = simGate(gate, dir, { env });
    total += played.games.length;
    if (!played.ok) return { ok: false, total, why: `${gate}: ${some(played.problems)}` };
  }
  return { ok: true, total };
}

/** Only a cold editor may call a lane red: the open one is closed, and the rest of this land is cold. */
function leaveWarm(at, what, says) {
  at.log(`[land] ${what}: the open editor ${says}: a cold one judges`);
  editorOf(at.engine).warm.close({ root: at.root, env: at.env });
  at.warm = false;
}

/** The first look with the engine's own compiler: the project imports, its code compiles and every validator answers. */
function validatorStage(at) {
  const { root, engine, dir, env } = at;
  const ask = () => editorOf(engine).validators({ dir, root, engine, env, log: at.log });
  let r = ask();
  if (at.warm && !r.ok) {
    const red = r.ran;
    leaveWarm(at, 'validators', red ? `says red (${r.why})` : `gave no answer (${r.why})`);
    r = ask();
    if (r.ok && red) settle(root, engine, { apart: 'validators red' });
  }
  if (!r.ran) {
    const kind = /error CS\d+/.test(r.why) ? 'red' : /did not start|busy/.test(r.why) ? 'refused' : 'error';
    return { ok: false, kind, why: kind === 'red' ? r.why : `the validators did not run: ${r.why}` };
  }
  const failures = r.results.flatMap((v) => v.problems.map((x) => `${v.id}: ${x}`));
  if (!r.results.length) return { ok: false, why: 'the engine ran no validator' };
  return { ok: !failures.length, total: r.results.length, failures, why: some(failures) };
}

/** The open editor's answer, when there is one and it is green; whatever else it says, a cold editor judges. */
function warmTests(at, platform) {
  const w = editorOf(at.engine).warm.tests({ dir: at.dir, platform, root: at.root, filter: at.quarantine, env: at.env });
  if (w.ran && w.ok) return w;
  leaveWarm(at, platform, w.ran ? `says red (${some(w.problems)})` : `gave no answer (${w.why})`);
  return { ran: false, red: w.ran };
}

function tests(at, platform) {
  const warm = at.warm ? warmTests(at, platform) : null;
  if (!warm?.ran) {
    const r = coldTests(at, platform);
    if (r.ok && warm?.red) settle(at.root, at.engine, { apart: `${platform} red` });
    return r;
  }
  const { total, passed, skipped = 0 } = warm.results;
  if (!at.quarantine) at.counts[platform] = { total, passed, skipped };
  const more = at.quarantine ? '' : skipsMore(at, platform, at.counts[platform]);
  return { ok: !more, total, failures: [], why: more };
}

function coldTests(at, platform) {
  if (at.quarantine) at.log(`[land] left out of ${platform}: ${at.quarantine}`);
  const args = at.quarantine ? ['-testFilter', at.quarantine] : [];
  const allowEmpty = editorOf(at.engine).tests.allowEmpty(platform, { root: at.root });
  const r = editorOf(at.engine).tests.run(at.dir, platform, { extraArgs: args, allowEmpty, heavyRoot: at.root, log: at.log });
  const failures = (r.results?.failures || []).map((f) => f.name);
  if (!r.ok) return { ok: false, ...(r.busy ? { kind: 'refused' } : {}), total: r.results?.total, failures, why: some(r.problems || []) };
  const { total = 0, passed = 0, skipped = 0 } = r.results || {};
  if (!args.length) at.counts[platform] = { total, passed, skipped };
  const more = args.length ? '' : skipsMore(at, platform, at.counts[platform]);
  return { ok: !more, total, failures, why: more };
}

const editStage = (at) => tests(at, editorOf(at.engine).tests.names.edit);
const playStage = (at) => tests(at, editorOf(at.engine).tests.names.play);

function buildStage(at) {
  if (at.warm) editorOf(at.engine).warm.close({ root: at.root, env: at.env }); // it holds the project
  const r = editorOf(at.engine).build(at.dir, at.cfg.landBuild, { env: at.env, heavyRoot: at.root, log: at.log });
  const output = r.out && path.resolve(at.dir, editorOf(at.engine).outputOf(at.cfg.landBuild));
  return { ok: r.ok, why: some(r.problems || []), ...(r.ok ? { output } : {}) };
}

export const STAGES = Object.freeze({
  static: staticStage,
  sim: simStage,
  holdout: holdoutStage,
  validators: validatorStage,
  edit: editStage,
  play: playStage,
  build: buildStage,
});
