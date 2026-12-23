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

const TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.wav': 'audio/wav',
  '.clip': 'application/octet-stream' };
const DAY = 86400000;

/** The files of the studio that the page may ask for. */
export class FileList {
  constructor(root) {
    this.root = root;
    this.byId = new Map();
  }
  add(file) {
    const abs = path.resolve(this.root, String(file || ''));
    const type = TYPES[path.extname(abs).toLowerCase()];
    if (!file || !type || !inside(abs, this.root) || !fs.existsSync(abs)) return null;
    const id = crypto
      .createHash('sha256')
      .update(`${abs}|${mtimeMs(abs)}`)
      .digest('hex')
      .slice(0, 32);
    this.byId.set(id, { abs, type });
    return id;
  }
}

const act = (verb, label, o = {}) => ({ verb, label, ...o });
const THREE = [
  act('approve', 'Approve'),
  act('change', 'Request change', { note: 'What should change?' }),
  act('reject', 'Reject', { note: 'Why not? (optional)', optional: true }),
];

/** Work that stopped until a person says something: parked by the harness, or an agent's idea. */
async function waitingCards() {
  const [{ readHolds }, { parseNextQueue }] = [await import('../task-hold.mjs'), await import('../board.mjs')];
  const q = parseNextQueue();
  const title = new Map([...q.inProgress, ...q.backlog].map((t) => [t.id, t.title]));
  return Object.entries(readHolds())
    .filter(([id, h]) => title.has(id) && (h.needsYes || (h.parked && !h.parked.until)))
    .map(([id, h]) =>
      h.needsYes
        ? {
            key: `idea:${id}`,
            kind: "an agent's idea",
            title: `${id} ${title.get(id)}`,
            by: h.needsYes.by,
            at: h.needsYes.at,
            detail: '',
            actions: [act('approve', 'Do it'), act('reject', 'Drop it', { note: 'Why?' })],
          }
        : {
            key: `parked:${id}`,
            kind: 'work that is stuck',
            title: `${id} ${title.get(id)}`,
            by: h.parked.by,
            at: h.parked.at,
            detail: h.parked.why || '',
            actions: [
              act('approve', 'Try again'),
              act('change', 'Try again with a note', { note: 'What should the next agent know?' }),
              act('reject', 'Drop the task', { note: 'Why? It is written on the task', confirm: true }),
            ],
          },
    );
}

async function designCards({ root, files }) {
  const { waitingDesigns } = await import('../art.mjs');
  const asked = (d) => {
    const r = readJson(path.join(root, 'studio', 'art', 'refinery', `${path.basename(d.title)}.json`), null);
    return r?.design === d.id ? `"${r.prompt}"` : '';
  };
  return waitingDesigns().map((d) => ({
    key: `design:${d.id}`,
    kind: d.kind === 'style' ? 'style sheet' : 'asset',
    title: d.title,
    by: d.by,
    at: d.at,
    detail: [
      asked(d),
      d.round > 1 ? `round ${d.round}` : '',
      d.generated ? `made with ${d.generated.tool} ${d.generated.model || ''}`.trim() : d.licence,
      slash(d.file),
    ]
      .filter(Boolean)
      .join(' · '),
    image: files.add(d.thumb || (d.image ? d.file : null)),
    sound: /\.wav$/i.test(d.file) ? files.add(d.file) : null,
    actions: THREE,
  }));
}

async function forcedCards() {
  const { listPending } = await import('../pending-review.mjs');
  return listPending().map((i) => ({
    key: `forced:${i.task}`,
    kind: 'work finished past a check',
    title: `${i.task} ${i.title || ''}`.trim(),
    by: i.by,
    at: i.at,
    detail: `It was closed although "${i.missing}" was missing: ${i.reason}`,
    actions: [act('approve', 'Accept it'), act('change', 'Send it back', { note: 'What is missing?' })],
  }));
}

async function heldCards() {
  const [{ readHolds }, { parseNextQueue }] = [await import('../task-hold.mjs'), await import('../board.mjs')];
  const q = parseNextQueue();
  const title = new Map([...q.inProgress, ...q.backlog].map((t) => [t.id, t.title]));
  return Object.entries(readHolds())
    .filter(([id, h]) => h.held && title.has(id))
    .map(([id, h]) => ({
      key: `held:${id}`,
      kind: 'held back from landing',
      title: `${id} ${title.get(id)}`,
      by: h.held.by,
      at: h.held.at,
      detail: h.held.why || '',
      actions: [act('approve', 'Let it land'), act('reject', 'Drop the task', { note: 'Why? It is written on the task', confirm: true })],
    }));
}

/** What only a command can settle, such as the owner's signature: shown with the command, never as a button. */
async function commandLines({ root }) {
  const { needsPerson } = await import('../digest.mjs');
  return needsPerson({ root })
    .filter((n) => ['gate', 'bible', 'release', 'review'].includes(n.kind))
    .map((n) => cut(n.line, 240)); // the others have cards
}

async function takesOf({ root, files }) {
  const { allSets } = await import('../takes.mjs');
  return allSets(root)
    .slice(0, 8)
    .map((s) => ({
      id: s.id,
      prompt: s.prompt,
      status: s.status,
      seed: s.seed,
      by: s.by,
      at: s.at,
      picked: s.picked || null,
      why: s.landWhy || '',
      left: s.left || [],
      today: s.today ? files.add(path.join(s.home, 'clips', 'today.clip')) : null,
      takes: s.takes.map((v) => ({
        key: v.key,
        direction: v.direction,
        status: v.status,
        says: v.says || '',
        why: v.why || v.shotsWhy || '',
        changed: v.changed || null,
        gates: v.gates || null,
        rulesChanged: v.rulesChanged || [],
        tokens: v.tokens || 0,
        costUsd: v.costUsd ?? null,
        clip: v.clip ? files.add(path.join(s.home, 'clips', `${v.key}.clip`)) : null,
        took: v.clip?.took || null,
        shots: (v.shots || []).map((n) => ({ name: n.replace(/\.png$/, ''), id: files.add(path.join(s.home, 'shots', v.key, n)) })),
      })),
    }));
}

async function agentsOf({ root }) {
  const [{ sessions }, { allSets }] = [await import('../agent.mjs'), await import('../takes.mjs')];
  const takes = allSets(root)
    .filter((s) => s.status === 'running')
    .flatMap((s) =>
      s.takes
        .filter((v) => v.status === 'working')
        .map((v) => ({ name: v.agent, role: 'builder', model: s.model, tool: s.tool, task: `${s.id}, take ${v.key}`, since: s.at })),
    );
  const crew = sessions()
    .filter((s) => s.running)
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
      rows.push({
        engine,
        name: d.name,
        at: new Date(mtimeMs(path.join(dir, d.name))).toISOString(),
        outcome: outcomeOf(path.join(dir, d.name)) || 'not judged',
      });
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
    const newest =
      domain === 'outputs' || !fs.statSync(dir).isDirectory()
        ? null
        : fs
            .readdirSync(dir)
            .filter((f) => f.endsWith('.json'))
            .map((f) => [f, mtimeMs(path.join(dir, f))])
            .sort((a, b) => b[1] - a[1])[0];
    const r = newest && readJson(path.join(dir, newest[0]));
    if (r)
      rows.push({
        domain,
        key: r.key,
        verdict: r.verdict,
        at: r.at,
        stages: (r.stages || []).map((s) => ({ id: s.id, status: s.status, why: cut(s.why || '', 240) })),
      });
  }
  return rows;
}

async function landingsOf() {
  const { readRecentEvents } = await import('../event.mjs');
  return readRecentEvents(20000)
    .filter((e) => e.type === 'task.done' && Date.now() - Date.parse(e.ts) < DAY)
    .slice(-12)
    .reverse()
    .map((e) => ({ task: e.task, engine: null, at: e.ts }));
}

/** Each shot of the newest tour beside the approved picture of the same shot. */
async function lookOf({ root, files }) {
  const captureReportPath = (await import('../engines/player.mjs')).playerOf().capture.reportPath;
  const report = readJson(captureReportPath(root), null);
  if (!report) return null;
  const golden = readJson(path.join(root, 'studio', 'game.json'), {})?.visual?.goldenDir || '';
  const dir = path.resolve(root, report.outDir || '.');
  return {
    at: report.at,
    commit: report.commit,
    ok: report.ok,
    problems: (report.problems || []).slice(0, 6),
    shots: (report.presets || []).map((p) => ({
      name: p.preset,
      after: files.add(path.join(dir, `${p.preset}.png`)),
      before: golden ? files.add(path.resolve(root, golden, `${p.preset}.png`)) : null,
    })),
  };
}

async function tuningOf({ root }) {
  const { openBox, tuneAsync } = await import('../live-tuning.mjs');
  const box = openBox(root);
  if (!box) return { open: false, knobs: [] };
  const r = await tuneAsync(box, null, { waitSec: 3 });
  return r.error ? { open: true, knobs: [], why: r.error } : { open: true, knobs: r.knobs };
}

/** What sessions and paid requests cost: by model today and this week, by task, day by day, and what is left of the caps. */
async function costOf() {
  const [{ readBudget, spent }, { readRecentEvents }] = [await import('../money.mjs'), await import('../event.mjs')];
  const events = readRecentEvents(50000);
  const midnight = new Date().setHours(0, 0, 0, 0);
  const ends = (since) => events.filter((e) => e.type === 'agent.session.end' && Date.parse(e.ts) >= since);
  const by = (list, name) => {
    const rows = new Map();
    for (const e of list) {
      const k = name(e) || 'no task';
      const r = rows.get(k) || { name: k, sessions: 0, tokensIn: 0, cacheRead: 0, tokensOut: 0, usd: 0 };
      Object.assign(r, {
        sessions: r.sessions + 1,
        tokensIn: r.tokensIn + (e.tokensIn || 0),
        cacheRead: r.cacheRead + (e.meta?.cacheRead || 0),
        tokensOut: r.tokensOut + (e.tokensOut || 0),
        usd: r.usd + (e.meta?.costUsd || 0),
      });
      rows.set(k, r);
    }
    return [...rows.values()]
      .map((r) => ({ ...r, usd: Math.round(r.usd * 100) / 100 }))
      .sort((a, b) => b.usd - a.usd || b.tokensIn - a.tokensIn);
  };
  const week = ends(midnight - 6 * DAY);
  const total = (since) => spent({ since, events }).usd;
  const days = Array.from({ length: 7 }, (_, i) => {
    const at = midnight - (6 - i) * DAY;
    return { day: new Date(at).toDateString().slice(0, 3), usd: Math.round((total(at) - (i < 6 ? total(at + DAY) : 0)) * 100) / 100 };
  });
  return {
    today: by(ends(midnight), (e) => e.model),
    week: by(week, (e) => e.model),
    byTask: by(week, (e) => e.task).slice(0, 8),
    days,
    untracked: week.filter((e) => e.meta?.costUsd == null).length,
    budgets: Object.entries(readBudget().caps || {})
      .filter(([, c]) => c?.usd)
      .map(([name, c]) => {
        const s = spent({ since: Date.parse(c.since) || 0, name, events }).usd;
        return { name, usd: c.usd, spent: s, pct: Math.round((s / c.usd) * 100) };
      }),
  };
}

/** The direction of the game, its four stages, what can be chosen, and what each paid button would cost. */
async function directionOf({ root, files }) {
  const { chips, stagesOf, kitFor, rolesOf, DIRECTION_REL } = await import('../direction.mjs');
  const { estimatePaid } = await import('../estimate.mjs');
  const all = chips();
  const kept = readJson(path.join(root, DIRECTION_REL));
  const kit = kept && kitFor(kept);
  return {
    game: readJson(path.join(root, 'studio', 'game.json'), {})?.game || '',
    chips: { ...all, genre: all.genre.map((k) => ({ ...k, picture: files.add(k.picture) })) },
    kept,
    colours: kit ? Object.values(rolesOf(kept)) : [],
    win: kit?.win || '',
    controls: kit?.controls || [],
    stages: stagesOf(root, kept),
    prices: { picture: estimatePaid('image', 1, root), model: estimatePaid('mesh', 1, root), music: estimatePaid('music', 1, root) },
  };
}

async function jobsAt({ root }) {
  const { jobsOf } = await import('./jobs.mjs');
  return jobsOf(root).slice(0, 6);
}

async function takeCosts({ root }) {
  const { acceptedTakes, estimateTakes } = await import('../estimate.mjs');
  return { estimate: estimateTakes({ count: 1 }), accepted: acceptedTakes(root) };
}

const PARTS = {
  direction: [directionOf, null],
  jobs: [jobsAt, []],
  takeCosts: [takeCosts, null],
  waiting: [waitingCards, []],
  designs: [designCards, []],
  forced: [forcedCards, []],
  held: [heldCards, []],
  commands: [commandLines, []],
  takes: [takesOf, []],
  agents: [agentsOf, []],
  builds: [buildsOf, []],
  records: [recordsOf, []],
  landed: [landingsOf, []],
  look: [lookOf, null],
  tuning: [tuningOf, { open: false, knobs: [] }],
  cost: [costOf, null],
};

export async function consoleState({ root = boardRoot(), files = new FileList(root), parts = PARTS } = {}) {
  const trouble = [];
  const got = {};
  for (const [name, [read, none]] of Object.entries(parts)) {
    try {
      got[name] = await read({ root, files });
    } catch (e) {
      got[name] = none;
      trouble.push(`${name}: ${cut(e.message, 200)}`);
    }
  }
  const decide = [...got.waiting, ...got.designs, ...got.held, ...got.forced].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const game = readJson(path.join(root, 'studio', 'game.json'), {}) || {};
  return {
    at: new Date().toISOString(),
    game: game.title || game.game || path.basename(root),
    decide,
    commands: got.commands,
    direction: got.direction,
    jobs: got.jobs,
    takes: got.takes,
    takeCosts: got.takeCosts,
    floor: { agents: got.agents, builds: got.builds, records: got.records, landed: got.landed },
    look: got.look,
    tuning: got.tuning,
    cost: got.cost,
    trouble,
  };
}
