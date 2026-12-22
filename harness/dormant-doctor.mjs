/**
 * harness/dormant-doctor.mjs — is everything that was built also in effect in this studio, and what one change turns it on?
 * npm run features -- doctor (harness/features-doctor.mjs) prints it, and the daily digest its short form. Rows:
 *   feature   the features of features-doctor.mjs, held to the land script's own echo: a hint it leaves out is not in effect
 *   hint      each hint of land-contract.mjs the land script does not name in its "[land-contract]" line
 *   stage     each stage of studio/pipelines.json: does a gate reach it (registry.mjs's rules), and did it run (its records)
 *   orphan    a file of harness/pipelines no row names
 *   setting   each fragment of config-schemas: a switch this studio turned off, or one a new game starts with and it lacks
 * Status: IN_EFFECT, PARTIAL (some of it, or wired and not run yet), NOT_IN_EFFECT, UNKNOWN (what would say so could not be
 * read: a problem in itself). Tools a person runs by hand (a row's "operator" list) are no features. It changes nothing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { keysOf, loadFragments, mergedDefaults } from './config-registry.mjs';
import { readJson } from './fsafe.mjs';
import { isObj, isOff } from './helpers.mjs';
import { contractHints, hintsIgnored, lastEcho } from './land-contract.mjs';

const RUNS = 10;
const rowOf = (kind, id, status, evidence, turnOn = '') => ({ kind, id, status, evidence, ...(turnOn ? { turnOn } : {}) });
const script = (hint) => `the land script reads ${hint} and names it in its "[land-contract] honours" line`;
/** The one change that turns a feature on, by its name in features-doctor.mjs. <x>: the engine. */
const TURN_ON = {
  'play.watch early red': 'set engines.<x>.play.watch with a "fail" pattern in studio/game.json',
  landProbe: 'npm run engine -- probe on, once the land script honours it',
  'Play map fill': 'add entries to engines.<x>.play.focus.map (npm run engine -- play-map --propose)',
  'fullLand.parts': 'set engines.<x>.fullLand.parts in studio/game.json',
  'dev speed': 'npm run engine -- speed <n>',
  'rules.times': 'set engines.<x>.rules.times: the file the rules tests write their times to',
  'warm editor': 'set engines.<x>.warm: true in studio/game.json',
  'gates / landAhead': 'set engines.<x>.landAhead (docs/LAND-AHEAD.md), or a second gate in engines.<x>.gates',
  'runner speed options': 'the land script starts its test runner with its speed options and prints "runner speed options on"',
  'known red on target': 'the land script counts STUDIO_LAND_KNOWN_RED as known reds',
  'flaky list': 'list the tests in engines.<x>.flakyTests',
  'picture judge': 'give an engines.<x>.afterLand step a judge: { tool, rubric }',
  'weakening check': 'take engines.<x>.weakening.mode "off" out of studio/game.json',
};

/** The rows of features-doctor's scan, held to the echo, each with the one change that turns it on. */
function featureRows(scan, { echo = null, hintOf = () => null, engine = '<x>' } = {}) {
  const honoured = new Set(echo?.honoured || []);
  return scan.rows.map((r) => {
    const hint = hintOf(r);
    const deaf = Boolean(hint && echo && !honoured.has(hint));
    const row = deaf ? { status: 'NOT_IN_EFFECT', evidence: `the land script's own list of what it honours leaves out ${hint}` } : r;
    const fix = deaf || (hint && !TURN_ON[r.name]) ? script(hint) : TURN_ON[r.name] || 'see docs/ENGINE-TRACKS.md';
    return rowOf('feature', r.name, row.status, row.evidence, row.status === 'IN_EFFECT' ? '' : fix.replaceAll('<x>', engine));
  });
}

/** Every sent hint the land script does not honour. No echo at all is one row: none of them is known to be honoured. */
function hintRows({ engine, echo }) {
  if (!engine) return [];
  const sent = contractHints({ engine });
  if (!echo) {
    const why = `no "[land-contract]" line of the ${engine} land script: none of ${sent.length} hints is known to be honoured`;
    const fix = 'the land script prints "[land-contract] honours v1: <the hints it reads>"';
    return [rowOf('hint', 'land contract', 'NOT_IN_EFFECT', why, fix)];
  }
  const left = new Set(hintsIgnored({ sent, echo }));
  return sent.map((h) => (left.has(h.name) ? rowOf('hint', h.name, 'NOT_IN_EFFECT', `sent and not honoured: ${h.what}`, script(h.name))
    : rowOf('hint', h.name, 'IN_EFFECT', 'the land script says it honours it')));
}

// ---------- the pipelines ----------

/** The last RUNS records of a domain, newest first. One that cannot be read counts as none of its stages. */
function recordsOf(root, domain) {
  const dir = path.join(root, '.studio', 'records', domain);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((n) => n.endsWith('.json')).map((n) => path.join(dir, n))
    .map((f) => ({ f, at: fs.statSync(f).mtimeMs })).sort((a, b) => b.at - a.at).slice(0, RUNS)
    .map(({ f }) => readJson(f, null)).filter((r) => Array.isArray(r?.stages));
}

const WAITS = 'nothing to switch: it runs when a change needs it, or set what its reason names';

/** A stage no gate reaches is not in effect; one that is reached is judged by what its pipeline's last records say of it. */
function stageRow(row, stage, { broken, records }) {
  const say = (status, evidence, turnOn) => rowOf('stage', `${row.id}/${stage.id}`, status, evidence, turnOn);
  if (broken) return say('NOT_IN_EFFECT', broken, 'wire it: node qa/verify-pipeline-consolidation.mjs names the missing call');
  const mine = records.map((r) => ({ key: r.key, s: r.stages.find((s) => s.id === stage.id) })).filter((x) => x.s);
  const ran = mine.find((x) => ['pass', 'fail', 'error'].includes(x.s.status));
  if (ran) return say('IN_EFFECT', `ran for ${ran.key}: ${ran.s.status}`);
  const idle = `it applied to none of the last ${mine.length} run(s): ${mine[0]?.s.why || mine[0]?.s.status}`;
  if (mine.length) return say('PARTIAL', idle, WAITS);
  if (records.length) return say('IN_EFFECT', `inside the ${row.id} pipeline, which ran for ${records[0].key}`);
  return say('PARTIAL', `wired to the ${row.gate.kind} gate; no run is on record yet`, 'nothing to switch: its gate runs it next time');
}

/** The rows of studio/pipelines.json, by the verifier's own rules. The code it reads is the harness beside this file. */
export async function pipelineRows({ root, codeRoot }) {
  const unknown = (evidence) => [rowOf('stage', 'pipelines', 'UNKNOWN', evidence, 'npm install, then run the doctor again')];
  try {
    const { codeReader, moduleGraph } = await import('./pipelines/graph.mjs');
    const { isOpen, orphanProblems, readRegistry, rowProblems } = await import('./pipelines/registry.mjs');
    const { registry, problems } = readRegistry(path.join(codeRoot, 'studio', 'pipelines.json'));
    if (problems.length) return unknown(`studio/pipelines.json: ${problems[0]}`);
    const [code, graph] = [codeReader(codeRoot), moduleGraph(codeRoot)];
    const rows = registry.domains.flatMap((row) => {
      const p = rowProblems(code, graph, row);
      const way = isOpen(row) ? 'its pipeline is not wired to a gate yet' : [...p.R1, ...p.R3, ...p.R4][0];
      const records = recordsOf(root, row.id);
      const cut = (s) => p.R5.find((x) => x.startsWith(`stage ${s.id}: `)) || p.R6.find((x) => x.startsWith(`${s.module} `));
      return row.stages.map((s) => stageRow(row, s, { records, broken: way || cut(s) }));
    });
    const fix = 'name it in a row of studio/pipelines.json and call it from its pipeline, or delete it';
    return [...rows, ...orphanProblems(registry, graph).map((x) => rowOf('orphan', x.split(' ')[0], 'NOT_IN_EFFECT', x, fix))];
  } catch (err) { return unknown(`the pipelines could not be read: ${err.message}`); }
}

// ---------- the settings ----------

const at = (o, key) => key.split('.').reduce((v, k) => (isObj(v) ? v[k] : undefined), o);
const leaves = (o, key) => (!isObj(o) ? [[key, o]]
  : Object.entries(o).filter(([k]) => !k.startsWith('_')).flatMap(([k, v]) => leaves(v, `${key}.${k}`)));
const off = (v) => v === false || (typeof v === 'string' && isOff(v));

/** One row a fragment: its switched-off leaves, the switches a new game starts with and this one lacks, its own problems. */
export function settingRows({ fragments, cfg }) {
  const starter = mergedDefaults(fragments);
  return fragments.map((f) => {
    const say = (status, evidence, turnOn) => rowOf('setting', f.id, status, evidence, turnOn);
    const mine = (o) => keysOf(f).flatMap((k) => (at(o, k) === undefined ? [] : leaves(at(o, k), k)));
    const bad = typeof f.validate === 'function' ? f.validate(cfg) || [] : [];
    if (bad.length) return say('NOT_IN_EFFECT', `a wrong value is not used: ${bad[0]}`, 'correct it in studio/game.json');
    const dead = mine(cfg).filter(([k, v]) => off(v) && !off(at(starter, k))).map(([k]) => k);
    const names = dead.join(', ');
    if (dead.length) return say('NOT_IN_EFFECT', `switched off in studio/game.json: ${names}`, `take ${names} out of studio/game.json`);
    const unset = mine(starter).filter(([k, v]) => v === true && at(cfg, k) === undefined).map(([k]) => k);
    if (!unset.length) return say('IN_EFFECT', 'as set, or the harness\'s own values');
    return say('PARTIAL', `not set here, and a new game starts with it on: ${unset.join(', ')}`,
      `set ${unset.map((k) => `${k}: true`).join(', ')} in studio/game.json`);
  });
}

async function settings(root) {
  const file = path.join(root, 'studio', 'game.json');
  try {
    const cfg = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')) : {};
    return settingRows({ fragments: await loadFragments(), cfg });
  } catch (err) {
    return [rowOf('setting', 'studio/game.json', 'UNKNOWN', `the settings could not be read: ${err.message}`, 'repair studio/game.json')];
  }
}

// ---------- all of it ----------

const count = (rows, status) => rows.filter((r) => r.status === status).length;

/**
 * Every row and the counts: { rows, inEffect, partial, off, unknown }. scan, echo, hintOf: features-doctor.mjs's.
 * wiring false leaves the pipelines out (reading the whole harness takes half a minute).
 */
export async function dormantScan({ root, codeRoot = root, engine = null, scan, echo = null, hintOf, wiring = true }) {
  const said = echo || (engine ? lastEcho(root, engine) : null);
  const rows = [...(engine ? featureRows(scan, { echo: said, hintOf, engine }) : []), ...hintRows({ engine, echo: said }),
    ...(wiring ? await pipelineRows({ root, codeRoot }) : []), ...(await settings(root))];
  return { rows, inEffect: count(rows, 'IN_EFFECT'), partial: count(rows, 'PARTIAL'), off: count(rows, 'NOT_IN_EFFECT'),
    unknown: count(rows, 'UNKNOWN') };
}

/** The scan as text: the counts, then each row that is not in effect with the one change that turns it on. */
export function dormantText(d) {
  const say = (r) => `${r.kind} ${r.id}: ${r.status.replaceAll('_', ' ')}: ${r.evidence}${r.turnOn ? `\n    turn it on: ${r.turnOn}` : ''}`;
  const order = ['UNKNOWN', 'NOT_IN_EFFECT', 'PARTIAL'];
  return [`Built: ${d.rows.length}. In effect: ${d.inEffect}. Partly: ${d.partial}. Not in effect: ${d.off}. Unknown: ${d.unknown}.`,
    ...order.flatMap((s) => d.rows.filter((r) => r.status === s)).map(say)].join('\n');
}

/** For the daily digest: one line, or none in a studio with no engine or nothing dormant. */
function dormantLine(d) {
  const dead = d.rows.filter((r) => r.kind !== 'hint' && (r.status === 'NOT_IN_EFFECT' || r.status === 'UNKNOWN'));
  if (!dead.length) return '';
  const names = `${dead.slice(0, 4).map((r) => r.id).join(', ')}${dead.length > 4 ? ', ...' : ''}`;
  return `Built, not in effect: ${dead.length} (${names}). What turns each on: npm run features -- doctor.`;
}

/** For harness/digest.mjs: [line] or []. A studio with no engine has none; a doctor that fails says so in the line. */
export async function dormantDigestLines({ root }) {
  try {
    const { engineNames } = await import('./engine-tracks.mjs');
    const engine = engineNames(root)[0];
    if (!engine) return [];
    const { featuresScan } = await import('./features-doctor.mjs');
    const line = dormantLine(await dormantScan({ root, engine, ...(await featuresScan({ root, engine })), wiring: false }));
    return line ? [line] : [];
  } catch (err) { return [`The features doctor did not run: ${err.message}`]; }
}
