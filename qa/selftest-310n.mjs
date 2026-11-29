/**
 * qa/selftest-310n.mjs — 3.10 (n): what a landing shows on screen is scored, checked and remembered. An after-land step's
 * results file, its judge command, the history, drop alerts and budgets, clips in the post, `land-results`, and a 3.0-style
 * step that stays as it was. The studio's commands are stand-in scripts; the webhook is a function that keeps the form.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, guardCap3000Of, out } from './kit.mjs';

export async function selftest310N({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s310n-${process.pid}`);
  fs.mkdirSync(path.join(T, 'studio'), { recursive: true });
  const evFile = path.join(T, 'events.jsonl');
  fs.writeFileSync(evFile, '');
  const events = eventsFileOf(evFile);
  const savedEv = process.env.AGENT_EVENTS_FILE;
  process.env.AGENT_EVENTS_FILE = evFile;
  const al = await import(pathToFileURL(path.join(dir, 'harness', 'after-land.mjs')).href);
  const BUILDS = path.join(T, 'builds');
  fs.mkdirSync(path.join(BUILDS, 'gate-1'), { recursive: true });
  // The stand-in run: copies STUB_RESULTS (raw text) to results.json, writes a picture, and a clip of STUB_CLIP bytes.
  const run = path.join(T, 'run.mjs');
  fs.writeFileSync(run, `import fs from 'node:fs'; import path from 'node:path';
const out = process.argv[3];
if (process.env.STUB_RESULTS) fs.writeFileSync(path.join(out, 'results.json'), process.env.STUB_RESULTS);
fs.writeFileSync(path.join(out, 'shot-01.png'), 'png');
if (process.env.STUB_CLIP) fs.writeFileSync(path.join(out, 'clip.mp4'), Buffer.alloc(Number(process.env.STUB_CLIP), 1));
`);
  // The stand-in judge: records its {prev}, and fails when STUB_JUDGE_FAIL is set.
  const judge = path.join(T, 'judge.mjs');
  fs.writeFileSync(judge, `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.argv[2], 'judge-args.txt'), 'prev=' + process.argv[3] + '|results=' + process.argv[4]);
if (process.env.STUB_JUDGE_FAIL) process.exit(3);
`);
  const q = (f) => `"${f}"`;
  const cfgFor = (extra = {}, report2 = {}) => {
    fs.writeFileSync(path.join(T, 'studio', 'game.json'), JSON.stringify({ report: report2, engines: { unity: { builds: { dir: BUILDS }, afterLand: [{ name: 'looks', when: ['^art/'], run: `${q(process.execPath)} ${q(run)} "{build}" "{out}" "{train}"`, timeoutMin: 2, ...extra }] } } }));
    return al.stepsOf(T, 'unity')[0];
  };
  const posts = [];
  const fetchImpl = async (url, { body }) => { posts.push({ text: JSON.parse(body.get('payload_json')).content, files: body.getAll('files[0]').length ? [...Array(10).keys()].flatMap((i) => body.getAll(`files[${i}]`)).map((f) => f.name) : [] }); return { ok: true, status: 200, headers: new Headers() }; };
  const deps = { hook: { url: 'http://127.0.0.1:1/hook' }, titles: { 'T-1': 'Paint the hull' }, post: { fetchImpl } };
  const res = (o) => JSON.stringify(o);
  const go = (step, train, stub = {}, tasks = ['T-1', 'T-2']) => al.runStep({ root: T, engine: 'unity', step, train, tasks, env: { ...process.env, STUB_RESULTS: '', STUB_CLIP: '', STUB_JUDGE_FAIL: '', ...stub }, deps });
  const notices = () => { try { return fs.readFileSync(path.join(T, '.studio', 'comm', 'notices.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const hist = () => { try { return fs.readFileSync(path.join(T, '.studio', 'engine', 'unity-after-land', 'looks', 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const R = (score, extra = {}) => res({ scores: { showcase: { score, parts: { lighting: 70 }, artefacts: extra.art || [] } }, asserts: extra.asserts || [{ name: 'order', pass: true }], metrics: { frame: { value: extra.ms ?? 14.2, unit: 'ms' } } });
  const age = (train, s) => { const d = path.join(T, '.studio', 'engine', 'unity-after-land', 'looks', train); fs.utimesSync(d, new Date(Date.now() - s * 1000), new Date(Date.now() - s * 1000)); };

  try {
    // ---- n1: results are read, kept and shown ----
    let step = cfgFor({ results: 'results.json', historyKeep: 2 });
    await go(step, 'tr-1', { STUB_RESULTS: R(78, { asserts: [{ name: 'order', pass: true }, { name: 'crew', pass: false, why: 'stuck' }] }) });
    age('tr-1', 300);
    const p1 = posts.at(-1);
    await go(step, 'tr-2', { STUB_RESULTS: R(74) });
    age('tr-2', 200);
    await go(step, 'tr-3', { STUB_RESULTS: R(75) });
    const p2 = posts.at(-2);
    await guard('3.10 (n1) a step\'s results file is read, shown in the post text (scores with the change, failed asserts, metrics) and kept in history.jsonl, cut to historyKeep lines (fails before this fix: results were not read or kept)', () => [
      /Scores: showcase 78/.test(p1.text) && /Asserts: 1 of 2 passed. Failed: crew \(stuck\)/.test(p1.text) && /Metrics: frame 14.2 ms/.test(p1.text) && /Scores: showcase 74 \(-4\)/.test(p2.text)
        && hist().length === 2 && hist()[0].train === 'tr-2' && hist()[1].tasks.join() === 'T-1,T-2' && hist()[1].scores.showcase.score === 75, res({ p1, p2, hist: hist() })]);

    // ---- n2: the judge runs after the run, with {prev}; a failing judge does not fail the step ----
    step = cfgFor({ results: 'results.json', judge: `${q(process.execPath)} ${q(judge)} "{out}" "{prev}" "{results}"` });
    const outOf = (t) => path.join(T, '.studio', 'engine', 'unity-after-land', 'looks', t);
    const j1 = await go(step, 'tr-4', { STUB_RESULTS: R(75) });
    age('tr-3', 150);
    const args1 = fs.readFileSync(path.join(outOf('tr-4'), 'judge-args.txt'), 'utf8');
    const n = posts.length;
    const j2 = await go(step, 'tr-5', { STUB_RESULTS: R(75), STUB_JUDGE_FAIL: '1' });
    const args2 = fs.readFileSync(path.join(outOf('tr-5'), 'judge-args.txt'), 'utf8');
    await guard('3.10 (n2) a judge command runs after the run with {prev} (the run before) and {results}; one that fails leaves the step done, the pictures posted and a line saying the judge did not answer (fails before this fix: no judge)', () => [
      j1.status === 'done' && args1.startsWith(`prev=${outOf('tr-3')}|`) && args1.endsWith(`results=${path.join(outOf('tr-4'), 'results.json')}`) && args2.startsWith(`prev=${outOf('tr-4')}|`)
        && j2.status === 'done' && posts.length === n + 1 && posts.at(-1).files.includes('shot-01.png') && /The judge did not answer: it exited with 3/.test(posts.at(-1).text), res({ j1, j2, args1, args2, last: posts.at(-1) })]);

    // ---- n3: drops raise one alert; none without a drop ----
    step = cfgFor({ results: 'results.json', alert: { scoreDrop: 10, newArtefacts: true, assertFail: true }, budgets: { frame: { max: 16.7 } } });
    const drops = () => events().filter((e) => e.type === 'engine.afterland.drop').length;
    const seq = [['base', R(80)], ['small drop', R(72)], ['big drop', R(60)], ['artefact', R(60, { art: ['pink shader'] })], ['assert', R(60, { art: ['pink shader'], asserts: [{ name: 'order', pass: false, why: 'late' }] })], ['budget', R(60, { art: ['pink shader'], ms: 18.5 })], ['all at once', R(40, { art: ['pink shader', 'z-fight'], asserts: [{ name: 'order', pass: false }], ms: 20 })]];
    const seen = [];
    let t = 10;
    for (const [what, body] of seq) { const nb = notices().length; const nd = drops(); await go(step, `tr-${t}`, { STUB_RESULTS: body }, ['T-7', 'T-8']); age(`tr-${t}`, 90 - t); t += 1; seen.push({ what, notices: notices().length - nb, events: drops() - nd }); }
    const all = notices().filter((x) => x.kind === 'afterland');
    step = cfgFor({ results: 'results.json', budgets: { frame: { maxRise: 2 } } });
    const nr = notices().length;
    await go(step, 'tr-30', { STUB_RESULTS: R(40, { ms: 17 }) });
    age('tr-30', 50);
    await go(step, 'tr-31', { STUB_RESULTS: R(40, { ms: 19.5 }) });
    await guard('3.10 (n3) a score drop over the limit, a new artefact, a failed assert and a broken budget each raise one alert that names the landed tasks and what dropped; a small drop and a clean run raise none; a rise over maxRise raises one (fails before this fix: nothing noticed a drop)', () => [
      seen.map((x) => `${x.what}:${x.notices}:${x.events}`).join() === 'base:0:0,small drop:0:0,big drop:1:1,artefact:1:1,assert:1:1,budget:1:1,all at once:1:1'
        && all.every((x) => /T-7, T-8/.test(x.text) && /nothing was rolled back/.test(x.text)) && /fell from 72 to 60 \(-12/.test(all[0].text) && /new artefact: pink shader/.test(all[1].text) && /assert failed: order \(late\)/.test(all[2].text)
        && /frame is 18.5 ms, over its budget of 16.7 ms/.test(all[3].text) && /fell/.test(all[4].text) && /z-fight/.test(all[4].text) && /order/.test(all[4].text) && notices().length - nr === 1 && /rose from 17 to 19.5/.test(notices().at(-1).text), res({ seen, all: all.map((x) => x.text) })]);

    // ---- n4: a clip is posted like a picture; an over-size one is named ----
    step = cfgFor({ files: ['*.png', '*.mp4'], first: ['clip.mp4'] });
    await go(step, 'tr-40', { STUB_CLIP: '10' });
    const small = posts.at(-1);
    step = cfgFor({ files: ['*.png', '*.mp4'], first: ['clip.mp4'] }, { filesMaxMB: 0.00002 });
    await go(step, 'tr-41', { STUB_CLIP: '5000' });
    const big = posts.at(-1);
    await guard('3.10 (n4) files and first take clips (*.mp4) like pictures, clip first; a clip over report.filesMaxMB is left out and named in the post (fails before this fix: files was one picture glob)', () => [
      small.files.join() === 'clip.mp4,shot-01.png' && big.files.join() === 'shot-01.png' && /\n1 more in /.test(big.text) && big.text.includes('tr-41'), res({ small, big })]);

    // ---- n5: land-results prints the history with the changes ----
    const cli = spawnSync(process.execPath, ['harness/engine.mjs', 'land-results', '--root', T, '--step', 'looks'], { windowsHide: true, cwd: dir, env: { ...process.env, AGENT_EVENTS_FILE: evFile }, encoding: 'utf8', timeout: 120000 });
    const cliView = spawnSync(process.execPath, ['harness/land-results.mjs', '--root', T, '--engine', 'unity', '--view', 'showcase'], { windowsHide: true, cwd: dir, env: { ...process.env, AGENT_EVENTS_FILE: evFile }, encoding: 'utf8', timeout: 120000 });
    const line = al.afterLandLine(T, 'unity');
    await guard('3.10 (n5) npm run engine -- land-results prints the last runs as a table with the change from the run before (--view narrows it), and train status shows the last result in a few words (fails before this fix: no history or command)', () => [
      cli.status === 0 && /^unity \/ looks\ntrain\s+when\s+showcase\s+asserts\s+frame \(ms\)/m.test(out(cli)) && /tr-12\s.*60 \(-12\)/.test(out(cli)) && /tr-31\s.*40 \(0\)\s+1\/1\s+19.5 \(\+2.5\)/.test(out(cli))
        && cliView.status === 0 && !/asserts/.test(out(cliView)) && /showcase 40 \(0\), 1 of 1 asserts, frame 19.5 ms/.test(line), res({ cli: out(cli).slice(-900), view: out(cliView).slice(-300), line })]);

    // ---- n6: a malformed results file is reported; nothing throws ----
    const h0 = hist().length; const no = notices().length;
    step = cfgFor({ results: 'results.json' });
    const bad1 = await go(step, 'tr-50', { STUB_RESULTS: '{ not json' });
    const bad2 = await go(step, 'tr-51', { STUB_RESULTS: res({ scores: { v: { score: 130 } } }) });
    const bad3 = await go(step, 'tr-52', { STUB_RESULTS: res({ asserts: [{ name: 'x' }] }) });
    const evBad = events().filter((e) => e.type === 'engine.afterland.results' && e.status === 'warn');
    await guard('3.10 (n6) a malformed results file (bad JSON, a score over 100, an assert without pass) is reported by an event and a line in the post; the step is still done with its pictures; nothing is kept or alerted (fails before this fix: n/a)', () => [
      [bad1, bad2, bad3].every((b) => b.status === 'done' && b.posted) && evBad.length === 3 && /results unreadable: not valid JSON/.test(evBad[0].msg) && /0 to 100/.test(evBad[1].msg) && /could not be read/.test(posts.at(-1).text)
        && posts.at(-1).files.includes('shot-01.png') && hist().length === h0 && notices().length === no, res({ bad1, evBad: evBad.map((e) => e.msg), h0, h: hist().length })]);

    // ---- n7: a 3.0-style step is unchanged ----
    const base = path.join(T, '.studio', 'engine', 'unity-after-land');
    fs.rmSync(base, { recursive: true, force: true });
    const nn = notices().length;
    step = cfgFor({ files: '*.png', first: ['shot-01.png'] });
    const old = await go(step, 'tr-60', { STUB_RESULTS: R(10) });
    await guard('3.10 (n7) a step with none of the new keys reads no results (even if a file is there), keeps no history, raises no alert, adds no line to the post or to train status (fails before this fix: n/a, nothing must change)', () => [
      step.results === '' && step.judge === '' && step.files.join() === '*.png' && old.status === 'done' && old.posted === true && posts.at(-1).text === 'looks: landed in train tr-60\n- T-1 Paint the hull\n- T-2'
        && !fs.existsSync(path.join(base, 'looks', 'history.jsonl')) && notices().length === nn && al.afterLandLine(T, 'unity') === '', res({ step, old, text: posts.at(-1).text })]);
  } finally {
    if (savedEv === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = savedEv;
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
