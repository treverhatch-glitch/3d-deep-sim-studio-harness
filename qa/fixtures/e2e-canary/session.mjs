/**
 * qa/fixtures/e2e-canary/session.mjs — the agent of qa/verify-e2e-canary.mjs: what a model would do in a session that
 * harness/agent.mjs started, as commands. No model is called.
 *   node session.mjs <agent> <task> <main checkout> <lane work file>
 * It claims the task, commits the engine files in the lane the launch made for it, puts the picture and the sound of the
 * studio's half in its own copy with their ledger rows, commits them, and hands the task in for the train. The work file
 * is { engine: { path: text or { base64 } }, studio: { the same } }; each command's answer goes to <work file>.log.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const [agent, task, main, workFile] = process.argv.slice(2);
const work = JSON.parse(fs.readFileSync(workFile, 'utf8'));
const lane = path.join(main, '.lanes', 'engine', task);
const log = [];

function run(cwd, cmd, args) {
  const r = spawnSync(cmd, args, { cwd, encoding: 'utf8', windowsHide: true });
  log.push({ command: args.join(' ').slice(0, 200), code: r.status, text: `${r.stdout || ''}${r.stderr || ''}${r.error?.message || ''}`.slice(-4000) });
  fs.writeFileSync(`${workFile}.log.json`, JSON.stringify(log, null, 1));
  if (r.status !== 0) process.exit(1);
}
const studio = (...args) => run(process.cwd(), process.execPath, args);

function put(dir, files) {
  for (const [rel, data] of Object.entries(files)) {
    const file = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, typeof data === 'string' ? data : Buffer.from(data.base64, 'base64'));
  }
}
function commit(dir, message) {
  run(dir, 'git', ['add', '-A']);
  run(dir, 'git', ['commit', '-m', `${task}: ${message}`]);
}

studio('harness/task.mjs', 'start', task, '--agent', agent);
put(lane, work.engine);
commit(lane, 'the engine half');
if (Object.keys(work.studio).length) {
  put(process.cwd(), work.studio);
  for (const rel of Object.keys(work.studio)) {
    studio('harness/assets.mjs', 'add', rel, '--use', 'game', '--owner', 'the studio', '--licence', 'own work', '--source', `made by ${agent}`, '--by', 'Robin');
  }
  commit(process.cwd(), 'the picture and the sound');
}
studio('harness/task.mjs', 'done', task, '--agent', agent, '--train');
