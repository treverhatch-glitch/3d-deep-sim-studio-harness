/**
 * qa/selftest-310i.mjs — 3.10 (i): view-only work does not force the full Play Mode stage.
 * play.focus.unmatched ("smoke") and play.focus.view send paths to the smoke filter; laneClass follows the same rule;
 * `engine -- play-map` prints the recorded gaps with their cost and --apply writes a proposal, never studio/game.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlOf as fileUrlRelSOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest310I({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310i-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  // Windows: the helpers below get a cut-down environment; PowerShell (used to read a process's start time and to list a
  // process tree) needs Windows' own system variables, which any real shell has. Pass those through as they are.
  if (process.platform === 'win32') for (const k of Object.keys(process.env)) if (/^(SystemRoot|windir|SystemDrive|ComSpec|PATHEXT|PATH|TEMP|TMP|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramData|ALLUSERSPROFILE|PUBLIC|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|CommonProgramFiles|CommonProgramW6432|PSModulePath|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|OS|COMPUTERNAME|HOMEDRIVE|HOMEPATH|USERNAME)$/i.test(k)) clean[k] = process.env[k];
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI)/i.test(k)) clean[k] = '';
  const u = fileUrlRelSOf(dir);
  let pn = 0;
  const run = (args, env = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: dir, env: { ...clean, NODE_OPTIONS: '', ...env }, encoding: 'utf8', timeout: 240000 });
  const probe = (code) => {
    const f = path.join(T, `probe-${++pn}.mjs`);
    fs.writeFileSync(f, code);
    const r = run([f]);
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };

  try {
    const base = { map: [{ match: '^Game/Ui/([A-Za-z]+)/', filter: 'Game.PlayTests.$1' }], smoke: 'Game.PlayTests.Smoke', skip: ['^Sim/'], ignore: ['^Docs/'] };
    const cfgs = {
      def: base,
      sm: { ...base, unmatched: 'smoke' },
      view: { ...base, view: ['^Art/', '\\.(png|fbx|mat|shader)$'] },
      viewSm: { ...base, view: ['^Art/'], unmatched: 'smoke' },
      noSmoke: { ...base, smoke: '', unmatched: 'smoke' },
      viewNoSmoke: { ...base, smoke: '', view: ['^Art/'] },
      full: { ...base, unmatched: 'full' },
    };
    const sel = probe(`import { playSelection } from ${u('harness/engine-rules.mjs')};
const C = ${JSON.stringify(cfgs)};
const s = (k, changed) => playSelection({ changed, cfg: { play: { focus: C[k] } } });
const art = ['Art/Rock.fbx', 'Art/Rock.png'];
const odd = Array.from({ length: 7 }, (_, i) => 'Game/Scenes/S' + i + '.unity');
const ui = ['Game/Ui/Hangar/P1.cs'];
console.log(JSON.stringify({
  smOdd: s('sm', odd), defOdd: s('def', odd), none: playSelection({ changed: odd, cfg: {} }),
  viewDef: s('view', art), viewSm: s('viewSm', art), viewMix: s('view', [...art, ...ui]), viewSmMix: s('viewSm', [...art, ...ui, ...odd]),
  smMix: s('sm', [...odd, ...ui, 'Sim/A.cs']),
  noSmoke: s('noSmoke', odd), viewNoSmoke: s('viewNoSmoke', art),
  skipAll: s('sm', ['Sim/A.cs']), ignAll: s('sm', ['Docs/a.md']), skipOdd: s('def', ['Sim/A.cs', 'Game/Scenes/S.unity']),
  fullOdd: s('full', odd), skipOddFull: s('full', ['Sim/A.cs', 'Game/Scenes/S.unity']),
}));`);
    await guard('3.10 (i1) with unmatched "smoke" paths no map entry takes select the smoke filter, and the why line counts them and names five (fails before this fix: the stage ran in full)', () => [
      sel.smOdd?.mode === 'focus' && sel.smOdd.filter === 'Game.PlayTests.Smoke' && /^7 went to the smoke filter because they are view or unmatched \(Game\/Scenes\/S0\.unity, .*S4\.unity, \.\.\.\)$/.test(sel.smOdd.why) && sel.smOdd.why.split(',').length === 6, JSON.stringify(sel.smOdd || sel)]);
    await guard('3.10 (i2) the default is smoke: with no unmatched setting, unmatched paths select the smoke filter and are all listed as gaps (smokePaths, unmatchedAll); with "full" set explicitly, or no play.focus, unmatched paths run the full stage as before', () => [
      sel.defOdd?.mode === 'focus' && sel.defOdd.filter === 'Game.PlayTests.Smoke' && sel.defOdd.unmatchedAll?.length === 7 && sel.defOdd.smokePaths?.length === 7 && /^7 went to the smoke filter because they are view or unmatched/.test(sel.defOdd.why)
        && sel.fullOdd?.mode === 'full' && sel.fullOdd.filter === '' && sel.fullOdd.unmatchedCount === 7 && /7 changed path\(s\) match no play\.focus\.map entry/.test(sel.fullOdd.why) && sel.none?.mode === 'full', JSON.stringify({ d: sel.defOdd, f: sel.fullOdd, n: sel.none })]);
    await guard('3.10 (i3) a view path selects the smoke under either setting; with a mapped path it is the mapped filter plus the smoke, and unmatched joins them under "smoke" (fails before this fix: view paths ran the full stage)', () => [
      sel.viewDef?.mode === 'focus' && sel.viewDef.filter === 'Game.PlayTests.Smoke' && sel.viewSm?.filter === 'Game.PlayTests.Smoke' && sel.viewMix?.filter === 'Game.PlayTests.Hangar;Game.PlayTests.Smoke' && /1 mapped by play\.focus; 2 went to the smoke filter/.test(sel.viewMix.why)
        && sel.viewSmMix?.filter === 'Game.PlayTests.Hangar;Game.PlayTests.Smoke' && /9 went to the smoke filter/.test(sel.viewSmMix.why) && sel.smMix?.filter === 'Game.PlayTests.Hangar;Game.PlayTests.Smoke' && /1 need no Play Mode \(play\.focus\.skip\)/.test(sel.smMix.why), JSON.stringify(sel)]);
    await guard('3.10 (i4) with no usable smoke filter the stage stays full and the why line says why, for unmatched and for view paths', () => [
      sel.noSmoke?.mode === 'full' && /no usable play\.focus\.smoke/.test(sel.noSmoke.why) && sel.viewNoSmoke?.mode === 'full' && /no usable play\.focus\.smoke/.test(sel.viewNoSmoke.why), JSON.stringify({ a: sel.noSmoke, b: sel.viewNoSmoke })]);
    await guard('3.10 (i7) skip and ignore behave as before under the new settings: all skip is skip, all ignore is the smoke alone, a skip path next to an unmatched path is smoke by default and full with unmatched "full"', () => [
      sel.skipAll?.mode === 'skip' && sel.ignAll?.mode === 'focus' && sel.ignAll.filter === 'Game.PlayTests.Smoke' && /play\.focus\.ignore/.test(sel.ignAll.why)
        && sel.skipOdd?.mode === 'focus' && sel.skipOdd.filter === 'Game.PlayTests.Smoke' && sel.skipOdd.unmatchedAll?.join() === 'Game/Scenes/S.unity' && sel.skipOddFull?.mode === 'full' && sel.skipOddFull.unmatched?.join() === 'Game/Scenes/S.unity',
      JSON.stringify({ a: sel.skipAll, b: sel.ignAll, c: sel.skipOdd, cf: sel.skipOddFull })]);

    // ---- laneClass and the land-parts split ----
    const G = path.join(T, 'repo');
    fs.mkdirSync(G, { recursive: true });
    const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: G, encoding: 'utf8', windowsHide: true, timeout: 60000 });
    git('init', '-q', '-b', 'port/main');
    fs.writeFileSync(path.join(G, 'README.md'), 'x\n');
    git('add', '-A'); git('commit', '-q', '-m', 'base');
    const lane = (name, files) => { git('checkout', '-q', '-b', name, 'port/main'); for (const f of files) { fs.mkdirSync(path.dirname(path.join(G, f)), { recursive: true }); fs.writeFileSync(path.join(G, f), name); } git('add', '-A'); git('commit', '-q', '-m', name); git('checkout', '-q', 'port/main'); };
    lane('lane/art', ['Art/Rock.fbx']);
    lane('lane/sim', ['Sim/A.cs']);
    lane('lane/odd', ['Game/Scenes/S.unity']);
    const cls = probe(`import { laneClass } from ${u('harness/engine-train-control.mjs')};
// this check is about the full behaviour (the default is "smoke")
const c = (k, b) => laneClass({ repo: ${JSON.stringify(G)}, target: 'port/main', cfg: { play: { focus: ${JSON.stringify({ ...cfgs.view, unmatched: 'full' })} } }, lane: { branch: b } });
const d = (b) => laneClass({ repo: ${JSON.stringify(G)}, target: 'port/main', cfg: { play: { focus: ${JSON.stringify({ ...cfgs.def, unmatched: 'full' })} } }, lane: { branch: b } });
console.log(JSON.stringify({ art: c(0, 'lane/art'), sim: c(0, 'lane/sim'), odd: c(0, 'lane/odd'), defOdd: d('lane/odd') }));`);
    const trainSrc = fs.readFileSync(path.join(dir, 'harness', 'unity-train.mjs'), 'utf8');
    await guard('3.10 (i5) laneClass gives a view-only lane "focus" (not "full"), a skip lane stays "skip", and the land-parts split (which asks laneClass for "skip") leaves the view lane with the lanes that run Play Mode (fails before this fix: the view-only lane was "full")', () => [
      cls.art === 'focus' && cls.sim === 'skip' && cls.odd === 'full' && cls.defOdd === 'full' && /laneClass\(\{ repo, target, cfg: s\.cfg, lane: l \}\) === 'skip'/.test(trainSrc), JSON.stringify(cls)]);

    // ---- play-map ----
    const R = path.join(T, 'root');
    fs.mkdirSync(path.join(R, 'studio'), { recursive: true });
    const game = JSON.stringify({ engines: { unity: { land: 'node land.mjs {branch}', target: 'port/main', play: { focus: { ...base, skip: ['^Old/'] }, times: 'TestResults/*' }, rules: { test: 'node -e "0"', focus: { test: 'node -e "0" {filter}', map: [{ match: '^Sim/Fees/', filter: 'Cat=Fees' }] } } } } });
    fs.writeFileSync(path.join(R, 'studio', 'game.json'), game);
    probe(`import { noteUnmatched } from ${u('harness/play-gaps.mjs')};
noteUnmatched(${JSON.stringify(R)}, 'unity', { train: 'a', paths: ['Sim/Fees/F.cs', 'Art/R.fbx', 'Art/S.fbx'] });
noteUnmatched(${JSON.stringify(R)}, 'unity', { train: 'b', paths: ['Art/T.fbx'] });
noteUnmatched(${JSON.stringify(R)}, 'unity', { train: 'c', paths: ['Art/U.fbx'], mode: 'smoke' });
console.log('{}');`);
    const env = { STUDIO_MAIN_ROOT: R };
    const show = run(['harness/engine.mjs', 'play-map'], env);
    const propFile = path.join(R, 'studio-proposals', 'play-map-unity.json');
    const wroteBefore = fs.existsSync(propFile);
    const app = run(['harness/engine.mjs', 'play-map', '--apply'], env);
    let doc = null; try { doc = JSON.parse(fs.readFileSync(propFile, 'utf8')); } catch { /* checked below */ }
    await guard('3.10 (i6) play-map prints the recorded gaps with the full runs each cost (smoke runs not counted) and writes nothing; --apply writes a studio proposal with the skip entry and keeps the old skip list, and studio/game.json is untouched (fails before this fix: no play-map command)', () => [
      show.status === 0 && /Art\/: 4 path\(s\), 2 full run\(s\)/.test(out(show)) && /Sim\/Fees\/: 1 path\(s\), 1 full run\(s\)/.test(out(show)) && /minutes unknown/.test(out(show)) && !wroteBefore
        && app.status === 0 && doc?.changes?.[0]?.file === 'studio/game.json' && JSON.stringify(doc.changes[0].set) === JSON.stringify({ 'engines.unity.play.focus.skip': ['^Old/', '^Sim/Fees/'] }) && fs.readFileSync(path.join(R, 'studio', 'game.json'), 'utf8') === game, JSON.stringify({ show: out(show).slice(-900), app: out(app).slice(-500), doc })]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
