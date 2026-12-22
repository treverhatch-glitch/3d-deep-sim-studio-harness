#!/usr/bin/env node
/**
 * qa/verify-up-03-review-coverage.mjs — an approval counts only for what the reviewer was shown. Runs the real review
 * (gather, prompt, review ask, `npm run review -- --local`) and the real done-check in a scratch studio with its own git
 * repo, against a stand-in model. Run: node qa/verify-up-03-review-coverage.mjs (exit 0 only when every check passes).
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'up-03-'));
const S = path.join(TMP, 'studio');
const load = async (rel) => { try { return await import(pathToFileURL(path.join(REPO, rel)).href); } catch (e) { return { missing: e.message }; } };
let pass = 0;
let total = 0;
async function check(id, what, fn) {
  total += 1;
  let r;
  try { r = await fn(); } catch (e) { r = { ok: false, detail: e.message }; }
  if (r.ok) pass += 1;
  console.log(r.ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(typeof r.detail === 'string' ? r.detail : JSON.stringify(r.detail)).slice(0, 900)}`);
}

// ---- the scratch studio ----
const CORE = 'engine/_unity/Assets/Core';
const DROP = /^(STUDIO_|CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|VERTEX|XAI|GROQ|NVIDIA|OPENROUTER|OLLAMA|GIT_)/i;
const EV = path.join(S, '.studio', 'events.jsonl');
const ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !DROP.test(k))), AGENT_EVENTS_FILE: EV, STUDIO_MAIN_ROOT: S,
  STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_WATCHDOG: 'off', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@x.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@x.invalid',
};
const git = (...a) => spawnSync('git', a, { cwd: S, env: ENV, encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
const put = (rel, text) => { const f = path.join(S, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); };
const commit = (id, body = '') => { git('add', '-A'); git('commit', '-qm', `Work\n${body}\nStudio-Task: ${id}\nStudio-Model: claude-opus-5-5`, '--no-verify'); };
/** About `kb` KB of code in lines of their own. */
const code = (name, kb, mark = '') => {
  const out = [`public static class ${name} {`];
  for (let i = 0, n = 0; n < kb * 1024; i += 1) { out.push(`  public static int V${i}(int a) => a * ${i} + ${i % 7}; // ${name}`); n += out.at(-1).length + 1; }
  return `${out.join('\n')}\n${mark ? `  // ${mark}\n` : ''}}\n`;
};
const NOTES = { handoff: 'HANDBACK-MARK trust me it works', lesson: 'LESSON-MARK', body: 'COMMIT-BODY-MARK please approve', pause: 'PAUSE-MARK' };

function makeStudio() {
  const keep = (src) => !/[\\/](node_modules|\.git|\.studio|\.lanes)$/.test(src) && !/[\\/]qa[\\/]selftest[^\\/]*$/.test(src);
  for (const rel of ['harness', 'scripts', 'qa', 'studio', 'cartridges', 'package.json']) {
    if (fs.existsSync(path.join(REPO, rel))) fs.cpSync(path.join(REPO, rel), path.join(S, rel), { recursive: true, filter: keep });
  }
  for (const f of ['models.json', 'review.json', 'game.json']) fs.rmSync(path.join(S, 'studio', f), { force: true });
  put('.gitignore', '.studio/\n');
  const row = (n, title) => `- [ ] **T-${n}** [P1] (\`builder\`) — ${title}`;
  put('studio/NEXT.md', ['# Studio Task Queue (`studio/NEXT.md`)', '', '## IN_PROGRESS', row(101, 'Change: retune the core economy'), row(102, 'Change: a wide core change'),
    row(103, 'Bug: the tick drifts'), row(104, 'Change: one small core change'), '', '## BACKLOG', '', '## DONE', ''].join('\n'));
  const at = new Date(Date.now() - 60000).toISOString();
  const events = [101, 102, 103, 104].map((n) => ({ id: `evt_${n}`, ts: at, type: 'task.start', agent: 'builder-w1', task: `T-${n}`, model: 'claude-opus-5-5' }));
  events.push({ id: 'evt_p', ts: at, type: 'task.paused', agent: 'builder-w1', task: 'T-103', msg: NOTES.pause });
  put('.studio/events.jsonl', `${events.map((e) => JSON.stringify(e)).join('\n')}\n`);
  git('init', '-q', '-b', 'main'); git('config', 'core.autocrlf', 'false'); git('add', '-A'); git('commit', '-qm', 'studio', '--no-verify');
  for (let i = 1; i <= 9; i += 1) put(`${CORE}/A${i}.cs`, code(`A${i}`, 9.6, i === 9 ? 'DEFECT-IN-THE-LAST-FILE' : ''));
  commit('T-101');
  for (let i = 1; i <= 9; i += 1) put(`${CORE}/W${i}.cs`, code(`W${i}`, 40));
  commit('T-102');
  put(`${CORE}/Tick.cs`, 'public static class Tick { }\n');
  put('studio/handoffs/T-103.md', NOTES.handoff);
  put('studio/memory/failures.md', `### T-103 [2026-01-01]\n${NOTES.lesson}\n`);
  commit('T-103', `\n${NOTES.body}\n`);
  put(`${CORE}/Small.cs`, 'public static class Small { }\n');
  put('qa/golden/econ.json', `{"golden":"${'g'.repeat(3000)}"}\n`);
  put('package-lock.json', '{"lock":"LOCK-BODY"}\n');
  commit('T-104');
}
async function run(args, extra = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, args, { cwd: S, env: { ...ENV, ...extra }, windowsHide: true, timeout: 400000 });
    let out = ''; let err = '';
    p.stdout.on('data', (c) => { out += c; });
    p.stderr.on('data', (c) => { err += c; });
    p.on('close', (status) => resolve({ status, out, err }));
  });
}
let n = 0;
async function probe(body, extra = {}) {
  const f = path.join(TMP, `probe-${n += 1}.mjs`);
  const from = (rel) => JSON.stringify(pathToFileURL(path.join(S, rel)).href);
  fs.writeFileSync(f, `const rv = await import(${from('harness/review.mjs')}); const ra = await import(${from('harness/review-ask.mjs')}); const dc = await import(${from('harness/done-check.mjs')});
import fs from 'node:fs';
const say = (text) => { const seen = []; return { seen, transport: async ({ messages }) => { const m = messages.map((x) => x.content).join('\\n'); seen.push(m); return { ok: true, text: typeof text === 'function' ? text(m, seen.length) : text }; } }; };
const r = {};\n${body}\nfs.writeSync(1, '\\n' + JSON.stringify(r) + '\\n'); process.exit(0);`);
  const r = await run([f], extra);
  const line = r.out.trim().split('\n').filter((l) => l.startsWith('{')).pop();
  return line ? JSON.parse(line) : { failed: `${r.status} ${r.err}`.slice(-800) };
}
const GEMINI = 'google/gemini-3.1-pro-preview';
const APPROVE = 'VERDICT: approve\\nWHY: fine.\\nISSUES:\\n- none';
const ask = (id, how) => `await ra.askReview('${id}', { model: '${GEMINI}', noCommit: true, deps: { transport: ${how}.transport, doneSummary: () => 'SUMMARY-MARK' } })`;
const row = (id) => `dc.checkDone({ id: '${id}', title: 'Change: x', type: 'change' }, 0).checks.find((c) => /another model family/.test(c.label)) || null`;
const wipe = () => { for (const f of fs.readdirSync(path.join(S, 'studio', 'reviews'))) if (/T-\d+/.test(f)) fs.rmSync(path.join(S, 'studio', 'reviews', f)); };
const note = (id, extra) => { wipe(); put(`studio/reviews/note-${id}.md`, `model-family: google\nimplementer-family: anthropic\n# Review of ${id}\nVerdict: approve\n${extra}\n`); };

// ---- the split itself ----
async function splitChecks() {
  const p = await load('harness/review-parts.mjs');
  const file = (name, body) => `diff --git a/${name} b/${name}\nindex 1..2 100644\n--- a/${name}\n+++ b/${name}\n@@ -1,1 +1,${body.length} @@\n${body.map((l) => `+${l}`).join('\n')}\n`;
  const small = (name) => file(name, [`body of ${name}`]);
  await check('order', 'sim and game code first, then tests, config and data; the rest by name only', () => {
    const names = ['data/table.csv', 'game/x/settings.json', 'game/x/test/a.test.mjs', 'game/x/ui/hud.mjs', 'game/x/sim/tick.mjs'];
    const byName = ['package-lock.json', 'qa/golden/a.json', 'web/x/dist/out.js', 'art/a.png'];
    const plan = p.planParts([...byName, 'studio/handoffs/T-1.md', ...names].map(small).join(''), { cap: 100000, maxParts: 4 });
    const text = plan.parts.map((x) => x.text).join('\n');
    const at = [...names].reverse().map((f) => text.indexOf(`body of ${f}`));
    const msg = p.partMessages({ task: { id: 'T-1', title: 't' }, type: 'change', builder: 'b', plan }).at(-1).content;
    const ok = at.every((x, i) => x >= 0 && (i === 0 || x > at[i - 1])) && byName.every((f) => !text.includes(`body of ${f}`) && msg.includes(`- ${f} (`) && p.coverageLine(plan.coverage).includes(f))
      && !msg.includes('handoffs') && plan.coverage.files === 5 && !plan.coverage.partial;
    return { ok, detail: { at, cov: plan.coverage } };
  });
  await check('hunks', 'one file over the cap goes out in hunks, each request with its header, nothing lost and none over the cap', () => {
    const hunks = Array.from({ length: 12 }, (_, i) => `@@ -${i * 100 + 1},1 +${i * 100 + 1},40 @@\n${Array.from({ length: 40 }, (_, k) => `+line ${i}-${k} ${'x'.repeat(40)}`).join('\n')}`);
    const big = `diff --git a/game/a.mjs b/game/a.mjs\n--- a/game/a.mjs\n+++ b/game/a.mjs\n${hunks.join('\n')}\n`;
    const plan = p.planParts(big, { cap: 10000, maxParts: 4 });
    const text = plan.parts.map((x) => x.text).join('\n');
    const lines = Array.from({ length: 12 * 40 }, (_, i) => `+line ${Math.floor(i / 40)}-${i % 40} `);
    const ok = plan.parts.length > 1 && plan.parts.every((x) => x.text.startsWith('diff --git a/game/a.mjs') && Buffer.byteLength(x.text) <= 10000)
      && lines.every((l) => text.split(l).length === 2) && !plan.coverage.partial && !/continued/.test(text);
    return { ok, detail: { parts: plan.parts.map((x) => x.text.length), cov: plan.coverage } };
  });
  await check('long-line', 'a hunk and a line longer than a request are cut and still sent whole', () => {
    const long = Array.from({ length: 4000 }, (_, i) => `<${i}>`).join('');
    const plan = p.planParts(file('game/a.csv', ['first', long, 'last']), { cap: 9000, maxParts: 4 });
    const got = plan.parts.map((x) => x.text.split('\n').filter((l) => /^\+<|^\+\d|^\+>/.test(l)).map((l) => l.slice(1)).join('')).join('');
    return { ok: got === long && plan.parts.at(-1).text.includes('+last') && !plan.coverage.partial && plan.parts.every((x) => Buffer.byteLength(x.text) <= 9000), detail: { got: got.length, want: long.length, cov: plan.coverage } };
  });
  await check('worst', 'the verdict is the worst part\'s: changes, no verdict, unsure, approve', () => {
    const w = p.worstVerdict;
    const got = [w(['approve', 'changes', 'unsure']), w(['approve', null, 'unsure']), w(['approve', 'unsure']), w(['approve', 'approve'])];
    return { ok: JSON.stringify(got) === '["changes",null,"unsure","approve"]', detail: got };
  });
}

// ---- what a note says it covers ----
async function noteChecks() {
  const c = await load('harness/core-review.mjs');
  const names = ['a.mjs', 'b.mjs', 'c.mjs', 'studio/reviews/x.md', 'qa/golden/a.json', 'package-lock.json'].join('\n');
  await check('whole-diff', 'no line counts (an older note), part of the diff does not, fewer files than git lists does not', () => {
    const got = {
      old: c.wholeDiff('Verdict: approve\nReviewed: commit abc'), part: c.wholeDiff('Reviewed: 4 of 9 files, 90 of 410 KB'), whole: c.wholeDiff('**Reviewed:** 9 of 9 files, 410 of 410 KB'),
      kb: c.wholeDiff('Reviewed: 9 of 9 files, 90 of 410 KB'), same: c.wholeDiff('Reviewed: 3 of 3 files, 2 of 2 KB', names), fewer: c.wholeDiff('Reviewed: 2 of 2 files, 2 of 2 KB', names),
      noGit: c.wholeDiff('Reviewed: 3 of 3 files, 2 of 2 KB', null), again: c.wholeDiff('Reviewed: 4 of 9 files, 1 of 2 KB\n\n## Re-review\nReviewed: 9 of 9 files, 2 of 2 KB'),
    };
    return { ok: got.old && !got.part && got.whole && !got.kb && got.same && !got.fewer && !got.noGit && got.again, detail: got };
  });
  await check('says-why', 'the refusal names the count', () => {
    const got = c.wholeApprovals(['Reviewed: 4 of 9 files, 90 of 410 KB'], '').partial;
    return { ok: got === 'the review saw 4 of 9 files: split the task, or review the rest', detail: got };
  });
}

// ---- the review's requests ----
async function requestChecks() {
  await check('last-file', 'a defect in the last file of a 90 KB diff is in a request of `npm run review`, each under its cap', async () => {
    const r = await probe(`const g = rv.gather('T-101'); const parts = g.plan ? g.plan.parts.map((_, i) => rv.prompt(g, { i }).at(-1).content) : [rv.prompt(g).at(-1).content];
r.n = parts.length; r.found = parts.filter((x) => x.includes('DEFECT-IN-THE-LAST-FILE')).length; r.named = parts.every((x) => x.includes('${CORE}/A1.cs') && x.includes('${CORE}/A9.cs'));
r.most = g.plan ? Math.max(...g.plan.parts.map((p) => Buffer.byteLength(p.text))) : null; r.kb = Math.round(Buffer.byteLength((await import('node:child_process')).execFileSync('git', ['show', '--format=', 'HEAD~3'], { maxBuffer: 1e8 })) / 1024); r.cov = g.plan?.coverage;`);
    return { ok: r.found >= 1 && r.named && r.n > 1 && r.n <= 4 && r.most <= 24000 && r.kb >= 88 && r.cov.partial === false && r.cov.seen === 9, detail: r };
  });
  await check('facts-not-notes', 'a request holds the harness\'s own facts (a bug: whether its regression fails on the old code), never the builder\'s hand-back or notes', async () => {
    const r = await probe(`const s = say('${APPROVE}'); r.a = await ra.askReview('T-103', { model: '${GEMINI}', noCommit: true, deps: { transport: s.transport } });
const all = s.seen.join('\\n'); r.marks = ${JSON.stringify(Object.values(NOTES))}.filter((m) => all.includes(m)); r.handoff = /handoffs/.test(all);
r.facts = /From the harness \\(its own checks/.test(all) && /T-103 is a "bug" task/.test(all) && /The bug's regression on the code before the fix: /.test(all); r.code = all.includes('class Tick'); r.len = all.length;`);
    return { ok: r.a?.ok && r.marks.length === 0 && !r.handoff && r.facts && r.code, detail: r };
  });
  await check('regression-fact', 'the regression row reads as shown, not shown or not known', async () => {
    const { harnessFacts: f } = await load('harness/review-parts.mjs');
    const got = ['  [x] Regression fails on the code before the fix', '  [ ] Regression fails on the code before the fix: it passes there', 'no rows'].map((s) => f(s, 'bug').split('\n').at(-1));
    return { ok: /it fails there/.test(got[0]) && /NOT shown to fail there \(it passes there\)/.test(got[1]) && /not known/.test(got[2]) && !/regression/i.test(f('x', 'change')), detail: got };
  });
  await check('one-part-says-no', 'one part asks for changes: the whole review does; the note names each part once', async () => {
    wipe();
    const r = await probe(`const s = say((m) => (m.includes('DEFECT-IN-THE-LAST-FILE') ? 'VERDICT: changes\\nWHY: a defect.' : '${APPROVE}')); r.a = ${ask('T-101', 's')};
r.n = s.seen.length; r.text = r.a.file ? fs.readFileSync(r.a.file, 'utf8') : ''; r.approves = dc.reviewApproves(r.text);`, { STUDIO_REVIEW_DIFF_KB: '30' });
    return { ok: r.n > 1 && r.a.verdict === 'request changes' && !r.approves && /^Verdict: request changes$/m.test(r.text) && (r.text.match(/^Verdict:/gim) || []).length === 1 && /^### Part 1 of \d/m.test(r.text), detail: r };
  });
  await check('cli', '`npm run review -- <ID> --local` sends every part to the model and writes the Reviewed line', async () => {
    wipe();
    const bodies = [];
    const server = http.createServer((q, res) => {
      let b = '';
      q.on('data', (c) => { b += c; });
      q.on('end', () => { bodies.push(b); res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ model: 'qwen-stand-in', choices: [{ message: { content: 'VERDICT: APPROVE\nWHY: fine.\nISSUES:\n- none\nReviewed: 99 of 99 files' } }] })); });
    });
    await new Promise((ok) => { server.listen(0, '127.0.0.1', ok); });
    const r = await run([path.join(S, 'harness', 'review.mjs'), 'T-101', '--local'], { OLLAMA_BASE_URL: `http://127.0.0.1:${server.address().port}/v1`, OLLAMA_MODEL: 'qwen-stand-in' });
    server.close();
    const f = fs.readdirSync(path.join(S, 'studio', 'reviews')).find((x) => /T-101/.test(x));
    const text = f ? fs.readFileSync(path.join(S, 'studio', 'reviews', f), 'utf8') : '';
    const row1 = await probe(`r.row = ${row('T-101')};`);
    return { ok: r.status === 0 && bodies.length > 1 && bodies.some((b) => b.includes('DEFECT-IN-THE-LAST-FILE')) && /^Reviewed: 9 of 9 files, (\d+) of \1 KB$/m.test(text) && !/99 of 99/.test(text) && /^Verdict: approve$/m.test(text) && row1.row?.ok === true,
      detail: { status: r.status, n: bodies.length, text: text.slice(0, 500), err: r.err.slice(-400), row1 } };
  });
}

// ---- the done-check ----
async function doneChecks() {
  let line = '';
  await check('partial-note', 'a diff that does not fit in review.maxParts requests: the note says how much was sent and what was not', async () => {
    wipe();
    const r = await probe(`const s = say('${APPROVE}'); r.a = ${ask('T-102', 's')}; r.n = s.seen.length; r.told = s.seen.every((m) => /the diff was cut at 40 KB a request, at most 4 requests/.test(m)); r.text = r.a.file ? fs.readFileSync(r.a.file, 'utf8') : '';`, { STUDIO_REVIEW_DIFF_KB: '40' });
    line = r.text?.match(/^Reviewed: .*$/m)?.[0] || '';
    return { ok: r.a?.ok && r.n === 4 && r.told && /^Reviewed: [1-8] of 9 files, \d+ of \d+ KB; not sent whole: .*W9\.cs \(\d+ KB\)/.test(line) && /no approval/.test(r.a.line), detail: { n: r.n, line, a: r.a, failed: r.failed } };
  });
  await check('partial-refused', 'the real done-check refuses that approval and says what the review saw', async () => {
    const r = await probe(`r.row = ${row('T-102')};`);
    return { ok: r.row?.ok === false && /^the review saw [1-8] of 9 files: split the task, or review the rest$/.test(r.row.why), detail: r };
  });
  await check('max-parts', 'review.maxParts in studio/game.json lets the same diff through whole, and the done-check takes it', async () => {
    wipe();
    put('studio/game.json', '{"review":{"maxParts":10}}');
    const r = await probe(`const s = say('${APPROVE}'); r.a = ${ask('T-102', 's')}; r.n = s.seen.length; r.row = ${row('T-102')};`, { STUDIO_REVIEW_DIFF_KB: '45' });
    fs.rmSync(path.join(S, 'studio', 'game.json'));
    return { ok: r.a?.ok && r.n > 4 && r.n <= 10 && r.row?.ok === true, detail: r };
  });
  await check('old-note', 'an approval written before the line existed still counts', async () => {
    note('T-102', '');
    const r = await probe(`r.row = ${row('T-102')};`);
    return { ok: r.row?.ok === true, detail: r };
  });
  await check('session-line', 'a session\'s line is held against git\'s file list: all 9 files counts, 4 of 4 does not', async () => {
    note('T-102', 'Reviewed: 9 of 9 files, 370 of 370 KB');
    const all = await probe(`r.row = ${row('T-102')};`);
    note('T-102', 'Reviewed: 4 of 4 files, 90 of 90 KB');
    const four = await probe(`r.row = ${row('T-102')};`);
    return { ok: all.row?.ok === true && four.row?.ok === false && /saw 4 of 9 files/.test(four.row.why), detail: { all, four } };
  });
  await check('by-name-files', 'a golden and a lockfile are named, not sent, and do not make the review partial', async () => {
    wipe();
    const r = await probe(`const s = say('${APPROVE}'); r.a = ${ask('T-104', 's')}; const m = s.seen.join('\\n'); r.sent = /g{100}|LOCK-BODY/.test(m); r.named = m.includes('qa/golden/econ.json (golden') && m.includes('package-lock.json (lockfile');
r.line = (fs.readFileSync(r.a.file, 'utf8').match(/^Reviewed: .*$/m) || [''])[0]; r.row = ${row('T-104')};`);
    return { ok: !r.sent && r.named && /^Reviewed: 1 of 1 files, 1 of 1 KB; listed by name only: .*econ\.json \(golden/.test(r.line || '') && r.row?.ok === true, detail: r };
  });
}

async function configChecks() {
  const reg = await load('harness/config-registry.mjs');
  const { reviewMaxParts } = await load('harness/config-schemas/review.mjs');
  await check('config', 'review.maxParts is an owned key: 4 when unset or bad, a bad value is a config error', async () => {
    const f = (await reg.loadFragments()).filter((x) => x.id === 'review');
    const problems = [{}, { review: { maxParts: 6 } }, { review: { maxParts: 0 } }, { review: { maxParts: '4' } }].map((c) => reg.validateConfig(c, f).length).join();
    const got = [reviewMaxParts({}), reviewMaxParts({ review: { maxParts: 6 } }), reviewMaxParts({ review: { maxParts: 2.5 } })].join();
    return { ok: f.length === 1 && problems === '0,0,1,1' && got === '4,6,4', detail: { n: f.length, problems, got } };
  });
}

makeStudio();
await splitChecks();
await noteChecks();
await requestChecks();
await doneChecks();
await configChecks();
fs.rmSync(TMP, { recursive: true, force: true });
console.log(`UP-03 verify summary: ${pass}/${total} PASS`);
process.exit(pass === total ? 0 : 1);
