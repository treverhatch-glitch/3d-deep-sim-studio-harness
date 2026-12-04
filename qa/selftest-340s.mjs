/**
 * qa/selftest-340s.mjs — 3.40 (s): the queue core (harness/queue-core.mjs) runs in shadow beside both trains
 * (harness/train-shadow.mjs) and changes nothing they do. s1/s2 run the same studio and engine train with the shadow
 * off and on (a counting core) and compare main, the queue, hand-backs and the events; s3 a core that throws, s4 a
 * core that answers differently; s5 the core's engine step against nextStep, s6 the studio outcome against a closed
 * form, both on seeded generated cases; s7 the report; s8 off does nothing; s9 the cap. Stand-in repos only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { fwd, gEnvOf, gitUserCrlfOf, guardCap3000Of, out, readJsonl, writeIn as write } from './kit.mjs';

export async function selftest340S({ dir, report, tmpRoot }) {
  const DATE = '2026-01-01T00:00:00Z';
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid', GIT_AUTHOR_DATE: DATE, GIT_COMMITTER_DATE: DATE };
  const gEnv = gEnvOf(ident);
  const g = gitUserCrlfOf(gEnv);
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const Q = await imp('harness/queue-core.mjs');
  const SH = await imp('harness/train-shadow.mjs');
  const { nextStep } = await imp('harness/engine-steps.mjs');
  const T = path.join(tmpRoot, `s340s-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const base = {
    ...clean, ...ident, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_VISUAL_GATE: 'off',
    STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100', STUDIO_HEAVY_WAIT_MIN: '1', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
    STUDIO_HEAVY_SLOTS: '1', STUDIO_ENGINE_SLOTS: '1', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_UNITY_TRAIN_RETRY_MIN: '0', STUDIO_REACHABILITY: 'off', STUDIO_ENGINE_KILLED_RETRY_SEC: '0',
    STUDIO_UNITY_EDITMODE_PLAN: 'off', STUDIO_ENGINE_FULL_LAND_HOURS: 'off', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_TRAIN_BISECT: 'prefix',
    STUDIO_OWNER_KEY: path.join(tmpRoot, `no-owner-key-340s-${process.pid}.pem`), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
  };
  // The cores a probe can run with: count (the real core, counted), throw, other (an answer that differs).
  const coreCode = (S) => `import * as Q from ${JSON.stringify(pathToFileURL(path.join(S, 'harness/queue-core.mjs')).href)};
const calls = { n: 0 }; const kind = process.env.SHADOW_CORE_340S;
const wrap = (f, other) => (x) => { calls.n += 1; if (kind === 'throw') throw new Error('a core that throws'); return kind === 'other' ? other(f(x), x) : f(x); };
const core = { engineNext: wrap(Q.engineNext, (st) => ({ ...st, step: 'stop-made-up' })), studioAlone: wrap(Q.studioAlone, (a) => a), studioEnd: wrap(Q.studioEnd, (o, x) => ({ ...o, back: x.lanes.filter((t) => !o.back.includes(t)).slice(0, 1), landed: [] })) };`;
  // Identical runs differ only in clocks, durations, ids, process ids and commit ids (a merge message names its train):
  // those are cut from the events; main is compared by its trees and messages. A gate's report pads its duration column
  // ("FAIL  one      9ms" vs "...     10ms"), so the spaces before a duration are collapsed too.
  const norm = (evs) => {
    const ids = [...new Set(evs.map((e) => e.meta?.train).filter(Boolean))].sort((a, b) => b.length - a.length);
    const drop = new Set(['ts', 'ms', 'at', 'since', 'eta', 'pid', 'seconds', 'minutes', 'elapsedMs', 'durationMs', 'startedAt', 'endedAt', 'wallMs']);
    // An event's msg is cut at 600 characters and starts with the train id, whose pid has 1 to 7 digits: a cut text ends up to
    // 6 characters earlier or later per id. Every id is padded to its longest form first, so both sides are cut alike.
    const cut = (v) => (v.length === 600 ? v.replace(/\b\d{8}-\d{6}-\d+/g, (m) => m.padEnd(23, '\0')).slice(0, 600).replace(/\0/g, '') : v);
    const walk = (v) => (Array.isArray(v) ? v.map(walk) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !drop.has(k) && !/(Ms|Gb|Pct|Sec)$/.test(k)).map(([k, x]) => [k, walk(x)])) : typeof v === 'string' ? ids.reduce((s, id, i) => s.split(id).join(`<train${i}>`), cut(v)).replace(/\b\d{8}-\d{6}-\d+\b/g, '<id>').replace(/ {2,}(?=\d+(\.\d+)?\s?(ms|s|sec|min|minutes|seconds)\b)/g, ' ').replace(/\b\d+(\.\d+)?\s?(ms|s|sec|min|minutes|seconds)\b/g, 'N$2').replace(/pid \d+/g, 'pid N').replace(/\b[0-9a-f]{7,40}\b/g, '<sha>') : v);
    return evs.filter((e) => !/^train\.shadow/.test(e.type)).map(({ id: _id, ...e }) => walk(e));
  };
  const firstDiff = (a, b) => { const A = a.map((x) => JSON.stringify(x)); const B = b.map((x) => JSON.stringify(x)); for (let i = 0; i < Math.max(A.length, B.length); i += 1) if (A[i] !== B[i]) { let c = 0; while (c < (A[i] || '').length && A[i][c] === (B[i] || '')[c]) c += 1; return { i, off: (A[i] || '').slice(Math.max(0, c - 200), c + 400), on: (B[i] || '').slice(Math.max(0, c - 200), c + 400) }; } return null; };

  // ================= the studio train: four lanes, the second carries a file that makes the one gate red =================
  const tasks = ['T-901', 'T-902', 'T-903', 'T-904'];
  const S = path.join(T, 'studio');
  const nm = path.join(dir, 'node_modules');
  const studioRun = (envExtra) => {
    fs.rmSync(S, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch {} }
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    const ev = path.join(S, '.studio', 'events-340s.jsonl');
    fs.mkdirSync(path.dirname(ev), { recursive: true }); fs.writeFileSync(ev, '');
    write(S, 'studio/gates.json', `${JSON.stringify({ gates: [{ id: 'one', command: 'node qa/one-340s.mjs', required: true, lite: true, cache: false }] }, null, 2)}\n`);
    write(S, 'qa/one-340s.mjs', "import fs from 'node:fs';\nif (fs.existsSync('docs/bad-340s.txt')) { console.log('[one] FAIL the bad file is in the tree'); process.exit(1); }\nconsole.log('[one] PASS');\n");
    write(S, 'studio/NEXT.md', `# Studio Task Queue\n\n## IN_PROGRESS\n${tasks.map((t) => `- [>] **${t}** [P1] (\`builder\`) — made-up task ${t}`).join('\n')}\n\n## BACKLOG\n\n## DONE\n`);
    g(S, 'init', '-q', '-b', 'main'); g(S, 'config', 'core.autocrlf', 'false');
    g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
    const lanes = tasks.map((t, i) => {
      const d = path.join(S, '.lanes', `a${i}`);
      g(S, 'worktree', 'add', '-q', '-b', `lane/a${i}`, d, 'main');
      write(d, i === 1 ? 'docs/bad-340s.txt' : `docs/ok-${i}-340s.md`, `${i}\n`);
      g(d, 'add', '-A'); g(d, 'commit', '-q', '--no-verify', '-m', `${t}: work`, '-m', `Studio-Task: ${t}`);
      return { task: t, agent: `builder-a${i}`, dir: d, branch: `lane/a${i}`, head: g(d, 'rev-parse', 'HEAD').stdout.trim(), at: `2026-01-01T00:00:0${i}.000Z` };
    });
    write(S, '.studio/train/queue.json', `${JSON.stringify(lanes, null, 2)}\n`);
    const probe = path.join(T, 'probe-studio.mjs');
    fs.writeFileSync(probe, `${coreCode(S)}
import { runTrain } from ${JSON.stringify(pathToFileURL(path.join(S, 'harness/train.mjs')).href)};
const handBack = [];
const r = await runTrain({ root: process.cwd(), by: 'tester', now: true, quietJob: true, deps: { shadowCore: core, precheck: (l) => ({ ok: true, head: l.head }), close: () => ({ ok: true }), handBack: (l, note) => handBack.push(l.task) }, log: () => {} });
console.log(JSON.stringify({ landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), deferred: (r.deferred || []).map((d) => d.task), handBack, calls: calls.n }));`);
    const t0 = Date.now();
    const p = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: S, env: { ...process.env, ...base, AGENT_EVENTS_FILE: ev, ...envExtra }, encoding: 'utf8', timeout: 300000 });
    const l = String(p.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    let j; try { j = JSON.parse(l); } catch { j = { _raw: out(p).slice(-2000) }; }
    const evs = readJsonl(ev);
    const queue = (() => { try { return JSON.parse(fs.readFileSync(path.join(S, '.studio/train/queue.json'), 'utf8')).map((e) => ({ task: e.task, head: e.head, branch: e.branch })); } catch { return null; } })();
    const lanesNow = lanes.map((x) => `${x.task}:${g(x.dir, 'rev-parse', 'HEAD').stdout.trim()}:${g(x.dir, 'status', '--porcelain').stdout.trim()}`);
    const main = g(S, 'log', '--format=%H %T %s%n%b', 'main').stdout;
    const shadowFile = fs.existsSync(path.join(S, '.studio/train/shadow.jsonl'));
    return { j, evs, queue, lanesNow, main, shadowFile, wall: Date.now() - t0 };
  };
  const same = (a, b) => {
    const d = firstDiff(norm(a.evs), norm(b.evs));
    const mainOf = (x) => x.main.replace(/^[0-9a-f]{40} /gm, '').replace(/\b\d{8}-\d{6}-\d+/g, '<id>');
    const ok = JSON.stringify({ ...a.j, calls: 0 }) === JSON.stringify({ ...b.j, calls: 0 }) && mainOf(a) === mainOf(b) && JSON.stringify(a.queue) === JSON.stringify(b.queue) && JSON.stringify(a.lanesNow) === JSON.stringify(b.lanesNow) && !d;
    return { ok, d, ja: a.j, jb: b.j, mainSame: mainOf(a) === mainOf(b), queue: [a.queue, b.queue] };
  };
  const off = studioRun({ STUDIO_TRAIN_SHADOW: 'off', SHADOW_CORE_340S: 'count' });
  const on = studioRun({ STUDIO_TRAIN_SHADOW: '', SHADOW_CORE_340S: 'count' });
  const shOn = on.evs.filter((e) => e.type === 'train.shadow');
  const sOn = same(off, on);
  await guard('3.40 (s1) a studio train of four lanes, the second red: with the shadow off and on (default) main\'s commits, trees and messages, the queue, every lane copy, the hand-backs and the event stream (train.shadow removed; clocks, durations and ids cut) are identical; the culprit is handed back and the rest land; the shadow compared its decisions and matched them all (fails before this change: no train.shadow event)', () => [
    sOn.ok && off.j.dropped?.join() === 'T-902' && off.j.landed?.slice().sort().join() === 'T-901,T-903,T-904' && shOn.length >= 1 && shOn.every((e) => e.meta.compared >= 1 && e.meta.matched === e.meta.compared && !e.meta.failed) && shOn.some((e) => e.meta.notCompared.length === 0 && e.meta.compared >= 1),
    JSON.stringify({ sOn: { ...sOn, d: undefined }, shadow: shOn.map((e) => e.meta), d: sOn.d }).slice(0, 3000)]);
  await guard('3.40 (s8) STUDIO_TRAIN_SHADOW=off: no train.shadow event, no .studio/train/shadow.jsonl, and the core is never called (fails before this change: the setting did not exist, so this passes there only by having no shadow at all)', () => [
    off.j.calls === 0 && !off.evs.some((e) => /^train\.shadow/.test(e.type)) && !off.shadowFile && on.j.calls > 0 && on.shadowFile, JSON.stringify({ off: off.j.calls, on: on.j.calls, offFile: off.shadowFile })]);
  const thr = studioRun({ SHADOW_CORE_340S: 'throw' });
  const sThr = same(off, thr);
  const shThr = thr.evs.filter((e) => e.type === 'train.shadow');
  await guard('3.40 (s3, studio) a core that throws at every call: the train lands exactly as with the shadow off, and the train.shadow event says the shadow failed', () => [
    sThr.ok && shThr.length >= 1 && shThr.some((e) => e.meta.failed && e.meta.notCompared.some((x) => /shadow failed: a core that throws/.test(x.why))), JSON.stringify({ sThr: { ...sThr, d: undefined }, shadow: shThr.map((e) => e.meta), d: sThr.d }).slice(0, 3000)]);
  const oth = studioRun({ SHADOW_CORE_340S: 'other' });
  const sOth = same(off, oth);
  const shOth = oth.evs.filter((e) => e.type === 'train.shadow');
  const mm = shOth.flatMap((e) => e.meta.mismatches).filter((m) => m.point === 'studio.end');
  await guard('3.40 (s4, studio) a core that blames another lane: the live train is unaffected and each train\'s event (the red one and the one after its early landing) carries one studio.end mismatch with both answers (the first live one hands back T-902)', () => [
    sOth.ok && shOth.length === 2 && shOth.every((e) => e.meta.mismatches.filter((m) => m.point === 'studio.end').length === 1) && /"back":\["T-902"\]/.test(mm[0].live) && mm.every((m) => m.core !== m.live), JSON.stringify({ sOth: { ...sOth, d: undefined }, mm, d: sOth.d }).slice(0, 3000)]);
  const studioMs = shOn.map((e) => e.meta.ms);

  // ================= the engine train (stand-in land command, as qa/selftest-331a.mjs) =================
  const E = path.join(T, 'engine');
  const stub = path.join(T, 'land-stub.mjs');
  fs.writeFileSync(stub, `import fs from 'node:fs'; import { spawnSync } from 'node:child_process';
const [gw, ctl, ...srcs] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const done = (code) => { fs.appendFileSync(ctl + '-runs.jsonl', JSON.stringify({ srcs, probe: process.env.STUDIO_LAND_PROBE ?? null, code }) + '\\n'); process.exit(code); };
for (const s of srcs) if (git('merge', '-q', '--no-ff', '-m', 'land ' + s, 'refs/heads/' + s).status !== 0) { git('merge', '--abort'); git('reset', '-q', '--hard', before); done(2); }
if (process.env.STUDIO_LAND_RESULT) fs.writeFileSync(process.env.STUDIO_LAND_RESULT, JSON.stringify({ gates: { tests: { status: 'pass', seconds: 1 } } }));
const red = fs.existsSync(gw + '/src/bad.txt');
if (red) console.log('Failed : Game.XTests.Fails\\n  Expected: 1  But was: 2\\n1 test(s) failed');
if (red || process.env.STUDIO_LAND_PROBE === '1') git('reset', '-q', '--hard', before);
done(red ? 1 : 0);
`);
  const engineRun = (envExtra) => {
    fs.rmSync(E, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
    const St = path.join(E, 'studio'); const R = path.join(E, 'repo'); const GW = path.join(E, 'gw'); const ctl = path.join(E, 'ctl');
    fs.cpSync(dir, St, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    for (const x of ['.studio', 'studio/beta.json', 'studio/task-holds.json', 'studio/engine', 'studio/mode.json']) fs.rmSync(path.join(St, x), { recursive: true, force: true });
    fs.mkdirSync(path.join(St, '.studio'), { recursive: true });
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'port/main'); write(R, 'Tests/XTests.cs', 'class XTests {}\n'); g(R, 'add', '-A'); g(R, 'commit', '-qm', 'm0');
    const heads = {};
    for (const [br, f] of [['feat/a', 'a.txt'], ['feat/b', 'src/bad.txt'], ['feat/c', 'c.txt']]) { g(R, 'checkout', '-q', '-B', br, 'port/main'); write(R, f, `${br}\n`); g(R, 'add', '-A'); g(R, 'commit', '-qm', br); heads[br] = g(R, 'rev-parse', 'HEAD').stdout.trim(); }
    g(R, 'checkout', '-q', '--detach', 'port/main');
    g(R, 'worktree', 'add', '-q', GW, 'port/main');
    write(St, 'studio/game.json', `${JSON.stringify({ engines: { unity: { land: `node "${fwd(stub)}" "${fwd(GW)}" "${fwd(ctl)}" {branch}`, target: 'port/main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, rules: false, batchMax: 12, landProbe: true, board: false } } }, null, 2)}\n`);
    g(St, 'init', '-q', '-b', 'main'); g(St, 'add', '-A'); g(St, 'commit', '-qm', 'studio', '--no-verify');
    fs.mkdirSync(path.join(St, '.studio', 'train'), { recursive: true });
    fs.writeFileSync(path.join(St, '.studio', 'train', 'unity-queue.json'), JSON.stringify([['T-A', 'feat/a'], ['T-B', 'feat/b'], ['T-C', 'feat/c']].map(([task, branch], i) => ({ task, agent: `porter-${i}`, branch, head: heads[branch], at: `2026-01-01T00:00:0${i}.000Z` }))));
    const ev = path.join(St, '.studio', 'events-340s.jsonl'); fs.writeFileSync(ev, '');
    const probe = path.join(T, 'probe-engine.mjs');
    fs.writeFileSync(probe, `${coreCode(St)}
import { runUnityTrain } from ${JSON.stringify(pathToFileURL(path.join(St, 'harness/unity-train.mjs')).href)};
const handed = [];
const r = await runUnityTrain({ root: process.cwd(), log: () => {}, deps: { shadowCore: core, handBack: (lane, note, o) => handed.push(lane.task + ':' + (o?.cause || '')) } });
console.log(JSON.stringify({ landed: r.landed, dropped: (r.dropped || []).map((d) => d.task), deferred: (r.deferred || []).map((d) => d.task), handed, calls: calls.n }));`);
    const t0 = Date.now();
    const p = spawnSync(process.execPath, [probe], { windowsHide: true, cwd: St, env: { ...process.env, ...base, AGENT_EVENTS_FILE: ev, STUDIO_MAIN_ROOT: St, ...envExtra }, encoding: 'utf8', timeout: 300000 });
    const l = String(p.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    let j; try { j = JSON.parse(l); } catch { j = { _raw: out(p).slice(-2000) }; }
    const runsF = (() => { try { return fs.readFileSync(`${ctl}-runs.jsonl`, 'utf8'); } catch { return ''; } })();
    const queue = (() => { try { return JSON.parse(fs.readFileSync(path.join(St, '.studio/train/unity-queue.json'), 'utf8')).map((e) => e.task); } catch { return null; } })();
    return { j, evs: readJsonl(ev), queue, lanesNow: [runsF.replace(/\b\d{8}-\d{6}-\d+/g, '<id>')], main: g(R, 'log', '--format=%H %T %s', 'port/main').stdout, shadowFile: fs.existsSync(path.join(St, '.studio/train/shadow.jsonl')), wall: Date.now() - t0 };
  };
  const eOff = engineRun({ STUDIO_TRAIN_SHADOW: 'off', SHADOW_CORE_340S: 'count' });
  const eOn = engineRun({ SHADOW_CORE_340S: 'count' });
  const eSame = same(eOff, eOn);
  const esh = eOn.evs.filter((e) => e.type === 'train.shadow');
  await guard('3.40 (s2) an engine train of three lanes, the second red on a test it does not own: with the shadow off and on, the target\'s commits, the land runs (in order, with their by-name flags), the queue, the hand-backs and the events (train.shadow removed) are identical; T-B is handed back, T-A and T-C land; every nextStep the train asked was compared and matched, and off made no call and no event (fails before this change: no train.shadow event)', () => [
    eSame.ok && eOff.j.handed?.some((x) => x.startsWith('T-B')) && eOff.j.landed?.slice().sort().join() === 'T-A,T-C' && esh.length === 1 && esh[0].meta.compared >= 3 && esh[0].meta.matched === esh[0].meta.compared && !esh[0].meta.notCompared.length
      && eOff.j.calls === 0 && !eOff.evs.some((e) => e.type === 'train.shadow') && !eOff.shadowFile,
    JSON.stringify({ eSame, shadow: esh.map((e) => e.meta), offCalls: eOff.j.calls }).slice(0, 3000)]);
  const eThr = engineRun({ SHADOW_CORE_340S: 'throw' });
  const eOth = engineRun({ SHADOW_CORE_340S: 'other' });
  const shT = eThr.evs.filter((e) => e.type === 'train.shadow');
  const shO = eOth.evs.filter((e) => e.type === 'train.shadow');
  await guard('3.40 (s3, s4, engine) a core that throws and a core that answers another step: the engine train lands exactly as with the shadow off; the first event says the shadow failed, the second carries mismatches with both answers', () => [
    same(eOff, eThr).ok && same(eOff, eOth).ok && shT[0]?.meta.failed === true && shO[0]?.meta.mismatches?.length >= 1 && shO[0].meta.mismatches.every((m) => m.point === 'engine.next' && /stop-made-up/.test(m.core) && !/stop-made-up/.test(m.live)),
    JSON.stringify({ thr: same(eOff, eThr).d, oth: same(eOff, eOth).d, shT: shT.map((e) => e.meta), shO: shO.map((e) => e.meta) }).slice(0, 3000)]);
  const engineMs = esh.map((e) => e.meta.ms);

  // ================= s5: the core's engine step against nextStep, on seeded generated rounds =================
  let seed = 34005;
  const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const sroot = path.join(T, 'shadow-root');
  let cases = 0; let steps = 0; const bad5 = [];
  for (let c = 0; c < 60; c += 1) {
    const n = 1 + Math.floor(rnd() * 8);
    const lanes = Array.from({ length: n }, (_, i) => `L${i}`);
    const red = lanes.filter(() => rnd() < 0.3);
    const flakyName = 'Made.Flaky'; const redName = 'Made.Red';
    const flakyRed = rnd() < 0.3; const tOn = rnd() < 0.5;
    const opts = { flakyRetries: pick([0, 1, 2]), bisectMax: pick([2, 3, 9]), byNameOk: rnd() < 0.5, pair: rnd() < 0.3, targetCheck: rnd() < 0.4, knownRed: rnd() < 0.3, stageRetry: rnd() < 0.3, ownTestsRed: pick([undefined, 'hold', 'hunt']), targetRedMode: pick(['stop', 'past']), pastOk: rnd() < 0.5, retryMaxFailures: pick([undefined, 0, 5]), targetRed: rnd() < 0.2 ? [flakyName] : [] };
    const id = `gen-${c}`;
    const results = [];
    let ties; let owners;
    for (let k = 0; k < 30; k += 1) {
      const args = { lanes, results, ties, owners, ...opts, flaky: (x) => x === flakyName, timeoutRetry: (F) => tOn && F.length === 1 };
      const st = nextStep(args);
      SH.engineShadow(id, args, st);
      steps += 1;
      if (['done', 'handback', 'next-round', 'wait-target', 'own'].includes(st.step)) break;
      if (st.step === 'ties') { ties = rnd() < 0.5 ? null : { suspect: pick([null, ...lanes]), tied: lanes.slice(0, 2), untied: lanes.slice(2), compile: rnd() < 0.2 ? [lanes[0]] : [] }; continue; }
      if (st.step === 'owners') { owners = rnd() < 0.5 ? {} : { [flakyRed ? flakyName : redName]: [pick(lanes)] }; continue; }
      const grp = st.group || [];
      const isRed = grp.some((x) => red.includes(x)) || (flakyRed && rnd() < 0.5);
      results.push({ kind: st.step, group: grp, status: isRed ? 'red' : 'pass', failures: isRed ? [flakyRed ? flakyName : redName] : [], byName: Boolean(st.byName), timeoutOnly: rnd() < 0.2, compileOnly: rnd() < 0.05, ...(st.check ? { check: true } : {}), ...(st.suspect ? { suspect: st.suspect } : {}), ...(st.tied ? { tied: st.tied } : {}), ...(st.n ? { n: st.n } : {}), r: { big: 'x'.repeat(50) } });
    }
    const rec = SH.shadowFlush(sroot, id, { track: 'gen' });
    cases += 1;
    if (!rec || rec.matched !== rec.compared || rec.failed) bad5.push({ c, rec });
  }
  await guard(`3.40 (s5) the core's engine step against nextStep: seed 34005, ${cases} generated trains, ${steps} steps (flaky, timeout-only, compile-only, ties, owners, by name, pairs, target checks, known red): every step the core gives from the data copy equals nextStep's (fails before this change: there is no core)`, () => [
    cases >= 40 && steps >= 40 && !bad5.length, JSON.stringify({ cases, steps, bad5: bad5.slice(0, 3) }).slice(0, 3000)]);

  // ================= s6: the studio outcome against a closed form (the first blamed lane, no search) =================
  const closed = ({ lanes, queued, after, mode, landPrefix, oneLane, red }) => {
    const o = { landed: [], back: [], deferred: [], left: [] };
    let set = lanes.slice();
    while (set.length) {
      let lost = set.find((t) => (after[t] || []).some((d) => !set.includes(d)));
      while (lost) { o.deferred.push(lost); set = set.filter((t) => t !== lost); lost = set.find((t) => (after[t] || []).some((d) => !set.includes(d))); }
      const c = set.findIndex((t) => red.includes(t));
      if (c < 0) { o.landed.push(...set); break; }
      if (mode === 'alone' || (oneLane && set.length === 1)) { o.back.push(...set.filter((t) => red.includes(t))); set = set.filter((t) => !red.includes(t)); continue; }
      o.back.push(set[c]);
      const rest = set.slice(c + 1);
      if (c > 0 && landPrefix && rest.every((t) => queued.includes(t))) { o.landed.push(...set.slice(0, c)); o.deferred.push(...rest); break; }
      set = set.filter((_, i) => i !== c);
    }
    return o;
  };
  seed = 34006;
  const bad6 = []; let n6 = 0; let withDeps = 0;
  for (let c = 0; c < 400; c += 1) {
    const n = 1 + Math.floor(rnd() * 12);
    const lanes = Array.from({ length: n }, (_, i) => `L${i}`);
    const k = Math.floor(rnd() * 4);
    const red = [...new Set(Array.from({ length: k }, () => pick(lanes)))];
    const after = {};
    if (n > 1 && rnd() < 0.4) { const b = 1 + Math.floor(rnd() * (n - 1)); after[lanes[b]] = [lanes[Math.floor(rnd() * b)]]; withDeps += 1; }
    const x = { lanes, queued: lanes.filter(() => rnd() < 0.85), after, mode: rnd() < 0.8 ? 'prefix' : 'alone', landPrefix: rnd() < 0.8, oneLane: rnd() < 0.2, red };
    const a = Q.studioEnd(x); const b = closed(x);
    const S6 = (o) => JSON.stringify(['landed', 'back', 'deferred', 'left'].map((key) => [...o[key]].sort()));
    n6 += 1;
    if (S6(a) !== S6(b)) bad6.push({ x, core: a, closed: b });
  }
  await guard(`3.40 (s6) the studio outcome on generated cases: seed 34006, ${n6} batches of 1 to 12 lanes, 0 to 3 blamed lanes, ${withDeps} with one --after dependency, prefix and alone modes, early landing on and off: the core's halving search lands, hands back and defers exactly what the closed form (the first blamed lane, found without a search) does`, () => [
    n6 >= 400 && !bad6.length, JSON.stringify(bad6.slice(0, 2)).slice(0, 3000)]);

  // ================= s7: the report =================
  const rroot = path.join(T, 'report-root');
  const now = Date.parse('2026-03-10T12:00:00Z');
  const day = (k) => new Date(now - k * 86400000).toISOString();
  const recs = [[0, 'studio', 3, 3], [0, 'unity', 12, 12], [2, 'studio', 2, 2], [3, 'unity', 9, 8], [4, 'studio', 1, 1]];
  write(rroot, '.studio/train/shadow.jsonl', `${recs.map(([k, track, cmp, m]) => JSON.stringify({ ts: day(k), train: `t${k}${track}`, track, compared: cmp, matched: m, mismatched: cmp - m, skipped: 1, mismatches: cmp > m ? [{ point: 'engine.next', live: '{"step":"bisect"}', core: '{"step":"confirm"}' }] : [], notCompared: [], ms: 1 })).join('\n')}\n`);
  const txt = SH.shadowText(rroot, { days: 7, now });
  const sum = SH.shadowSummary(rroot, { days: 7, now });
  const dl = SH.shadowDigestLine(rroot, now);
  await guard('3.40 (s7) `train shadow` on a hand-written shadow.jsonl: one row per day and track; today and two days ago are clean, yesterday had no train (skipped), three days ago had a mismatch: "clean days in a row: 2 (1 day(s) with no train skipped)"; the mismatch is printed in full below the table; the digest line gives the same count', () => [
    sum.rows.length === 5 && sum.clean === 2 && sum.empty === 1 && /clean days in a row: 2 \(1 day\(s\) with no train skipped\)/.test(txt) && /live: \{"step":"bisect"\}/.test(txt) && /core: \{"step":"confirm"\}/.test(txt) && /2026-03-07  unity\s+1\s+9\s+8\s+1\s+1/.test(txt) && /clean days in a row: 2; 27 decisions compared, 1 mismatches/.test(dl),
    `${txt}\n${dl}`]);

  // ================= s9: the cap =================
  const big = Array.from({ length: 30 }, (_, i) => ({ task: `B${i}`, fromQueue: true }));
  const t9 = performance.now();
  SH.studioBatch('cap-1', big, { mode: 'prefix', landPrefix: true, oneLane: false, depInfo: { map: new Map(), done: new Set() } });
  const r9 = SH.shadowFlush(sroot, 'cap-1', { track: 'studio', core: { studioEnd: () => { throw new Error('called'); } } });
  const lanes9 = big.map((l) => l.task);
  SH.engineShadow('cap-2', { lanes: lanes9, results: [] }, { step: 'land' }, { engineNext: () => { throw new Error('called'); } });
  const r9b = SH.shadowFlush(sroot, 'cap-2', { track: 'unity' });
  const ms9 = performance.now() - t9;
  await guard(`3.40 (s9) a batch of 30 lanes (cap ${SH.SHADOW_CAP.lanes}): studio end and engine step are "not compared: too large", the core is not called, and the hooks return in ${ms9.toFixed(1)} ms (bound 200 ms, file writes included)`, () => [
    r9?.notCompared?.[0]?.why === 'not compared: too large' && r9.compared === 0 && !r9.failed && r9b?.notCompared?.[0]?.why === 'not compared: too large' && r9b.compared === 0 && ms9 < 200, JSON.stringify({ r9, r9b, ms9 })]);

  report(`3.40 (s) info: shadow ms per train: studio ${JSON.stringify(studioMs)}, engine ${JSON.stringify(engineMs)}; wall ms off/on: studio ${off.wall}/${on.wall}, engine ${eOff.wall}/${eOn.wall}`, true, '');
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
}
