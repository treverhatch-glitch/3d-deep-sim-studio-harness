#!/usr/bin/env node
/**
 * scripts/balance-sweep.mjs — play a cartridge over many seeds: sweep one TUNING knob and hold every run to the invariants.
 *   node scripts/balance-sweep.mjs [--config studio/balance/sweep.json] [--write]
 *   npm run balance -- --cartridge <game> [--knob <TUNING key> --values 0.8,1,1.2] [--seeds 1,2,3,4] [--dir <folder>]
 *   node scripts/balance-sweep.mjs --from <report.json>      a report `SimCli sweep --out` wrote
 * Config: { cartridge, scenario, knob, values, seeds, target: { winRate: [lo, hi], medianTick: [lo, hi] } }. With no knob the
 * game is played as it ships. Exit 1: an invariant fails (harness/balance-invariants.mjs), the current value is outside the
 * target band, or the cartridge ignores the override. The report goes to .studio/balance/report.json (--out <file>), the
 * first failure beside it for harness/replay.mjs --trace. --json prints the report, --write saves the table to
 * studio/balance/latest.md. A proxy: a person picks the number (studio/balance/decision-*.md).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { activeCartridge, loadCartridge, readGameFile } from '../harness/cartridge.mjs';
import { DEFAULT_SEEDS, balanceSettings, seedList } from '../harness/config-schemas/balance.mjs';
import { REPORT_SCHEMA, invariantTable, judgeValue, reportProblems } from '../harness/balance-invariants.mjs';
import { flagOf } from '../harness/helpers.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const argv = process.argv.slice(2);
const opt = flagOf(argv);
const asJson = argv.includes('--json');
const say = (text) => (asJson ? console.error(text) : console.log(text));
const fail = (text) => { console.error(`[balance] FAIL ${text}`); process.exitCode = 1; };
const nums = (v) => String(v).split(',').filter((x) => x.trim() !== '').map(Number).filter((x) => Number.isFinite(x));

/** What to sweep: the config file with the command line over it, or the studio's own game when it has balance settings. */
function planOf(settings) {
  const own = ['config', 'cartridge', 'knob', 'dir'].every((k) => !opt(k));
  const active = activeCartridge().name;
  const file = opt('config') || path.join(root, 'studio', 'balance', 'sweep.json');
  if (!fs.existsSync(file)) {
    if (own && settings.on && active) return { cartridge: active };
    throw new Error(`no sweep config at ${path.relative(root, file)}`);
  }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  if (own && settings.on && active && active !== cfg.cartridge) return { cartridge: active };
  if (active && active !== cfg.cartridge && own) {
    say(`[balance] note: this sweep is for ${cfg.cartridge}; your game is ${active}. `
      + `Sweep it with: npm run balance -- --cartridge ${active} --knob <a TUNING key> --values a,b,c`);
  }
  // Another cartridge has other knobs: the config's knob and values stay with the config's cartridge.
  if (opt('cartridge') && opt('cartridge') !== cfg.cartridge && !opt('knob')) {
    return { cartridge: opt('cartridge'), scenario: opt('scenario') || undefined };
  }
  if (opt('cartridge') && opt('cartridge') !== cfg.cartridge) delete cfg.target; // the band is for the config's game
  for (const k of ['cartridge', 'knob', 'scenario']) if (opt(k)) cfg[k] = opt(k);
  if (opt('values')) cfg.values = nums(opt('values'));
  return cfg;
}

/** The fixed seed list: the command line, else the game's balance.seeds, else the config's, else the default. */
function seedsOf(cfg, settings) {
  if (opt('seeds')) {
    const seeds = seedList(nums(opt('seeds')));
    if (!seeds) throw new Error(`--seeds ${opt('seeds')} is not a list of different whole seeds`);
    return seeds;
  }
  if (settings.seeds) return settings.seeds;
  if (cfg.seeds === undefined) return [...DEFAULT_SEEDS];
  const seeds = seedList(cfg.seeds);
  if (!seeds) throw new Error('the sweep config\'s seeds are not a count or a list of different whole seeds');
  return seeds;
}

/** What the cartridge says about its own balance: the `balance` export of qa.mjs, else of index.mjs. */
async function hooksOf(cart) {
  for (const f of ['qa.mjs', 'index.mjs'].map((n) => path.join(cart.dir, n)).filter((p) => fs.existsSync(p))) {
    const { balance } = await import(pathToFileURL(f).href);
    if (balance) return balance;
  }
  return {};
}

/** Plays every value over every seed: { report, view }; `view` is what only the table and the verdict lines need. */
function sweep(cart, cfg, { seeds, limits, hooks }) {
  const { knob = null, scenario = 'start-to-win', target = {} } = cfg;
  const sc = cart.scenarios[scenario];
  if (!sc) throw new Error(`cartridge ${cart.name} has no scenario "${scenario}" in qa.mjs`);
  if (knob !== null && (!cart.hasTuning || !(knob in cart.tuning))) {
    throw new Error(`cartridge ${cart.name} has no TUNING.${knob}. Export a TUNING table from index.mjs.`);
  }
  const current = knob === null ? null : cart.tuning[knob];
  const values = knob === null ? [null] : [...new Set([...(cfg.values || []), current])].sort((a, b) => a - b);
  const win = target.winRate || [0, 1];
  const tick = target.medianTick || [0, Infinity];
  const inBand = (r) => !r.broken && r.won / r.runs >= win[0] && r.won / r.runs <= win[1]
    && r.medianTick !== null && r.medianTick >= tick[0] && r.medianTick <= tick[1];
  const tuningOf = (value) => (knob === null ? null : { [knob]: value });
  const judged = values.map((value) => judgeValue(cart, sc, { value, tuning: tuningOf(value), seeds, limits, hooks }));
  const rows = judged.map((j) => ({ ...j.row, inBand: knob === null ? null : inBand(j.row) }));
  const failures = judged.flatMap((j) => j.failures);
  const notJudged = [...new Set(judged.map((j) => j.why).filter(Boolean))]
    .map((why) => ({ rule: 'choice-share', values: values.filter((_, i) => judged[i].why === why), why }));
  const report = {
    schema: REPORT_SCHEMA, sim: cart.name, scenario, knob, current, seeds,
    invariants: { ...limits, maxTicks: limits.maxTicks ?? sc.maxTicks ?? 1000 },
    rows, failures, notJudged, ok: !failures.length,
  };
  const hashes = new Set(judged.flatMap((j) => j.hashes));
  return { report, view: { win, tick, ignored: values.length > 1 && hashes.size <= seeds.length } };
}

const COLUMNS = ['win rate', 'median win tick', 'fastest–slowest', 'lost', 'broken', 'in band'];
const cells = (r) => [`${Math.round(r.winRate * 100)}%`, r.medianTick ?? '–', r.minTick === null ? '–' : `${r.minTick}–${r.maxTick}`,
  r.lost, r.broken, r.inBand === null ? '–' : r.inBand ? 'yes' : 'no'];

/** The report as the Markdown a person reads. */
function tableOf(report, view, best) {
  const { sim, knob, current, rows, scenario, seeds } = report;
  const cur = rows.find((r) => r.value === current);
  const band = view && knob ? ` Target: win rate ${view.win.join('–')}, median win tick ${view.tick.join('–')}.` : '';
  const label = (r) => (r.value === null ? 'as shipped (current)' : `${r.value}${r.value === current ? ' (current)' : ''}`);
  const verdict = !view || !knob ? [] : [
    best ? `Closest to the middle of the band: **${knob} = ${best.value}** (median ${best.medianTick}).` : 'No value lands in the target band.',
    `Current value ${current} is ${cur.inBand ? 'inside' : 'OUTSIDE'} the band.`, ''];
  return [
    `# Balance sweep: ${sim} · ${knob ?? 'as shipped'}`, '',
    `Scenario \`${scenario}\`, ${seeds.length} seeds.${band}`, '',
    `| ${[knob ?? 'tuning', ...COLUMNS].join(' | ')} |`, '|---:|---:|---:|---:|---:|---:|:---:|',
    ...rows.map((r) => `| ${[label(r), ...cells(r)].join(' | ')} |`), '',
    ...verdict, invariantTable(report), '',
    'Proxy only. A person picks the final number in studio/balance/decision-YYYY-MM-DD.md.', '',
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

/** Writes the report and, beside it, the first failure's trace; a trace of an earlier run goes. Returns the trace's path. */
function writeReport(report) {
  const file = path.resolve(opt('out') || path.join(root, '.studio', 'balance', 'report.json'));
  const trace = file.replace(/(\.json)?$/, '.first-failure.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
  fs.rmSync(trace, { force: true });
  if (report.ok) return null;
  fs.writeFileSync(trace, `${JSON.stringify(report.failures[0].replay, null, 2)}\n`);
  return trace;
}

/** One line per failed invariant: the rule, every failing seed and the first tick. */
function sayFailures(report) {
  for (const f of report.failures) {
    const where = [report.knob ? `${report.knob}=${f.value}` : '', f.choice ? `strategy ${f.choice}` : ''].filter(Boolean).join(', ');
    const seeds = `seeds ${f.at.map((x) => x.seed).join(', ')}; first: seed ${f.at[0].seed} at tick ${f.at[0].tick}`;
    fail(`${f.rule}${where ? ` (${where})` : ''}: ${f.what}; ${seeds}`);
  }
}

/** The report another program printed, read back and shown. */
function readReport(file) {
  let report;
  try {
    report = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${file} cannot be read as a report: ${err.message}`);
  }
  const problems = reportProblems(report);
  if (problems.length) throw new Error(`${file} is not a sweep report: ${problems.join('; ')}`);
  say(tableOf(report, null, null));
  sayFailures(report);
  if (report.ok) say(`[balance] PASS every invariant holds for ${report.sim}`);
}

async function main() {
  if (opt('from')) return readReport(opt('from'));
  const settings = balanceSettings(readGameFile());
  const cfg = planOf(settings);
  const cart = await loadCartridge(cfg.cartridge, { dir: opt('dir') ? path.resolve(opt('dir')) : null });
  const { report, view } = sweep(cart, cfg, { seeds: seedsOf(cfg, settings), limits: settings.limits, hooks: await hooksOf(cart) });
  const { knob, current, rows } = report;
  const mid = (view.tick[0] + (Number.isFinite(view.tick[1]) ? view.tick[1] : view.tick[0])) / 2;
  const best = rows.filter((r) => r.inBand).sort((a, b) => Math.abs(a.medianTick - mid) - Math.abs(b.medianTick - mid))[0];
  const md = tableOf(report, view, best);
  const trace = writeReport(report);
  say(md);
  if (asJson) console.log(JSON.stringify(report, null, 2));
  if (argv.includes('--write')) writeLatest(md);
  sayFailures(report);
  if (trace && !opt('dir')) console.error(`[balance] replay the first one: node harness/replay.mjs --trace ${trace}`);
  if (view.ignored) fail(`changing ${knob} changed nothing: does createInitialState(seed, tuning) use its tuning argument?`);
  else if (knob && !rows.find((r) => r.value === current).inBand) {
    fail(`current ${knob}=${current} is outside the target band${best ? `; try ${best.value}` : ''}`);
  }
  if (process.exitCode) return undefined;
  return say(knob ? `[balance] PASS ${knob}=${current} is inside the target band` : `[balance] PASS every invariant holds for ${cart.name}`);
}

try { await main(); } catch (err) { fail(err.message); }
