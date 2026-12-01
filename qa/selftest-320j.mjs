/**
 * qa/selftest-320j.mjs — 3.20 (j): the built-in judge for the pictures an after-land step made. The review tool is a
 * stand-in Vertex (a local HTTP server STUDIO_VERTEX_BASE_URL points at, as unit 285e does), so the real road is used:
 * askTool, the key header, the usage log. A real model's answers are NOT tested here.
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { eventsOf as eventsFileOf, guardCap3000Of } from './kit.mjs';

export async function selftest320J({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s320j-${process.pid}`);
  fs.mkdirSync(path.join(T, 'studio'), { recursive: true });
  const evFile = path.join(T, 'events.jsonl');
  fs.writeFileSync(evFile, '');
  const events = eventsFileOf(evFile);
  const savedEv = process.env.AGENT_EVENTS_FILE;
  process.env.AGENT_EVENTS_FILE = evFile;
  const al = await import(pathToFileURL(path.join(dir, 'harness', 'after-land.mjs')).href);
  const BUILDS = path.join(T, 'builds');
  fs.mkdirSync(path.join(BUILDS, 'gate-1'), { recursive: true });
  // The stand-in tour: one picture per name in STUB_VIEWS.
  const run = path.join(T, 'run.mjs');
  fs.writeFileSync(run, `import fs from 'node:fs'; import path from 'node:path';
for (const v of String(process.env.STUB_VIEWS || 'hangar').split(',')) fs.writeFileSync(path.join(process.argv[2], v + '.png'), 'png-' + v);
`);
  const cmdJudge = path.join(T, 'judge.mjs');
  fs.writeFileSync(cmdJudge, `import fs from 'node:fs'; import path from 'node:path';
fs.writeFileSync(path.join(process.argv[2], 'results.json'), JSON.stringify({ scores: { cmd: { score: 50 } } }));
`);
  fs.mkdirSync(path.join(T, 'ref'), { recursive: true });
  fs.writeFileSync(path.join(T, 'ref', 'hangar.png'), 'ref-hangar');
  fs.writeFileSync(path.join(T, 'rubric.md'), 'RUBRIC-320J: no object is solid black unless it is meant to be.');
  const KEY = `k320j-${'x'.repeat(24)}`;
  // The stand-in Vertex: answers by `mode` (a function of the view), keeps what each request carried.
  const asked = [];
  let mode = () => ({ score: 8, regressions: [], note: 'fine' });
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const j = JSON.parse(body);
      const parts = j.messages[1].content;
      const view = (parts.find((p) => p.type === 'text')?.text.match(/^View: ([^.]+)\./) || [])[1];
      asked.push({ view, images: parts.filter((p) => p.type === 'image_url').map((p) => Buffer.from(p.image_url.url.split(',')[1], 'base64').toString()), system: j.messages[0].content, key: req.headers['x-goog-api-key'] === KEY });
      const a = mode(view);
      if (a === 'error') { res.writeHead(500, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: `upstream broke for ${KEY}` } })); return; }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ model: 'google/stand-in', usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110 }, choices: [{ message: { content: typeof a === 'string' ? a : `\`\`\`json\n${JSON.stringify(a)}\n\`\`\`` } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  fs.writeFileSync(path.join(T, '.env'), `VERTEX_API_KEY=${KEY}\nVERTEX_PROJECT_ID=p-320j\nSTUDIO_VERTEX_BASE_URL=http://127.0.0.1:${server.address().port}/v1\n`);
  const q = (f) => `"${f}"`;
  const cfgFor = (extra = {}) => {
    fs.writeFileSync(path.join(T, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { builds: { dir: BUILDS }, afterLand: [{ name: 'tour', when: ['^art/'], run: `${q(process.execPath)} ${q(run)} "{out}"`, timeoutMin: 2, ...extra }] } } }));
    return al.stepsOf(T, 'unity')[0];
  };
  const judge = (o = {}) => ({ judge: { tool: 'vertex:stand-in', rubric: 'rubric.md', reference: 'ref', ...o } });
  const posts = [];
  const fetchImpl = async (url, { body }) => { posts.push(JSON.parse(body.get('payload_json')).content); return { ok: true, status: 200, headers: new Headers() }; };
  const deps = { hook: { url: 'http://127.0.0.1:1/hook' }, titles: {}, post: { fetchImpl } };
  let age = 1000;
  const go = async (step, train, views = 'hangar') => { const r = await al.runStep({ root: T, engine: 'unity', step, train, tasks: ['T-1'], env: { ...process.env, STUB_VIEWS: views, STUDIO_BUDGET_STOP: '' }, deps }); const d = path.join(T, '.studio', 'engine', 'unity-after-land', 'tour', train); const t = new Date(Date.now() - (age -= 10) * 1000); try { fs.utimesSync(d, t, t); } catch { /* gone */ } return r; };
  const hist = () => { try { return fs.readFileSync(path.join(T, '.studio', 'engine', 'unity-after-land', 'tour', 'history.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const notices = () => { try { return fs.readFileSync(path.join(T, '.studio', 'comm', 'notices.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((n) => n.kind === 'afterland'); } catch { return []; } };
  const warns = () => events().filter((e) => e.type === 'engine.afterland.judge' && e.status === 'warn');
  const J = JSON.stringify;

  try {
    // ---- j1: scores land in results and history, with the rubric, the reference and the last landing's picture ----
    let step = cfgFor(judge());
    const a1 = await go(step, 'tr-1');
    const a2 = await go(step, 'tr-2');
    const usage = (() => { try { return fs.readFileSync(path.join(T, '.studio', 'vertex-usage.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } })();
    const res2 = (() => { try { return JSON.parse(fs.readFileSync(path.join(T, '.studio', 'engine', 'unity-after-land', 'tour', 'tr-2', 'results.json'), 'utf8')); } catch { return { scores: {} }; } })();
    await guard('3.20 (j1) judge { tool, rubric, reference } sends each picture with the rubric, the reference picture of its view and the last landing\'s to the review tool; its score lands in results.json, history and the post; the spend is logged (fails before this change: an object judge was ignored, nothing was judged)', () => [
      a1.status === 'done' && a2.status === 'done' && asked.length === 2 && asked.every((x) => x.key && /RUBRIC-320J/.test(x.system) && x.view === 'hangar')
        && J(asked[0].images) === J(['png-hangar', 'ref-hangar']) && J(asked[1].images) === J(['png-hangar', 'ref-hangar', 'png-hangar'])
        && res2.scores.hangar?.score === 8 && hist().length === 2 && hist()[1]?.scores?.hangar?.score === 8 && /Scores: hangar 8 \(0\)/.test(posts.at(-1))
        && usage.length === 2 && usage[0].task === 'afterland:unity:tour', J({ a1, a2, asked: asked.map((x) => ({ ...x, system: x.system.slice(0, 80) })), h: hist(), post: posts.at(-1), usage })]);

    // ---- j2: a drop raises the one alert (the default: more than 2 of 10); a small one none ----
    const n0 = notices().length;
    mode = () => ({ score: 7, regressions: [] });
    await go(step, 'tr-3');
    const small = notices().length - n0;
    mode = () => ({ score: 3, regressions: [] });
    await go(step, 'tr-4');
    const big = notices().slice(n0);
    await guard('3.20 (j2) with no alert set, the built-in judge alerts once on a score that fell more than 2 (of 10), through the 3.1 drop road; a fall of 1 raises none (fails before this change: no score, so no alert)', () => [
      small === 0 && big.length === 1 && /hangar score fell from 7 to 3/.test(big[0].text) && /nothing was rolled back/.test(big[0].text), J({ small, big })]);

    // ---- j3: a named regression is a failed assert, and a new one alerts ----
    mode = () => ({ score: 3, regressions: ['hull livery solid black'], note: 'the hull is black' });
    const n1 = notices().length;
    await go(step, 'tr-5');
    const h5 = hist().at(-1) || {};
    const al5 = notices().slice(n1);
    await guard('3.20 (j3) a regression the tool names becomes a failed assert ("<view>: <name>", the note as why) and an artefact of the view; a newly named one raises one alert (fails before this change: n/a, nothing judged)', () => [
      J(h5.asserts) === J([{ name: 'hangar: hull livery solid black', pass: false, why: 'the hull is black' }]) && J(h5.scores?.hangar?.artefacts) === J(['hull livery solid black'])
        && al5.length === 1 && /new artefact: hull livery solid black/.test(al5[0].text) && /Failed: hangar: hull livery solid black/.test(posts.at(-1)), J({ h5, al5 })]);

    // ---- j4: a garbage answer and a tool error are "not judged" ----
    const hn = hist().length; const wn = warns().length; const nn = notices().length;
    mode = () => 'Looks great to me! Score: 9/10';
    const g = await go(step, 'tr-6');
    const gPost = posts.at(-1);
    mode = () => 'error';
    const e = await go(step, 'tr-7');
    const ePost = posts.at(-1);
    const w = warns().slice(wn);
    const everywhere = [fs.readFileSync(evFile, 'utf8'), hist().map((x) => J(x)).join('\n'), gPost, ePost].join('\n');
    await guard('3.20 (j4) an answer that is not the JSON asked for, and a tool that fails, leave the view "not judged": no score, no results file, no history line, no alert, one warn event per landing and a line in the post; the step is still done and the key is in no event, history or post (fails before this change: n/a)', () => [
      g.status === 'done' && e.status === 'done' && hist().length === hn && notices().length === nn && w.length === 2
        && /hangar \(the answer was not the JSON asked for\)/.test(w[0].msg) && /hangar \(the tool failed: Vertex answered 500/.test(w[1].msg) && /Not judged: hangar/.test(gPost) && /Not judged: hangar/.test(ePost)
        && !fs.existsSync(path.join(T, '.studio', 'engine', 'unity-after-land', 'tour', 'tr-7', 'results.json')) && !everywhere.includes(KEY), J({ g, e, w: w.map((x) => x.msg), gPost, ePost })]);

    // ---- j5: maxViews caps the calls ----
    mode = () => ({ score: 9, regressions: [] });
    step = cfgFor(judge({ maxViews: 2 }));
    const c0 = asked.length; const w5 = warns().length;
    const m = await go(step, 'tr-8', 'a1,a2,a3,a4,a5');
    const w5m = warns().slice(w5);
    await guard('3.20 (j5) maxViews caps the pictures sent per landing: 5 pictures and maxViews 2 make 2 calls, the other 3 are named "not judged" in one warn event (fails before this change: n/a)', () => [
      m.status === 'done' && asked.length - c0 === 2 && Object.keys(hist().at(-1)?.scores || {}).join() === 'a1,a2' && w5m.length === 1 && w5m[0].meta.notJudged === 3 && /a3 \(over maxViews \(2\)\)/.test(w5m[0].msg), J({ m, calls: asked.length - c0, w: w5m.map((x) => x.msg) })]);

    // ---- j6: a budget stop on the tool is "not judged", with no call ----
    const quota = path.join(dir, '.studio', 'tool-quota.json');
    fs.mkdirSync(path.dirname(quota), { recursive: true });
    const hadQuota = fs.existsSync(quota) ? fs.readFileSync(quota, 'utf8') : null;
    fs.writeFileSync(quota, J({ vertex: { until: new Date(Date.now() + 3600000).toISOString(), why: 'stand-in spend guard' } }));
    const c6 = asked.length; const w6 = warns().length;
    try { await go(step, 'tr-9', 'a1'); } finally { if (hadQuota === null) fs.rmSync(quota, { force: true }); else fs.writeFileSync(quota, hadQuota); }
    const w6m = warns().slice(w6);
    await guard('3.20 (j6) a tool stopped by its budget (the review tools\' budgetStopFor) is not asked: the view is "not judged" with the reason (fails before this change: n/a)', () => [
      asked.length === c6 && w6m.length === 1 && /a1 \(budget: vertex is marked out/.test(w6m[0].msg), J({ calls: asked.length - c6, w: w6m.map((x) => x.msg) })]);

    // ---- j7: the 3.1 string form still runs a command ----
    step = cfgFor({ judge: `${q(process.execPath)} ${q(cmdJudge)} "{out}"` });
    const c7 = asked.length;
    const s = await go(step, 'tr-10');
    await guard('3.20 (j7) judge as a string is still the studio\'s command: it runs, its results.json is read, no review tool is asked (fails before this change: n/a, nothing must change)', () => [
      typeof step.judge === 'string' && s.status === 'done' && asked.length === c7 && hist().at(-1)?.scores?.cmd?.score === 50, J({ s, h: hist().at(-1) })]);

    // ---- j8: the answer's shape ----
    const lj = await import(pathToFileURL(path.join(dir, 'harness', 'land-judge.mjs')).href).catch(() => ({ parseVerdict: () => 'none', judgeSpec: () => 'none' }));
    const { parseVerdict, judgeSpec } = lj;
    const pv = [parseVerdict('{"score": 4, "regressions": ["a", "a", 3], "note": "n"}'), parseVerdict('{"score": 11}'), parseVerdict('{"score": "7"}'), parseVerdict('{"score": 5, "regressions": "x"}'), parseVerdict('score 5')];
    await guard('3.20 (j8) only a JSON object with a score from 0 to 10 (and a list of regressions, if any) is an answer; the cleaned settings default maxViews to 12 and need a tool and a rubric (fails before this change: no parser)', () => [
      J(pv) === J([{ score: 4, regressions: ['a'], note: 'n' }, null, null, null, null]) && judgeSpec({ tool: 'vertex', rubric: 'r.md' })?.maxViews === 12 && judgeSpec({ tool: 'vertex' }) === null && judgeSpec('cmd') === null, J(pv)]);
  } finally {
    server.close();
    if (savedEv === undefined) delete process.env.AGENT_EVENTS_FILE; else process.env.AGENT_EVENTS_FILE = savedEv;
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
