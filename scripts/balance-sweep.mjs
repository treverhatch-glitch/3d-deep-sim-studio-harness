#!/usr/bin/env node
/**
 * scripts/balance-sweep.mjs — reads the balance report the game's C# simulator wrote, shows it and holds it to its rules.
 *   dotnet run --project tools/SimCli -- sweep --out report.json      in the game: plays many seeds, one tuning knob if asked
 *   npm run tune -- sweep --from <report.json> [--write]                 the table; --write also keeps it in studio/balance/latest.md
 * Exit 1 when a rule of the report fails (harness/balance-invariants.mjs says which seeds) or it can't be read. A proxy: a
 * person picks the number (studio/balance/decision-*.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { invariantTable, reportProblems } from '../harness/balance-invariants.mjs';
import { flagOf } from '../harness/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = flagOf(argv);
const fail = (text) => {
  console.error(`[balance] FAIL ${text}`);
  process.exitCode = 1;
};

const COLUMNS = ['win rate', 'median win tick', 'fastest–slowest', 'lost', 'broken', 'in band'];
const cells = (r) => [
  `${Math.round(r.winRate * 100)}%`,
  r.medianTick ?? '–',
  r.minTick === null ? '–' : `${r.minTick}–${r.maxTick}`,
  r.lost,
  r.broken,
  r.inBand === null ? '–' : r.inBand ? 'yes' : 'no',
];

/** The report as the Markdown a person reads. */
function tableOf(report) {
  const { sim, knob, current, rows, scenario, seeds } = report;
  const label = (r) => (r.value === null ? 'as shipped (current)' : `${r.value}${r.value === current ? ' (current)' : ''}`);
  return [
    `# Balance sweep: ${sim} · ${knob ?? 'as shipped'}`,
    '',
    `Scenario \`${scenario}\`, ${seeds.length} seeds.`,
    '',
    `| ${[knob ?? 'tuning', ...COLUMNS].join(' | ')} |`,
    '|---:|---:|---:|---:|---:|---:|:---:|',
    ...rows.map((r) => `| ${[label(r), ...cells(r)].join(' | ')} |`),
    '',
    invariantTable(report),
    '',
    'Proxy only. A person picks the final number in studio/balance/decision-YYYY-MM-DD.md.',
    '',
  ].join('\n');
}

/** Replaces only the sweep's own block of latest.md: notes and tables that people or agents wrote there stay. */
function writeLatest(md) {
  const file = path.join(root, 'studio', 'balance', 'latest.md');
  const START = '<!-- balance-sweep:start (written by scripts/balance-sweep.mjs --write; text outside this block is kept) -->';
  const END = '<!-- balance-sweep:end -->';
  const block = `${START}\n${md}\n${END}`;
  const old = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const a = old.indexOf('<!-- balance-sweep:start');
  const b = old.indexOf(END);
  const rest = old.trim() ? `${block}\n\n${old}` : `${block}\n`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, a >= 0 && b > a ? `${old.slice(0, a)}${block}${old.slice(b + END.length)}` : rest);
}

/** One line per failed invariant: the rule, every failing seed and the first tick. */
function sayFailures(report) {
  for (const f of report.failures) {
    const where = [report.knob ? `${report.knob}=${f.value}` : '', f.choice ? `strategy ${f.choice}` : ''].filter(Boolean).join(', ');
    const seeds = `seeds ${f.at.map((x) => x.seed).join(', ')}; first: seed ${f.at[0].seed} at tick ${f.at[0].tick}`;
    fail(`${f.rule}${where ? ` (${where})` : ''}: ${f.what}; ${seeds}`);
  }
}

/** The report the game's simulator wrote. */
function readReport(file) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${file} cannot be read as a report: ${err.message}`);
  }
  const problems = reportProblems(report);
  if (problems.length) throw new Error(`${file} is not a sweep report: ${problems.join('; ')}`);
  return report;
}

try {
  if (!opt('from'))
    throw new Error('--from <report.json> is needed: in the game, dotnet run --project tools/SimCli -- sweep --out report.json');
  const report = readReport(opt('from'));
  const md = tableOf(report);
  console.log(argv.includes('--json') ? JSON.stringify(report, null, 2) : md);
  if (argv.includes('--write')) writeLatest(md);
  sayFailures(report);
  if (report.ok) console.log(`[balance] PASS every invariant holds for ${report.sim}`);
} catch (err) {
  fail(err.message);
}
