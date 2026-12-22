#!/usr/bin/env node
/**
 * scripts/verify-all.mjs — runs every stand-alone feature suite (qa/verify-*.mjs), each as its own process, and
 * says one line per suite: PASS, FAIL (its FAIL lines follow) or the checks it could not run here ("not run": a tool
 * such as dotnet or a Unity editor is absent). Exit 1 when a suite fails or dies; "not run" never counts as a pass
 * and is totalled at the end. The required gate `verify-suites` in studio/gates.json runs this.
 *   node scripts/verify-all.mjs [--only <text in the file name>] [--jobs N] [--json]
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITE_TIMEOUT_MS = 15 * 60 * 1000;

/** The suite files of a root, sorted; `only` keeps the names that contain it. */
export function suitesOf(root = ROOT, only = '') {
  const dir = path.join(root, 'qa');
  return fs.readdirSync(dir).filter((n) => /^verify-.*\.mjs$/.test(n) && (!only || n.includes(only))).sort();
}

/** What a suite's output says: its FAIL lines and how many checks it did not run. */
export function readOutput(text) {
  const lines = String(text || '').split(/\r?\n/);
  const fails = lines.filter((l) => /^\s*(\[[^\]]+\]\s*)?FAIL\b/.test(l)).map((l) => l.trim().slice(0, 300));
  const notRun = lines.filter((l) => /^\s*(\[[^\]]+\]\s*)?SKIP\b/.test(l)).length;
  const summary = lines.filter((l) => /summary|SUMMARY/.test(l)).pop() || '';
  return { fails, notRun, summary: summary.trim().slice(0, 200) };
}

function runOne(root, name) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const opts = { cwd: root, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] };
    const child = spawn(process.execPath, [path.join(root, 'qa', name)], opts);
    let out = '';
    const keep = (d) => { out = (out + d).slice(-400000); };
    child.stdout.on('data', keep);
    child.stderr.on('data', keep);
    const timer = setTimeout(() => { child.kill(); }, SUITE_TIMEOUT_MS);
    const done = (code, died) => { clearTimeout(timer); resolve({ name, code, ms: Date.now() - t0, died, ...readOutput(out) }); };
    child.on('error', (err) => done(null, err.message));
    const cut = (sig) => `ended by ${sig || 'a signal'} (limit ${SUITE_TIMEOUT_MS / 60000} min)`;
    child.on('close', (code, sig) => done(code, code === null ? cut(sig) : ''));
  });
}

/** Runs the suites `jobs` at a time; returns their results in name order. */
export async function runSuites({ root = ROOT, only = '', jobs = 1, say = () => {} } = {}) {
  const names = suitesOf(root, only);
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
  const arg = (n) => { const i = process.argv.indexOf(n); return i >= 0 ? process.argv[i + 1] : null; };
  const jobs = Number(arg('--jobs')) || Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2)));
  const json = process.argv.includes('--json');
  const line = (r) => {
    const ok = r.code === 0 && !r.fails.length;
    const tail = r.died || r.summary || `exit ${r.code}`;
    const skipped = r.notRun ? `, ${r.notRun} not run` : '';
    console.error(`[verify-all] ${ok ? 'PASS' : 'FAIL'} ${r.name} (${Math.round(r.ms / 1000)}s${skipped}) ${tail}`);
    if (!ok) for (const f of r.fails.slice(0, 12)) console.error(`    ${f}`);
  };
  const results = await runSuites({ only: arg('--only') || '', jobs, say: json ? () => {} : line });
  const bad = results.filter((r) => r.code !== 0 || r.fails.length);
  const notRun = results.reduce((n, r) => n + r.notRun, 0);
  if (json) console.log(JSON.stringify({ suites: results.length, failed: bad.map((r) => r.name), notRun, results }));
  const failed = bad.length ? `; FAILED: ${bad.map((r) => r.name).join(', ')}` : '';
  const skipped = notRun ? `; ${notRun} check(s) not run here` : '';
  if (!json) console.log(`[verify-all] ${results.length - bad.length}/${results.length} suites pass${skipped}${failed}`);
  process.exitCode = bad.length || !results.length ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => { console.error(`[verify-all] ${err.stack || err.message}`); process.exitCode = 1; });
}
