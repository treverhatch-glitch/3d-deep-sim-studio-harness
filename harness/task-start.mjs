/**
 * harness/task-start.mjs — `npm run task -- start <ID>`: the task is claimed, work on the game gets its folder and branch, and the brief
 * names them. A session of the launcher (harness/session.mjs) comes with its folder made.
 */
import fs from 'node:fs';
import path from 'node:path';
import { engineLane } from './engine-lane.mjs';
import { diskWarning } from './machine.mjs';
import { mainRoot } from './main-root.mjs';
import { startTask } from './board.mjs';

/** The text for the agent. no(message) ends the command with a reason. */
export async function startHere(id, agent, flags, no) {
  const model = (typeof flags.model === 'string' && flags.model) || process.env.STUDIO_AGENT_MODEL || null;
  const claim = (dryRun) => {
    const r = startTask(id, agent, { model, force: Boolean(flags.force), dryRun });
    if (!r) no(`${id} is not on the board as open work.`);
    if (r.error) no(r.message);
    return r;
  };
  const dry = Boolean(flags['dry-run']);
  claim(true);
  // Before the claim, so that the brief can name them and nobody holds a task with no folder to work in.
  const copy = dry || process.env.STUDIO_ENGINE_LANE_DIR ? null : engineLane(id, { agent });
  if (copy?.error) no(`${id} was not started, there is no folder to work in: ${copy.error}`);
  const r = claim(dry);
  const disk = await diskWarning();
  if (disk) console.error(`Warning: ${disk}.`);
  if (flags.json || r.dryRun) return JSON.stringify(r, null, 2);
  const carried = r.carried ? `\nWhat an earlier session committed is on your branch: ${JSON.stringify(r.carried)}` : '';
  const brief = fs.readFileSync(path.join(mainRoot(), r.brief), 'utf8');
  return `${id} is yours, ${agent}.${carried}\n${copy ? `\n${copy.note}\n` : ''}\n${brief}`;
}
