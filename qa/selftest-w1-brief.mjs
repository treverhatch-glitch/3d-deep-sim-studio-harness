/**
 * qa/selftest-w1-brief.mjs: the W1 brief, why, note, handoff-pack and CLI checks on synthetic stats rows, for both backends.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const NOW = Date.parse('2026-06-15T12:00:00.000Z');
const DAY = 86400000;
const iso = (ms) => new Date(ms).toISOString();
const GATES = ['alpha', 'beta', 'gamma', 'delta', 'epsilon'];

function seed(store, { tokens = true, qh = 12, gateN = 0 } = {}) {
  const common = { studio_id: 's1', engine: 'eng', harness_version: '1.0.0', schema_version: 1 };
  const at = (d, m = 0) => iso(NOW - d * DAY + m * 60000);
  const rows = (table, list) => store.putMany(table, list.map((r) => ({ ...common, ...r })));
  rows('trains', [10, 20, 30, 40, 50].map((m, i) => ({ ts: at(i + 1), train_id: `tr-${i}`, minutes: m, lanes_n: 2, outcome: 'landed' })));
  rows('train_stages', [['verify', 600], ['merge', 30], ['land', 90]].map(([stage, seconds], i) => ({ ts: at(1, i), train_id: 'tr-0', stage, seconds, status: 'ok' })));
  rows('lane_results', [{ ts: at(1, 5), train_id: 'tr-0', task: 'task-a', agent: 'agent-a', outcome: 'landed' }]);
  rows('reds', [{ ts: at(1, 6), train_id: 'tr-0', task: 'task-a', stage: 'verify', fail_category: 'flaky', why: 'one test' },
    { ts: at(2), train_id: 'tr-1', task: 'task-b', stage: 'verify', fail_category: null, why: 'unknown' }]);
  const qrows = [];
  for (let i = 0; i < qh; i += 1) qrows.push({ ts: at(1, i), builders_busy: 1, slots: 2, waiting_on_train: 1 });
  qrows.push({ ts: at(2), builders_busy: 2, slots: 2, waiting_on_train: 1 }, { ts: at(2, 1), builders_busy: 0, slots: 2, waiting_on_train: 0 });
  rows('queue_health', qrows);
  const tok = tokens ? { tok_client_base: 100, tok_tools: 200, tok_role: 30, tok_brief: 40, tok_task: 50 } : {};
  rows('sessions', [{ ts: at(1), agent: 'agent-a', role: 'builder', task: 'task-a', minutes: 12, exit_code: 0, ...tok },
    { ts: at(2), agent: 'agent-b', role: 'builder', task: 'task-b', minutes: 9, exit_code: 0 }]);
  rows('resources', [{ ts: at(1), commit_used_gb: 20.5, disk_free_gb: 80 }, { ts: at(2), commit_used_gb: 31.25, disk_free_gb: 42.5 }]);
  const gu = [];
  for (const [g, n, blocks] of [['alpha', 5, 1], ['beta', 3, 1], ['gamma', 2, 0], ['delta', 4, 0]]) {
    for (let i = 0; i < n; i += 1) gu.push({ ts: at(1, i), gate: g, result: i < blocks ? 'block' : 'pass', ms: 5 });
  }
  for (let i = 0; i < gateN; i += 1) gu.push({ ts: at(1, i % 50), gate: `gate-number-${i}`, result: 'pass', ms: 1 });
  rows('gate_usage', gu);
}

function fakeStore() {
  const t = new Map();
  return {
    kind: 'fake',
    put(table, row) { if (!t.has(table)) t.set(table, []); t.get(table).push({ id: t.get(table).length + 1, ...row }); },
    putMany(table, list) { for (const r of list) this.put(table, r); },
    rows(table, { where = {}, since = null, until = null, order = 'ts', desc = false, limit = 0 } = {}) {
      let r = (t.get(table) || []).filter((x) => Object.entries(where).every(([k, v]) => x[k] === v)
        && (!since || x.ts >= since) && (!until || x.ts <= until));
      r = r.sort((a, b) => (a[order] < b[order] ? -1 : a[order] > b[order] ? 1 : 0));
      if (desc) r.reverse();
      return limit ? r.slice(0, limit) : r;
    },
    close() {},
  };
}

const fakes = new Map();

async function openFor(dir, root, backend) {
  const file = path.join(dir, 'harness', 'stats', 'store.mjs');
  if (backend === 'fake' || !fs.existsSync(file)) {
    if (!fakes.has(root)) fakes.set(root, fakeStore());
    return fakes.get(root);
  }
  const { openStats } = await import(pathToFileURL(file).href);
  return openStats(root, { backend });
}

const runCli = (dir, args) => spawnSync(process.execPath, [path.join(dir, 'harness', 'stats', 'cli.mjs'), ...args],
  { encoding: 'utf8', windowsHide: true, timeout: 60000 });

async function oneBackend({ dir, report, tmpRoot, backend }) {
  const tag = backend;
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', 'stats', f)).href);
  const { collect } = await imp('collect.mjs');
  const { renderBrief } = await imp('brief.mjs');
  const { addNote } = await imp('note.mjs');
  const { why } = await imp('why.mjs');
  const { handoffPack } = await imp('handoff-pack.mjs');
  const root = path.join(tmpRoot, `root-${tag}`);
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
  const store = await openFor(dir, root, backend);
  seed(store);
  const data = collect(store, { now: NOW, days: 7, knownGates: GATES });
  const brief = renderBrief(data);
  report(`W1-4 [${tag}]: brief is at most 3,000 characters`, brief.length <= 3000, String(brief.length));
  report(`W1-4 [${tag}]: brief names the token split with its five parts`,
    ['client_base 100', 'tools 200', 'role 30', 'brief 40', 'task 50'].every((s) => brief.includes(s)), brief);
  report(`W1-4 [${tag}]: brief gives the exact builder idle minutes`, brief.includes('Builder idle waiting on a train: 12 min'), brief);
  report(`W1-4 [${tag}]: brief names the zero-hit gate and the never-blocked gates`,
    /zero hits:\n\s+epsilon/.test(brief) && /never blocked:\n\s+delta, gamma/.test(brief), brief);
  report(`W1-4 [${tag}]: train figures are exact`, data.trains.median_min === 30 && data.trains.p90_min === 50 && data.trains.count === 5, JSON.stringify(data.trains));
  report(`W1-4 [${tag}]: reds count a missing category as unclassified`,
    data.reds.by.some((r) => r.category === 'unclassified' && r.n === 1) && brief.includes('flaky 1'), JSON.stringify(data.reds));
  report(`W1-4 [${tag}]: peak commit and disk low-water are exact`, data.peak_commit_gb === 31.25 && data.disk_low_water_gb === 42.5);
  report(`W1-4 [${tag}]: slowest stage is listed first`, data.stages[0].stage === 'verify' && data.stages[0].median_s === 600);
  report(`W1-4 [${tag}]: two runs are byte-identical`, renderBrief(collect(store, { now: NOW, days: 7, knownGates: GATES })) === brief);
  store.close();

  const root2 = path.join(tmpRoot, `root-${tag}-notok`);
  fs.mkdirSync(path.join(root2, '.studio'), { recursive: true });
  const s2 = await openFor(dir, root2, backend);
  seed(s2, { tokens: false });
  const b2 = renderBrief(collect(s2, { now: NOW, days: 7, knownGates: GATES }));
  report(`W1-4 [${tag}]: without token rows the split says MISSING TELEMETRY`, /First-call token split \(medians\): MISSING TELEMETRY/.test(b2), b2);
  s2.close();
  const root3 = path.join(tmpRoot, `root-${tag}-many`);
  fs.mkdirSync(path.join(root3, '.studio'), { recursive: true });
  const s3 = await openFor(dir, root3, backend);
  seed(s3, { gateN: 400 });
  const known = [...GATES, ...Array.from({ length: 400 }, (_, i) => `unused-gate-${i}`)];
  const b3 = renderBrief(collect(s3, { now: NOW, days: 7, knownGates: known }));
  report(`W1-4 [${tag}]: 400 gates still give at most 3,000 characters and say what was left out`,
    b3.length <= 3000 && /\(\d+ lines left out\)$/.test(b3), String(b3.length));
  const empty = renderBrief(collect(fakeStore(), { now: NOW }));
  report(`W1-4 [${tag}]: an empty store prints MISSING TELEMETRY, never a number`, empty.includes('MISSING TELEMETRY') && empty.length <= 3000);
  s3.close();

  const s4 = await openFor(dir, root, backend);
  const bad = addNote(s4, { targetKind: 'train', targetId: 'tr-0', tag: 'nonsense', text: 'x', by: 'me', now: NOW });
  const long = addNote(s4, { targetKind: 'train', targetId: 'tr-0', tag: 'root_cause', text: 'x'.repeat(301), by: 'me', now: NOW });
  const ok300 = addNote(s4, { targetKind: 'train', targetId: 'tr-9', tag: 'root_cause', text: 'y'.repeat(300), by: 'me', now: NOW });
  report(`W1-5 [${tag}]: an unknown tag is refused with the tag list`, !bad.ok && bad.message.includes('external_infra') && !bad.message.includes('\n'), bad.message);
  report(`W1-5 [${tag}]: a 301-character text is refused, a 300-character text is kept`, !long.ok && ok300.ok);
  const secret = `token=${'A1b2C3d4E5f6G7h8I9j0K'} and ghp_${'a'.repeat(30)}`;
  const sc = addNote(s4, { targetKind: 'train', targetId: 'tr-0', tag: 'workaround', text: `restart ${secret}`, by: 'me', now: NOW + 1000 });
  report(`W1-5 [${tag}]: token-looking strings are scrubbed before storing`, sc.ok && !sc.text.includes('A1b2C3d4E5f6G7h8I9j0K') && !sc.text.includes('ghp_a'), sc.text);
  const story = why(s4, 'tr-0');
  report(`W1-5 [${tag}]: a stored note shows in why`, story.includes('note [workaround]') && !story.includes('A1b2C3d4E5f6G7h8I9j0K'), story);
  const lines = story.split('\n');
  const idx = (s) => lines.findIndex((l) => l.includes(s));
  report(`W1-5 [${tag}]: why lists the train's stages and its story is at most 60 lines`,
    lines.length <= 60 && idx('stage verify') >= 0 && idx('stage verify') < idx('stage merge') && idx('stage merge') < idx('stage land'), story);
  report(`W1-5 [${tag}]: why also finds a task and an agent, and says so for an unknown id`,
    why(s4, 'task-a').includes('lane task-a') && why(s4, 'agent-a').includes('session agent-a') && why(s4, 'zzz').startsWith('no rows'));
  s4.close();
}

export async function selftest({ dir, report, tmpRoot }) {
  const backends = fs.existsSync(path.join(dir, 'harness', 'stats', 'store.mjs')) ? ['sqlite', 'jsonl'] : ['fake'];
  for (const backend of backends) await oneBackend({ dir, report, tmpRoot, backend });

  const hasStore = backends[0] !== 'fake';
  for (const backend of hasStore ? backends : []) {
    const root = path.join(tmpRoot, `big-${backend}`);
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(root, '.studio'), { recursive: true });
    fs.writeFileSync(path.join(root, 'studio', 'gates.json'), JSON.stringify({ gates: GATES.map((id) => ({ id })) }));
    const { openStats } = await import(pathToFileURL(path.join(dir, 'harness', 'stats', 'store.mjs')).href);
    const store = await openStats(root, { backend });
    seed(store);
    const big = [];
    for (let d = 0; d < 30; d += 1) {
      for (let i = 0; i < 144; i += 1) big.push({ ts: iso(NOW - d * DAY - i * 600000), builders_busy: i % 3, slots: 2, waiting_on_train: i % 2 });
    }
    store.putMany('queue_health', big);
    store.putMany('trains', Array.from({ length: 300 }, (_, i) => ({ ts: iso(NOW - i * 8640000), train_id: `big-${i}`, minutes: 10 + (i % 40), lanes_n: 2 })));
    store.rollup({ now: NOW });
    store.close();
    const { handoffPack } = await import(pathToFileURL(path.join(dir, 'harness', 'stats', 'handoff-pack.mjs')).href);
    const out = path.join(tmpRoot, `pack-${backend}`);
    const r = await handoffPack(root, out, { now: NOW, backend, knownGates: GATES });
    const names = ['brief.txt', 'rollups.json', 'meta.json', 'reds.json', 'annotations.json'];
    report(`W1-6 [${backend}]: handoff-pack writes its five files in under 5 s`,
      names.every((n) => fs.existsSync(path.join(out, n))) && r.ms < 5000, `${r.ms} ms`);
    const meta = JSON.parse(fs.readFileSync(path.join(out, 'meta.json'), 'utf8'));
    report(`W1-6 [${backend}]: meta.json names the backend and the generated time`, meta.backend === backend && meta.generated === iso(NOW));
    const cli = runCli(dir, ['brief', '--json', '--root', root, '--backend', backend]);
    let parsed = null;
    try { parsed = JSON.parse(cli.stdout); } catch { /* reported below */ }
    report(`W1-6 [${backend}]: brief --json stdout is exactly one JSON object`,
      cli.status === 0 && parsed && typeof parsed === 'object' && typeof parsed.brief === 'string' && parsed.brief.length <= 3000, `${cli.stdout.slice(0, 200)} ${cli.stderr.slice(0, 300)}`);
    const note = runCli(dir, ['note', '--on', 'train:big-1', '--tag', 'root_cause', '--by', 'tester', 'cli note text', '--root', root, '--backend', backend]);
    const w = runCli(dir, ['why', 'big-1', '--root', root, '--backend', backend]);
    report(`W1-5 [${backend}]: the CLI note shows in the CLI why`, note.status === 0 && w.stdout.includes('cli note text'), `${note.stdout}${w.stdout}${w.stderr}`);
  }

  const offRoot = path.join(tmpRoot, 'off');
  fs.mkdirSync(path.join(offRoot, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(offRoot, 'studio', 'game.json'), JSON.stringify({ stats: false }));
  const cmds = [['brief'], ['why', 'x'], ['note', '--on', 'train:x', '--tag', 'root_cause', '--by', 'me', 'hi'], ['handoff-pack', '--out', path.join(tmpRoot, 'nope')], ['ingest']];
  const offOk = cmds.every((c) => {
    const r = runCli(dir, [...c, '--root', offRoot]);
    return r.status === 0 && r.stdout.trim().split('\n').length === 1 && /off/.test(r.stdout);
  });
  report('W1-6: "stats": false makes every command a one-line no-op with exit 0', offOk && !fs.existsSync(path.join(tmpRoot, 'nope')) && !fs.existsSync(path.join(offRoot, '.studio')));
}
