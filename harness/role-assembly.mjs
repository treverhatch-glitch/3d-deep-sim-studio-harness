/**
 * harness/role-assembly.mjs — which role files a session reads, by arm (harness/role-packs.mjs armFor). compact: the
 * canonical role file plus its packs (studio/roles/packs/<pack>.md). legacy (the shadow arm, or roles.compact false):
 * the file of the role's own name as before (a canonical name's old text is in studio/roles/legacy/). A name that is
 * neither canonical nor an alias keeps its own file in both arms. Also the session start's record: one
 * role.alias_used note (stderr and event) for a legacy name, and one prompt_arms row in the stats spool.
 */
import fs from 'node:fs';
import path from 'node:path';
import { roleFor, packsFor, rolesConf, armFor, controllableChars } from './role-packs.mjs';
import { trackOf, laneOf, laneList } from './task-hold.mjs';

const rel = (...p) => path.posix.join('studio', 'roles', ...p);
/** The skills index every generic role's launch prompt names; a compact session reads it only on demand. */
export const SKILLS_INDEX = 'studio/skills/README.md';
const OWN_KICKOFF = new Set(['producer', 'director']);
const exists = (root, r) => { try { return fs.statSync(path.join(root, r)).isFile(); } catch { return false; } };
const readText = (root, r) => { try { return fs.readFileSync(path.join(root, r), 'utf8').replace(/\r\n/g, '\n'); } catch { return ''; } };

/** The file the role's own name used before the canonical roles: studio/roles/legacy/<name>.md, else <name>.md. */
export function legacyFile(root, name) {
  const n = String(name || '').replace(/[^\w.-]/g, '');
  if (!n) return null;
  const old = rel('legacy', `${n}.md`);
  if (exists(root, old)) return old;
  return exists(root, rel(`${n}.md`)) ? rel(`${n}.md`) : null;
}

/**
 * { arm, files, canonical, packs, deprecated } for a session of `role` on `task` ({ id, type }), its track and lane
 * paths. arm is given, or drawn from studio/game.json (roles.compact, roles.shadow) and the task id.
 */
export function roleFilesFor({ root, role, task = {}, track = '', lanes = [], arm = null } = {}) {
  const a = arm || armFor(task?.id, rolesConf(root));
  const r = roleFor(role);
  if (a === 'legacy' || !r) {
    const f = legacyFile(root, role);
    const files = f ? [f] : [];
    const index = OWN_KICKOFF.has(String(role)) || !exists(root, SKILLS_INDEX) ? [] : [SKILLS_INDEX];
    return { arm: a, files, reads: [...files, ...index], canonical: r?.role || null, packs: [], deprecated: Boolean(r?.deprecated) };
  }
  const packs = packsFor({ role, task, track, lanes });
  const files = [rel(`${r.role}.md`), ...packs.map((p) => rel('packs', `${p}.md`))].filter((f) => exists(root, f));
  return { arm: a, files, reads: files, canonical: r.role, packs, deprecated: r.deprecated };
}

/** The role files' text, one after another. */
export const roleText = (root, files) => files.map((f) => readText(root, f)).join('\n');

/** The brief's "Who you are": { label, text } from the arm's role file (its "## Who you are" section). */
export function identityFor({ root, role, task = {}, arm = null } = {}) {
  const set = roleFilesFor({ root, role, task, arm });
  const main = set.files[0] || rel(`${role}.md`);
  const text = (readText(root, main).split(/^## Who you are\s*$/m)[1] || '').split(/^## /m)[0].trim();
  return { label: set.arm === 'compact' && set.canonical ? main : rel(`${role}.md`), text, arm: set.arm };
}

/** A board task's track and lane paths ({ track: '', lanes: [] } when it has none or can't be read). */
export function taskContext(task, type = '') {
  if (!task) return { track: '', lanes: [], type };
  try {
    return { track: trackOf(task) || '', lanes: laneList(laneOf(task) || ''), type };
  } catch { return { track: '', lanes: [], type }; }
}

/** The launch prompt's line naming the role files for this session (volatile: it depends on the task's arm). */
export function roleCardLine({ root, role, task = null, type = '', ctx = taskContext(task, type) } = {}) {
  const set = roleFilesFor({ root, role, task: { id: task, type: ctx.type || type }, ...ctx });
  const own = rel(`${String(role || '').replace(/[^\w.-]/g, '')}.md`);
  const index = set.arm === 'compact' && set.canonical && !OWN_KICKOFF.has(String(role)) && exists(root, SKILLS_INDEX);
  if (!set.files.length || (set.files.length === 1 && set.files[0] === own && !index)) return '';
  const list = set.files.map((f) => `\`${f}\``).join(' and ');
  const why = set.deprecated && set.arm === 'compact' ? ` (\`${role}\` is a deprecated name for ${set.canonical}, kept one release)` : '';
  const skip = index ? ` Open \`${SKILLS_INDEX}\` only for its table of skills: your task's brief carries its skill's steps.` : '';
  return `\nYour role card: read ${list}${set.files[0] === own && set.files.length === 1 ? '' : ` in place of \`${own}\``}${why}.${skip}\n`;
}

/** A compact brief's steps: whole lines up to `max` characters, then where the rest is (read on demand). */
export function firstSteps(steps, skill, max = 600) {
  const t = String(steps || '');
  if (t.length <= max) return t;
  const cut = t.slice(0, max).lastIndexOf('\n');
  return `${t.slice(0, cut > 0 ? cut : max).trimEnd()}\n… the rest of the steps: open \`${skill}\` when you need them.`;
}

/** The role.alias_used note: one line saying which canonical role and packs a legacy name became, or null. */
export function aliasNote(role, set) {
  if (!set?.deprecated || set.arm !== 'compact') return null;
  const packs = set.packs.length ? ` with the ${set.packs.join(', ')} pack${set.packs.length > 1 ? 's' : ''}` : '';
  return `role.alias_used: \`${role}\` is deprecated; this session runs as ${set.canonical}${packs}`;
}

/**
 * At a session start: the role.alias_used note (stderr and one event) and one prompt_arms spool row with the arm and
 * the character counts (role files, the task's brief file, the task text). deps: { emit, spool, warn }. Never throws.
 */
export function recordRoleStart({ root, role, agent = null, task = null, title = '', type = '', ctx = null, deps = {} } = {}) {
  try {
    const c0 = ctx || taskContext(task, type);
    const set = roleFilesFor({ root, role, task: { id: task, type: c0.type || type }, ...c0 });
    const brief = task && /^[\w.-]+$/.test(String(task)) ? readText(root, path.posix.join('.studio', 'briefs', `${task}.md`)) : '';
    const c = controllableChars({ role: roleText(root, set.reads), brief, task: title || '' });
    const note = aliasNote(role, set);
    if (note) {
      (deps.warn || ((m) => process.stderr.write(`${m}\n`)))(`[role] ${note}`);
      const meta = { legacy: role, role: set.canonical, packs: set.packs };
      const ev = { type: 'role.alias_used', agent: agent || 'launcher', task: task || undefined, msg: note, meta };
      try { deps.emit?.(ev); } catch { /* a note only */ }
    }
    const row = { agent, task, role: String(role || ''), canonical: set.canonical, packs: set.packs.join(',') || null, arm: set.arm,
      chars_role: c.role, chars_brief: brief ? c.brief : null, chars_task: title ? c.task : null };
    try { deps.spool?.(root, 'prompt_arms', row); } catch { /* the logbook is a record, never a blocker */ }
    return { ...row, note };
  } catch { return null; }
}
