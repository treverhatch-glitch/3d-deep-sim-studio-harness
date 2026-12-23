#!/usr/bin/env node
/**
 * scripts/check-docs.mjs — a document only names what is there: every `npm run <command>`, `node <file>` and `bash <file>` in the Markdown that
 * agents read, every setting (scripts/settings.mjs), and the files every agent starts from. It also holds the limit on always-loaded text.
 * What people and agents write freely (logs, reviews, notes, the changelog) is not judged.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SKIP_DIRS = new Set(['node_modules', '.git', '.studio', '.lanes', 'dist', 'reviews', 'research', 'handoffs', 'Library']);
const SKIP_FILES = new Set(['CHANGELOG.md', 'docs/ROADMAP-STATE.md', 'studio/PITFALLS.md', 'studio/PITFALLS-ARCHIVE.md']);
const SKIP_PREFIXES = ['studio/producer/'];
/** Where every agent starts. */
const REQUIRED = [
  'AGENTS.md',
  'AGENTS.lite.md',
  'CLAUDE.md',
  'studio/CURRENT_TASK.md',
  'studio/NEXT.md',
  'studio/PLAN.md',
  'studio/memory/failures.md',
];
const scripts = new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts || {}));

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walk(full);
    else if (e.name.endsWith('.md')) {
      const rel = path.relative(root, full).split(path.sep).join('/');
      if (!SKIP_PREFIXES.some((p) => rel.startsWith(p))) files.push(rel);
    }
  }
})(root);

const problems = REQUIRED.filter((f) => !fs.existsSync(path.join(root, f))).map((f) => `${f} is missing: every agent starts there`);

// A folder with a package.json of its own names its own commands and files; what is missing there is a note.
const notes = [];
const pkgDirCache = new Map();
const pkgDirFor = (rel) => {
  let d = path.posix.dirname(rel);
  while (d && d !== '.') {
    if (pkgDirCache.has(d)) return pkgDirCache.get(d);
    if (fs.existsSync(path.join(root, d, 'package.json'))) {
      pkgDirCache.set(d, d);
      return d;
    }
    d = path.posix.dirname(d);
  }
  return '';
};
const scriptCache = new Map();
const scriptsIn = (dir) => {
  if (!scriptCache.has(dir)) {
    try {
      scriptCache.set(dir, new Set(Object.keys(JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')).scripts || {})));
    } catch {
      scriptCache.set(dir, new Set());
    }
  }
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
    for (const m of line.matchAll(/\b(?:node|bash)\s+((?:\.\/)?(?:harness|scripts|qa|hub|tools)\/[\w./-]+\.(?:mjs|js|sh|py))/g)) {
      if (!fs.existsSync(path.join(root, own ? pkg : '', m[1])))
        sink.push(`${rel}:${i + 1} ${m[0]} (no such file${own ? ` in ${pkg}/` : ''})`);
    }
  });
}
// Validate system specs in studio/bible/systems/ (must name task ID, have handoff section >= 80 words, sig-b7099be3)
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
if (notes.length)
  console.log(
    `[docs] note: ${notes.length} command(s) in a game's own docs that its package.json or folder doesn't have (its doc rot, not the studio's):\n${notes
      .slice(0, 10)
      .map((n) => `  ${n}`)
      .join('\n')}${notes.length > 10 ? `\n  … and ${notes.length - 10} more` : ''}`,
  );
problems.push(...(await import('./commands.mjs')).problems(root));
for (const x of (await import('./settings.mjs')).problems(root)) problems.push(`settings: ${x}`);
for (const x of (await import('./check-brief-ceilings.mjs')).ceilingProblems()) problems.push(`always-loaded text: ${x}`);
if (problems.length) console.log(`[docs] FAIL ${problems.length}:\n${problems.map((p) => `  ${p}`).join('\n')}`);
else console.log(`[docs] PASS ${files.filter((f) => !SKIP_FILES.has(f)).length} Markdown files: every command and file they name exists`);
process.exitCode = problems.length ? 1 : 0;
