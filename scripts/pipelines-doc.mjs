#!/usr/bin/env node
/**
 * scripts/pipelines-doc.mjs — the list of pipelines and stages in docs/PIPELINES.md, written from studio/pipelines.json and
 * from the pipelines the code defines, so the page, the registry and the code cannot say three things.
 *   node scripts/pipelines-doc.mjs            writes the list
 *   node scripts/pipelines-doc.mjs --check    exit 1 when the list is out of date, or the code runs a stage the registry has not
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOC = path.join('docs', 'PIPELINES.md');
const BEGIN = /<!-- pipelines:begin[^\n]*-->\n/;
const END = '<!-- pipelines:end -->';
const WHEN = { 'task-done': 'task done', 'start-gate': 'session start', 'unity-land': 'the engine train', 'gates-json': 'npm run verify',
  ci: 'the release' };
const short = (f) => f.replace(/^harness\//, '');

/** { domain: [stage ids in the order they run] } of the code. */
export async function stagesInCode(domains) {
  const { definedStages } = await import(pathToFileURL(path.join(ROOT, 'harness', 'pipelines', 'run.mjs')).href);
  const out = {};
  for (const d of domains) {
    await import(pathToFileURL(path.join(ROOT, d.canonical)).href);
    out[d.id] = definedStages(d.id);
  }
  return out;
}

/** Stages the code runs and the registry does not name: they would run with nobody checking that they are wired. */
export const unregistered = (domains, inCode) => domains.flatMap((d) => (inCode[d.id] || [])
  .filter((id) => !d.stages.some((s) => s.id === id))
    .map((id) => `${d.id}: the code runs stage "${id}", studio/pipelines.json does not name it`));

/** The markdown between the two marks. */
export function listOf(domains, inCode) {
  const code = (x) => `\`${x}\``;
  const rows = domains.map((d) => `| ${[`[${code(d.id)}](#${d.id})`, code(short(d.canonical)),
    `${WHEN[d.gate.kind] || d.gate.kind}: ${code(short(d.gate.chain[0]))}`, inCode[d.id].length,
    d.stages.length - inCode[d.id].length].join(' | ')} |`);
  const parts = domains.map((d) => {
    const run = inCode[d.id].map((id) => d.stages.find((s) => s.id === id)).filter(Boolean);
    const rest = d.stages.filter((s) => !run.includes(s));
    const name = (s) => `\`${s.id}\` (\`${short(s.module)}\`)`;
    return [`### ${d.id}`, '', `Its stages, in order: ${run.map(name).join(', ')}.`,
      ...(rest.length ? ['', `Parts that run at another place of the same way: ${rest.map(name).join(', ')}.`] : [])].join('\n');
  });
  return [`Paths are under \`harness/\` where they name no other folder. ${domains.length} pipelines.`, '',
    '| Domain | Canonical pipeline | Started by | Stages | Parts elsewhere |', '|---|---|---|---|---|', ...rows, '', parts.join('\n\n'),
      ''].join('\n');
}

export function withList(text, list) {
  const at = BEGIN.exec(text);
  const end = text.indexOf(END);
  if (!at || end < at.index) throw new Error(`${DOC} has lost its pipelines:begin or pipelines:end mark`);
  return `${text.slice(0, at.index + at[0].length)}${list}${text.slice(end)}`;
}

async function main() {
  const { domains } = JSON.parse(fs.readFileSync(path.join(ROOT, 'studio', 'pipelines.json'), 'utf8'));
  const inCode = await stagesInCode(domains);
  const problems = unregistered(domains, inCode);
  const file = path.join(ROOT, DOC);
  const was = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const now = withList(was, listOf(domains, inCode));
  if (process.argv.includes('--check')) {
    if (now !== was) problems.push(`${DOC} is out of date: node scripts/pipelines-doc.mjs`);
  } else if (now !== was) fs.writeFileSync(file, now);
  for (const p of problems) console.error(`[pipelines-doc] FAIL ${p}`);
  const stages = Object.values(inCode).flat().length;
  if (!problems.length) console.log(`[pipelines-doc] PASS ${domains.length} pipelines, ${stages} stages: code, registry and page agree`);
  process.exitCode = problems.length ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
