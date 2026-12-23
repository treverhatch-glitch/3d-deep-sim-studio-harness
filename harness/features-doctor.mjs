#!/usr/bin/env node
/**
 * harness/features-doctor.mjs — is each built speed and quality feature really in effect in the last real runs?
 * FEATURES lists the 14 features, each with the hint it needs (or null) and the log wording that shows it in effect or
 * not. doctorScan is pure: per feature, a status (IN_EFFECT, PARTIAL, NOT_IN_EFFECT) and the evidence line it rests on.
 * Rules, in order: (a) the feature's hint is not read by the land script and no sampled line shows the feature in effect:
 * NOT_IN_EFFECT; (a2) a feature with eventsProve and its own event rows: IN_EFFECT when the rows are at least the log
 * lines, else PARTIAL; (b) no log line and no in-effect line: NOT_IN_EFFECT; (c) a not-in-effect line and no in-effect line:
 * NOT_IN_EFFECT; (d) an in-effect line: IN_EFFECT, or PARTIAL when a not-in-effect line also shows; (e) PARTIAL.
 * The land script's reads and echo come from harness/land-contract.mjs; hints that no echo honours are "ignored".
 *   node harness/features-doctor.mjs doctor [--engine <x>] [--quick] [--json]   (then harness/dormant-doctor.mjs; --quick: no stages)
 * One feature.dormant event and one land.contract.hint_ignored event a day at most (state: .studio/features-doctor.json).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, readRecentEvents, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { contractHints, hintsIgnored, parseEcho } from './land-contract.mjs';

const FILE = fileURLToPath(import.meta.url);
const SAMPLE_MAX = 160;

/** The 14 features, in order. inEffect and notInEffect are regex sources, matched against a log line or an event row. */
export const FEATURES = Object.freeze([
  // eventsProve: the feature emits its own events ONLY when it acts (a watched run saw a failure and stopped), so its
  // event rows prove it fired, whatever the oldest log lines say about the config. Only this feature has it.
  // events: the event types it emits, matched against the event's JSON (harness/land-watch.mjs emits first_red;
  // harness/unity-gate.mjs emits engine.land with meta.early when a run ended at the first failure).
  { n: 1, name: 'play.watch early red', hint: null, eventsProve: true,
    events: ['"type":"engine\\.land\\.first_red"', '"type":"engine\\.land",.*"early":\\{'],
    inEffect: ['ended at (its|the) first failure'], notInEffect: ['early stop is off'] },
  { n: 2, name: 'landProbe', hint: 'STUDIO_LAND_PROBE', events: [],
    inEffect: ['STUDIO_LAND_PROBE=1', 'the probe lands nothing'], notInEffect: ['probe is off'] },
  { n: 3, name: 'Play map fill', hint: null, events: [],
    inEffect: ['mapped by play\\.focus', 'rules\\.focus\\.map\\)'], notInEffect: ['no play\\.focus\\.map entry'] },
  { n: 4, name: 'fullLand.parts', hint: null, events: [],
    inEffect: ['kept green from an earlier check', 'this is a full run'], notInEffect: ['not a full run'] },
  { n: 5, name: 'dev speed', hint: 'STUDIO_DEV_SPEED', events: [],
    inEffect: ['\\[game-speed\\] honoured', 'Dev speed: [1-9]'],
    notInEffect: ['Dev speed: normal speed', 'STUDIO_DEV_SPEED is off'] },
  { n: 6, name: 'rules.times', hint: null, events: [],
    inEffect: ['the parts took \\d+ s'], notInEffect: ['no rules timings'] },
  { n: 7, name: 'warm editor', hint: 'STUDIO_EDITOR_SERVICE', events: [],
    inEffect: ['warm land on', 'via the warm editor'],
    notInEffect: ['no warm editor for this land run', 'STUDIO_EDITOR_SERVICE=off'] },
  { n: 8, name: 'graphics split', hint: 'STUDIO_UNITY_GRAPHICS_SPLIT', events: [],
    inEffect: ['Graphics split: .* graphics device'], notInEffect: ['STUDIO_UNITY_GRAPHICS_SPLIT=off'] },
  { n: 9, name: 'gates / landAhead', hint: null, events: [],
    inEffect: ['landed on the land run done ahead', '\\[land-verified\\] honoured'],
    notInEffect: ['two land runs at once are on, not used'] },
  { n: 10, name: 'runner speed options', hint: null, events: [],
    inEffect: ['runner speed options? on'], notInEffect: ['runner speed options? off', 'no speed options'] },
  { n: 11, name: 'known red on target', hint: 'STUDIO_LAND_KNOWN_RED', events: [],
    inEffect: ['the target alone'], notInEffect: ['is not told they are known red'] },
  { n: 12, name: 'flaky list', hint: null, events: [],
    inEffect: ['flakyTests', 'flaky list'], notInEffect: ['no flaky list'] },
  { n: 13, name: 'picture judge', hint: null, events: [],
    inEffect: ['picture judge .* (green|red|passed)'], notInEffect: ['no picture judge'] },
  { n: 14, name: 'weakening check', hint: null, events: [],
    inEffect: ['weakening check: (green|red|ok)'], notInEffect: ['weakening check is off'] },
]);

const rx = (src) => new RegExp(src);
const anyMatch = (srcs, text) => (srcs || []).some((s) => rx(s).test(String(text)));
const quote = (s) => `${s.where}: ${String(s.text).slice(0, SAMPLE_MAX)}`;

/**
 * Pure. features: the evidence list ({ n, logLines, eventRows, samples: [{ where, text }] }); scriptReads: the STUDIO_ names
 * the land script reads (null: not known, so rule (a) is not applied); contractEcho: parseEcho's result or null.
 */
export function doctorScan({ engine = null, features = [], scriptReads = null, contractEcho = null } = {}) {
  const reads = Array.isArray(scriptReads) ? new Set(scriptReads) : null;
  const byN = new Map((features || []).map((f) => [f.n, f]));
  const honoured = new Set(contractEcho && Array.isArray(contractEcho.honoured) ? contractEcho.honoured : []);
  const rows = FEATURES.map((def) => {
    const ev = byN.get(def.n) || {};
    const samples = Array.isArray(ev.samples) ? ev.samples : [];
    const logLines = Number(ev.logLines) || 0;
    const inS = samples.filter((s) => anyMatch(def.inEffect, s.text));
    const notS = samples.filter((s) => anyMatch(def.notInEffect, s.text));
    const row = (status, evidence) => ({ n: def.n, name: def.name, status, evidence });
    if (def.hint && reads && !reads.has(def.hint) && !honoured.has(def.hint) && !inS.length) {
      return row('NOT_IN_EFFECT', `the land script never reads ${def.hint}`);
    }
    // A feature that emits its own events only when it acts: its event rows prove it fired. At least as many rows as log
    // lines of any kind: IN_EFFECT; fewer: PARTIAL. The earlier not-in-effect line (config, from the oldest runs) is quoted.
    if (def.eventsProve && ev.eventRows > 0) {
      const earlier = notS.length ? `; earlier: ${notS[0].where}: ${String(notS[0].text).slice(0, 120)}` : '';
      const status = ev.eventRows >= logLines ? 'IN_EFFECT' : 'PARTIAL';
      return row(status, `${ev.eventRows} event row(s) of its own (emitted only when it acts)${earlier}`);
    }
    if (logLines === 0 && !inS.length) return row('NOT_IN_EFFECT', 'no line of the last runs shows it (0 log lines)');
    if (notS.length && !inS.length) return row('NOT_IN_EFFECT', quote(notS[0]));
    if (inS.length) return row(notS.length ? 'PARTIAL' : 'IN_EFFECT', quote(inS[0]));
    return row('PARTIAL', samples.length ? quote(samples[0]) : 'no sample line');
  });
  const ignored = hintsIgnored({ sent: contractHints({ engine }).map((h) => h.name), echo: contractEcho });
  const dormant = rows.filter((r) => r.status === 'NOT_IN_EFFECT').map((r) => r.n);
  return { rows, ignored, dormant };
}

const listFiles = (dir) => {
  try {
    return fs.readdirSync(dir).filter((f) => f.endsWith('.out.log')).sort().map((f) => path.join(dir, f));
  } catch {
    return [];
  }
};

/**
 * The evidence list from the studio's own files: train run logs (.studio/train/runs/*.out.log, the newest `days` days by
 * mtime) and recent event rows. Per feature: counts of the lines and rows that match any of its patterns, and up to two
 * samples (the first and the last), each { where: "<file>:<line>", text }. `events` overrides readRecentEvents (tests).
 */
export function gatherEvidence({ root = REPO_ROOT, engine = null, days = 3, events = null } = {}) {
  const runDir = path.join(root, '.studio', 'train', 'runs');
  const cutoff = Date.now() - days * 86400000;
  const logs = listFiles(runDir).filter((f) => {
    try { return fs.statSync(f).mtimeMs >= cutoff; } catch { return false; }
  });
  const rows = events || (() => { try { return readRecentEvents(5000); } catch { return []; } })();
  const recent = rows.filter((e) => !e?.ts || Date.parse(e.ts) >= cutoff);
  const logText = logs.map((f) => ({ f, lines: fs.readFileSync(f, 'utf8').split(/\r?\n/) }));
  const out = FEATURES.map((def) => {
    const pats = [...def.inEffect, ...def.notInEffect].map(rx);
    const hit = (t) => pats.some((p) => p.test(t));
    const found = [];
    let logLines = 0;
    for (const { f, lines } of logText) {
      lines.forEach((line, i) => {
        if (!hit(line)) return;
        logLines += 1;
        found.push({ where: `${path.basename(f)}:${i + 1}`, text: line.slice(0, SAMPLE_MAX * 2) });
      });
    }
    // Only a feature with its own event types counts event rows, and only rows of those types; a broad text match proves nothing.
    let eventRows = 0;
    const evPats = def.events.map(rx);
    if (evPats.length) {
      recent.forEach((e, i) => {
        const s = JSON.stringify(e);
        if (!evPats.some((p) => p.test(s))) return;
        eventRows += 1;
        found.push({ where: `events.jsonl:${i + 1}`, text: s.slice(0, SAMPLE_MAX * 2) });
      });
    }
    const samples = found.length > 2 ? [found[0], found[found.length - 1]] : found;
    return { n: def.n, name: def.name, logLines, eventRows, samples };
  });
  return { engine, logs: logs.length, features: out };
}

// ---- the CLI ----

const STATE_FILE = path.join(REPO_ROOT, '.studio', 'features-doctor.json');
const today = () => new Date().toISOString().slice(0, 10);

/** The names of the land script's STUDIO_* reads, from the files of its command that exist; null when none is found. */
function scriptReadsOf(root, landCmd) {
  if (!landCmd) return null;
  const files = String(landCmd).split(/\s+/).map((t) => t.replace(/^["']|["']$/g, ''))
    .map((t) => path.resolve(root, t)).filter((p) => { try { return fs.statSync(p).isFile(); } catch { return false; } });
  if (!files.length) return null;
  const names = new Set();
  for (const f of files) for (const m of fs.readFileSync(f, 'utf8').matchAll(/STUDIO_[A-Z0-9_]+/g)) names.add(m[0]);
  return [...names].sort();
}

/** The "[land-contract]" echo of the newest train run log, or null. */
function echoOf(root) {
  const files = listFiles(path.join(root, '.studio', 'train', 'runs'));
  if (!files.length) return null;
  const newest = files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
  return parseEcho(fs.readFileSync(newest, 'utf8'));
}

/** Up to three short lines for the daily digest: how many features are in effect, which are not, how many hints are ignored. */
export function doctorDigestLines(scan) {
  const rows = scan?.rows || [];
  const on = rows.filter((r) => r.status === 'IN_EFFECT').length;
  const off = rows.filter((r) => r.status === 'NOT_IN_EFFECT').map((r) => r.name);
  const ignored = scan?.ignored || [];
  const lines = [`Features in effect: ${on} of ${rows.length}.`];
  const shown = off.slice(0, 5).join('; ');
  const more = off.length > 5 ? `; and ${off.length - 5} more` : '';
  lines.push(off.length ? `Not in effect: ${shown}${more}.` : 'Not in effect: none.');
  lines.push(`Hints the land script ignores: ${ignored.length}.`);
  return lines.slice(0, 3);
}

/** Emits an event at most once a day per key, recorded in the state file. */
function onceADay(state, key, emit) {
  if (state[key] === today()) return;
  emit();
  state[key] = today();
}

/** The 14 features' scan of a studio, for harness/dormant-doctor.mjs: { scan, echo, hintOf, logs }. */
export async function featuresScan({ root = REPO_ROOT, engine }) {
  const { engineTarget } = await import('./engine-tracks.mjs');
  const ev = gatherEvidence({ root, engine });
  const echo = echoOf(root);
  const land = engine ? engineTarget(engine, { root })?.land : null;
  const scan = doctorScan({ engine, features: ev.features, scriptReads: scriptReadsOf(root, land), contractEcho: echo });
  const hints = new Map(FEATURES.map((f) => [f.name, f.hint]));
  return { scan, echo, hintOf: (r) => hints.get(r.name) || null, logs: ev.logs };
}

async function main(argv) {
  const cmd = argv[0] && !argv[0].startsWith('--') ? argv[0] : 'doctor';
  if (cmd !== 'doctor') {
    console.error('usage: node harness/features-doctor.mjs doctor [--engine <x>] [--json]');
    return 64;
  }
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : null; };
  const { engineNames } = await import('./engine-tracks.mjs');
  const engine = opt('--engine') || engineNames()[0] || null;
  const found = await featuresScan({ root: REPO_ROOT, engine });
  const { scan } = found;
  if (!found.logs) console.log('MISSING TELEMETRY: no train run logs');
  const { dormantScan, dormantText } = await import('./dormant-doctor.mjs');
  const built = await dormantScan({ root: REPO_ROOT, engine, ...found, wiring: !argv.includes('--quick') });
  // The autonomous standards (harness/autonomous-standards.json) against the event types of the same recent events.
  let audit = null;
  let auditErr = null;
  try {
    const { readRegistry, auditRegistry } = await import('./autonomous-standards.mjs');
    const reg = readRegistry(REPO_ROOT);
    let types = [];
    try { types = readRecentEvents(5000).map((e) => String(e?.type || '')); } catch { types = []; }
    audit = { ...auditRegistry({ reg, eventTypes: types }), auto: reg.standards.filter((e) => e.status === 'autonomous').length };
  } catch (err) { auditErr = err; }
  const standardsLine = audit
    ? `standards: ${audit.auto} autonomous, ${audit.gaps.length} gaps; no event of the last runs for: ${audit.silent.join(', ') || 'none'}`
    : `standards: registry unreadable (${auditErr?.message || 'unknown error'})`;
  if (argv.includes('--json')) {
    console.log(JSON.stringify({ ...scan, built }, null, 2));
  } else {
    for (const r of scan.rows) console.log(`#${r.n} ${r.name}: ${r.status}: ${r.evidence}`);
    console.log(`hints ignored: ${scan.ignored.join(', ') || 'none'}`);
    console.log(standardsLine);
    console.log(dormantText(built));
  }
  const state = readJson(STATE_FILE, {}) || {};
  if (audit && (audit.gaps.length || audit.silent.length)) {
    onceADay(state, 'autonomyDay', () => emitEvent({
      type: 'autonomy.gap', agent: 'harness', to: 'producer', status: 'warn',
      msg: `${audit.gaps.length} standard gap(s), ${audit.silent.length} silent standard(s)`,
      meta: { engine, gaps: audit.gaps, silent: audit.silent },
    }));
  }
  if (scan.dormant.length) {
    onceADay(state, 'dormantDay', () => emitEvent({
      type: 'feature.dormant', agent: 'harness', to: 'producer', status: 'warn',
      msg: `${scan.dormant.length} feature(s) not in effect (${scan.dormant.map((n) => `#${n}`).join(', ')})`,
      meta: { engine, dormant: scan.rows.filter((r) => r.status === 'NOT_IN_EFFECT').map((r) => r.name) },
    }));
  }
  if (scan.ignored.length) {
    onceADay(state, 'ignoredDay', () => emitEvent({
      type: 'land.contract.hint_ignored', agent: 'harness', to: 'producer', status: 'warn',
      msg: `the land script ignores ${scan.ignored.length} hint(s)`,
      meta: { engine, ignored: scan.ignored },
    }));
  }
  try { writeJson(STATE_FILE, state); } catch { /* the state is only the once-a-day bound */ }
  return 0;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
