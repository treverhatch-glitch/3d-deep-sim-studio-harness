/**
 * harness/ask-escalate.mjs — an agent's question nobody answers (3.51 (e)).
 * An agent.ask from an agent to the Producer with no answer after 30 minutes is posted once to the Studio Status
 * (the Communicator's next post) naming the overseer (studio/overseer.json "agent"), with one ask.escalated event.
 * An answer is any later event sent to the asker, or one on the asked task by someone else who is not the harness.
 * The harness's own asks (harness/ask-post.mjs) are not counted. The Line Producer counts the unanswered asks that
 * block a P0 or a chain-breaker. The watchdog pass runs escalateAsks. State: .studio/ask-escalation.json (3.70).
 */
import path from 'node:path';
import { boardRoot, emitEvent, readRecentEvents } from './event.mjs';
import { readJson } from './fsafe.mjs';
import { escalationPass, taskOverAt } from './ask-escalate-pass.mjs';
import { queueNotice } from './comm-notice.mjs';
import { overseerSettings } from './config-schemas/overseer.mjs';

const MIN = 60000;
const HARNESS = /^(harness|launcher|line-producer|watchdog|supervisor|train|watch|communicator|director-flow)$/i;

/** The asks to the Producer unanswered after overseer.askAfterMin (30) minutes: [{ agent, task, ts, msg, ageMin }], oldest first. */
export function unansweredAsks(events = [], now = Date.now(), { afterMin = overseerSettings(boardRoot()).askAfterMin } = {}) {
  const out = [];
  events.forEach((e, i) => {
    if (e?.type !== 'agent.ask' || !/^producer/i.test(String(e.to || ''))) return;
    if (e.meta?.ask || HARNESS.test(String(e.agent || ''))) return;
    const at = Date.parse(e.ts || '');
    if (!(now - at >= afterMin * MIN)) return;
    const answered = events.slice(i + 1).some((x) => x.to === e.agent
      || (e.task && x.task === e.task && x.agent && x.agent !== e.agent && !HARNESS.test(String(x.agent))));
    if (answered) return;
    const ageMin = Math.round((now - at) / MIN);
    out.push({ agent: e.agent, task: e.task || null, ts: e.ts, msg: String(e.msg || '').slice(0, 200), ageMin });
  });
  return out;
}

/** The overseer's name from studio/overseer.json ("agent"), else the words "the overseer". */
const overseerName = () => String(readJson(path.join(boardRoot(), 'studio', 'overseer.json'), {})?.agent || '').trim()
  || 'the overseer';

/** One pass of the escalation (harness/ask-escalate-pass.mjs: a summary on the first run, a cap per hour, one notice per ask). */
export function escalateAsks({ events = null, now = Date.now(), deps = {} } = {}) {
  const root = deps.root || boardRoot();
  const evs = events || readRecentEvents(20000);
  const ctx = { root, file: deps.file || path.join(root, '.studio', 'ask-escalation.json'), emit: deps.emit || emitEvent,
    notice: deps.notice || ((n) => queueNotice(n)), who: deps.overseer || overseerName(), taskOver: deps.taskOver || taskOverAt(root) };
  return escalationPass({ asks: unansweredAsks(evs, now, { afterMin: overseerSettings(root).askAfterMin }), events: evs, now, ctx });
}

/**
 * The Line Producer's line for the unanswered asks that block a P0 or a chain-breaker (tasks: its rows; cbs: its
 * chain-breakers), or '' for none.
 */
export function blockingAsksLine(asks = [], tasks = [], cbs = []) {
  const pri = new Map(tasks.map((t) => [t.id, String(t.priority || '')]));
  const chain = new Set(cbs.map((c) => c.task));
  const hit = asks.filter((a) => a.task && (pri.get(a.task) === 'P0' || chain.has(a.task)));
  if (!hit.length) return '';
  const list = hit.slice(0, 4).map((a) => `${a.task} (${a.agent}, ${a.ageMin} min)`).join(', ');
  const one = hit.length === 1;
  return `${hit.length} unanswered ask${one ? '' : 's'} to the Producer block${one ? 's' : ''} a P0 or a chain-breaker: ${list}`;
}
