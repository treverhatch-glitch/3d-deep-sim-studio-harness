/**
 * qa/selftest-w6-culprit.mjs — W6.d instant single-culprit eject (harness/culprit.mjs, engine-steps.mjs stepInput and
 * redWaitMin) and W6.e lane and group pre-verification (harness/pre-verify.mjs). The culprit checks are pure; the group
 * and lane checks build small git repos under tmpRoot and use a stand-in test runner (node with an .mjs file).
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x).slice(0, 1200);

export async function selftest({ dir, report, tmpRoot }) {
  const mod = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  try { await culpritChecks(mod, report); } catch (e) { report('W6-4: the culprit checks crashed', false, String(e?.stack || e)); }
  const T = path.join(tmpRoot, `w6c-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  try { await groupChecks(mod, report, T); } catch (e) { report('W6-5: the group checks crashed', false, String(e?.stack || e)); }
  try { await laneChecks(mod, report, T); } catch (e) { report('W6-5b: the lane checks crashed', false, String(e?.stack || e)); }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}

/** The steps a round takes from its first red, with the outcomes `outcome(step)` gives each run. */
function pathOf({ nextStep, stepInput }, { cfg, lanes, F, owners, guilty = true, outcome = () => 'red' }) {
  const results = [{ kind: 'land', group: lanes.slice(), status: 'red', failures: F }];
  const steps = [];
  let own;
  for (let i = 0; i < 12; i += 1) {
    const st = nextStep(stepInput({ cfg, lanes, results, owners: own, live: { byNameOk: true, guilty, flaky: () => false } }));
    steps.push(st.step);
    if (st.step === 'owners') { own = owners; continue; }
    if (['own', 'handback', 'next-round', 'wait-target', 'done'].includes(st.step)) return { steps, last: st };
    if (st.step === 'ties') return { steps, last: st };
    results.push({ kind: st.step, group: st.group || [], status: outcome(st), failures: F, byName: Boolean(st.byName), ...(st.check ? { check: true } : {}) });
  }
  return { steps, last: null };
}

async function culpritChecks(mod, report) {
  const { instantCulprit } = await mod('culprit.mjs');
  const steps = await mod('engine-steps.mjs');
  const { redWaitMin } = steps;
  const cfg = { overseerWindowMin: 5 };
  const lanes = ['L1', 'L2', 'L3'];
  // File proof: L2 changed the class file of every failing test (250: past the ownership cap of 200).
  const many = Array.from({ length: 250 }, (_, i) => `Game.Combat.DamageTests.Case${i}`);
  const fileOwners = Object.fromEntries(many.map((t) => [t, ['L2']]));
  const fc = instantCulprit({ tests: many, lanes, owners: fileOwners });
  const fw = redWaitMin({ cfg, owners: fileOwners, tests: many, lanes });
  report('W6-4: file proof: one lane owns every failing test: instantCulprit names it, redWaitMin is 0 (no overseer window)',
    fc?.lane === 'L2' && fc.proof === 'file' && fw === 0, J({ fc, fw }));
  // Namespace proof: no file owner; only L2's changes declare the failing tests' namespace.
  const F = ['Game.Combat.DamageTests.Hits', 'Game.Combat.DamageTests.Crits'];
  const facts = { namespaces: { L1: ['Game.Shop'], L2: ['Game.Combat'], L3: [] }, files: { L1: ['Src/Shop.cs'], L2: ['Src/Combat/Damage.cs'], L3: ['Docs/a.md'] } };
  const nsOwners = Object.defineProperty({ [F[0]]: [], [F[1]]: [] }, 'facts', { value: facts });
  const nc = instantCulprit({ tests: F, lanes, owners: {}, ...facts });
  const nw = redWaitMin({ cfg, owners: nsOwners, tests: F, lanes });
  report('W6-4: namespace proof: instantCulprit names the one lane whose changes declare the namespace, redWaitMin is 0',
    nc?.lane === 'L2' && nc.proof === 'namespace' && nw === 0, J({ nc, nw }));
  // A file proof takes the owner path; a namespace tie is left to the evidence step, which names the file that ties them.
  const ownF = { [F[0]]: ['L2'], [F[1]]: ['L2'] };
  const pn = pathOf(steps, { cfg, lanes, F, owners: nsOwners, outcome: (st) => (st.step === 'probe' ? 'pass' : 'red') });
  report('W6-4: a namespace tie goes to the ties step (the evidence path), with no bisect and no wait for the target',
    pn.steps.includes('ties') && !pn.steps.some((s) => ['bisect', 'wait-target', 'owner-alone'].includes(s)), J(pn));
  const p = pathOf(steps, { cfg, lanes, F, owners: ownF, outcome: (st) => (st.step === 'probe' ? 'pass' : 'red') });
  const bad = p.steps.filter((s) => ['ties', 'bisect', 'apart', 'without', 'wait-target'].includes(s));
  report('W6-4: the decision path goes to the owner\'s run alone by name (and the target check) and its hold: no window, no ties, no bisect',
    !bad.length && p.steps.includes('owner-alone') && p.last?.step === 'own' && J(p.last.lanes) === J(['L2']) && p.last.proof === 'alone', J(p));
  const p2 = pathOf(steps, { cfg, lanes, F, owners: ownF, guilty: false });
  report('W6-4: without the guilty rule the owner path holds the culprit at once',
    p2.last?.step === 'own' && J(p2.last.lanes) === J(['L2']) && !p2.steps.some((s) => ['ties', 'bisect'].includes(s)), J(p2));
  // 10 lanes, 500 failing tests in 10 namespaces, one lane declares them all.
  const L10 = Array.from({ length: 10 }, (_, i) => `L${i}`);
  const big = Array.from({ length: 500 }, (_, i) => `Game.Sys${i % 10}.Tests${i % 7}.Case${i}`);
  const ns10 = Object.fromEntries(L10.map((x, i) => [x, i === 4 ? ['Game.Sys0', 'Game.Sys1', 'Game.Sys2', 'Game.Sys3', 'Game.Sys4', 'Game.Sys5', 'Game.Sys6', 'Game.Sys7', 'Game.Sys8', 'Game.Sys9'] : [`Other.M${i}`]]));
  const files10 = Object.fromEntries(L10.map((x) => [x, Array.from({ length: 50 }, (_, k) => `Src/${x}/f${k}.cs`)]));
  const t0 = performance.now();
  const tc = instantCulprit({ tests: big, lanes: L10, owners: {}, namespaces: ns10, files: files10 });
  const ms = performance.now() - t0;
  report('W6-4: the decision is timed: under 1 s for a 10-lane batch with 500 failing tests', tc?.lane === 'L4' && ms < 1000, J({ tc, ms }));
  // Two candidates: L1 also declares a namespace around the tests'.
  const two = { namespaces: { L1: ['Game'], L2: ['Game.Combat'], L3: [] }, files: facts.files };
  const twoOwners = Object.defineProperty({ [F[0]]: [], [F[1]]: [] }, 'facts', { value: two });
  const tw = redWaitMin({ cfg, owners: twoOwners, tests: F, lanes });
  const tp = pathOf(steps, { cfg, lanes, F, owners: twoOwners });
  report('W6-4: two candidate lanes: null, the window opens and the search goes on as today',
    instantCulprit({ tests: F, lanes, owners: {}, ...two }) === null && tw === 5 && tp.last?.step === 'ties', J({ tw, tp }));
  const fl = redWaitMin({ cfg: { ...cfg, flakyTests: [F[0]] }, owners: nsOwners, tests: F, lanes });
  report('W6-4: a flaky-listed failing test: null and the window opens',
    instantCulprit({ tests: F, lanes, owners: {}, ...facts, flaky: [F[0]] }) === null && fl === 5, J({ fl }));
  const off = { ...cfg, instantCulprit: false };
  const ow = redWaitMin({ cfg: off, owners: nsOwners, tests: F, lanes });
  const op = pathOf(steps, { cfg: off, lanes, F, owners: nsOwners });
  report('W6-4: engines.<x>.instantCulprit false: today\'s path (the window opens, the ties are looked for)',
    ow === 5 && op.last?.step === 'ties' && instantCulprit({ tests: F, lanes, owners: {}, ...facts, on: false }) === null, J({ ow, op }));
  const shared = { ...facts, files: { ...facts.files, L1: ['Src/Combat/Damage.cs'] } };
  report('W6-4: a test nobody is tied to, or a file the culprit shares with another lane: null',
    instantCulprit({ tests: [...F, 'Game.Ui.MenuTests.Opens'], lanes, owners: {}, ...facts }) === null
      && instantCulprit({ tests: F, lanes, owners: {}, ...shared }) === null);
}

const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const g = (cwd, ...a) => {
  const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...ident } });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`);
  return String(r.stdout).trim();
};
const put = (R, rel, text) => { fs.mkdirSync(path.dirname(path.join(R, rel)), { recursive: true }); fs.writeFileSync(path.join(R, rel), text); };

/** A repo with main and one branch per lane: lanes { name: { file: text } }. */
function repoWith(T, name, base, lanes) {
  const R = path.join(T, name);
  fs.mkdirSync(R, { recursive: true });
  g(R, 'init', '-q', '-b', 'main'); g(R, 'config', 'core.autocrlf', 'false');
  for (const [f, t] of Object.entries(base)) put(R, f, t);
  g(R, 'add', '-A'); g(R, 'commit', '-qm', 'base');
  for (const [br, files] of Object.entries(lanes)) {
    g(R, 'checkout', '-q', '-b', br, 'main');
    for (const [f, t] of Object.entries(files)) put(R, f, t);
    g(R, 'add', '-A'); g(R, 'commit', '-qm', br);
  }
  g(R, 'checkout', '-q', 'main');
  return R;
}

async function groupChecks(mod, report, T) {
  const { preVerifyGroup } = await mod('pre-verify.mjs');
  const ut = await mod('unity-train.mjs');
  const lines = Array.from({ length: 20 }, (_, i) => `line ${i}`);
  const at = (k) => lines.map((l, i) => (i === k[0] ? k[1] : l)).join('\n');
  const R = repoWith(T, 'group', { 'shared.txt': `${lines.join('\n')}\n`, 'other.txt': `${lines.join('\n')}\n` }, {
    a: { 'shared.txt': `${at([1, 'A'])}\n` }, b: { 'shared.txt': `${at([15, 'B'])}\n` }, c: { 'shared.txt': `${at([1, 'C'])}\n` },
    d: { 'other.txt': `${at([1, 'D'])}\n` }, e: { 'other.txt': `${at([15, 'E'])}\n` },
  });
  const root = path.join(T, 'studio-g');
  const q = (ls) => ls.map((x, i) => ({ task: `T-${x}`, branch: x, agent: 'x', at: `2026-01-01T00:0${i}:00Z` }));
  let chains = 0;
  const taken = [];
  const deps = (cfg = {}) => ({
    settings: { repo: R, target: 'main', cfg }, train: ut,
    chain: (r, tip, ls) => { chains += 1; return ut.chainOnTarget(r, tip, ls, 'pre-verify', 'unity', { union: [] }); },
    takeOut: (lane, why, files, w) => { taken.push({ task: lane.task, why, files, with: w }); },
  });
  const r1 = await preVerifyGroup({ root, engine: 'unity', lanes: q(['a', 'b', 'c']), deps: deps() });
  const t = taken[0];
  report('W6-5: a shared-file group of three with two in conflict: the newest conflicting lane is taken out with the files, before any train',
    taken.length === 1 && t.task === 'T-c' && J(t.files) === J(['shared.txt']) && J(t.with) === J(['T-a', 'T-b'])
      && /conflicts with T-a/.test(t.why) && r1.out.length === 1 && chains === 1, J({ taken, r1 }));
  const r2 = await preVerifyGroup({ root, engine: 'unity', lanes: q(['a', 'b', 'c']), deps: deps() });
  report('W6-5: the group result is kept by target tip and heads: a second call merges nothing again',
    chains === 1 && r2.groups[0]?.cached === true && taken.length === 1, J({ chains, r2 }));
  const r3 = await preVerifyGroup({ root, engine: 'unity', lanes: q(['d', 'e']), deps: deps() });
  report('W6-5: a shared-file group that merges cleanly is left alone', chains === 2 && r3.groups.length === 1 && !r3.out.length && taken.length === 1, J(r3));
  const r4 = await preVerifyGroup({ root: path.join(T, 'studio-g2'), engine: 'unity', lanes: q(['a', 'b', 'c']), deps: deps({ preVerify: false }) });
  report('W6-5: engines.<x>.preVerify false does nothing', chains === 2 && !r4.groups.length && taken.length === 1, J(r4));
}

async function laneChecks(mod, report, T) {
  const { preVerifyLane } = await mod('pre-verify.mjs');
  const ut = await mod('unity-train.mjs');
  const test = (bug) => `namespace Game.Tests { public class ShopTests { void Buys() {} } }\n// ${bug}\n`;
  const R = repoWith(T, 'lane', { 'README.md': 'x\n' }, {
    red: { 'Tests/ShopTests.cs': test('BUG') }, green: { 'Tests/ShopTests.cs': test('ok') }, infra: { 'Tests/ShopTests.cs': test('HANG') },
  });
  // The stand-in runner: red when the tree's test file says BUG, no verdict when it says HANG.
  const stand = path.join(T, 'stand-in.mjs');
  fs.writeFileSync(stand, `import { spawnSync } from 'node:child_process';
const [repo, sha] = process.argv.slice(2);
const r = spawnSync('git', ['show', sha + ':Tests/ShopTests.cs'], { cwd: repo, encoding: 'utf8', windowsHide: true });
const t = r.status === 0 ? r.stdout : '';
console.log(JSON.stringify(t.includes('BUG') ? { status: 'red', failures: ['Game.Tests.ShopTests.Buys'] } : t.includes('HANG') ? { status: 'timeout', why: 'timed out' } : { status: 'pass' }));
`);
  const run = ({ sha }) => JSON.parse(spawnSync(process.execPath, [stand, R, sha], { encoding: 'utf8', windowsHide: true, timeout: 60000 }).stdout);
  const rules = { byName: { each: '{test}', join: '|', test: 'stand-in {filter}' } };
  const deps = { settings: { repo: R, target: 'main', cfg: {} }, train: ut, rules, run };
  const root = path.join(T, 'studio-l');
  const red = await preVerifyLane({ root, engine: 'unity', task: 'T-red', branch: 'red', deps });
  report('W6-5b: a lane whose own selected test is red (and green on the target alone) is not queued, with the names',
    red.verdict === 'red' && red.queue === false && J(red.failures) === J(['Game.Tests.ShopTests.Buys']) && /ShopTests\.Buys/.test(red.note), J(red));
  const green = await preVerifyLane({ root, engine: 'unity', task: 'T-green', branch: 'green', deps });
  report('W6-5b: a green lane is queued', green.verdict === 'pass' && green.queue === true && J(green.ran) === J(['own tests by name']), J(green));
  const infra = await preVerifyLane({ root, engine: 'unity', task: 'T-infra', branch: 'infra', deps });
  report('W6-5b: no verdict (a timeout): queued as before, with a note', infra.verdict === 'none' && infra.queue === true && /no verdict/.test(infra.note), J(infra));
  const off = await preVerifyLane({ root, engine: 'unity', task: 'T-red', branch: 'red', deps: { ...deps, settings: { ...deps.settings, cfg: { preVerify: false } } } });
  report('W6-5b: engines.<x>.preVerify false: not run, queued', off.verdict === 'off' && off.queue === true, J(off));
  let ran = 0;
  const counted = { ...deps, run: (x) => { ran++; return run(x); } };
  const said = await preVerifyLane({ root, engine: 'unity', task: 'T-red', branch: 'red', deps: { ...counted, settings: { ...deps.settings, cfg: { queueTests: 'OFF ' } } } });
  const unset = await preVerifyLane({ root, engine: 'unity', task: 'T-green', branch: 'green', deps: counted });
  report('W6-5b: queueTests written "off" is the owner saying no tests at hand-in: no run, queued; left unset, pre-verify runs',
    said.verdict === 'off' && said.queue === true && /queueTests is "off"/.test(said.note) && unset.verdict === 'pass' && ran >= 1, J({ said, unset, ran }));
}
