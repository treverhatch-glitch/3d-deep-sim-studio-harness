#!/usr/bin/env node
/**
 * scripts/check-reviewer.mjs — a review note that approves is a second opinion: it says which model family wrote it and which built the work,
 * and they differ, or it says that it is the same family in a session of its own (harness/review-notes.mjs).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { noteRefusal, readNote, REVIEWS } from '../harness/review-notes.mjs';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', REVIEWS);
const notes = fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith('.md') && f.toLowerCase() !== 'readme.md') : [];
let failed = 0;
for (const f of notes) {
  const n = readNote(fs.readFileSync(path.join(dir, f), 'utf8'));
  const why = n.approves ? noteRefusal(n) : '';
  if (!why) continue;
  failed += 1;
  console.error(`[reviewer] FAIL ${f}: ${why}`);
}
if (!failed) console.log(`[reviewer] PASS ${notes.length} review note(s)`);
process.exitCode = failed ? 1 : 0;
