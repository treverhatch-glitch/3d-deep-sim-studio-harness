#!/usr/bin/env node
/**
 * bench/run.mjs: the immutable grader's runner (SPEC v3.2, section 3). Offline and deterministic: no network, no Unity,
 * no wall clock. Time is virtual and moves only when a case's adapter advances it by a recorded step duration.
 *
 *   node bench/run.mjs                    grade every case (B1..B8); exit 0 only when all pass
 *   node bench/run.mjs --cases B1,B4a     grade these cases; exit 0 when each passes (per-commit gating)
 *   node bench/run.mjs --verify-manifest  check bench/ against MANIFEST.sha256 and the tag message; exit 0 or 70
 *   node bench/run.mjs --write-manifest   C1 authoring only: refused once the tag exists
 *   node bench/run.mjs --unverified       run without the manifest check; the result says so and the exit is never 0
 *
 * Exit codes: 0 all requested cases pass; 1 a case failed; 64 usage; 70 manifest or tag mismatch; 71 unverified run.
 * Only bench/adapter.mjs may import harness code. See bench/INTERFACE.md.
 */
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const BENCH = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(BENCH);
export const TAG = 'fable-bench-1215';
export const REQUIRED = ['B1', 'B2', 'B3', 'B4a', 'B4b', 'B4c', 'B5', 'B6', 'B7', 'B8'];
export const COUNTERS = ['humanCommands', 'wastedRounds', 'virtualMinutesFirstRedToDecision', 'llmCalls'];
const MANIFEST = path.join(BENCH, 'MANIFEST.sha256');
const OUT_DIR = path.join(BENCH, 'out');
/** The virtual clock starts here for every case (2026-12-13T00:00:00Z); it is a label, never read from the machine. */
const EPOCH_MS = 1797120000000;

const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const posix = (p) => p.split(path.sep).join('/');
/** Keys sorted at every level, so the same result is the same bytes. */
export const canonical = (v) => (Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, canonical(v[k])])) : v);
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

/** Every file under bench/ but the manifest and the runner's own output, by path in code-point order. */
export function benchFiles(dir = BENCH) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (full === MANIFEST || full === OUT_DIR) continue;
      if (e.isDirectory()) walk(full); else out.push(posix(path.relative(dir, full)));
    }
  };
  walk(dir);
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}
export const manifestText = () => benchFiles().map((f) => `${sha(fs.readFileSync(path.join(BENCH, f)))}  ${f}\n`).join('');

function tagMessage() {
  const r = spawnSync('git', ['-C', ROOT, 'tag', '-l', '--format=%(contents)', TAG], { encoding: 'utf8', windowsHide: true });
  return r.status === 0 ? String(r.stdout || '').trim() : null;
}

/** { ok, problems[] }: the files against MANIFEST.sha256, then the manifest's own hash against the tag message. */
export function verifyManifest() {
  const problems = [];
  if (!fs.existsSync(MANIFEST)) return { ok: false, problems: ['bench/MANIFEST.sha256 is missing'] };
  const recorded = fs.readFileSync(MANIFEST, 'utf8');
  const now = manifestText();
  if (recorded !== now) {
    const map = (t) => new Map(t.split('\n').filter(Boolean).map((l) => [l.slice(66), l.slice(0, 64)]));
    const [a, b] = [map(recorded), map(now)];
    for (const f of [...new Set([...a.keys(), ...b.keys()])].sort()) {
      if (!b.has(f)) problems.push(`missing: ${f}`);
      else if (!a.has(f)) problems.push(`not in the manifest: ${f}`);
      else if (a.get(f) !== b.get(f)) problems.push(`changed: ${f}`);
    }
    if (!problems.length) problems.push('the manifest text differs (order or line ends)');
  }
  const msg = tagMessage();
  if (!msg) problems.push(`the tag ${TAG} is missing or has no message`);
  else if (!msg.includes(sha(fs.readFileSync(MANIFEST)))) problems.push(`the message of ${TAG} does not hold the manifest's SHA-256`);
  return { ok: problems.length === 0, problems };
}

/** A case's clock: advance(minutes, why) is the only way time moves; Date.now() reads it while the case runs. */
export function virtualClock() {
  const steps = [];
  let ms = EPOCH_MS;
  return {
    now: () => ms,
    advance(minutes, why = '') {
      const m = Number(minutes);
      if (!Number.isFinite(m) || m < 0) throw new Error(`clock.advance needs minutes >= 0 (got ${minutes})`);
      ms += Math.round(m * 60000);
      steps.push({ minutes: m, why: String(why) });
    },
    minutes: () => (ms - EPOCH_MS) / 60000,
    steps,
  };
}

async function runCase(def, impl) {
  const base = { expected: def?.expected ?? null, actual: null, exit: 1, ...Object.fromEntries(COUNTERS.map((c) => [c, null])) };
  const fail = (actual) => ({ ...base, actual });
  if (!def) return fail('NOT_IN_CASES_JSON');
  if (def.unrecoverable) return fail(`UNRECOVERABLE: ${def.unrecoverable}`);
  if (def.expected === null || def.expected === undefined) return fail('NO_EXPECTED');
  if (!def.data || !fs.existsSync(path.join(BENCH, 'frozen', def.data))) return fail('NO_FROZEN_DATA');
  if (typeof impl !== 'function') return fail('NO_ADAPTER');
  const clock = virtualClock();
  const realNow = Date.now;
  Date.now = clock.now;
  try {
    const r = await impl({ def, dataDir: path.join(BENCH, 'frozen', def.data), clock, root: ROOT });
    const row = { ...base, actual: r?.actual ?? null };
    for (const c of COUNTERS) row[c] = Number.isFinite(r?.[c]) ? r[c] : null;
    for (const [k, v] of Object.entries(r || {})) if (k !== 'actual' && !COUNTERS.includes(k) && Number.isFinite(v)) (row.measured ||= {})[k] = v; // reported, never graded
    const over = Object.entries(def.limits || {}).filter(([k, max]) => !(Number.isFinite(row[k]) && row[k] <= max)).map(([k, max]) => `${k} ${row[k]} > ${max}`);
    row.exit = same(row.actual, def.expected) && over.length === 0 ? 0 : 1;
    if (over.length) row.overLimit = over;
    return row;
  } catch (err) {
    return fail(`ERROR: ${String(err?.message || err).split('\n')[0].split(ROOT).join('.')}`);
  } finally {
    Date.now = realNow;
  }
}

async function main(argv) {
  const known = new Set(['--verify-manifest', '--write-manifest', '--unverified', '--cases']);
  const ci = argv.indexOf('--cases');
  const bad = argv.filter((a, i) => !(known.has(a) || (ci >= 0 && i === ci + 1)));
  if (bad.length) { console.error(`bench: unknown argument(s): ${bad.join(' ')}`); return 64; }
  if (argv.includes('--write-manifest')) {
    if (tagMessage() !== null && tagMessage() !== '') { console.error(`bench: ${TAG} exists; bench/ is immutable (I3).`); return 70; }
    fs.writeFileSync(MANIFEST, manifestText());
    console.log(`bench: wrote MANIFEST.sha256 (${benchFiles().length} files); its SHA-256 is ${sha(fs.readFileSync(MANIFEST))}`);
    return 0;
  }
  const unverified = argv.includes('--unverified');
  if (!unverified || argv.includes('--verify-manifest')) {
    const v = verifyManifest();
    if (!v.ok) { for (const p of v.problems) console.error(`bench: manifest: ${p}`); return 70; }
    if (argv.includes('--verify-manifest')) { console.log(`bench: manifest verified against ${TAG}`); return 0; }
  }
  let want = REQUIRED;
  if (ci >= 0) {
    want = String(argv[ci + 1] || '').split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = want.filter((c) => !REQUIRED.includes(c));
    if (!want.length || unknown.length) { console.error(`bench: --cases needs a list from ${REQUIRED.join(',')}${unknown.length ? ` (unknown: ${unknown.join(',')})` : ''}`); return 64; }
  }
  const defs = JSON.parse(fs.readFileSync(path.join(BENCH, 'frozen', 'cases.json'), 'utf8')).cases;
  const adapter = await import(pathToFileURL(path.join(BENCH, 'adapter.mjs')).href);
  const cases = {};
  for (const id of REQUIRED.filter((c) => want.includes(c))) cases[id] = await runCase(defs.find((d) => d.id === id), adapter.cases?.[id]);
  const passed = Object.values(cases).filter((c) => c.exit === 0).length;
  const result = canonical({ schema: 1, tag: TAG, manifestVerified: !unverified, requested: Object.keys(cases), passed, failed: Object.keys(cases).length - passed, cases });
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, 'result.json'), `${JSON.stringify(result, null, 2)}\n`);
  for (const [id, c] of Object.entries(cases)) console.log(`${c.exit === 0 ? 'PASS' : 'FAIL'} ${id.padEnd(4)} ${c.exit === 0 ? '' : JSON.stringify(c.actual)}`);
  console.log(`bench: ${passed}/${Object.keys(cases).length} passed${unverified ? ' (UNVERIFIED: not a grade)' : ''}`);
  return unverified ? 71 : passed === Object.keys(cases).length ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(await main(process.argv.slice(2)));
