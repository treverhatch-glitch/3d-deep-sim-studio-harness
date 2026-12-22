#!/usr/bin/env node
/**
 * qa/verify-session-tools.mjs — what a crew session of the `claude` program loads (harness/session-tools.mjs). The launch
 * arguments are checked with a stand-in for `claude --help`. When the real program is installed, it is also started against a
 * local server that stands in for the model service, and the request it sends is measured: no model is called, no key is used.
 */
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { cleanEnv, onPath } from '../harness/helpers.mjs';
import { roleSettingsArgs } from '../harness/session-load.mjs';
import { BUNDLED_SKILLS, knowsTools, leanArgs, toolsOf } from '../harness/session-tools.mjs';

const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'session-tools-')));
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => { total += 1; if (good) passed += 1; console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 700)}`); };
const HELP = 'Options:\n  --tools <tools...>   Built-in tools to make available\n';
const says = (stdout, status = 0) => () => { says.asked = (says.asked || 0) + 1; return { status, stdout }; };
const dir = (n) => path.join(T, n);

function args() {
  const lean = leanArgs({ role: 'builder', root: dir('a'), stateDir: dir('s1'), ask: says(HELP) });
  ok('a builder gets the core tools and no web, agents or planners', lean[0] === '--tools' && /Bash,.*Edit/.test(lean[1]) && !/Web|Agent|Workflow/.test(lean[1]), lean);
  ok('a role that looks things up has the web too', toolsOf('rnd', dir('a')).includes('WebSearch') && !toolsOf('engine-porter', dir('a')).includes('WebSearch'));
  ok('a program without the flag is started as before', leanArgs({ role: 'builder', stateDir: dir('s2'), ask: says('Options:\n  --model <m>\n') }).length === 0
    && leanArgs({ role: 'builder', stateDir: dir('s3'), ask: says('', null) }).length === 0);
  says.asked = 0;
  const now = Date.now();
  const twice = [now, now + 1000, now + 90000000].map((at) => knowsTools({ stateDir: dir('s4'), now: at, ask: says(HELP) }));
  ok('the program is asked once a day', twice.every(Boolean) && says.asked === 2, says.asked);
  fs.mkdirSync(path.join(dir('b'), 'studio'), { recursive: true });
  fs.mkdirSync(path.join(dir('b'), '.claude', 'skills', 'verify'), { recursive: true });
  fs.writeFileSync(path.join(dir('b'), 'studio', 'mcp-roles.json'), JSON.stringify({ builder: { tools: ['Agent', '--bad flag'], skills: ['code-review'] } }));
  ok('the studio\'s file gives a role more, and only names of tools', toolsOf('builder', dir('b')).includes('Agent') && !toolsOf('builder', dir('b')).join().includes('--'));
  const file = roleSettingsArgs({ root: dir('b'), stateDir: dir('s5'), role: 'builder', bundled: BUNDLED_SKILLS, env: { CLAUDE_CONFIG_DIR: dir('home') } })[1];
  const off = JSON.parse(fs.readFileSync(file, 'utf8')).skillOverrides;
  ok('the program\'s own skills are off, but for the project\'s of that name and what the file allows', off.dataviz === 'off' && !('verify' in off) && !('code-review' in off), off);
}

/** Starts the real program once against the stand-in service; the characters of the request it sent: { tools, all, names }. */
async function sent(label, argv) {
  let body = null;
  const server = http.createServer((q, r) => {
    let b = '';
    q.on('data', (c) => { b += c; });
    q.on('end', () => {
      if (q.url.includes('/messages') && !q.url.includes('count_tokens')) body ||= b;
      r.writeHead(400, { 'content-type': 'application/json' });
      r.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'stand-in' } }));
    });
  });
  await new Promise((done) => { server.listen(0, '127.0.0.1', done); });
  const home = dir(`home-${label}`);
  fs.mkdirSync(home, { recursive: true });
  const base = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(ANTHROPIC|CLAUDE|STUDIO_|AWS_|GOOGLE_)/.test(k)));
  const child = spawn('claude', ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'claude-sonnet-5-6', ...argv], { cwd: home, windowsHide: true,
    stdio: ['pipe', 'ignore', 'ignore'], timeout: 90000, env: { ...base, HOME: home, USERPROFILE: home, ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`,
      ANTHROPIC_API_KEY: 'not-a-key', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' } });
  child.stdin.end('hello');
  await new Promise((done) => { child.on('close', done); child.on('error', done); });
  server.close();
  if (!body) return null;
  const j = JSON.parse(body);
  return { names: (j.tools || []).map((t) => t.name), all: JSON.stringify([j.system, j.tools, j.messages]).length };
}

async function measured() {
  if (process.platform === 'win32' || !onPath('claude')) { console.log('SKIP the real program is not installed here: its request was not measured'); return; }
  const settings = roleSettingsArgs({ root: dir('a'), stateDir: dir('s6'), role: 'builder', bundled: BUNDLED_SKILLS, env: { CLAUDE_CONFIG_DIR: dir('home') } });
  const plain = await sent('plain', []);
  const lean = await sent('lean', [...leanArgs({ role: 'builder', root: dir('a'), stateDir: dir('s7') }), ...settings]);
  if (!plain || !lean) { ok('the real program sent its request to the stand-in service', false, { plain, lean }); return; }
  ok(`the real program sends ${lean.all} characters instead of ${plain.all} with each step`, lean.all < plain.all * 0.7 && lean.names.includes('Edit') && !lean.names.includes('Agent'), { plain, lean });
}

try { args(); await measured(); } catch (e) { ok('the suite ran to its end', false, e.stack); } finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); }
console.log(`SESSION-TOOLS verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
