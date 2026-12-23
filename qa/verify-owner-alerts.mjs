#!/usr/bin/env node
/**
 * qa/verify-owner-alerts.mjs — the owner's webhook gets each alert and notice once (harness/report-post.mjs reportPass, with the
 * facts of harness/studio-facts.mjs). A made-up studio and a stand-in fetch: nothing leaves the machine.
 *   node qa/verify-owner-alerts.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newAlerts, reportPass } from '../harness/report-post.mjs';
import { queueNotice } from '../harness/comm-notice.mjs';

const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'owner-alerts-')));
const TOKEN = `tok${'Wq8z'.repeat(10)}`;
const env = { STUDIO_REPORT_WEBHOOK: `http://127.0.0.1:9/hooks/42/${TOKEN}`, STUDIO_REPORT_NEXT_MIN: 'off', STUDIO_REPORT_FORMAT: 'json' };
const put = (rel, v) => { const f = path.join(root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(v)); };
const sent = [];
let status = 204;
const fetchImpl = async (url, init) => { sent.push(JSON.parse(init.body)); return { ok: status < 400, status, headers: { get: () => null } }; };
const facts = { events: [], needs: [], beta: { on: false }, delegated: false, machine: null, stuck: null, inProgress: [], engines: [], heldLines: [] };
const T = Date.now();
const pass = (min, over = {}) => reportPass({ root, env, now: T + min * 60000, inline: true, deps: { fetchImpl, sleep: async () => {}, facts: { ...facts, ...over } } });
let failed = 0;
const ok = (name, good, detail) => { if (!good) failed += 1; console.log(`${good ? 'PASS' : 'FAIL'} ${name}${good ? '' : `: ${JSON.stringify(detail).slice(0, 900)}`}`); };

try {
  await pass(0);
  ok('ALERT-QUIET: a studio with nothing wrong posts nothing', sent.length === 0, sent);

  put('.studio/STOP.json', { by: 'pat', reason: 'testing' });
  queueNotice({ key: 'n1', text: 'the train waits for free memory', root });
  await pass(1);
  const text = String(sent[0]?.text || '');
  ok('ALERT-ONCE-1: a stop file and a queued notice go out in one post', sent.length === 1 && /Stop file: the studio is stopped by pat: testing/.test(text) && /the train waits for free memory/.test(text), sent);
  await pass(2);
  await pass(300);
  ok('ALERT-ONCE-2: neither is posted again', sent.length === 1, sent);

  const asks = [{ kind: 'spend', line: 'the day is at 95% of its budget' }];
  await pass(301, { needs: asks });
  ok('ALERT-NEEDS-YOU: a decision only the owner can make says so', sent.length === 2 && /^- Needs you: Spend budget: the day is at 95%/m.test(String(sent[1]?.text)), sent[1]);

  const dead = [{ ts: new Date(T + 302 * 60000).toISOString(), type: 'task.train.died', msg: 'train t9: gone', meta: { train: 't9' } }];
  status = 500;
  const r = await pass(303, { events: dead });
  ok('ALERT-REFUSED: a webhook that refuses never throws and never shows its address', !JSON.stringify(r).includes(TOKEN), r);
  status = 204;

  const open = await newAlerts({ root, now: T + 304 * 60000, st: {}, deps: facts });
  ok('ALERT-LIST: `report -- post --what alerts` lists what is open now', /Stop file/.test(open.text), open);
  const files = fs.readdirSync(path.join(root, '.studio'), { recursive: true }).map((f) => path.join(root, '.studio', String(f))).filter((f) => fs.statSync(f).isFile());
  ok('ALERT-SECRET: no file of the studio holds the webhook', files.every((f) => !fs.readFileSync(f, 'utf8').includes(TOKEN)), files);
} finally { fs.rmSync(root, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 }); }
console.log(`OWNER-ALERTS verify summary: ${7 - failed}/7 PASS${failed ? `, ${failed} FAIL` : ''}`);
process.exit(failed ? 1 : 0);
