/**
 * harness/brief.mjs — a task's brief, .studio/briefs/<ID>.md: everything an agent needs to start, on one page, so it does not read
 * the repository to find it. Written by a script when the task is claimed; no model, no tokens.
 */
import fs from 'node:fs';
import path from 'node:path';
import { checkDone, doneMeans, taskType } from './done-check.mjs';
import { engineLaneDir } from './engine-lane.mjs';
import { engineFolder, engineTask } from './engine-tracks.mjs';
import { readBible } from './bible.mjs';
import { recallFixes } from './error-memory.mjs';
import { emitEvent, readRecentEvents, STUDIO_STATE_DIR } from './event.mjs';
import { writeAtomic } from './fsafe.mjs';
import { gitText, relPosix } from './helpers.mjs';
import { parseNextQueue } from './board.mjs';
import { laneOf, readHolds } from './task-hold.mjs';
import { untrustedBlock } from './untrusted.mjs';
import { mainRoot } from './main-root.mjs';

const NOTES_MAX = 4000;
/** The code the lane or the title names, newest changes first: where to look. */
function filesFor(task, lane, root) {
  const named = [...String(task.title).matchAll(/[\w./-]+\.(?:cs|mjs|js|json|md|unity|prefab|asset)\b/g)].map((m) => m[0]);
  const dirs = (lane || '').split(',').filter(Boolean);
  const recent = dirs.length
    ? gitText(root, 'log', '-n', '30', '--name-only', '--format=', '--', ...dirs)
        .split('\n')
        .filter(Boolean)
    : [];
  return [...new Set([...named, ...recent])].slice(0, 12);
}
/** What the game wants of it: the pillar or layer it serves, in the Bible's own words. */
function aimOf(meta) {
  const b = readBible();
  if (!b) return '';
  const [, kind, name] = /^(pillar|layer):(.+)$/i.exec(meta.serves || '') || [];
  const pillar = kind === 'pillar' && (b.pillars || []).find((p) => p.name.toLowerCase().startsWith(name.trim().toLowerCase()));
  return [
    b.answers?.fantasy && `The game: ${b.answers.fantasy}`,
    pillar && `This serves the pillar "${pillar.name}"${pillar.means ? `: ${pillar.means}` : ''}.`,
    kind === 'layer' && `This is part of the layer "${name.trim()}".`,
  ]
    .filter(Boolean)
    .join('\n');
}

/** The brief's text. */
export function buildBrief(task, { agent = '<you>', root = mainRoot() } = {}) {
  const events = readRecentEvents(50000);
  const meta = events.findLast((e) => e.type === 'task.added' && e.task === task.id)?.meta || {};
  const lane = laneOf(task.id, events);
  const engine = engineTask(task.id);
  const folder = engine && engineFolder(engine.engine);
  const own = engineLaneDir(task.id, root);
  const copy = fs.existsSync(own) ? relPosix(root, own) : '';
  const check = checkDone(task);
  const notesFile = path.join(root, 'studio', 'handoffs', `${task.id}.md`);
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').slice(-NOTES_MAX) : '';
  const files = filesFor(task, lane, root);
  const fixes = recallFixes(task.id);
  // What it waited for: a question's answer stands in the title of the finished task.
  const after = readHolds()[task.id]?.after || [];
  const before = parseNextQueue().done.filter((t) => after.includes(t.id));
  const part = (h, body) => (body ? `## ${h}\n${body}\n` : '');
  return [
    `# ${task.id}: ${task.title}\n`,
    part(
      'What it is',
      [
        `A ${taskType(task)} task (${task.priority}) for a ${task.role}.${meta.why ? ` Why: ${meta.why}` : ''}`,
        meta.scope && `Scope: ${meta.scope}`,
        aimOf(meta),
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    part(
      'Where',
      [
        lane && `Edit only under: ${lane}`,
        engine &&
          `The game's project: ${folder ? relPosix(root, folder) : engine.engine}${engine.branch ? `, branch ${engine.branch}` : ''}${copy ? `; work and commit in ${copy}.\nIts rules: npm run engine -- sim ${copy}\nIts recorded games: node harness/sim-gates.mjs golden ${copy}` : ''}`,
        files.length && `Look first at:\n${files.map((f) => `- ${f}`).join('\n')}`,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    part(
      'Done means',
      [
        // The game's own checks run on the train; the studio's verify says nothing about its branch.
        engine ? 'the work is committed on its branch; the train that lands it runs every check of the game' : doneMeans(task),
        ...(check.checks || []).filter((c) => !c.ok || !engine).map((c) => `- ${c.label}`),
        `Then: npm run task -- done ${task.id} --agent ${agent}`,
      ]
        .filter(Boolean)
        .join('\n'),
    ),
    part('Before this came', before.map((t) => `- ${t.id}: ${t.title}`).join('\n')),
    part('Seen before', fixes.map((f) => `- ${f}`).join('\n')),
    notes && untrustedBlock([{ label: `Notes of whoever worked on it before (studio/handoffs/${task.id}.md), newest last`, text: notes }]),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Write it. { file } relative to the studio, or null for a task that is not there. */
export function writeBrief(task, agent = null) {
  const file = path.join(STUDIO_STATE_DIR, 'briefs', `${task.id}.md`);
  const text = buildBrief(task, { agent: agent || '<you>' });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  writeAtomic(file, `${text.trim()}\n`);
  emitEvent({
    type: 'brief.written',
    agent: agent || 'studio',
    task: task.id,
    msg: `Brief for ${task.id}: ${text.split(/\s+/).length} words`,
  });
  return { file: `.studio/briefs/${task.id}.md` };
}
