#!/usr/bin/env node
/**
 * scripts/check-brief-ceilings.mjs — ceilings on the text every session of a role reads, which may only go down.
 * Always loaded: CLAUDE.md and the files it imports (@path, followed), AGENTS.md, AGENTS.lite.md, studio/PITFALLS.md,
 * each studio/roles/<role>.md, each role's launch prompt prefix (prompt:<role>) and the builder's generated brief.
 * studio/brief-ceilings.json holds words and bytes for each. Fails for one over its ceiling or one with no ceiling.
 * --update lowers ceilings to the current size and never raises or adds one (a hand edit does; the refused change is printed).
 * An entry with "fixed": true (text the harness rewrites itself) has a hand-set ceiling --update leaves alone; making a
 * committed entry fixed by hand is refused like a raise.
 * Only with STUDIO_BRIEF_CEILINGS=on; otherwise one line and exit 0. docs/TOKEN-SAVERS.md.
 */
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isOn, readTextLf, wordCount } from '../harness/helpers.mjs';
import { readJson, writeJson } from '../harness/fsafe.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CEILINGS_REL = 'studio/brief-ceilings.json';
const FIELDS = ['words', 'bytes'];

/** What is always loaded and how big it is: { key: { words, bytes } }. */
export async function measure(root = ROOT) {
  const out = {};
  const put = (k, t) => { out[k] = { words: wordCount(t), bytes: Buffer.byteLength(t) }; };
  const load = (rel) => {
    const t = out[rel] ? null : readTextLf(path.join(root, rel));
    if (t === null) return;
    put(rel, t);
    for (const m of t.matchAll(/^@(\S+)/gm)) { const r = path.posix.join(path.posix.dirname(rel), m[1]); if (!r.startsWith('..')) load(r); }
  };
  for (const f of ['CLAUDE.md', 'AGENTS.md', 'AGENTS.lite.md', 'studio/PITFALLS.md']) load(f);
  const roles = fs.existsSync(path.join(root, 'studio', 'roles')) ? fs.readdirSync(path.join(root, 'studio', 'roles')).filter((f) => /\.md$/.test(f) && f !== 'README.md').sort() : [];
  const { sessionPromptParts } = await import(pathToFileURL(path.join(ROOT, 'harness', 'agent.mjs')).href);
  const { pitfallsForPrompt } = await import(pathToFileURL(path.join(ROOT, 'harness', 'pitfalls.mjs')).href);
  for (const f of roles) {
    const role = f.replace(/\.md$/, '');
    load(`studio/roles/${f}`);
    // The pitfalls block is studio/PITFALLS.md's (a fixed entry of its own), so the prompt's own text is measured without it.
    const stable = sessionPromptParts({ role, agent: '<you>', model: '<model>', tool: 'claude' }).stable;
    const pf = pitfallsForPrompt(role);
    put(`prompt:${role}`, pf && stable.endsWith(pf) ? stable.slice(0, -pf.length) : stable);
  }
  put('role-brief:builder', (await import(pathToFileURL(path.join(ROOT, 'harness', 'role-brief.mjs')).href)).composeRoleBrief({ root }).body);
  return out;
}

const size = (c) => `${c.words} words, ${c.bytes} bytes`;

/** The problems with the current sizes against the recorded ceilings: [] when clean. */
export function judge(now, ceilings) {
  const out = [];
  for (const [k, c] of Object.entries(now)) {
    const cap = ceilings[k];
    if (!cap) out.push(`unlisted: ${k} is always loaded (${size(c)}) and has no ceiling; moving text into a new file does not remove it from the sessions' start. A person adds it to ${CEILINGS_REL}.`);
    else if (FIELDS.some((f) => c[f] > cap[f])) out.push(`over: ${k} is ${size(c)}, ceiling ${size(cap)}`);
  }
  return out;
}

/** The problems, or [] (also off), for a gate that wants them: check-docs. */
export async function ceilingProblems() {
  if (!isOn(process.env.STUDIO_BRIEF_CEILINGS)) return [];
  const rec = readJson(path.join(ROOT, CEILINGS_REL));
  return rec?.ceilings ? judge(await measure(), rec.ceilings) : [`no ${CEILINGS_REL}: node scripts/check-brief-ceilings.mjs --update records the sizes`];
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (!isOn(process.env.STUDIO_BRIEF_CEILINGS)) { console.log('[brief-ceilings] off (STUDIO_BRIEF_CEILINGS is not on): nothing checked.'); process.exit(0); }
  const file = path.join(ROOT, CEILINGS_REL);
  const rec = readJson(file);
  const now = await measure();
  if (process.argv.includes('--update')) {
    const ceilings = { ...(rec?.ceilings || {}) };
    const refused = [];
    const committed = spawnSync('git', ['show', `HEAD:${CEILINGS_REL}`], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
    const was = committed.status === 0 ? (() => { try { return JSON.parse(committed.stdout).ceilings || {}; } catch { return {}; } })() : {};
    for (const [k, v] of Object.entries(ceilings)) if (v.fixed && was[k] && !was[k].fixed) refused.push(`${k}\n- "fixed": false\n+ "fixed": true  (a hand edit of the committed file: it lifts the only-down rule)`);
    for (const [k, c] of Object.entries(now)) {
      if (ceilings[k]?.fixed) continue;
      if (!rec?.ceilings) ceilings[k] = c;
      else if (!ceilings[k]) refused.push(`${k}\n+ ${JSON.stringify(c)}  (not listed: a hand edit adds it)`);
      else {
        const lower = { ...ceilings[k] };
        for (const f of FIELDS) if (c[f] < lower[f]) lower[f] = c[f];
        const up = FIELDS.filter((f) => c[f] > ceilings[k][f]).map((f) => `- "${f}": ${ceilings[k][f]}\n+ "${f}": ${c[f]}`);
        if (up.length) refused.push(`${k}\n${up.join('\n')}`);
        ceilings[k] = lower;
      }
    }
    writeJson(file, { note: 'Ceilings on the always-loaded text (scripts/check-brief-ceilings.mjs). They only go down: --update lowers them; raising or adding one is a hand edit.', ceilings: Object.fromEntries(Object.entries(ceilings).sort(([a], [b]) => (a < b ? -1 : 1))) });
    if (refused.length) { console.log(`[brief-ceilings] refused (raising is a hand edit of ${CEILINGS_REL}):\n${refused.join('\n')}`); process.exit(1); }
    console.log(`[brief-ceilings] ${CEILINGS_REL} lowered to the current size where it was bigger (${Object.keys(ceilings).length} entries).`);
    process.exit(0);
  }
  const problems = rec?.ceilings ? judge(now, rec.ceilings) : [`no ${CEILINGS_REL}: --update records the sizes`];
  if (problems.length) { console.log(`[brief-ceilings] FAIL ${problems.length}:\n${problems.map((p) => `  ${p}`).join('\n')}`); process.exit(1); }
  console.log(`[brief-ceilings] PASS ${Object.keys(now).length} always-loaded texts, none over its ceiling.`);
}
