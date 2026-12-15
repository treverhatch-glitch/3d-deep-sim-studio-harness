/**
 * qa/selftest-w0-fixes.mjs — W0: whole-number child timeouts (W0-1), `train decide --restart` pins the running batch
 * (W0-2), a plain `two-phase clear` retires the stored verdict (W0-3). Pure checks and stand-in files under tmpRoot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';

export async function selftest({ dir, report, tmpRoot }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const T = path.join(tmpRoot, `w0-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const node = (opts) => spawnSync(process.execPath, ['-e', '0'], { windowsHide: true, ...opts });
  const throwsRange = (fn) => { try { fn(); return false; } catch (e) { return e?.code === 'ERR_OUT_OF_RANGE'; } };

  // ---- W0-1 ----
  const { wholeMs } = await imp('whole-ms.mjs');
  const ms = 34.05 * 60000;
  const t0 = 1700000000000;
  const parts = [];
  for (const shards of [3, 24]) {
    const share = ms / shards;
    parts.push(share, share + 60000, share + 30000, t0 + ms - (t0 + 1234.4), (t0 + ms) - (t0 + share * 2.5));
  }
  parts.push(ms, ms + 30000, ms + 60000, 0, -5, NaN);
  const whole = parts.map(wholeMs);
  report('W0-1: the raw fractional timeout throws ERR_OUT_OF_RANGE (the failure before the fix)', !Number.isInteger(ms) && throwsRange(() => node({ timeout: ms })), String(ms));
  report('W0-1: wholeMs gives an integer >= 1 for 34.05 min split across 3 and 24 shards', whole.every((x) => Number.isInteger(x) && x >= 1), JSON.stringify(whole));
  report('W0-1: a real spawnSync with each whole timeout does not throw', whole.every((x) => { try { return typeof node({ timeout: Math.min(x, 60000) }) === "object"; } catch { return false; } }));
  const rl = await imp('run-limited.mjs');
  let res = null; let err = null;
  try { res = rl.runLimitedSync(`"${process.execPath}" -e 0`, { timeoutMs: 20000.5, windowsHide: true }); } catch (e) { err = e; }
  report('W0-1: runLimitedSync with a fractional timeoutMs runs and does not throw', !err && res?.status === 0, String(err?.code || res?.status));

  // ---- W0-2 ----
  const { restartBatch } = await imp('train-restart.mjs');
  const running = ['T-a', 'T-b', 'T-c'];
  const queue = ['T-z', 'T-a', 'T-b', 'T-c'];
  const pin = restartBatch({ running, held: ['T-b'], queued: queue });
  report('W0-2: the restart pins the running batch minus the held lane, in order', pin.join() === 'T-a,T-c' && !pin.includes('T-z'), pin.join());
  report('W0-2: a lane no longer queued is not pinned', restartBatch({ running, held: ['T-b'], queued: ['T-z', 'T-a'] }).join() === 'T-a');
  const { selectBatch } = await imp('engine-train-control.mjs');
  const q = queue.map((task) => ({ task, branch: `b-${task}`, head: 'h' }));
  const sel = selectBatch(q, { only: pin });
  const plain = selectBatch(q.filter((e) => e.task !== 'T-b'), {});
  report('W0-2: the new train\'s batch is exactly [T-a, T-c]; the unpinned head-of-queue batch would take T-z', sel.lanes?.map((l) => l.task).join() === 'T-a,T-c' && plain.lanes?.[0]?.task === 'T-z', JSON.stringify({ sel: sel.lanes?.map((l) => l.task), plain: plain.lanes?.map((l) => l.task) }));
  const root = path.join(T, 'studio');
  const argvFile = path.join(T, 'argv.json');
  fs.mkdirSync(path.join(root, 'harness'), { recursive: true });
  fs.writeFileSync(path.join(root, 'harness', 'task.mjs'), `import fs from 'node:fs'; fs.writeFileSync(${JSON.stringify(argvFile)}, JSON.stringify(process.argv.slice(2)));\n`);
  const lp = await imp('line-producer.mjs');
  lp.startEngineTrain(root, 'unity', { ...process.env, STUDIO_LOCK_OWNER: 'w0' }, null, pin);
  for (let i = 0; i < 100 && !fs.existsSync(argvFile); i += 1) await new Promise((r) => setTimeout(r, 50));
  const argv = fs.existsSync(argvFile) ? JSON.parse(fs.readFileSync(argvFile, 'utf8')) : [];
  report('W0-2: startEngineTrain hands the pinned lanes to the new train as --only T-a,T-c', argv.join(' ').includes('--only T-a,T-c'), argv.join(' '));
  fs.rmSync(argvFile, { force: true });
  lp.startEngineTrain(root, 'unity', { ...process.env, STUDIO_LOCK_OWNER: 'w0' });
  for (let i = 0; i < 100 && !fs.existsSync(argvFile); i += 1) await new Promise((r) => setTimeout(r, 50));
  report('W0-2: with nothing pinned the train starts as before (no --only)', !(fs.existsSync(argvFile) ? fs.readFileSync(argvFile, 'utf8') : '--only').includes('--only'));

  // ---- W0-3 ----
  const tp = await imp('two-phase.mjs');
  const R = path.join(T, 'repo');
  const ROOT = path.join(T, 'tp-studio');
  fs.mkdirSync(R, { recursive: true }); fs.mkdirSync(path.join(ROOT, '.studio', 'engine'), { recursive: true });
  const git = (...a) => spawnSync('git', a, { cwd: R, encoding: 'utf8', windowsHide: true, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@e.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@e.invalid' } }).stdout.trim();
  git('init', '-q', '-b', 'main'); fs.writeFileSync(path.join(R, 'a'), '1'); git('add', '-A'); git('commit', '-qm', 'c1', '--no-verify');
  const entry = (head) => ({ train: 't1', at: new Date().toISOString(), from: head, to: head, merge: null, deferred: ['build'], lanes: [{ task: 'LANE', head }], bisect: false });
  const seed = (head) => fs.writeFileSync(tp.stateFile(ROOT, 'unity'), JSON.stringify({ entries: [entry(head)] }));
  const runs = [];
  let verdict = 'red';
  const land = async ({ branch }) => {
    runs.push(branch);
    if (verdict === 'none') return { status: 'pass', text: '[land] ran\n', report: null, failures: [] };
    return { status: verdict, text: `[post-land] ${verdict}\n`, report: null, failures: verdict === 'red' ? ['Build.X'] : [] };
  };
  const tick = (id) => tp.twoPhaseTick({ root: ROOT, engine: 'unity', cfg: { twoPhase: { on: true } }, repo: R, target: 'main', queued: 0, id, log: () => {}, deps: { land, reopen: () => true }, refPrefix: 'unity-train/' });
  const holdOf = () => tp.readState(ROOT, 'unity').hold?.kind || null;
  const clear = () => spawnSync(process.execPath, [path.join(dir, 'harness', 'two-phase.mjs'), 'clear', '--by', 'me', '--engine', 'unity'], { windowsHide: true, cwd: ROOT, env: { ...process.env, STUDIO_MAIN_ROOT: ROOT }, encoding: 'utf8' });
  const lap = async (v, label) => {
    verdict = v; seed(git('rev-parse', 'main'));
    const first = await tick(`${label}1`);
    const held = holdOf();
    const c = clear();
    const n0 = runs.length;
    const a = await tick(`${label}2`); const b = await tick(`${label}3`);
    return { first, held, cleared: c.status === 0, a, b, back: holdOf(), reran: runs.length - n0 };
  };
  const red = await lap('red', 'r');
  report('W0-3: a red post-land verdict holds, a plain clear releases it, and two ticks do not bring it back',
    !red.first.go && !!red.held && red.cleared && red.a.go && red.b.go && red.back === null, JSON.stringify(red));
  const none = await lap('none', 'n');
  report('W0-3: a hold from a run with no verdict is retired by a plain clear too (not derived again at the same tip)',
    !none.first.go && !!none.held && none.cleared && none.a.go && none.b.go && none.back === null && none.reran === 0, JSON.stringify(none));
  verdict = 'red'; seed(git('rev-parse', 'main'));
  await tick('x1'); clear(); await tick('x2');
  fs.writeFileSync(path.join(R, 'b'), '2'); git('add', '-A'); git('commit', '-qm', 'c2', '--no-verify');
  const fresh = await tick('x3');
  report('W0-3: a new red post-land verdict on a new commit holds again', !fresh.go && !!holdOf(), `${fresh.go} ${holdOf()}`);
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 }); } catch { /* swept with tmpRoot */ }
}
