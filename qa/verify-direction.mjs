#!/usr/bin/env node
/**
 * qa/verify-direction.mjs — a sentence and a few chips become a game (harness/direction.mjs): three ideas give three different games, a person's
 * yes opens each stage, money waits for its stage, the console starts the work as a job that says how far it is and can be stopped, and
 * every button that spends says what it will cost (harness/estimate.mjs). The games are played by the policy with .NET; no editor.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { jobsOf, startJob, stopJob } from '../harness/director-console/jobs.mjs';
import * as d from '../harness/direction.mjs';
import { acceptedTakes, estimatePaid, estimateTakes } from '../harness/estimate.mjs';
import { cleanEnv } from '../harness/helpers.mjs';
import { distance } from '../harness/style-dna.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-direction-')));
const S = path.join(T, 'studio');
const DOTNET = spawnSync(process.env.STUDIO_DOTNET || 'dotnet', ['--version'], { windowsHide: true }).status === 0;
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen) || '').slice(-1200)}`);
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const put = (rel, body) => {
  fs.mkdirSync(path.dirname(path.join(S, rel)), { recursive: true });
  fs.writeFileSync(path.join(S, rel), typeof body === 'string' ? body : JSON.stringify(body));
};
const env = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_(?!DOTNET)|AGENT_|CLAUDE)/.test(k)));
const wait = async (until, ms) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (until()) return true;
  return false;
};

function shaping() {
  const of = (sentence, more = {}) => d.shape({ sentence, ...more });
  const fox = of('A clever fox runs and jumps through a deep forest').direction;
  const dead = of('Survive the zombies in a neon city, fast and frantic').direction;
  const pearl = of('A quiet diver searches a coral reef for lost pearls').direction;
  ok(
    'the genre and the setting are heard in the sentence',
    fox.genre === 'platformer' &&
      fox.setting === 'forest' &&
      dead.genre === 'arena' &&
      dead.setting === 'city' &&
      dead.feel === 'frantic' &&
      pearl.genre === 'collector',
    [fox, dead, pearl],
  );
  const farm = of('A cozy farming game where you befriend your neighbours');
  ok(
    'what the sentence asks for and no kit has is said, and a word in another form is heard',
    ['befriend', 'neighbours'].every((w) => farm.unheard.includes(w)) &&
      !farm.unheard.includes('farming') &&
      farm.direction.setting === 'forest',
    farm,
  );
  ok(
    'a chip a person chose wins over the sentence',
    of('A fox runs and jumps through a forest', { genre: 'arena', setting: 'ice' }).direction.genre === 'arena',
  );
  ok('the same words are the same game, other words another one', of(fox.sentence).direction.seed === fox.seed && pearl.seed !== fox.seed);
  ok(
    'no sentence, a chip that does not exist and a name that is a path are refused',
    of('').problems.length && of('a fox', { art: 'photoreal' }).problems.length && d.problemsOf({ ...fox, name: '../../x' }).length,
  );
  ok(
    'a name typed by a person cannot leave its folder',
    /^[a-z][a-z0-9-]*$/.test(of('a fox', { name: '../../etc/Passwd' }).direction.name),
  );
  let least = 1;
  const c = d.chips();
  for (const art of c.art)
    for (const setting of c.setting) {
      const r = d.rolesOf({ ...fox, art: art.id, setting: setting.id });
      for (const a of ['hero', 'reward', 'danger'])
        for (const b of ['far', 'near', 'earth', 'growth']) least = Math.min(least, distance(r[a], r[b]));
    }
  ok(`the hero, what to collect and what hurts are seen in all ${c.art.length * c.setting.length} looks`, least >= 0.12, least);
  return [fox, dead, pearl];
}

function stages(fox) {
  const by = { root: S, env: {} };
  ok('a studio with no direction has no stages, and nothing waits', d.stageRefusal('mesh', S) === '' && d.stagesOf(S).length === 0);
  d.keepDirection(fox, { root: S, by: 'Hatch' });
  ok(
    'paid pictures, models, music, takes and the crew all wait for their stage',
    ['image', 'mesh', 'sprite', 'sfx', 'music', 'take', 'crew'].every((k) => /has no yes yet/.test(d.stageRefusal(k, S))),
  );
  ok(
    'an agent cannot say yes',
    !d.approveStage('concept', 'claude-a', by).ok && !d.approveStage('concept', 'Hatch', { root: S, env: { STUDIO_ROLE: 'builder' } }).ok,
  );
  ok('a stage cannot be jumped to', /comes after Concept/.test(d.approveStage('sound', 'Hatch', by).message));
  ok(
    'Concept opens pictures and takes, not models',
    d.approveStage('concept', 'Hatch', by).ok &&
      !d.stageRefusal('image', S) &&
      !d.stageRefusal('take', S) &&
      Boolean(d.stageRefusal('mesh', S)),
  );
  ok('Look waits until there is a game to look at', /not made yet/.test(d.approveStage('look', 'Hatch', by).message));
  d.markMade(S);
  d.approveStage('look', 'Hatch', by);
  ok('Look opens models, not music', !d.stageRefusal('mesh', S) && Boolean(d.stageRefusal('music', S)));
  put('studio/style-dna.json', { ...json(path.join(S, 'studio/style-dna.json')), words: ['another look'] });
  ok('a look that changed after the yes needs a new one', /Look stage/.test(d.stageRefusal('mesh', S)) && !d.stageRefusal('image', S));
  d.keepDirection({ ...fox, setting: 'ice' }, { root: S, by: 'Hatch' });
  ok('another direction takes every yes back', Boolean(d.stageRefusal('image', S)));
  put('studio/style-dna.json', { words: ['written by a person'] });
  ok(
    'a style a person wrote stays theirs',
    !d.writeDna(S, fox) && json(path.join(S, 'studio/style-dna.json')).words[0] === 'written by a person',
  );
  for (const f of ['direction', 'style-dna']) fs.rmSync(path.join(S, 'studio', `${f}.json`));
}

async function jobs() {
  put('slow.mjs', "console.log('[progress] 1/4 the first part');\nsetTimeout(() => {}, 60000);\n");
  put('quick.mjs', "console.log('[progress] 1/1 all of it');\nconsole.log('it is done');\n");
  put('bad.mjs', "console.error('there is no model');\nprocess.exit(3);\n");
  const go = (key, ...files) => startJob({ root: S, key, title: key, steps: files.map((f) => [path.join(S, f)]) });
  const slow = go('slow', 'slow.mjs');
  const see = (id) => jobsOf(S).find((j) => j.id === id);
  ok(
    'a job says how far it is',
    (await wait(() => see(slow.id).line === 'the first part', 15000)) && see(slow.id).share === 0.25,
    see(slow.id),
  );
  ok('the same work is not started twice', /at work already/.test(go('slow', 'slow.mjs').message));
  const pid = json(path.join(S, '.studio/jobs', slow.id, 'job.json')).child?.pid;
  const stopped = stopJob(S, slow.id, 'Hatch');
  const gone = await wait(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, 10000);
  ok(
    'stopping it ends the program too',
    stopped.ok && gone && see(slow.id).status === 'stopped' && /by Hatch/.test(see(slow.id).message),
    see(slow.id),
  );
  const two = go('two', 'quick.mjs', 'bad.mjs', 'quick.mjs');
  await wait(() => see(two.id).status !== 'running', 15000);
  ok(
    'the first step that fails ends it and says why',
    see(two.id).status === 'failed' && /no model/.test(see(two.id).message),
    see(two.id),
  );
  ok('a job id is a job id', !stopJob(S, '../../x', 'Hatch').ok);
}

function money() {
  const ended = (agent, costUsd) => ({ type: 'agent.session.end', agent, meta: { costUsd } });
  const none = estimateTakes({ count: 3, events: [] });
  ok(
    'takes: with no history the guess says that it is one, with a cap above it',
    /guess/.test(none.from) && none.cap >= none.usd && none.usd > 0,
    none,
  );
  const seen = estimateTakes({
    count: 2,
    events: [ended('take-1-a', 1), ended('take-1-b', 2), ended('take-1-c', 9), ended('claude-a', 50)],
  });
  ok('takes: with history it is the middle one of the takes before', seen.each === 2 && seen.usd === 4, seen);
  const cost = (status, ...usd) => ({ status, takes: usd.map((costUsd) => ({ costUsd })) });
  const kept = acceptedTakes(S, [cost('landed', 1, 2, 3), cost('dropped', 4), cost('running', 100)]);
  ok(
    'a take that was kept has cost what the ones that were not have cost too',
    kept.usd === 10 && kept.landed === 1 && kept.each === 10,
    kept,
  );
  put('studio/vault.json', { generators: { meshy: { usdPerCall: 0.4 } } });
  ok(
    'a paid button has a price or says where to write it',
    estimatePaid('mesh', 3, S).usd === 1.2 &&
      estimatePaid('music', 1, S).usd === null &&
      /usdPerCall/.test(estimatePaid('music', 1, S).why),
  );
  fs.rmSync(path.join(S, 'studio/vault.json'));
}

/** The console's buttons over a whole studio: shaped, kept, a yes, and the game stands. */
async function games(ideas) {
  const skip = /(^|[\\/])(node_modules|Library|Temp|obj|bin)([\\/]|$)/;
  for (const f of ['harness', 'scripts', 'engine', 'studio', 'package.json', 'tools', '.claude', 'AGENTS.md', '.gitignore'])
    fs.cpSync(path.join(HERE, f), path.join(S, f), { recursive: true, filter: (x) => !skip.test(path.relative(HERE, x)) });
  for (const f of ['game', 'direction', 'style-dna']) fs.rmSync(path.join(S, 'studio', `${f}.json`), { force: true });
  spawnSync('git', ['init', '-q', S]);
  const own = (f) => import(pathToFileURL(path.join(S, 'harness/director-console', f)).href);
  const { runAction } = await own('actions.mjs');
  const at = { by: 'Hatch', root: S };
  const press = (id, verb, value) => runAction({ key: `new:${id}`, verb, value }, at);
  Object.assign(process.env, env);
  const made = [];
  for (const idea of ideas) {
    const draft = await press('game', 'shape', { sentence: idea.sentence });
    const kept = await press('game', 'keep', { sentence: idea.sentence });
    const early = spawnSync(process.execPath, ['scripts/new-game.mjs', '--directed'], { cwd: S, env, encoding: 'utf8' });
    const yes = await press('concept', 'approve');
    const job = () => jobsOf(S).find((j) => j.key === 'new:make');
    const lines = new Set();
    await wait(() => {
      lines.add(job().line);
      return job().status !== 'running';
    }, 240000);
    const dir = path.join(S, 'engine', idea.name);
    const res = (f) => {
      try {
        return json(path.join(dir, 'Assets/Game/Resources', f));
      } catch {
        return {};
      }
    };
    made.push({ look: res('StudioStyle.json').colours, tuning: res('StudioTuning.json'), said: res('StudioDirection.json') });
    ok(
      `"${idea.sentence}": no game before the yes, one after it`,
      draft.draft?.colours.length > 5 &&
        kept.ok &&
        early.status === 1 &&
        yes.ok &&
        job().status === 'done' &&
        made.at(-1).said.title === idea.title,
      [kept, early.stderr, yes, job()],
    );
    ok(`${idea.title}: the page saw more than one step`, lines.size > 1, [...lines]);
  }
  const rules = ideas.map((i) => fs.readFileSync(path.join(S, 'engine', i.name, 'Assets/Sim/Rules.cs'), 'utf8'));
  const all = (f) => new Set(f.map((x) => JSON.stringify(x))).size === ideas.length;
  ok(
    'three ideas are three games: other rules, other colours, other numbers',
    all(rules) && all(made.map((m) => m.look)) && all(made.map((m) => m.tuning)),
  );
}

try {
  fs.mkdirSync(path.join(S, 'studio'), { recursive: true });
  const ideas = shaping();
  stages(ideas[0]);
  await jobs();
  money();
  if (DOTNET) await games(ideas);
  else ok('the games themselves need .NET: NOT RUN on this machine', !process.env.CI);
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
}
console.log(`DIRECTION verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
