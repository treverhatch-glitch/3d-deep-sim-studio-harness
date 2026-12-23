/**
 * qa/selftest-370b.mjs — 3.70 (b): a crew session loads only what its role needs; the cost is logged. b1 a claude start carries --settings <file>: every known plugin id false (the user's settings file gives only the
 *    keys of enabledPlugins), personal skills off, the project's skills kept, never --disable-slash-commands; a role
 *    with one allowed plugin keeps exactly that one; b2 an init record with a plugin or personal skill not allowed gives
 *    one agent.plugins.leak, the id is known next start, two leaking starts add --setting-sources project,local
 *    (userSettings: true never, false from the start); b3 meta.loaded counts the init record beside meta.firstCall, the
 *    digest line and `agent cost` show them; b4 a system record before the init record is clean, no init record still
 *    warns; b5 the clock line is in the first message, after the cached prefix (same prefix hash at two times); b6
 *    effort by size (1 low, 5 high), the task's own wins, no size no flag; b7 aider's new empty files are removed, alone
 *    they are "no change", beside a real change the change is committed; b8-b10 a record shaped like a real one:
 *    ids from source, @builtin never off, skillsBy, account skills, one cannot_turn_off a day. No real tool or key.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { eventsOf, fileUrlOf, gEnvOf, gitEolLfUserOf, guardCap3000Of, npmShim, out, writeIn as write } from './kit.mjs';

export async function selftest370B({ dir, report, tmpRoot }) {
  const WIN = process.platform === 'win32';
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = gitEolLfUserOf(gEnvOf(ident));
  const guard = guardCap3000Of(report);
  const S = dir;
  const T = path.join(tmpRoot, `370b-${process.pid}`);
  const bin = path.join(T, 'bin');
  const rec = path.join(T, 'rec');
  const cfg = path.join(T, 'claude-home');
  fs.mkdirSync(rec, { recursive: true });
  for (const x of ['.studio', '.env', 'studio/beta.json', 'studio/task-holds.json', 'studio/budget.json', 'studio/mcp-roles.json']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
  write(S, '.gitignore', '/.studio/\n/.lanes/\n.env\nnode_modules\n');
  write(S, '.mcp.json', `${JSON.stringify({ mcpServers: { docs: { command: 'd' } } }, null, 2)}\n`);
  write(S, 'studio/overseer.json', `${JSON.stringify({ stage: 0, agent: 'watcher-o', setBy: null, setAt: null }, null, 2)}\n`);
  g(S, 'init', '-q', '-b', 'main'); g(S, 'add', '-A'); g(S, 'commit', '-qm', 'studio', '--no-verify');
  // The user's own Claude folder: two plugins on, other settings that must never be read out, one personal skill.
  write(cfg, 'settings.json', `${JSON.stringify({ enabledPlugins: { 'ux@mkt': true, 'pay@mkt': true }, theme: 'dark-never-copied', apiKeyHelper: '/never/read/helper' })}\n`);
  write(cfg, 'skills/my-notes/SKILL.md', '---\nname: my-notes\n---\nmine\n');
  const projectSkills = fs.readdirSync(path.join(S, '.claude', 'skills'));
  const evFile = path.join(S, '.studio', 'events-370b.jsonl');
  write(S, '.studio/events-370b.jsonl', '');
  const events = eventsOf(evFile);
  const u = fileUrlOf(S);
  const imp = async (rel) => import(`${JSON.parse(u(rel))}?t=${Date.now()}`);
  const ghostPath = path.join(cfg, 'plugins', 'cache', 'mkt', 'ghost', '1.0.0');
  const INIT = { type: 'system', subtype: 'init', session_id: 'b', model: 'm', tools: ['Bash', 'Read', 'mcp__docs__q'], mcp_servers: [{ name: 'docs', status: 'connected' }], skills: [projectSkills[0], 'my-notes'], slash_commands: [projectSkills[0], 'my-notes', 'review'], plugins: [{ name: 'ghost', path: ghostPath }] };

  // ---- the stand-in claude: a hook record, then the init record above; it records its argv and its --settings file ----
  const fake = `// The stand-in claude (qa/selftest-370b.mjs).
const fs = require('fs');
const path = require('path');
const who = process.env.STUDIO_LOCK_OWNER || 'nobody';
const a = process.argv.slice(2);
const i = a.indexOf('--settings');
let settings = null;
try { settings = i >= 0 ? JSON.parse(fs.readFileSync(a[i + 1], 'utf8')) : null; } catch { settings = 'unreadable'; }
fs.appendFileSync(path.join(${JSON.stringify(rec)}, 'claude-' + who + '.jsonl'), JSON.stringify({ argv: a, settings }) + '\\n');
const say = (o) => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'system', subtype: 'hook_started', hook_name: 'SessionStart' });
say(${JSON.stringify(INIT)});
say({ type: 'assistant', message: { id: 'x', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 100, cache_creation_input_tokens: 900, cache_read_input_tokens: 0, output_tokens: 1 } } });
say({ type: 'result', subtype: 'success', is_error: false, num_turns: 2, result: 'ok', usage: { input_tokens: 100, output_tokens: 1 } });
process.stdin.on('data', () => {}); process.stdin.on('error', () => {}); process.stdin.resume();
setTimeout(() => process.exit(0), 50);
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
    ...clean, ...ident, HOME: home, USERPROFILE: home, CLAUDE_CONFIG_DIR: cfg, AGENT_EVENTS_FILE: evFile, STUDIO_MAIN_ROOT: '', STUDIO_WORKTREES: 'off', STUDIO_REFILL_WAKE: 'off',
    STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_POST_BROWSER_PLAY: 'off',
    STUDIO_QUOTA_PROBE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_IDLE_EXIT_MIN: '0', STUDIO_HEARTBEAT_SEC: '1', STUDIO_UPGRADE_WATCH_MIN: 'off', STUDIO_DRIFT: 'off', STUDIO_LANE_INFER: 'off',
    STUDIO_VISUAL_GATE: 'off', STUDIO_REFRESH_RELAUNCH: '0', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'), CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', npm_lifecycle_event: '',
    STUDIO_TEST_MACHINE: 'none', STUDIO_TEST_FREEMEM_MB: '64000',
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
  const idOf = (r) => (/"id":\s*"(T-\d+)"/.exec(out(r)) || [])[1] || '';
  const addTask = (title, ...flags) => idOf(node(['harness/task.mjs', 'add', title, '--role', 'builder', ...flags]));
  const launch = (agent, id) => {
    const evFrom = events().length;
    const r = node(['harness/agent.mjs', 'start', '--role', 'builder', '--agent', agent, '--tool', 'claude', '--model', 'claude-sonnet-4-5', '--task', id, '--attach']);
    const seen = (() => { try { return fs.readFileSync(path.join(rec, `claude-${agent}.jsonl`), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop(); } catch { return null; } })();
    const evs = events().slice(evFrom);
    return { r: out(r).slice(-400), seen, evs, end: evs.filter((e) => e.type === 'agent.session.end').pop() || null };
  };
  // toolCommand in its own process (the module reads the state folder and the user's folder at call time).
  const argvOf = (role) => {
    const src = `import { toolCommand } from ${u('harness/tool-adapters.mjs')};
const a = toolCommand('claude', { model: 'm', prompt: 'p', role: ${JSON.stringify(role)} }).argv;
const i = a.indexOf('--settings');
let s = null; try { s = JSON.parse((await import('node:fs')).readFileSync(a[i + 1], 'utf8')); } catch {}
console.log(JSON.stringify({ argv: a, settings: s }));`;
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', src], { windowsHide: true, cwd: S, encoding: 'utf8', env: envOf(), timeout: 60000 });
    try { return JSON.parse(r.stdout.trim().split('\n').pop()); } catch { return { argv: [], settings: null, raw: out(r).slice(-600) }; }
  };
  const has = (argv, ...xs) => { const i = (argv || []).indexOf(xs[0]); return i >= 0 && xs.every((x, k) => argv[i + k] === x); };
  const leaksOf = (x) => x.evs.filter((e) => e.type === 'agent.plugins.leak');

  // ===== b1, b2, b3, b4 on three real launches of a builder =====
  const t1 = addTask('Load check one in lib', '--lane', 'lib');
  const t2 = addTask('Load check two in lib2', '--lane', 'lib2');
  const t3 = addTask('Load check three in lib3', '--lane', 'lib3');
  const L1 = launch('load-a', t1);
  const L2 = launch('load-b', t2);
  const L3 = launch('load-c', t3);

  await guard('3.70 (b1) a builder\'s claude start carries --settings <file>: the user\'s enabled plugins false (only the keys of enabledPlugins are read), the personal skill off, no project skill touched, no --disable-slash-commands; a role allowed one plugin keeps exactly that one (fails before: no --settings)', async () => {
    const s = L1.seen?.settings || {};
    write(S, 'studio/mcp-roles.json', `${JSON.stringify({ art: { mcp: ['docs'], plugins: ['pay@mkt'] }, builder: ['docs'] })}\n`);
    const art = argvOf('art');
    const file = L1.seen ? JSON.stringify(s) : '';
    const rows = {
      settings: L1.seen && has(L1.seen.argv, '--settings', L1.seen.argv[L1.seen.argv.indexOf('--settings') + 1]),
      plugins: s.enabledPlugins, skills: s.skillOverrides, slash: (L1.seen?.argv || []).includes('--disable-slash-commands'),
      projectTouched: projectSkills.filter((k) => s.skillOverrides && k in s.skillOverrides), leakedSettings: /never|dark/.test(file),
      art: art.settings?.enabledPlugins, artSkills: art.settings?.skillOverrides,
    };
    const ok = rows.settings && rows.plugins?.['ux@mkt'] === false && rows.plugins?.['pay@mkt'] === false && rows.skills?.['my-notes'] === 'off'
      && !rows.slash && !rows.projectTouched.length && !rows.leakedSettings
      && rows.art?.['ux@mkt'] === false && !('pay@mkt' in (rows.art || { 'pay@mkt': 1 })) && rows.artSkills?.['my-notes'] === 'off';
    return [ok, JSON.stringify({ rows, argv: L1.seen?.argv?.slice(-8), r: L1.r, art: art.raw })];
  });

  await guard('3.70 (b2) a plugin and a personal skill still in the init record: one agent.plugins.leak naming them, the plugin id is false at the next start; after two leaking starts the third carries --setting-sources project,local and one event says so; userSettings: true never adds it, false adds it from the start (fails before: no event, no flag)', async () => {
    write(S, 'studio/mcp-roles.json', `${JSON.stringify({ art: { plugins: ['pay@mkt'], userSettings: true }, qa: { userSettings: false }, builder: ['docs'] })}\n`);
    const stateFile = path.join(S, '.studio', 'session-load.json');
    const st = (() => { try { return JSON.parse(fs.readFileSync(stateFile, 'utf8')); } catch { return {}; } })();
    write(S, '.studio/session-load.json', `${JSON.stringify({ ...st, leaks: { ...(st.leaks || {}), art: 5 } })}\n`);
    const art = argvOf('art');
    const qa = argvOf('qa');
    const offEvs = events().filter((e) => e.type === 'agent.plugins.user_settings_off');
    const l1 = leaksOf(L1);
    const rows = {
      l1: l1.length, names: String(l1[0]?.msg || ''), l2: leaksOf(L2).length, ghostNext: L2.seen?.settings?.enabledPlugins?.['ghost@mkt'],
      src1: has(L1.seen?.argv, '--setting-sources', 'project,local'), src2: has(L2.seen?.argv, '--setting-sources', 'project,local'),
      src3: has(L3.seen?.argv, '--setting-sources', 'project,local'), off: offEvs.length, art: has(art.argv, '--setting-sources', 'project,local'),
      qa: has(qa.argv, '--setting-sources', 'project,local'),
    };
    const ok = rows.l1 === 1 && /ghost@mkt/.test(rows.names) && /my-notes/.test(rows.names) && rows.l2 === 1 && rows.ghostNext === false
      && !rows.src1 && !rows.src2 && rows.src3 && rows.off === 1 && !rows.art && rows.qa;
    return [ok, JSON.stringify({ rows, r3: L3.r })];
  });

  await guard('3.70 (b3) agent.session.end carries meta.loaded (tools, mcpTools, skills, plugins, slashCommands from the init record) beside meta.firstCall; the digest has one line per role (median first call today against 7 days, the loaded counts) and `agent cost --role builder` prints the same (fails before: no meta.loaded, no line, no command)', async () => {
    const m = L1.end?.meta || {};
    // The stand-in's init: one project skill, one personal skill (no prefix, a folder in the user's skills), no agents.
    const want = { tools: 3, mcpTools: 1, skills: 2, skillsBy: { project: 1, personal: 1, plugin: 0, account: 0, bundled: 0 }, plugins: 1, slashCommands: 3, agents: 0 };
    const sc = await imp('harness/session-cost.mjs');
    const now = Date.now();
    const at = (msAgo) => new Date(now - msAgo).toISOString();
    const end = (msAgo, total, loaded) => ({ type: 'agent.session.end', ts: at(msAgo), agent: 'x', meta: { role: 'builder', firstCall: { input: 0, cacheWrite: total, cacheRead: 0, total }, loaded } });
    const ev = [end(60000, 40000, want), end(120000, 42000, want), end(3 * 86400000, 90000, want), end(4 * 86400000, 94000, want), end(30 * 86400000, 1, want)];
    const lines = sc.costDigestLines(ev, now);
    let digest = '';
    try { digest = (await (await imp('harness/digest.mjs')).buildDigest({ now, root: S, events: ev })).text || ''; } catch (e) { digest = String(e?.message || e); }
    const cli = node(['harness/agent.mjs', 'cost', '--role', 'builder']);
    const text = out(cli);
    const ok = JSON.stringify(m.loaded) === JSON.stringify(want) && m.firstCall?.total === 1000
      && lines.length === 1 && /builder/.test(lines[0]) && /41000/.test(lines[0]) && /66000/.test(lines[0]) && /3 tools/.test(lines[0]) && /1 plugin/.test(lines[0])
      && digest.includes(lines[0]) && cli.status === 0 && /builder/.test(text) && /1000/.test(text) && /3 tools/.test(text) && /2 skills/.test(text);
    return [ok, JSON.stringify({ meta: { loaded: m.loaded, firstCall: m.firstCall }, lines, digest: digest.slice(-800), cli: text.slice(-600) })];
  });

  await guard('3.70 (b4) a system record of another subtype before the init record is clean (no agent.tools.leak on three launches, toolsVerdict gives no leaks); a log with no init record still warns at the end, and a stream of system records with no init in the first 20 is not proven (fails before: "its first record (system) came before any init record")', async () => {
    const ae = await imp('harness/agent-env.mjs');
    const hook = JSON.stringify({ type: 'system', subtype: 'hook_started' });
    const init = JSON.stringify({ type: 'system', subtype: 'init', tools: ['Bash', 'mcp__docs__q'], mcp_servers: [{ name: 'docs', status: 'connected' }] });
    const v = {
      hookFirst: ae.toolsVerdict(`${hook}\n${hook}\n${init}\n`, ['docs']),
      waiting: ae.toolsVerdict(`${hook}\n`, ['docs']),
      many: ae.toolsVerdict(`${Array(21).fill(hook).join('\n')}\n`, ['docs']),
      assistantFirst: ae.toolsVerdict(`${JSON.stringify({ type: 'assistant', message: {} })}\n${init}\n`, ['docs']),
    };
    const toolLeaks = [L1, L2, L3].flatMap((x) => x.evs.filter((e) => e.type === 'agent.tools.leak'));
    const ok = Array.isArray(v.hookFirst?.leaks) && v.hookFirst.leaks.length === 0 && v.waiting === null && Boolean(v.many?.unproven)
      && Boolean(v.assistantFirst?.unproven) && toolLeaks.length === 0;
    return [ok, JSON.stringify({ v, toolLeaks: toolLeaks.map((e) => e.msg) })];
  });

  // ===== b5 the clock line =====
  await guard('3.70 (b5) the first message says when the session started (UTC) after the cached prefix: two starts an hour apart have the same prefix hash and different clock lines (fails before: no clock line)', async () => {
    const ag = await imp('harness/agent.mjs');
    const pl = await imp('harness/prompt-layout.mjs');
    const at1 = Date.parse('2026-12-10T01:02:03Z');
    const at2 = at1 + 3600000;
    const one = (now) => pl.layoutPrompt(ag.sessionPromptParts({ role: 'builder', agent: 'clock-a', model: 'clock-model-x', task: 'T-1', tool: 'claude', now }));
    const [p1, p2] = [one(at1), one(at2)];
    const line = 'This session started at 2026-12-10T01:02:03.000Z (UTC); `date -u` shows the time now.';
    const ok = pl.prefixHash(p1) === pl.prefixHash(p2) && p1 !== p2 && p1.includes(line) && p1.indexOf(line) > p1.indexOf(pl.STABLE_MARKER)
      && p2.includes('2026-12-10T02:02:03.000Z') && pl.volatileLeaks(p1.slice(0, p1.indexOf(pl.STABLE_MARKER)), { agent: 'clock-a', model: 'clock-model-x', task: 'T-1' }).length === 0;
    return [ok, JSON.stringify({ h: [pl.prefixHash(p1), pl.prefixHash(p2)], tail: p1.slice(-300) })];
  });

  // ===== b6 effort by size =====
  await guard('3.70 (b6) a claude task with no effort of its own gets one from its size (1 low, 3 medium, 5 high; studio/task-tune.json can change the table), its own effort wins, no size gives no flag, another tool gets none; the agent.task_tune event says why (fails before: no effort without the task\'s own)', async () => {
    const tt = await imp('harness/task-tune.mjs');
    const added = (task, meta) => ({ type: 'task.added', task, meta });
    const evs = [added('T-1', { size: 1 }), added('T-3', { size: 3 }), added('T-5', { size: 5 }), added('T-6', { size: 5, effort: 'medium' }), added('T-7', {})];
    const said = [];
    const tune = (task, tool = 'claude', root = S) => tt.taskTune(task, { tool, model: 'm', emit: (e) => said.push(e), events: evs, holds: {}, root });
    const rows = { s1: tune('T-1').effort, s3: tune('T-3').effort, s5: tune('T-5').effort, own: tune('T-6').effort, none: tune('T-7').effort, codex: tune('T-5', 'codex').effort };
    const why = said.find((e) => e.task === 'T-5')?.msg || '';
    const n7 = said.filter((e) => e.task === 'T-7').length;
    const cfgRoot = path.join(T, 'tune-root');
    write(cfgRoot, 'studio/task-tune.json', `${JSON.stringify({ effortBySize: { 1: 'medium' } })}\n`);
    rows.table = tune('T-1', 'claude', cfgRoot).effort;
    rows.table5 = tune('T-5', 'claude', cfgRoot).effort;
    const ok = rows.s1 === 'low' && rows.s3 === 'medium' && rows.s5 === 'high' && rows.own === 'medium' && rows.none === null && rows.codex === null
      && /size 5/.test(why) && n7 === 0 && rows.table === 'medium' && rows.table5 === 'high';
    return [ok, JSON.stringify({ rows, why, said: said.map((e) => e.msg) })];
  });

  // ===== b7 the aider empty-file guard =====
  await guard('3.70 (b7) aider leaves two new empty files and nothing else: both removed, handed back "no change" naming them; with one real change beside them the empty ones are removed and only the change is committed (fails before: the empty files committed as the work)', async () => {
    const ap = await imp('harness/aider-protocol.mjs');
    const repo = (name) => { const r = path.join(T, name); fs.mkdirSync(r, { recursive: true }); g(r, 'init', '-q', '-b', 'main'); write(r, 'a.txt', 'a\n'); g(r, 'add', '-A'); g(r, 'commit', '-qm', 'base'); return r; };
    const genv = { ...process.env, ...ident };
    const run = (cmd, args, opts) => (cmd === process.execPath ? { status: 0, stdout: '', stderr: '' } : spawnSync(cmd, args, { ...opts, windowsHide: true, env: { ...(opts?.env || process.env), ...ident } }));
    const paused = [];
    const fin = (cwd) => ap.finishAiderTask({ agent: 'aid-1', task: 'T-9', title: 'x', tool: 'aider', cwd, env: genv, pause: (...a) => paused.push(a), run });
    const r1 = repo('aider-empty');
    write(r1, 'empty1.cs', ''); write(r1, 'sub/empty2.cs', '');
    const a = fin(r1);
    const r2 = repo('aider-real');
    write(r2, 'empty3.cs', ''); write(r2, 'a.txt', 'a\nb\n');
    const b = fin(r2);
    const shown = spawnSync('git', ['show', '--name-only', '--format=', 'HEAD'], { cwd: r2, encoding: 'utf8', windowsHide: true }).stdout.trim();
    const rows = {
      a: [a.result, a.cause, a.line], gone1: !fs.existsSync(path.join(r1, 'empty1.cs')) && !fs.existsSync(path.join(r1, 'sub', 'empty2.cs')),
      note: String(paused[0]?.[2] || ''), b: [b.result, b.committed], shown, gone3: !fs.existsSync(path.join(r2, 'empty3.cs')),
    };
    const ok = a.result === 'handed' && a.cause === 'no-change' && /empty1\.cs/.test(rows.note) && /empty2\.cs/.test(rows.note) && rows.gone1
      && b.result === 'done' && Boolean(b.committed) && shown === 'a.txt' && rows.gone3;
    return [ok, JSON.stringify(rows)];
  });

  // ===== b8, b9, b10: an init record shaped like a real one (hook records first, init 6th), made-up names =====
  const sl = await imp('harness/session-load.mjs');
  const work = path.join(T, 'work');
  write(work, '.claude/skills/proj-tool/SKILL.md', '---\nname: proj-tool\n---\n');
  const hooks = ['hook_started', 'hook_progress', 'hook_response', 'hook_started', 'hook_response'].map((st) => JSON.stringify({ type: 'system', subtype: st, hook_name: 'SessionStart' }));
  const pluginRow = (name, source, dirs) => ({ name, path: path.join(cfg, 'plugins', ...dirs), source, version: '1.0.0' });
  const builtins = [1, 2, 3, 4, 5].map((i) => pluginRow(`cc-plugin-part${i}`, `cc-plugin-part${i}@builtin`, ['builtin', `part${i}`]));
  const realLike = (plugins, skills) => [...hooks, JSON.stringify({
    type: 'system', subtype: 'init', cwd: work, session_id: 's', model: 'm', tools: ['Bash', 'Read', 'mcp__docs__q'], mcp_servers: [{ name: 'docs', status: 'connected', source: 'project' }],
    slash_commands: ['proj-tool', 'deep-think', 'helper:tidy'], agents: ['general-purpose', 'helper:runner'], skills, plugins,
  }), JSON.stringify({ type: 'assistant', message: { content: [], usage: { input_tokens: 1 } } })].join('\n') + '\n';
  const runVerify = (stateDir, role, log, said) => sl.verifyLoad({ log, role, agent: `${role}-x`, root: S, stateDir, env: { CLAUDE_CONFIG_DIR: cfg }, emit: (e) => said.push(e) });
  const argsFor = (stateDir, role) => sl.roleSettingsArgs({ root: S, stateDir, role, env: { CLAUDE_CONFIG_DIR: cfg } });
  const fileOf = (args) => { try { return JSON.parse(fs.readFileSync(args[args.indexOf('--settings') + 1], 'utf8')); } catch { return null; } };

  await guard('3.70 (b8) a plugin id comes from the init record\'s source (not its folder); @builtin plugins are the program\'s: never switched off, never a leak, and ten starts with only builtin plugins never add --setting-sources (fails before: builtin plugins leak and flip the role after two starts)', async () => {
    const st = path.join(T, 'state-b8');
    const said = [];
    const flips = [];
    for (let i = 0; i < 10; i++) {
      runVerify(st, 'builder', realLike(builtins, ['proj-tool', 'deep-think']), said);
      flips.push(argsFor(st, 'builder').includes('--setting-sources'));
    }
    const quiet = said.length;
    const odd = pluginRow('tidy-kit', 'tidy-kit@made-up-market', ['cache', 'other-folder', 'not-the-name', '9.9.9']);
    const v = runVerify(st, 'builder', realLike([...builtins, odd], ['proj-tool']), said);
    const doc = fileOf(argsFor(st, 'builder')) || {};
    const ids = Object.keys(doc.enabledPlugins || {});
    const ok = quiet === 0 && !flips.some(Boolean) && JSON.stringify(v.plugins) === '["tidy-kit@made-up-market"]' && doc.enabledPlugins?.['tidy-kit@made-up-market'] === false
      && !ids.some((k) => /@builtin$/.test(k)) && !ids.includes('not-the-name@other-folder') && sl.pluginIdOf(odd) === 'tidy-kit@made-up-market'
      && sl.pluginIdOf({ name: 'loose', path: path.join(cfg, 'plugins', 'cache', 'mk', 'loose', '1') }) === 'loose@mk';
    return [ok, JSON.stringify({ quiet, said: said.map((e) => e.msg), flips, v, ids })];
  });

  await guard('3.70 (b9) meta.loaded counts skills by kind (project: a folder under the record\'s working directory; plugin: a plugin prefix; account: anthropic-skills:; personal: a folder in the user\'s skills; bundled: the rest) and the agents; the cost line shows them; an account skill not allowed is a leak and gets skillOverrides "off" by its full name (fails before: no skillsBy, no agents, account skills kept)', async () => {
    const st = path.join(T, 'state-b9');
    const said = [];
    const skills = ['proj-tool', 'deep-think', 'verify-ish', 'helper:tidy', 'anthropic-skills:summarize', 'anthropic-skills:sheets', 'my-notes'];
    const log = realLike([...builtins, pluginRow('helper', 'helper@made-up-market', ['cache', 'made-up-market', 'helper', '1.0.0'])], skills);
    const counts = sl.loadedCounts(log, { root: S, env: { CLAUDE_CONFIG_DIR: cfg } });
    const v = runVerify(st, 'builder', log, said);
    const doc = fileOf(argsFor(st, 'builder')) || {};
    const cost = await imp('harness/session-cost.mjs');
    const text = cost.loadedText(counts);
    const want = { project: 1, personal: 1, plugin: 1, account: 2, bundled: 2 };
    const ok = JSON.stringify(counts?.skillsBy) === JSON.stringify(want) && counts?.agents === 2 && counts?.skills === 7 && counts?.plugins === 6
      && v.skills.includes('anthropic-skills:summarize') && v.skills.includes('anthropic-skills:sheets') && v.skills.includes('my-notes') && !v.skills.includes('deep-think')
      && doc.skillOverrides?.['anthropic-skills:summarize'] === 'off' && doc.skillOverrides?.['anthropic-skills:sheets'] === 'off' && !('proj-tool' in (doc.skillOverrides || {}))
      && !('deep-think' in (doc.skillOverrides || {})) && /2 account/.test(text) && /2 bundled/.test(text) && /2 agents/.test(text);
    return [ok, JSON.stringify({ counts, v, overrides: doc.skillOverrides, text })];
  });

  await guard('3.70 (b10) with the --setting-sources fallback on and a leak that stays, five starts in a day give exactly one agent.plugins.cannot_turn_off (counts by kind) and no agent.plugins.leak (fails before: an event per start)', async () => {
    const st = path.join(T, 'state-b10');
    write(st, 'session-load.json', `${JSON.stringify({ leaks: { builder: 2 } })}\n`);
    const said = [];
    const on = argsFor(st, 'builder').includes('--setting-sources');
    const log = realLike([...builtins, pluginRow('stuck', 'stuck@made-up-market', ['cache', 'made-up-market', 'stuck', '1'])], ['proj-tool', 'anthropic-skills:summarize']);
    for (let i = 0; i < 5; i++) runVerify(st, 'builder', log, said);
    const cant = said.filter((e) => e.type === 'agent.plugins.cannot_turn_off');
    const leaks = said.filter((e) => e.type === 'agent.plugins.leak');
    const ok = on && cant.length === 1 && leaks.length === 0 && cant[0].meta?.counts?.plugins === 1 && cant[0].meta?.counts?.account === 1 && /1 plugin/.test(cant[0].msg);
    return [ok, JSON.stringify({ on, said: said.map((e) => [e.type, e.msg, e.meta]) })];
  });
}
