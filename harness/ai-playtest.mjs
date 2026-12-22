#!/usr/bin/env node
/**
 * harness/ai-playtest.mjs — the daily AI playtest: a caller of the playthrough lane (docs/PLAYTHROUGH.md) that plays the
 * promoted build (harness/playtest.mjs) for a set time and writes a dated report. The session, the steps, the shots, the
 * checks, the findings and their tasks are playthrough-run.mjs, -record.mjs and -work.mjs; the frame times and memory are
 * the speed probe's (-perf-judge.mjs). Inputs come from the game's own script (engines.<x>.playtest.aiPlaytest.script).
 *   npm run engine -- ai-playtest [--engine <x>] [--promote] [--duration-min 20] [--seed 1] [--exe <path>] [--json]
 * It launches only when free RAM and disk, measured now, cover it. A game that ends or stops answering fails the run and
 * is a P0 finding with the end of its own log. Settings: harness/config-schemas/playtest.mjs. Exit 0 pass, 1 not.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, sleepMs, writeJson } from './fsafe.mjs';
import { flagValueOf, isoDay, quoteArg, relPosix } from './helpers.mjs';
import { enginesConfig } from './engine-tracks.mjs';
import { playtest, playtestFile } from './playtest.mjs';
import { aiPlaytestProblems } from './config-schemas/playtest.mjs';
import { heavyRoot } from './heavy.mjs';
import { readJob } from './heavy-jobs.mjs';
import { JOB_KINDS } from './heavy-budget.mjs';
import { kindNeed } from './heavy-kinds.mjs';
import { pidAlive } from './proc-identity.mjs';
import { HEADROOM, diskFloorGuard, machineHeadroom, memoryCovers } from './machine-headroom.mjs';
import { launchGuardNow } from './stage-reserve.mjs';
import { CONFIG_REL, gateFolderRefusal, playthroughConfig, send } from './playthrough-wire.mjs';
import { addFinding, closeSession, doStep, endRun, openSession } from './playthrough-run.mjs';
import { bundle } from './playthrough-film.mjs';
import { doneReport, fileWork } from './playthrough-work.mjs';
import { checkLine, judge, normWindow, perfSettings, summarize } from './playthrough-perf-judge.mjs';
import * as R from './playthrough-record.mjs';

export const MAX_DURATION_DEVIATION = 0.15;
const MAX_STEPS = 240; // each step keeps a shot and a dump: a longer run looks less often, it does not fill the disk
const LOG_TAIL = 4000;
const refuse = (why) => ({ ok: false, refused: why });

/** May the game start now? The launch gate beside a land run, then free RAM for its heavy kind and the disk floor. */
export function admitLaunch({ root = REPO_ROOT, kind, guard = launchGuardNow, headroom = machineHeadroom, disk = diskFloorGuard } = {}) {
  const g = guard({ root });
  if (g && !g.ok) return { ok: false, why: g.why };
  const needGb = kindNeed(root, kind)?.ramGb || JOB_KINDS[kind]?.ramGb;
  if (!(needGb > 0)) return { ok: false, why: `the memory need of the heavy kind "${kind}" is not known` };
  const m = memoryCovers({ headroom: headroom({ fresh: true }), needGb: needGb + HEADROOM.reserveGb });
  if (!m.ok) return { ok: false, why: `${m.why} (the game ${needGb} GB + ${HEADROOM.reserveGb} GB kept free)` };
  const d = disk({ root });
  return d.ok ? { ok: true, why: m.why } : { ok: false, why: d.why };
}

/** The script's steps: { steps: [{ cmd, args } | { waitSec }] } or { error }. No script: the run only looks. */
export function readScript(file) {
  if (!file) return { steps: [{ cmd: 'dump', args: {} }] };
  const raw = readJson(file, null);
  const list = Array.isArray(raw) ? raw : raw?.steps;
  if (!Array.isArray(list) || !list.length) return { error: `${file} is not a JSON list of steps ({ "cmd": ... } or { "waitSec": n })` };
  const steps = [];
  for (const [i, s] of list.entries()) {
    if (Number(s?.waitSec) > 0) { steps.push({ waitSec: Number(s.waitSec) }); continue; }
    if (typeof s?.cmd !== 'string') return { error: `${file}: step ${i + 1} has no "cmd" and no "waitSec"` };
    const { cmd, ...args } = s;
    if (cmd === 'quit' || (cmd === 'speed' && Number(args.x) !== 1)) {
      return { error: `${file}: step ${i + 1}: a daily playtest runs to its end at 1x (no ${cmd})` };
    }
    steps.push({ cmd, args });
  }
  return steps.some((s) => s.cmd) ? { steps } : { error: `${file} has no command` };
}

/** The settings of a run from game.json, studio/playthrough.json and the command line, or { error }. */
function settingsOf({ root, engine, exe, durationMin, seed }) {
  const ai = enginesConfig(root)[engine]?.playtest?.aiPlaytest || {};
  const bad = aiPlaytestProblems(ai);
  if (bad.length) return { error: `engines.${engine}.playtest.${bad.join('; ')}` };
  const cfg = playthroughConfig(root);
  if (!cfg.exists) return { error: `No ${CONFIG_REL}: the playthrough lane needs the game's settings (docs/PLAYTHROUGH.md).` };
  const launch = ai.launch || cfg.launch;
  const miss = ['{exe}', '{box}', '{log}'].filter((k) => !launch.includes(k));
  if (miss.length) return { error: `The launch command has no ${miss.join(', ')}: set engines.${engine}.playtest.aiPlaytest.launch` };
  const last = readJson(playtestFile(root, engine), null)?.last;
  const file = exe ? path.resolve(exe) : last?.exe;
  if (!file || !fs.existsSync(file)) return { error: `No promoted build to play (${file || 'none recorded'}): npm run engine -- playtest` };
  const script = readScript(ai.script ? path.resolve(root, ai.script) : '');
  if (script.error) return { error: script.error };
  const minutes = Number(durationMin ?? ai.durationMin ?? 20);
  if (!(minutes > 0)) return { error: `--duration-min ${durationMin} is not a number over 0` };
  const refused = gateFolderRefusal(cfg, root);
  if (refused) return { error: refused };
  return { ai, cfg: { ...cfg, launch }, exe: file, commit: exe ? null : last.commit, steps: script.steps, minutes,
    seed: Number(seed ?? ai.seed ?? 1), persona: ai.persona || 'red', start: ai.start || cfg.startModes[0] || 'new' };
}

/** How the launched job stands: '' while it runs, else how it ended. */
function endedHow(jobsRoot, job) {
  const j = readJob(jobsRoot, job);
  if (!j) return 'its heavy job has no record';
  if (j.end) return `exit code ${j.end.code ?? 'unknown'}`;
  return j.pid && !pidAlive(j.pid, j.identity) ? 'its process was ended from outside' : '';
}

function logTail(file) {
  try { return fs.readFileSync(file, 'utf8').slice(-LOG_TAIL); } catch (err) {
    return `(the game's log could not be read: ${err.message})`;
  }
}

/** Play the script round and round until the time is up. { actualMin, lost: '' | why }. */
function play(m, s, { answerWaitSec, look }) {
  const t0 = Date.now(); const until = t0 + s.minutes * 60000;
  const gapMs = (s.minutes * 60000) / MAX_STEPS;
  let lost = '';
  const rest = (ms) => {
    const end = Math.min(until, Date.now() + ms);
    while (!lost && Date.now() < end) { sleepMs(Math.min(500, end - Date.now())); lost = look(); }
  };
  for (let i = 0; !lost && Date.now() < until; i += 1) {
    const x = s.steps[i % s.steps.length];
    if (x.waitSec) { rest(x.waitSec * 1000); continue; }
    const at = Date.now();
    doStep(m.id, x.cmd, x.args);
    lost = look();
    if (!lost && /^no answer to /.test(R.readSteps(m.id).at(-1)?.error || '') && !send(m.box, 'ping', {}, { waitSec: answerWaitSec }).ok) {
      lost = look() || `it stopped answering (${x.cmd}, then a ping)`;
    }
    rest(gapMs - (Date.now() - at));
  }
  return { actualMin: (Date.now() - t0) / 60000, lost };
}

/** The game's frame times and memory over the run, judged as the speed probe does. null: its bridge has no `perf`. */
function perfOf(m, cfg, root, startupSec, lost) {
  if (!m.caps.includes('perf') || lost) return null;
  const ask = (op, since) => send(m.box, 'perf', { op, since }, { waitSec: cfg.answerWaitSec });
  const a = ask('read', 0);
  if (a.ok === false) return { verdict: 'fail', checks: [], error: a.error };
  ask('stop', 0);
  const summary = summarize((Array.isArray(a.windows) ? a.windows : []).map((w) => normWindow(w)), a.total);
  const settings = perfSettings(readJson(path.join(root, CONFIG_REL), {})?.perf);
  return { summary, rendered: a.rendered ?? null, ...judge({ summary, rendered: a.rendered === true, startupSec, settings }) };
}

/** The report's data as Markdown. */
export function reportText(r) {
  const curve = r.curve.map((c) => `| ${c.step} | ${c.tick ?? '?'} | ${c.money ?? '-'} | ${c.entities ?? '-'} |`);
  const found = r.findings.map((f) => `- [${f.sev}] ${f.kind}: ${f.title}${f.task ? ` (${f.task})` : ''}`);
  const speed = r.perf ? [r.perf.error || '', ...r.perf.checks.map((c) => `-${checkLine(c).slice(1)}`)].filter(Boolean) : [];
  return [`# AI playtest ${r.date}, build ${r.commit}: ${r.ok ? 'PASS' : 'FAIL'}`, '',
    ...r.why.map((w) => `- FAILS: ${w}`),
    `- Playthrough \`${r.run}\` (${r.persona}, seed ${r.seed}, start ${r.start}): \`npm run playthrough -- show ${r.run}\``,
    `- Played ${r.actualMin} of ${r.requestedMin} min at 1x, ${r.steps} steps, ${r.shots} shots`, `- Record: \`${r.record}\``, '',
    '## Findings', '', ...(found.length ? found : ['None.']), '', '## Speed and memory', '', ...(speed.length ? speed : ['Not measured.']),
    '', '## Over the run', '', '| Step | Tick | Money | Entities |', '|---|---|---|---|', ...curve,
    ...(r.logTail ? ['', '## The end of the game\'s log', '', '```', r.logTail, '```'] : []), ''].join('\n');
}

/** Up to 20 dumps spread over the run. */
function curveOf(id, steps) {
  const every = Math.max(1, Math.ceil(steps.length / 20));
  return steps.filter((_, i) => i % every === 0).map((s) => {
    const d = R.readDump(id, s.n);
    const money = d?.money ?? d?.counters?.money ?? null;
    return { step: s.n, tick: d?.tick ?? s.tick ?? null, money, entities: d?.entities?.length ?? null };
  });
}

/** Judge an ended run, write <date>-<commit>-playtest-report.md and .json, and copy them with the shots to uploadDir. */
function report({ root, m, s, played, perf, log }) {
  const steps = R.readSteps(m.id); const shots = steps.filter((x) => x.shot);
  const findings = R.readFindings(m.id).map((f) => ({ fid: f.fid, sev: f.sev, kind: f.kind, title: f.title, task: f.task || null }));
  const off = Math.abs(played.actualMin - s.minutes) / s.minutes;
  const why = [played.lost ? `the game was lost: ${played.lost}` : '',
    !played.lost && off > MAX_DURATION_DEVIATION ? `it ran ${played.actualMin.toFixed(1)} min, not ${s.minutes} (over 15% off)` : '',
    shots.length ? '' : 'no frame was captured', m.chainOk === false ? 'the record\'s chain is broken' : '',
    perf?.verdict === 'fail' ? 'the speed and memory budget failed' : '',
    !played.lost && findings.some((f) => f.sev === 'P0') ? 'a P0 finding' : ''].filter(Boolean);
  const date = isoDay(); const commit = String(s.commit || m.build || 'unknown').slice(0, 7).replace(/[^\w.-]/g, '-');
  const r = { ok: !why.length, why, date, commit, build: m.build, run: m.id, persona: m.persona, seed: m.seed, start: m.start,
    requestedMin: s.minutes, actualMin: Math.round(played.actualMin * 100) / 100, steps: steps.length, shots: shots.length,
    record: relPosix(root, R.runDir(m.id)), findings, perf, curve: curveOf(m.id, steps),
    ...(played.lost ? { logTail: logTail(log) } : {}) };
  const dir = path.join(root, '.studio', 'ai-playtest', `${date}-${commit}`);
  const stem = path.join(dir, `${date}-${commit}-playtest-report`);
  writeJson(`${stem}.json`, r);
  fs.writeFileSync(`${stem}.md`, reportText(r), 'utf8');
  const out = { ...r, reportMd: `${stem}.md`, reportJson: `${stem}.json` };
  if (!s.ai.uploadDir) return out;
  const to = path.join(path.resolve(root, s.ai.uploadDir), `${date}-${commit}-${m.id}`);
  fs.mkdirSync(to, { recursive: true });
  const files = [out.reportMd, out.reportJson, ...shots.map((x) => path.join(R.runDir(m.id), x.shot))];
  for (const f of files) fs.copyFileSync(f, path.join(to, path.basename(f)));
  return { ...out, uploaded: to };
}

/** Launch through the playthrough lane and open its record: { m, startupSec, log } or { error }. */
function open(s, { root, by }) {
  const id = R.newId(); const box = path.resolve(root, s.cfg.box, id);
  const log = path.join(R.runDir(id), 'game.log');
  fs.mkdirSync(path.dirname(log), { recursive: true });
  const launch = s.cfg.launch.replaceAll('{exe}', quoteArg(s.exe)).replaceAll('{log}', quoteArg(log));
  const t0 = Date.now();
  const o = openSession({ ...s.cfg, launch }, { box, seed: s.seed, start: s.start, label: `ai-playtest ${id}`, by });
  if (o.error) return { error: `${o.error}\n${logTail(log)}` };
  const { build = null, game = null, mode = null, caps = [] } = o.ping;
  const m = R.openRecord({ id, persona: s.persona, by, soak: true, build, game, mode, caps, seed: s.seed, start: s.start, fromSave: null,
    box, job: o.job, started: new Date().toISOString(), ended: null, hash: null, saves: [] });
  return { m, log, startupSec: Math.round((Date.now() - t0) / 100) / 10 };
}

/** One run from admission to report: the report, or { ok: false, refused: why } when no game was played. */
export async function runAiPlaytest({ engine = 'unity', exe = null, durationMin = null, seed = null, by = 'ai-playtest' } = {}) {
  const root = REPO_ROOT; // the playthrough lane records here
  const s = settingsOf({ root, engine, exe, durationMin, seed });
  if (s.error) return refuse(s.error);
  const a = admitLaunch({ root, kind: s.cfg.kind });
  if (!a.ok) return refuse(`The game was not started: ${a.why}`);
  const jobsRoot = await heavyRoot();
  const o = open(s, { root, by });
  if (o.error) return refuse(o.error);
  let m = o.m; let e = null; let played; let perf;
  try {
    if (m.caps.includes('perf')) send(m.box, 'perf', { op: 'start' }, { waitSec: s.cfg.answerWaitSec });
    played = play(m, s, { answerWaitSec: s.cfg.answerWaitSec, look: () => endedHow(jobsRoot, m.job) });
    perf = perfOf(m, s.cfg, root, o.startupSec, played.lost);
    if (played.lost) {
      const title = `the game was lost after ${played.actualMin.toFixed(1)} min: ${played.lost}`;
      addFinding(m, { kind: 'blocker', check: 'game-lost', object: 'game', sev: 'P0', by: 'harness', next: 'investigate', title,
        detail: logTail(o.log) }, R.readSteps(m.id).at(-1));
      const manifest = R.readManifest(m.id); // nothing is there to save or to quit
      R.writeManifest({ ...manifest, caps: m.caps.filter((c) => c !== 'save' && c !== 'quit'), capsAtStart: m.caps });
    }
    e = endRun(m.id);
    m = e.m;
  } finally { if (!e) closeSession({ box: m.box, job: m.job }, [], by); }
  for (const f of R.readFindings(m.id)) bundle(m, f);
  const lines = doneReport(m, fileWork(m));
  const r = report({ root, m, s, played, perf, log: o.log });
  const verdict = r.ok ? 'PASS' : `FAIL (${r.why.join('; ')})`;
  emitEvent({ type: 'engine.ai_playtest', agent: by, track: `engine:${engine}`, status: r.ok ? 'ok' : 'warn',
    msg: `AI playtest of ${r.commit}, ${r.actualMin} of ${r.requestedMin} min: ${verdict}`.slice(0, 400),
    meta: { run: r.run, commit: r.commit, ok: r.ok, report: relPosix(root, r.reportMd) } });
  return { ...r, lines };
}

async function main() {
  const argv = process.argv.slice(2); const flag = flagValueOf(argv);
  const engine = flag('engine') || 'unity';
  if (argv.includes('--promote')) {
    const p = await playtest({ engine, ifMoved: true, log: (t) => console.error(t) });
    for (const l of p.lines) console.error(l);
  }
  const by = flag('by') || 'ai-playtest';
  const r = await runAiPlaytest({ engine, exe: flag('exe'), durationMin: flag('duration-min'), seed: flag('seed'), by });
  if (r.refused) emitEvent({ type: 'engine.ai_playtest', agent: by, track: `engine:${engine}`, status: 'warn',
    msg: `AI playtest did not run: ${r.refused}`.slice(0, 400), meta: { ok: false, refused: true } });
  const say = r.refused ? `[ai-playtest] NOT RUN: ${r.refused}`
    : `[ai-playtest] ${r.ok ? 'PASS' : `FAIL (${r.why.join('; ')})`} ${r.reportMd}\n${r.lines.join('\n')}`;
  (r.ok ? console.log : console.error)(argv.includes('--json') ? JSON.stringify(r) : say);
  process.exit(r.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
