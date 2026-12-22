/**
 * qa/pipeline-probes/train-verify.mjs — R9 for the judge of red runs: the real rules gate (harness/engine-rules.mjs
 * rulesGate) runs a stand-in test command on a lane's commit, in a temp studio whose game.json quarantines one test and
 * sets nothing else. Bad: the lane reds a test nobody listed; it is handed back on that test, record fail. Good: the
 * lane's only red is the quarantined test and the run counts no other; the lane is kept, record pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const QUARANTINED = 'Game.Tests.Wear.Rain';

/** Prints what dotnet test prints for the names in red.txt: the failed tests, then the run's own count. */
const TESTS = `import fs from 'node:fs';
const red = fs.existsSync('red.txt') ? fs.readFileSync('red.txt', 'utf8').split('\\n').filter(Boolean) : [];
for (const n of red) console.log('  Failed ' + n + ' [3 ms]\\n  Error Message:\\n   Expected: 1');
console.log((red.length ? 'Failed!' : 'Passed!') + '  - Failed:     ' + red.length + ', Passed:     9, Skipped:     0, Total:    ' + (9 + red.length));
process.exitCode = red.length ? 1 : 0;
`;
const GATE = (root) => `import fs from 'node:fs';
import path from 'node:path';
import { rulesGate } from ${JSON.stringify(pathToFileURL(path.join(root, 'harness', 'engine-rules.mjs')).href)};
const [studio, repo, tip, head, task] = process.argv.slice(2);
const cfg = { command: 'node "' + path.join(studio, 'tests.mjs').replaceAll('\\\\', '/') + '"', inputs: [], timeoutMin: 2 };
const lanes = [{ task, branch: 'feat/lane', head }];
const logs = [];
const r = rulesGate({ engine: 'unity', repo, tip, lanes, cfg, root: studio, id: task, chain: () => ({ head }), useCache: false, log: (m) => logs.push(String(m)) });
fs.writeFileSync(path.join(studio, 'out.json'), JSON.stringify({ kept: r.kept.map((l) => l.task), dropped: r.dropped.map((d) => ({ task: d.lane.task, failures: d.failures })), why: r.why, logs }));
`;

function gateOf(root, tmp, task, red) {
  const [studio, repo] = [path.join(tmp, `${task}-studio`), path.join(tmp, `${task}-repo`)];
  for (const d of [path.join(studio, 'studio'), repo]) fs.mkdirSync(d, { recursive: true });
  const env = { ...process.env, ...IDENT };
  for (const k of Object.keys(env)) if (/^(STUDIO_|AGENT_|CLAUDE)/.test(k)) delete env[k];
  Object.assign(env, { AGENT_EVENTS_FILE: path.join(studio, '.studio', 'events.jsonl'), STUDIO_MAIN_ROOT: studio });
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const commit = (file, text) => { fs.writeFileSync(path.join(repo, file), text); git('add', '-A'); git('commit', '-qm', file); return git('rev-parse', 'HEAD'); };
  git('init', '-q', '-b', 'port/main');
  const tip = commit('base.txt', 'base\n');
  git('checkout', '-q', '-b', 'feat/lane');
  const head = commit('red.txt', `${red.join('\n')}\n`);
  const quarantine = [{ test: QUARANTINED, by: 'owner', why: 'flaky', task: null, at: new Date().toISOString(), until: '2099-01-01T00:00:00.000Z' }];
  fs.writeFileSync(path.join(studio, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { target: 'port/main', quarantine } } }));
  fs.writeFileSync(path.join(studio, 'tests.mjs'), TESTS);
  fs.writeFileSync(path.join(studio, 'gate.mjs'), GATE(root));
  const run = spawnSync(process.execPath, [path.join(studio, 'gate.mjs'), studio, repo, tip, head, task], { cwd: studio, env, encoding: 'utf8',
    windowsHide: true, timeout: 180000 });
  const read = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null);
  const out = read(path.join(studio, 'out.json'));
  const record = read(path.join(studio, '.studio', 'records', 'train-verify', `${task}-rules-whole.json`));
  return { out, record, verdict: record?.verdict || 'no record', raw: out ? '' : `${run.stdout}${run.stderr}`.slice(-1500) };
}

export async function probe({ root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-red-'));
  const said = (r) => JSON.stringify({ verdict: r.verdict, kept: r.out?.kept, dropped: r.out?.dropped, why: r.out?.why,
    logs: r.out?.logs?.slice(-4), raw: r.raw || undefined }).slice(0, 1500);
  try {
    const bad = gateOf(root, tmp, 'T-1', [QUARANTINED, 'Game.Tests.Fees.Charge']);
    const good = gateOf(root, tmp, 'T-2', [QUARANTINED]);
    return {
      bad: { ok: bad.out?.dropped?.[0]?.task === 'T-1' && bad.out.dropped[0].failures?.join() === 'Game.Tests.Fees.Charge'
        && bad.verdict === 'fail', detail: said(bad) },
      good: { ok: good.out?.kept?.join() === 'T-2' && !good.out.dropped.length && good.verdict === 'pass', detail: said(good) },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
