#!/usr/bin/env node
/**
 * scripts/verify-all.mjs — runs every stand-alone feature suite (qa/verify-*.mjs), each as its own process, and
 * says one line per suite: PASS, FAIL (its FAIL lines and what the first one saw follow)
 * or the checks it could not run here ("not run": a tool such as dotnet or a Unity editor is absent). Exit 1 when a suite fails or dies; "not run" never counts as a pass
 * and is totalled at the end. The required gate `verify-suites` in studio/gates.json runs this. Each suite starts with
 * a clean environment (suiteEnv): it says the same thing in a shell, in an agent's session and in the self-test. A
 * suite that a gate of studio/gates.json names is left to that gate (one line says which); --only runs it all the same.
 *   node scripts/verify-all.mjs [--only|--except <text in the file name>] [--changed <ref>] [--shard 1/3] [--jobs N] [--json]
 * --changed: only the suites that changed since the ref, or that name a file that did; none is a pass. --shard: every third suite, with the
 * slow ones spread out.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { isMain } from '../harness/is-main.mjs';
import { cleanEnv, gitText } from '../harness/helpers.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITE_TIMEOUT_MS = 15 * 60 * 1000;

/** The suite files of a root, sorted; `only` keeps the names that contain it. */
export function suitesOf(root = ROOT, only = '') {
  const dir = path.join(root, 'qa');
  return fs
    .readdirSync(dir)
    .filter((n) => /^verify-.*\.mjs$/.test(n) && (!only || n.includes(only)))
    .sort();
}

/** The suites that have a gate of their own: [{ name, gate }], from the commands in studio/gates.json. */
function gatedSuites(root, names) {
  let gates = [];
  try {
    gates = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'gates.json'), 'utf8')).gates;
  } catch (err) {
    console.error(`[verify-all] studio/gates.json can't be read (${err.message}): every suite runs here`);
  }
  const gateOf = (name) =>
    gates.find((g) =>
      String(g.command)
        .split(/[\s"']+/)
        .some((w) => w.replace(/^\.\//, '') === `qa/${name}`),
    );
  return names.map((name) => ({ name, gate: gateOf(name)?.id })).filter((x) => x.gate);
}

/** Suites of more than a minute, slowest first: they are dealt out before the others. */
const SLOW = ['land', 'walk', 'replay', 'generators', 'takes', 'audit-fixes', 'live-tuning'].map((n) => `verify-${n}.mjs`);
/** The suites of one shard ("2/3"). */
export function shardOf(names, spec) {
  const [, i, n] = /^(\d+)\/(\d+)$/.exec(spec || '1/1') || [];
  const rank = (x) => (SLOW.includes(x) ? SLOW.indexOf(x) : SLOW.length);
  return names.toSorted((a, b) => rank(a) - rank(b) || a.localeCompare(b)).filter((_, k) => k % Number(n) === Number(i) - 1);
}

/** What a suite's output says: its FAIL lines and how many checks it did not run. */
export function readOutput(text) {
  const lines = String(text || '').split(/\r?\n/);
  const isFail = (l) => /^\s*(\[[^\]]+\]\s*)?FAIL\b/.test(l);
  const fails = lines.filter(isFail).map((l) => l.trim().slice(0, 300));
  const notRun = lines.filter((l) => /^\s*(\[[^\]]+\]\s*)?SKIP\b/.test(l)).length;
  const summary = lines.filter((l) => /summary|SUMMARY/.test(l)).pop() || '';
  const from = lines.findIndex(isFail);
  const seen = from < 0 ? lines.slice(-30) : lines.slice(from, from + 60); // what the first failing check saw
  return { fails, notRun, summary: summary.trim().slice(0, 200), seen: seen.join('\n').slice(0, 6000) };
}

const TOOLS = 'CLAUDE|CODEX|CURSOR|AIDER|GEMINI|ANTHROPIC|OPENAI|VERTEX|XAI|GROQ|OPENROUTER|OLLAMA|NVIDIA';
const SWITCHES = new RegExp(`^(STUDIO_|HUB_|AGENT_|AI_AGENT|PLAYTEST_|${TOOLS})`, 'i');
/** Where a program is, not how the studio behaves: without it a check would silently become "not run". */
const PROGRAMS = new Set(['STUDIO_DOTNET']);
/**
 * What a suite inherits: the machine's own variables, never the runner's studio switches (a disk floor of 0, a machine
 * scan turned off), its agent name, its keys or git's hook variables. A suite sets the switches it needs itself.
 */
function suiteEnv() {
  const runners = ([k]) => !PROGRAMS.has(k) && (SWITCHES.test(k) || /(_API_KEY|_TOKEN)$/i.test(k));
  return Object.fromEntries(Object.entries(cleanEnv()).filter((e) => !runners(e)));
}

function runOne(root, name) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const file = path.join(root, 'qa', name);
    const child = spawn(process.execPath, [file], { cwd: root, env: suiteEnv(), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    const keep = (d) => {
      out = (out + d).slice(-400000);
    };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => {
      child.kill();
    }, SUITE_TIMEOUT_MS);
    const done = (code, died) => {
      clearTimeout(timer);
      resolve({ name, code, ms: Date.now() - t0, died, ...readOutput(out) });
    };
    child.on('error', (err) => done(null, err.message));
    const cut = (sig) => `ended by ${sig || 'a signal'} (limit ${SUITE_TIMEOUT_MS / 60000} min)`;
    child.on('close', (code, sig) => done(code, code === null ? cut(sig) : ''));
  });
}

/** Runs the suites `jobs` at a time, all but `leave`; returns their results in name order. */
export async function runSuites({ root = ROOT, only = '', leave = [], jobs = 1, say = () => {} } = {}) {
  const names = suitesOf(root, only).filter((n) => !leave.includes(n));
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const r = await runOne(root, names[next++]);
      results.push(r);
      say(r);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(jobs, names.length)) }, worker));
  return results.sort((a, b) => a.name.localeCompare(b.name));
}

async function main() {
  const arg = (n) => {
    const i = process.argv.indexOf(n);
    return i >= 0 ? process.argv[i + 1] : null;
  };
  const jobs = Number(arg('--jobs')) || Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
  const json = process.argv.includes('--json');
  const line = (r) => {
    const ok = r.code === 0 && !r.fails.length;
    const tail = r.died || r.summary || `exit ${r.code}`;
    const skipped = r.notRun ? `, ${r.notRun} not run` : '';
    console.error(`[verify-all] ${ok ? 'PASS' : 'FAIL'} ${r.name} (${Math.round(r.ms / 1000)}s${skipped}) ${tail}`);
    if (ok) return;
    for (const f of r.fails.slice(0, 12)) console.error(`    ${f}`);
    console.error(r.seen.replace(/^/gm, '      | '));
  };
  const only = arg('--only') || '';
  const except = arg('--except');
  const all = suitesOf(ROOT, only).filter((n) => !except || !n.includes(except));
  const gated = only ? [] : gatedSuites(ROOT, suitesOf());
  const since = arg('--changed');
  const names = since
    ? gitText(ROOT, 'diff', '--name-only', `${since}...HEAD`)
        .split('\n')
        .filter(Boolean)
        .map((f) => path.basename(f))
    : [];
  const textOf = (n) => fs.readFileSync(path.join(ROOT, 'qa', n), 'utf8');
  const touched = (n) => names.includes(n) || names.some((x) => textOf(n).includes(x));
  const same = all.filter((n) => since && !touched(n));
  const mine = shardOf(
    all.filter((n) => !same.includes(n)),
    arg('--shard'),
  );
  same.push(...suitesOf(ROOT, only).filter((n) => !same.includes(n) && !mine.includes(n)));
  if (since)
    console.error(`[verify-all] --changed ${since.slice(0, 12)}: ${same.length} suite(s) name no changed file or are another shard's`);
  if (gated.length) console.error(`[verify-all] left to their own gate: ${gated.map((x) => `${x.name} (${x.gate})`).join(', ')}`);
  const results = await runSuites({ only, leave: [...same, ...gated.map((x) => x.name)], jobs, say: json ? () => {} : line });
  const bad = results.filter((r) => r.code !== 0 || r.fails.length);
  const notRun = results.reduce((n, r) => n + r.notRun, 0);
  if (json) console.log(JSON.stringify({ suites: results.length, failed: bad.map((r) => r.name), notRun, leftToGate: gated, results }));
  const failed = bad.length ? `; FAILED: ${bad.map((r) => r.name).join(', ')}` : '';
  const skipped = notRun ? `; ${notRun} check(s) not run here` : '';
  if (!json) console.log(`[verify-all] ${results.length - bad.length}/${results.length} suites pass${skipped}${failed}`);
  process.exitCode = bad.length || (!results.length && !since) ? 1 : 0;
}

if (isMain(import.meta.url)) {
  main().catch((err) => {
    console.error(`[verify-all] ${err.stack || err.message}`);
    process.exitCode = 1;
  });
}
