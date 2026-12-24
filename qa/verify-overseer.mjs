#!/usr/bin/env node
/**
 * qa/verify-overseer.mjs — nobody answers: after some minutes an overseer decides (harness/overseer.mjs). When it is started and when not,
 * what it may decide, and what is refused however it asks. In a small studio, with a scripted session in place of a model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const { ok, end } = checks();
const s = smallStudio('overseer', { STUDIO_AGENT_TOOL: 'custom', STUDIO_VERIFY_MODELS: 'off', STUDIO_TRAIN_AUTO: 'off' });
const js = (body, env = {}) => {
  const r = s.run(
    process.execPath,
    ['--input-type=module', '-e', `const out = await (async () => { ${body} })(); console.log('\\n@@' + JSON.stringify(out ?? null));`],
    { env },
  );
  const line = r.text.split('\n').findLast((l) => l.startsWith('@@'));
  if (!line) throw new Error(r.text);
  return JSON.parse(line.slice(2));
};
/** One look at `minute`; a stand-in starts the sessions. Returns { said, started }. */
const look = (minute, { env = {}, busy = false } = {}) =>
  js(
    `const { look } = await import('./harness/overseer.mjs');
    const { needsPerson } = await import('./harness/digest.mjs');
    const started = [];
    const agent = { sessions: () => (${busy} ? [{ role: 'overseer', running: true }] : []), nextAgentName: () => 'overseer-${minute}',
      startAgent: (o) => { started.push(o.agent); return { ok: true, message: '' }; } };
    return { said: look({ needs: needsPerson(), agent, now: ${T0} + ${minute} * 60000 }), started };`,
    env,
  );
const T0 = Date.now();
const items = () => s.json('.studio/overseer.json')?.items || {};
const events = (type) =>
  s
    .read('.studio/events.jsonl')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((e) => e.type === type);
/** What a session of this name and role can do. */
const as =
  (name, role = 'overseer') =>
  (...a) =>
    s.run(process.execPath, a, { env: { STUDIO_ROLE: role, STUDIO_LOCK_OWNER: name } });
const WHY = 'the bible says short rounds, so three lives fit it';
const task = 'harness/task.mjs';

try {
  // ---- when it comes ----
  const ask = s.add('How many lives has the hero?', '--role', 'human');
  const wipe = s.add('May the old backups be deleted?', '--role', 'human');
  const intake = s.add('Answer the game intake', '--role', 'human');
  const buy = s.add('Shall we buy the forest pack for 40 dollars?', '--role', 'human');
  const own = s.add('Which of the two endings is it?', '--role', 'human');
  const next = s.add('Give the hero its lives', '--role', 'builder', '--lane', 'docs/lives', '--after', ask);
  const quiet = look(0);
  const told = events('overseer.waits').map((e) => `${e.to} ${e.msg}`);
  ok(
    'what waits is told at once, with the time it will be decided, and no session starts',
    !quiet.started.length && told.some((m) => m.startsWith('human') && m.includes(ask) && /No answer by \d\d:\d\d/.test(m)),
    told,
  );
  const mine = s.run('npm', ['run', '--silent', 'studio', '--', 'mine', own, '--by', 'Robin']);
  ok('the game dev keeps one for himself', mine.ok && items()[own].mine === 'Robin', mine.text);
  ok('after four minutes nothing has started', !look(4).started.length);
  ok('while one works no second one comes', !look(5, { busy: true }).started.length);
  ok('switched off, everything waits', !look(6, { env: { STUDIO_OVERSEER_WAIT_MIN: 'off' } }).started.length);
  const came = look(6);
  ok(
    'after five minutes one session comes, and gets only what it may decide: not deleting, not buying, not what the game is, not what somebody kept',
    came.started.join() === 'overseer-6' &&
      [ask, wipe, buy, intake, own].map((id) => items()[id].given || '-').join() === 'overseer-6,-,-,-,-',
    items(),
  );
  const list = as('overseer-6')('harness/loop.mjs', 'overseer').text;
  ok(
    'its list is its own items with the command for each',
    list.includes(`task -- answer ${ask}`) && ![wipe, buy, own].some((x) => list.includes(x)),
    list,
  );

  // ---- a question ----
  const over = as('overseer-6');
  const say = (id, ...a) => over(task, 'answer', id, 'three', '--by', 'overseer-6', ...a);
  const [bare, foreign, stranger] = [
    say(ask),
    say(wipe, '--why', WHY),
    as('overseer-9')(task, 'answer', ask, 'nine', '--by', 'x', '--why', WHY),
  ];
  ok(
    'no reason, a thing it was not given, another session: refused',
    !bare.ok && /Say why/.test(bare.text) && !foreign.ok && /not given/.test(foreign.text) && !stranger.ok && s.open(ask),
    [bare, foreign, stranger].map((r) => r.text),
  );
  const yes = say(ask, '--why', WHY);
  ok(
    'its answer is written down with the reason, and the game dev is told how to undo it',
    yes.ok &&
      /"as":"overseer"/.test(s.read('studio/decisions.jsonl')) &&
      events('overseer.decided').some((e) => e.to === 'human' && e.msg.includes(WHY) && e.msg.includes(`reopen ${ask}`)),
    yes.text,
  );
  ok('what is decided is off its list', !over('harness/loop.mjs', 'overseer').text.includes(ask));
  look(7);
  s.task('reopen', ask, '--reason', 'three is too many');
  look(8);
  look(14);
  const second = items()[ask].tries;
  over(task, 'drop', ask, '--by', 'overseer-6', '--why', 'not given any more');
  js(`(await import('./harness/board.mjs')).moveToDone('${ask}', 'three (decided by Robin)')`);
  look(15);
  s.task('reopen', ask, '--reason', 'once more');
  look(16);
  look(22);
  ok('what keeps coming back goes to the game dev, not round and round', second === 2 && items()[ask].left === true, items()[ask]);
  js(`(await import('./harness/board.mjs')).moveToDone('${ask}', 'three (decided by Robin)')`);
  const start = s.task('start', next, '--agent', 'ann-1');
  ok('what waited for the answer starts and reads it', start.ok && /three/.test(start.text), start.text);
  const status = s.run('npm', ['run', '--silent', 'status']).text;
  ok('the status says what was decided without you', /Decided without you[^]*answer/.test(status), status);

  // ---- tasks that are parked ----
  const hard = s.add('Draw the map', '--role', 'builder', '--lane', 'docs/map');
  const dear = s.add('Draw the sea', '--role', 'builder', '--lane', 'docs/sea');
  js(`const { setHold } = await import('./harness/task-hold.mjs');
    setHold('${hard}', { parked: { by: 'producer', why: 'impossible as written', at: '2026-01-01' } });
    setHold('${dear}', { parked: { by: 'budget', why: 'used $15', at: '2026-01-01', budget: true } });`);
  look(30);
  look(35);
  const o15 = as('overseer-35');
  const [r1, r2] = [hard, dear].map((id) =>
    o15(task, 'unpark', id, '--by', 'overseer-35', '--why', 'the notes show it can be done after all'),
  );
  ok(
    'a parked task may go on; one that used up its money may not',
    r1.ok && !r2.ok && /budget/.test(r2.text) && Boolean(s.hold(dear).parked) && !s.hold(hard)?.parked,
    [r1.text, r2.text],
  );
  look(41);
  const tries = [look(47), look(53)].map((r) => r.started.length);
  ok(
    'what it could not settle in two sessions waits for the game dev, who is told',
    tries.join() !== '1,1' && items()[dear].left && events('overseer.left').some((e) => e.msg.includes(dear) && e.to === 'human'),
    [tries, items()[dear]],
  );

  // ---- held lanes ----
  const held = { gone: 'test-gone', empty: 'test-emptied', judge: 'judge-changed' };
  const ids = Object.fromEntries(Object.keys(held).map((k) => [k, s.add(`Lane ${k}`, '--role', 'engine-porter', '--lane', `docs/${k}`)]));
  js(`const { setHold } = await import('./harness/task-hold.mjs');
    for (const [id, kind] of ${JSON.stringify(Object.entries(held).map(([k, v]) => [ids[k], v]))})
      setHold(id, { trainHold: { by: 'unity-train', why: kind, first: kind, at: '2026-01-01', ownerOnly: true, weakening: 'abc', kinds: [kind] } });`);
  js(`const { editQueue } = await import('./harness/train-queue.mjs'); const { mainRoot } = await import('./harness/main-root.mjs');
    editQueue(mainRoot(), 'studio', (q) => { for (const id of ${JSON.stringify(Object.values(ids))}) q.push({ task: id, branch: 'x', head: 'abc', at: '2026-01-01' }); });`);
  const early = as('producer-1', 'producer')(task, 'train', 'release', ids.gone, '--by', 'producer-1');
  ok('no other session lifts what waits for the owner', !early.ok && /waits for the owner/.test(early.text), early.text);
  look(60);
  look(65);
  const o45 = as('overseer-65');
  const freed = Object.entries(ids).map(([k, id]) => [
    k,
    o45(task, 'train', 'release', id, '--by', 'overseer-65', '--why', 'the mechanic it tested was taken out as well'),
  ]);
  ok(
    'a test that went with what it tested may land; an emptied test and a changed judge may not',
    freed.map(([k, r]) => `${k} ${r.ok}`).join() === 'gone true,empty false,judge false' && s.hold(ids.gone).released === 'abc',
    freed.map(([, r]) => r.text),
  );

  // ---- lanes of the studio's own repository ----
  const never = js(`const { neverFile } = await import('./harness/overseer.mjs'); const root = process.cwd();
    return ['harness/clean.mjs', 'docs/a.md', 'harness/land.mjs', 'harness/overseer.mjs', 'studio/gates.json', 'studio/budget.json', 'qa/verify-land.mjs',
      '.github/workflows/ci.yml', 'studio/keys/x.pem', '.env'].map((f) => (neverFile(root, [f]) ? 'no' : 'yes')).join();`);
  ok(
    'it may let a mended harness file through, never what judges, its own leash, the purse or a key',
    never === `yes,yes${',no'.repeat(8)}`,
    never,
  );

  // ---- the studio stands still ----
  js(`const { setStop } = await import('./harness/board.mjs'); setStop('Robin', 'dinner');`);
  const wake = as('overseer-45')('harness/loop.mjs', 'resume', '--by', 'overseer-45', '--why', 'the disk was full and is cleaned');
  ok('a pause by a person is lifted by a person', !wake.ok && /Robin paused/.test(wake.text), wake.text);
  s.node('harness/loop.mjs', 'resume', '--by', 'Robin');

  // ---- the whole way, with the loop and a session of its own ----
  fs.rmSync(s.at('.studio/overseer.json'), { force: true });
  const last = s.add('Is the cave dark or bright?', '--role', 'human');
  const script = path.join(s.top, 'overseer.mjs');
  fs.writeFileSync(
    script,
    `import { spawnSync } from 'node:child_process';
const run = (...a) => { const r = spawnSync(process.execPath, a, { encoding: 'utf8' }); console.log(r.stdout + r.stderr); return r.stdout; };
for (const [, id] of run('harness/loop.mjs', 'overseer').matchAll(/task -- answer (T-\\d+)/g))
  run('harness/task.mjs', 'answer', id, 'dark', '--by', process.env.STUDIO_LOCK_OWNER, '--why', 'the look says night, so the cave is dark');\n`,
  );
  const whole = js(
    `const { pass } = await import('./harness/loop.mjs');
    const state = { startedAt: Date.now() };
    const a = await pass(state, {});
    const b = await pass(state, { now: Date.now() + 6 * 60000 });
    for (let i = 0; i < 60; i += 1) {
      await new Promise((r) => setTimeout(r, 500));
      if (!(await import('./harness/board.mjs')).parseNextQueue().backlog.some((t) => t.id === '${last}')) break;
    }
    return { a: a.why, b: b.why };`,
    { STUDIO_OVERSEER_CMD: `"${process.execPath}" "${script}"` },
  );
  ok(
    'the loop notes it, waits, starts a session, and the question is answered',
    !whole.a.some((w) => /looks at/.test(w)) &&
      whole.b.some((w) => /overseer-1\) looks at/.test(w)) &&
      !s.open(last) &&
      /dark/.test(s.read('studio/DONE.md')),
    whole,
  );
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
}
s.end();
end('OVERSEER');
