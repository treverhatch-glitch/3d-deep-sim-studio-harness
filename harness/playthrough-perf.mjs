/**
 * harness/playthrough-perf.mjs — the speed probe (docs/PLAYTHROUGH.md "The speed probe"): the real game alone on a quiet
 * machine for ten minutes, through the wire's `perf` command. The maker is the game (it samples every frame and answers
 * per window); the normaliser and the gate are harness/playthrough-perf-judge.mjs; the second look is a person reading
 * the chart and the worst window; the record is harness/playthrough-perf-record.mjs.
 *   npm run playthrough -- perf [--minutes 10] [--scenario idle | script <file> | replay <playthrough id>] [--speed 1]
 *     [--start <mode>] [--wait | --force] [--by <name>] | perf list | perf show <id> | perf compare <a> <b>
 * It takes the machine alone: it refuses while heavy work, a train's wait or a quiet hold holds it (--wait waits,
 * --force runs beside it and the record is not quiet), launches the game under the engine land run's heavy kind, and
 * keeps new heavy work back with a quiet hold while it runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, sleepMs } from './fsafe.mjs';
import { relPosix } from './helpers.mjs';
import { send, refusal, playthroughConfig, gateFolderRefusal, CONFIG_REL } from './playthrough-wire.mjs';
import { openSession, closeSession } from './playthrough-run.mjs';
import { inputsOf } from './playthrough-replay.mjs';
import { heavyRoot, heavyHolders, trainWaiting, quietHolding, markQuietHold, clearQuietHold, describeHolder } from './heavy.mjs';
import { sampleCpuBusy } from './machine.mjs';
import { engineTarget } from './engine-tracks.mjs';
import { perfSettings, normWindow, summarize, worstWindow, judge, regressions } from './playthrough-perf-judge.mjs';
import { drawChart } from './playthrough-perf-chart.mjs';
import * as R from './playthrough-record.mjs';
import { recDir, newId, writeManifest, appendWindow, readManifest, listRecords, machineId, baselineFor, commitsBetween, fileFindings,
  reportLines, compareLines } from './playthrough-perf-record.mjs';

export { machineId };
const OTHERS_MAX = 0.25; // other processes over a quarter of the CPU: the run is not quiet
const NOT_INPUTS = ['burst', 'state', 'save', 'load', 'quit', 'perf', 'resize'];
const flagOf = (argv, k) => { const i = argv.indexOf(`--${k}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ?
  argv[i + 1] : null; };

/** Who holds the machine now (heavy holders, a train waiting for a slot, a quiet hold): [text]. ownLabel: this run's own job. */
export function machineHolders(root, ownLabel = '') {
  const out = heavyHolders(root).filter((h) => h.label !== ownLabel).map(describeHolder);
  const tw = trainWaiting(root);
  if (tw) out.push(`a merge train waiting for a slot${tw.why ? ` (${tw.why})` : ''}`);
  const qh = quietHolding(root, ownLabel ? { skipTags: ['perf'] } : {}); // during a run, not its own hold
  if (qh) out.push(`a quiet hold: ${qh.why || 'a flake check\'s quiet re-run'}${qh.owner ? ` (${qh.owner})` : ''}`);
  return out;
}

/**
 * The scenario from the command line: { kind, arg, text, steps: [{ atSec, cmd, args, n? }], seed?, start?, save? }, or
 * { error, code }.
 */
function scenarioOf(argv, { windowSec, force }) {
  const i = argv.indexOf('--scenario');
  const kind = i >= 0 ? argv[i + 1] : 'idle';
  const arg = i >= 0 ? argv[i + 2] : '';
  const speedOk = (s) => s.cmd !== 'speed' || force || Number(s.args?.x) <= 1;
  if (kind === 'idle') return { kind, arg: '', text: 'idle', steps: [] };
  if (kind === 'replay') {
    const m = R.readManifest(arg);
    if (!m) return { code: 1, error: `No playthrough ${arg} to replay.` };
    const steps = inputsOf(R.readSteps(arg)).filter((s) => (s.by !== 'harness' || s.cmd === 'press') && !NOT_INPUTS.includes(s.cmd))
      .map((s, k) => ({ atSec: k * windowSec, cmd: s.cmd, args: s.args || {}, n: s.n })).filter(speedOk);
    return { kind, arg, text: `replay of ${arg}`, steps, seed: m.seed, start: m.start,
      save: m.fromSave ? path.resolve(m.fromSave) : '' };
  }
  if (kind === 'script') {
    let list = readJson(path.resolve(arg || ''), null);
    if (list && !Array.isArray(list)) list = list.steps;
    if (!Array.isArray(list)) return { code: 2, error: `--scenario script <file>: ${arg ||
      'no file'} is not a JSON list of steps ({ "cmd": ... } or { "waitSec": n }).` };
    let at = 0; const steps = [];
    for (const s of list) {
      if (Number(s?.waitSec) > 0) { at += Number(s.waitSec); continue; }
      if (typeof s?.cmd === 'string') { const { cmd, ...args } = s; steps.push({ atSec: at, cmd, args }); }
    }
    if (steps.some((s) => !speedOk(s))) return { code: 2,
      error: 'The script asks for a speed over 1: a sped-up game is not a frame-rate measure (--force runs it, marked).' };
    return { kind, arg, text: `script ${path.basename(arg)}`, steps };
  }
  return { code: 2, error: '--scenario idle | script <file> | replay <playthrough id>' };
}

/** Wait for the machine to be alone: { ok, waited (s), holders }. */
function takeMachine(root, { wait, force, waitMin }) {
  let holders = machineHolders(root);
  if (!holders.length || force) return { ok: true, waited: 0, holders };
  if (!wait) return { ok: false, waited: 0, holders };
  const t0 = Date.now();
  while (holders.length && Date.now() - t0 < waitMin * 60000) { sleepMs(1000); holders = machineHolders(root); }
  return { ok: !holders.length, waited: Math.round((Date.now() - t0) / 1000), holders };
}

/** The sampling loop: { windows, total, rendered, hung, loads, sent }. */
function sample(s, m, st, scen, { readWait, label, root }) {
  const out = { windows: [], total: null, rendered: null, hung: '', loads: [], sent: [] };
  const a0 = send(s.box, 'perf', { op: 'start', windowSec: st.windowSec }, { waitSec: readWait });
  if (a0.ok === false) return { ...out, hung: `the game did not start its perf sampling: ${a0.error}` };
  out.rendered = typeof a0.rendered === 'boolean' ? a0.rendered : null;
  if (m.speed > 1 && m.caps.includes('speed')) send(s.box, 'speed', { x: m.speed }, { waitSec: readWait });
  const reads = Math.max(1, Math.round((m.minutes * 60) / st.windowSec));
  const t0 = Date.now(); let k = 0;
  const take = (a) => {
    for (const w of Array.isArray(a.windows) ? a.windows : []) {
      const nw = normWindow(w, out.loads.at(-1) || null);
      out.windows.push(nw);
      appendWindow(m.id, nw);
      if (nw.frames === 0) out.hung ||= `window ${nw.i} had no frame: the game stopped drawing`;
    }
    if (a.total) out.total = a.total;
    if (typeof a.rendered === 'boolean') out.rendered = a.rendered;
  };
  for (let r = 1; r <= reads && !out.hung; r++) {
    const busy = sampleCpuBusy({ ms: Math.min(250, st.windowSec * 500) });
    sleepMs(t0 + r * st.windowSec * 1000 - Date.now());
    const el = (Date.now() - t0) / 1000;
    for (; k < scen.steps.length && scen.steps[k].atSec <= el; k++) {
      const x = scen.steps[k];
      if (refusal(x.cmd, x.args, { caps: m.caps, persona: 'red' })) continue;
      send(s.box, x.cmd, x.args, { waitSec: readWait });
      out.sent.push({ atSec: Math.round(el * 10) / 10, cmd: x.cmd, n: x.n ?? null });
    }
    out.loads.push({ busy, gameShare: out.windows.at(-1)?.cpuShare ?? null, heavy: machineHolders(root, label) });
    const a = send(s.box, 'perf', { op: 'read', since: out.windows.length }, { waitSec: readWait });
    if (a.ok === false) {
      out.hung = a.timeout ? `no answer to perf read ${r} at ${Math.round(el)} s` : `perf read ${r} failed: ${a.error}`;
      break;
    }
    take(a);
  }
  if (!out.hung) {
    const a = send(s.box, 'perf', { op: 'stop', since: out.windows.length }, { waitSec: readWait });
    if (a.ok !== false) take(a);
  }
  return out;
}

/** Quiet or not, and why not. */
function quietOf(m, got) {
  const why = [];
  if (m.forced) why.push('run with --force');
  if (m.speed > 1) why.push(`sped up ${m.speed}x`);
  const shares = got.loads.map((l) => l.gameShare).filter((v) => v !== null);
  const share = shares.length ? shares.reduce((a, b) => a + b, 0) / shares.length : null;
  const others = got.loads.filter((l) => l.busy !== null).map((l) => Math.max(0, l.busy - (l.gameShare ?? share ?? 0)));
  const mean = others.length ? others.reduce((a, b) => a + b, 0) / others.length : null;
  if (mean !== null && mean > OTHERS_MAX) why.push(`other processes took ${Math.round(mean * 100)}% of the CPU${share === null
    ? ' (the game gave no share of its own: the whole load counted)' : ''}`);
  const seen = [...new Set(got.loads.flatMap((l) => l.heavy))];
  if (seen.length) why.push(`other heavy work ran meanwhile: ${seen.join('; ')}`);
  return { quiet: !why.length, why, othersMean: mean === null ? null : Math.round(mean * 1000) / 1000 };
}

/** The findings of a judged run: fails, then regressions. */
function findingsOf(m, base) {
  const w = m.worst || {};
  const atSec = w.fromSec ?? null;
  const where = `worst window ${w.fromSec ?? '?'} to ${w.toSec ?? '?'} s${w.step ? `, replay to step ${w.step}` : ''}`;
  const titleOf = (c) => {
    if (c.key === 'hang') return `the game hung or crashed in a speed run: ${c.why}`;
    if (c.key === 'growthMbPer10Min') return `memory grows ${c.value} MB per 10 min in a straight line (a leak)`;
    return `${c.label} ${c.value}${c.unit} over the studio's ${c.limit}${c.unit}`;
  };
  const checkOf = (c) => (c.key === 'hang' ? 'hang' : c.key === 'growthMbPer10Min' ? 'leak' : `budget:${c.key}`);
  const out = m.checks.filter((c) => c.state === 'fail').map((c) => ({ check: checkOf(c), sev: c.key === 'hang' ? 'P0' : 'P1', next: 'fix',
    atSec, title: titleOf(c), detail: `Speed run ${m.id}, build ${m.build ?? '?'}; ${where}.` }));
  if (m.regressions.length) {
    const commits = commitsBetween(base.build, m.build);
    const between = commits ? `commits between: ${commits.join('; ') || 'none'}` :
      'the commits between them are not listed: the build ids are not commits this checkout knows';
    for (const r of m.regressions) out.push({ check: `regress:${r.key}`, sev: 'P2', next: 'investigate', atSec,
      title: `${r.label} ${r.now} against ${r.was} (+${r.pct}%) from build ${base.build ?? '?'} to ${m.build ?? '?'}`,
      detail: `Builds ${base.build ?? '?'} (${base.id}) and ${m.build ?? '?'} (${m.id}) on the same machine; ${between}.` });
  }
  return out;
}

/** `perf` (a run): { code, lines, id? }. */
async function runPerf(argv) {
  const cfg = playthroughConfig();
  if (!cfg.exists) return { code: 1, lines: [`No ${CONFIG_REL}: the speed probe needs the game's settings (docs/PLAYTHROUGH.md).`] };
  const st = perfSettings(readJson(path.join(REPO_ROOT, CONFIG_REL), {})?.perf);
  const force = argv.includes('--force'); const wait = argv.includes('--wait');
  const speed = Number(flagOf(argv, 'speed') ?? 1); const minutes = Number(flagOf(argv, 'minutes') ?? st.minutes);
  if (!(speed > 0) || !(minutes > 0)) return { code: 2, lines: ['--speed and --minutes are numbers over 0.'] };
  if (speed > 1 && !force) return { code: 2,
    lines: [`--speed ${speed} refused: a sped-up game is not a frame-rate measure. --force runs it, marked and never a baseline.`] };
  const scen = scenarioOf(argv, { windowSec: st.windowSec, force });
  if (scen.error) return { code: scen.code, lines: [scen.error] };
  const gate = gateFolderRefusal(cfg);
  if (gate) return { code: 1, lines: [gate] };
  const root = await heavyRoot();
  const took = takeMachine(root, { wait, force, waitMin: st.waitMin });
  if (!took.ok) return { code: 1,
    lines: [`Not run: the machine is not alone (${took.holders.join('; ')}). A speed run measures the game alone.` +
    ` Run it when that ends, --wait to wait for it (up to ${st.waitMin} min),` +
    ' or --force to run beside it (the record is then not quiet).'] };
  const id = newId(); const by = flagOf(argv, 'by') || process.env.STUDIO_LOCK_OWNER || 'perf'; const label = `perf ${id}`;
  const start = scen.start || flagOf(argv, 'start') || cfg.startModes[0] || 'new';
  const t0 = Date.now();
  const kind = st.kind || engineTarget(st.engine)?.heavyKind || 'heavy'; // the kind the engine's land run takes
  const s = openSession({ ...cfg, kind }, { box: path.resolve(REPO_ROOT, cfg.box, id), seed: Number(scen.seed ?? cfg.seed), start,
    save: scen.save || '', label, by });
  if (s.error) return { code: 1, lines: [s.error] };
  const m = { id, by, build: s.ping.build ?? null, game: s.ping.game ?? null, caps: s.ping.caps || [], machine: machineId(),
    scenario: scen.kind, scenarioArg: scen.arg, scenarioText: scen.text, start,
    key: `${scen.kind}${scen.arg ? `:${scen.arg}` : ''}|${start}`,
    minutes, speed, windowSec: st.windowSec, forced: force, waitedSec: took.waited,
    startupSec: Math.round((Date.now() - t0) / 100) / 10, started: new Date().toISOString() };
  if (!m.caps.includes('perf')) {
    closeSession(s, m.caps, by);
    return { code: 1, lines: [`The game's bridge does not answer perf (its caps: ${m.caps.join(', ')}).`] };
  }
  fs.mkdirSync(recDir(id), { recursive: true });
  markQuietHold(root, { ms: (minutes * 60 + 300) * 1000, why: `a speed run (${label}) measures the game alone`, owner: by, tag: 'perf' });
  let got;
  try { got = sample(s, m, st, scen, { readWait: st.readWaitSec || cfg.answerWaitSec, label, root }); } finally {
    clearQuietHold(root, 'perf');
    closeSession(s, m.caps, by);
  }
  return finish(m, got, st);
}

/** Judge, chart, compare, file and report a sampled run. */
function finish(m, got, st) {
  const q = quietOf(m, got);
  const summary = summarize(got.windows, got.total);
  const worst = worstWindow(got.windows);
  if (worst) {
    const lastSent = got.sent.filter((x) => x.atSec <= (worst.toSec ?? 0) / m.speed && x.n).at(-1);
    const wallMs = Date.parse(m.started) + (m.startupSec + (worst.fromSec ?? 0) / m.speed) * 1000;
    Object.assign(worst, { wallAt: worst.fromSec === null ? null : new Date(wallMs).toISOString(), step: lastSent?.n ?? null });
  }
  const j = judge({ summary, rendered: got.rendered === true, speed: m.speed, startupSec: m.startupSec, hung: got.hung, settings: st });
  const hitches = got.windows.flatMap((w) => w.hitches.list.map((h) => ({ ...h, window: w.i })));
  Object.assign(m, { ended: new Date().toISOString(), rendered: got.rendered, quiet: q.quiet, quietWhy: q.why,
    load: { othersMean: q.othersMean },
    summary, worst, hitches, checks: j.checks, sent: got.sent.length, regressPct: st.budget.regressPct });
  const base = baselineFor(m);
  m.baseline = base?.id || null; m.baselineBuild = base?.build ?? null;
  m.regressions = base ? regressions(m, base, { pct: st.budget.regressPct, rendered: got.rendered === true && m.speed === 1 }) : [];
  m.verdict = j.verdict === 'pass' && m.regressions.length ? 'warn' : j.verdict;
  m.passed = j.verdict !== 'fail' && !m.regressions.length;
  m.chart = relPosix(REPO_ROOT, drawChart(path.join(recDir(m.id), 'chart.png'), { windows: got.windows, span: summary.seconds || 0,
    p95Budget: st.budget.frameMsP95, worst }));
  writeManifest(m);
  m.filed = fileFindings(m, findingsOf(m, base));
  writeManifest(m);
  emitEvent({ type: 'playthrough.perf', agent: m.by, status: m.verdict === 'fail' ? 'warn' : 'ok',
    msg: `Speed run ${m.id}: ${m.verdict}, p95 ${summary.frameMs.p95 ?? 'not given'} ms, peak ${summary.peak.totalMb ?? 'not given'} MB` +
      `${m.quiet ? '' : ' (not quiet)'}`, meta: { id: m.id, verdict: m.verdict, quiet: m.quiet, machine: m.machine, build: m.build,
      tasks: m.filed.map((f) => f.task).filter(Boolean) } });
  const lines = reportLines(m);
  if (m.waitedSec) lines.splice(1, 0, `  waited ${m.waitedSec} s for the machine to be alone`);
  return { code: m.verdict === 'fail' ? 1 : 0, id: m.id, lines };
}

/** `playthrough perf ...`: { code, lines, id? }. */
export async function perfCli(argv) {
  const sub = argv[0];
  if (sub === 'list') {
    const line = (m) => `${m.id} ${m.verdict} ${m.scenarioText || m.key} build ${m.build ?? '?'} ${m.machine}` +
      `${m.quiet ? '' : ' (not quiet)'}`;
    return { code: 0, lines: listRecords().map(line) };
  }
  if (sub === 'show') {
    const m = readManifest(argv[1]);
    return m ? { code: 0, lines: reportLines(m) } : { code: 1, lines: [`No perf record ${argv[1]}.`] };
  }
  if (sub === 'compare') return compareLines(argv[1], argv[2]);
  if (sub && !sub.startsWith('--')) return { code: 2,
    lines: ['perf [--minutes n] [--scenario ...] [--speed 1] [--wait|--force] | perf list | show <id> | compare <a> <b>'] };
  return runPerf(argv);
}
