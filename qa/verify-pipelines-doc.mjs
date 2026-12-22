#!/usr/bin/env node
/** qa/verify-pipelines-doc.mjs — docs/PIPELINES.md, studio/pipelines.json and the pipelines in the code name the same stages. */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { listOf, stagesInCode, unregistered, withList } from '../scripts/pipelines-doc.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => { total += 1; if (good) passed += 1; console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 700)}`); };
const { domains } = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'pipelines.json'), 'utf8'));
const inCode = await stagesInCode(domains);
const page = fs.readFileSync(path.join(ROOT, 'docs', 'PIPELINES.md'), 'utf8').replace(/\r\n/g, '\n');

const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'pipelines-doc.mjs'), '--check'], { encoding: 'utf8', windowsHide: true });
ok('the page, the registry and the code agree', r.status === 0, `${r.stdout}${r.stderr}`);
ok('every pipeline defines its stages', domains.every((d) => inCode[d.id].length > 1), inCode);
const lost = domains.map((d) => ({ ...d, stages: d.stages.filter((s) => s.id !== 'judge') }));
ok('a stage the registry has lost is named', unregistered(lost, inCode).join().includes('stage "judge"') && !unregistered(domains, inCode).length);
ok('a changed registry makes the page out of date', withList(page, listOf(lost, inCode)) !== page && withList(page, listOf(domains, inCode)) === page);
let threw = '';
try { withList('no marks', 'x'); } catch (e) { threw = e.message; }
ok('a page without its marks is refused', /has lost its/.test(threw), threw);
console.log(`PIPELINES-DOC verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
