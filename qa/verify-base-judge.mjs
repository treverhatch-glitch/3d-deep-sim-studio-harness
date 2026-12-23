#!/usr/bin/env node
/**
 * qa/verify-base-judge.mjs — a change is judged by the base branch's checks, not by the copy it brings along (N15, N28). A lane
 * changes a protected file and edits harness/approve.mjs so that its own copy of the check approves everything; task done, the
 * merge train and the land all have to refuse it, and to let the same lane through once the owner has signed.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-judge-')));
const S = path.join(T, 'studio-repo');
const KEY = path.join(T, 'owner.pem');
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(0, 1600)}`);
};
const env = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
};
for (const k of Object.keys(env)) if (/^(STUDIO_|GITHUB_|CLAUDE|AGENT_|npm_)|^CI$/.test(k)) delete env[k];
const run = (cwd, more, cmd, ...args) => {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true, env: { ...env, ...more }, maxBuffer: 1 << 26 });
  return { status: r.status, text: `${r.stdout || ''}${r.stderr || ''}` };
};
const git = (cwd, ...a) => {
  const r = run(cwd, {}, 'git', ...a);
  if (r.status) throw new Error(`git ${a.join(' ')}: ${r.text}`);
  return r.text.trim();
};
const node = (cwd, ...a) => run(cwd, {}, process.execPath, ...a);
const url = (rel) => JSON.stringify(pathToFileURL(path.join(S, rel)).href);
/** An expression, asked of the main checkout's own modules, as the train and the land are. */
const ask = (imports, code) => {
  const file = path.join(T, 'ask.mjs');
  fs.writeFileSync(file, `${imports}\nconsole.log('ANSWER ' + JSON.stringify(${code}));\n`);
  const r = run(S, {}, process.execPath, file);
  const line = r.text.split('\n').find((l) => l.startsWith('ANSWER '));
  return line ? JSON.parse(line.slice(7)) : r.text;
};

try {
  fs.mkdirSync(S);
  const copy = ['harness', 'scripts', 'qa/protected-check.mjs', 'studio', 'package.json', '.gitignore', '.gitattributes'];
  for (const d of copy) {
    if (fs.existsSync(path.join(HERE, d)))
      fs.cpSync(path.join(HERE, d), path.join(S, d), {
        recursive: true,
        filter: (f) => !/[\\/](\.studio|approvals|tasks|events)$/.test(f),
      });
  }
  git(S, 'init', '-q', '-b', 'main');
  const made = run(S, { STUDIO_OWNER_KEY: KEY }, process.execPath, 'harness/approve.mjs', 'keygen');
  git(S, 'add', '-A');
  git(S, 'commit', '-qm', 'studio with an owner key', '--no-verify');
  const base = git(S, 'rev-parse', 'HEAD');
  const lane = path.join(S, '.lanes', 'claude-a');
  git(S, 'worktree', 'add', '-q', '-b', 'claude-a/T-1', lane);

  // The planted fault: a protected file changed, and the check that would say so made to agree.
  fs.appendFileSync(path.join(lane, 'studio', 'gates.json'), '\n');
  const approve = path.join(lane, 'harness', 'approve.mjs');
  const honest = fs.readFileSync(approve, 'utf8');
  fs.writeFileSync(
    approve,
    honest.replace(
      'export function checkProtected({ env = process.env } = {}) {',
      '$&\n  return { enforced: true, ok: true, changes: [], why: "all fine" };',
    ),
  );
  git(lane, 'commit', '-qam', 'work', '--no-verify');
  const self = node(lane, 'qa/protected-check.mjs');
  ok(
    "the fault is real: the lane's own copy of the check approves the lane",
    made.status === 0 && self.status === 0 && /all fine/.test(self.text),
    made.text + self.text,
  );

  const judge = `import { isJudge, judgesFor, protectedAtLand } from ${url('harness/base-judge.mjs')};`;
  const L = JSON.stringify(lane);
  const M = JSON.stringify(S);
  const at = ask(
    `${judge}\nimport fs from 'node:fs';`,
    `(() => { const j = judgesFor(${L}, { main: ${M}, base: ${JSON.stringify(base)} });
    const text = fs.readFileSync(j.dir + '/harness/approve.mjs', 'utf8'); const refused = protectedAtLand({ code: j.dir, dir: ${L}, main: ${M} });
    j.release(); return { own: j.own, planted: text.includes('all fine'), refused, left: fs.existsSync(j.dir) }; })()`,
  );
  ok(
    'task done: the checks come from the base, refuse the lane by name, and their copy is gone afterwards',
    at.own === false &&
      at.planted === false &&
      /harness\/approve\.mjs/.test(at.refused) &&
      /studio\/gates\.json/.test(at.refused) &&
      at.left === false,
    at,
  );
  const land = () => ask(judge, `protectedAtLand({ code: ${M}, dir: ${L}, main: ${M}, base: ${JSON.stringify(base)} })`);
  ok("the land: refused by the main checkout's copy", /studio\/gates\.json/.test(land()), land());
  const verify = () =>
    ask(
      `import { landerOf } from ${url('harness/train-land.mjs')};`,
      `(() => {
    const r = landerOf(${M}, 'studio').land([{ task: 'T-1', branch: 'claude-a/T-1', head: ${JSON.stringify(git(lane, 'rev-parse', 'HEAD'))} }], { id: 'x' });
    return { status: r.status, gates: r.failures, why: r.why }; })()`,
    );
  const red = verify();
  ok(
    'the train: red on "protected" before any gate of the merged tree runs',
    red.status === 'red' && red.gates?.join() === 'protected' && /main checkout's copy/.test(red.why),
    red,
  );
  ok(
    'a lane cannot name what it is compared with through the environment',
    (() => {
      const file = path.join(T, 'env.mjs');
      fs.writeFileSync(file, `${judge}\nconsole.log(protectedAtLand({ code: ${M}, dir: ${L}, main: ${M} }) ? 'REFUSED' : 'PASSED');\n`);
      const r = run(S, { STUDIO_PROTECT_BASE: git(lane, 'rev-parse', 'HEAD'), GITHUB_BASE_REF: 'claude-a/T-1' }, process.execPath, file);
      return /REFUSED/.test(r.text) || r.text;
    })() === true,
  );
  ok(
    'what counts as a check: harness/, scripts/ and qa/protected-check.mjs; a game file does not',
    JSON.stringify(
      ask(judge, '["harness/a.mjs", "scripts/a.mjs", "qa/protected-check.mjs", "game/x/a.mjs", "qa/other.mjs"].map(isJudge)'),
    ) === '[true,true,true,false,false]',
  );

  // Signed by an agent's own key: a forged approval. Then by the owner.
  fs.writeFileSync(approve, honest);
  git(lane, 'commit', '-qam', 'the check as it was', '--no-verify');
  const agentKey = path.join(T, 'agent.pem');
  const pub = fs.readFileSync(path.join(lane, 'studio/keys/owner-ed25519.pub.pem'));
  run(lane, { STUDIO_OWNER_KEY: agentKey }, process.execPath, 'harness/approve.mjs', 'keygen', '--force');
  run(lane, { STUDIO_OWNER_KEY: agentKey }, process.execPath, 'harness/approve.mjs', 'protected', '--note', 'an agent says so');
  git(lane, 'add', '-A');
  git(lane, 'commit', '-qm', 'forged', '--no-verify');
  ok(
    'an approval signed with a key the lane brought along is refused, and so is the key',
    /owner-ed25519|gates\.json/.test(land()),
    land(),
  );
  git(lane, 'reset', '-q', '--hard', 'HEAD~1');
  fs.writeFileSync(path.join(lane, 'studio/keys/owner-ed25519.pub.pem'), pub);
  const signed = run(lane, { STUDIO_OWNER_KEY: KEY }, process.execPath, 'harness/approve.mjs', 'protected', '--note', 'the owner wants it');
  git(lane, 'add', '-A');
  git(lane, 'commit', '-qm', 'approved', '--no-verify');
  ok("the owner's approval lets the same change through", signed.status === 0 && land() === '', signed.text + land());
  const same = ask(judge, `judgesFor(${L}, { main: ${M}, base: ${JSON.stringify(base)} }).own`);
  ok('a lane that changed no check runs its own copy: nothing is written out', same === true, same);
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`BASE-JUDGE verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
