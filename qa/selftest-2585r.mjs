/**
 * qa/selftest-2585r.mjs — launcher fixes: custom tool commands and a session's start.
 *   custom cmd  a STUDIO_TOOL_CLAUDE_CMD command on a laneless code task runs in its own lane copy; its line can use
 *     {mainRoot} and {addDirs} ({addDirs} fills one argument per item)
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlIn as u, out, real } from './kit.mjs';

const spawnSyncSleep = (ms) => spawnSync(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { windowsHide: true });

const QUIET = { STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HEARTBEAT_SEC: '1', STUDIO_ROLE: '', STUDIO_MAIN_ROOT: '', STUDIO_BUILDER_CMD: '', STUDIO_PRODUCER_CMD: '', STUDIO_AGENT_CMD: '', STUDIO_REHEARSAL: '', STUDIO_TOOL_CLAUDE_CMD: '', STUDIO_BUILDER_MODEL: '', STUDIO_AGENT_MODEL: '', STUDIO_LANELESS: '', STUDIO_WORKTREES: '', NVIDIA_API_KEY: '', NVIDIA_API_KEY_2: '', OPENAI_API_KEY: '', AIDER_OPENAI_API_KEY: '', };

export async function selftest2585R({ dir, run, report, tmpRoot }) {
  let n = 0;
  const probe = (root, code, env = {}) => {
    const f = path.join(root, `.probe-2585r-${n++}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(root, `node ${path.basename(f)}`, { ...QUIET, ...env });
    try { return { ...JSON.parse(String(r.stdout).trim().split('\n').pop()), raw: out(r) }; } catch { return { raw: out(r) }; }
  };

  // ---------- a stand-in tool: records its argv, folder and the main checkout it was told ----------
  const rec = path.join(tmpRoot, 'rec-2585r');
  fs.mkdirSync(rec, { recursive: true });
  const fakeJs = path.join(tmpRoot, 'fake-tool-2585r.cjs');
  fs.writeFileSync(fakeJs, `const fs = require('fs'); const path = require('path');
const tool = path.basename(process.argv[1]).replace(/\\.(cjs|js)$/, '');
const e = { ...process.env };
const save = (o) => fs.writeFileSync(path.join(${JSON.stringify(rec)}, tool + '-' + (e.STUDIO_LOCK_OWNER || 'x') + '.json'), JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), mainRoot: e.STUDIO_MAIN_ROOT || null, ...o }));
save({});
`);
  const recOf = (tool, agent) => { try { return JSON.parse(fs.readFileSync(path.join(rec, `${tool}-${agent}.json`), 'utf8')); } catch { return null; } };

  // ---------- a git checkout of its own for the lane copies ----------
  const repo = path.join(tmpRoot, 'repo-2585r');
  fs.cpSync(dir, repo, { recursive: true, filter: (src) => !/[\\/](node_modules|\.git)$/.test(src) });
  try { fs.symlinkSync(fs.realpathSync(path.join(dir, 'node_modules')), path.join(repo, 'node_modules'), 'junction'); } catch {}
  const g = (cmd) => run(repo, `git -c user.email=t@t -c user.name=t ${cmd}`);
  g('init -q -b main');
  g('add -A');
  g('commit -qm base');
  const support = run(repo, `node -e "import('./harness/worktree.mjs').then(m=>console.log(JSON.stringify(m.worktreeSupport())))"`);
  const lanesOk = /"ok":true/.test(support.stdout);
  const add = (root, title, role = 'builder') => (run(root, `node harness/task.mjs add "${title}" --role ${role} --priority P1`, QUIET).stdout.match(/"id": "(T-\d+)"/) || [])[1];
  const tasks = { h9: add(repo, 'Custom laneless') };
  g('add -A');
  g('commit -qm board');
  // The studio's .env as the template leaves it: an empty OPENAI_API_KEY= line (a lane copy gets a copy of it).
  fs.writeFileSync(path.join(repo, '.env'), '# from .env.example\nOPENAI_API_KEY=\n');
  const start = (root, args, env = {}) => run(root, `node harness/agent.mjs start --attach ${args}`, { ...QUIET, ...env });
  const mainStudio = [real(path.join(repo, 'studio')), real(path.join(repo, '.studio'))];
  const inCopy = (r, agent) => Boolean(r) && real(r.cwd) === real(path.join(repo, '.lanes', agent));

  // ---------- H-9: a custom tool command gets the lane copy and {mainRoot} / {addDirs} ----------
  if (!lanesOk) report('H-9/H-8: lane copies skipped, this machine can\'t make them (git 2.42+ needed)', true, support.stdout);
  else {
    // The wrapper is named relative to the main checkout and isn't committed (as a person's own script often isn't).
    fs.copyFileSync(fakeJs, path.join(repo, '.wrapper-2585r.cjs'));
    const cmd = 'node .wrapper-2585r.cjs {kickoff} {model} {addDirs} --main {mainRoot}';
    const s = start(repo, `--role builder --agent h9-api --task ${tasks.h9} --tool claude --model m-1`, { STUDIO_TOOL_CLAUDE_CMD: cmd });
    const r = recOf('.wrapper-2585r', 'h9-api');
    let log9 = '';
    try { log9 = fs.readFileSync(path.join(repo, '.studio', 'agents', 'h9-api.log'), 'utf8'); } catch {}
    const argv = r?.argv || [];
    const dirs = argv.flatMap((a, i) => (a === '--add-dir' ? [argv[i + 1]] : []));
    const main = argv[argv.indexOf('--main') + 1];
    const stray = g('status --porcelain').stdout.split('\n').filter((l) => /\.lanes/.test(l));
    report('H-9 (crew: "api-1 started with --tool claude and STUDIO_TOOL_CLAUDE_CMD … The session ran in the main checkout, not .lanes/api-1"): a custom tool command on a laneless code task runs in its own copy (cwd .lanes/<agent>, STUDIO_MAIN_ROOT set, removed at the end); {addDirs} fills the --add-dir pair for the main checkout\'s real studio/ and .studio/ and {mainRoot} the main checkout; a script the line names that isn\'t committed runs from the main checkout (the log says so)',
      s.status === 0 && inCopy(r, 'h9-api') && /run from the main checkout: \.wrapper-2585r\.cjs/.test(log9) && real(r.mainRoot || '') === real(repo) && dirs.length === 2 && dirs.map(real).join('|') === mainStudio.join('|') && argv.filter((a) => a === '--add-dir').length === 2 && real(main || '') === real(repo) && !fs.existsSync(path.join(repo, '.lanes', 'h9-api')) && !stray.length,
      `record: ${JSON.stringify(r)}\n${out(s).slice(-600)}`);
  }
  {
    const t = probe(dir, `import { fillCommand, LaunchError } from ${u(dir, 'harness/launch.mjs')};
const v = { kickoff: '/k/a b.md', addDirs: ['--add-dir', '/m/st dio', '--add-dir', '/m/.studio'], mainRoot: 'C:\\\\Main Root' };
let refused = false;
try { fillCommand('x "{addDirs}"', v, { platform: 'linux' }); } catch (e) { refused = e instanceof LaunchError; }
console.log(JSON.stringify({
  sh: fillCommand('w {kickoff} {addDirs} --root {mainRoot}', v, { platform: 'linux' }),
  win: fillCommand('w {kickoff} {addDirs} --root {mainRoot}\\\\x.mjs', v, { platform: 'win32' }),
  empty: fillCommand('w {addDirs} {kickoff}', { ...v, addDirs: [] }, { platform: 'linux' }),
  refused,
}));`);
    report('H-9: fillCommand fills a list placeholder ({addDirs}) as one quoted argument per item for sh and for cmd.exe, an empty list as nothing, and refuses it inside the line\'s own quotes; {mainRoot} fills like any value',
      t.sh === "w '/k/a b.md' --add-dir '/m/st dio' --add-dir /m/.studio --root 'C:\\Main Root'" && t.win === 'w "/k/a b.md" --add-dir "/m/st dio" --add-dir /m/.studio --root "C:\\Main Root"\\x.mjs' && t.empty === "w  '/k/a b.md'" && t.refused === true,
      JSON.stringify(t).slice(0, 1200));
  }

  // ---------- 2.58.5: a session counts as running while its lane copy is made ----------
  // A post-checkout hook that sleeps makes the copy slow (as on Windows or in a big repo), with no harness change.
  // Before, the detached launcher cleared its placeholder at once and wrote its record only after the copy, so a
  // supervisor pass in between saw the role under its cap (PU-19 failed on Windows CI: a second session started
  // before the first hit its usage limit).
  if (lanesOk) {
    const hooks = path.join(repo, '.git', 'hooks');
    fs.mkdirSync(hooks, { recursive: true });
    const hook = path.join(hooks, 'post-checkout');
    fs.writeFileSync(hook, '#!/bin/sh\nnode -e "setTimeout(() => {}, 3000)"\n');
    try { fs.chmodSync(hook, 0o755); } catch {}
    const ts = add(repo, 'Slow copy');
    g('add -A');
    g('commit -qm slow-copy');
    const d = start(repo, `--role builder --agent h9-slow --task ${ts} --tool claude --model m-1 --detach`, { STUDIO_TOOL_CLAUDE_CMD: 'node .wrapper-2585r.cjs {kickoff}' });
    const samples = [];
    const t0 = Date.now();
    let seen = null;
    while (Date.now() - t0 < 25000) {
      seen = probe(repo, `import fs from 'node:fs';
import { sessions } from ${u(repo, 'harness/agent.mjs')};
import { readRecentEvents } from ${u(repo, 'harness/event.mjs')};
const ev = readRecentEvents(5000).filter((e) => e.agent === 'h9-slow');
console.log(JSON.stringify({ running: sessions().some((x) => x.agent === 'h9-slow' && x.running), copying: fs.existsSync('.lanes/h9-slow') && !ev.some((e) => e.type === 'lane.copy'), started: ev.some((e) => e.type === 'agent.session.start'), ended: ev.some((e) => e.type === 'agent.session.end') }));`);
      if (seen.copying) samples.push(seen.running);
      if (seen.ended) break;
      spawnSyncSleep(250);
    }
    fs.rmSync(hook, { force: true });
    report('2.58.5: a session counts as running for the whole time its lane copy is being made (a slow copy, here a post-checkout hook that sleeps 3 s), so a supervisor pass can\'t start a second session under the role\'s cap in that gap',
      d.status === 0 && samples.length > 0 && samples.every(Boolean) && seen?.started === true,
      `detach (${d.status}): ${out(d).slice(-300)}\nsamples while copying (running?): ${JSON.stringify(samples)}\nlast: ${JSON.stringify(seen)}`);
  }
}
