#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { walkFiles } from '../harness/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const approvalsPath = path.join(root, 'studio', 'references', 'APPROVALS.md');
const approvals = fs.existsSync(approvalsPath) ? fs.readFileSync(approvalsPath, 'utf8') : '';

const pending = [];
const listed = new Set();
for (const line of approvals.split('\n')) {
  if (!line.includes('|')) continue;
  const cols = line.split('|').map((c) => c.trim());
  const link = cols[1];
  const status = (cols[3] || '').toLowerCase();
  if (link && link.startsWith('http')) {
    listed.add(link);
    if (status && status !== 'approved') pending.push(link);
  }
}

// A Unity project's own files are under Assets; Library and the build folders hold thousands that nobody wrote.
const engine = path.join(root, 'engine');
const projects = fs.existsSync(engine) ? fs.readdirSync(engine).map((g) => path.join(engine, g, 'Assets')) : [];
const scanDirs = [...['src', 'public'].map((d) => path.join(root, d)), ...projects].filter((d) => fs.existsSync(d));
const files = scanDirs.flatMap((d) => walkFiles(d, (n) => /\.(cs|mjs|js|ts|tsx|md|json|html)$/.test(n)));
const urlRe = /https?:\/\/[^\s)'"]+/g;
let failed = 0;
for (const file of files) {
  const body = fs.readFileSync(file, 'utf8');
  for (const link of pending) {
    if (body.includes(link)) {
      console.error(`[approvals] FAIL ${path.relative(root, file)} uses unapproved ${link}`);
      failed += 1;
    }
  }
  for (const match of body.match(urlRe) || []) {
    if (match.includes('github.com') || match.includes('localhost') || match.includes('127.0.0.1')) continue;
    if (!listed.has(match) && !match.includes('example.com')) {
      console.error(`[approvals] FAIL ${path.relative(root, file)} has unlisted URL ${match}`);
      failed += 1;
    }
  }
}
if (failed) process.exit(1);
console.log('[approvals] PASS');
