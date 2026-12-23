/**
 * qa/selftest-340r2.mjs — 3.40 (r2) K4: with STUDIO_AGENT_CLEAN=on|strict a claude session is launched with only the
 * project's MCP servers (--strict-mcp-config --mcp-config <.mcp.json>, ENABLE_CLAUDEAI_MCP_SERVERS=false), and the
 * launcher checks the session's own init record: a tool of a server outside the project's file (and the role's
 * STUDIO_<ROLE>_MCP_ALLOW) is a leak (one agent.tools.leak per agent per day); strict ends the session at once.
 * A stand-in claude prints the init record a test names, so no real tool or key is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, npmShim, out, writeIn as write } from './kit.mjs';

export async function selftest340R2({ dir, report, tmpRoot }) {
  const WIN = process.platform === 'win32';
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const S = dir;
  const T = path.join(tmpRoot, `340r2-${process.pid}`);
  const bin = path.join(T, 'bin');
  const rec = path.join(T, 'rec');
  fs.mkdirSync(rec, { recursive: true });
  for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/budget.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  // The project's MCP file names two servers; the stand-in's "personal" servers are not in it.
  write(S, '.mcp.json', `${JSON.stringify({ mcpServers: { qmd: { command: 'qmd', args: ['mcp'] }, serena: { command: 'uvx', args: ['serena'] } } }, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  const evFile = path.join(S, '.studio', 'events-340r2.jsonl');
  write(S, '.studio/events-340r2.jsonl', '');
  const events = eventsOf(evFile);
  const u = fileUrlOf(S);

  // ---- the stand-in claude: records argv and the MCP switch it was given, prints the init record AGENT_R2_INIT names, then
  // waits for the launcher's leak event (bounded by AGENT_R2_WAIT_MS, so a launcher without the check can't hang it), then a
  // tool call and a result ----
  const fake = `// The stand-in claude (qa/selftest-340r2.mjs).
const fs = require('fs');
const path = require('path');
const who = process.env.STUDIO_LOCK_OWNER || 'nobody';
const mode = process.env.AGENT_R2_INIT || 'clean';
const ev = process.env.AGENT_EVENTS_FILE || '';
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
fs.appendFileSync(path.join(${JSON.stringify(rec)}, 'claude-' + who + '.jsonl'), JSON.stringify({ argv: process.argv.slice(2), mcpEnv: process.env.ENABLE_CLAUDEAI_MCP_SERVERS ?? null }) + '\\n');
const base = ['Bash', 'Read', 'Edit', 'mcp__qmd__query', 'mcp__serena__find_symbol'];
const sets = {
  clean: { tools: base, servers: ['qmd', 'serena'] },
  leak: { tools: [...base, 'mcp__personal-hub__a', 'mcp__personal-hub__b', 'mcp__personal-hub__c', 'mcp__mail__send', 'mcp__mail__read'], servers: ['qmd', 'serena', 'personal-hub', 'mail'] },
  allow: { tools: [...base, 'mcp__docs-hub__read', 'mcp__mail__send'], servers: ['qmd', 'serena', 'docs-hub', 'mail'] },
  prefix: { tools: [...base, 'mcp__serena-personal__send', 'mcp__qmd__evil__x'], servers: ['qmd', 'serena', 'serena-personal', 'qmd__evil'] },
};
const s = sets[mode];
if (mode === 'badinit') process.stdout.write('{"type":"system","subtype":"init","tools":["Bash","mcp__mail__se\\n');
else if (mode === 'noinit') say({ type: 'assistant', message: { content: [{ type: 'text', text: 'thinking' }] } });
else say({ type: 'system', subtype: 'init', session_id: 'r2', model: 'm', tools: s.tools, mcp_servers: s.servers.map((name) => ({ name, status: 'connected' })) });
const until = Date.now() + Number(process.env.AGENT_R2_WAIT_MS || 15000);
const seen = () => { try { return fs.readFileSync(ev, 'utf8').split('\\n').some((l) => l.includes('agent.tools.leak') && l.includes('"' + who + '"')); } catch { return false; } };
const go = () => {
  if (mode !== 'clean' && !seen() && Date.now() < until) return setTimeout(go, 50);
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'echo hi' } }] } });
  say({ type: 'result', subtype: 'success', is_error: false, result: 'ok', usage: { input_tokens: 1, output_tokens: 1 } });
  process.exit(0);
};
process.stdin.on('data', () => {});
process.stdin.on('error', () => {});
process.stdin.resume();
go();
`;
  if (WIN) {
    fs.mkdirSync(path.join(bin, 'node_modules', 'fake-claude'), { recursive: true });
    fs.writeFileSync(path.join(bin, 'node_modules', 'fake-claude', 'cli.js'), fake);
    fs.writeFileSync(path.join(bin, 'claude.cmd'), npmShim('fake-claude'));
  } else {
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'claude'), `#!/usr/bin/env node\n${fake}`);
    fs.chmodSync(path.join(bin, 'claude'), 0o755);
  }
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|STUDIO_|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|ENABLE_CLAUDEAI)/i.test(k)) clean[k] = '';
  const home = path.join(T, 'home');
  fs.mkdirSync(home, { recursive: true });
  const base = {
    ...clean, ...ident, HOME: home, USERPROFILE: home, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: '', STUDIO_WORKTREES: 'off', STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off',
    STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_POST_BROWSER_PLAY: 'off', STUDIO_QUOTA_PROBE: 'off',
    STUDIO_REACHABILITY: 'off', STUDIO_IDLE_EXIT_MIN: '0', STUDIO_HEARTBEAT_SEC: '1', STUDIO_UPGRADE_WATCH_MIN: 'off', STUDIO_DRIFT: 'off', STUDIO_LANE_INFER: 'off', STUDIO_VISUAL_GATE: 'off',
    STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '', STUDIO_TEST_MACHINE: 'none', STUDIO_TEST_FREEMEM_MB: '64000',
  };
  const envOf = (extra = {}) => {
    const e = { ...process.env, ...base, ...extra };
    const keys = Object.keys(e).filter((k) => k.toUpperCase() === 'PATH');
    const was = keys.map((k) => e[k]).find(Boolean) || '';
    for (const k of keys) delete e[k];
    e.PATH = `${bin}${path.delimiter}${was}`;
    for (const [k, v] of Object.entries(e)) if (v === undefined) delete e[k];
    return e;
  };
  const node = (args, extra = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: S, encoding: 'utf8', env: envOf(extra), timeout: 180000 });
  const addTask = (title) => { const r = node(['harness/task.mjs', 'add', title, '--role', 'builder']); return /\b(T-\d+)\b/.exec(out(r))?.[1] || ''; };
  const runs = [];
  /** One attached session of `agent` on a fresh task; returns what the stand-in saw, the session's log part and events. */
  const session = (agent, init, extra = {}) => {
    const task = addTask(`r2 check ${agent} ${runs.length}`);
    const logF = path.join(S, '.studio', 'agents', `${agent}.log`);
    const from = fs.existsSync(logF) ? fs.statSync(logF).size : 0;
    const evFrom = events().length;
    const r = node(['harness/agent.mjs', 'start', '--role', 'builder', '--agent', agent, '--tool', 'claude', '--model', 'claude-test', '--task', task, '--attach'], { AGENT_R2_INIT: init, ...extra });
    const seen = (() => { try { return fs.readFileSync(path.join(rec, `claude-${agent}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop(); } catch { return null; } })();
    const log = (() => { try { return fs.readFileSync(logF, 'utf8').slice(from); } catch { return ''; } })();
    const evs = events().slice(evFrom);
    const res = { task, r, seen, log, evs, leaks: evs.filter((e) => e.type === 'agent.tools.leak'), end: evs.filter((e) => e.type === 'agent.session.end').pop() || null };
    runs.push({ agent, init, status: r.status, out: out(r).slice(-400) });
    return res;
  };
  const afterInit = (log) => { const ls = log.split('\n'); const i = ls.findIndex((l) => /"subtype":"init"/.test(l)); return i < 0 ? ls : ls.slice(i + 1); };
  const toolCallAfterInit = (log) => afterInit(log).some((l) => /"type":"tool_use"/.test(l));
  const board = () => { try { return fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8'); } catch { return ''; } };
  const waitingOnBoard = (id) => board().split('\n').some((l) => l.includes(`**${id}**`) && /^- \[ \]/.test(l));
  const lockHeld = (id) => fs.existsSync(path.join(S, '.studio', 'locks')) && fs.readdirSync(path.join(S, '.studio', 'locks')).some((f) => f.includes(id));
  const argvOf = (envExtra) => {
    const r = node(['--input-type=module', '-e', `import { toolCommand } from ${u('harness/tool-adapters.mjs')}; import { allowedToolsList, deniedToolsList } from ${u('harness/allowlist.mjs')}; import { sessionLimits } from ${u('harness/session-cap.mjs')};
const c = toolCommand('claude', { model: 'claude-test', prompt: 'P', role: 'builder' });
const allowed = allowedToolsList({ role: 'builder' }); const denied = deniedToolsList({}); const ceiling = sessionLimits().ceilingTurns;
const today = ['claude', '-p', '--permission-mode', 'acceptEdits', '--allowedTools', ...allowed, ...(denied.length ? ['--disallowedTools', ...denied] : []), '--output-format', 'stream-json', '--verbose', ...(ceiling > 0 ? ['--max-turns', String(ceiling)] : []), '--model', 'claude-test'];
console.log(JSON.stringify({ argv: c.argv, today }));`], envExtra);
    try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { return { argv: [], today: [1], err: out(r).slice(-800) }; }
  };
  const envFor = (envExtra) => {
    const r = node(['--input-type=module', '-e', `import { agentEnv } from ${u('harness/agent-env.mjs')}; console.log(JSON.stringify(agentEnv({ tool: 'claude', role: 'builder', model: 'm', agent: 'a' })));`], envExtra);
    try { return JSON.parse(String(r.stdout).trim().split('\n').pop()); } catch { return { err: out(r).slice(-500) }; }
  };
  // 3.70 (b): every claude start ends with --settings <the role's file in the state folder> (session-load.mjs); the MCP
  // elements sit between today's argv and that pair, and nothing else is added.
  const loadPair = (a) => a.argv.slice(-2);
  const loadOk = (a) => loadPair(a)[0] === '--settings' && path.resolve(String(loadPair(a)[1])) === path.resolve(S, '.studio', 'settings', 'builder.json');
  const mcpTail = (a) => (loadOk(a) ? a.argv.slice(a.today.length, -2) : a.argv.slice(a.today.length));
  const sameHead = (a) => a.today.length > 5 && a.today.every((x, i) => a.argv[i] === x) && loadOk(a);
  const projectFile = path.join(S, '.mcp.json');

  // ===== (r2-off) off: argv and env exactly as today; a leaky init record gives no event and the session runs on =====
  {
    const a = argvOf({ STUDIO_AGENT_CLEAN: 'off' });
    const e = envFor({ STUDIO_AGENT_CLEAN: 'off' });
    const s = session('builder-r2off', 'leak', { AGENT_R2_WAIT_MS: '300', STUDIO_AGENT_CLEAN: 'off' });
    await guard('3.40 (r2-off) STUDIO_AGENT_CLEAN off: the claude argv equals today\'s element by element (no --strict-mcp-config, no --mcp-config), the session env has no ENABLE_CLAUDEAI_MCP_SERVERS, a session whose init lists personal MCP servers gets no agent.tools.leak event, runs its tool call and ends as before, and no empty MCP file is written', () => [
      sameHead(a) && a.argv.length === a.today.length + 2 && !('ENABLE_CLAUDEAI_MCP_SERVERS' in e) && s.seen && !s.seen.argv.some((x) => /mcp-config/.test(x)) && s.seen.mcpEnv === null
        && s.leaks.length === 0 && toolCallAfterInit(s.log) && s.end?.meta?.exitCause?.kind === 'exit' && !fs.existsSync(path.join(S, '.studio', 'mcp-empty.json')),
      JSON.stringify({ tail: mcpTail(a), env: e.ENABLE_CLAUDEAI_MCP_SERVERS, seen: s.seen?.mcpEnv, leaks: s.leaks.length, end: s.end?.meta?.exitCause, runs: runs.slice(-1) })]);
  }

  // ===== (r2-c1) on: argv and env carry the three things =====
  {
    const a = argvOf({ STUDIO_AGENT_CLEAN: 'on' });
    const e = envFor({ STUDIO_AGENT_CLEAN: 'on' });
    const t = mcpTail(a);
    await guard('3.40 (r2-c1) STUDIO_AGENT_CLEAN=on: the claude launch passes --strict-mcp-config and --mcp-config <the project\'s .mcp.json> and the session env sets ENABLE_CLAUDEAI_MCP_SERVERS=false (fails before: no such flags)', () => [
      loadOk(a) && t.length === 3 && t[0] === '--strict-mcp-config' && t[1] === '--mcp-config' && path.resolve(t[2]) === path.resolve(projectFile) && e.ENABLE_CLAUDEAI_MCP_SERVERS === 'false',
      JSON.stringify({ tail: t, env: e.ENABLE_CLAUDEAI_MCP_SERVERS ?? null, err: a.err })]);
  }

  // ===== (r2-i2) on and strict never widen: allowedTools, the deny list and the permission mode unchanged element by element =====
  {
    const on = argvOf({ STUDIO_AGENT_CLEAN: 'on' });
    const st = argvOf({ STUDIO_AGENT_CLEAN: 'strict' });
    const off = argvOf({ STUDIO_AGENT_CLEAN: 'off' });
    const okOf = (a) => sameHead(a) && JSON.stringify([...a.today, ...loadPair(a)]) === JSON.stringify(off.argv) && mcpTail(a).length === 3 && !mcpTail(a).some((x) => /^--(allowedTools|disallowedTools|permission-mode|dangerously)/.test(x));
    await guard('3.40 (r2-i2) adversarial: with on and with strict the argv up to the MCP flags is today\'s argv element by element (--permission-mode acceptEdits, every --allowedTools and --disallowedTools entry), and only the three MCP elements follow it (fails before: no MCP elements)', () => [
      okOf(on) && okOf(st), JSON.stringify({ on: mcpTail(on), strict: mcpTail(st) })]);
  }

  // ===== (r2-c2) on: a personal server's tools give one leak event naming them; a second session of that agent the same day none =====
  const L1 = session('builder-r2a', 'leak', { STUDIO_AGENT_CLEAN: 'on' });
  const L2 = session('builder-r2a', 'leak', { STUDIO_AGENT_CLEAN: 'on', AGENT_R2_WAIT_MS: '1500' });
  {
    const ev = L1.leaks[0];
    const servers = (ev?.meta?.servers || []).map((x) => `${x.name}:${x.tools}`).sort().join(',');
    await guard('3.40 (r2-c2) on: an init record with tools of servers outside the project\'s MCP file gives one agent.tools.leak (warn, to the overseer\'s side) naming personal-hub (3) and mail (2) and not the project\'s qmd and serena; the session goes on; a second session of the same agent the same day gives none (fails before: no event)', () => [
      L1.leaks.length === 1 && ev.status === 'warn' && ev.to === 'human' && servers === 'mail:2,personal-hub:3' && !/qmd|serena/.test(ev.msg) && toolCallAfterInit(L1.log) && L1.end?.meta?.exitCause?.kind === 'exit'
        && L2.leaks.length === 0 && events().filter((e) => e.type === 'agent.tools.leak' && e.agent === 'builder-r2a').length === 1,
      JSON.stringify({ l1: L1.leaks, l2: L2.leaks.length, end: L1.end?.meta?.exitCause, runs: runs.slice(-2) })]);
  }

  // ===== (r2-c3) strict: the session is ended at once, the task is not held, and no tool call follows the init record =====
  {
    const s = session('builder-r2s', 'leak', { STUDIO_AGENT_CLEAN: 'strict' });
    const lf = s.end?.meta?.launchFailure?.why || '';
    await guard('3.40 (r2-c3) strict: a leaky init ends the session at once (exit cause tools-leak, a launch failure naming the servers, so no task failure is counted), one leak event, its task back on the board unclaimed, and no tool call in its log after the init record (fails before: the session ran its tool call)', () => [
      s.leaks.length === 1 && s.leaks[0].meta?.ended === true && s.end?.meta?.exitCause?.kind === 'tools-leak' && /personal-hub/.test(lf) && !s.end?.meta?.outcome?.counts
        && waitingOnBoard(s.task) && !lockHeld(s.task) && !toolCallAfterInit(s.log) && /"subtype":"init"/.test(s.log),
      JSON.stringify({ leaks: s.leaks, end: s.end?.meta?.exitCause, lf, outcome: s.end?.meta?.outcome, tail: s.log.slice(-600) })]);
  }

  // ===== (r2-c4) a role's allowed extra server is not a leak =====
  {
    const s = session('builder-r2c', 'allow', { STUDIO_AGENT_CLEAN: 'on', STUDIO_BUILDER_MCP_ALLOW: 'docs-hub' });
    const names = (s.leaks[0]?.meta?.servers || []).map((x) => x.name).join(',');
    await guard('3.40 (r2-c4) STUDIO_BUILDER_MCP_ALLOW=docs-hub: the builder\'s docs-hub tools are not a leak; the mail tool in the same init is (one event naming mail only) (fails before: no event)', () => [
      s.leaks.length === 1 && names === 'mail', JSON.stringify({ leaks: s.leaks, runs: runs.slice(-1) })]);
  }

  // ===== (r2-i1) a name that starts like a project server is not one; a missing or unreadable init record in strict ends the session =====
  {
    const p = session('builder-r2p', 'prefix', { STUDIO_AGENT_CLEAN: 'on' });
    const names = (p.leaks[0]?.meta?.servers || []).map((x) => x.name).sort().join(',');
    const n = session('builder-r2n', 'noinit', { STUDIO_AGENT_CLEAN: 'strict' });
    const b = session('builder-r2b', 'badinit', { STUDIO_AGENT_CLEAN: 'strict' });
    const ended = (s) => s.end?.meta?.exitCause?.kind === 'tools-leak' && s.leaks.length === 1 && s.leaks[0].meta?.unproven === true && !s.log.includes('"type":"tool_use"');
    await guard('3.40 (r2-i1) adversarial: serena-personal and qmd__evil (names that start like the project\'s serena and qmd) are leaks, prefix match is no match; in strict a session whose first record is not an init record, or whose init record will not parse, is "not proven clean": ended at once with one leak event marked unproven, no tool call (fails before: no event, sessions ran)', () => [
      names === 'qmd__evil,serena-personal' && ended(n) && ended(b),
      JSON.stringify({ prefix: p.leaks, noinit: { end: n.end?.meta?.exitCause, leaks: n.leaks }, bad: { end: b.end?.meta?.exitCause, leaks: b.leaks }, runs: runs.slice(-3) })]);
  }
}
