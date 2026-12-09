/**
 * qa/selftest-340p.mjs — 3.40 (p): the hand-in test check (queueTests) judges a lane's own tests or says plainly why it
 * could not, behind STUDIO_DOOR_V2 (default off). Class names come from declarations only (qualified by namespace),
 * each class goes to a runner that can see it (rules.byName.paths), "pass" only when every class was judged, and a
 * probe that is off says so (status line, digest, one warn a day) with `engine probe on` to clear a revoke.
 * doorTests is called with stand-in runners in a throwaway repo, as qa/selftest-340y.mjs does.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { gEnvOf, gitUserCrlfOf, guardCap3000Of, pinnedMachine, writeIn as write } from './kit.mjs';

export async function selftest340P({ dir, report, tmpRoot }) {
  const g = gitUserCrlfOf(gEnvOf({ GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }));
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s340p-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const J = (x) => JSON.stringify(x).slice(0, 2800);
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const qc = await imp('queue-compile.mjs');
  const er = await imp('engine-rules.mjs');
  const ut = await imp('unity-train.mjs');

  // ================= a throwaway repo: main, and one branch per lane =================
  const D = path.join(T, 'repo');
  fs.mkdirSync(D, { recursive: true });
  g(D, 'init', '-q', '-b', 'main'); write(D, 'x.txt', 'x\n'); g(D, 'add', '-A'); g(D, 'commit', '-qm', 'start');
  const tip = g(D, 'rev-parse', 'main').stdout.trim();
  let ln = 0;
  const laneOf = (files) => {
    const br = `feat/p${++ln}`;
    g(D, 'checkout', '-q', '-b', br, 'main');
    for (const [f, t] of Object.entries(files)) write(D, f, t);
    g(D, 'add', '-A'); g(D, 'commit', '-qm', br); g(D, 'checkout', '-q', 'main');
    return { task: `T-${900 + ln}`, branch: br, head: g(D, 'rev-parse', br).stdout.trim() };
  };
  const STRAY = '// This class and the model it takes: Added so the stand matches.\n/* a class stand */\n';
  const alpha = `${STRAY}namespace Alpha {\n  public class FeesTests {\n    class Model { }\n    string s = "class Stats";\n    char c = '{';\n  }\n}\n`;
  const L1 = laneOf({ 'Tests/Rules/FeesTests.cs': alpha });
  const L2 = laneOf({ 'Tests/Rules/A.cs': 'namespace Alpha { class FeesTests { } }\n', 'Tests/Rules/B.cs': 'namespace Beta;\npublic sealed class FeesTests { }\n' });
  const L3 = laneOf({ 'Tests/Rules/FeesTests.cs': alpha, 'Tests/Play/PlayTests.cs': 'namespace Gamma\n{\n  public class PlayTests { }\n}\n' });
  const L4 = laneOf({ 'Tests/Rules/Notes.cs': `${STRAY}// nothing declared here\n` });

  const base = { ...process.env, ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '1', STUDIO_HEAVY_WAIT_MIN: '0.5', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_MACHINE_SCAN: 'off' };
  base.STUDIO_DOOR_V2 = 'off';
  base.STUDIO_PROVE_TEST = 'off'; // 3.50 (c): 3.4.0 made the report mode the default; this unit tests the record before it (units 340v2, 340w2 and 350c cover the prove-test record)
  const ON = { ...base, STUDIO_DOOR_V2: 'on' };
  const byName = (x = {}) => ({ test: 'rules {filter}', each: 'FullyQualifiedName~{test}', join: '|', ...x });
  let dn = 0;
  const door = (lane, o = {}) => {
    const root = path.join(T, `door-${++dn}`); fs.mkdirSync(root, { recursive: true });
    const seen = [];
    const run = (a) => { seen.push(a.sel?.filter || ''); return (o.rules || (() => ({ status: 'pass' })))(a); };
    const r = qc.doorTests({ root, engine: 'unity', s: { cfg: { queueTests: o.mode || 'play', queueCompileMaxMin: 10 }, repo: D, target: 'main' }, lane, lanes: o.lanes || [], tip,
      chain: () => ({ head: lane.head, included: [lane] }), rules: o.noRules ? null : { byName: byName(o.byName) }, env: o.env || base, run, probe: o.probe || null, probeWhy: o.probeWhy });
    return { r, seen, file: (() => { try { return JSON.parse(fs.readFileSync(path.join(root, '.studio', 'engine', 'unity-queue-tests.json'), 'utf8')); } catch { return null; } })() };
  };
  const keys = (r) => Object.keys(r || {}).sort().join(',');
  const OLD_KEYS = 'minutes,notJudged,ran,runs,say,tests,verdict,with';

  // p1: declarations only.
  {
    const on = [...er.laneClasses(D, tip, L1.head, { tests: true, env: ON })];
    const off = [...er.laneClasses(D, tip, L1.head, { tests: true, env: base })];
    await guard('3.40 (p1) a test file whose comments and strings say "class and the model ..." yields only its declared class, qualified by its namespace (Alpha.FeesTests); the nested Model is not a name of its own (fails before this change: the stray words and the nested helpers come through)', () => [
      J(on) === '["Alpha.FeesTests"]', J({ on, off })]);
  }

  // p2: two namespaces, the same class name: two filters, neither takes the other's tests.
  {
    const on = [...er.laneClasses(D, tip, L2.head, { tests: true, env: ON })].sort();
    const x = door(L2, { env: ON, mode: 'edit' });
    const f = x.seen[0] || '';
    const terms = f.split('|');
    const custom = door(L2, { env: ON, mode: 'edit', byName: { each: 'ClassName={test}' } }).seen[0] || '';
    await guard('3.40 (p2) Alpha.FeesTests and Beta.FeesTests: two declared classes, two filter terms; Alpha\'s term takes Alpha.FeesTests.Adds and not Beta.FeesTests.Adds, and the other way round; a studio\'s own byName.each (ClassName={test}) gets the bare qualified name (fails before this change: one name "FeesTests" whose filter takes both)', () => [
      J(on) === '["Alpha.FeesTests","Beta.FeesTests"]' && terms.length === 2
        && er.filterTakes(terms[0], 'Alpha.FeesTests.Adds') && !er.filterTakes(terms[0], 'Beta.FeesTests.Adds') && !er.filterTakes(terms[0], 'Alpha.FeesTestsMore.Adds')
        && er.filterTakes(terms[1], 'Beta.FeesTests.Adds') && !er.filterTakes(terms[1], 'Alpha.FeesTests.Adds')
        && custom === 'ClassName=Alpha.FeesTests|ClassName=Beta.FeesTests' && x.r?.verdict === 'pass',
      J({ on, f, custom, r: x.r })]);
  }

  // p3: rules.byName.paths: a class outside is not sent to the rules runner, and the verdict is not "pass".
  {
    const x = door(L3, { env: ON, byName: { paths: ['Tests/Rules/**'] }, probeWhy: 'it is revoked' });
    const nj = (x.r?.notJudged || []).find((m) => m.runner === 'Play Mode probe');
    await guard('3.40 (p3) with rules.byName.paths ["Tests/Rules/**"] the rules runner gets only Alpha.FeesTests; Gamma.PlayTests (Tests/Play) goes to the probe, which is off: the verdict is "partial", not "pass", and notJudged names the class, the runner and why (fails before this change: the rules runner gets both, verdict "pass")', () => [
      x.seen.length === 1 && /Alpha\.FeesTests/.test(x.seen[0]) && !/PlayTests/.test(x.seen[0]) && x.r?.verdict === 'partial' && J(nj?.classes) === '["Gamma.PlayTests"]' && /revoked/.test(nj?.why || '')
        && J(x.r.judged) === '["Alpha.FeesTests"]' && x.file?.[0]?.verdict === 'partial',
      J({ seen: x.seen, r: x.r })]);
  }

  // p4: one visible green class and one invisible class: "partial", the message names both.
  {
    const x = door(L3, { env: ON, byName: { paths: ['Tests/Rules/**'] }, probeWhy: 'it is revoked since 2026-12-05' });
    const say = x.r?.say || '';
    const noPaths = door(L3, { env: ON, mode: 'edit', rules: () => ({ status: 'error', noTests: true, why: 'the filter of the failing tests ran no test (rules.byName does not fit how the test runner names them)' }) });
    await guard('3.40 (p4) visible Alpha.FeesTests green, invisible Gamma.PlayTests: "partial"; the message says per runner what it judged (rules by name: Alpha.FeesTests) and what it could not (Play Mode probe: Gamma.PlayTests, with the reason); a by-name run that ran no test says so honestly, naming the classes and rules.byName.paths, never "does not fit how the test runner names them" (fails before this change)', () => [
      x.r?.verdict === 'partial' && /rules by name: Alpha\.FeesTests/.test(say) && /Play Mode probe: Gamma\.PlayTests \(it is revoked since 2026-12-05\)/.test(say)
        && noPaths.r?.verdict === 'not-run' && /ran no test for Alpha\.FeesTests, Gamma\.PlayTests; it may not compile them: see rules\.byName\.paths/.test(noPaths.r.say) && !/does not fit/.test(J(noPaths.r)),
      J({ x: x.r, noPaths: noPaths.r })]);
  }

  // p5: a probe that is off says so: status line, digest, one warn event a day.
  {
    const root = path.join(T, 'probe-root');
    write(root, '.studio/train/unity-probe.json', JSON.stringify({ honoured: false, revoked: true, why: 'main moved during a probe that must land nothing', train: 'U-1', from: 'a'.repeat(40), to: 'b'.repeat(40), subject: 'record a land run', at: '2026-12-05T03:29:00.000Z' }));
    write(root, '.studio/engine/unity-queue-tests.json', JSON.stringify([
      { task: 'T-1', verdict: 'pass', notJudged: [], at: '2026-12-04T10:00:00.000Z' },
      { task: 'T-2', verdict: 'partial', notJudged: [{ runner: 'Play Mode probe', why: 'off' }], at: '2026-12-06T10:00:00.000Z' },
      { task: 'T-3', verdict: 'not-run', notJudged: [{ runner: 'Play Mode probe', why: 'off' }], at: '2026-12-07T10:00:00.000Z' },
      { task: 'T-4', verdict: 'pass', notJudged: [], at: '2026-12-07T11:00:00.000Z' }]));
    await guard('3.40 (p5) the probe revoked: one line says since when, why (the two heads and the subject of the commit that moved the target), how many hand-in checks could not judge engine tests since (2), and the command that turns it back on; the digest carries it; one warn event a day to the overseer (2 events over 3 calls on 2 days); with the switch off: no line, no event (fails before this change)', async () => {
    const evf = path.join(T, 'probe-events.jsonl');
    const was = process.env.AGENT_EVENTS_FILE; process.env.AGENT_EVENTS_FILE = evf;
    const now = Date.parse('2026-12-08T09:00:00Z');
    let line = ''; let lineOff = ''; let dig = '';
    try {
      line = ut.probeOff(root, 'unity', { cfg: { queueTests: 'play' }, now, warn: true, env: ON });
      ut.probeOff(root, 'unity', { cfg: { queueTests: 'play' }, now: now + 3600000, warn: true, env: ON });
      ut.probeOff(root, 'unity', { cfg: { queueTests: 'play' }, now: now + 86400000, warn: true, env: ON });
      lineOff = ut.probeOff(root, 'unity', { cfg: { queueTests: 'play' }, now: now + 2 * 86400000, warn: true, env: base });
      write(root, 'studio/game.json', JSON.stringify({ engines: { unity: { queueTests: 'play' } } }));
      const wasV = process.env.STUDIO_DOOR_V2; process.env.STUDIO_DOOR_V2 = 'on';
      try { dig = (await (await imp('digest.mjs')).buildDigest({ root, now: now + 90000000, events: [] })).text; } finally { if (wasV === undefined) delete process.env.STUDIO_DOOR_V2; else process.env.STUDIO_DOOR_V2 = wasV; }
    } finally { if (was === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = was; }
    const evs = (() => { try { return fs.readFileSync(evf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })().filter((e) => e.type === 'task.train.unity.probe_off');
    return [
      /since 2026-12-05 03:29/.test(line) && /must land nothing/.test(line) && /aaaaaaaa -> bbbbbbbb/.test(line) && /"record a land run"/.test(line) && /2 hand-in check\(s\)/.test(line)
        && /npm run engine -- probe on --engine unity --by <name> --why "<text>"/.test(line) && dig.includes('npm run engine -- probe on --engine unity')
        && evs.length === 2 && evs.every((e) => e.status === 'warn' && e.to === 'overseer') && lineOff === '',
      J({ evs: evs.length, to: evs.map((e) => e.to), lineOff, dig: dig.includes("probe on --engine unity"), line: line.slice(0, 200) })];
  });
  }

  // p5b: the revoke records the two heads and the subject; with the switch off the record is as before.
  {
    await guard('3.40 (p5b) a revoke with the switch on records from, to and the subject of the commit that moved the target; off it records exactly { honoured, revoked, why, train, at } as before (fails before this change)', async () => {
    const r1 = path.join(T, 'rv-on'); const r2 = path.join(T, 'rv-off');
    ut.revokeProbe(r1, 'unity', { repo: D, from: tip, to: L1.head, why: 'moved', train: 'U-2', env: ON });
    ut.revokeProbe(r2, 'unity', { repo: D, from: tip, to: L1.head, why: 'moved', train: 'U-2', env: base });
    const a = JSON.parse(fs.readFileSync(path.join(r1, '.studio', 'train', 'unity-probe.json'), 'utf8'));
    const b = JSON.parse(fs.readFileSync(path.join(r2, '.studio', 'train', 'unity-probe.json'), 'utf8'));
    return [
      a.revoked === true && a.from === tip && a.to === L1.head && a.subject === L1.branch && keys(b) === 'at,honoured,revoked,train,why', J({ a, b })];
  });
  }

  // p6: `engine probe on`: a person or the overseer; refused for an agent shell; logged as a decision.
  {
    const root = path.join(T, 'on-root');
    const rec = { honoured: false, revoked: true, why: 'moved', at: '2026-12-05T03:29:00.000Z' };
    write(root, '.studio/train/unity-probe.json', JSON.stringify(rec));
    const pf = path.join(root, '.studio', 'train', 'unity-probe.json');
    await guard('3.40 (p6) engine probe on: refused for an agent shell (the revoke stays); a person clears it, it is logged as a decision and an event, and the probe is not honoured until it shows honour again; through npm run engine an agent shell is refused, and with the switch off "probe" is no verb (fails before this change)', async () => {
    const person = { ...base }; for (const k of Object.keys(person)) if (/^(CLAUDECODE|AI_AGENT|CODEX_SANDBOX|GEMINI_CLI|STUDIO_ROLE|STUDIO_LOCK_OWNER|STUDIO_AGENT|STUDIO_TASK_PIN|CLAUDE_CODE_.*)$/.test(k)) delete person[k];
    const evf = path.join(T, 'on-events.jsonl');
    const was = process.env.AGENT_EVENTS_FILE; process.env.AGENT_EVENTS_FILE = evf;
    let agent; let ok;
    try {
      agent = await ut.probeOn(root, { engine: 'unity', by: 'pat', why: 'the land script was fixed', env: { ...person, CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-a' } });
      const kept = fs.existsSync(pf);
      ok = await ut.probeOn(root, { engine: 'unity', by: 'pat', why: 'the land script was fixed', env: person });
      ok.kept = kept;
    } finally { if (was === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = was; }
    const dec = (() => { try { return fs.readFileSync(path.join(root, '.studio', 'decisions.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
    const ev = (() => { try { return fs.readFileSync(evf, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
    // the CLI: off, `engine probe` is not a verb (the options, as before); on, an agent shell is refused.
    write(dir, '.studio/train/unity-probe.json', JSON.stringify(rec));
    const cli = (env) => spawnSync(process.execPath, [path.join(dir, 'harness', 'engine.mjs'), 'probe', 'on', '--engine', 'unity', '--by', 'pat', '--why', 'x'], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    const cOn = cli({ ...ON, CLAUDECODE: '1', STUDIO_LOCK_OWNER: 'builder-a' });
    const cOff = cli({ ...base, CLAUDECODE: '1' });
    const still = fs.existsSync(path.join(dir, '.studio', 'train', 'unity-probe.json'));
    fs.rmSync(path.join(dir, '.studio', 'train', 'unity-probe.json'), { force: true });
    return [
      agent?.ok === false && /Refused/.test(agent.message) && ok?.kept === true && ok.ok === true && !fs.existsSync(pf) && ut.probeHonoured(root, 'unity', {}) === false
        && dec.some((d) => d.action === 'engine probe on' && d.by === 'pat' && /land script was fixed/.test(d.why)) && ev.some((e) => e.type === 'task.train.unity.probe_on')
        && cOn.status === 1 && /Refused/.test(cOn.stderr + cOn.stdout) && !/Refused/.test(cOff.stderr + cOff.stdout) && still,
      J({ agent, ok, dec, ev: ev.map((e) => e.type), cOn: [cOn.status, (cOn.stderr + cOn.stdout).slice(0, 300)], cOff: [cOff.status, (cOff.stderr + cOff.stdout).slice(0, 200)] })];
  });
  }

  // p7: the train's red ownership moves with laneClasses.
  {
    const own = (env) => er.testOwners({ repo: D, tip, lanes: [L1], failures: ['Alpha.FeesTests.Adds', 'Beta.FeesTests.Adds', 'Alpha.FeesTests+Model.Runs', 'Game.Stats.Counts'], env });
    const on = own(ON); const off = own(base);
    await guard('3.40 (p7) the red\'s owners with the switch on: the Alpha lane owns Alpha.FeesTests.Adds and its nested Alpha.FeesTests+Model.Runs, not Beta.FeesTests.Adds and not Game.Stats.Counts (a word in a string); off, by short name as today, it owns Beta.FeesTests.Adds and Game.Stats.Counts too (fails before this change)', () => [
      J(on) === J({ 'Alpha.FeesTests.Adds': [L1.task], 'Beta.FeesTests.Adds': [], 'Alpha.FeesTests+Model.Runs': [L1.task], 'Game.Stats.Counts': [] }) && off['Beta.FeesTests.Adds'].length === 1 && off['Game.Stats.Counts'].length === 1, J({ on, off })]);
  }

  // p8: 3.40 (y1)'s case with the switch on (y1 runs off and expects the old wording): same verdict, the new per-class words.
  {
    const L5 = laneOf({ 'Tests/FeesTests.cs': 'class FeesTests {}\n' });
    const x = door(L5, { env: ON, rules: () => ({ status: 'pass' }), probe: () => ({ status: 'error', why: 'not run: another engine run holds the machine' }) });
    const nj = x.r?.notJudged || [];
    await guard('3.40 (p8) 3.40 (y1) with the switch on: rules green, the probe judged nothing: "partial" and not refused, as off; notJudged names the probe, its reason and the class; judged is empty (the probe runs every class); the message lists per runner what it judged and what it could not', () => [
      x.r?.verdict === 'partial' && !x.r.refused && J(x.r.ran) === '["rules by name"]' && nj.length === 1 && nj[0].runner === 'Play Mode probe' && /another engine run/.test(nj[0].why) && J(nj[0].classes) === '["FeesTests"]'
        && J(x.r.judged) === '[]' && x.r.say === `${L5.task}'s own tests with the 0 lane(s) queued ahead: judged green by rules by name: FeesTests; not judged by Play Mode probe: FeesTests (not run: another engine run holds the machine): queued as before.` && x.file?.[0]?.verdict === 'partial',
      J(x.r)]);
  }

  // p9: a nested class reported without its outer namespace is not owned with the switch on: nobody is held, the red goes to the retry and the search.
  {
    const st = await imp('engine-steps.mjs');
    const fail = ['FeesTests.Model.Runs'];
    const lanes = [L1, { ...L2, task: 'T-OTHER' }];
    const owOn = er.testOwners({ repo: D, tip, lanes, failures: fail, env: ON });
    const owOff = er.testOwners({ repo: D, tip, lanes, failures: fail, env: base });
    const step = (ow) => st.nextStep({ lanes: lanes.map((l) => l.task), results: [{ kind: 'land', group: lanes.map((l) => l.task), status: 'red', failures: fail }], ownTestsRed: 'hold', owners: ow, byNameOk: true, targetCheck: true });
    const on = step(owOn); const off = step(owOff);
    await guard('3.40 (p9) the failing test FeesTests.Model.Runs (the nested Model of Alpha.FeesTests, reported without its namespace): with the switch on no lane owns it, so no lane is held on ownership and the next step is "ties", the search (the retry and the search judge the red; it is a red step, nothing lands on it); with the switch off the Alpha lane owns it by the nested name and is held as today', () => [
      owOn[fail[0]].length === 0 && !st.ownVerdict({ tests: fail, owners: owOn, lanes: lanes.map((l) => l.task) }).leave.length && on.step !== 'own'
        && owOff[fail[0]].join() === L1.task && off.step === 'own' && on.step === 'ties' && !on.lanes,
      J({ owOn, owOff, on, off })]);
  }

  // p-off: the switch off: as today.
  {
    const cls = [...er.laneClasses(D, tip, L1.head, { tests: true, env: base })];
    const x = door(L3, { env: base, byName: { paths: ['Tests/Rules/**'] } });
    const n = door(L3, { env: base, rules: () => ({ status: 'error', noTests: true, why: 'the filter of the failing tests ran no test (rules.byName does not fit how the test runner names them)' }), probe: () => ({ status: 'pass' }) });
    const t = [...er.laneClasses(D, tip, L3.head, { tests: true, env: base })].sort().slice(0, 40);
    await guard('3.40 (p-off) STUDIO_DOOR_V2 off: p1\'s file still yields the stray names; p4\'s lane with the probe off is "pass" as today (one filter of every short name, byName.paths ignored, the record\'s fields as before); a rules runner that ran no test gives "partial" with today\'s reason', () => [
      ['and', 'Model', 'Stats', 'FeesTests'].every((w) => cls.includes(w)) && x.r?.verdict === 'pass' && keys(x.r) === OLD_KEYS && x.seen.length === 1 && t.every((c) => x.seen[0].includes(`~${c}`))
        && x.r.say === `${L3.task}'s own tests (${t.join(', ')}) are green with the 0 lane(s) queued ahead.` && keys(x.file?.[0]) === 'at,notJudged,ran,task,verdict,with'
        && n.r?.verdict === 'partial' && /does not fit how the test runner names them/.test(n.r.say) && keys(n.r.notJudged[0]) === 'runner,why',
      J({ cls, x: x.r, n: n.r })]);
  }

  // ================= adversarial =================
  // p-i1: the lane's own engine test is RED, the probe is off; the rules runner passes (it never ran that class).
  {
    const withPaths = door(L3, { env: ON, byName: { paths: ['Tests/Rules/**'] }, probeWhy: 'revoked' });
    const noPaths = door(L3, { env: ON, probeWhy: 'revoked' });
    const edit = door(L3, { env: ON, mode: 'edit', byName: { paths: ['Tests/Rules/**'] } });
    await guard('3.40 (p-i1) ADVERSARIAL: an engine test class outside the rules runner, red, with the probe off, is never "pass": with byName.paths ("partial"), without byName.paths in play mode ("partial": the probe judged nothing), and with queueTests "edit" and byName.paths ("partial": no runner sees it) (fails before this change: "pass")', () => [
      [withPaths, noPaths, edit].every((x) => x.r && x.r.verdict !== 'pass' && x.r.verdict === 'partial'), J({ a: withPaths.r?.verdict, b: noPaths.r?.verdict, c: edit.r?.verdict, n: edit.r?.notJudged })]);
  }
  // p-i2: a lane whose only "classes" are stray words gets no "pass" from other tests' results.
  {
    const on = door(L4, { env: ON });
    const off = door(L4, { env: base });
    await guard('3.40 (p-i2) ADVERSARIAL: a test file that declares nothing but whose comments say "class and the model", with a rules runner that is green for any filter: no verdict at all with the switch on (no "pass" from other tests), where the switch off gives "pass" on the stray words (fails before this change)', () => [
      (on.r === null || on.r.verdict !== 'pass') && off.r?.verdict === 'pass' && on.seen.length === 0, J({ on: on.r, off: off.r?.tests })]);
  }
  // p-i3: the lane's own visible test is red: refused as "own-red", the same refusal.
  {
    const red = () => ({ status: 'red', failures: ['Alpha.FeesTests.Adds'], lines: [] });
    const on = door(L1, { env: ON, rules: red, probe: () => ({ status: 'pass' }) });
    const off = door(L1, { env: base, rules: red, probe: () => ({ status: 'pass' }) });
    const ahead = [{ task: 'T-899', branch: 'feat/a', head: L2.head }];
    let k = 0; const flip = () => (++k === 1 ? red() : { status: 'pass' });
    const onA = door(L1, { env: ON, lanes: ahead, rules: flip });
    await guard('3.40 (p-i3) ADVERSARIAL: the lane\'s own visible test red alone: "own-red", refused, with exactly the words the switch off gives; red with a lane ahead and green alone: "red", refused, naming that lane', () => [
      on.r?.verdict === 'own-red' && on.r.refused === true && on.r.say === off.r?.say && off.r?.refused === true && onA.r?.verdict === 'red' && onA.r.refused === true && J(onA.r.with) === '["T-899"]',
      J({ on: on.r, off: off.r, onA: onA.r })]);
  }
  // p-i4: nothing the door refuses with the switch off is accepted with it on, and no "pass" on that is not "pass" off.
  {
    const outs = [() => ({ status: 'pass' }), () => ({ status: 'red', failures: ['Alpha.FeesTests.Adds'], lines: [] }), () => ({ status: 'error', why: 'timed out' }), () => ({ status: 'error', noTests: true, why: 'ran no test' })];
    const bad = []; const strayOnly = []; let n = 0;
    for (const lane of [L1, L2, L3, L4]) for (const mode of ['play', 'edit']) for (const ro of outs) for (const po of [null, ...outs]) for (const paths of [null, ['Tests/Rules/**']]) {
      const o = { mode, rules: ro, probe: po, byName: paths ? { paths } : {}, probeWhy: 'off' };
      const a = door(lane, { ...o, env: base }); const b = door(lane, { ...o, env: ON }); n += 1;
      if (!((a.r?.refused && !b.r?.refused) || (b.r?.verdict === 'pass' && a.r?.verdict !== 'pass'))) continue;
      // a lane that declares no class: the switch off judged it on stray words alone (other tests' results); recorded, not hidden.
      if (b.r === null && lane === L4) strayOnly.push(a.r?.verdict); else bad.push({ lane: lane.task, mode, paths: Boolean(paths), off: a.r?.verdict, on: b.r?.verdict });
    }
    await guard(`3.40 (p-i4) ADVERSARIAL: ${n} cases (4 lanes x 2 modes x 4 rules outcomes x 5 probe outcomes x byName.paths or not): no lane that declares a test class is refused with the switch off and accepted with it on, and none is "pass" on that is not "pass" off; the only differences are the declare-nothing lane's ${strayOnly.length} refusal(s) made off on stray words alone (other tests' reds), which the switch on does not judge at all (item 1)`, () => [bad.length === 0 && n === 320 && strayOnly.every((v) => v === 'own-red'), J({ bad: bad.slice(0, 10), strayOnly })]);
  }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); } catch { /* temp */ }
}
