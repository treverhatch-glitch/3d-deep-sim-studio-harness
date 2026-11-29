#!/usr/bin/env node
/**
 * harness/owner-page.mjs — `npm run page`: ONE page, at most 60 lines, for a person who has two minutes.
 * What landed in 24 h, what waits for you, what is wrong, the trains now, work outside the harness (only when there is
 * some: harness/outside.mjs), what it cost, three commands to try next.
 * It only composes what the status commands already compute (communicator commFacts and alertsNow, landings, the digest's
 * needsPerson, heartbeat, the known reds, the upgrade trial, the spend lines); nothing is collected a second way.
 * A section with nothing to say says "nothing". A source that cannot be read is skipped.
 *   npm run page [--post [--dry-run]] [--root <folder>]   --post sends it through the report road (STUDIO_REPORT_WEBHOOK)
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardRoot, readRecentEvents } from './event.mjs';
import { landings, landedMeasure } from './landings.mjs';
import { trialLines } from './upgrade-trial.mjs';

export const PAGE_MAX_LINES = 60;
const DAY = 86400000;
const NEXT = ['npm run ask   (answer what waits for you)', 'npm run task -- train status   (the trains, one by one)', 'npm run harness-health -- --brief   (the checks, and what is off target)'];
const cut = (s, n = 110) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ago = (ms) => { const m = Math.max(0, Math.round(ms / 60000)); return m < 90 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`; };
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16);
const safe = async (fn, fallback) => { try { return await fn(); } catch { return fallback; } };

/** The page's data, one source at a time: { landed, waits, wrong, trains, outside, cost }, each a list of lines. */
export async function pageFacts({ root = boardRoot(), now = Date.now() } = {}) {
  const events = readRecentEvents(20000);
  const comm = await safe(() => import('./communicator.mjs'), null);
  const f = comm ? await safe(() => comm.commFacts({ root, now, deps: { events } }), null) : null;
  const landed = [];
  const measure = landedMeasure(events);
  const items = new Map();
  for (const l of landings(events, measure, { since: now - DAY })) items.set(l.task, l);
  if (items.size) {
    const rows = [...items.values()].sort((a, b) => b.at - a.at);
    const by = (k) => rows.filter((r) => r.kind === k).length;
    const titles = await safe(async () => (await import('./brief-status.mjs')).boardTitles(root), {});
    landed.push(`${rows.length} ${measure === 'closed' ? 'closed' : 'landed'}${measure === 'closed' ? '' : ` (web ${by('web')}, engine ${by('engine')})`}; the newest ${Math.min(5, rows.length)}:`);
    for (const r of rows.slice(0, 5)) landed.push(`  ${r.task}${r.engine ? ` (${r.engine})` : ''} ${cut(titles[r.task] || '', 80)}`.trimEnd());
  }
  const waits = [];
  for (const a of (f?.asks || []).slice(0, 3)) waits.push(`${a.id} waited ${ago(now - (Date.parse(a.at) || now))}: "${cut(a.question, 80)}"`);
  if ((f?.asks || []).length > 3) waits.push(`and ${f.asks.length - 3} more open asks`);
  for (const n of (f?.needs || []).filter((x) => !(x.kind === 'bible' && /^\d+ (open question|ask)/.test(x.line))).slice(0, 4)) waits.push(cut(n.line));
  waits.push(...trialLines(root).filter((l) => /^FAILED/.test(l)).map((l) => cut(l, 160)));
  const wrong = [];
  if (f && comm) wrong.push(...(await safe(() => comm.alertsNow(f), [])).slice(0, 4).map((a) => `Alert: ${cut(a.text)}`));
  const et = await safe(() => import('./engine-target-red.mjs'), null);
  for (const e of f?.engines || []) { const l = et?.targetRedLine(root, e.engine); if (l) wrong.push(l); }
  const kr = await safe(async () => (await import('./known-red.mjs')).knownRedLine(root), '');
  if (kr) wrong.push(cut(kr, 140));
  for (const r of await safe(async () => (await import('./heartbeat.mjs')).status({ root, now, events }), [])) if (/silent/.test(r.text)) wrong.push(`Overseer: ${r.text}`);
  const disk = await safe(async () => (await import('./machine.mjs')).diskBudget({ root }), null);
  if (disk?.low && !wrong.some((w) => /disk/i.test(w))) wrong.push(cut(disk.why));
  for (const b of f?.blockers || []) if (b.kind === 'quota') wrong.push(`Quota: ${cut(b.text)}`);
  const trains = await trainLines({ root, f, now });
  const outside = await safe(async () => (await import('./outside.mjs')).ledgerLines({ root, now, max: 8 }), []);
  const cost = await safe(async () => {
    const lines = (await import('./spend-budget.mjs')).spendLines({ events });
    const budgets = lines.filter((l) => /^Spend budget\b(?!s)/.test(l)).slice(0, 2).map((l) => cut(l, 150));
    return budgets.length ? budgets : f?.api ? [`${f.api.usd} at API prices over ${f.api.sessions} session(s) since the supervisor started.`] : [];
  }, []);
  return { landed, waits, wrong, trains, outside, cost };
}

/** The web train and each engine's train: running (step, expected finish) and queued (how many, the oldest wait). */
async function trainLines({ root, f, now }) {
  const out = [];
  const ts = await safe(() => import('./train-status.mjs'), null);
  const web = f?.queue || [];
  const oldest = (q) => (q.length ? ` queued ${q.length}, the oldest waits ${ago(now - Math.min(...q.map((e) => Date.parse(e.at) || now)))}` : '');
  if (f?.train && ts) out.push(`web: ${cut(ts.trainStatusLine(f.train, { short: true }), 130)};${oldest(web) || ' nothing queued'}`);
  else if (web.length) out.push(`web: no train running;${oldest(web)}`);
  const ut = await safe(() => import('./unity-train.mjs'), null);
  const et = await safe(() => import('./engine-tracks.mjs'), null);
  for (const e of f?.engines || []) {
    const run = e.running ? ut?.runningUnityTrain(root, e.engine) : null;
    const q = ut?.readUnityQueue(root, e.engine) || [];
    if (!e.running && !q.length) continue;
    const mins = run ? et?.expectedMinutes(e.engine, { root })?.minutes : null;
    const at = run ? Date.parse(run.at) : NaN;
    out.push(`${e.label || e.engine}: ${run ? `running ${e.batch} branch(es)${mins && Number.isFinite(at) ? `, expected to finish about ${hhmm(at + mins * 60000)} UTC` : ''}` : 'no train running'};${oldest(q.filter((x) => !(run?.lanes || []).includes(x.task))) || ' nothing queued'}`);
  }
  return out;
}

/** The page as text, never more than PAGE_MAX_LINES lines. */
export async function pageText(opts = {}) {
  const now = opts.now ?? Date.now();
  const d = await pageFacts({ ...opts, now });
  const sect = (title, lines, room) => {
    const keep = lines.length > room ? [...lines.slice(0, room - 1), `…and ${lines.length - room + 1} more`] : lines;
    return [`${title}:`, ...(keep.length ? keep.map((l) => (l.startsWith('  ') ? l : `  ${l}`)) : ['  nothing'])];
  };
  const lines = [
    `Owner page, ${new Date(now).toISOString().slice(0, 16).replace('T', ' ')} UTC`,
    ...sect('Landed in the last 24 hours', d.landed, 7),
    ...sect('Waits for you', d.waits, 9),
    ...sect('What is wrong', d.wrong, 10),
    ...sect('Trains now', d.trains, 7),
    ...(d.outside.length ? sect('Outside the harness', d.outside, 8) : []),
    ...sect('What it cost', d.cost, 3),
    ...sect('Look next', NEXT, 3),
  ];
  return `${lines.slice(0, PAGE_MAX_LINES).join('\n')}\n`;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const a = process.argv.slice(2);
  const i = a.indexOf('--root');
  const root = i >= 0 && a[i + 1] ? path.resolve(a[i + 1]) : boardRoot();
  if (i >= 0 && !process.env.AGENT_EVENTS_FILE) process.env.AGENT_EVENTS_FILE = path.join(root, '.studio', 'events.jsonl');
  const go = async () => {
    if (!a.includes('--post')) { process.stdout.write(await pageText({ root })); return 0; }
    const r = await (await import('./report-post.mjs')).postReport({ what: 'page', root, dryRun: a.includes('--dry-run') });
    console.log(r.ok ? `[page] ${r.dryRun ? 'dry run: nothing was sent' : `posted to ${r.target}`}.` : `[page] not posted: ${r.why}`);
    return r.ok ? 0 : 1;
  };
  go().then((code) => process.exit(code), (e) => { console.error(`[page] failed: ${String(e?.message || e).slice(0, 200)}`); process.exit(1); });
}
