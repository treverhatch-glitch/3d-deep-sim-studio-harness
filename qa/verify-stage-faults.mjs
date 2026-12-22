#!/usr/bin/env node
/**
 * qa/verify-stage-faults.mjs — every stage of every pipeline (studio/pipelines.json) is shown refusing something. The
 * consolidation check proves that a stage is called; this proves that it can say no: for each stage the code runs,
 * qa/stage-faults/<domain>.mjs plants one fault, through the pipeline's own entry and with the real check, and that stage
 * has to be the red one. The same input without the fault has to be a pass of that stage: a skip is not a pass.
 *   node qa/verify-stage-faults.mjs [--domain <id>]
 *
 * A file exports `faults({ root, tmp })`, which returns a list of { stage, what, bad, good }. bad and good are functions
 * that return the run's stage rows ([{ id, status, why }]); tmp is an empty folder of their own. says (a RegExp) is what the
 * red row's reason must name. A stage may have more than one fault. A stand-in is allowed for a program that is not here
 * (an editor, a player, a model), never for the check itself.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { stagesInCode } from '../scripts/pipelines-doc.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
/** Stages that only prepare or record for the others and have nothing to refuse. Each says why; a new one is seen in review. */
const NEVER_REFUSES = {
  'asset/select': 'it lists the changed asset files for the stages after it',
  'audio/select': 'it lists the changed sound files for the stages after it',
  'asset/outputs': 'it records what the others let through',
  'audio/outputs': 'it records what the others let through',
  'unity-validation/outputs': 'it records what the others let through',
  'config-kickoff/task': 'it reads the task\'s record for the guards after it',
  'train-verify/quarantine': 'it reads the list in force; the judge refuses',
  'train-verify/lists': 'it reads the lists in force; the judge refuses',
  'lane-hardware/lanes': 'it keeps the studio\'s system lanes up to date and reports what it changed',
  'visual-qa/plan': 'it lists what the landing changed for the stages after it',
};
const only = process.argv.includes('--domain') ? process.argv[process.argv.indexOf('--domain') + 1] : '';
const results = [];
const say = (good, id, text, seen = '') => {
  results.push(Boolean(good));
  console.log(good ? `PASS ${id}: ${text}` : `FAIL ${id}: ${text} -> ${String(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(0, 1200)}`);
};
const isRed = (row) => row?.status === 'fail' || row?.status === 'error';

async function rowsOf(run) {
  try {
    const rows = await run();
    return Array.isArray(rows) ? { rows } : { error: `it returned ${JSON.stringify(rows)?.slice(0, 200)}, not a list of stage rows` };
  } catch (e) { return { error: e.stack || String(e) }; }
}

async function one(domain, f) {
  const id = `${domain}/${f.stage}`;
  const bad = await rowsOf(f.bad);
  const row = bad.rows?.find((r) => r.id === f.stage);
  const others = (bad.rows || []).filter((r) => isRed(r) && r.id !== f.stage).map((r) => r.id);
  const named = !f.says || f.says.test(String(row?.why));
  say(isRed(row) && named, id, `refuses ${f.what}`, bad.error || row || `it did not run; red: ${others.join(', ') || 'nothing'}`);
  const good = await rowsOf(f.good);
  const clean = good.rows?.find((r) => r.id === f.stage);
  say(clean?.status === 'pass', id, 'and passes the same without the fault', good.error || clean || 'it did not run');
}

const { domains } = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'pipelines.json'), 'utf8'));
const inCode = await stagesInCode(domains);
for (const d of domains.filter((x) => !only || x.id === only)) {
  const file = path.join(ROOT, 'qa', 'stage-faults', `${d.id}.mjs`);
  if (!fs.existsSync(file)) { say(false, d.id, 'has its faults planted', `${path.relative(ROOT, file)} is missing`); continue; }
  const tmp = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `faults-${d.id}-`)));
  try {
    const { faults } = await import(pathToFileURL(file).href);
    const list = await faults({ root: ROOT, tmp });
    const bare = inCode[d.id].filter((s) => !NEVER_REFUSES[`${d.id}/${s}`] && !list.some((f) => f.stage === s));
    say(!bare.length, d.id, 'every stage that can refuse has a planted fault', `none for ${bare.join(', ')}`);
    const wrong = list.filter((f) => NEVER_REFUSES[`${d.id}/${f.stage}`] || !inCode[d.id].includes(f.stage)).map((f) => f.stage);
    say(!wrong.length, d.id, 'no fault is planted for a stage the code has not, or that is said to refuse nothing', wrong.join(', '));
    for (const f of list) await one(d.id, f);
  } catch (e) { say(false, d.id, 'its faults ran', e.stack); } finally {
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
const passed = results.filter(Boolean).length;
console.log(`STAGE-FAULTS verify summary: ${passed}/${results.length} PASS`);
process.exitCode = results.length && passed === results.length ? 0 : 1;
