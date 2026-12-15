// Self-test for change H3: task add --help, and --json on every refusal and on success.
// Runs the real CLI in a throwaway copy of the repo.
// Run: node /home/claude/run-unit.mjs qa/selftest-c2-taskadd.mjs selftestC2TaskAdd
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export async function selftestC2TaskAdd({ dir, report, tmpRoot }) {
  void tmpRoot;
  const eventsFile = path.join(dir, '.studio', 'events-c2task.jsonl');
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  fs.writeFileSync(eventsFile, '');
  // The environment the CLI sees: no STUDIO_, AGENT_, CLAUDE or ANTHROPIC settings from the caller.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|AGENT_|CLAUDE|ANTHROPIC)/.test(k)));
  Object.assign(env, { STUDIO_TASK_BUDGET: 'off', AGENT_EVENTS_FILE: eventsFile, AGENT_EVENTS_MIRROR: '' });
  const run = (args) => spawnSync(process.execPath, ['harness/task.mjs', 'add', ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  // The first stdout line that parses as a JSON object with a queued field, or null.
  const jsonLine = (out) => {
    for (const line of String(out || '').split('\n')) {
      try { const o = JSON.parse(line); if (o && typeof o === 'object' && 'queued' in o) return o; } catch { /* not JSON */ }
    }
    return null;
  };
  const next = path.join(dir, 'studio', 'NEXT.md');
  const board = () => spawnSync(process.execPath, ['harness/task.mjs', 'list'], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60000 }).stdout || '';

  // 1. --help prints the usage, exits 0 and leaves the board file alone.
  const nextBefore = fs.readFileSync(next);
  const help = run(['--help']);
  const nextAfter = fs.readFileSync(next);
  const helpOk = help.status === 0 && ['--track', '--phase', '--serves', '--lane'].every((f) => help.stdout.includes(f)) && nextBefore.equals(nextAfter);
  report('C2 H3 add --help exits 0, lists the flags, leaves NEXT.md unchanged', helpOk, `status=${help.status} stdout=${String(help.stdout).slice(0, 300)} stderr=${String(help.stderr).slice(0, 300)} boardSame=${nextBefore.equals(nextAfter)}`);

  // 2. --json with no title: a refusal that prints one JSON line on stdout.
  const noTitle = run(['--json']);
  const j2 = jsonLine(noTitle.stdout);
  report('C2 H3 add --json with no title refuses with a JSON reason', noTitle.status !== 0 && j2 !== null && j2.queued === false && typeof j2.reason === 'string' && j2.reason.length > 0, `status=${noTitle.status} stdout=${String(noTitle.stdout).slice(0, 300)}`);

  // 3. An unknown option under --json: refused, and the reason names it.
  const bogus = run(['Make a thing', '--role', 'builder', '--priority', 'P1', '--bogus', '--json']);
  const j3 = jsonLine(bogus.stdout);
  report('C2 H3 add with an unknown option refuses with a JSON reason naming it', bogus.status !== 0 && j3 !== null && j3.queued === false && /--bogus|unknown/i.test(String(j3.reason)), `status=${bogus.status} stdout=${String(bogus.stdout).slice(0, 300)} stderr=${String(bogus.stderr).slice(0, 300)}`);

  // 4. A valid add queues the task; with --json it also prints an object holding the id.
  const plain = run(['Make a thing', '--role', 'builder', '--priority', 'P1']);
  const boardHasPlain = board().includes('Make a thing');
  report('C2 H3 valid add exits 0 and the board gains the task', plain.status === 0 && boardHasPlain, `status=${plain.status} stderr=${String(plain.stderr).slice(0, 300)} boardHas=${boardHasPlain}`);
  const withJson = run(['Make another thing', '--role', 'builder', '--priority', 'P1', '--json']);
  let id = null;
  try { const o = JSON.parse(withJson.stdout); id = o.id || null; } catch { const o = jsonLine(withJson.stdout); id = o?.id || null; }
  report('C2 H3 valid add --json exits 0 and prints an object with an id', withJson.status === 0 && typeof id === 'string' && id.length > 0, `status=${withJson.status} id=${id} stdout=${String(withJson.stdout).slice(0, 300)}`);
}
