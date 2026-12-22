#!/usr/bin/env node
/**
 * qa/verify-models-56.mjs — the Claude 5.6 ladder, run through the real functions: the catalogue's prices, tierFor and
 * escalate, the 5.5 fallback, the default pools and the way back to 5.5, a studio's own models file, the effort policy, the
 * body the router really sends (to a local stand-in server) and the judge's command. Run: node qa/verify-models-56.mjs (exit 0 only when every check passes).
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CLAUDE_MODELS, OTHER_MODELS, PROVIDERS, ROLE_CHAINS, PRODUCER_PRESET_CHAINS, modelRow } from '../harness/models.config.mjs';
import { TIERS, tierFor, escalate, tierOnModel, fallbackOf, refusalFallback, effortFor, effortBody, chatBody } from '../harness/model-tiers.mjs';
import { DEFAULT_MODELS, readModels, poolState, pickPool } from '../harness/model-pools.mjs';
import { launchRoute } from '../harness/routing.mjs';
import { taskTune } from '../harness/task-tune.mjs';
import { pickTieredModel } from '../harness/task-tier.mjs';
import { claudeAskArgv } from '../harness/review-ask.mjs';
import { judgePictures } from '../harness/land-judge.mjs';
import { validateConfig, loadFragments } from '../harness/config-registry.mjs';
import { checkGameConfig } from '../harness/game-config-check.mjs';

const OPUS = 'claude-opus-5-6';
const SONNET = 'claude-sonnet-5-6';
let pass = 0;
let total = 0;
function check(id, what, ok, detail) {
  total += 1;
  if (ok) pass += 1;
  console.log(ok ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${JSON.stringify(detail)}`);
}
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'models-56-'));
function studio(name, { game = null, models = null, tune = null } = {}) {
  const root = path.join(tmp, name);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  for (const [f, v] of [['game', game], ['models', models], ['task-tune', tune]]) {
    if (v) fs.writeFileSync(path.join(root, 'studio', `${f}.json`), JSON.stringify(v));
  }
  return root;
}
const ON = { routing: { claudeGeneration: '5.6' } };
const BACK = { routing: { claudeGeneration: '5.5' } };
const FABLE = 'claude-fable-5-2';

function ladderChecks() {
  const price = (m) => [CLAUDE_MODELS[m]?.in, CLAUDE_MODELS[m]?.out, CLAUDE_MODELS[m]?.cacheRead].join();
  check('catalogue', 'both 5.6 ids with their prices, the 5.5 ids kept', price(OPUS) === '4,20,0.2' && price(SONNET) === '2,10,0.1'
    && Boolean(CLAUDE_MODELS['claude-opus-5-5'] && CLAUDE_MODELS['claude-sonnet-5-5']), CLAUDE_MODELS);
  const cases = [[{ taskType: 'docs' }, 'T1'], [{ taskType: 'search' }, 'T1'], [{ taskType: 'lint' }, 'T1'], [{ role: 'scout' }, 'T1'],
    [{ taskType: 'build' }, 'T2'], [{ taskType: 'test' }, 'T2'], [{ role: 'fixer' }, 'T2'], [{}, 'T2'],
    [{ taskType: 'build', attempt: 2 }, 'T3'], [{ taskType: 'multi-file' }, 'T3'], [{ taskType: 'debugging' }, 'T3'],
    [{ taskType: 'security' }, 'T4'], [{ taskType: 'planning' }, 'T4'], [{ role: 'architect' }, 'T4'],
    [{ taskType: 'build', attempt: 9 }, 'T4'], [{ taskType: 'docs', judge: true }, 'T5']];
  const wrong = cases.map(([q, want]) => ({ q, want, got: tierFor(q).id })).filter((c) => c.got !== c.want);
  check('tierFor', `${cases.length} kinds of work get their tier`, !wrong.length, wrong);
  const spec = Object.values(TIERS).map((t) => `${t.id} ${t.model} ${t.effort}`).join('; ');
  check('tiers', 'the table is the owner\'s ladder', spec === `T1 ${SONNET} low; T2 ${SONNET} medium; T3 ${OPUS} low; T4 ${OPUS} high; T5 ${OPUS} xhigh`, spec);
  const bad = Object.values(TIERS).filter((t) => (/sonnet/.test(t.model) && !['low', 'medium'].includes(t.effort)) || t.effort === 'max'
    || !CLAUDE_MODELS[t.model]?.effort.levels.includes(t.effort));
  check('sonnet-cap', 'no tier has Sonnet above medium, max, or an effort the model lacks', !bad.length, bad);
  const up = ['T1', 'T2', 'T3', 'T4'].map((t) => escalate(t).to).join();
  const third = tierFor({ taskType: 'docs', attempt: 3 });
  check('escalate', 'one tier a time with its reason, stops at T4, T5 only with judge', up === 'T2,T3,T4,T4' && !escalate('T4').moved
    && escalate('T4', { judge: true }).to === 'T5' && third.steps.map((s) => s.from + s.to).join() === 'T1T2,T2T3' && /failed try/.test(third.why), { up, third });
  let threw = false;
  try { escalate('T9'); } catch { threw = true; }
  check('escalate-unknown', 'an unknown tier is an error', threw, threw);
  check('fallback', 'every tier falls back to its family\'s 5.5 model, and only on a model refusal',
    Object.values(TIERS).every((t) => t.fallback === t.model.replace('5-6', '5-5')) && fallbackOf('claude-opus-5-5') === null
      && refusalFallback(OPUS, `There's an issue with the selected model (${OPUS}).`) === 'claude-opus-5-5'
      && refusalFallback(OPUS, 'the build failed') === null && tierOnModel('claude-haiku-4-5', 'T4') === null, TIERS);
}

function poolChecks() {
  const pick = (cfg, ctx, marks = () => null) => pickPool(ctx, { cfg, state: poolState(cfg, { marks }) });
  const claudeFirst = (cfg) => ({ ...cfg, routes: { small: ['claude-opus'], normal: ['claude-opus'], hard: ['claude-opus'] } });
  const bare = readModels({ root: studio('bare') });
  check('default', 'with no config at all the Claude pools are the 5.6 ladder', bare.pools['claude-opus'].model === OPUS
    && bare.pools['claude-sonnet'].model === SONNET && bare.ladder === true, bare.pools);
  const off = readModels({ root: studio('off', { game: BACK }) });
  check('way-back', 'routing.claudeGeneration 5.5 puts them back on 5.5, with no ladder', off.pools['claude-opus'].model === 'claude-opus-5-5'
    && off.pools['claude-sonnet'].model === 'claude-sonnet-5-5' && !off.ladder, off.pools);
  const on = claudeFirst(readModels({ root: studio('on', { game: ON }) }));
  const first = ['small', 'normal', 'hard'].map((size) => pick(on, { size }).model).join();
  check('first-try', 'the ladder routes small and normal to Sonnet 5.6, hard to Opus 5.6', first === [SONNET, SONNET, OPUS].join(), first);
  const again = (size, failed) => pick(on, { size, failed, lastFailedPool: 'claude-sonnet' });
  const retry = [again('small', 1), again('small', 2), again('normal', 1)];
  check('retry', 'a failed small task retries on Sonnet (T2), then Opus; a failed normal one goes to Opus, reason given',
    retry.map((r) => r.model).join() === [SONNET, OPUS, OPUS].join() && /one tier up to T3/.test(retry[2].why), retry.map((r) => [r.model, r.why]));
  const only = (key) => (k) => (k === key ? '2026-12-23T00:00:00Z' : null);
  const one = pick(on, { size: 'hard' }, only(`claude:${OPUS}`));
  const whole = poolState(on, { marks: only('claude') })['claude-opus'];
  check('marked-out', 'only Opus 5.6 marked out: Opus 5.5 runs; the whole plan marked out: the pool is out',
    one.model === 'claude-opus-5-5' && whole.out === true, { one, whole });
  const mine = { pools: { 'claude-opus': { model: 'claude-opus-4-8' }, 'claude-sonnet': { model: 'claude-sonnet-4-6' } } };
  const own = readModels({ root: studio('own', { game: ON, models: mine }) });
  const ownRetry = pick(claudeFirst(own), { size: 'hard', failed: 1, lastFailedPool: 'claude-sonnet' });
  check('own-models-file', 'a studio\'s own models file wins over the setting, retries included', own.pools['claude-opus'].model === 'claude-opus-4-8'
    && own.pools['claude-sonnet'].model === 'claude-sonnet-4-6' && ownRetry.model === 'claude-opus-4-8', { pools: own.pools, ownRetry });
  const events = [{ type: 'task.added', task: 'T-1', ts: '2026-12-22T01:00:00Z', meta: { size: 5 } }];
  const deps = { policy: { counts: false }, lineStatus: null, scores: null, signal: () => null };
  const route = (root) => launchRoute({ id: 'T-1', type: 'change', role: 'builder', tool: 'claude' }, { events, root, deps });
  const routed = [route(studio('bare')), route(studio('off'))].map((r) => r?.model).join();
  check('launch-route', 'the launcher\'s own route has the same default and way back', routed === `${OPUS},claude-opus-5-5`, routed);
  const map = { small: SONNET, normal: SONNET, normalRetry: OPUS, hard: OPUS };
  const small = [1, 2, 3].map((attempt) => pickTieredModel({ tier: 'small', attempt, map }).model).join();
  check('launch-third-try', 'the launcher\'s route takes a small task to Opus on its third try', small === [SONNET, SONNET, OPUS].join(), small);
}

function effortChecks() {
  const added = (task, meta) => ({ type: 'task.added', task, ts: '2026-12-22T01:00:00Z', meta });
  const failed = (task) => ({ type: 'task.paused', task, ts: '2026-12-22T02:00:00Z', agent: 'b', msg: `Handed back ${task}: the test is still red` });
  const events = [added('T-1', { size: 1 }), added('T-3', { size: 3 }), added('T-5', { size: 5 }), added('T-6', { size: 3 }), failed('T-6'),
    added('T-7', { size: 3, effort: 'high' })];
  const said = [];
  const root = studio('off', { game: BACK });
  const tune = (task, model, o = {}) => taskTune(task, { tool: 'claude', model, events, holds: {}, root, emit: (e) => said.push(e), ...o }).effort;
  const got = [tune('T-1', SONNET), tune('T-3', SONNET), tune('T-6', OPUS), tune('T-5', OPUS), tune(null, OPUS, { role: 'judge' })].join();
  check('effort', 'T1 low, T2 medium, T3 low, T4 high, judge xhigh reach the launch', got === 'low,medium,low,high,xhigh', got);
  check('effort-event', 'the event names the tier and the escalation', said[2]?.meta?.tier === 'T3' && /one tier up to T3/.test(said[2]?.msg || ''), said[2]);
  const capped = [tune('T-7', SONNET), tune('T-5', SONNET)].join();
  check('effort-cap', 'Sonnet 5.6 gets medium even when high is asked or the task is hard, and says so',
    capped === 'medium,medium' && said.some((e) => e.task === 'T-7' && /stops at medium/.test(e.msg)), { capped, said });
  const kept = [tune('T-7', OPUS), tune('T-5', 'claude-opus-5-5'), tune('T-1', SONNET, { root: studio('table', { tune: { effortBySize: { 1: 'medium' } } }) })].join();
  check('effort-own', 'the task\'s own effort, a 5.5 model\'s size table and the studio\'s own table still win', kept === 'high,high,medium', kept);
}

function policyChecks() {
  const rows = [[{ model: SONNET, taskSize: 1 }, 'low'], [{ model: SONNET, taskSize: 3 }, 'medium'], [{ model: SONNET, taskSize: 5 }, 'medium'],
    [{ model: SONNET, judge: true }, 'medium'], [{ model: OPUS, taskSize: 3, attempt: 2 }, 'low'], [{ model: OPUS, taskSize: 5 }, 'high'],
    [{ model: OPUS, tier: 'T4', attempt: 9 }, 'high'], [{ model: OPUS, tier: 'T5' }, 'high'], [{ model: OPUS, judge: true }, 'xhigh'],
    [{ model: 'claude-opus-5-5', taskSize: 5 }, 'high'], [{ model: 'claude-sonnet-5-5', taskSize: 5 }, 'medium'],
    [{ model: FABLE, taskSize: 1 }, 'high'], [{ model: FABLE, taskSize: 1, channel: 'cli' }, 'medium'],
    [{ model: 'google/gemini-3.1-pro-preview', taskSize: 3 }, 'medium'], [{ model: 'gemini-2.5-flash', taskSize: 3, attempt: 2 }, 'high'],
    [{ model: 'gpt-5', judge: true }, 'high'], [{ model: 'grok-3-mini', taskSize: 5 }, null], [{ model: 'gpt-5', channel: 'cli' }, null],
    [{ model: 'claude-opus-4-8', taskSize: 5 }, null]];
  const wrong = rows.map(([q, want]) => ({ q, want, got: effortFor(q) })).filter((r) => r.got.effort !== r.want || !r.got.why);
  check('effortFor', `${rows.length} model and work pairs get their level, each with a reason`, !wrong.length, wrong);
  const all = Object.keys({ ...CLAUDE_MODELS, ...OTHER_MODELS });
  const works = ['T1', 'T2', 'T3', 'T4', 'T5'].flatMap((tier) => [1, 2, 5].flatMap((attempt) => [true, false].map((judge) => ({ tier, attempt, judge }))));
  const out = all.flatMap((model) => works.map((w) => ({ model, ...w, e: effortFor({ model, ...w }).effort })))
    .filter((r) => r.e !== null && (r.e === 'max' || !modelRow(r.model).effort.levels.includes(r.e)
      || (r.e === 'xhigh' && !r.judge) || (/sonnet/.test(r.model) && !['low', 'medium'].includes(r.e))));
  check('effort-bounds', 'no model gets max, an undocumented level, xhigh without a judge, or Sonnet above medium', !out.length, out.slice(0, 3));
  check('no-guess', 'a model with no verified levels sends no effort', JSON.stringify(effortBody('grok-3-mini', 'high')) === '{}'
    && !('reasoning_effort' in chatBody({ model: 'grok-3-mini', protocol: 'openai' }, { messages: [], effort: null })), effortBody('grok-3-mini', 'high'));
  const auto = [...Object.values(TIERS).flatMap((t) => [t.model, t.fallback]), ...Object.values(DEFAULT_MODELS.pools).map((p) => p.model),
    ...Object.values({ ...ROLE_CHAINS, ...PRODUCER_PRESET_CHAINS }).flat().map((id) => PROVIDERS[id].model)];
  check('fable-opt-in', 'no tier, fallback, pool or chain names Fable; the catalogue marks it opt-in', CLAUDE_MODELS[FABLE].optIn === true
    && auto.length > 20 && !auto.some((m) => /fable/i.test(String(m))), auto);
}

/** The router's real call, in a copy of harness/ (its ledgers and events stay there), to a stand-in provider's server. */
async function routerChecks() {
  const copy = path.join(tmp, 'copy', 'harness');
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'harness'), copy, { recursive: true });
  process.env.AGENT_EVENTS_FILE = path.join(tmp, 'events.jsonl');
  process.env.ANTHROPIC_API_KEY = 'stand-in';
  const load = (f) => import(pathToFileURL(path.join(copy, f)).href);
  const { PROVIDERS: P } = await load('models.config.mjs');
  const { routeChatCompletion } = await load('route.mjs');
  const seen = [];
  const server = http.createServer((req, res) => {
    let b = '';
    req.on('data', (c) => { b += c; });
    req.on('end', () => {
      seen.push({ url: req.url, body: JSON.parse(b) });
      const usage = { input_tokens: 1, output_tokens: 1, prompt_tokens: 1, completion_tokens: 1 };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ model: 'stand-in', content: [{ text: 'ok' }], choices: [{ message: { content: 'ok' } }], usage }));
    });
  });
  await new Promise((r) => { server.listen(0, '127.0.0.1', r); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const ask = async (id, model, work) => {
    P[id].model = model;
    P[id].baseUrl = base;
    P[id].envKeys = ['ANTHROPIC_API_KEY'];
    const messages = [{ role: 'system', content: 's' }, { role: 'user', content: 'hi' }];
    const r = await routeChatCompletion({ role: 'reviewer', customChain: [id], messages, temperature: 0, work });
    return { r, body: seen.at(-1)?.body || {} };
  };
  const a = await ask('anthropic-claude', OPUS, { taskSize: 5 });
  const j = await ask('anthropic-claude', OPUS, { judge: true });
  const g = await ask('vertex-gemini-pro', 'gemini-2.5-pro', { taskSize: 1 });
  const x = await ask('xai-grok', 'grok-3-mini', { taskSize: 5 });
  server.close();
  const told = fs.readFileSync(process.env.AGENT_EVENTS_FILE, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const why = told.find((e) => e.type === 'route.attempt')?.meta;
  check('router-event', 'the route.attempt event carries the effort and why', why?.effort === 'high' && /design work/.test(why?.effortWhy || ''), why);
  check('router-anthropic', 'the Anthropic body carries output_config.effort and no sampling parameter', a.r.ok && a.body.output_config?.effort === 'high'
    && j.body.output_config?.effort === 'xhigh' && a.body.system === 's' && !['temperature', 'top_p', 'top_k'].some((k) => k in a.body), a);
  check('router-compat', 'an OpenAI-compatible body carries reasoning_effort, and none for a model with no verified levels',
    g.body.reasoning_effort === 'low' && g.body.temperature === 0 && x.r.ok && !('reasoning_effort' in x.body), { g, x });
}

async function judgeChecks() {
  const argv = (await claudeAskArgv({ judge: true })).join(' ');
  const plain = (await claudeAskArgv({ model: OPUS })).join(' ');
  const bare = await claudeAskArgv({});
  check('judge-command', 'a judge asks Opus 5.6 at xhigh; a plain review does not; no model named adds no flag',
    argv.includes(`--model ${OPUS} --effort xhigh`) && plain.includes('--effort low') && !bare.includes('--effort'), { argv, plain, bare });
  const root = studio('judge');
  const out = path.join(root, 'out');
  fs.mkdirSync(out);
  fs.writeFileSync(path.join(root, 'rubric.md'), 'Score it.');
  fs.writeFileSync(path.join(out, 'a.png'), 'png');
  const asked = [];
  const step = { name: 'look', files: [], judge: { tool: 'claude', rubric: 'rubric.md', reference: '', views: ['a'], min: 0, maxViews: 3 } };
  const ask = async (o) => { asked.push(o); return { ok: true, text: '{"score":8,"regressions":[]}' }; };
  const look = (extra) => judgePictures({ root, engine: 'x', step, out, prev: null, resFile: path.join(out, 'results.json'), globFiles: () => [], env: {}, deps: { ask }, ...extra });
  await look({});
  await look({ release: true });
  const sent = [];
  for (const o of asked) sent.push((await claudeAskArgv(o)).join(' ').match(/--model (\S+) --effort (\S+)/)?.slice(1).join(' '));
  check('land-judge', 'a landing\'s picture judge asks Opus 5.6 at high (T4); a release candidate\'s at xhigh (T5)',
    asked.length === 2 && sent.join() === `${OPUS} high,${OPUS} xhigh`, { sent, asked: asked.map(({ tier, judge }) => ({ tier, judge })) });
}

async function configChecks() {
  const f = (await loadFragments()).filter((x) => x.id === 'routing');
  const problems = [ON, {}, { routing: { claudeGeneration: '6' } }].map((c) => validateConfig(c, f).length).join();
  const warned = checkGameConfig(ON).warnings;
  check('config', 'the key is owned and known, a bad value is a config error', f.length === 1 && problems === '0,0,1' && !warned.length, { problems, warned });
}

ladderChecks();
poolChecks();
effortChecks();
policyChecks();
await routerChecks();
await judgeChecks();
await configChecks();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`MODELS-56 verify summary: ${pass}/${total} PASS`);
process.exit(pass === total ? 0 : 1);
