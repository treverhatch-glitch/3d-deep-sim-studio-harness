// C2 H1/H2: start and hire refuse a flag with no value and an unknown flag; --dry-run starts and writes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const cleanEnv = (env) => Object.fromEntries(Object.entries(env).filter(([k]) => !/^(STUDIO_|AGENT_|CLAUDE|ANTHROPIC)/.test(k)));

// Every path under root, relative, sorted. A missing directory is empty.
function listTree(root) {
  const out = [];
  const walk = (d) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const p = path.join(d, e.name);
      out.push(path.relative(root, p));
      if (e.isDirectory()) walk(p);
    }
  };
  walk(root);
  return out.sort();
}

export async function selftestC2Start({ dir, report, tmpRoot }) {
  const eventsFile = path.join(dir, '.studio', 'events-c2start.jsonl');
  fs.mkdirSync(path.dirname(eventsFile), { recursive: true });
  const env = { ...cleanEnv(process.env), STUDIO_AGENT_TOOL: 'claude', AGENT_EVENTS_FILE: eventsFile, AGENT_EVENTS_MIRROR: '' };
  const cli = (args) => spawnSync(process.execPath, ['harness/agent.mjs', ...args], { cwd: dir, env, encoding: 'utf8', windowsHide: true, timeout: 60000 });
  const fresh = () => fs.writeFileSync(eventsFile, '');
  const started = () => fs.readFileSync(eventsFile, 'utf8').split('\n').some((l) => l.includes('agent.session.start'));
  const state = () => [...listTree(path.join(dir, '.studio', 'agents')).map((p) => `agents/${p}`), ...listTree(path.join(dir, '.studio', 'locks')).map((p) => `locks/${p}`)];

  // 1. --task with no value (the next token is another flag)
  fresh();
  const r1 = cli(['start', '--role', 'builder', '--task', '--tool', 'claude']);
  report('C2 H1 start --task with no value exits 2 and starts nothing', r1.status === 2 && /--task/.test(r1.stderr) && !started(), `status=${r1.status}\nstderr=${r1.stderr}\nstdout=${r1.stdout}`);

  // 2. --agent with no value
  fresh();
  const r2 = cli(['start', '--role', 'builder', '--agent', '--tool', 'claude']);
  report('C2 H1 start --agent with no value exits 2', r2.status === 2 && /--agent/.test(r2.stderr) && !started(), `status=${r2.status}\nstderr=${r2.stderr}\nstdout=${r2.stdout}`);

  // 3. unknown flag
  fresh();
  const r3 = cli(['start', '--role', 'builder', '--task', 'T-001', '--bogus-flag']);
  report('C2 H2 unknown flag exits 2 and is named', r3.status === 2 && r3.stderr.includes('--bogus-flag'), `status=${r3.status}\nstderr=${r3.stderr}\nstdout=${r3.stdout}`);

  // 4. dry run: prints the plan, exit 0, no file and no event
  fresh();
  const before = state();
  const r4 = cli(['start', '--role', 'builder', '--task', 'T-001', '--dry-run']);
  const after = state();
  const same = JSON.stringify(before) === JSON.stringify(after);
  report('C2 H2 start --dry-run exits 0, prints the gate, writes nothing', r4.status === 0 && r4.stdout.includes('dry run') && r4.stdout.includes('start gate') && !started() && same, `status=${r4.status}\nstdout=${r4.stdout}\nstderr=${r4.stderr}\nfiles before=${before.join(',')}\nfiles after=${after.join(',')}`);

  // 5. hire --dry-run never starts anything
  fresh();
  const r5 = cli(['hire', '--role', 'builder', '--dry-run']);
  report('C2 H2 hire --dry-run starts nothing', [0, 2].includes(r5.status) && !started(), `status=${r5.status}\nstdout=${r5.stdout}\nstderr=${r5.stderr}`);
}
