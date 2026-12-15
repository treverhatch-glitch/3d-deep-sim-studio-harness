#!/usr/bin/env node
/**
 * scripts/check-docs.mjs — docs only name commands that exist.
 *
 * Scans the Markdown that agents read for `npm run <script>`, `node <file>` and `bash <file>`, and
 * fails when the script isn't in package.json or the file isn't in the repo. Plans for future
 * commands (docs/ROADMAP.md), the changelog and dated notes are skipped.
 * 2.66.0 (d): also fails when a STUDIO_* setting used in the code is neither documented in docs/ nor in the frozen
 * baseline (scripts/settings-map.mjs --check).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DOCS_SKIP_DIRS, DOCS_SKIP_FILES, DOCS_SKIP_PREFIXES } from '../harness/check-reads.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Free text people and agents write (test #2: a Producer note ending "npm run verify:" turned the docs gate red).
// 2.78.2 (c): agent-written logs, reviews, handoffs and notes are free text too: a gating check never reads them (a log
// commit on main restarted a verified train because this check counted a line in one as red).
// 2.78.2 (g): the lists live in harness/check-reads.mjs, which the merge train asks too (what no check reads).
const SKIP_DIRS = new Set(DOCS_SKIP_DIRS);
const SKIP_FILES = new Set(DOCS_SKIP_FILES);
const SKIP_PREFIXES = DOCS_SKIP_PREFIXES;
const scripts = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}));

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith('.md')) { const rel = path.relative(root, full).split(path.sep).join('/'); if (!SKIP_PREFIXES.some((p) => rel.startsWith(p))) files.push(rel); }
  }
})(root);

const problems = [];
// 2.44.0: a Markdown file inside a folder with its own package.json (an adopted game under game/<slug>/) names
// that package's scripts and files, not the studio's: a real game's docs failed here for `npm run lint`, which
// its own package.json has. What is still missing there is the game's own doc rot: a note, not a failure.
const notes = [];
const pkgDirCache = new Map();
const pkgDirFor = (rel) => {
  let d = path.posix.dirname(rel);
  while (d && d !== '.') {
    if (pkgDirCache.has(d)) return pkgDirCache.get(d);
    if (fs.existsSync(path.join(root, d, 'package.json'))) { pkgDirCache.set(d, d); return d; }
    d = path.posix.dirname(d);
  }
  return '';
};
const scriptCache = new Map();
const scriptsIn = (dir) => {
  if (!scriptCache.has(dir)) { try { scriptCache.set(dir, new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')).scripts || {}))); } catch { scriptCache.set(dir, new Set()); } }
  return scriptCache.get(dir);
};
for (const rel of files.filter((f) => !SKIP_FILES.has(f))) {
  const text = fs.readFileSync(path.join(root, rel), 'utf8');
  const pkg = pkgDirFor(rel);
  const own = Boolean(pkg);
  const sink = own ? notes : problems;
  text.split(/\r?\n/).forEach((line, i) => {
    for (const m0 of line.matchAll(/\bnpm run ([a-z][\w:.-]*)/g)) {
      // "npm run asset." at the end of a sentence names the asset script (run #1: a Producer log line broke preflight).
      const m = [m0[0], m0[1].replace(/[.:-]+$/, '')];
      const known = own ? scriptsIn(pkg).has(m[1]) : scripts.has(m[1]);
      if (!known) sink.push(`${rel}:${i + 1} npm run ${m[1]} (no such script in ${own ? `${pkg}/` : ''}package.json)`);
    }
    for (const m of line.matchAll(/\b(?:node|bash)\s+((?:\.\/)?(?:harness|scripts|qa|hub|tools|cartridges)\/[\w./-]+\.(?:mjs|js|sh|py))/g)) {
      if (!fs.existsSync(path.join(root, own ? pkg : '', m[1]))) sink.push(`${rel}:${i + 1} ${m[0]} (no such file${own ? ` in ${pkg}/` : ''})`);
    }
  });
}
// 2.79.0: validate system specs in studio/bible/systems/ (must name task ID, have handoff section >= 80 words, sig-b7099be3)
const systemsDir = path.join(root, 'studio', 'bible', 'systems');
if (fs.existsSync(systemsDir)) {
  for (const f of fs.readdirSync(systemsDir)) {
    if (!f.endsWith('.md') || f === 'README.md') continue;
    const rel = path.join('studio', 'bible', 'systems', f).replace(/\\/g, '/');
    const text = fs.readFileSync(path.join(systemsDir, f), 'utf8');
    if (!/\bT-\d+\b/.test(f) && !/\bT-\d+\b/.test(text)) {
      problems.push(`${rel}: missing task ID (T-xxx) in filename or text`);
    }
    if (!/^##\s*For the next agent/im.test(text)) {
      problems.push(`${rel}: missing "## For the next agent" handoff section`);
    }
    const words = (text.match(/[A-Za-z0-9]{2,}/g) || []).length;
    if (words < 80) {
      problems.push(`${rel}: spec is under 80 words (${words} words)`);
    }
  }
}
if (notes.length) console.log(`[docs] note: ${notes.length} command(s) in a game's own docs that its package.json or folder doesn't have (its doc rot, not the studio's):\n${notes.slice(0, 10).map((n) => `  ${n}`).join('\n')}${notes.length > 10 ? `\n  … and ${notes.length - 10} more` : ''}`);
// 2.66.0 (d): every STUDIO_* setting the code reads is documented in docs/ or frozen in docs/settings-baseline.json
// (scripts/settings-map.mjs --check), so the old debt stays put and a new undocumented setting fails here.
const settings = (await import('./settings-map.mjs')).checkSettings(root);
if (!settings.ok) for (const l of (await import('./settings-map.mjs')).checkLines(settings)) console.log(l);
if (problems.length) {
  console.log(`[docs] FAIL ${problems.length} command(s) in the docs don't exist:`);
  console.log(problems.map((p) => `  ${p}`).join('\n'));
  process.exit(1);
}
if (!settings.ok) process.exit(1);
// STUDIO_BRIEF_CEILINGS=on: the always-loaded text is under its recorded ceilings (scripts/check-brief-ceilings.mjs); off prints nothing.
const ceilings = await (await import('./check-brief-ceilings.mjs')).ceilingProblems();
if (ceilings.length) { console.log(`[docs] FAIL always-loaded text over its ceiling:\n${ceilings.map((c) => `  ${c}`).join('\n')}`); process.exit(1); }
console.log(`[docs] PASS — ${files.filter((f) => !SKIP_FILES.has(f)).length} Markdown file(s), every command exists; ${settings.names} STUDIO_* settings each documented or in the frozen baseline${settings.stale ? ' (note: docs/SETTINGS.md is out of date: node scripts/settings-map.mjs)' : ''}`);
