#!/usr/bin/env node
/**
 * harness/holdout.mjs — held-out checks the builders cannot read, run at the merge train only (docs/HOLDOUT.md).
 * A case is a command whose expected result no builder has seen: JSON files in STUDIO_HOLDOUT_DIR (default
 * <main checkout>-holdout, outside every checkout; harness/holdout-dir.mjs). The path guard hook denies builder reads.
 *   node harness/holdout.mjs run     the `holdout` gate; runs only at the train (STUDIO_GATE_PRIORITY=landing);
 *      elsewhere it prints "NOT RUN" and passes. No cases: "NOT RUN", exit 0, recorded as not run; a case
 *      with no expectation fails. A failing case prints its id and note only.
 *   node harness/holdout.mjs list    ids and notes only
 *   node harness/holdout.mjs add <id> --command "…" [--expect-exit N] [--expect-stdout-of-current] [--contains "…"]…
 *                                [--cwd rel] [--note "…"]     for the owner or Producer
 * A case: { id, command, cwd?: "relative to the studio root", expect: { exit?, stdoutSha256?, contains?: [] }, note }; stdout CRLF -> LF.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { holdoutDir, mainRootOf, isBuilderSession } from './holdout-dir.mjs';
import { sha256Hex } from './helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sha = (s) => sha256Hex(String(s).replace(/\r\n/g, '\n'));
export const atTrain = (env = process.env) => String(env.STUDIO_GATE_PRIORITY || '') === 'landing';

/** sim: also the cases that play a game's own sim (harness/holdout-land.mjs), which only the land can run. */
export function loadCases(dir, { sim = false } = {}) {
  let names = [];
  try {
    names = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort();
  } catch {
    return [];
  }
  const out = [];
  for (const f of names) {
    try {
      const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
      if (c && (c.command || (sim && c.sim))) out.push({ ...c, id: c.id || f.replace(/\.json$/, '') });
    } catch {
      out.push({ id: f.replace(/\.json$/, ''), note: 'case file is not valid JSON', broken: true });
    }
  }
  return out;
}

/** Run one case in `root`. Returns { ok } only: never the command, the output or the expected values. */
export function runCase(c, root, env = process.env) {
  if (c.broken) return { ok: false };
  const cwd = path.resolve(root, c.cwd || '.');
  if (path.relative(root, cwd).startsWith('..') || path.isAbsolute(path.relative(root, cwd))) return { ok: false };
  const r = spawnSync(c.command, {
    cwd,
    shell: true,
    encoding: 'utf8',
    windowsHide: true,
    env,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 300000,
  });
  const e = c.expect || {};
  if (e.exit == null && e.stdoutSha256 == null && !(e.contains || []).length) return { ok: false }; // no expectation: a broken case
  const stdout = String(r.stdout || '').replace(/\r\n/g, '\n');
  const ok =
    r.error == null &&
    (e.exit == null ? true : r.status === e.exit) &&
    (e.stdoutSha256 == null || sha(stdout) === e.stdoutSha256) &&
    (e.contains || []).every((s) => stdout.includes(s));
  return { ok };
}

function parseArgs(a) {
  const o = { _: [], contains: [] };
  for (let i = 0; i < a.length; i++) {
    const k = a[i];
    if (k === '--command') o.command = a[++i];
    else if (k === '--expect-exit') o.exit = Number(a[++i]);
    else if (k === '--expect-stdout-of-current') o.current = true;
    else if (k === '--contains') o.contains.push(a[++i]);
    else if (k === '--cwd') o.cwd = a[++i];
    else if (k === '--note') o.note = a[++i];
    else o._.push(k);
  }
  return o;
}

function main(argv, env = process.env) {
  const [cmd, ...rest] = argv;
  const dir = holdoutDir(ROOT, env);
  if (cmd === 'run') {
    if (!atTrain(env)) {
      console.log('[holdout] NOT RUN: the merge train runs the held-out cases');
      return 0;
    }
    const cases = loadCases(dir);
    if (!cases.length) {
      console.log(`[holdout] NOT RUN: no held-out cases (${dir}: ${fs.existsSync(dir) ? 'empty' : 'missing'})`);
      return 0;
    }
    const failed = cases.filter((c) => !runCase(c, ROOT, env).ok);
    for (const c of failed)
      console.log(
        `[holdout] FAIL ${c.id}: ${c.note || '(no note)'}${c.command && !Object.keys(c.expect || {}).length ? ' (the case has no expectation)' : ''}`,
      );
    if (failed.length) {
      console.log(`[holdout] FAIL ${failed.length} of ${cases.length} held-out case(s) failed`);
      return 1;
    }
    console.log(`[holdout] PASS ${cases.length} held-out case(s)`);
    return 0;
  }
  if (cmd === 'list') {
    const cases = loadCases(dir);
    if (!cases.length) console.log('no held-out cases');
    for (const c of cases) console.log(`${c.id}\t${c.note || ''}`);
    return 0;
  }
  if (cmd === 'add') {
    const o = parseArgs(rest);
    const id = o._[0];
    if (isBuilderSession(ROOT, env)) {
      console.error('[holdout] add: the owner or Producer makes cases, not a builder or a lane session');
      return 1;
    }
    if (!id || !/^[\w.-]+$/.test(id) || !o.command) {
      console.error(
        'usage: node harness/holdout.mjs add <id> --command "…" [--expect-exit N] [--expect-stdout-of-current] [--contains "…"] [--cwd rel] [--note "…"]',
      );
      return 2;
    }
    const expect = {};
    if (Number.isInteger(o.exit)) expect.exit = o.exit;
    if (o.contains.length) expect.contains = o.contains;
    if (o.current) {
      const main = mainRootOf(ROOT, env);
      const r = spawnSync(o.command, {
        cwd: path.resolve(main, o.cwd || '.'),
        shell: true,
        encoding: 'utf8',
        windowsHide: true,
        env,
        maxBuffer: 64 * 1024 * 1024,
      });
      if (expect.exit == null) expect.exit = r.status ?? 1;
      expect.stdoutSha256 = sha(r.stdout);
    }
    if (!Object.keys(expect).length) {
      console.error('[holdout] add: give --expect-exit, --contains or --expect-stdout-of-current');
      return 2;
    }
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${id}.json`);
    fs.writeFileSync(
      file,
      `${JSON.stringify({ id, command: o.command, ...(o.cwd ? { cwd: o.cwd } : {}), expect, note: o.note || '' }, null, 2)}\n`,
    );
    console.log(`[holdout] wrote case ${id}`);
    return 0;
  }
  console.error('usage: node harness/holdout.mjs run | list | add <id> --command "…" …');
  return 2;
}

if (isMain(import.meta.url)) process.exit(main(process.argv.slice(2)));
