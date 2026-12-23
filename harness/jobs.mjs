/** harness/jobs.mjs — one event for every long job that ends (a verify, a train, an editor run), in one shape, so whoever waits for "a job" need not know which. */
import { emitEvent } from './event.mjs';

export const jobDone = ({
  kind,
  id = null,
  code = null,
  result = null,
  ms = null,
  tail = '',
  log = null,
  task = null,
  agent = null,
  extra = {},
}) =>
  emitEvent({
    type: 'job.done',
    agent: agent || process.env.STUDIO_LOCK_OWNER || 'studio',
    task: task || undefined,
    status: code === 0 ? 'ok' : 'warn',
    durationMs: ms,
    msg: `${kind}${id ? ` ${id}` : ''}: ${result ?? `exit ${code}`}${tail ? `: ${String(tail).trim().split('\n').slice(-3).join(' ').slice(0, 400)}` : ''}`,
    meta: { ...extra, kind, id, code, result, ms, log },
  });
