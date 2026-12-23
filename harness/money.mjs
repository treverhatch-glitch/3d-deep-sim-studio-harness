/**
 * harness/money.mjs — what may still be spent. Three stops, asked before every session and every paid request:
 *   the day      studio/budget.json "dayUsd", "dayTokens" (or STUDIO_DAILY_USD, STUDIO_DAILY_TOKEN_CAP; off: none)
 *   a name       "caps": { "<tool or key name>": { "usd": 50, "since": "2026-12-01" } }: a tool or a paid service
 *   run out      a tool that said its limit is reached rests until the time it named (an hour when it named none)
 * Counted from the event log: agent.session.end and generator.paid events carry meta.costUsd. An unpriced session counts its tokens only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, readRecentEvents, STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { isOff, num, readJsonl } from './helpers.mjs';
import { mainRoot } from './main-root.mjs';

const OUT_FILE = path.join(STUDIO_STATE_DIR, 'tool-quota.json');
const CACHE_WEIGHT = 0.1; // a cache read costs about a tenth of a fresh token
const PAID = ['agent.session.end', 'generator.paid'];
export const budgetFile = (root = mainRoot()) => path.join(root, 'studio', 'budget.json');
export const readBudget = () => readJson(budgetFile(), {}) || {};
export const weightedTokens = (e) =>
  (Number(e?.tokensIn) || 0) + (Number(e?.tokensOut) || 0) + (Number(e?.meta?.cacheRead) || 0) * CACHE_WEIGHT;
const midnight = (now) => new Date(now).setHours(0, 0, 0, 0);
const usdOf = (e) => Number(e?.meta?.costUsd) || 0;

/** { usd, tokens } since a time; name: only this tool's or key's. */
export function spent({ since = midnight(Date.now()), name = '', events = readRecentEvents(50000) } = {}) {
  const mine = events.filter(
    (e) =>
      PAID.includes(e.type) &&
      Date.parse(e.ts) >= since &&
      (!name || [e.meta?.tool, e.meta?.service, ...(e.meta?.keys || [])].includes(name)),
  );
  return {
    usd: Math.round(mine.reduce((t, e) => t + usdOf(e), 0) * 100) / 100,
    tokens: Math.round(mine.reduce((t, e) => t + weightedTokens(e), 0)),
  };
}
export function dayLimits(env = process.env, b = readBudget()) {
  const one = (v, d) => (isOff(v) || String(v).trim() === '0' ? 0 : num(v, d));
  return { usd: one(env.STUDIO_DAILY_USD, b.dayUsd ?? 25), tokens: one(env.STUDIO_DAILY_TOKEN_CAP, b.dayTokens ?? 50000000) };
}

/** When a tool that ran out may be asked again, or null. */
export const outUntil = (tool, now = Date.now()) => {
  const m = readJson(OUT_FILE, {})[tool];
  return m && Date.parse(m.until) > now ? m : null;
};
const LIMIT =
  /usage limit|rate.?limit|quota|insufficient (?:credit|balance|funds)|credit balance is too low|too many requests|\b429\b|overloaded/i;
/** Did this output say the tool has run out? It then rests until the reset it names, else an hour. '' or its line. */
export function noteRunOut(tool, text, now = Date.now()) {
  const line =
    String(text || '')
      .split('\n')
      .findLast((l) => LIMIT.test(l) && !/"type":"(?:user|tool_result)"/.test(l))
      ?.trim()
      .slice(0, 300) || '';
  if (!line) return '';
  const epoch = /\b(1[6-9]\d{8})\b/.exec(line)?.[1];
  const clock = /reset[s]?(?: at)?\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)?/i.exec(line);
  let until = epoch ? Number(epoch) * 1000 : now + 3600000;
  if (!epoch && clock) {
    const h = (Number(clock[1]) % 12) + (/pm/i.test(clock[3] || '') ? 12 : 0) + (!clock[3] && Number(clock[1]) >= 12 ? 12 : 0);
    until = new Date(now).setHours(h, Number(clock[2] || 0), 0, 0);
    if (until <= now) until += 86400000;
  }
  writeJson(OUT_FILE, { ...readJson(OUT_FILE, {}), [tool]: { until: new Date(until).toISOString(), why: line } });
  emitEvent({
    type: 'budget.exhausted',
    agent: 'budget',
    to: 'human',
    status: 'warn',
    msg: `${tool} ran out: ${line}. Nothing starts on it until ${new Date(until).toISOString()}`,
  });
  return line;
}
export const clearRunOut = (tool) => {
  const all = readJson(OUT_FILE, {});
  if (all[tool]) {
    delete all[tool];
    writeJson(OUT_FILE, all);
  }
};

/** '' or why nothing more may be spent on these names (a tool, a key, a service). addUsd: what the next step costs. */
export function spendStop(names = [], { now = Date.now(), addUsd = 0, env = process.env } = {}) {
  const b = readBudget();
  const day = dayLimits(env, b);
  const events = readRecentEvents(50000);
  const today = spent({ since: midnight(now), events });
  const usd = (x) => `$${x.toFixed(2)}`;
  if (day.usd && today.usd + addUsd > day.usd)
    return `today's budget is ${usd(day.usd)}: ${usd(today.usd)} is spent${addUsd ? ` and this would cost ${usd(addUsd)}` : ''} (studio/budget.json dayUsd)`;
  if (day.tokens && today.tokens >= day.tokens)
    return `today's ${day.tokens.toLocaleString('en-US')} tokens are used (studio/budget.json dayTokens)`;
  for (const n of names.filter(Boolean)) {
    const cap = b.caps?.[n];
    if (cap?.usd) {
      const s = spent({ since: Date.parse(cap.since) || 0, name: n, events });
      if (s.usd + addUsd > cap.usd)
        return `${n} may cost ${usd(cap.usd)}${cap.since ? ` since ${cap.since}` : ''}: ${usd(s.usd)} is spent${addUsd ? ` and this would cost ${usd(addUsd)}` : ''} (studio/budget.json caps)`;
    }
    const out = outUntil(n, now);
    if (out) return `${n} ran out until ${out.until}: ${out.why}`;
  }
  return '';
}
const paidLog = (root) => path.join(root, '.studio', 'paid.jsonl');
/** The paid requests of a studio, oldest first: [{ at, service, what, model, costUsd, asset, by, … }]. */
export const readPaid = ({ root = mainRoot(), since = 0 } = {}) =>
  (readJsonl(paidLog(root)) || []).filter((p) => Date.parse(p.at) >= since);
/** A paid request the service accepted: one line, and one event, so every total and every day's limit knows it. costUsd null: no price. */
export function recordPaid({
  root = mainRoot(),
  service,
  what,
  costUsd = null,
  by = process.env.STUDIO_LOCK_OWNER || 'studio',
  at = Date.now(),
  ...more
}) {
  const line = { at: new Date(at).toISOString(), service, what, costUsd, by, ...more };
  fs.mkdirSync(path.dirname(paidLog(root)), { recursive: true });
  fs.appendFileSync(paidLog(root), `${JSON.stringify(line)}\n`);
  if (path.resolve(root) === path.resolve(mainRoot()))
    emitEvent({
      type: 'generator.paid',
      agent: by,
      msg: `${service}: ${what} (${costUsd === null ? 'price unknown' : `$${costUsd.toFixed(3)}`})`,
      meta: { ...more, service, costUsd },
    });
}
