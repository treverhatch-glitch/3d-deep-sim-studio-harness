/**
 * harness/balance-invariants.mjs — reads the balance report the game's C# simulator writes (engine/<game>/tools/SimCli, "sweep"),
 * for scripts/balance-sweep.mjs. Its rules: nonfinite, invariant, no-progress, resource, never-ends and choice-share. Pure.
 */
import { isObj } from './helpers.mjs';

const REPORT_SCHEMA = 1;

/** What keeps a report from being read ([] = it can be): another program may have printed it. */
export function reportProblems(r) {
  if (!isObj(r)) return ['it is not a JSON object'];
  const out = r.schema === REPORT_SCHEMA ? [] : [`schema ${JSON.stringify(r.schema)} is not ${REPORT_SCHEMA}`];
  for (const k of ['seeds', 'rows', 'failures', 'notJudged']) if (!Array.isArray(r[k])) out.push(`${k} is not a list`);
  if (!isObj(r.invariants)) out.push('invariants is not an object');
  if (!out.length && r.failures.some((f) => !Array.isArray(f?.at) || !f.at.length)) out.push('a failure names no seed');
  const unnamed = !out.length && r.notJudged.some((n) => !Array.isArray(n?.values));
  if (unnamed) out.push('a rule not judged names no value');
  if (!out.length && r.ok !== !r.failures.length) out.push('ok does not agree with the failures');
  return out;
}

const seedsText = (at) => `${at.slice(0, 8).map((x) => x.seed).join(', ')}${at.length > 8 ? ` +${at.length - 8} more` : ''}`;

/** The report's invariants as a short Markdown table. */
export function invariantTable(report) {
  const { failures, notJudged, seeds, knob, rows: played } = report;
  const some = (n) => (knob && n.values.length < played.length ? ` at ${knob}=${n.values.join(', ')}` : '');
  const title = `Invariants, ${seeds.length} seeds a value: ${failures.length ? `${failures.length} FAILED` : 'all hold'}.`;
  const rows = failures.map((f) => `| ${[f.rule, knob ? `${knob}=${f.value}` : 'as shipped', f.choice ?? '–', seedsText(f.at),
    `seed ${f.at[0].seed}, tick ${f.at[0].tick}`, String(f.what).replace(/\|/g, '/')].join(' | ')} |`);
  const head = ['', '| rule | value | strategy | failing seeds | first | what |', '|---|---|---|---|---|---|'];
  const open = notJudged.map((n) => `Not judged: ${n.rule}${some(n)} (${n.why}).`);
  return [title, ...(rows.length ? [...head, ...rows] : []), ...open].join('\n');
}
