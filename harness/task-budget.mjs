/**
 * harness/task-budget.mjs — what one task may cost before somebody looks at it: sessions, tokens and dollars, counted since it was
 * added, reopened or taken up again. studio/budget.json "task": { "sessions": 6, "tokens": 20000000, "usd": 15 }; 0 takes one away.
 */
import { emitEvent, readRecentEvents } from './event.mjs';
import { readBudget, weightedTokens } from './money.mjs';
import { setHold } from './task-hold.mjs';

const FRESH = ['task.added', 'task.reopened', 'task.unparked'];
export const taskLimits = (b = readBudget()) => ({ sessions: 6, tokens: 20000000, usd: 15, ...(b.task || {}) });

export function taskSpend(id, events = readRecentEvents(50000)) {
  const since = Math.max(0, ...events.filter((e) => e.task === id && FRESH.includes(e.type)).map((e) => Date.parse(e.ts)));
  const mine = events.filter((e) => e.type === 'agent.session.end' && e.task === id && Date.parse(e.ts) >= since);
  return {
    sessions: mine.length,
    tokens: mine.reduce((t, e) => t + weightedTokens(e), 0),
    usd: mine.reduce((t, e) => t + (Number(e.meta?.costUsd) || 0), 0),
  };
}
/** { over, why }. */
export function overBudget(id, { events } = {}) {
  const lim = taskLimits();
  const s = taskSpend(id, events);
  const say = [
    lim.sessions && s.sessions >= lim.sessions && `${s.sessions} sessions worked on it`,
    lim.tokens && s.tokens >= lim.tokens && `${Math.round(s.tokens / 1e6)} million tokens went into it`,
    lim.usd && s.usd >= lim.usd && `it cost $${s.usd.toFixed(2)}`,
  ].filter(Boolean);
  return { over: say.length > 0, why: say.length ? `its budget is used: ${say.join(', ')} (studio/budget.json task)` : '', spend: s };
}
/** Park a task that is over its budget for the Producer. Why, or ''. */
export function stopIfOverBudget(id) {
  const b = overBudget(id);
  if (!b.over) return '';
  setHold(id, { parked: { by: 'budget', why: b.why, at: new Date().toISOString(), budget: true } });
  emitEvent({
    type: 'task.budget',
    agent: 'budget',
    to: 'producer',
    task: id,
    status: 'blocked',
    msg: `${id} is parked: ${b.why}. Split it, change it, or npm run task -- unpark ${id} --by <name>`,
    meta: b.spend,
  });
  return b.why;
}
