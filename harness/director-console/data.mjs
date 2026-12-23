/**
 * harness/director-console/data.mjs — what the console shows, read fresh from the studio's own records each time: nothing is
 * kept a second time here, and a source that cannot be read is said on the page, never left out.
 *   consoleState({ root, files }) -> { at, game, decide, floor, takes, look, tuning, cost, trouble }
 * files (a FileList) gives a picture an id: the page can only ask for a file this module has shown it.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { boardRoot } from '../event.mjs';
import { readJson } from '../fsafe.mjs';
import { cut, inside, mtimeMs, slash } from '../helpers.mjs';

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav' };
const DAY = 86400000;

/** The files of the studio that the page may ask for. */
export class FileList {
  constructor(root) { this.root = root; this.byId = new Map(); }
  add(file) {
    const abs = path.resolve(this.root, String(file || ''));
    const type = TYPES[path.extname(abs).toLowerCase()];
    if (!file || !type || !inside(abs, this.root) || !fs.existsSync(abs)) return null;
    const id = crypto.createHash('sha256').update(`${abs}|${mtimeMs(abs)}`).digest('hex').slice(0, 32);
    this.byId.set(id, { abs, type });
    return id;
  }
}

const act = (verb, label, o = {}) => ({ verb, label, ...o });
const THREE = [act('approve', 'Approve'), act('change', 'Request change', { note: 'What should change?' }),
  act('reject', 'Reject', { note: 'Why not? (optional)', optional: true })];

async function askCards() {
  const { waitingAsks, askDueAt } = await import('../ask.mjs');
  return waitingAsks().map((a) => {
    const due = askDueAt(a);
    const yesNo = !a.options?.length;
    return { key: `ask:${a.id}`, kind: 'question', title: a.question, detail: a.why || '', by: a.by, at: a.at,
      ...(due ? { due: new Date(due).toISOString(), fallback: a.default } : {}),
      actions: yesNo ? [act('approve', 'Yes'), act('change', 'Answer in words', { note: 'Your answer' }), act('reject', 'No')]
        : [...a.options.map((o) => act('option', o, { value: o, main: o === a.default })),
          act('change', 'Something else', { note: 'Your answer' })] };
  });
}

async function designCards({ root, files }) {
  const { waitingDesigns } = await import('../art.mjs');
  const asked = (d) => { const r = readJson(path.join(root, 'studio', 'art', 'refinery', `${path.basename(d.title)}.json`), null);
    return r?.design === d.id ? `"${r.prompt}"` : ''; };
  return waitingDesigns().map((d) => ({ key: `design:${d.id}`, kind: d.kind === 'style' ? 'style sheet' : 'asset', title: d.title,
    by: d.by, at: d.at,
    detail: [asked(d), d.round > 1 ? `round ${d.round}` : '', d.generated
      ? `made with ${d.generated.tool} ${d.generated.model || ''}`.trim() : d.licence, slash(d.file)].filter(Boolean).join(' · '),
    image: files.add(d.thumb || (d.image ? d.file : null)), sound: /\.wav$/i.test(d.file) ? files.add(d.file) : null, actions: THREE }));
}

async function forcedCards() {
  const { listPending } = await import('../pending-review.mjs');
  return listPending().map((i) => ({ key: `forced:${i.task}`, kind: 'work finished past a check',
    title: `${i.task} ${i.title || ''}`.trim(), by: i.by, at: i.at,
    detail: `It was closed although "${i.missing}" was missing: ${i.reason}`,
    actions: [act('approve', 'Accept it'), act('change', 'Send it back', { note: 'What is missing?' })] }));
}

async function heldCards() {
  const [{ readHolds }, { parseNextQueue }] = [await import('../task-hold.mjs'), await import('../task.mjs')];
  const q = parseNextQueue();
  const title = new Map([...q.inProgress, ...q.backlog].map((t) => [t.id, t.title]));
  return Object.entries(readHolds()).filter(([id, h]) => h.held && title.has(id))
    .map(([id, h]) => ({ key: `held:${id}`, kind: 'held back from landing',
    title: `${id} ${title.get(id)}`, by: h.held.by, at: h.held.at, detail: h.held.why || '',
    actions: [act('approve', 'Let it land'), act('reject', 'Drop the task', { note: 'Why? It is written on the task', confirm: true })] }));
}

/** What only a command can settle, such as the owner's signature: shown with the command, never as a button. */
async function commandLines({ root }) {
  const { needsPerson } = await import('../digest.mjs');
  return (await needsPerson({ root })).filter((n) => (n.kind === 'gate' || n.kind === 'bible') && !/^\d+ (open question|ask)/.test(n.line))
    .map((n) => cut(n.line, 240)); // the open questions have cards of their own
}

async function takesOf({ root, files }) {
  const { allSets } = await import('../takes.mjs');
  return allSets(root).slice(0, 8)
    .map((s) => ({ id: s.id, prompt: s.prompt, status: s.status, seed: s.seed, by: s.by, at: s.at, picked: s.picked || null,
    why: s.landWhy || '', left: s.left || [],
    takes: s.takes.map((v) => ({ key: v.key, direction: v.direction, status: v.status, says: v.says || '', why: v.why || v.shotsWhy
      || '', changed: v.changed || null,
      gates: v.gates || null, rulesChanged: v.rulesChanged || [], tokens: v.tokens || 0, costUsd: v.costUsd ?? null,
      shots: (v.shots || []).map((n) => ({ name: n.replace(/\.png$/, ''), id: files.add(path.join(s.home, 'shots', v.key, n)) })) })) }));
}

async function agentsOf({ root }) {
  const [{ sessions }, { allSets }] = [await import('../agent.mjs'), await import('../takes.mjs')];
  const takes = allSets(root).filter((s) => s.status === 'running').flatMap((s) => s.takes.filter((v) => v.status === 'working')
    .map((v) => ({ name: v.agent, role: 'builder', model: s.model, tool: s.tool, task: `${s.id}, take ${v.key}`, since: s.at })));
  const crew = sessions().filter((s) => s.running)
    .map((s) => ({ name: s.agent, role: s.role, model: s.model, tool: s.tool, task: s.task || null, since: s.startedAt }));
  return [...crew, ...takes];
}

async function buildsOf({ root }) {
  const { outcomeOf } = await import('../build-marks.mjs');
  const engines = readJson(path.join(root, 'studio', 'game.json'), {})?.engines || {};
  const rows = [];
  for (const [engine, e] of Object.entries(engines)) {
    const dir = typeof e?.builds?.dir === 'string' ? path.resolve(root, e.builds.dir) : null;
    if (!dir || !fs.existsSync(dir)) continue;
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory())) {
      rows.push({ engine, name: d.name, at: new Date(mtimeMs(path.join(dir, d.name))).toISOString(),
        outcome: outcomeOf(path.join(dir, d.name)) || 'not judged' });
    }
  }
  return rows.sort((a, b) => b.at.localeCompare(a.at)).slice(0, 8);
}

/** The newest record of each pipeline, and what it stopped at. */
async function recordsOf({ root }) {
  const top = path.join(root, '.studio', 'records');
  const rows = [];
  for (const domain of fs.existsSync(top) ? fs.readdirSync(top) : []) {
    const dir = path.join(top, domain);
    const newest = domain === 'outputs' || !fs.statSync(dir).isDirectory() ? null : fs.readdirSync(dir).filter((f) => f.endsWith('.json'))
      .map((f) => [f, mtimeMs(path.join(dir, f))]).sort((a, b) => b[1] - a[1])[0];
    const r = newest && readJson(path.join(dir, newest[0]));
    if (r) rows.push({ domain, key: r.key, verdict: r.verdict, at: r.at, stages: (r.stages || [])
      .map((s) => ({ id: s.id, status: s.status, why: cut(s.why || '', 240) })) });
  }
  return rows;
}

async function landingsOf() {
  const [{ landings, landedMeasure }, { readRecentEvents }] = [await import('../landings.mjs'), await import('../event.mjs')];
  const events = readRecentEvents(20000);
  return landings(events, landedMeasure(events), { since: Date.now() - DAY }).slice(-12).reverse()
    .map((l) => ({ task: l.task, engine: l.engine || null, at: new Date(l.at).toISOString() }));
}

/** Each shot of the newest tour beside the approved picture of the same shot. */
async function lookOf({ root, files }) {
  const captureReportPath = (await import('../engines/player.mjs')).playerOf().capture.reportPath;
  const report = readJson(captureReportPath(root), null);
  if (!report) return null;
  const golden = readJson(path.join(root, 'studio', 'game.json'), {})?.visual?.goldenDir || '';
  const dir = path.resolve(root, report.outDir || '.');
  return { at: report.at, commit: report.commit, ok: report.ok, problems: (report.problems || []).slice(0, 6),
    shots: (report.presets || []).map((p) => ({ name: p.preset, after: files.add(path.join(dir, `${p.preset}.png`)),
      before: golden ? files.add(path.resolve(root, golden, `${p.preset}.png`)) : null })) };
}

async function tuningOf({ root }) {
  const { openBox, tuneAsync } = await import('../live-tuning.mjs');
  const box = openBox(root);
  if (!box) return { open: false, knobs: [] };
  const r = await tuneAsync(box, null, { waitSec: 3 });
  return r.error ? { open: true, knobs: [], why: r.error } : { open: true, knobs: r.knobs };
}

async function costOf() {
  const [{ tokenTotals }, { budgetRows, spendTotal }] = [await import('../tokens.mjs'), await import('../spend-budget.mjs')];
  const since = (d) => tokenTotals({ since: d });
  const rows = (list) => list.filter((r) => r.sessions)
    .map((r) => ({ name: r.name, sessions: r.sessions, tokensIn: r.tokensIn, cacheRead: r.cacheRead, tokensOut: r.tokensOut,
      usd: Math.round(r.costUsd * 100) / 100 }));
  const today = since('today');
  const week = since('7d');
  const days = Array.from({ length: 7 }, (_, i) => {
    const start = new Date(); start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - (6 - i));
    const end = new Date(start); end.setDate(end.getDate() + 1);
    return { day: start.toDateString().slice(0, 3), usd: spendTotal({ since: start.getTime(), until: end.getTime() - 1 }).usd };
  });
  return { today: rows(today.byModel), week: rows(week.byModel), byTask: rows(week.byTask).slice(0, 8), days, untracked: week.untracked,
    budgets: budgetRows().map((b) => ({ name: b.name, usd: b.usd, spent: b.spent, pct: b.pct })) };
}

const PARTS = { asks: [askCards, []], designs: [designCards, []], forced: [forcedCards, []], held: [heldCards, []],
  commands: [commandLines, []], takes: [takesOf, []],
  agents: [agentsOf, []], builds: [buildsOf, []], records: [recordsOf, []], landed: [landingsOf, []], look: [lookOf, null],
    tuning: [tuningOf, { open: false, knobs: [] }], cost: [costOf, null] };

export async function consoleState({ root = boardRoot(), files = new FileList(root), parts = PARTS } = {}) {
  const trouble = [];
  const got = {};
  for (const [name, [read, none]] of Object.entries(parts)) {
    try { got[name] = await read({ root, files }); } catch (e) { got[name] = none; trouble.push(`${name}: ${cut(e.message, 200)}`); }
  }
  const decide = [...got.asks, ...got.designs, ...got.held, ...got.forced].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const game = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  return { at: new Date().toISOString(), game: game.title || game.game || path.basename(root), decide, commands: got.commands,
    takes: got.takes,
    floor: { agents: got.agents, builds: got.builds, records: got.records, landed: got.landed }, look: got.look, tuning: got.tuning,
      cost: got.cost, trouble };
}
