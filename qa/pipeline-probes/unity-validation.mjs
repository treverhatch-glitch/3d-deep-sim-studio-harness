/**
 * qa/pipeline-probes/unity-validation.mjs — R9 for the lane check: a real engine train (harness/unity-train.mjs) over a
 * made-up Unity repo in a temp studio whose game.json names only the land command. Bad: a lane that adds a C# script no
 * .asmdef owns is handed back before any land run, record fail. Good: a lane with a clean script lands, record pass.
 * The train runs in a child process, so its events and locks stay in the temp studio.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { writeMissingMetas } from '../../harness/engines/unity/meta.mjs';

const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const write = (dir, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
};
const slash = (p) => p.split(path.sep).join('/');

/** The outside environment without its studio and agent settings: the probe sees a machine with none. */
export function plainEnv(studio, more = {}) {
  const env = { ...process.env, ...IDENT, AGENT_EVENTS_FILE: path.join(studio, '.studio', 'events.jsonl'), STUDIO_MAIN_ROOT: studio, ...more };
  for (const k of Object.keys(env)) if (/^(STUDIO_|AGENT_|CLAUDE)/.test(k) && !['AGENT_EVENTS_FILE', 'STUDIO_MAIN_ROOT', ...Object.keys(more)].includes(k)) delete env[k];
  return env;
}

/** The harness needs no spare RAM or disk for a land command that is a stand-in script. */
const SMALL = { STUDIO_RAM_FLOOR_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off',
  STUDIO_HEAVY_POLL_MS: '100', STUDIO_UNITY_TRAIN_RETRIES: '0', STUDIO_REFILL_WAKE: 'off', STUDIO_WATCHDOG: 'off',
  STUDIO_ENGINE_TARGET_RED_TASK: 'off' };

const TRAIN = (root) => `import fs from 'node:fs';
import path from 'node:path';
import { runUnityTrain } from ${JSON.stringify(pathToFileURL(path.join(root, 'harness', 'unity-train.mjs')).href)};
import { spawnSync } from 'node:child_process';
const [studio, repo] = process.argv.slice(2);
const git = (...a) => spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true });
// The land run's stand-in: merges the branches onto the target and says pass.
const land = async (o) => {
  for (const b of [].concat(o.branches || o.branch)) if (git('merge', '-q', '--no-ff', '-m', 'land', b).status !== 0) return { status: 'red', ok: false, why: 'merge', ms: 1 };
  return { status: 'pass', ok: true, why: 'passed', ms: 1, full: true };
};
const logs = [];
const r = await runUnityTrain({ root: studio, log: (m) => logs.push(String(m)), deps: { land, handBack: () => {} } });
fs.writeFileSync(path.join(studio, 'out.json'), JSON.stringify({ message: r.message, landed: r.landed, dropped: r.dropped, deferred: r.deferred, logs }));
`;

/** One train over one lane that adds `files`. { out, verdict (of the lane's record) }. */
function trainOf(root, tmp, task, files) {
  const [studio, repo] = [path.join(tmp, `${task}-studio`), path.join(tmp, `${task}-repo`)];
  const env = plainEnv(studio, SMALL);
  const git = (...a) => {
    const r = spawnSync('git', a, { cwd: repo, encoding: 'utf8', windowsHide: true, env });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  fs.cpSync(path.join(root, 'engine', '_unity'), repo, { recursive: true });
  git('init', '-q', '-b', 'port/main'); git('add', '-A'); git('commit', '-qm', 'start');
  git('checkout', '-q', '-b', 'feat/lane');
  for (const [rel, text] of Object.entries(files)) write(repo, rel, text);
  writeMissingMetas(repo); // as an editor does: only the planted fault is left to refuse
  git('add', '-A'); git('commit', '-qm', 'lane work');
  const head = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'port/main');
  const unity = { land: 'node -e "process.exit(0)" {branch}', target: 'port/main', cwd: slash(repo), gateWorktree: slash(repo) };
  write(studio, 'studio/game.json', JSON.stringify({ engines: { unity } }));
  write(studio, 'studio/NEXT.md', `- [ ] **${task}** the lane\n`);
  const entry = { task, agent: 'porter-1', branch: 'feat/lane', head, at: new Date().toISOString(), queuedAt: new Date().toISOString() };
  write(studio, '.studio/train/unity-queue.json', JSON.stringify([entry]));
  write(studio, 'train.mjs', TRAIN(root));
  const run = spawnSync(process.execPath, [path.join(studio, 'train.mjs'), studio, repo], { cwd: studio, env, encoding: 'utf8',
    windowsHide: true, timeout: 180000 });
  const read = (rel) => { const f = path.join(studio, rel); return fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : null; };
  const out = read('out.json');
  const record = read(`.studio/records/unity-validation/${task}.json`);
  return { out, verdict: record?.verdict || 'no record', raw: out ? '' : `${run.stdout}${run.stderr}`.slice(-1500) };
}

export async function probe({ root }) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'probe-lane-'));
  const said = (r) => JSON.stringify({ verdict: r.verdict, landed: r.out?.landed, dropped: r.out?.dropped, deferred: r.out?.deferred,
    message: r.out?.message, raw: r.raw || undefined }).slice(0, 1500);
  try {
    const bad = trainOf(root, tmp, 'T-1', { 'Assets/Systems/Shop/Shop.cs': 'public static class Shop { }\n' });
    const good = trainOf(root, tmp, 'T-2', { 'Assets/Sim/Shop.cs': 'public static class Shop { }\n' });
    const back = bad.out?.dropped?.[0];
    return {
      bad: { ok: back?.task === 'T-1' && back.cause === 'precheck' && /Assets\/Systems\/Shop\/Shop\.cs/.test(back.why)
        && !bad.out.landed.length && bad.verdict === 'fail', detail: said(bad) },
      good: { ok: good.out?.landed?.join() === 'T-2' && !good.out.dropped.length && good.verdict === 'pass', detail: said(good) },
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
