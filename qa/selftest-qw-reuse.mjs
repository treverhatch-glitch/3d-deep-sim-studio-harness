// Quick Wins v2: keep green results on a shrink-only restart (H-1216e+), a deterministic compile key that never fails in
// silence (U-1217b), and one compile per tree between the compile check and the land run (U-1217m).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const gitIn = (cwd, ...a) => spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true,
  env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });

export async function selftest({ dir, report, tmpRoot, root }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const R = await imp('restart-reuse.mjs').catch((e) => ({ loadError: e }));
  const C = await imp('compile-reuse.mjs');
  const X = await imp('train-extra2.mjs');
  const L = await imp('land-contract.mjs');
  const T = await imp('train-restart.mjs');
  const S = await imp('rules-skip.mjs');
  const base = root || process.env.UNIT_ROOT || dir;
  const fx = JSON.parse(fs.readFileSync(path.join(base, 'studio', 'handoff', 'replay', 'restart-080051-093622.json'), 'utf8'));
  const has = (f) => typeof R[f] === 'function';
  report('QW-H1216e: the pure restart module loads with its functions', !R.loadError
    && ['restartShape', 'computeReusableParts', 'partReadsOf', 'buildCompileKey', 'sameButLoose'].every(has), String(R.loadError || ''));
  if (R.loadError) return;

  // ---- H-1216e+: the recorded replay 080051 -> 093622 ----
  const shape = R.restartShape({ parent: fx.parent, current: fx.restart });
  report('QW-H1216e: replay: the restart is proven shrink-only from recorded heads and removes exactly the two ejected lanes',
    shape.reuse && shape.reason === 'shrink_only' && shape.removed.map((l) => l.task).join() === fx.expect.removedLanes.join(), JSON.stringify(shape));
  const parts = fx.parentParts.map((p) => ({ ...p, reads: R.partReadsOf(fx.rules, p.id) }));
  const plan = R.computeReusableParts({ shape, parts, removedFiles: fx.removedFiles, notLoose: R.notLooseOf(fx.rules) });
  const kept = plan.kept.rules;
  const same = new Set(fx.expect.recordedSameReads);
  report('QW-H1216e: replay: kept > 0 rules parts, and every kept part is one the restart\'s own read check found untouched',
    plan.reuse && kept.length > 0 && kept.every((id) => same.has(id)), `kept ${kept.length}: ${kept.filter((id) => !same.has(id)).join(' | ')}`);
  const missed = fx.expect.recordedTouched.filter((id) => !plan.rerun.rules.includes(id));
  const notGreen = fx.parentParts.filter((p) => p.status !== 'pass').map((p) => p.id);
  report('QW-H1216e: replay: every part that reads a removed lane\'s file, and every part not green in the parent, runs again',
    missed.length === 0 && notGreen.every((id) => plan.rerun.rules.includes(id)) && plan.rerun.rules.length < parts.length / 4,
    JSON.stringify({ missed, rerun: plan.rerun.rules.length }));
  const k = fx.keys['FullyQualifiedName~Academy'];
  report('QW-H1216e: replay: the restart\'s key differs from the parent\'s only in its loose-files part (why 093622 kept 0); another part differing is not carried',
    R.sameButLoose(k.parent, k.restart) && k.parent !== k.restart && !R.sameButLoose(k.parent, k.restart.replace(/in:[0-9a-f]+/, 'in:000000000000')), JSON.stringify(k));
  const m = R.modelledSaving(plan, Object.fromEntries(fx.parentParts.map((p) => [p.id, p.seconds])));
  report('QW-H1216e: replay: minutes from recorded part times are labelled a model, never measured',
    m.label === 'modelled from recorded part times' && m.keptSeconds > 0, JSON.stringify(m));

  // ---- H-1216e+: what turns reuse off ----
  const extra = { task: 'T-9', head: 'a'.repeat(40) };
  const add = R.restartShape({ parent: fx.parent, current: { ...fx.restart, lanes: [...fx.restart.lanes, extra] } });
  const chg = R.restartShape({ parent: fx.parent, current: { ...fx.restart, lanes: fx.restart.lanes.map((l, i) => (i ? l : { ...l, head: 'b'.repeat(40) })) } });
  const moved = R.restartShape({ parent: fx.parent, current: { ...fx.restart, target: 'c'.repeat(40) } });
  const noHead = R.restartShape({ parent: fx.parent, current: { ...fx.restart, lanes: fx.restart.lanes.map((l) => ({ task: l.task })) } });
  const offPlan = R.computeReusableParts({ shape: add, parts, removedFiles: fx.removedFiles });
  report('QW-H1216e: an added lane or a changed head forces reuse false (non_shrink_restart) and keeps nothing; a moved target or no heads too',
    !add.reuse && add.reason === 'non_shrink_restart' && !chg.reuse && chg.reason === 'non_shrink_restart' && chg.changed.join() === 'T-1547'
      && !moved.reuse && moved.reason === 'target_moved' && noHead.reason === 'heads_unrecorded'
      && offPlan.kept.rules.length === 0 && offPlan.reason === 'non_shrink_restart', JSON.stringify({ add, chg, moved: moved.reason, noHead: noHead.reason }));
  const fc = R.computeReusableParts({ shape, parts: [{ id: 'a', kind: 'rules', status: 'pass', reads: null },
    { id: 'b', kind: 'rules', status: 'pass', reads: { include: [] } }, { id: 'c', kind: 'rules', status: 'pass', reads: { include: ['(bad'] } },
    { id: 'd', kind: 'rules', status: 'pass', reads: { include: ['^Other/'] } }], removedFiles: ['Src/x.cs'] });
  const unknownFiles = R.computeReusableParts({ shape, parts: [{ id: 'd', kind: 'rules', status: 'pass', reads: { include: ['^Other/'] } }], removedFiles: [], filesComplete: false });
  report('QW-H1216e: fail closed: no read set, an empty include list or an unreadable pattern reads everything; unknown removed files keep nothing',
    fc.rerun.rules.join() === 'a,b,c' && fc.kept.rules.join() === 'd' && !unknownFiles.reuse && unknownFiles.reason === 'removed_files_unknown', JSON.stringify({ fc, unknownFiles }));
  const syn = R.computeReusableParts({ shape, removedFiles: ['Game/Kerb.cs'], failing: ['P.T2'], parts: [
    { id: 'logic-1', kind: 'land', status: 'pass', reads: { include: ['^Game/Rules/'] } }, { id: 'logic-2', kind: 'land', status: 'pass', reads: { include: ['^Game/'] } },
    { id: 'P.T1', kind: 'play', status: 'pass', reads: { include: ['^Tests/Play/T1'] } }, { id: 'P.T2', kind: 'play', status: 'pass', reads: { include: ['^Tests/Play/T2'] } }] });
  report('QW-H1216e: synthetic (not evidence): untouched land-run logic parts and Play tests are kept; a touched part and a failing test on the tip run again',
    syn.kept.land.join() === 'logic-1' && syn.rerun.land.join() === 'logic-2' && syn.kept.play.join() === 'P.T1' && syn.rerun.play.join() === 'P.T2', JSON.stringify(syn));

  try {
  // ---- H-1216e+: the train side (record, parent, carry, signal) on stand-in files ----
  const rt = path.join(tmpRoot, 'qw-restart');
  fs.mkdirSync(path.join(rt, '.studio', 'engine'), { recursive: true });
  const rulesFile = path.join(rt, '.studio', 'engine', 'unity-rules.json');
  const keyA = 'shard:reads:part:aa|own:11|shared:da|cc|in:22|loose:01';
  const keyB = 'shard:reads:part:bb|own:33|shared:da|cc|in:22|loose:01';
  fs.writeFileSync(rulesFile, JSON.stringify({ trees: {}, runs: [], parts: {
    [keyA]: { status: 'pass', filter: 'F~Alpha', train: 'P1', tree: 'f'.repeat(40), seconds: 40 },
    [keyB]: { status: 'pass', filter: 'F~Beta', train: 'P1', tree: 'f'.repeat(40), seconds: 60 } } }));
  const cfg = { shards: { keep: 'reads', filters: [], rest: '' }, focus: { map: [{ match: '^Alpha/', filter: 'F~Alpha' }, { match: '^Beta/', filter: 'F~Beta' }] } };
  const hx = (c) => c.repeat(40);
  const plane = (id, lanes, deps) => T.restartReuseAt({ root: rt, engine: 'unity', id, tip: hx('e'), repo: rt, cfg, lanes }, deps);
  const sigs = [];
  const deps = (o = {}) => ({ signal: (n, meta) => sigs.push({ n, meta }), diff: () => ['Beta/b.cs'], now: () => 1e12,
    keysAt: () => ({ 'F~Alpha': keyA.replace('loose:01', 'loose:02'), 'F~Beta': keyB.replace('loose:01', 'loose:02') }), ...o });
  const first = plane('P1', [{ task: 'A', head: hx('1') }, { task: 'B', head: hx('2') }], deps());
  const second = plane('P2', [{ task: 'A', head: hx('1') }], deps());
  const parts2 = JSON.parse(fs.readFileSync(rulesFile, 'utf8')).parts;
  const carried = Object.values(parts2).filter((v) => v.carried === 'P1');
  const sg = sigs.find((x) => x.n === 'restart_reuse');
  report('QW-H1216e: a restart records heads, finds its parent, carries the untouched green under the new key and says restart_reuse (kept > 0)',
    first === null && second?.plan.reuse && carried.length === 1 && carried[0].filter === 'F~Alpha' && sg?.meta.reuse === true
      && sg.meta.kept.rules === 1 && sg.meta.rerun.rules === 1 && sg.meta.removedLanes.join() === 'B' && sg.meta.parent === 'P1' && sg.meta.carried === 1,
    JSON.stringify({ sg, carried }));
  sigs.length = 0;
  const offR = plane('P3', [{ task: 'A', head: hx('1') }, { task: 'C', head: hx('3') }], deps({ on: false }));
  const add2 = plane('P4', [{ task: 'A', head: hx('1') }, { task: 'C', head: hx('3') }, { task: 'D', head: hx('4') }], deps());
  report('QW-H1216e: restart_reuse is said also when reuse is off: the kill-switch (off) and an added lane (non_shrink_restart)',
    offR && sigs[0]?.meta.reuse === false && sigs[0].meta.reason === 'off' && add2 && sigs[1]?.meta.reason === 'non_shrink_restart', JSON.stringify(sigs.map((x) => x.meta)));
  const seen = [];
  S.withRulesSkip(() => ({ ran: true }), { restart: (o, d) => seen.push({ id: o.id, on: d.on }) })({ root: rt, engine: 'unity', repo: rt, tip: hx('e'), id: 'Q1', lanes: [{ task: 'A', head: hx('1') }], cfg: { shards: { ignore: true } } });
  S.withRulesSkip(() => ({ ran: true }), { restart: (o) => seen.push({ id: o.id }) })({ root: rt, engine: 'unity', id: 'Q2', lanes: [{ task: 'A' }], cfg: { shards: { ignore: true } } });
  report('QW-H1216e: the train\'s rules check wrapper runs the restart step for a batch check (repo and tip given) only',
    seen.length === 1 && seen[0].id === 'Q1' && seen[0].on === true, JSON.stringify(seen));

  } catch (e) { report('QW-H1216e: the section ran to its end', false, String(e?.stack || e)); }

  try {
  // ---- U-1217b: the compile key ----
  const repo = path.join(tmpRoot, 'qw-repo');
  fs.mkdirSync(path.join(repo, 'Cfg'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'Cfg', 'version.txt'), 'm_EditorVersion: 6000.0.1f1\n');
  for (const a of [['init', '-q', '-b', 'main'], ['add', '-A'], ['commit', '-qm', 'v']]) gitIn(repo, ...a);
  const tree = gitIn(repo, 'rev-parse', 'HEAD^{tree}').stdout.trim();
  const b1 = R.buildCompileKey({ treeSha: tree, engineVersion: '6000.0.1f1', defines: ['B', 'A', 'B'] });
  const b2 = R.buildCompileKey({ treeSha: tree, engineVersion: '6000.0.1f1', defines: 'A;B' });
  const bv = R.buildCompileKey({ treeSha: tree, engineVersion: '', defines: [] });
  const bd = R.buildCompileKey({ treeSha: tree, engineVersion: 'v1' });
  report('QW-U1217b: the key is tree|version|sorted defines whatever the order; a missing version or defines is a typed failure',
    b1.ok && b1.key === `${tree}|6000.0.1f1|A;B` && b2.key === b1.key && !bv.ok && bv.missing.join() === 'version' && bv.error === 'compile_key_missing'
      && !bd.ok && bd.missing.join() === 'defines', JSON.stringify({ b1, bv, bd }));
  const croot = path.join(tmpRoot, 'qw-compile');
  fs.mkdirSync(path.join(croot, '.studio', 'engine'), { recursive: true });
  const cs = [];
  const px = (cfg2) => ({ root: croot, engine: 'unity', repo, s: { cfg: cfg2 }, deps: { signal: (n, meta) => cs.push({ n, meta }) } });
  X.compiledKeyed(px({}), { tree, command: 'land:x', status: 'pass', tasks: ['A'], target: 'tip', by: 'train t1' });
  const recNo = JSON.parse(fs.readFileSync(path.join(croot, '.studio', 'engine', 'unity-compiled.json'), 'utf8')).find((r) => r.tree === tree);
  const err = cs.find((x) => x.n === 'compile_key_error');
  report('QW-U1217b: no engine version (versionFile unset): signal compile_key_error {engine, tree, missing, why} and no empty key is written',
    err && err.meta.engine === 'unity' && err.meta.tree === tree && err.meta.missing.includes('version') && /versionFile is unset/.test(err.meta.why)
      && recNo && recNo.version === undefined, JSON.stringify({ err, recNo }));
  const fresh = C.compileReuse({ root: croot, engine: 'unity', tree, version: '', defines: [], now: Date.now() });
  fs.writeFileSync(path.join(croot, '.studio', 'engine', 'unity-compiled.json'), JSON.stringify([{ tree, command: 'land:x', status: 'pass', version: '', defines: '', at: new Date().toISOString() }]));
  const emptyHit = C.compileReuse({ root: croot, engine: 'unity', tree, version: '', defines: [], command: 'land:x', now: Date.now() });
  report('QW-U1217b: a record with an empty version (as all 25 keyed records on the PC are) never matches', fresh === null && emptyHit === null, JSON.stringify(emptyHit));
  const kf = C.compileKeyFor({ root: croot, engine: 'unity', repo, tree, cfg: { compileReuse: { versionFile: 'Cfg/version.txt' } } });
  report('QW-U1217b: with compileReuse.versionFile the key reads the version from the tree itself', kf.ok && kf.key === `${tree}|m_EditorVersion: 6000.0.1f1|`, JSON.stringify(kf));


  // ---- U-1217m: the land run of the compiled tree skips its compile ----
  const vcfg = { compileReuse: { versionFile: 'Cfg/version.txt' } };
  cs.length = 0;
  fs.writeFileSync(path.join(croot, '.studio', 'engine', 'unity-compiled.json'), '[]');
  X.compiledKeyed(px(vcfg), { tree, command: 'land:x', status: 'pass', tasks: ['A'], target: 'tip', by: 'train t1' });
  L.recordEcho(croot, 'unity', L.contractLine(['run.skipCompile']));
  const h1 = X.costHints(px(vcfg), null, { tree, command: 'land:x' });
  const hit = cs.find((x) => x.n === 'compile_key_hit');
  report('QW-U1217m: the compile check notes its key; the land run of the same tree gets run.skipCompile and signal compile_key_hit {savedFrom: compile-check}',
    h1.skipCompile === true && hit?.meta.savedFrom === 'compile-check' && hit.meta.key === kf.key && hit.meta.tree === tree && hit.meta.sent === true
      && !cs.some((x) => x.n === 'compile_key_error'), JSON.stringify({ h1, cs }));
  cs.length = 0;
  // Another contract version: an echo of the same version within 24 h would still count the hint (a cut run's short echo).
  L.recordEcho(croot, 'unity', L.contractLine(['run.lockstep']).replace('honours v1', 'honours v2'));
  const h2 = X.costHints(px(vcfg), null, { tree, command: 'land:x' });
  const h3 = X.costHints(px(vcfg), null, { tree: 'a'.repeat(40), command: 'land:x' });
  const h4 = X.costHints(px({ ...vcfg, compileReuse: false }), null, { tree, command: 'land:x' });
  report('QW-U1217m: a last echo without run.skipCompile: the hit is said with sent false and the land run compiles; another tree or the switch off: nothing',
    !h2.skipCompile && cs[0]?.n === 'compile_key_hit' && cs[0].meta.sent === false && !h3.skipCompile && !h4.skipCompile && cs.filter((x) => x.n === 'compile_key_hit').length === 1, JSON.stringify(cs));
  } catch (e) { report('QW-U1217b/m: the section ran to its end', false, String(e?.stack || e)); }

}
