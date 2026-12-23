#!/usr/bin/env node
/**
 * scripts/check-brief-ceilings.mjs — limits on the text every session reads, which only go down: the rules files, the pitfalls, each
 * role's file and each role's launch prompt. studio/brief-ceilings.json holds words and bytes for each. Text over its limit, or
 * with none, fails; --update lowers limits to today's size. Raising or adding one is a hand edit, which a person sees in the change.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../harness/fsafe.mjs';
import { readTextLf, wordCount } from '../harness/helpers.mjs';
import { isMain } from '../harness/is-main.mjs';
import { promptParts } from '../harness/session.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FILE = path.join(ROOT, 'studio', 'brief-ceilings.json');
const FIELDS = ['words', 'bytes'];

/** Everything that is always loaded and its size: { name: { words, bytes } }. */
export function measure(root = ROOT) {
  const out = {};
  const put = (name, text) => {
    out[name] = { words: wordCount(text), bytes: Buffer.byteLength(text) };
  };
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'AGENTS.lite.md', 'studio/PITFALLS.md']) {
    const t = readTextLf(path.join(root, f));
    if (t !== null) put(f, t);
  }
  for (const f of fs
    .readdirSync(path.join(root, 'studio', 'roles'))
    .filter((n) => n.endsWith('.md') && n !== 'README.md')
    .sort()) {
    put(`studio/roles/${f}`, readTextLf(path.join(root, 'studio', 'roles', f)));
    put(`prompt:${f.slice(0, -3)}`, promptParts({ role: f.slice(0, -3), agent: '<you>', model: '<model>' }).stable);
  }
  return out;
}
export function judge(now, ceilings) {
  return Object.entries(now).flatMap(([name, size]) => {
    const cap = ceilings[name];
    const said = (c) => `${c.words} words, ${c.bytes} bytes`;
    return !cap
      ? [`${name} is always loaded (${said(size)}) and has no limit in studio/brief-ceilings.json`]
      : FIELDS.some((f) => size[f] > cap[f])
        ? [`${name} is ${said(size)}; its limit is ${said(cap)}`]
        : [];
  });
}
export const ceilingProblems = () => judge(measure(), readJson(FILE, {})?.ceilings || {});

if (isMain(import.meta.url)) {
  const rec = readJson(FILE, {}) || {};
  if (process.argv.includes('--update')) {
    const now = measure();
    writeJson(FILE, {
      ...rec,
      ceilings: Object.fromEntries(
        Object.entries(rec.ceilings || {})
          .filter(([k]) => now[k])
          .map(([k, c]) => [k, Object.fromEntries(FIELDS.map((f) => [f, Math.min(c[f], now[k][f])]))]),
      ),
    });
  }
  const p = ceilingProblems();
  for (const x of p) console.log(`[brief-ceilings] FAIL ${x}`);
  if (!p.length) console.log('[brief-ceilings] PASS nothing that is always loaded is over its limit');
  process.exitCode = p.length ? 1 : 0;
}
