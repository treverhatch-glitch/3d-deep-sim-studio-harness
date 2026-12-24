#!/usr/bin/env node
/**
 * qa/verify-work.mjs — the board, the copies and the merge train on the studio's own branch, by the commands agents and people type. The
 * agents are a script that makes one change each, good or bad; nothing of the studio is replaced. qa/verify-land.mjs and
 * verify-replay.mjs do the same for a game's project.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const { ok, end } = checks();
/** What a session does, by the word in its task's title. {agent} {task} are its arguments; it works in its own copy. */
const AGENT = `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const [agent, task] = process.argv.slice(2);
const main = process.env.STUDIO_MAIN_ROOT;
const title = fs.readFileSync(path.join(main, 'studio', 'NEXT.md'), 'utf8').split('\\n').find((l) => l.includes('**' + task + '**')) || '';
const kind = /Docs: (\\w+)/.exec(title)?.[1];
const run = (...a) => { const r = spawnSync(a[0], a.slice(1), { encoding: 'utf8', windowsHide: true }); console.log(a.join(' ').slice(0, 200) + ' -> ' + r.status + '\\n' + r.stdout + r.stderr); return r.status; };
const put = (f, s) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, s); };
const START = { one: () => put('docs/one/one.md', '# One\\n'), two: () => put('docs/two/two.md', '# Two\\n'),
  broken: () => put('docs/broken/broken.md', '# Broken\\n\\nnpm run no-such-command\\n'),
  readme: () => put('docs/one/one.md', '# Another one\\n'),
  secret: () => put('docs/secret/s.md', 'sk-ant-' + 'api03-' + 'Ab1'.repeat(30) + '\\n'),
  harness: () => fs.appendFileSync('harness/helpers.mjs', '\\n// a line\\n'),
  skipper: () => put('docs/skipper/x.md', '# X\\n') }[kind];
if (run(process.execPath, 'harness/task.mjs', 'start', task, '--agent', agent) !== 0) process.exit(1);
START();
run('git', 'add', '-A', '--', 'docs', 'harness');
if (run('git', 'commit', '-qm', task + ': ' + kind, ...(kind === 'skipper' ? ['--no-verify'] : [])) !== 0) process.exit(1);
process.exit(run(process.execPath, 'harness/task.mjs', 'done', task, '--agent', agent, ...(kind === 'two' ? [] : [])));
`;

const s = smallStudio('work');
try {
  const agentFile = path.join(s.top, 'agent.mjs');
  fs.writeFileSync(agentFile, AGENT);
  Object.assign(s.env, {
    STUDIO_AGENT_TOOL: 'custom',
    STUDIO_AGENT_CMD: `"${process.execPath}" "${agentFile}" {agent} {task}`,
    STUDIO_TRAIN_DETACH: '',
    STUDIO_TRAIN_AUTO: 'off',
  });
  const add = (title, lane, ...more) => s.add(`Docs: ${title}`, '--role', 'builder', '--track', 'studio', '--lane', lane, ...more);

  // ---- the board ----
  const a = add('first', 'docs/first', '--priority', 'P2');
  const b = add('urgent', 'docs/urgent', '--priority', 'P0');
  ok('the most urgent task comes first', s.task('next', '--role', 'builder').text.includes(b), s.task('next', '--role', 'builder').text);
  const mine = s.task('start', a, '--agent', 'ann-1');
  ok(
    'a claim prints the task and what done means',
    mine.ok && mine.text.includes('Done means') && mine.text.includes('docs/first'),
    mine.text,
  );
  const taken = s.task('start', a, '--agent', 'ben-1');
  ok('nobody else can claim it', !taken.ok && /claimed by ann-1/.test(taken.text), taken.text);
  ok('a name that several agents share cannot claim', !s.task('start', b, '--agent', 'builder').ok);
  const twin = add('same folder', 'docs/first/part');
  const clash = s.task('start', twin, '--agent', 'ben-1');
  ok('two tasks in one folder do not run together', !clash.ok && /docs\/first/.test(clash.text), clash.text);
  ok(
    'a task is handed back with its note, and the next one reads it',
    s.task('pause', a, '--agent', 'ann-1', '--note', 'the well is dry').ok &&
      s.task('start', a, '--agent', 'ben-1').text.includes('the well is dry'),
  );
  const no = s.task('impossible', a, '--agent', 'ben-1', '--why', 'it asks for two things that exclude each other');
  ok(
    '"impossible" is an answer: the task waits for a planner and is nobody\'s failure',
    no.ok && Boolean(s.hold(a).parked) && !s.task('start', a, '--agent', 'cat-1').ok,
    no.text,
  );
  const later = add('later', 'docs/later', '--after', b);
  const early = s.task('start', later, '--agent', 'cat-1');
  ok('a task waits for the one it needs', !early.ok && early.text.includes(b), early.text);
  const ring = s.task('after', b, later);
  ok('two tasks cannot wait for each other', !ring.ok && /neither could ever start/.test(ring.text), ring.text);
  ok('the folders a task may edit are kept with it, not only in the log of events', s.hold(later).lane === 'docs/later', s.hold(later));
  ok(
    'a person holds a task and lets it go',
    s.task('hold', b, '--by', 'Robin', '--why', 'the design may change').ok &&
      !s.task('start', b, '--agent', 'cat-1').ok &&
      s.task('unhold', b, '--by', 'Robin').ok &&
      s.task('start', b, '--agent', 'cat-1', '--dry-run').ok,
  );
  const worker = s.task('unpark', a, '--by', 'builder-7');
  ok('a worker cannot lift what waits for a planner', !worker.ok && Boolean(s.hold(a).parked), worker.text);
  for (const id of [a, twin, later, b]) s.task('drop', id, '--by', 'Robin', '--why', 'the test is over');
  s.commit('The board');

  // ---- sessions in copies, then one train ----
  const ids = Object.fromEntries(
    ['one', 'two', 'broken', 'readme', 'secret', 'harness', 'skipper'].map((k) => [
      k,
      add(k, k === 'harness' ? 'harness' : k === 'readme' ? 'docs/one' : `docs/${k}`, ...(k === 'harness' ? ['--type', 'chore'] : [])),
    ]),
  );
  s.git('add', '-A');
  s.git('commit', '-qm', 'The tasks');
  const before = s.git('rev-parse', 'main');
  const said = {};
  for (const [kind, id] of Object.entries(ids)) {
    if (kind === 'readme') continue;
    said[kind] =
      s.node('harness/agent.mjs', 'start', 'builder', '--task', id, '--agent', `maker-${kind}`, '--attach').text +
      s.read(`.studio/agents/maker-${kind}.log`);
  }
  const queue = () => s.task('train', 'status').text;
  ok(
    'finished work waits in the queue; the agent waited for nothing',
    ['one', 'two', 'broken', 'harness'].every((k) => queue().includes(ids[k])),
    [said.harness, queue()],
  );
  ok('a key never gets into a commit', !queue().includes(ids.secret) && /secret/i.test(said.secret), said.secret);
  ok(
    'a commit that went past the hooks is found, and its task stays open',
    !queue().includes(ids.skipper) && /hooks/.test(said.skipper) && s.open(ids.skipper),
    said.skipper,
  );
  ok('main did not move meanwhile', s.git('rev-parse', 'main') === before);
  s.env.STUDIO_LOCK_OWNER = 'Robin';
  const train = s.task('train', '--by', 'Robin');
  ok(
    'the good work lands and its tasks close',
    s.done(ids.one) && s.done(ids.two) && s.read('docs/one/one.md') === '# One\n' && fs.existsSync(s.at('docs/two/two.md')),
    train.text,
  );
  ok(
    "the harness's own code waits for the owner",
    !s.done(ids.harness) && !/\/\/ a line/.test(s.read('harness/helpers.mjs')) && /owner|tier C/i.test(queue()),
    queue(),
  );
  const late = s.node('harness/agent.mjs', 'start', 'builder', '--task', ids.readme, '--agent', 'maker-late', '--attach');
  ok(
    'a change of the same file made after it landed is no conflict',
    /ended/.test(late.text) && queue().includes(ids.readme),
    late.text + s.read('.studio/agents/maker-late.log'),
  );
  s.env.STUDIO_MAIN_COMMIT = 'allow';
  s.write('docs/one/one.md', '# Moved on\n');
  s.git('add', '-A');
  s.git('commit', '-qm', 'somebody else');
  s.task('train', '--by', 'Robin');
  ok(
    "a change that conflicts goes back to its agent with the file's name",
    !s.done(ids.readme) && s.open(ids.readme) && /docs\/one\/one\.md/.test(s.read(`studio/handoffs/${ids.readme}.md`)),
    s.read(`studio/handoffs/${ids.readme}.md`),
  );
  ok(
    'each session is closed, its copy gone once its work landed',
    !fs.existsSync(s.at('.lanes/maker-one')) && s.events().filter((e) => e.type === 'agent.session.end').length === 7,
    s.events().filter((e) => /session\.end/.test(e.type)).length,
  );

  // ---- a red check: in Full scope the documents are judged too ----
  ok('in Lite scope a document that names no command is let through', s.done(ids.broken), queue());
  s.node('scripts/settings.mjs', 'scope', 'full', '--by', 'Robin');
  s.git('add', '-A');
  s.git('commit', '-qm', 'Full scope', '--allow-empty');
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  if (process.argv.includes('--keep')) console.log(s.dir);
  else s.end();
}
end('WORK');
