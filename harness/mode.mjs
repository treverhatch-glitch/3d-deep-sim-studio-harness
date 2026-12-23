/**
 * harness/mode.mjs — how fast the studio works and how much it checks, chosen by a person (studio/mode.json).
 *   npm run settings -- pace <careful|steady|fast> --by <name>     how many agents work at once
 *   npm run settings -- scope <lite|full> --by <name>              which rules file and gates are in force
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { num } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';

export const PACES = Object.freeze({
  careful: { label: 'careful', maxAgents: 2, perRole: { builder: 1 }, pitch: 'one builder at a time' },
  steady: { label: 'steady', maxAgents: 4, perRole: { builder: 2 }, pitch: 'two builders side by side' },
  fast: { label: 'fast', maxAgents: 7, perRole: { builder: 5 }, pitch: 'up to five builders; more tokens, more conflicts' },
});
// The names of 4.x, so a studio that chose one keeps about what it had.
const OLD = { precise: 'careful', budget: 'careful', prototype: 'steady', extreme: 'fast' };
export const SCOPES = Object.freeze({ lite: 'Lite: the gates a small game needs, AGENTS.lite.md', full: 'Full: every gate, AGENTS.md' });
export const CLAUDE_MD = Object.freeze({ full: '@AGENTS.md\n', lite: '@AGENTS.lite.md\n' });
const file = (root = mainRoot()) => path.join(root, 'studio', 'mode.json');

export function readMode(root = mainRoot()) {
  const m = readJson(file(root), {}) || {};
  const pace = OLD[m.mode] || m.pace || m.mode;
  return { ...m, pace: PACES[pace] ? pace : 'careful', scope: m.scope === 'full' ? 'full' : 'lite' };
}
/** The pace in force: { label, maxAgents, perRole }. STUDIO_MAX_AGENTS lowers or raises the number for this machine. */
export function effectiveMode(m = readMode(), env = process.env) {
  const p = PACES[m.pace];
  const max = Math.max(1, Math.min(12, num(env.STUDIO_MAX_AGENTS, p.maxAgents)));
  return { ...p, maxAgents: max, perRole: { ...p.perRole, builder: Math.max(1, max - (p.maxAgents - p.perRole.builder)) } };
}
export const scopeOf = (m = readMode()) => m.scope;
export const describeMode = (m = readMode()) => {
  const e = effectiveMode(m);
  return `Pace: ${e.label} (${PACES[m.pace].pitch}; ${e.maxAgents} agents at most). Scope: ${SCOPES[m.scope]}`;
};

function choose(patch, by, words) {
  if (!String(by || '').trim()) return { ok: false, message: 'Say who chose it: --by <name>.' };
  const { mode: _old, ...was } = readJson(file(), {}) || {};
  writeJson(file(), { ...was, pace: readMode().pace, ...patch, by, at: new Date().toISOString() });
  emitEvent({ type: 'mode.set', agent: by, to: 'producer', msg: words });
  return { ok: true, message: words };
}
export const setPace = (pace, by) =>
  PACES[pace]
    ? choose({ pace }, by, `Pace: ${pace} (${PACES[pace].pitch})`)
    : { ok: false, message: `The pace is ${Object.keys(PACES).join(', ')}.` };
export function setScope(scope, by) {
  if (!SCOPES[scope]) return { ok: false, message: 'The scope is lite or full.' };
  const r = choose({ scope }, by, `Scope: ${SCOPES[scope]}`);
  // What Claude Code loads into every session.
  if (r.ok) fs.writeFileSync(path.join(REPO_ROOT, 'CLAUDE.md'), CLAUDE_MD[scope]);
  return r;
}
