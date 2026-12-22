/** qa/stage-faults/config-kickoff.mjs — one planted fault for each guard a session start passes (kickoffGuard). */
import fs from 'node:fs';
import path from 'node:path';
import { kickoffGuard } from '../../harness/pipelines/config-kickoff/core.mjs';

export function faults({ tmp }) {
  let n = 0;
  /** A studio with this game.json and these files; the rows of a start for `task` in it. */
  const start = (game, { task = { id: 'T-1', role: 'builder', title: 'Watering can' }, files = {} } = {}) => {
    const root = path.join(tmp, `s${n += 1}`);
    for (const [rel, body] of Object.entries({ 'studio/game.json': game, ...files })) {
      fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
      fs.writeFileSync(path.join(root, rel), JSON.stringify(body));
    }
    return kickoffGuard({ root, task, role: task.role, emit: () => {} }).stages;
  };
  const visual = { task: { id: 'T-2', role: 'artist', title: 'The garden scene', tags: ['visual'] } };
  const lookOff = { visual: { lookRubricId: null } };
  return [
    { stage: 'schema', what: 'a setting with a value nobody can mean', says: /dimension/, bad: () => start({ dimension: '4d' }), good: () => start({ dimension: '3d' }) },
    { stage: 'bible', what: 'a build while the version 2 Bible is not signed', says: /bible_unsigned/,
      bad: () => start({}, { files: { 'studio/bible/bible.json': { version: 2 } } }), good: () => start({}) },
    { stage: 'style-lock', what: 'visual work before a look is locked', says: /style_lock_missing/, bad: () => start(lookOff, visual), good: () => start(lookOff) },
  ];
}
