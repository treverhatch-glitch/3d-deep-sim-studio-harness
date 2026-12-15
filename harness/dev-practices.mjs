/**
 * harness/dev-practices.mjs — standard game-development practices a builder does as part of its task.
 *   loadPractices(root)                      the shipped list (harness/dev-practices.json), then the studio's own from
 *                                            studio/game.json `practices`: { "add": [practice...], "drop": ["id", ...] }
 *   practicesFor({ list, task })             the practices that apply to task { title, lanePaths, track }, at most 8
 *   practicesSection({ practices, maxChars }) the markdown section appended to a builder's brief
 *   briefPracticeSection({ taskId, title })  what the brief composer calls: loads, selects and renders for one task
 * A practice applies when one of its when.paths matches a lane path or one of its when.words is in the title, and
 * its when.track matches ('engine' for an engine:<x> track, else 'studio'). One with no paths and no words applies to
 * every task of its track. Studio config is read once per call; a bad added practice is skipped and named in notes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { trackOf, laneOf, laneList } from './task-hold.mjs';

const MAX_PRACTICES = 8;
const HEADING = '## Standard practice (do these as part of the task)';
const CLOSING = 'If one does not apply to this change, say so in your hand-in note in one line; do not skip it silently.';
const ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const TRACKS = new Set(['engine', 'studio', 'any']);

const regexOk = (src) => {
  try {
    new RegExp(src);
    return true;
  } catch {
    return false;
  }
};

/** Why a practice is not usable, or null when it is well formed. */
function badPractice(p) {
  if (!p || typeof p !== 'object') return 'not an object';
  if (typeof p.id !== 'string' || !ID.test(p.id)) return 'id is not kebab-case';
  if (typeof p.say !== 'string' || !p.say.trim() || p.say.length > 160) return `${p.id}: say must be 1 to 160 characters`;
  if (typeof p.check !== 'string' || !p.check.trim() || p.check.length > 120) return `${p.id}: check must be 1 to 120 characters`;
  const w = p.when ?? {};
  if (typeof w !== 'object' || Array.isArray(w)) return `${p.id}: when must be an object`;
  if (w.track !== undefined && !TRACKS.has(w.track)) return `${p.id}: when.track must be engine, studio or any`;
  for (const key of ['paths', 'words']) {
    const v = w[key];
    const listOk = Array.isArray(v) && v.every((x) => typeof x === 'string');
    if (v !== undefined && !listOk) return `${p.id}: when.${key} must be a list of strings`;
  }
  if ((w.paths || []).some((src) => !regexOk(src))) return `${p.id}: a when.paths regex does not compile`;
  return null;
}

const readJsonFile = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
};

/** The shipped practices, then the studio's: { list, notes }. A bad studio entry is skipped and named in notes. */
export function loadPractices(root = REPO_ROOT) {
  const notes = [];
  const shipped = readJsonFile(path.join(root, 'harness', 'dev-practices.json'));
  let list = Array.isArray(shipped) ? [...shipped] : [];
  if (!Array.isArray(shipped)) notes.push('harness/dev-practices.json is missing or not a list: no shipped practices');
  const game = readJsonFile(path.join(root, 'studio', 'game.json'));
  const mine = game && typeof game === 'object' ? game.practices : undefined;
  if (mine === undefined) return { list, notes };
  if (!mine || typeof mine !== 'object' || Array.isArray(mine)) {
    return { list, notes: [...notes, 'studio/game.json practices must be an object'] };
  }
  for (const id of Array.isArray(mine.drop) ? mine.drop : []) {
    const at = list.findIndex((p) => p.id === id);
    if (at < 0) notes.push(`drop: no practice "${id}"`);
    else list.splice(at, 1);
  }
  for (const p of Array.isArray(mine.add) ? mine.add : []) {
    const why = badPractice(p);
    if (why) {
      notes.push(`add skipped: ${why}`);
      continue;
    }
    const at = list.findIndex((x) => x.id === p.id);
    if (at >= 0) list[at] = p;
    else list = [...list, p];
  }
  return { list, notes };
}

/** The practices that apply to a task, in the list's order, at most 8 (matched ones first when more apply). */
export function practicesFor({ list = [], task = {} } = {}) {
  const track = /^engine(:|$)/.test(String(task.track || '')) ? 'engine' : 'studio';
  const lanes = (task.lanePaths || []).map((p) => String(p).replace(/\\/g, '/'));
  const words = new Set(String(task.title || '').toLowerCase().match(/[a-z0-9]+/g) || []);
  const hits = [];
  list.forEach((p, i) => {
    const w = p.when || {};
    if (w.track && w.track !== 'any' && w.track !== track) return;
    const paths = w.paths || [];
    const ws = w.words || [];
    if (!paths.length && !ws.length) return hits.push({ i, matched: false });
    const pathHit = paths.some((src) => regexOk(src) && lanes.some((l) => new RegExp(src).test(l)));
    if (pathHit || ws.some((x) => words.has(String(x).toLowerCase()))) hits.push({ i, matched: true });
  });
  const chosen = hits.length <= MAX_PRACTICES
    ? hits
    : [...hits.filter((h) => h.matched), ...hits.filter((h) => !h.matched)].slice(0, MAX_PRACTICES);
  return chosen.sort((a, b) => a.i - b.i).map((h) => list[h.i]);
}

/** The brief section: heading, one bullet per practice, closing line. Whole bullets are dropped from the end to fit. */
export function practicesSection({ practices = [], maxChars = 1400 } = {}) {
  let bullets = practices.map((p) => `- ${p.say} Show it: ${p.check}`);
  const build = () => [HEADING, '', ...bullets, '', CLOSING].join('\n');
  while (bullets.length && build().length > maxChars) bullets = bullets.slice(0, -1);
  return bullets.length ? build() + '\n' : '';
}

/** For the brief composer: the section for one task, read from the board (its track and lane). '' when none applies. */
export function briefPracticeSection({ taskId, title = '', root = REPO_ROOT, maxChars = 1400 } = {}) {
  const { list } = loadPractices(root);
  const task = { title, track: trackOf(taskId), lanePaths: laneList(laneOf(taskId) || '') };
  return practicesSection({ practices: practicesFor({ list, task }), maxChars });
}
