/**
 * qa/selftest-350d.mjs — 3.50 (d): the status line comes from the session log, not from the agent.
 * d1 the newest tool call of a log becomes one plain line (edit, read, run, search; text when no call; no token in it);
 * d2 the status view shows the line from the log when there is no fresh `now`, and the agent's own text when there is one;
 * d3 the launch prompt no longer asks the agent to say what it does; d4 `npm run agent -- now "x"` still records x.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of } from './kit.mjs';

const TOKEN = `ghp_${'a1B2c3D4e5F6g7H8i9J0'.repeat(2)}`;
const call = (name, input) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
const said = (text) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] } });

export async function selftest350D({ dir, report }) {
  const guard = guardCap3000Of(report);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const { doingFromLog, nowOf } = await imp('harness/agent-doing.mjs');

  await guard('3.50 (d1) the newest tool call of a log is one plain line; text only gives the text; a token never shows', async () => {
    const pre = said('earlier words');
    const edit = doingFromLog([pre, call('Read', { file_path: 'a.mjs' }), call('Edit', { file_path: 'src/b.mjs', old_string: 'x' })].join('\n'));
    const read = doingFromLog(call('Read', { file_path: 'src/c.mjs' }));
    const bash = doingFromLog(call('Bash', { command: `npm run verify -- --all-the-things and a very long tail ${'x'.repeat(80)}` }));
    const grep = doingFromLog(call('Grep', { pattern: 'foo.*bar' }));
    const text = doingFromLog(`${call('Edit', { file_path: 'old.mjs' })}\n${said(`Now I will think about the plan. ${'w'.repeat(120)}`)}\n{"type":"system"}`);
    const secret = doingFromLog(call('Bash', { command: `curl -H "Authorization: ${TOKEN}" https://example.test` }));
    const secretText = doingFromLog(said(`my key is ${TOKEN}`));
    const cut = doingFromLog(`{"broken json\n${call('Edit', { file_path: 'ok.mjs' })}\n{"type":"assis`);
    const ok = edit === 'editing src/b.mjs' && read === 'reading src/c.mjs' && bash.startsWith('running npm run verify') && bash.length === 'running '.length + 60
      && grep === 'searching for foo.*bar' && text === `Now I will think about the plan. ${'w'.repeat(120)}`.slice(0, 80) && !secret.includes(TOKEN) && secret.startsWith('running curl')
      && !secretText.includes(TOKEN) && cut === 'editing ok.mjs' && doingFromLog('') === '';
    return [ok, JSON.stringify({ edit, read, bash, grep, text, secret, secretText, cut })];
  });

  const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore', windowsHide: true });
  const record = (name, extra) => {
    const log = path.join('.studio', 'agents', `${name}.log`);
    fs.mkdirSync(path.join(dir, '.studio', 'agents'), { recursive: true });
    fs.writeFileSync(path.join(dir, log), `${call('Edit', { file_path: 'lib/from-log.mjs' })}\n`);
    const rec = { agent: name, role: 'builder', tool: 'claude', model: 'm', status: 'running', pid: holder.pid, supervisor: holder.pid, startedAt: new Date().toISOString(), lastBeat: new Date().toISOString(), log, ...extra };
    fs.writeFileSync(path.join(dir, '.studio', 'agents', `${name}.json`), JSON.stringify(rec));
    return rec;
  };
  const agentCli = (...args) => spawnSync(process.execPath, ['harness/agent.mjs', ...args], { cwd: dir, encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...process.env, STUDIO_LOCK_OWNER: 'd-fresh', STUDIO_MAIN_ROOT: '' } });
  try {
    await guard('3.50 (d2) the status view shows the line from the log when there is no fresh `now`, and the agent\'s own text when there is one', async () => {
      const old = new Date(Date.now() - 30 * 60000).toISOString();
      record('d-stale', { now: 'old words', nowAt: old });
      record('d-fresh', { now: 'my own words', nowAt: new Date().toISOString() });
      record('d-none', {});
      const out = agentCli('list').stdout;
      const row = (n) => out.split('\n').find((l) => l.includes(n)) || '';
      const ok = row('d-stale').includes('editing lib/from-log.mjs (from the log)') && !row('d-stale').includes('old words')
        && row('d-fresh').includes('my own words') && !row('d-fresh').includes('from-log')
        && row('d-none').includes('editing lib/from-log.mjs (from the log)')
        && nowOf({ now: 'kept', nowAt: old }) === 'kept' && nowOf({ now: 'x', nowAt: old, log: 'missing.log' }) === 'x' && nowOf({}) === '';
      return [ok, out.slice(0, 1200)];
    });

    await guard('3.50 (d3) the launch prompt no longer asks the agent to say what it is doing', async () => {
      const { sessionPromptParts } = await imp('harness/agent.mjs');
      const p = sessionPromptParts({ role: 'builder', agent: 'b-1', model: 'm', tool: 'claude' });
      const all = `${p.stable}\n${p.volatile}`;
      return [!/agent -- now/.test(all) && !/Every few minutes/.test(all) && all.length > 500, `${all.length} chars`];
    });

    await guard('3.50 (d4) `npm run agent -- now "x"` still records x', async () => {
      record('d-fresh', { now: 'before' });
      const r = agentCli('now', 'x marks it');
      const rec = JSON.parse(fs.readFileSync(path.join(dir, '.studio', 'agents', 'd-fresh.json'), 'utf8'));
      return [r.status === 0 && rec.now === 'x marks it' && Boolean(rec.nowAt), `${r.status} ${r.stderr.slice(0, 200)} ${rec.now}`];
    });
  } finally {
    holder.kill();
  }
}
