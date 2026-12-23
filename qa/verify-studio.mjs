#!/usr/bin/env node
/**
 * qa/verify-studio.mjs — the studio while nobody watches: what stops a session, a task, a day's spending and the loop; what a prompt keeps the
 * same; what the owner is told; and an upgrade of the harness, taken back by itself when it is no good. All of it in a small studio of its own,
 * with a stand-in for the model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const { ok, end } = checks();
const s = smallStudio('watch', {
  STUDIO_AGENT_TOOL: 'custom',
  STUDIO_SESSION_MAX_MIN: '0.01',
  STUDIO_VERIFY_MODELS: 'off',
  STUDIO_HARNESS_REF: '',
});
/** Run a few lines inside the studio and read back what they return. */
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
const event = (e) => fs.appendFileSync(s.at('.studio/events.jsonl'), `${JSON.stringify({ ts: new Date().toISOString(), ...e })}\n`);
const forget = () => fs.rmSync(s.at('.studio/events.jsonl'), { force: true });

try {
  // ---- one session ----
  const hang = path.join(s.top, 'hang.mjs');
  fs.writeFileSync(hang, 'setInterval(() => console.log("still here"), 200);\n');
  const id = s.add('A job that never ends', '--role', 'builder', '--lane', 'docs/', '--accept', 'npm run verify');
  const long = js(
    `const { runSession } = await import('./harness/session.mjs');
    return runSession({ role: 'builder', agent: 'builder-9', tool: 'custom', model: 'fake', task: '${id}' });`,
    { STUDIO_AGENT_CMD: `"${process.execPath}" "${hang}"` },
  );
  ok(
    'a session that runs past its time is ended, and says which limit',
    long.ok && /the most one session gets/.test(long.reason),
    JSON.stringify(long),
  );
  ok(
    'its program is gone, and nothing is left claimed',
    s.json('.studio/agents/builder-9.json').status === 'ended' &&
      !js("return (await import('./harness/lock.mjs')).listLocks().map((l) => l.owner)").includes('builder-9'),
  );
  ok('its task is open again', s.open(id));

  // ---- one task ----
  forget();
  for (let i = 0; i < 6; i += 1)
    event({ type: 'agent.session.end', agent: `b-${i}`, task: id, status: 'ok', tokensIn: 10, meta: { costUsd: 0.1 } });
  const parked = js(
    `const { startAgent } = await import('./harness/agent.mjs'); return startAgent({ role: 'builder', task: '${id}', by: 'loop' }, { detach: false });`,
    { STUDIO_AGENT_CMD: 'node -e "0"' },
  );
  ok(
    'a task six sessions could not close is parked for the Producer, not started a seventh time',
    !parked.ok && /6 sessions worked on it/.test(parked.message) && Boolean(s.hold(id).parked),
    JSON.stringify(parked),
  );
  const un = s.task('unpark', id, '--by', 'Robin');
  ok(
    'unpark gives it a fresh budget',
    un.ok && !js(`return (await import('./harness/task-budget.mjs')).overBudget('${id}').over`),
    un.text,
  );

  // ---- one day ----
  const start = (env = {}) =>
    js(
      `const { startAgent } = await import('./harness/agent.mjs'); return startAgent({ role: 'builder', task: '${id}', by: 'loop' }, { detach: false });`,
      { STUDIO_AGENT_CMD: 'node -e "0"', ...env },
    );
  event({ type: 'agent.session.end', agent: 'x', status: 'ok', tokensIn: 10, meta: { costUsd: 24.99, tool: 'custom' } });
  event({ type: 'agent.session.end', agent: 'x', status: 'ok', tokensIn: 10, meta: { costUsd: 0.5, tool: 'custom' } });
  const day = start();
  ok(
    "the day's dollars used: nothing starts, and it says so",
    !day.ok && /today's budget is \$25\.00/.test(day.message),
    JSON.stringify(day),
  );
  const cap = js(`return (await import('./harness/money.mjs')).spendStop(['meshy'], { addUsd: 3 })`, { STUDIO_DAILY_USD: '27' });
  ok('what a paid request would cost is counted before it is sent', /this would cost \$3\.00/.test(cap), cap);
  const quota = js(
    `const m = await import('./harness/money.mjs'); m.noteRunOut('claude', 'usage limit reached, resets at 11pm'); const a = m.spendStop(['claude'], { env: { STUDIO_DAILY_USD: 'off' } }); m.clearRunOut('claude'); return [a, m.spendStop(['claude'], { env: { STUDIO_DAILY_USD: 'off' } })]`,
  );
  ok('a tool that ran out rests until its reset, and works again after', /claude ran out until/.test(quota[0]) && quota[1] === '', quota);

  // ---- the loop ----
  forget();
  const t0 = Date.now() - 60000;
  for (let i = 0; i < 3; i += 1) {
    event({ ts: new Date(t0 + i * 2000).toISOString(), type: 'agent.session.start', agent: `c-${i}` });
    event({
      ts: new Date(t0 + i * 2000 + 900).toISOString(),
      type: 'agent.session.end',
      agent: `c-${i}`,
      status: 'error',
      msg: 'model not found',
    });
  }
  const halted = js(
    `const { pass } = await import('./harness/loop.mjs'); const st = { startedAt: ${t0 - 1000} }; const a = await pass(st); const b = await pass(st); return { st, a, b };`,
  );
  ok(
    'three sessions in a row that died at once stop the loop, with the reason',
    /model not found/.test(halted.st.halted || '') && !halted.a.started.length && !halted.b.started.length,
    JSON.stringify(halted),
  );
  ok(
    'and a person is told',
    s.events().some((e) => e.type === 'loop.halted' && e.to === 'human'),
  );
  s.node('harness/loop.mjs', 'pause', '--by', 'Robin');
  const paused = js(`const { pass } = await import('./harness/loop.mjs'); return pass({ startedAt: Date.now() });`);
  ok('a paused studio starts nothing', !paused.started.length && /stopped by Robin/.test(paused.why.join(' ')), paused.why);
  s.node('harness/loop.mjs', 'resume', '--by', 'Robin');

  // ---- what every session reads ----
  const parts = js(`const { promptParts } = await import('./harness/session.mjs');
    return [['builder-1', 'T-001'], ['builder-2', 'T-002']].map(([agent, task]) => promptParts({ role: 'builder', agent, model: 'm', task, note: 'n', by: 'x' }));`);
  ok(
    "the first part of a role's prompt is the same for every session, so it is read from the cache",
    parts[0].stable === parts[1].stable && parts[0].own !== parts[1].own && !/T-00\d|builder-\d/.test(parts[0].stable),
  );
  ok(
    'and the whole prompt stays small (under 6,000 characters)',
    parts[0].stable.length + parts[0].own.length < 6000,
    parts[0].stable.length + parts[0].own.length,
  );

  // ---- what the owner is told ----
  forget();
  const told = js(`const d = await import('./harness/digest.mjs'); const { emitEvent } = await import('./harness/event.mjs');
    const sent = []; const o = { env: { STUDIO_REPORT_WEBHOOK: 'https://hook.invalid/x' }, fetchImpl: async (u, r) => { sent.push(JSON.parse(r.body)); return { ok: true }; } };
    const now = Date.now(); await d.postAlerts({ ...o, now: now - 1000 });
    for (let i = 0; i < 3; i += 1) emitEvent({ type: 'x', agent: 'a', to: 'human', msg: 'The train stopped @everyone sk-ant-api03-' + 'Ab1'.repeat(30) });
    emitEvent({ type: 'y', agent: 'a', to: 'producer', msg: 'not for the owner' });
    await d.postAlerts({ ...o, now: now + 1000 }); await d.postAlerts({ ...o, now: now + 2000 }); return sent;`);
  ok(
    'an alert goes out once, tags nobody, holds no key, and only what a person must know',
    told.length === 1 &&
      told[0].allowed_mentions.parse.length === 0 &&
      !/Ab1Ab1/.test(told[0].text) &&
      told[0].text.match(/The train stopped/g).length === 1 &&
      !/not for the owner/.test(told[0].text),
    JSON.stringify(told),
  );

  // ---- a newer harness ----
  s.commit('The board');
  const next = (name, change) => {
    s.git('checkout', '-q', '-B', name, 'main');
    change();
    s.git('add', '-A');
    s.git('commit', '-qm', name, '--no-verify');
    s.git('checkout', '-q', 'main');
  };
  const version = (v) => s.write('package.json', { ...s.json('package.json'), version: v });
  next('good', () => {
    version('99.0.0');
    s.write('docs/new.md', '# New\n');
    s.write('studio/NEXT.md', '# Theirs\n');
  });
  s.add('My own work', '--role', 'builder', '--lane', 'docs/', '--accept', 'npm run verify');
  s.commit('My board');
  const look = s.node('harness/upgrade-guard.mjs', '--ref', 'good', '--no-fetch');
  ok(
    'without a name it only says what would change',
    look.ok && /-> 99\.0\.0/.test(look.text) && s.json('package.json').version !== '99.0.0',
    look.text,
  );
  const env = { STUDIO_SESSION_MAX_MIN: '' };
  const up = (ref) =>
    js(
      `return (await import('./harness/upgrade-guard.mjs')).upgrade({ ref: '${ref}', by: 'Robin', fetch: false, check: ${ref === 'red' ? '() => 1' : '() => 0'} })`,
      env,
    );
  const good = up('good');
  ok(
    "an upgrade is merged, and the studio's own board stays",
    good.ok && s.json('package.json').version === '99.0.0' && /My own work/.test(s.read('studio/NEXT.md')),
    JSON.stringify(good),
  );
  s.write('docs/mine.md', '# Mine\n');
  s.commit('Work since');
  const back = js("return (await import('./harness/upgrade-guard.mjs')).rollback({ by: 'Robin' })");
  ok(
    'taken back with a new commit; work done since stays',
    back.ok && s.json('package.json').version !== '99.0.0' && /Mine/.test(s.read('docs/mine.md')),
    JSON.stringify(back),
  );
  const at = s.git('rev-parse', 'HEAD');
  next('red', () => version('99.1.0'));
  const red = up('red');
  ok(
    'red checks undo an upgrade by themselves',
    !red.ok &&
      /Nothing changed/.test(red.why) &&
      s.git('rev-parse', 'HEAD') === at &&
      s.git('status', '--porcelain', '--untracked-files=no') === '',
    JSON.stringify(red),
  );
  next('clash', () => fs.appendFileSync(s.at('harness/helpers.mjs'), '\n// theirs\n'));
  fs.appendFileSync(s.at('harness/helpers.mjs'), '\n// ours\n');
  s.commit('Our own change of the harness');
  const at2 = s.git('rev-parse', 'HEAD');
  const clash = up('clash');
  ok(
    "a conflict outside the studio's own files stops it, names the file and changes nothing",
    !clash.ok && /harness\/helpers\.mjs/.test(clash.why) && s.git('rev-parse', 'HEAD') === at2,
    JSON.stringify(clash),
  );
  const worker = js("return (await import('./harness/upgrade-guard.mjs')).upgrade({ ref: 'red', by: 'builder-1', fetch: false })", {
    STUDIO_ROLE: 'builder',
    STUDIO_LOCK_OWNER: 'builder-1',
  });
  ok('a worker never upgrades the harness that judges it', !worker.ok && /worker session/.test(worker.why), JSON.stringify(worker));

  // ---- the first five minutes ----
  const pre = s.run(process.execPath, ['scripts/preflight.mjs', '--quick']);
  ok(
    'preflight --quick ends within its time and says what to do next',
    /npm run/.test(pre.text) && pre.code !== null,
    pre.text.slice(-600),
  );
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  if (process.argv.includes('--keep')) console.log(s.dir);
  else s.end();
}
end('STUDIO');
