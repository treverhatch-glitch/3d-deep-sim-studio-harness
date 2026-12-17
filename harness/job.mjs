/**
 * harness/job.mjs — the command line of program jobs (harness/job-queue.mjs): one-off heavy runs that the daemon
 * starts detached from every session, under the same RAM budget and machine:heavy lock as trains.
 *   npm run job -- <kind> [--note "<why>"] [--by <name>] [--json]   queue a job of a studio/game.json jobs.<kind>
 *   npm run job -- list [--json]                                     every job: state, wait reason, exit, log
 *   npm run job -- cancel <id> [--by <name>]                         drop a queued job, or stop a running one by its pid
 * The result goes to stdout (one JSON object with --json); notes go to stderr. Exit 0 done, 1 refused, 2 usage.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, actor } from './event.mjs';
import { flagOf } from './helpers.mjs';
import { enqueue, cancelJob, readQueue, jobsConfig } from './job-queue.mjs';

const USAGE = 'Usage: npm run job -- <kind> [--note "<why>"] | list | cancel <id>   (kinds: studio/game.json jobs.<kind>)';

/** One line per job, newest last. */
export function listLines(jobs, now = Date.now()) {
  if (!jobs.length) return ['No jobs.'];
  return jobs.map((j) => {
    const age = j.startedAt ? ` since ${String(j.startedAt).slice(11, 16)} UTC` : '';
    const tail = j.state === 'queued' ? `waits: ${j.wait?.why || 'the next daemon tick'}`
      : j.endedAt ? `exit ${j.code ?? 'none'}${j.why ? `: ${j.why}` : ''}` : `pid ${j.pid || '?'}${age}`;
    return `${j.id}  ${j.kind}  ${j.state}  ${tail}  (log ${j.log})`.slice(0, 400);
  }).concat(jobs.some((j) => j.state === 'queued') ? [`(${new Date(now).toISOString().slice(11, 16)} UTC)`] : []);
}

/** Runs one command line; returns the exit code. */
export async function jobCli(argv = process.argv.slice(2), { root = REPO_ROOT } = {}) {
  const flag = flagOf(argv);
  const json = argv.includes('--json');
  const out = (r, lines) => { console.log(json ? JSON.stringify(r) : lines.join('\n')); };
  const [cmd, arg] = argv.filter((a, i) => !a.startsWith('--') && !['--note', '--by'].includes(argv[i - 1]));
  if (!cmd || cmd === 'help') { console.error(USAGE); return 2; }
  if (cmd === 'list') {
    const jobs = readQueue(root);
    out({ jobs, off: jobsConfig(root).off }, listLines(jobs));
    return 0;
  }
  if (cmd === 'cancel') {
    if (!arg) { console.error(USAGE); return 2; }
    const r = cancelJob({ root, id: arg, by: flag('by') || actor() });
    if (!r.ok) { console.error(`[job] ${r.why}`); return 1; }
    out(r, [`[job] ${arg}: ${r.job.why}`]);
    return 0;
  }
  const r = enqueue({ root, kind: cmd, note: flag('note') || '', by: flag('by') || actor() });
  if (!r.ok) { console.error(`[job] ${r.why}`); return 1; }
  out(r, [`[job] queued ${r.job.id} (${cmd}); ${r.behind.length ? `behind ${r.behind.join(', ')}; ` : ''}${r.why}`]);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  (async () => {
    const { heavyRoot } = await import('./heavy.mjs');
    process.exit(await jobCli(process.argv.slice(2), { root: await heavyRoot() }));
  })();
}
