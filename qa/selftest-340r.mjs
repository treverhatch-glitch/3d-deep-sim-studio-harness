/**
 * qa/selftest-340r.mjs — 3.40 (r): a protected config change says what it does to test selection (rules shards kept,
 * the Play Mode focus) before it lands; one that takes the kept rules shards from more than 0 to 0 is held before the
 * applied-tree verify unless the proposal says "acceptFullRecheck". The report only reads (r8). One throwaway studio
 * (a copy of this repo, no owner key) and one throwaway engine repo with four shards and a hand-seeded rules cache.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, out, writeIn as write } from './kit.mjs';

export async function selftest340R({ dir, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const S = path.join(tmpRoot, `340r-studio-${process.pid}`);
  const E = path.join(tmpRoot, `340r-engine-${process.pid}`);
  fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
  const nm = path.join(dir, 'node_modules');
  if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch { /* none */ } }
  for (const x of ['.studio', 'studio/beta.json', 'studio/keys', 'studio/approvals', 'studio/delegation.json', 'studio/task-holds.json', 'studio-proposals', '.env']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  // The engine repo: four systems; its last commit changes only src/b (the "last landing").
  fs.mkdirSync(E, { recursive: true });
  for (const d of ['a', 'b', 'c', 'd']) write(E, `src/${d}/x.txt`, `${d}\n`);
  g(E, 'init', '-q', '-b', 'main'); g(E, 'add', '-A'); g(E, 'commit', '-qm', 'engine', '--no-verify');
  write(E, 'src/b/x.txt', 'b2\n'); g(E, 'add', '-A'); g(E, 'commit', '-qm', 'engine: b', '--no-verify');
  const map = (a = '^src/a/') => ['a', 'b', 'c', 'd'].map((d) => ({ match: d === 'a' ? a : `^src/${d}/`, filter: d.toUpperCase() }));
  const game = (over = {}) => ({ machine: { sampleSec: 1 }, engines: { unity: { land: 'land {branch}', target: 'main', gateWorktree: E, rules: { test: 'echo full', focus: { test: 'echo {filter}', map: map(), smoke: '' }, shards: { keep: 'reads' } }, play: { focus: { map: [{ match: '^src/a/', filter: 'PlayA' }], unmatched: 'full' } }, ...over } } });
  write(S, 'studio/game.json', `${JSON.stringify(game(), null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const BASE = out(g(S, 'rev-parse', 'HEAD')).trim();
  const evFile = path.join(S, '.studio', 'events-340r.jsonl');
  const evs = eventsOf(evFile);
  const env = { ...process.env, ...clean, ...ident, STUDIO_HOOKS_CHECK: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off', STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340r-${process.pid}.pem`), AGENT_EVENTS_FILE: evFile };
  const node = (args) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, encoding: 'utf8', env, timeout: 240000 });
  let n = 0;
  const probe = (code) => { const f = path.join(S, `.probe-340r-${++n}.mjs`); fs.writeFileSync(f, code); const r = node([f]); fs.rmSync(f, { force: true }); const l = String(r.stdout || '').trim().split('\n').filter((x) => x.startsWith('{')).pop(); try { return JSON.parse(l); } catch { return { raw: out(r).slice(-1500) }; } };
  const u = fileUrlOf(S);
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const cacheFile = path.join(S, '.studio', 'engine', 'unity-rules.json');
  const refs = () => out(g(E, 'for-each-ref')) + out(g(E, 'rev-parse', 'HEAD'));
  const sha = (f) => { try { return crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex'); } catch { return 'none'; } };

  const seedCode = (uu) => `import { rulesConfig, shardKeysAt, rulesFile } from ${uu('harness/engine-rules.mjs')}; import fs from 'node:fs'; import path from 'node:path'; import { spawnSync } from 'node:child_process';
const E = ${JSON.stringify(E)}; const root = process.cwd();
const cfg = rulesConfig('unity', { root, repo: E, ref: 'main' });
const tip = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: E, encoding: 'utf8' }).stdout.trim();
const tree = spawnSync('git', ['rev-parse', 'HEAD^{tree}'], { cwd: E, encoding: 'utf8' }).stdout.trim();
const keys = shardKeysAt({ repo: E, sha: tip, cfg, from: [E] });
const parts = {}; const partStats = {};
for (const [f, k] of Object.entries(keys)) { parts[k] = { status: 'pass', at: new Date().toISOString(), filter: f, seconds: 600, tree }; partStats[f] = { seconds: 600, at: new Date().toISOString(), runs: [600] }; }
fs.mkdirSync(path.dirname(rulesFile(root, 'unity')), { recursive: true });
fs.writeFileSync(rulesFile(root, 'unity'), JSON.stringify({ trees: {}, runs: [], parts, partStats }));
console.log(JSON.stringify({ n: Object.keys(keys).length }));`;

  // A fresh main (BASE, or BASE with another game.json), the proposal on it, the cache seeded: kept greens for every shard of the base config, or none.
  const setup = (task, changes, { kept = true, gameJson = null, extra = {} } = {}) => {
    g(S, 'checkout', '-q', 'main'); g(S, 'reset', '-q', '--hard', BASE);
    if (gameJson) { write(S, 'studio/game.json', `${JSON.stringify(gameJson, null, 2)}\n`); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'game', '--no-verify'); }
    write(S, `studio-proposals/${task}.json`, `${JSON.stringify({ changes, why: 'the selftest', ...extra }, null, 2)}\n`);
    g(S, 'add', '-A'); g(S, 'commit', '-qm', `${task}: lands`, '--no-verify');
    fs.rmSync(path.join(S, '.studio', 'engine'), { recursive: true, force: true });
    write(S, '.studio/train/unity-last.json', `${JSON.stringify({ landed: ['T-1'], at: '2026-12-01T00:00:00.000Z' })}\n`);
    if (kept) {
      const s = probe(seedCode(u));
      if (s.n !== 4) throw new Error(`the seed failed: ${J(s)}`);
    }
  };
  // Lands the proposal as the train does (harness/train.mjs applyLandedConfig, the real selection wiring unless `sel` replaces it).
  const land = (task, sel = '') => probe(`import { applyLandedConfig } from ${u('harness/train.mjs')}; import { selectionReport } from ${u('harness/engine-rules.mjs')}; import { spawnSync } from 'node:child_process';
const seen = { verify: 0, select: 0 };
const select = ${sel ? 'null' : '(e, b, a) => { seen.select += 1; return selectionReport(process.cwd(), e, { before: b, after: a }); }'};
const verify = () => { seen.verify += 1; return { ok: true, gates: ['stub'], ran: 1 }; };
const outs = applyLandedConfig(process.cwd(), 'main', [{ task: ${JSON.stringify(task)}, released: { by: 'pat' } }], { by: 'train', verify, ${sel ? '' : 'select,'} log: (m) => seen.log = (seen.log || '') + m + '\\n' });
const game = JSON.parse(spawnSync('git', ['show', 'main:studio/game.json'], { encoding: 'utf8' }).stdout);
console.log(JSON.stringify({ outs, seen, game }));`);
  const ev = (type, task) => evs().filter((e) => e.type === type && e.task === task).pop();
  const mapKey = 'engines.unity.rules.focus.map';
  const rekeyOne = [{ file: 'studio/game.json', set: { [mapKey]: map('^src/(a|b)/') } }];
  const rekeyAll = [{ file: 'studio/game.json', set: { 'engines.unity.rules.focus.test': 'echo -n {filter}' } }];

  // r1: one of four shards re-keyed
  setup('T-1', rekeyOne);
  const r1 = land('T-1');
  const e1 = ev('config.applied', 'T-1');
  const s1 = e1?.meta?.selection?.unity;
  await guard('3.40 (r1): a proposal that re-keys one of four shards: the report says 4 kept before, 3 after (and the minutes), the change lands, config.applied carries meta.selection, the train log says it in a sentence (fails on 3.3.1: no meta.selection)', () => [r1.outs?.[0]?.applied?.includes('studio/game.json') && r1.seen.verify === 1 && s1?.rules?.before?.kept === 4 && s1.rules.before.shards === 4 && s1.rules.after.kept === 3 && s1.rules.after.run === 1 && s1.rules.after.minutes === 10 && s1.zero === false && /rules: 4 of 4 kept now, 3 of 4 after this change, about 10 minutes more/.test(r1.seen.log || '') && r1.game.engines.unity.rules.focus.map[0].match === '^src/(a|b)/', J({ r1, s1 })]);

  // r2: every shard re-keyed: held before the verify
  setup('T-2', rekeyAll);
  const r2 = land('T-2');
  const h2 = ev('config.held', 'T-2');
  await guard('3.40 (r2): a proposal that re-keys every shard (4 kept before, 0 after) is held before the applied-tree verify runs (0 verify runs), config.held names the reason, the minutes and how to accept, main\'s studio/game.json is unchanged (fails on 3.3.1: verify ran, applied)', () => [r2.seen.verify === 0 && r2.outs?.[0]?.held?.some((h) => h.file === 'studio/game.json' && /kept rules shards to 0/.test(h.why) && /about 40 minutes/.test(h.why) && /acceptFullRecheck/.test(h.why)) && r2.game.engines.unity.rules.focus.test === 'echo {filter}' && h2?.meta?.selection?.unity?.zero === true, J({ r2, h2: h2?.meta })]);

  // r3: the same with acceptFullRecheck
  setup('T-3', rekeyAll, { extra: { acceptFullRecheck: 'the shard command changes on purpose' } });
  const r3 = land('T-3');
  const e3 = ev('config.applied', 'T-3');
  await guard('3.40 (r3): the same proposal with "acceptFullRecheck" lands: the applied-tree verify ran (1), main has the change, config.applied carries the acceptance and the selection', () => [r3.seen.verify === 1 && r3.outs?.[0]?.applied?.includes('studio/game.json') && r3.game.engines.unity.rules.focus.test === 'echo -n {filter}' && e3?.meta?.acceptFullRecheck === 'the shard command changes on purpose' && e3.meta.selection?.unity?.zero === true, J({ r3, e3: e3?.meta })]);

  // r4: no kept greens before
  setup('T-4', rekeyAll, { kept: false });
  const r4 = land('T-4');
  const e4 = ev('config.applied', 'T-4');
  await guard('3.40 (r4): no kept greens before (a fresh cache): 0 before is not a drop: reported (0 of 4, 0 of 4), not held, the verify ran', () => [r4.seen.verify === 1 && r4.outs?.[0]?.applied?.includes('studio/game.json') && e4?.meta?.selection?.unity?.rules?.before?.kept === 0 && e4.meta.selection.unity.zero === false, J({ r4, e4: e4?.meta })]);

  // r5: no engines key
  setup('T-5', [{ file: 'studio/game.json', set: { 'machine.sampleSec': 2 } }]);
  const r5 = land('T-5');
  const e5 = ev('config.applied', 'T-5');
  await guard('3.40 (r5): a proposal that touches no engines key: select is never called (no added work), no meta.selection, the verify count is as before (1)', () => [r5.seen.select === 0 && r5.seen.verify === 1 && r5.outs?.[0]?.applied?.includes('studio/game.json') && e5 && !('selection' in (e5.meta || {})), J({ r5, e5: e5?.meta })]);

  // r6: the report cannot be computed
  const gone = game(); gone.engines.unity.gateWorktree = path.join(tmpRoot, `340r-missing-${process.pid}`);
  setup('T-6', rekeyAll, { gameJson: gone });
  const r6 = land('T-6');
  const e6 = ev('config.applied', 'T-6');
  await guard('3.40 (r6): the engine repo path is missing: not held, selection.notComputed says why, the change lands as part G lands it (the verify ran)', () => [r6.seen.verify === 1 && r6.outs?.[0]?.applied?.includes('studio/game.json') && /repo was not found/.test(e6?.meta?.selection?.unity?.notComputed || '') && /not computed/.test(r6.seen.log || ''), J({ r6, e6: e6?.meta })]);

  // r7: the command
  setup('T-7', rekeyAll);
  const pf = path.join(tmpRoot, `340r-prop-${process.pid}.json`);
  fs.writeFileSync(pf, `${JSON.stringify({ changes: rekeyOne, why: 'the selftest' })}\n`);
  const c1 = node(['harness/engine.mjs', 'config-diff', pf]);
  const c2 = node(['harness/engine.mjs', 'config-diff', 'T-7']);
  const c3 = node(['harness/engine.mjs', 'config-diff', 'T-nope']);
  await guard('3.40 (r7): `engine -- config-diff` prints the report for a proposal file (exit 0) and for a task id on main (exit 1: it drops the kept shards to 0); an unknown id is a usage error (exit 2)', () => [c1.status === 0 && /4 of 4 kept now, 3 of 4 after/.test(out(c1)) && c2.status === 1 && /0 of 4 after/.test(out(c2)) && /acceptFullRecheck/.test(out(c2)) && c3.status === 2, J({ c1: [c1.status, out(c1).slice(-500)], c2: [c2.status, out(c2).slice(-500)], c3: [c3.status, out(c3).slice(-300)] })]);

  // r8: nothing is written
  const before = { cache: sha(cacheFile), refs: refs(), tree: out(g(S, 'status', '--porcelain')) };
  node(['harness/engine.mjs', 'config-diff', pf]); node(['harness/engine.mjs', 'config-diff', 'T-7']);
  const after = { cache: sha(cacheFile), refs: refs(), tree: out(g(S, 'status', '--porcelain')) };
  await guard('3.40 (r8): the report writes nothing: the rules cache file\'s bytes, the engine repo\'s refs and the studio\'s working tree are the same after two config-diff runs', () => [before.cache !== 'none' && before.cache === after.cache && before.refs === after.refs && before.tree === after.tree, J({ before, after })]);

  // r9: play
  setup('T-9', [{ file: 'studio/game.json', set: { 'engines.unity.play.focus.map': [{ match: '^src/a/', filter: 'PlayA' }, { match: '^src/b/', filter: 'PlayB' }] } }]);
  const r9 = land('T-9');
  const p9 = ev('config.applied', 'T-9')?.meta?.selection?.unity?.play;
  await guard('3.40 (r9): play: the last landing\'s path has no map entry under the old play.focus (full) and one under the new (focus, 1 filter): the report shows the mode change', () => [p9?.before?.mode === 'full' && p9.after?.mode === 'focus' && p9.after.filters === 1 && /T-1/.test(p9.source || ''), J({ p9, r9: r9.outs })]);

  // r10: a real merge train (as qa/selftest-340g.mjs g16..g18) on the unit's own copy, with an engine whose shards are all kept.
  const D = dir;
  const tev = path.join(D, '.studio', 'events-340r-train.jsonl');
  const te = { ...clean, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_GAME: 'demo', STUDIO_REACHABILITY: 'off', STUDIO_DONE_NOOP: 'allow', STUDIO_HOOKS_CHECK: 'on', STUDIO_LANE_LIVE_MIN: '0', STUDIO_OWNER_KEY: env.STUDIO_OWNER_KEY, AGENT_EVENTS_FILE: tev, ...ident };
  const tevs = eventsOf(tev);
  for (const x of ['.studio', 'studio/beta.json', 'studio/keys', 'studio/approvals', 'studio-proposals', 'studio/task-holds.json', '.env']) fs.rmSync(path.join(D, x), { recursive: true, force: true });
  write(D, '.studio/events-340r-train.jsonl', '');
  write(D, 'studio/gates.json', `${JSON.stringify({ gates: [
    { id: 'protected', command: 'node qa/protected-check.mjs', required: true, lite: true },
    { id: 'game', command: 'node harness/game-gates.mjs', required: true, lite: true, cache: false },
  ] }, null, 2)}\n`);
  write(D, 'game/demo/studio.gates.json', `${JSON.stringify({ gates: [{ id: 'check', command: 'node game/demo/check.mjs' }] }, null, 2)}\n`);
  write(D, 'game/demo/check.mjs', "console.log('demo ok');\n");
  write(D, 'studio/game.json', `${JSON.stringify(game(), null, 2)}\n`);
  const gd = (...a) => g(D, ...a);
  gd('init', '-q', '-b', 'main'); gd('add', '-A'); gd('commit', '-qm', 'studio', '--no-verify'); gd('config', 'core.hooksPath', 'scripts/hooks');
  const laneProbe = path.join(tmpRoot, `lane-340r-${process.pid}.mjs`);
  fs.writeFileSync(laneProbe, `import { createLaneCopy } from ${fileUrlOf(D)('harness/worktree.mjs')};\nconsole.log(JSON.stringify(createLaneCopy(process.argv[2], { task: process.argv[3] })));\n`);
  const sh = (cwd, cmd, e) => spawnSync(cmd, { shell: true, windowsHide: true, cwd, encoding: 'utf8', env: e, timeout: 600000 });
  const tlane = (agent, title, files) => {
    const id = (out(sh(D, `node harness/task.mjs add "${title}" --role builder --priority P1`, te)).match(/"id": "(T-\d+)"/) || [])[1];
    sh(D, `node "${laneProbe}" ${agent} ${id}`, te);
    const ld = path.join(D, '.lanes', agent);
    const as = { ...te, STUDIO_MAIN_ROOT: D, STUDIO_LOCK_OWNER: agent };
    sh(ld, `node harness/task.mjs start ${id} --agent ${agent}`, as);
    for (const [rel, text] of Object.entries(files(id))) write(ld, rel, text);
    g(ld, 'add', '-A');
    spawnSync('git', ['commit', '-q', '-m', `${id}: ${title}`], { windowsHide: true, cwd: ld, encoding: 'utf8', env: { ...process.env, ...as } });
    sh(ld, `node harness/task.mjs done ${id} --agent ${agent} --train`, as);
    return id;
  };
  const prop = (id, extra = {}) => ({ [`studio-proposals/${id}.json`]: `${JSON.stringify({ changes: rekeyAll, why: 'the selftest', ...extra }, null, 2)}\n` });
  const runT = () => sh(D, 'node harness/task.mjs train --by tester', te);
  const person = { ...te, STUDIO_LOCK_OWNER: '' };
  const verifies = (t) => Number((out(t).match(/with (\d+) verify run\(s\)/) || [])[1]);
  const onMain = (rel) => gd('cat-file', '-e', `main:${rel}`).status === 0;
  const testOf = () => { try { return JSON.parse(gd('show', 'main:studio/game.json').stdout).engines.unity.rules.focus.test; } catch { return null; } };
  fs.mkdirSync(path.join(D, '.studio', 'train'), { recursive: true });
  const seeded = spawnSync(process.execPath, [(() => { const f = path.join(D, '.seed-340r.mjs'); fs.writeFileSync(f, seedCode(fileUrlOf(D))); return f; })()], { windowsHide: true, cwd: D, encoding: 'utf8', env: te });
  fs.rmSync(path.join(D, '.seed-340r.mjs'), { force: true });
  tlane('plain-r', 'Docs: plain', () => ({ 'docs/r10a.md': '# r10a\n' }));
  const nPlain = verifies(runT());
  const l1 = tlane('cfg-r1', 'Docs: shard command', (id) => ({ 'docs/r10b.md': '# r10b\n', ...prop(id) }));
  runT();
  sh(D, `node harness/task.mjs train release ${l1} --by Dana`, person);
  const t1 = runT();
  const h1 = tevs().filter((e) => e.type === 'config.held' && e.task === l1).pop();
  const cmdHeld = h1?.meta?.selection?.unity;
  await guard('3.40 (r10): through a real train, a released lane whose protected game.json proposal re-keys every kept shard: its code lands, config.held carries meta.selection and the acceptFullRecheck instruction, no applied-tree verify ran for it (the same verify count as a train with no proposal), main\'s studio/game.json is unchanged', () => [seeded.status === 0 && onMain('docs/r10b.md') && cmdHeld?.zero === true && cmdHeld.rules.before.kept === 4 && cmdHeld.rules.after.kept === 0 && /acceptFullRecheck/.test(JSON.stringify(h1?.meta?.held || [])) && verifies(t1) === nPlain && testOf() === 'echo {filter}', J({ seeded: out(seeded).slice(-300), nPlain, v1: verifies(t1), h1: h1?.meta, t1: out(t1).slice(-800) })]);
  // The held proposal on main now carries the acceptance (a person adds it, as the held message says); `train config` lands it.
  const pf1 = path.join(D, 'studio-proposals', `${l1}.json`);
  const doc1 = JSON.parse(gd('show', `main:studio-proposals/${l1}.json`).stdout);
  write(D, `studio-proposals/${l1}.json`, `${JSON.stringify({ ...doc1, acceptFullRecheck: 'the shard command changes on purpose' }, null, 2)}\n`);
  gd('add', '-A'); gd('commit', '-qm', `${l1}: accept the full recheck`, '--no-verify');
  const tc = sh(D, `node harness/task.mjs train config ${l1} --by Dana`, person);
  const a1 = tevs().filter((e) => e.type === 'config.applied' && e.task === l1).pop();
  await guard('3.40 (r10b): with "acceptFullRecheck" on the held proposal, `train config` lands it: config.applied carries the selection and the acceptance, the applied-tree verify ran, main has the change', () => [testOf() === 'echo -n {filter}' && a1?.meta?.acceptFullRecheck === 'the shard command changes on purpose' && a1.meta.selection?.unity?.zero === true && a1.meta.verify?.ran >= 1, J({ tc: out(tc).slice(-800), a1: a1?.meta, pf1 })]);

  for (const x of [S, E]) { try { fs.rmSync(x, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* best effort */ } }
}
