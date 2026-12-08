/**
 * harness/upgrade-firstday.mjs — `npm run upgrade -- firstday [--quick] [--json]`: the first-day check after an upgrade.
 * Run it on the real machine right after the update (a person or the overseer). Read-only: it writes scratch files in the
 * OS temp folder only. One row each: supervisor (running, on the new code), hang watch (a stand-in process tree is ended
 * through run-limited.mjs, the wrapper the hang watch uses), queue compile (the command of each engine exists; without
 * --quick it also starts, within engines.<x>.quickCheckTimeoutMin), removable work copies (a dry run), settings whose default
 * changed in this version (CHANGED_DEFAULTS below: the maintainer adds a row per release). Exit 0 on pass/info, 1 otherwise.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkItem as item, sleep } from './helpers.mjs';
import { readJson } from './fsafe.mjs';
import { codeStamp, sameCode, stampWords } from './code-stamp.mjs';
import { pidAlive } from './proc-identity.mjs';
import { runLimitedSync } from './run-limited.mjs';

const TREE = "const { spawn } = require('child_process'); const fs = require('fs');\nconst c = spawn(process.execPath, ['-e', \"require('fs').writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000)\", process.argv[2]], { stdio: 'ignore' });\nc.on('exit', () => process.exit()); setTimeout(() => {}, 60000);\n";

/** Per release: the settings whose default changed, each { since, name, read(root, cfgs) -> text }. */
export const CHANGED_DEFAULTS = [
  { since: '3.1', name: 'engines.<x>.queueCompile', read: async (root, cfgs) => { const q = await import('./queue-compile.mjs'); return Object.entries(cfgs).map(([e, c]) => `${e} ${q.queueCompileOn(c) ? 'on' : 'off'}`).join(', ') || 'no engine'; } },
  { since: '3.1', name: 'engines.<x>.hang', read: async (root, cfgs) => { const h = await import('./hang.mjs'); return Object.keys(cfgs).map((e) => `${e} ${h.hangCfg(root, e).min || 'off'} min`).join(', ') || 'no engine'; } },
  { since: '3.1', name: 'machine.kinds diskGb (measured)', read: async (root) => { const k = (await import('./heavy-kinds.mjs')).studioKinds(root); return Object.entries(k).map(([n, c]) => `${n} ${c.diskGb ?? 'measured'}`).join(', ') || 'no kind set: measured'; } },
  { since: '3.2', name: 'engines.<x>.targetRed (the target is checked before lanes are blamed)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.targetRed === 'past' ? 'past' : 'stop'}`).join(', ') || 'no engine' },
  { since: '3.2', name: 'engines.<x>.timeoutRetry', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.timeoutRetry === false ? 'off' : 'on'}`).join(', ') || 'no engine' },
  { since: '3.2', name: 'engines.<x>.cancelGapMin (auto-start waits after a cancel)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.cancelGapMin ?? 2} min`).join(', ') || 'no engine' },
  { since: '3.2', name: 'STUDIO_STALE_DEP_HOURS (the stale-dependency alarm)', read: () => `${process.env.STUDIO_STALE_DEP_HOURS || 12} h` },
  { since: '3.3', name: 'engines.<x>.ownTestsRed (a red on a lane\'s own tests holds that lane; no retry, no hunt)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.ownTestsRed === 'hunt' ? 'hunt' : 'hold'}`).join(', ') || 'no engine' },
  { since: '3.3', name: 'engines.<x>.fullLandWhen (the daily full run never goes ahead of waiting lanes outside a named window)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.fullLandWhen || 'idle'}`).join(', ') || 'no engine' },
  { since: '3.3', name: 'rules.inputsWritten (an input file the land run itself rewrites is left out)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.rules?.inputsWritten === 'keep' ? 'keep' : 'ignore'}`).join(', ') || 'no engine' },
  { since: '3.3.1', name: 'engines.<x>.retryMaxFailures (no whole-batch retry when more tests failed than this and they cannot be run by name)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${Number(c?.retryMaxFailures) >= 0 && c?.retryMaxFailures !== undefined ? Number(c.retryMaxFailures) : 5}`).join(', ') || 'no engine' },
  { since: '3.4', name: 'STUDIO_SILENT_GREEN (a check that ran nothing fails its gate; "warn" is the old default)', read: () => process.env.STUDIO_SILENT_GREEN || 'fail' },
  { since: '3.4', name: 'STUDIO_DISK_PASS (the disk pass judges and removes nothing until it is "on")', read: async () => (await import('./lane-disk.mjs')).diskPassMode() },
  { since: '3.4', name: 'beta mode (with an owner key, only a valid owner signature turns it on)', read: async (root) => { const b = (await import('./beta-mode.mjs')).readBeta({ root }); return b.on ? `on${b.signed ? ', signed' : ''}` : 'off'; } },
  { since: '3.4', name: 'STUDIO_TRAIN_SHADOW (the queue core answers beside both trains and decides nothing)', read: () => (process.env.STUDIO_TRAIN_SHADOW === 'off' ? 'off' : 'on') },
  { since: '3.4', name: 'engines.<x>.weakening.mode (weakened tests in the engine repo: reported, nothing held)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.weakening?.mode || 'report'}`).join(', ') || 'no engine' },
  { since: '3.4', name: 'engines.<x>.play.watch (a land run ends a hung test itself; nothing until it is set)', read: (root, cfgs) => Object.entries(cfgs).map(([e, c]) => `${e} ${c?.play?.watch ? 'set' : 'not set'}`).join(', ') || 'no engine' },
];

const gone = async (pid, ms = 10000) => {
  for (const until = Date.now() + ms; Date.now() < until;) { if (!pidAlive(pid, null, { eperm: false })) return true; await sleep(100); }
  return !pidAlive(pid, null, { eperm: false });
};

/** The rows. opts: { root, quick, tmp }. */
export async function firstDay({ root, quick = false, tmp = os.tmpdir() } = {}) {
  const rows = [];
  const add = (...a) => rows.push(item(...a));
  const stamp = codeStamp({ root });
  const sup = readJson(path.join(root, '.studio', 'supervisor.json'), null);
  if (!sup?.pid || sup.status !== 'running' || !pidAlive(sup.pid, sup.identity, { eperm: false })) add('supervisor', 'FAIL', 'no supervisor is running', 'npm run studio:start');
  else if (sameCode(sup.code, stamp) === false || !sup.code) add('supervisor', 'FAIL', `pid ${sup.pid} runs ${stampWords(sup.code)}, installed ${stampWords(stamp)}`, 'npm run studio:stop, then npm run studio:start');
  else add('supervisor', 'PASS', `pid ${sup.pid} runs ${stampWords(sup.code)}`);

  const dir = fs.mkdtempSync(path.join(tmp, 'studio-firstday-'));
  try {
    const script = path.join(dir, 'tree.js'); const pidFile = path.join(dir, 'grandchild.pid');
    fs.writeFileSync(script, TREE);
    const r = runLimitedSync(`"${process.execPath}" "${script}" "${pidFile}"`, { timeoutMs: 4000, stdio: 'ignore' });
    const pid = fs.existsSync(pidFile) ? Number(fs.readFileSync(pidFile, 'utf8')) : 0;
    if (!pid) add('hang-watch', 'FAIL', 'the stand-in process tree did not start in 4 s (machine busy?)', 'run it again');
    else if (r.error?.code !== 'ETIMEDOUT') add('hang-watch', 'FAIL', 'the wrapper did not end the stand-in tree by its time limit');
    else if (await gone(pid)) add('hang-watch', 'PASS', `a stand-in tree (grandchild pid ${pid}) was ended on ${process.platform}`);
    else add('hang-watch', 'FAIL', `grandchild pid ${pid} still runs after the wrapper ended its tree on ${process.platform}`, 'end it by hand; tell the maintainer: the hang watch cannot end a tree here');
  } finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* scratch in temp */ } }

  const { enginesConfig, engineRepo } = await import('./engine-tracks.mjs');
  const cfgs = Object.fromEntries(Object.entries(enginesConfig(root)).filter(([, c]) => c && typeof c === 'object'));
  const { compileSearchOf } = await import('./engine-compile.mjs');
  let any = false;
  for (const [e, c] of Object.entries(cfgs)) {
    const cc = compileSearchOf(c);
    if (!cc) continue;
    any = true;
    const first = (cc.command.match(/^\s*(?:"([^"]+)"|(\S+))/) || []).slice(1).find(Boolean) || '';
    const exts = process.platform === 'win32' ? ['', ...(process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';')] : [''];
    const where = /[\\/]/.test(first) ? [path.resolve(root, first)] : (process.env.PATH || '').split(path.delimiter).map((d) => path.join(d, first));
    const found = where.some((p) => exts.some((x) => fs.existsSync(p + x)));
    if (!found) { add(`compile-${e}`, 'FAIL', `${cc.source} command "${first}" is not on PATH or not there`, `engines.${e}.${cc.source}`); continue; }
    if (quick) { add(`compile-${e}`, 'INFO', `"${first}" exists; not started (--quick)`); continue; }
    const t = runLimitedSync(cc.command, { timeoutMs: cc.timeoutMin * 60000, cwd: engineRepo(e, { root }) || root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    if (t.error?.code === 'ETIMEDOUT') add(`compile-${e}`, 'FAIL', `the ${cc.source} command did not end within ${cc.timeoutMin} min (engines.${e}.quickCheckTimeoutMin)`);
    else if (t.error) add(`compile-${e}`, 'FAIL', `the ${cc.source} command could not run: ${t.error.code || t.error.message}`);
    else add(`compile-${e}`, t.status === 0 ? 'PASS' : 'INFO', t.status === 0 ? `the ${cc.source} command ran green` : `the ${cc.source} command started and exited ${t.status} (a red on the target is judged elsewhere)`);
  }
  if (!any) add('compile', 'INFO', 'no engine has a queue compile command');

  try {
    const j = await import('./janitor.mjs');
    const plan = j.janitorPlan({ root });
    const paused = await j.pausedFreeable({ root });
    add('copies', 'INFO', `a dry run: ${plan.items.length} removable item(s), ${j.human(plan.bytes)}; ${paused.n} paused work copy(ies), ${j.human(paused.bytes)}${paused.atLeast ? '+' : ''}. Nothing removed (npm run janitor -- --yes does)`);
  } catch (e) { add('copies', 'INFO', `could not be counted: ${e.message}`); }

  for (const d of CHANGED_DEFAULTS) {
    let v; try { v = await d.read(root, cfgs); } catch (e) { v = `unreadable (${e.message})`; }
    add(`default-${d.since}`, 'INFO', `${d.name}: ${v}`);
  }
  return rows;
}

/** Print the rows; the exit code is 1 when one is not PASS or INFO. */
export function printRows(rows, json = false) {
  if (json) console.log(JSON.stringify(rows, null, 2));
  else for (const r of rows) (r.status === 'FAIL' ? console.error : console.log)(`[firstday] ${r.status} ${r.id}: ${r.detail}${r.fix ? `\n           Fix: ${r.fix}` : ''}`);
  const ok = rows.every((r) => r.status === 'PASS' || r.status === 'INFO');
  process.exitCode = ok ? 0 : 1;
  return ok;
}
