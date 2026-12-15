/**
 * qa/selftest-380f.mjs — local patch: two-phase landing (harness/two-phase.mjs, docs/TWO-PHASE-LANDING.md).
 * f1 the switch: absent, or anything but on: true, is off; bad values fall back (revert to "auto"); off tells a land run nothing.
 * f2 what a land run is told: pre-land, the Play Mode stage by preLandPlay ("none" only after the script showed it defers Play).
 * f3 what a land script says: "[post-land] deferred ...", "[post-land] green|red", the report, a record for another commit.
 * f4 the step order: tip first; a red bisects over lane prefixes; the guilty lane is the first red prefix after a green one;
 *    flaky-only reds and a red that no lane owns run the tip again; the cap; no prefixes, no bisect. When a check is due.
 * f5 git: a landing's lane prefixes (the train's own chain), the revert commit of one lane (git revert's merge), a conflict.
 * f6 the tick, on a made-up repo with a stand-in land run: a red tip bisects to the guilty lane, the target moves by a revert
 *    commit (compare and swap, never a reset), its task is reopened with the failing test, the next check of the new tip is
 *    green; "propose" holds with the revert on a ref; a script that gives no verdict holds; off runs nothing.
 * No Unity runs here.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { gEnvOf, gitUserCrlfOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest380F({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s380f-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const tp = await import(pathToFileURL(path.join(dir, 'harness', 'two-phase.mjs')).href);

  await guard('380f1: two-phase landing is off unless engines.<x>.twoPhase.on is true; defaults (the remainder of Play and the build after, 1 unverified, the revert automatic: owner 2026-12-13); bad values fall back; off tells a land run nothing', () => {
    const off = [tp.twoPhaseOf({}), tp.twoPhaseOf({ twoPhase: { on: 'yes' } }), tp.twoPhaseOf({ twoPhase: [] }), tp.twoPhaseOf(null)];
    const on = tp.twoPhaseOf({ twoPhase: { on: true } });
    const bad = tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'most', maxUnverified: 0, revert: 'maybe' } });
    const ok = off.every((x) => x.on === false) && on.on && on.preLandPlay === 'selected' && on.maxUnverified === 1 && on.revert === 'auto' && on.postPlay === 'rest'
      && bad.preLandPlay === 'selected' && bad.maxUnverified === 1 && bad.revert === 'auto' && bad.notes.length === 3
      && tp.preLandEnv(off[0]) === null;
    return [ok, JSON.stringify({ off, on, bad })];
  });

  await guard('380f2: a landing run is told STUDIO_LAND_ONLY=pre-land; preLandPlay full runs all of Play, none skips it only after the script deferred Play once', () => {
    const sel = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true } }));
    const full = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'full' } }));
    // postPlay "none" is written out: the default is "rest" since 2026-12-13, and these two cases are about a studio without it.
    const none0 = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'none', postPlay: 'none' } }));
    const none1 = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'none', postPlay: 'rest' } }), { playRestAck: true });
    const none3 = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'none', postPlay: 'rest' } }));
    const none2 = tp.preLandEnv(tp.twoPhaseOf({ twoPhase: { on: true, preLandPlay: 'none', postPlay: 'none' } }), { playRestAck: true });
    const ok = sel.set.STUDIO_LAND_ONLY === 'pre-land' && !sel.set.STUDIO_PLAY_MODE && !sel.del.length
      && full.set.STUDIO_PLAY_MODE === 'full' && full.del.includes('STUDIO_PLAY_FILTER')
      && !none0.set.STUDIO_PLAY_MODE && /postPlay is not "rest"/.test(none0.note) && none1.set.STUDIO_PLAY_MODE === 'skip' && !none2.set.STUDIO_PLAY_MODE && !none3.set.STUDIO_PLAY_MODE && /has not yet shown/.test(none3.note) && /postPlay is not "rest"/.test(none2.note);
    return [ok, JSON.stringify({ sel, full, none0, none1, none2 })];
  });

  await guard('380f3: the land script\'s words: deferred stages, the post-land verdict, its report, and a report for another commit is no verdict', () => {
    const d1 = tp.deferredOf('[land] merged\n[post-land] deferred build\n[post-land] deferred play-rest (412 tests)\n');
    const d2 = tp.deferredOf('[post-land] deferred\n');
    const d3 = tp.deferredOf('nothing here', { postLand: { deferred: ['build', 'x'] } });
    const d4 = tp.deferredOf('  [post-land] deferred build (indented: not a line start)');
    const v1 = tp.verdictOf('[post-land] red\n[post-land] green\n');
    const v2 = tp.verdictOf('', { postLand: { status: 'red', commit: 'abc123', failures: ['A.B.C', ''], redStages: ['Play'] } }, 'abc1234567');
    const v3 = tp.verdictOf('[post-land] green', { postLand: { status: 'green', commit: 'ffff00' } }, 'abc1234567');
    const v4 = tp.verdictOf('[land] done');
    const ok = d1.join() === 'build,play-rest' && d2.join() === 'build' && d3.join() === 'build' && d4.length === 0
      && v1.status === 'green' && v2.status === 'red' && v2.failures.join() === 'A.B.C' && v2.redStages.join() === 'play'
      && v3.status === 'none' && /not abc12345/.test(v3.why) && v4.status === 'none';
    return [ok, JSON.stringify({ d1, d2, d3, d4, v1, v2, v3, v4 })];
  });

  await guard('380f4: the step order: tip, bisect over prefixes, guilty = first red after a green, flaky and lane-less reds run the tip again, the cap; when a check is due', () => {
    // Simulate: lanes 0..n-1, `bad` = the first lane whose prefix is red (null: no lane), every run from it on is red.
    const play = (n, bad, { flaky = false, tipRed = 1, max = 0 } = {}) => {
      const results = [];
      let tipRuns = 0;
      for (let i = 0; i < 20; i += 1) {
        const s = tp.verifyStep({ n, results, flakyOnly: flaky, max });
        if (s.step !== 'run') return { ...s, runs: results.map((x) => `${x.k}${x.status === 'pass' ? '+' : '-'}`).join(' ') };
        const red = s.k === n ? (tipRuns += 1) <= tipRed : bad !== null && s.k >= bad;
        results.push({ k: s.k, status: red ? 'red' : 'pass' });
      }
      return { step: 'loop' };
    };
    const g = play(3, null, { tipRed: 0 });
    const one = play(1, 0, { tipRed: 9 });
    const mid = play(6, 3, { tipRed: 9 });
    const first = play(6, 0, { tipRed: 9 });
    const last = play(6, 5, { tipRed: 9 });
    const flaky = play(4, null, { flaky: true, tipRed: 1 });
    const outside = play(4, null, { tipRed: 9 });
    const capped = play(12, 6, { tipRed: 9, max: 1 });
    const nob = tp.verifyStep({ n: 3, results: [{ k: 3, status: 'red' }], bisectOk: false });
    const st = (n) => ({ entries: Array.from({ length: n }, (_, i) => ({ train: `t${i}`, lanes: [{ task: `T-${i}` }] })) });
    const cap = { maxUnverified: 2 };
    const due = [tp.verifyDue({ st: st(0), tp: cap, queued: 0 }).due, tp.verifyDue({ st: st(1), tp: cap, queued: 3 }).due, tp.verifyDue({ st: st(1), tp: cap, queued: 0 }).due, tp.verifyDue({ st: st(2), tp: cap, queued: 3 }).due];
    const ok = g.step === 'green' && !g.flaky && one.step === 'guilty' && one.k === 0 && mid.step === 'guilty' && mid.k === 3 && first.k === 0 && last.k === 5
      && flaky.step === 'green' && flaky.flaky === true && flaky.runs === '4- 4+' && outside.step === 'outside' && capped.step === 'capped' && nob.step === 'nobisect'
      && due.join() === 'false,false,true,true';
    return [ok, JSON.stringify({ g, one, mid, first, last, flaky, outside, capped, nob, due })];
  });

  // ---- a made-up engine repo: main, three lanes (B breaks), a train's chain and a landed merge with a record commit ----
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const gEnv = gEnvOf(ident);
  const g = gitUserCrlfOf(gEnv);
  const R = path.join(T, 'repo');
  const mk = () => {
    fs.rmSync(R, { recursive: true, force: true });
    fs.mkdirSync(R, { recursive: true });
    g(R, 'init', '-q', '-b', 'main');
    fs.writeFileSync(path.join(R, 'base.txt'), 'base\n');
    g(R, 'add', '-A'); g(R, 'commit', '-qm', 'base');
    for (const [b, f, txt] of [['lane-a', 'a.txt', 'a\n'], ['lane-b', 'bad.txt', 'breaks the build\n'], ['lane-c', 'c.txt', 'c\n']]) {
      g(R, 'checkout', '-q', '-b', b, 'main');
      fs.writeFileSync(path.join(R, f), txt);
      g(R, 'add', '-A'); g(R, 'commit', '-qm', b);
    }
    g(R, 'checkout', '-q', 'main');
  };
  const rev = (x) => String(g(R, 'rev-parse', x).stdout).trim();
  const child = (code, extra = {}) => {
    const f = path.join(T, `probe-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
    fs.writeFileSync(f, code);
    const clean = {};
    for (const k of Object.keys(process.env)) if (/^STUDIO_/.test(k)) clean[k] = '';
    const r = spawnSync(process.execPath, [f], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 120000, env: { ...process.env, ...clean, ...ident, ...extra } });
    const l = String(r.stdout || '').split('\n').filter((x) => x.startsWith('{')).pop();
    try { return JSON.parse(l); } catch { return { _raw: out(r).slice(-2500) }; }
  };
  const U = (rel) => JSON.stringify(pathToFileURL(path.join(dir, rel)).href);
  // Lands lanes A, B, C as a train does (chainOnTarget, a --no-ff merge of the chain, a record commit) and returns the commits.
  const landCode = `
import { spawnSync } from 'node:child_process';
import fs from 'node:fs'; import path from 'node:path';
import { chainOnTarget } from ${U('harness/unity-train.mjs')};
const R = ${JSON.stringify(R)};
const g = (...a) => spawnSync('git', a, { cwd: R, encoding: 'utf8' });
const rev = (x) => g('rev-parse', x).stdout.trim();
const from = rev('main');
const lanes = ['a', 'b', 'c'].map((x) => ({ task: 'T-' + x.toUpperCase(), branch: 'lane-' + x, head: rev('lane-' + x), agent: 'ag' }));
const c = chainOnTarget(R, from, lanes, 'train1', 'unity', { union: [] });
const merge = g('commit-tree', rev(c.head + '^{tree}'), '-p', from, '-p', c.head, '-m', 'land train1').stdout.trim();
g('update-ref', 'refs/heads/main', merge);
g('checkout', '-q', '-f', 'main');
fs.writeFileSync(path.join(R, 'LANDINGS.md'), 'record\\n'); g('add', '-A'); g('commit', '-qm', 'land: record');
console.log(JSON.stringify({ from, merge, to: rev('main'), chain: c.head, lanes, included: c.included.length }));
`;

  await guard('380f5: a landing\'s lane prefixes are the train\'s chain; the revert of one lane undoes only it; a later change to its lines conflicts', () => {
    mk();
    const L = child(landCode);
    const r = child(`
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import { chainPrefixes, revertCommit } from ${U('harness/two-phase.mjs')};
const R = ${JSON.stringify(R)};
const L = ${JSON.stringify(L)};
const g = (...a) => spawnSync('git', a, { cwd: R, encoding: 'utf8' });
const files = (c) => g('ls-tree', '--name-only', c).stdout.trim().split('\\n').sort().join(',');
const c = chainPrefixes(R, { from: L.from, to: L.to, lanes: L.lanes });
const p = c.prefixes || [];
const rv = revertCommit(R, { tip: L.to, prefix: p[1]?.prefix, before: p[1]?.before, task: 'T-B', train: 'train1', tests: ['Build.Win64'] });
const msg = rv.sha ? g('log', '-1', '--format=%B', rv.sha).stdout : '';
const parent = rv.sha ? g('rev-parse', rv.sha + '^').stdout.trim() : '';
// A later commit changes bad.txt: the revert of B now conflicts.
g('checkout', '-q', '-f', 'main');
fs.writeFileSync(R + '/bad.txt', 'changed later\\n'); g('add', '-A'); g('commit', '-qm', 'later');
const tip2 = g('rev-parse', 'main').stdout.trim();
const rc = revertCommit(R, { tip: tip2, prefix: p[1]?.prefix, before: p[1]?.before, task: 'T-B' });
console.log(JSON.stringify({ merge: c.merge, n: p.length, tasks: p.map((x) => x.task), pre: p.map((x) => files(x.prefix)), bef0: p[0]?.before, rv: Boolean(rv.sha), after: rv.sha ? files(rv.sha) : '', parentOk: parent === L.to, trailer: /Studio-Post-Land-Revert: T-B /.test(msg), conflict: Boolean(rc.conflict), cfiles: rc.files || [] }));
`);
    const ok = L.included === 3 && r.merge === L.merge && r.n === 3 && r.tasks.join() === 'T-A,T-B,T-C' && r.bef0 === L.from
      && r.pre[0] === 'a.txt,base.txt' && r.pre[1] === 'a.txt,bad.txt,base.txt' && r.pre[2] === 'a.txt,bad.txt,base.txt,c.txt'
      && r.rv && r.after === 'LANDINGS.md,a.txt,base.txt,c.txt' && r.parentOk && r.trailer && r.conflict && r.cfiles.includes('bad.txt');
    return [ok, JSON.stringify({ L, r })];
  });

  // The tick with a stand-in land run: red when the commit it is given holds bad.txt; it records what it was told.
  const tickCode = (cfg, { verdict = true, reopen = true } = {}) => `
import fs from 'node:fs'; import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { recordLanding, twoPhaseTick, readState, twoPhaseLine } from ${U('harness/two-phase.mjs')};
const R = ${JSON.stringify(R)};
const ROOT = ${JSON.stringify(path.join(T, 'studio'))};
const L = JSON.parse(process.env.LANDED);
const g = (...a) => spawnSync('git', a, { cwd: R, encoding: 'utf8' });
const told = [];
const land = async ({ branch, env }) => {
  const c = g('rev-parse', 'refs/heads/' + branch).stdout.trim();
  const has = g('cat-file', '-e', c + ':bad.txt').status === 0;
  told.push({ c: c.slice(0, 8), only: env.STUDIO_LAND_ONLY, probe: env.STUDIO_LAND_PROBE, play: env.STUDIO_PLAY_MODE, named: env.STUDIO_LAND_RETRY_TESTS || '' });
  const text = ${verdict} ? '[post-land] ' + (has ? 'red' : 'green') + '\\n' : '[land] ran\\n';
  return { status: has ? 'red' : 'pass', text, report: null, failures: has ? ['Build.Win64'] : [] };
};
const reopened = [];
const deps = { land, ${reopen ? "reopen: (t, note) => { reopened.push({ t, note }); return true; }" : ''} };
const cfg = ${JSON.stringify(cfg)};
const logs = [];
const log = (m) => logs.push(m);
const rec = process.env.RECORD === '1' ? recordLanding({ root: ROOT, engine: 'unity', repo: R, train: 'train1', from: L.from, to: L.to, lanes: L.lanes, text: '[land] merged\\n[post-land] deferred build\\n', log }) : null;
const before = g('rev-parse', 'main').stdout.trim();
const t1 = await twoPhaseTick({ root: ROOT, engine: 'unity', cfg, repo: R, target: 'main', queued: Number(process.env.QUEUED || 0), id: 'tick1', log, deps, refPrefix: 'unity-train/' });
const mid = g('rev-parse', 'main').stdout.trim();
const st1 = readState(ROOT, 'unity');
const t2 = process.env.TWICE === '1' ? await twoPhaseTick({ root: ROOT, engine: 'unity', cfg, repo: R, target: 'main', queued: 0, id: 'tick2', log, deps, refPrefix: 'unity-train/' }) : null;
const st2 = readState(ROOT, 'unity');
const ev = (() => { try { return fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').trim().split('\\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
const refs = g('for-each-ref', '--format=%(refname)', 'refs/heads/unity-train/').stdout.trim().split('\\n').filter(Boolean);
const midFiles = g('ls-tree', '--name-only', mid).stdout.trim().split('\\n').sort().join(',');
const midParent = g('rev-parse', mid + '^').stdout.trim();
const notices = (() => { try { return fs.readFileSync(path.join(ROOT, '.studio', 'comm', 'notices.jsonl'), 'utf8').trim().split('\\n').filter(Boolean).length; } catch { return 0; } })();
console.log(JSON.stringify({ rec, t1, t2, before, mid, midFiles, midParentIsBefore: midParent === before, st1: { n: st1.entries.length, hold: st1.hold, lanes: st1.entries.flatMap((e) => e.lanes.map((l) => l.task)), history: st1.history.map((h) => h.kind) }, st2: { n: st2.entries.length, hold: st2.hold, history: st2.history.map((h) => h.kind) }, told, reopened, kinds: ev.filter((e) => /post_land/.test(e.type)).map((e) => e.meta.kind), refs, notices, line: twoPhaseLine(ROOT, 'unity'), stateFile: fs.existsSync(path.join(ROOT, '.studio', 'engine', 'unity-post-land.json')), logs }));
`;
  const tick = (cfg, extra = {}, o = {}) => {
    mk();
    const L = child(landCode);
    fs.rmSync(path.join(T, 'studio'), { recursive: true, force: true });
    fs.mkdirSync(path.join(T, 'studio'), { recursive: true });
    const ev = path.join(T, `events-${Math.random().toString(36).slice(2)}.jsonl`);
    return { L, r: child(tickCode(cfg, o), { LANDED: JSON.stringify(L), AGENT_EVENTS_FILE: ev, RECORD: '1', ...extra }) };
  };

  await guard('380f6a: a red tip bisects to the guilty lane, which is reverted by a revert commit (no reset) and reopened with its failing test; the next check is green', () => {
    const { L, r } = tick({ twoPhase: { on: true, maxUnverified: 1, revert: 'auto' } }, { TWICE: '1' });
    const asked = r.told || [];
    // maxUnverified 1: the revert's own check is one unverified landing, so this train stops after the revert.
    const ok = r.rec?.recorded === true && r.t1?.go === false && /reverted on main/.test(r.t1?.message || '') && r.mid !== r.before && r.midParentIsBefore && r.midFiles === 'LANDINGS.md,a.txt,base.txt,c.txt'
      && asked.length >= 3 && asked.every((x) => x.only === 'post-land' && x.probe === '1' && x.play === 'skip')
      && r.reopened.length === 1 && r.reopened[0].t === 'T-B' && /Build\.Win64/.test(r.reopened[0].note) && /git revert/.test(r.reopened[0].note)
      && r.st1.n === 1 && r.st1.lanes.join() === 'T-C' && r.st1.history.includes('reverted')
      && r.t2?.go === true && r.st2.n === 0 && r.st2.history.includes('verified') && !r.st2.hold
      && ['queued', 'red', 'reverted', 'verified'].every((k) => r.kinds.includes(k)) && r.refs.length === 0 && r.notices >= 2;
    return [ok, JSON.stringify({ L: { from: L.from, to: L.to }, r })];
  });

  await guard('380f6b: revert "propose" holds every train with the revert commit on a ref, and the target does not move', () => {
    const { r } = tick({ twoPhase: { on: true, maxUnverified: 1, revert: 'propose' } }, { TWICE: '1' });
    const ok = r.t1?.go === false && r.mid === r.before && r.st1.hold?.kind === 'revert-proposed' && r.st1.hold?.task === 'T-B'
      && r.refs.includes('refs/heads/unity-train/post-land-revert/T-B') && r.t2?.go === false && /holds/.test(r.t2?.message || '') && r.reopened.length === 0 && /HELD/.test(r.line);
    return [ok, JSON.stringify(r)];
  });

  await guard('380f6c: a land script that runs but gives no post-land verdict holds the trains and nobody is reverted', () => {
    const { r } = tick({ twoPhase: { on: true, maxUnverified: 1 } }, {}, { verdict: false });
    const ok = r.t1?.go === false && r.mid === r.before && r.st1.hold?.kind === 'not-honoured' && r.reopened.length === 0 && r.kinds.includes('not-honoured');
    return [ok, JSON.stringify(r)];
  });

  await guard('380f6d: under maxUnverified with lanes waiting, no check runs and the train lands on top; off runs nothing and writes nothing', () => {
    const { r } = tick({ twoPhase: { on: true, maxUnverified: 2 } }, { QUEUED: '2' });
    mk();
    const L = child(landCode);
    fs.rmSync(path.join(T, 'studio'), { recursive: true, force: true });
    fs.mkdirSync(path.join(T, 'studio'), { recursive: true });
    const off = child(tickCode({}), { LANDED: JSON.stringify(L), AGENT_EVENTS_FILE: path.join(T, 'events-off.jsonl'), RECORD: '0', QUEUED: '0' });
    const ok = r.t1?.go === true && r.told.length === 0 && r.st1.n === 1 && r.mid === r.before
      && off.t1?.go === true && off.told.length === 0 && off.stateFile === false && off.kinds.length === 0 && off.line === '' && off.mid === off.before;
    return [ok, JSON.stringify({ r, off })];
  });

  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the temp sweep */ }
}
