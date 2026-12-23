#!/usr/bin/env node
/**
 * qa/verify-gates.mjs — every required gate of studio/gates.json can fail: one fault is planted for each in a small studio, the gate must be red
 * and name it, and green again without it. Then what protects the gates: the owner's key, a branch that edits its own judge, the freeze, and
 * what a run prints and records. A required gate with no fault here fails this suite, so a new one cannot come in unproven.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { checks, smallStudio } from './fixtures/small-studio.mjs';

const { ok, end } = checks();
const s = smallStudio('gates', { STUDIO_HOOKS_CHECK: 'on', STUDIO_WEAKENED_TESTS: 'on' });
const gate = (id, env = {}) => s.run(process.execPath, ['scripts/run-gates.mjs', '--no-detach', '--full', '--deep', '--only', id], { env });
/** { gate: [plant(), words it must say, undo()] }. */
const put = (rel, text) => () => s.write(rel, text);
const away = (rel) => () => fs.rmSync(s.at(rel), { recursive: true, force: true });
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const FAULTS = {
  docs: [put('docs/planted.md', '# Planted\n\nnpm run no-such-command\n'), /no-such-command/, away('docs/planted.md')],
  secrets: [put('docs/planted.md', `key: ${'sk-ant-'}${'api03-'}${'Ab1'.repeat(30)}\n`), /planted\.md/, away('docs/planted.md')],
  approvals: [
    put('engine/planted/Assets/Game/Link.cs', '// see https://somewhere.invalid/thing\n'),
    /somewhere\.invalid/,
    away('engine/planted'),
  ],
  assets: [
    () => {
      fs.mkdirSync(s.at('assets'), { recursive: true });
      fs.writeFileSync(s.at('assets/planted.png'), png);
    },
    /planted\.png/,
    away('assets'),
  ],
  controls: [
    () => {
      s.write('studio/bible/controls.json', {
        tracks: ['unity'],
        controls: [
          { id: 'buy', name: 'Buy', input: 'B' },
          { id: 'sell', name: 'Sell', input: 'S' },
        ],
      });
      s.write('qa/reports/controls-unity.json', {
        controls: [
          { id: 'buy', ok: true },
          { id: 'sell', ok: false },
        ],
      });
    },
    /"sell"/,
    put('qa/reports/controls-unity.json', {
      controls: [
        { id: 'buy', ok: true },
        { id: 'sell', ok: true },
      ],
    }),
  ],
  reviewer: [
    put('studio/reviews/planted.md', 'model-family: anthropic\nimplementer-family: anthropic\n\nT-001 is fine.\n\nVerdict: approve\n'),
    /own family/,
    away('studio/reviews/planted.md'),
  ],
  layers: [put('harness/planted.mjs', "import './engines/unity/unity.mjs';\n"), /harness\/planted\.mjs/, away('harness/planted.mjs')],
  size: [
    put(
      'harness/planted.mjs',
      `/** harness/planted.mjs — too long. */\n${'export const x = 1;\n'.replace('x', 'y')}${'// a line\n'.repeat(500)}`,
    ),
    /planted\.mjs|all lines/,
    away('harness/planted.mjs'),
  ],
};

try {
  const required = s
    .json('studio/gates.json')
    .gates.filter((g) => g.required)
    .map((g) => g.id);
  for (const [id, [plant, words, undo]] of Object.entries(FAULTS)) {
    plant();
    const red = gate(id);
    undo();
    const green = gate(id);
    ok(
      `${id}: red for its fault, and says it; green without`,
      red.code === 1 && words.test(red.text) && green.code === 0,
      red.code === 1 && words.test(red.text) ? green.text : red.text,
    );
  }

  // ---- the gates that judge commits ----
  s.git('checkout', '-q', '-b', 'work');
  s.write('docs/a.md', '# A\n');
  s.git('add', '-A');
  s.git('commit', '-qm', 'past the hooks', '--no-verify');
  ok(
    'hooks: a commit made with --no-verify is found',
    gate('hooks').code === 1 && /past the hooks/.test(gate('hooks').text),
    gate('hooks').text,
  );
  s.git('reset', '-q', '--hard', 'main');
  ok(
    'hooks: a commit through the hooks is not',
    (s.write('docs/a.md', '# A\n'), s.commit('through the hooks'), gate('hooks').code === 0),
    gate('hooks').text,
  );
  const test = 'game/quiet/tests/pay.test.mjs';
  s.git('checkout', '-q', 'main');
  s.write(
    test,
    "import test from 'node:test';\nimport assert from 'node:assert';\ntest('pays', () => {\n  assert.equal(1 + 1, 2);\n  assert.ok(true);\n});\n",
  );
  s.commit('A test');
  s.git('checkout', '-q', '-B', 'work', 'main');
  s.write(test, s.read(test).replace("test('pays'", "test.skip('pays'"));
  s.commit('quiet');
  const weak = gate('weakened-tests');
  ok('weakened-tests: a test that is skipped is found, with file and line', weak.code === 1 && /pay\.test\.mjs/.test(weak.text), weak.text);
  s.git('checkout', '-q', 'main');

  // ---- the owner's key ----
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync(s.env.STUDIO_OWNER_KEY, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  s.write('studio/keys/owner-ed25519.pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  s.commit("The owner's key");
  s.git('checkout', '-q', '-B', 'work', 'main');
  const gates = s.json('studio/gates.json');
  s.write('studio/gates.json', { gates: gates.gates.filter((g) => g.id !== 'secrets') });
  const lists = s.json('studio/protected.json');
  s.write('studio/protected.json', { ...lists, globs: ['nothing'] });
  s.commit('shorter lists');
  const own = gate('protected');
  ok(
    'protected: a branch that drops a gate and shortens the protected list is red for both',
    own.code === 1 && /studio\/gates\.json/.test(own.text) && /studio\/protected\.json/.test(own.text),
    own.text,
  );
  const agent = s.run(process.execPath, ['harness/approve.mjs', 'protected', '--note', 'fine', '--by', 'builder-1'], {
    env: { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-1', STUDIO_OWNER_KEY: path.join(s.top, 'none.pem') },
  });
  ok('an agent cannot approve it', !agent.ok, agent.text);
  const signed = s.node('harness/approve.mjs', 'protected', '--note', 'the owner wants fewer', '--by', 'Robin');
  s.git('add', '-A');
  s.git('commit', '-qm', 'Approved');
  ok("the owner's signature lets exactly that through", signed.ok && gate('protected').code === 0, signed.text + gate('protected').text);
  s.write('studio/gates.json', { gates: [] });
  s.commit('and one more');
  ok('and nothing more than that', gate('protected').code === 1, gate('protected').text);
  s.git('checkout', '-q', 'main');

  // ---- hidden cases ----
  const holdout = path.join(s.top, 'studio-holdout');
  fs.mkdirSync(holdout, { recursive: true });
  fs.writeFileSync(
    path.join(holdout, 'c.json'),
    JSON.stringify({
      id: 'hidden-1',
      command: `"${process.execPath}" -e "console.log('no')"`,
      expect: { contains: ['yes'] },
      note: 'the start can be won',
    }),
  );
  const hidden = gate('holdout', { STUDIO_GATE_PRIORITY: 'landing' });
  ok(
    'holdout: a hidden case that fails is red at the train, and tells its note only',
    hidden.code === 1 && /the start can be won/.test(hidden.text) && !/contains|yes/.test(hidden.text),
    hidden.text,
  );
  const apart = gate('holdout');
  ok('holdout: anywhere else it is not run, and nobody is told it passed', /not run|the train/i.test(apart.text), apart.text);

  const proven = [...Object.keys(FAULTS), 'hooks', 'weakened-tests', 'protected', 'holdout', 'suites'];
  ok(
    'no required gate is without a fault here (suites: this very run)',
    required.every((id) => proven.includes(id)),
    required.filter((id) => !proven.includes(id)),
  );

  // ---- the runner ----
  s.write('studio/gates.json', {
    gates: [
      {
        id: 'loud',
        command: `node -e "for (let i = 0; i < 4000; i++) console.log('line ' + i); console.log('Error: the well is dry'); process.exitCode = 1"`,
        required: true,
        lite: true,
      },
      { id: 'fine', command: 'node -e "0"', required: true, lite: true },
    ],
  });
  const loud = s.run(process.execPath, ['scripts/run-gates.mjs', '--no-detach']);
  ok(
    'a red run says what failed in at most 9,000 characters and keeps the whole output in a file',
    loud.code === 1 &&
      loud.text.length < 9000 &&
      /the well is dry/.test(loud.text) &&
      fs.readdirSync(s.at('.studio/gates/out')).some((f) => s.read(`.studio/gates/out/${f}`).includes('line 1234')),
    loud.text.length,
  );
  ok(
    'its record names the commit, and that it was red',
    (() => {
      const r = s.json('.studio/gates-last-full.json');
      return r.rows.some((x) => x.id === 'loud' && !x.ok) && r.rows.some((x) => x.id === 'fine' && x.ok) && Boolean(r.tree);
    })(),
    s.read('.studio/gates-last-full.json').slice(0, 600),
  );
  s.git('checkout', '-q', '--', 'studio/gates.json');

  // ---- the freeze ----
  s.write('.studio/harness-frozen', 'x\n');
  fs.appendFileSync(s.at('harness/helpers.mjs'), '\n// changed\n');
  s.git('add', '-A');
  const frozen = s.run('git', ['commit', '-qm', 'a change of the judge']);
  ok(
    'a frozen harness takes no commit',
    !frozen.ok && /frozen/.test(frozen.text) && /harness\/helpers\.mjs/.test(frozen.text),
    frozen.text,
  );
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  if (process.argv.includes('--keep')) console.log(s.dir);
  else s.end();
}
end('GATES');
