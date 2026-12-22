#!/usr/bin/env node
/**
 * qa/selftest.mjs — prove every required gate can fail, and that the safety rules bite.
 *
 * For each required gate in studio/gates.json: copy the repo to a temp folder, plant one specific
 * breakage, run that gate's real command there, and require a non-zero exit. A required gate with
 * no sabotage below fails this test, so new gates cannot slip in unproven.
 * Then: locks, task claims, the pre-commit hook, golden stubs, replay and new-game.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { fileUrlOf as fileUrlRelOf, pause, pinnedMachine } from './kit.mjs';
import { failDetail } from './fail-detail.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-selftest-'));
// 2.68.0: marked as the harness's own, so `npm run janitor` may remove it if a crashed run leaves it behind.
try { (await import('../harness/janitor.mjs')).markTemp(tmpRoot, { by: 'selftest' }); } catch {}
let gates = JSON.parse(fs.readFileSync(path.join(root, 'studio', 'gates.json'), 'utf8')).gates;
const SKIP = new Set(['.git', 'node_modules', '.env', 'dist']);
// Windows starts each process in about 1.5-2 s (Gemini's run on Hatch's PC: the 8 s supervisor runs timed
// out), so time limits in these tests scale with the platform. STUDIO_SELFTEST_SLOW overrides the factor.
const SLOW = Number(process.env.STUDIO_SELFTEST_SLOW) || (process.platform === 'win32' ? 2.5 : 1);
const secs = (n) => `${Math.ceil(n * SLOW)}s`;
let failed = 0;
let n = 0;
// 2.77.0 (n, B-92): a launched session's task pin (STUDIO_TASK_PIN) is about that session's own task commands; the
// self-test's copies start and close their own test tasks, so a verify run inside a pinned session never inherits it.
delete process.env.STUDIO_TASK_PIN;

// The self-test never reads the live studio: every copy starts from the template's board and an
// empty pre-production state (qa/fixtures/studio/), whatever game this checkout is building.
const FIXTURE = path.join(root, 'qa', 'fixtures', 'studio');
const LIVE_STATE = ['studio/bible/bible.json', 'studio/bible/BIBLE.md', 'studio/bible/NOT-DOING.md', 'studio/bible/REFERENCES.md', 'studio/bible/STORYBOARD.md', 'studio/bible/systems', 'studio/signed', 'studio/data-consent.json', 'studio/mode.json', 'studio/game.json', 'studio/asks', 'studio/art', 'studio/divisions.json', 'studio/task-holds.json', 'studio/budget.json', 'studio/playtest', 'studio/proof', 'studio/assets', 'studio/intake-answers.json', 'studio/PITFALLS.md', 'studio/PITFALLS-ARCHIVE.md'];
// A game's own folders. In a studio building a game, the copy takes these from the harness release this
// clone last merged (git merge-base HEAD origin/main), never from the live game: run #1's selftest
// failed on a real studio because its divisions, references, assets, goldens and logs leaked in.
const GAME_OWNED = ['studio', 'assets', 'game', 'cartridges', 'web', 'engine', 'qa/golden', 'qa/regressions'];
const isGameOwned = (rel) => GAME_OWNED.some((g) => rel === g || rel.startsWith(`${g}/`));
let TEMPLATE = null; // { dir, rev } once extracted; { dir: null } means this checkout is the template
/**
 * Is this checkout building a game (not the bare template)? Test #2: studios set up before new-game wrote
 * studio/game.json pick their game with STUDIO_CARTRIDGE in .env, so game.json alone missed them and the
 * selftest read the live game (8 FAILs). Any of: game.json; STUDIO_CARTRIDGE naming another cartridge;
 * a cartridges/ folder the harness release doesn't have.
 */
function buildingAGame(base, git) {
  if (fs.existsSync(path.join(root, 'studio', 'game.json'))) return true;
  let cart = process.env.STUDIO_CARTRIDGE || '';
  if (!cart) {
    try {
      cart = (fs.readFileSync(path.join(root, '.env'), 'utf8').match(/^\s*STUDIO_CARTRIDGE\s*=\s*["']?([\w.-]+)/m) || [])[1] || '';
    } catch {
      // no .env
    }
  }
  if (cart && cart !== 'example-sim') return true;
  if (!/^[0-9a-f]{40}$/.test(base || '')) return false;
  const shipped = new Set(String(git(['ls-tree', '--name-only', base, 'cartridges/']).stdout || '').split('\n').filter(Boolean).map((f) => f.replace(/^cartridges\//, '')));
  const here = fs.existsSync(path.join(root, 'cartridges')) ? fs.readdirSync(path.join(root, 'cartridges'), { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  return shipped.size > 0 && here.some((c) => !shipped.has(c));
}
// Files git ignores never go into a copy (test #2: the live references/ library leaked in and failed the
// reference-library check; hub/node_modules made every copy slow). The copy should be what CI sees.
let IGNORED = null;
function ignoredPaths() {
  if (IGNORED) return IGNORED;
  const r = spawnSync('git', ['ls-files', '--others', '--ignored', '--exclude-standard', '--directory', '-z'], { windowsHide: true, cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const list = r.status === 0 ? String(r.stdout).split('\0').filter(Boolean).map((x) => x.replace(/\\/g, '/')) : [];
  IGNORED = { files: new Set(list.filter((x) => !x.endsWith('/'))), dirs: list.filter((x) => x.endsWith('/')) };
  return IGNORED;
}
const isIgnored = (rel) => {
  const ig = ignoredPaths();
  return ig.files.has(rel) || ig.dirs.some((d) => `${rel}/`.startsWith(d)) || rel === 'references' || rel.startsWith('references/');
};
function templateTree() {
  if (TEMPLATE) return TEMPLATE;
  const git = (args, input) => spawnSync('git', args, { windowsHide: true, cwd: root, ...(input === undefined ? { encoding: 'utf8' } : {}), input, maxBuffer: 256 * 1024 * 1024 });
  const base = String(git(['merge-base', 'HEAD', 'origin/main']).stdout || '').trim();
  const building = buildingAGame(base, git);
  const rev = building ? base : '';
  if (!building || !/^[0-9a-f]{40}$/.test(rev)) {
    if (building) console.error('[selftest] note: no origin/main to read the template from; using this checkout with its game state removed.');
    return (TEMPLATE = { dir: null });
  }
  // 2.80 (f, R3-6): the adopted game's files (game/, assets/, its web/<name>/) are never read into the buffer: a 1.1 GB game
  // overran it. The harness release ships none of them, so the template loses nothing.
  const gameDir = (() => { try { const g = fs.readFileSync(path.join(root, 'studio', 'game.json'), 'utf8'); const name = String(JSON.parse(g).game || ''); return /^[\w.-]+$/.test(name) ? `web/${name}/` : ''; } catch { return ''; } })();
  const files = String(git(['ls-tree', '-r', '--name-only', rev, '--', ...GAME_OWNED]).stdout || '').split('\n').filter(Boolean)
    .filter((f) => !/^(game|assets)\//.test(f) && !(gameDir && f.startsWith(gameDir)));
  const out = git(['cat-file', '--batch'], files.map((f) => `${rev}:${f}`).join('\n') + '\n').stdout;
  const dir = path.join(tmpRoot, 'template');
  let at = 0;
  for (const f of files) {
    const nl = out.indexOf(10, at);
    const size = Number(out.slice(at, nl).toString('utf8').split(' ')[2]);
    const body = out.subarray(nl + 1, nl + 1 + size);
    at = nl + 1 + size + 1;
    fs.mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
    fs.writeFileSync(path.join(dir, f), body);
  }
  // On stderr: --list-shards prints one JSON object on stdout, and --balance reads it from a child run.
  console.error(`[selftest] template folders from the harness release ${rev.slice(0, 7)} (${files.length} files); this studio's game is left out.`);
  return (TEMPLATE = { dir, rev });
}

function copyRepo() {
  const dest = path.join(tmpRoot, `copy-${++n}`);
  const tpl = templateTree();
  fs.cpSync(root, dest, {
    recursive: true,
    filter: (src) => {
      const rel = path.relative(root, src).replace(/\\/g, '/');
      if (!rel) return true;
      const top = rel.split('/')[0];
      if (tpl.dir && isGameOwned(rel)) return false;
      if (isIgnored(rel)) return false;
      return !SKIP.has(top) && !rel.startsWith('qa/reports/') && !rel.startsWith('.studio/') && !rel.includes('__pycache__');
    },
  });
  if (tpl.dir) fs.cpSync(tpl.dir, dest, { recursive: true });
  for (const rel of LIVE_STATE) fs.rmSync(path.join(dest, rel), { recursive: true, force: true });
  for (const dir of ['studio/reviews', 'studio/bible/reviews']) {
    const d = path.join(dest, dir);
    if (fs.existsSync(d)) for (const f of fs.readdirSync(d)) if (f.toLowerCase() !== 'readme.md') fs.rmSync(path.join(d, f), { recursive: true, force: true });
  }
  fs.cpSync(FIXTURE, path.join(dest, 'studio'), { recursive: true });
  return dest;
}
// The gates the template ships (a game's own gates.json may name its cartridge or add gates).
if (templateTree().dir) gates = JSON.parse(fs.readFileSync(path.join(templateTree().dir, 'studio', 'gates.json'), 'utf8')).gates;
const edit = (dir, rel, fn) => fs.writeFileSync(path.join(dir, rel), fn(fs.readFileSync(path.join(dir, rel), 'utf8')));
// A clean environment: nothing from the shell or .env (agent names, cartridge, keys, folders) leaks into a test.
// Checks run with STUDIO_RAM_FLOOR_GB (no agent under that free memory), heavy work's memory floor, the CPU probe
// (Windows), the open Unity editor count and the disk budget (no new lane copy or engine worktree) switched off, so a
// busy test machine doesn't change results (qa/selftest-259d.mjs, -2601m.mjs, -286f.mjs test them with their own
// settings). No playable build + clip worker after a test train's landing (qa/selftest-270t.mjs turns it on).
const CLEAN_ENV = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(STUDIO_|HUB_|AGENT_|PLAYTEST_|OLLAMA_|NVIDIA_|ANTHROPIC_|OPENAI_|XAI_|GEMINI_|VERTEX_|GROQ_|OPENROUTER_|CODEX_|CURSOR_)|_API_KEY|_TOKEN$/.test(k))), STUDIO_RAM_FLOOR_GB: '0', STUDIO_DISK_MIN_FREE_GB: '0', STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_RAM_FLOOR_GB: '0', STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_LANDING_BUILD: 'off',
  // 2.73.0 (g): the copies' verify keys (harness/verify-key.mjs) live in the self-test's temp folder, never in the user's home.
  STUDIO_VERIFY_KEY_DIR: path.join(tmpRoot, 'verify-keys') };
// Per-unit counters for --timing (harness/selftest-timing.mjs): subprocesses started and checks reported.
const count = (what) => { if (unitNow) unitNow.u[what] = (unitNow.u[what] || 0) + 1; };
const run = (dir, cmd, env = {}) => { count('spawns'); return spawnSync(cmd, { windowsHide: true, cwd: dir, shell: true, encoding: 'utf8', env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...env } }); };
const plantInvariant = (tick) => (s) =>
  s.replace('  if (state.won && state.lost)', `  if (state.tick === ${tick}) findings.push({ id: 'PLANTED', severity: 'P0', summary: 'planted at tick ${tick}' });\n  if (state.won && state.lost)`);
const runAsync = (dir, cmd, env = {}) =>
  new Promise((resolve) => {
    count('spawns');
    const c = spawn(cmd, { windowsHide: true, cwd: dir, shell: true, env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...env } });
    let stdout = '';
    let stderr = '';
    c.stdout.on('data', (d) => (stdout += d));
    c.stderr.on('data', (d) => (stderr += d));
    c.on('close', (status) => resolve({ status, stdout, stderr }));
  });
const report = (label, ok, detail = '') => {
  if (strayCheck(label)) return;
  count('asserts');
  console.log(`[selftest] ${ok ? 'PASS' : 'FAIL'} ${label}${ok ? '' : failDetail(detail, { dir: path.join(root, '.studio', 'selftest-fail'), label, n: failed + 1 })}`);
  if (!ok) failed += 1;
};

// CI shards. Every check sits in a unit that starts with `if (inShard(...)) {` (a top-level block, or one gate of the
// sabotage loop). `--shard i/N` runs units i, i+N, i+2N, ... in file order (units with the same group name run in the
// shard of their first unit); the shards' union is the whole self-test. `--list-shards N` runs no check: it prints the
// units and their shard as JSON plus any "stray" check outside a unit, and exits 1 on one. A new block starts with
// `if (inShard()) {` (or `if (inShard('<label>', '<group>')) {`). Shards balance by count unless `--balance [file]`
// gives unit times (harness/selftest-timing.mjs); each shard prints its slowest units.
const SELFTEST_ARGS = process.argv.slice(2);
const argValue = (name) => {
  const i = SELFTEST_ARGS.findIndex((a) => a === name || a.startsWith(`${name}=`));
  if (i < 0) return null;
  return SELFTEST_ARGS[i].includes('=') ? SELFTEST_ARGS[i].slice(name.length + 1) : (SELFTEST_ARGS[i + 1] ?? '');
};
let SHARD = null;
let LIST_SHARDS = null;
// `--timing [file]`: per-unit ms, spawns and asserts, written when the run ends (harness/selftest-timing.mjs).
const TIMING_ARG = argValue('--timing');
const TIMING_FILE = TIMING_ARG === null ? null : path.resolve(root, TIMING_ARG && !TIMING_ARG.startsWith('--') ? TIMING_ARG : path.join('.studio', 'selftest-timing.json'));
// Phase B2: `--only a,b` and `--changed [ref]` run a selection of units (harness/selftest-select.mjs); `--jobs N` runs
// the N shards of this run as N child processes (an 8-core box runs the self-test in a quarter of the time). The
// full, one-process run stays the default and is what `npm run verify` and CI's shards do.
const ONLY_ARG = argValue('--only');
const CHANGED_ARG = argValue('--changed');
const JOBS_ARG = argValue('--jobs');

parseShardArgs();
// `--balance [file]` with --shard or --list-shards: shards by recorded unit time (balanceShards in
// harness/selftest-timing.mjs) instead of by count; the file is `.studio/selftest-timing.json` (what `--timing`
// writes) or a committed `qa/selftest-timing.json`; units it has no time for count as the median.
const BALANCE_ARG = argValue('--balance');
let BALANCED = null;
if (BALANCE_ARG !== null && (SHARD || LIST_SHARDS)) {
  const given = BALANCE_ARG && !BALANCE_ARG.startsWith('--') ? path.resolve(root, BALANCE_ARG) : [path.join(root, 'qa', 'selftest-timing.json'), path.join(root, '.studio', 'selftest-timing.json')].find((f) => fs.existsSync(f));
  let rows = [];
  try { rows = JSON.parse(fs.readFileSync(given, 'utf8')).units || []; } catch { console.error(`[selftest] --balance: no readable timing file (${given || 'none found'}); shards are by count`); }
  if (rows.length) {
    const n = LIST_SHARDS || SHARD.n;
    const listed = JSON.parse(spawnSync(process.execPath, [fileURLToPath(import.meta.url), `--list-shards=${n}`], { windowsHide: true, cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).stdout || '{"units":[]}');
    BALANCED = (await import('../harness/selftest-timing.mjs')).balanceShards(listed.units, rows, n);
  }
}
let SELECT = null;
if (ONLY_ARG !== null || CHANGED_ARG !== null) {
  const { buildSelection } = await import('../harness/selftest-select.mjs');
  SELECT = buildSelection(root, {
    only: ONLY_ARG, changed: CHANGED_ARG, deep: process.argv.includes('--deep'), source: fs.readFileSync(fileURLToPath(import.meta.url), 'utf8'),
    extraText: (u) => (u.label.startsWith('sabotage:') ? `${gates.find((g) => g.id === u.label.slice(9))?.command || ''} ${String(SABOTAGE[u.label.slice(9)] || '')}` : ''),
  });
  if (SELECT.kind === 'changed' && JOBS_ARG === null) console.log(`[selftest] ${SELECT.describe}${SELECT.all ? '' : `: ${SELECT.files.slice(0, 12).join(', ')}${SELECT.files.length > 12 ? ', …' : ''}`}`);
}
if (JOBS_ARG !== null && !LIST_SHARDS) {
  const jobs = JOBS_ARG === '' || JOBS_ARG === 'auto' || JOBS_ARG.startsWith('--') ? Math.max(1, Math.min(4, Math.floor(os.cpus().length / 2))) : Number(JOBS_ARG);
  if (!(Number.isInteger(jobs) && jobs >= 1 && jobs <= 16) || SHARD) {
    console.error(`[selftest] --jobs N with 1 <= N <= 16 (or auto), not with --shard; got "${JOBS_ARG}"${SHARD ? ' and --shard' : ''}`);
    process.exit(2);
  }
  process.exit(await runJobs(jobs));
}
/** `--jobs N`: this file N times with `--shard i/N`, the output line-prefixed, the timing merged. Returns the exit code. */
async function runJobs(jobs) {
  const pass = [];
  if (ONLY_ARG !== null) pass.push(`--only=${ONLY_ARG}`);
  if (CHANGED_ARG !== null) pass.push(`--changed=${CHANGED_ARG}`);
  if (BALANCE_ARG !== null) pass.push(`--balance=${BALANCE_ARG}`);
  const timingFiles = [];
  const t0 = Date.now();
  const children = Array.from({ length: jobs }, (_, k) => new Promise((resolve) => {
    const i = k + 1;
    const args = [fileURLToPath(import.meta.url), `--shard=${i}/${jobs}`, ...pass];
    if (TIMING_FILE) { timingFiles.push(path.join(tmpRoot, `timing-${i}.json`)); args.push(`--timing=${timingFiles[k]}`); }
    const c = spawn(process.execPath, args, { windowsHide: true, cwd: root, env: process.env, stdio: ['ignore', 'pipe', 'pipe'] });
    const tag = (stream, out) => { let buf = ''; stream.on('data', (d) => { buf += d; let nl; while ((nl = buf.indexOf('\n')) >= 0) { out.write(`[${i}/${jobs}] ${buf.slice(0, nl)}\n`); buf = buf.slice(nl + 1); } }); stream.on('end', () => { if (buf) out.write(`[${i}/${jobs}] ${buf}\n`); }); };
    tag(c.stdout, process.stdout);
    tag(c.stderr, process.stderr);
    c.on('close', (status) => resolve({ i, status }));
  }));
  const results = await Promise.all(children);
  if (TIMING_FILE) {
    const { timingReport, timingLines, writeTimingReport } = await import('../harness/selftest-timing.mjs');
    const units = timingFiles.flatMap((f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')).units || []; } catch { return []; } });
    const rep = { ...timingReport(units, { shard: null, complete: true }), jobs, wallMs: Date.now() - t0 };
    const wrote = writeTimingReport(TIMING_FILE, rep);
    for (const l of timingLines(rep, 20)) console.log(l);
    console.log(`[selftest] timing ${wrote ? `written to ${path.relative(root, wrote)}` : `could not be written to ${TIMING_FILE}`} (${jobs} jobs, ${Math.round((Date.now() - t0) / 1000)} s wall)`);
  }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
  const red = results.filter((r) => r.status !== 0).map((r) => `${r.i}/${jobs}`);
  console.log(red.length ? `[selftest] ${red.length} of ${jobs} job(s) failed: ${red.join(', ')} (${Math.round((Date.now() - t0) / 1000)} s wall)` : `[selftest] ok — ${jobs} jobs, every shard passed (${Math.round((Date.now() - t0) / 1000)} s wall)`);
  return red.length ? 1 : 0;
}
function parseShardArgs() {
  const sh = argValue('--shard');
  const ls = argValue('--list-shards');
  const m = sh === null ? null : /^(\d+)\/(\d+)$/.exec(sh);
  if (sh !== null && (!m || Number(m[2]) < 1 || Number(m[1]) < 1 || Number(m[1]) > Number(m[2]))) {
    console.error(`[selftest] --shard i/N with 1 <= i <= N (e.g. --shard 2/4), not "${sh}"`);
    process.exit(2);
  }
  if (ls !== null && !(/^\d+$/.test(ls) && Number(ls) >= 1)) {
    console.error(`[selftest] --list-shards N with N >= 1, not "${ls}"`);
    process.exit(2);
  }
  if (m) SHARD = { i: Number(m[1]), n: Number(m[2]) };
  if (ls !== null) LIST_SHARDS = Number(ls);
}
const UNITS = [];
const SHARD_OF = new Map();
const STRAYS = [];
let unitNow = null;
let SKIPPED = 0; // units --only/--changed left out of this run (in this shard)
let timingMod = null;
function endUnit() {
  if (unitNow) {
    unitNow.u.ms = Date.now() - unitNow.t0;
    flushTiming(false); // after every unit, so a killed run still leaves the units it finished
  }
  unitNow = null;
}
/** Write the timing report (the units that ran so far); `complete` once the run ended. Never throws. */
async function flushTiming(complete) {
  if (!TIMING_FILE || LIST_SHARDS) return null;
  timingMod ||= await import('../harness/selftest-timing.mjs');
  const rep = timingMod.timingReport(UNITS, { shard: SHARD, complete });
  return { rep, wrote: timingMod.writeTimingReport(TIMING_FILE, rep) };
}
/** Does this unit run here? Called once per unit, in file order, by every run (so the numbering never depends on the shard). */
function inShard(label = null, group = null) {
  endUnit();
  const line = Number((String(new Error().stack).split('\n')[2] || '').match(/:(\d+):\d+\)?\s*$/)?.[1]) || null;
  const n = LIST_SHARDS || SHARD?.n || 1;
  const key = group ? `group:${group}` : `unit:${UNITS.length}`;
  if (!SHARD_OF.has(key)) SHARD_OF.set(key, BALANCED?.get(label || `L${line}`) ?? (SHARD_OF.size % n) + 1);
  const u = { label: label || `L${line}`, ...(group ? { group } : {}), shard: SHARD_OF.get(key), line };
  UNITS.push(u);
  if (LIST_SHARDS) return false;
  let runs = !SHARD || u.shard === SHARD.i;
  if (runs && SELECT && !SELECT.runs(u)) { runs = false; u.skipped = true; SKIPPED += 1; }
  if (runs) unitNow = { u, t0: Date.now() };
  return runs;
}
/** A check outside any unit: listed (and not run) by --list-shards; in a shard run it is named once at the end. */
function strayCheck(label) {
  if (!LIST_SHARDS && (!SHARD || unitNow)) return false;
  STRAYS.push(String(label).slice(0, 160));
  return Boolean(LIST_SHARDS);
}

const SIM = 'cartridges/example-sim/index.mjs';
const SABOTAGE = {
  // 2.32.0: a branch changes a scenario's expected outcome while main has an owner key, with no approval.
  protected: (d) => {
    const env = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t', STUDIO_OWNER_KEY: path.join(d, '..', `owner-sab-${path.basename(d)}.pem`) };
    const sh = (cmd) => spawnSync(cmd, { windowsHide: true, cwd: d, shell: true, encoding: 'utf8', env: { ...CLEAN_ENV, ...env } });
    sh('git init -q -b main && git add -A && git commit -qm base && node harness/approve.mjs keygen && git add -A && git commit -qm key && git checkout -q -b sab');
    const qa = path.join(d, 'cartridges', 'example-sim', 'qa.mjs');
    fs.writeFileSync(qa, fs.readFileSync(qa, 'utf8').replace("expect: 'won' }", "expect: 'lost' }"));
    return { STUDIO_PROTECT_BASE: 'main' };
  },
  // 2.32.0: the newest real-input report says the Bible's Buy button did nothing.
  controls: (d) => {
    fs.mkdirSync(path.join(d, 'qa/reports'), { recursive: true });
    fs.writeFileSync(path.join(d, 'qa/reports/browser_9999999999999.json'), JSON.stringify({ controls: [{ id: 'buy-unit', ok: true }, { id: 'buy-button', ok: false, why: 'planted: nothing happened' }] }));
  },
  // 2.30n: the studio's game (not a cartridge) whose own scenarios fail.
  game: (d) => {
    fs.writeFileSync(path.join(d, 'studio/game.json'), JSON.stringify({ game: 'zz-sab' }));
    fs.mkdirSync(path.join(d, 'web/zz-sab/sim'), { recursive: true });
    fs.writeFileSync(path.join(d, 'web/zz-sab/index.html'), '<!doctype html>\n');
    fs.writeFileSync(path.join(d, 'web/zz-sab/sim/qa.mjs'), "console.log('FAIL idle: expected lost'); process.exit(1);\n");
  },
  'godot-unit': (d) => {
    // An enabled Godot project whose gdUnit4 run fails (exit 100) with one failing test in its JUnit XML.
    const g = path.join(d, 'gtest');
    fs.mkdirSync(path.join(g, 'addons', 'gdUnit4'), { recursive: true });
    fs.writeFileSync(path.join(g, 'project.godot'), '[application]\nconfig/name="gtest"\n');
    const xml = '<testsuites><testsuite name="Economy"><testcase name="test_ok" classname="Economy"/><testcase name="test_money_drains" classname="Economy"><failure message="expected money to drop"/></testcase></testsuite></testsuites>';
    fs.writeFileSync(path.join(g, 'addons', 'gdUnit4', 'runtest.sh'), `#!/bin/sh\nmkdir -p reports/report_1\ncat > reports/report_1/results.xml <<'X'\n${xml}\nX\nexit 100\n`, { mode: 0o755 });
    fs.writeFileSync(path.join(d, 'fake-godot'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    fs.writeFileSync(path.join(d, 'studio', 'godot-unit.json'), JSON.stringify({ enabled: true, project: 'gtest', tests: 'res://test_gdunit', gdunit: 'v6.2.2', godot: '4.7.2', watch: ['sim'] }));
    return { GODOT_BIN: path.join(d, 'fake-godot'), STUDIO_GODOT_UNIT_ALL: '1' };
  },
  session: (d) => fs.rmSync(path.join(d, 'studio/CURRENT_TASK.md')),
  // An alias a regex cannot see: only the runtime probe catches it.
  purity: (d) => edit(d, SIM, (s) => s.replace('const drift =', "const M = Math; const k = 'ran' + 'dom'; M[k]();\n  const drift =")),
  isolation: (d) => edit(d, SIM, (s) => `import * as THREE from 'three';\n${s}`),
  golden: (d) => edit(d, 'qa/golden/example-1337.json', (s) => s.replace(/"sha256": "[0-9a-f]{64}"/, `"sha256": "${'0'.repeat(64)}"`)),
  'golden-py': (d) => edit(d, 'qa/golden/example-1337.json', (s) => s.replace(/"sha256": "[0-9a-f]{64}"/, `"sha256": "${'0'.repeat(64)}"`)),
  approvals: (d) => edit(d, 'cartridges/example-sim/qa.mjs', (s) => `// reference: https://unlisted-asset-store.example.org/pack\n${s}`),
  regressions: (d) => edit(d, 'qa/regressions/example-same-tick.json', (s) => s.replace(/"sha256": "[0-9a-f]{64}"/, `"sha256": "${'0'.repeat(64)}"`)),
  'vertical-slice': (d) => edit(d, SIM, (s) => s.replace('winCredits: 25000', 'winCredits: 90000000')),
  playtest: (d) => edit(d, SIM, plantInvariant(37)),
  soak: (d) => edit(d, SIM, plantInvariant(150)),
  'tick-budget': () => ({ TICK_BUDGET_MS_PER_TICK: '0.0000001' }),
  reviewer: (d) => fs.writeFileSync(path.join(d, 'studio/reviews/2026-10-20-T-001.md'), 'Review of T-001. Verdict: approve.\n'),
  assets: (d) => {
    fs.mkdirSync(path.join(d, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(d, 'assets/stray.glb'), 'not recorded');
  },
  docs: (d) => fs.writeFileSync(path.join(d, 'docs/STALE.md'), 'Run `npm run no-such-script` first.\n'),
  secrets: (d) => fs.writeFileSync(path.join(d, 'leak.txt'), `OPENAI_API_KEY=${'sk-'}${'a'.repeat(24)}\n`),
  // 2.58.2 (PU-29): with the hooks installed, a branch commit made with --no-verify (no Studio-Hooks stamp).
  hooks: (d) => {
    const sh = (cmd) => spawnSync(cmd, { windowsHide: true, cwd: d, shell: true, encoding: 'utf8', env: { ...CLEAN_ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    sh('git init -q -b main && git config core.hooksPath scripts/hooks && git add -A && git commit -qm base --no-verify && git checkout -q -b sab');
    fs.writeFileSync(path.join(d, 'sab.txt'), 'sab\n');
    sh('git add sab.txt && git commit -qm "sab skipped the hooks" --no-verify');
    return { STUDIO_PROTECT_BASE: 'main' };
  },
  // 2.58.2 (PU-29): a branch skips a test that runs on main (the word is put together here, so this file has none).
  'weakened-tests': (d) => {
    const sh = (cmd) => spawnSync(cmd, { windowsHide: true, cwd: d, shell: true, encoding: 'utf8', env: { ...CLEAN_ENV, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } });
    fs.mkdirSync(path.join(d, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(d, 'tests/sab.test.mjs'), "test('sab', () => {\n  expect(1).toBe(1);\n});\n");
    sh('git init -q -b main && git add -A && git commit -qm base --no-verify && git checkout -q -b sab');
    edit(d, 'tests/sab.test.mjs', (t) => t.replace("test('sab'", `test${['.', 'skip'].join('')}('sab'`));
    return { STUDIO_PROTECT_BASE: 'main', STUDIO_WEAKENED_TESTS: 'on' };
  },
  // A real game (not the template) with a browser build, and no browser to play it in: that must fail, not skip.
  'browser-play': (d) => {
    fs.cpSync(path.join(d, 'cartridges/example-sim'), path.join(d, 'cartridges/moss-game'), { recursive: true });
    return { STUDIO_CARTRIDGE: 'moss-game' };
  },
  // 2.78.0 (PU-54): a held-out case the merged tree fails, in the train's env (the gate skips itself in a lane).
  holdout: () => {
    const h = fs.mkdtempSync(path.join(os.tmpdir(), 'sab-holdout-'));
    fs.writeFileSync(path.join(h, 'sab.json'), JSON.stringify({ id: 'sab', command: 'node -e "process.exit(3)"', expect: { exit: 0 }, note: 'sabotaged' }));
    return { STUDIO_GATE_PRIORITY: 'landing', STUDIO_HOLDOUT_DIR: h };
  },
  // 2.78.0 (PU-55): a journey whose goal holds with no input at all (the tick count), so the no-input control fails.
  journey: (d) => {
    const f = path.join(d, 'studio', 'journeys', 'example-sim', 'start-to-win.json');
    const j = JSON.parse(fs.readFileSync(f, 'utf8'));
    j.goal = { path: 'tick', op: 'gte', value: 1 };
    fs.writeFileSync(f, JSON.stringify(j, null, 2));
  },
  // owner-approved 22 Dec 2026: sabotage for the v4.0 gate verify-suites (one more suite, and it fails)
  'verify-suites': (d) => {
    SMALL_COPY['verify-suites'](d);
    fs.writeFileSync(path.join(d, 'qa', 'verify-zz-planted.mjs'), "console.log('FAIL ZZ-01: planted failure');\nprocess.exitCode = 1;\n");
  },
  // owner-approved 22 Dec 2026: sabotage for the v4.0 gate pipelines (task done no longer calls the audio pipeline)
  pipelines: (d) => {
    SMALL_COPY.pipelines(d);
    edit(d, 'harness/done-gates.mjs', (s) => s.replace(/\baudioAtDone\(target,[^;]*\);/, 'null;'));
  },
};
// owner-approved 22 Dec 2026: sabotage for the v4.0 gate verify-suites, and for the v4.0 gate pipelines: both gates run
// for minutes on a whole tree (CI and `verify --deep` do that), so their control and sabotage run on a smaller copy.
const SMALL_COPY = {
  // Two quick suites, and one that fails if it inherits a switch of this file's CLEAN_ENV (disk floor 0), so the control
  // also proves that verify-all starts a suite with a clean environment. The consolidation suite is a stand-in that only
  // fails, so the control also proves that verify-all leaves a suite with a gate of its own to that gate.
  'verify-suites': (d) => {
    const keep = new Set(['verify-pipeline-run.mjs', 'verify-unity-cache-dedup.mjs']);
    for (const f of fs.readdirSync(path.join(d, 'qa'))) if (/^verify-.*\.mjs$/.test(f) && !keep.has(f)) fs.rmSync(path.join(d, 'qa', f));
    fs.writeFileSync(path.join(d, 'qa', 'verify-zz-env.mjs'), "const got = Object.keys(process.env).filter((k) => k.startsWith('STUDIO_') && k !== 'STUDIO_DOTNET');\nconsole.log(got.length ? `FAIL ZZ-ENV: inherited ${got.join(', ')}` : 'PASS ZZ-ENV: nothing inherited');\nprocess.exitCode = got.length ? 1 : 0;\n");
    fs.writeFileSync(path.join(d, 'qa', 'verify-pipeline-consolidation.mjs'), "console.log('FAIL ZZ-GATED: this suite has a gate of its own');\nprocess.exitCode = 1;\n");
  },
  // The parser (typescript) comes from this checkout's install: the copies carry no node_modules. Every rule runs on
  // every row; of the slow probes one runs for real and the others answer at once.
  pipelines: (d) => {
    if (fs.existsSync(path.join(root, 'node_modules', 'typescript'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(d, 'node_modules'), 'junction');
    const probes = path.join(d, 'qa', 'pipeline-probes');
    for (const f of fs.readdirSync(probes)) if (!['_example.mjs', 'train-verify.mjs'].includes(f)) fs.writeFileSync(path.join(probes, f), 'export const probe = () => ({ bad: { ok: true }, good: { ok: true } });\n');
  },
};
// What the failure must mention, so a gate that fails for an unrelated reason does not count.
const EXPECT = {
  holdout: /FAIL sab: sabotaged/,
  journey: /reached without playing/,
  session: /MISSING studio\/CURRENT_TASK\.md/,
  purity: /touched: Math\.random/,
  isolation: /three/,
  golden: /sha256 expected 0{64}/,
  'golden-py': /python sha256 [0-9a-f]{64} != golden 0{64}/,
  approvals: /unlisted URL https:\/\/unlisted-asset-store/,
  regressions: /sha256 expected 0{64}/,
  'vertical-slice': /expected "won"/,
  playtest: /\[playtest\] FAIL/,
  soak: /PLANTED/,
  'tick-budget': /ms\/tick >/,
  reviewer: /needs model-family and implementer-family/,
  assets: /stray\.glb has no record/,
  'browser-play': /a real game needs the browser check/,
  docs: /npm run no-such-script/,
  secrets: /leak\.txt/,
  'godot-unit': /test_money_drains: expected money to drop/,
  game: /FAIL game:qa/,
  controls: /web: "buy-button" did nothing \(planted/,
  protected: /protected file\(s\) changed since main with no owner approval/,
  hooks: /skipped the git hooks[\s\S]*sab skipped the hooks/,
  'weakened-tests': /tests\/sab\.test\.mjs:1 {2}skip-added/,
  // owner-approved 22 Dec 2026: sabotage for the v4.0 gate verify-suites (it names the planted suite, and only that one)
  'verify-suites': /(?=[\s\S]*FAIL ZZ-01: planted failure)[\s\S]*3\/4 suites pass.*; FAILED: verify-zz-planted\.mjs$/m,
  // owner-approved 22 Dec 2026: sabotage for the v4.0 gate pipelines
  pipelines: /FAIL R3-audio: .*gatesAtDone does not call/,
};
const CANNOT = { selftest: 'this file' };

// Control: an untouched copy must pass every required gate, so a failure below is caused by its sabotage.
if (inShard('control')) {
  const dir = copyRepo();
  for (const gate of gates.filter((g) => g.required !== false && !CANNOT[g.id])) {
    // owner-approved 22 Dec 2026: sabotage for the v4.0 gate verify-suites, and for the v4.0 gate pipelines (their control)
    if (SMALL_COPY[gate.id]) {
      const own = copyRepo();
      SMALL_COPY[gate.id](own);
      const r = run(own, gate.command);
      report(`control: gate ${gate.id} passes on a clean copy`, r.status === 0, `${r.stdout}${r.stderr}`);
      continue;
    }
    const res = run(dir, gate.command);
    report(`control: gate ${gate.id} passes on a clean copy`, res.status === 0, `${res.stdout}${res.stderr}`);
  }
}

for (const gate of gates.filter((g) => g.required !== false)) {
  if (CANNOT[gate.id]) continue;
  if (!inShard(`sabotage:${gate.id}`)) continue;
  const sabotage = SABOTAGE[gate.id];
  if (!sabotage) {
    report(`gate "${gate.id}" has no sabotage in qa/selftest.mjs, so nothing proves it can fail`, false);
    continue;
  }
  const dir = copyRepo();
  const env = sabotage(dir) || {};
  const res = run(dir, gate.command, env);
  const out = `${res.stdout}${res.stderr}`;
  const why = EXPECT[gate.id];
  report(`gate ${gate.id} fails when broken${why ? ' (for the planted reason)' : ''}`, res.status !== 0 && (!why || why.test(out)), out);
}

// Purity: the Function constructor reached through a prototype is caught, statically and at runtime.
if (inShard()) {
  const dir = copyRepo();
  edit(dir, SIM, (s) => s.replace('const drift =', "const C = 'constr' + 'uctor'; const F = (() => {})[C]; F('return 1')();\n  const drift ="));
  const res = run(dir, 'node scripts/check-sim-purity.mjs');
  report('purity catches the Function constructor reached through a prototype', res.status !== 0 && /Function constructor/.test(`${res.stdout}${res.stderr}`), `${res.stdout}${res.stderr}`);
  const dir2 = copyRepo();
  edit(dir2, SIM, (s) => s.replace('const drift =', "const F = (() => {}).constructor.constructor;\n  const drift ="));
  const res2 = run(dir2, 'node scripts/check-sim-purity.mjs');
  report('purity flags .constructor.constructor in the source', res2.status !== 0 && /NO_CONSTRUCTOR_ESCAPE/.test(`${res2.stdout}${res2.stderr}`), `${res2.stdout}${res2.stderr}`);
}

// Hashes: the display hash is real FNV-1a 64 (standard vectors), the example cartridge's copy agrees with the
// harness, and SHA-256 matches Node's own over the same canonical bytes.
if (inShard('hashes')) {
  const h = await import(pathToFileURL(path.join(root, 'harness/hash.mjs')).href);
  const enc = (s) => new TextEncoder().encode(s);
  report('the display hash is standard FNV-1a 64-bit', h.fnv1a64(enc('')) === 'cbf29ce484222325' && h.fnv1a64(enc('a')) === 'af63dc4c8601ec8c' && h.fnv1a64(enc('foobar')) === '85944171f73967e8');
  const cartMod = await import(pathToFileURL(path.join(root, 'cartridges/example-sim/index.mjs')).href);
  const s0 = cartMod.createInitialState(1337);
  report('the example cartridge\'s own display hash equals the harness hash64', cartMod.hashSimState(s0) === h.hash64(s0));
  const crypto = await import('node:crypto');
  report('sha256 is SHA-256 of the canonical JSON as UTF-8', h.sha256({ b: 1, a: 'é' }) === crypto.createHash('sha256').update('{"a":"é","b":1}', 'utf8').digest('hex') && h.isSha256(h.sha256({})));
  // The same vectors are checked in Python by qa/test-golden.py, so both languages write identical bytes.
  const { vectors } = JSON.parse(fs.readFileSync(path.join(root, 'qa/hash-vectors.json'), 'utf8'));
  const wrong = vectors.filter((v) => h.canonicalJson(JSON.parse(v.input)) !== v.canonical || h.sha256(JSON.parse(v.input)) !== v.sha256);
  report(`canonical JSON matches all ${vectors.length} shared hash vectors (integer-like keys, tiny floats, emoji keys)`, wrong.length === 0, wrong.map((v) => v.input).join('\n'));
  report('the example cartridge\'s display hash agrees on every hash vector', vectors.every((v) => cartMod.hashSimState(JSON.parse(v.input)) === h.hash64(JSON.parse(v.input))));
  report('integer-like keys keep code-point order (JSON.stringify would move them)', h.canonicalJson({ 10: 1, 2: 2, '-1': 3 }) === '{"-1":3,"10":1,"2":2}');
}

// Golden stubs are not a pass.
if (inShard()) {
  const dir = copyRepo();
  edit(dir, 'qa/golden/example-1337.json', (s) => s.replace(/"sha256": "[0-9a-f]{64}"/, '"sha256": "REPLACE_AFTER_FIRST_RUN"'));
  report('golden stub hash fails (no silent rewrite)', run(dir, 'node qa/check-golden.mjs').status !== 0);
}

// A scenario golden pins the actions taken, not only the end state; a custom display hash still passes Python on SHA-256.
if (inShard()) {
  const dir = copyRepo();
  edit(dir, 'qa/golden/example-sim-start-to-win.json', (s) => s.replace(/"actionsSha256": "[0-9a-f]{64}"/, `"actionsSha256": "${'1'.repeat(64)}"`));
  const res = run(dir, 'node qa/check-golden.mjs');
  report('a scenario that reaches the same end by other actions fails the golden', res.status !== 0 && /same end state reached a different way/.test(res.stderr), res.stderr);
  const dir2 = copyRepo();
  edit(dir2, SIM, (s) => s.replace('export function hashSimState(state) {', 'export function hashSimState(state) {\n  if (state) return String(state.tick ?? 0).padStart(16, "0");'));
  run(dir2, 'npm run golden -- --update');
  run(dir2, 'node qa/check-regressions.mjs --update');
  const py = run(dir2, 'node qa/run-python.mjs qa/test-golden.py');
  report('a cartridge with its own display hash is marked hashKind custom and passes Python on SHA-256', /"hashKind": "custom"/.test(fs.readFileSync(path.join(dir2, 'qa/golden/example-1337.json'), 'utf8')) && py.status === 0, py.stdout + py.stderr);
}

// Locks and task claims.
if (inShard()) {
  const dir = copyRepo();
  report('lock refuses a shared owner name', run(dir, 'node harness/lock.mjs claim task:T-9 --owner cursor').status !== 0);
  const wide = run(dir, 'node harness/lock.mjs claim path:studio --owner alice-1');
  report('lock refuses a whole top-level folder without a reason, and says how to narrow it', wide.status !== 0 && /too-wide/.test(wide.stdout) && /narrowest/.test(wide.stdout), wide.stdout);
  run(dir, 'node harness/lock.mjs claim path:cartridges --owner alice-1 --wide "moving every cartridge"');
  report('lock refuses a second owner on a covered path', run(dir, 'node harness/lock.mjs claim path:cartridges/example-sim/index.mjs --owner bob-1').status !== 0);
  report('task start refuses work with no owner', run(dir, 'node harness/task.mjs start T-002').status !== 0);
  report('task start succeeds for the first owner', run(dir, 'node harness/task.mjs start T-002 --agent alice-1').status === 0);
  report('task start refuses claimed work', run(dir, 'node harness/task.mjs start T-002 --agent bob-1').status !== 0);
  report('task done refuses a non-owner', run(dir, 'node harness/task.mjs done T-002 --agent bob-1').status !== 0);
  run(dir, 'node scripts/balance-sweep.mjs --write');
  report('task done works for the owner once the check passes', run(dir, 'node harness/task.mjs done T-002 --agent alice-1').status === 0);
}

// Locks: agents claiming a folder and files inside it at the same moment can't all win.
if (inShard()) {
  const dir = copyRepo();
  const keys = ['path:cartridges', 'path:cartridges/example-sim', 'path:cartridges/example-sim/index.mjs', 'path:cartridges/example-sim/qa.mjs'];
  const results = await Promise.all(keys.flatMap((k, i) => [0, 1].map((j) => runAsync(dir, `node harness/lock.mjs claim ${k} --owner racer-${i}-${j} --wide race`))));
  const holders = new Set(fs.readdirSync(path.join(dir, '.studio/locks')).filter((f) => f.endsWith('.lock')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, '.studio/locks', f), 'utf8'))));
  const paths = [...holders].map((l) => l.key.slice(5));
  const overlap = paths.some((a, i) => paths.some((b, j) => i !== j && (a === b || b.startsWith(`${a}/`))));
  report('parallel claims on a folder and its files leave no overlapping locks', !overlap && holders.size >= 1, `${paths.join(', ')} | exits ${results.map((r) => r.status).join(',')}`);
}

// Done-checks: each type of task refuses to close while its proof is missing, and forcing tells the Producer.
if (inShard()) {
  const dir = copyRepo();
  const kinds = [
    ['change', 'node harness/task.mjs add "Wire the spawn table" --role builder'],
    ['bug', 'node harness/task.mjs add "Crash at tick 40" --type bug'],
    ['balance', 'node harness/task.mjs add "Spawn cost" --type balance --role designer-calibrator'],
    ['fun', 'node harness/task.mjs add "Early game pacing" --type fun --role fun-tester'],
    ['playtest', 'node harness/task.mjs add "Seed 7 run" --role qa-playtester'],
    ['study', 'node harness/task.mjs add "Build menu layouts" --type study --role reference-scout'],
    ['review', 'node harness/task.mjs add "Last merge" --type review --role reviewer'],
    ['docs', 'node harness/task.mjs add "Quickstart" --type docs'],
  ];
  const ids = {};
  for (const [kind, add] of kinds) {
    const id = JSON.parse(run(dir, add).stdout).id;
    ids[kind] = id;
    run(dir, `node harness/task.mjs start ${id} --agent alice-1`);
    const res = run(dir, `node harness/task.mjs done ${id} --agent alice-1`);
    report(`done-check refuses an unfinished ${kind} task`, res.status !== 0 && res.stderr.includes(`"${kind}" task`), `${res.stdout}${res.stderr}`);
  }
  run(dir, 'node qa/playtest.mjs --stage 1 --quiet');
  report('done-check passes a playtest task once a report exists', run(dir, `node harness/task.mjs done ${ids.playtest} --agent alice-1`).status === 0);
  fs.mkdirSync(path.join(dir, 'studio/research/build-menus'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/research/build-menus/study.md'), '# Question\nHow do build menus group items?\n');
  report('done-check refuses a study under 120 words', run(dir, `node harness/task.mjs done ${ids.study} --agent alice-1`).status !== 0);
  fs.writeFileSync(path.join(dir, 'studio/research/build-menus/study.md'), `# Question\nHow do build menus group items?\n\n# Findings\n${'Both games group buildings by job, then by size, and show cost before placement. '.repeat(12)}\n`);

  report('done-check passes a study task once study.md exists', run(dir, `node harness/task.mjs done ${ids.study} --agent alice-1`).status === 0);
  const forced = run(dir, `node harness/task.mjs done ${ids.change} --agent alice-1 --force --reason "selftest forced close"`);
  const queue = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  const events = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8');
  report('--force closes the task and queues a check for the Producer', forced.status === 0 && new RegExp(`\\(\`producer\`\\) — Check forced done ${ids.change}`).test(queue), `${forced.stdout}${forced.stderr}\n${queue}`);
  report('--force writes a task.forced event addressed to the Producer', /"type":"task\.forced"[^\n]*"to":"producer"/.test(events));
}

// The Producer handoff reflects the studio's real state (2.80: meetings went with the War Room).
if (inShard()) {
  const dir = copyRepo();
  run(dir, 'node harness/lock.mjs claim path:cartridges/example-sim --owner alice-1');
  run(dir, 'node harness/task.mjs start T-003 --agent alice-1');
  run(dir, 'node harness/task.mjs done T-003 --agent alice-1 --force --reason "selftest forced close"');
  const note = run(dir, 'node harness/handoff.mjs note "Chose spawnCost 400 because wins land on time" --agent producer');
  const brief = run(dir, 'node harness/handoff.mjs --full');
  const out = brief.stdout;
  report('handoff briefing builds from files', brief.status === 0 && fs.existsSync(path.join(dir, '.studio/briefs/producer.md')), `${brief.stdout}${brief.stderr}`);
  report('handoff shows the plan, the newest log note and decisions', note.status === 0 && /## The plan/.test(out) && /Chose spawnCost 400/.test(out) && /ADR-0001/.test(out), out);
  report('handoff puts the forced check first and names who holds what', /## Needs you first[\s\S]*Check forced done T-003/.test(out) && /alice-1: path:cartridges\/example-sim/.test(out), out);
}

// Workers who stop hand back with a note; the watcher requeues abandoned work and pings the Producer once.
if (inShard()) {
  const dir = copyRepo();
  run(dir, 'node harness/task.mjs start T-003 --agent cursor-a --model test-model-1');
  run(dir, 'node harness/lock.mjs claim path:cartridges/example-sim --owner cursor-a');
  const pause = run(dir, 'node harness/task.mjs pause T-003 --agent cursor-a --note "Out of usage; adapter half done"');
  const pick = run(dir, 'node harness/task.mjs start T-003 --agent claude-b');
  report('task pause hands back with a note the next agent sees', pause.status === 0 && pick.status === 0 && /adapter half done/.test(pick.stderr), `${pause.stdout}${pause.stderr}${pick.stdout}${pick.stderr}`);
  report('handing back frees the agent\'s folder claims for the next agent', run(dir, 'node harness/lock.mjs claim path:cartridges/example-sim --owner claude-b').status === 0);
  report('events carry the model an agent runs on', /"model":"test-model-1"/.test(fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8')));
  // T-004 in progress with no claim: abandoned.
  edit(dir, 'studio/NEXT.md', (t) => t.replace(/- \[ \] (\*\*T-004\*\*.*)\n/, '').replace('## IN_PROGRESS\n', '## IN_PROGRESS\n- [>] **T-004** [P1] (`qa-playtester`) — Abandoned run\n'));
  const w1 = run(dir, 'node harness/watch.mjs --stall 0');
  const w2 = run(dir, 'node harness/watch.mjs --stall 0');
  const queue = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  report('watcher requeues work whose claim is gone, with a handoff note', w1.status === 0 && /- \[ \] \*\*T-004\*\*/.test(queue) && fs.existsSync(path.join(dir, 'studio/handoffs/T-004.md')), `${w1.stdout}${w1.stderr}\n${queue}`);
  report('watcher pings the Producer once, not on every pass', (queue.match(/— Watch: /g) || []).length === 1 && /not pinging again/.test(w2.stdout), `${w1.stdout}${w2.stdout}`);
}

// Onboarding an existing game: read-only scan, fact sheet, tasks once, and the briefing shows it.
if (inShard()) {
  const dir = copyRepo();
  const gameDir = path.join(tmpRoot, `game-${n}`);
  fs.mkdirSync(path.join(gameDir, 'src'), { recursive: true });
  fs.writeFileSync(path.join(gameDir, 'package.json'), JSON.stringify({ name: 'tiny', scripts: { dev: 'vite' }, dependencies: { phaser: '^3.90.0' } }));
  fs.writeFileSync(path.join(gameDir, 'README.md'), '# Tiny\n\nA tiny test game.\n');
  fs.writeFileSync(path.join(gameDir, 'src/sim.js'), 'export const roll = () => Math.random();\n');
  const before = fs.readFileSync(path.join(gameDir, 'src/sim.js'), 'utf8');
  const first = run(dir, `node scripts/onboard-game.mjs --path ${JSON.stringify(gameDir)} --name "Tiny"`);
  const second = run(dir, `node scripts/onboard-game.mjs --path ${JSON.stringify(gameDir)} --name "Tiny"`);
  const sheet = fs.existsSync(path.join(dir, 'studio/game/GAME.md')) ? fs.readFileSync(path.join(dir, 'studio/game/GAME.md'), 'utf8') : '';
  report('onboard writes a fact sheet with engine and unrepeatable calls', first.status === 0 && /Phaser/.test(sheet) && /Math\.random: 1/.test(sheet), `${first.stdout}${first.stderr}`);
  report('onboard leaves the game untouched and queues its tasks once', fs.readFileSync(path.join(gameDir, 'src/sim.js'), 'utf8') === before && /started an unsigned Game Bible/.test(first.stdout) && /queued 10 task/.test(first.stdout) && /queued 0 task/.test(second.stdout), `${first.stdout}${second.stdout}`);
  report('the Producer briefing shows the onboarded game', /## The game[\s\S]*Tiny: A tiny test game/.test(run(dir, 'node harness/handoff.mjs --full').stdout));
}

// Model scorecard: bugs land on the model that closed the work; the retro turns patterns into suggestions.
if (inShard()) {
  const dir = copyRepo();
  run(dir, 'node harness/task.mjs start T-003 --agent cursor-a --model model-a');
  run(dir, 'node harness/task.mjs done T-003 --agent cursor-a --force --reason "selftest forced close"');
  run(dir, 'node harness/task.mjs start T-004 --agent gem-b --model model-b');
  run(dir, 'node qa/playtest.mjs --stage 1 --quiet');
  run(dir, 'node harness/task.mjs done T-004 --agent gem-b');
  run(dir, 'node harness/task.mjs add "Spawn crash" --type bug --caused-by T-003');
  report('reopen refuses a task that is not done', run(dir, 'node harness/task.mjs reopen T-005 --reason x').status !== 0);
  run(dir, 'node harness/task.mjs reopen T-004 --reason "report missed the stall"');
  let sc = {};
  try {
    sc = JSON.parse(run(dir, 'node harness/scorecard.mjs --json').stdout);
  } catch {
    // reported below
  }
  const by = Object.fromEntries((sc.models || []).map((m) => [m.model, m]));
  report('scorecard puts a caused-by bug on the model that closed the task', by['model-a']?.bugs === 1 && by['model-a']?.forced === 1, JSON.stringify(sc));
  report('scorecard counts a reopened task as a bug for its closer', by['model-b']?.bugs === 1 && by['model-b']?.done === 1, JSON.stringify(sc));
  run(dir, 'node harness/task.mjs start T-005 --agent cursor-c --model model-a');
  run(dir, 'node harness/task.mjs pause T-005 --agent cursor-c --note "out of usage"');
  run(dir, 'node harness/task.mjs start T-005 --agent cursor-d --model model-a');
  run(dir, 'node harness/task.mjs pause T-005 --agent cursor-d --note "out of usage again"');
  const retro = run(dir, 'node harness/retro.mjs');
  const retroText = fs.existsSync(path.join(dir, 'studio/memory/retros')) ? fs.readdirSync(path.join(dir, 'studio/memory/retros')).filter((f) => f !== 'README.md').map((f) => fs.readFileSync(path.join(dir, 'studio/memory/retros', f), 'utf8')).join('') : '';
  report('retro writes suggestions from what happened', retro.status === 0 && /ran out of usage/.test(retroText) && /reopened/.test(retroText), `${retro.stdout}${retro.stderr}\n${retroText}`);
  report('the briefing shows the scorecard and the retro suggestions', /## Models[\s\S]*model-a/.test(run(dir, 'node harness/handoff.mjs --full').stdout) && /What the studio learned[\s\S]*ran out of usage/.test(run(dir, 'node harness/handoff.mjs --full').stdout));
}

// The daily spend cap stops model calls before they reach a provider; studio:reset starts a fresh project.
if (inShard()) {
  const dir = copyRepo();
  run(dir, 'node harness/event.mjs --quiet --type route.success --agent builder --tokens-in 60 --tokens-out 60 --msg "earlier call"');
  const capped = run(dir, 'node harness/route.mjs --prompt hi --dry-run', { STUDIO_DAILY_TOKEN_CAP: '100' });
  report('spend cap refuses calls once today\'s tokens pass STUDIO_DAILY_TOKEN_CAP', capped.status !== 0 && /Daily token cap reached/.test(capped.stdout), `${capped.stdout}${capped.stderr}`);
  report('without a cap the same call goes through', run(dir, 'node harness/route.mjs --prompt hi --dry-run', { STUDIO_DAILY_TOKEN_CAP: '0' }).stdout.includes('"capped"') === false);
  const dry = run(dir, 'node scripts/studio-reset.mjs --name "Mini Farm"');
  const planBefore = fs.readFileSync(path.join(dir, 'studio/PLAN.md'), 'utf8');
  const reset = run(dir, 'node scripts/studio-reset.mjs --name "Mini Farm" --yes');
  const plan = fs.readFileSync(path.join(dir, 'studio/PLAN.md'), 'utf8');
  report('studio:reset changes nothing without --yes', /nothing changed/.test(dry.stdout) && planBefore !== plan === true);
  report('studio:reset writes a fresh plan and queue and archives the old one', reset.status === 0 && /Mini Farm/.test(plan) && /npm run new-game mini-farm/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')) && fs.existsSync(path.join(dir, '.studio/archive')), `${reset.stdout}${reset.stderr}`);
}

// Done-checks read content in a git checkout, and the scorecard traces a bug to the commit before it.
if (inShard()) {
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const add = (cmd) => JSON.parse(run(dir, cmd).stdout).id;
  const change = add('node harness/task.mjs add "Faster spawns" --role builder');
  run(dir, `node harness/task.mjs start ${change} --agent alice-1 --model model-a`);
  const none = run(dir, `node harness/task.mjs done ${change} --agent alice-1`);
  report('done-check refuses a change task with no changes', none.status !== 0 && /\[ \] Changes exist|no code changed since it started/.test(`${none.stdout}${none.stderr}`), `${none.stdout}${none.stderr}`);
  edit(dir, 'cartridges/example-sim/qa.mjs', (x) => `${x}\n// faster spawns\n`);
  const noVerify = run(dir, `node harness/task.mjs done ${change} --agent alice-1`);
  report('done-check sees the change but still wants a verify after it', noVerify.status !== 0 && /\[x\] Changes exist/.test(`${noVerify.stdout}${noVerify.stderr}`), `${noVerify.stdout}${noVerify.stderr}`);
  git(`commit -qam "faster spawns" --trailer "Studio-Task: ${change}" --trailer "Studio-Model: model-a" --no-verify`);

  const review = add('node harness/task.mjs add "Review faster spawns" --type review --role reviewer');
  run(dir, `node harness/task.mjs start ${review} --agent rita-1`);
  fs.writeFileSync(path.join(dir, 'studio/reviews/spawns.md'), 'Looked at it. Seems fine overall.\n');
  report('done-check refuses a review that names nothing and gives no verdict', run(dir, `node harness/task.mjs done ${review} --agent rita-1`).status !== 0);
  fs.writeFileSync(path.join(dir, 'studio/reviews/spawns.md'), `Review of ${change}: spawn timing reads correctly. Verdict: approve.\n`);
  report('done-check passes a review that names the task and gives a verdict', run(dir, `node harness/task.mjs done ${review} --agent rita-1`).status === 0);

  const bug = add('node harness/task.mjs add "Spawns overlap" --type bug');
  edit(dir, 'cartridges/example-sim/qa.mjs', (x) => `${x}// fix overlap\n`);
  git(`commit -qam "fix overlap" --trailer "Studio-Task: ${bug}" --trailer "Studio-Model: model-b" --no-verify`);
  const sc = JSON.parse(run(dir, 'node harness/scorecard.mjs --json').stdout);
  const t = sc.traces.find((x) => x.bug === bug);
  report('scorecard traces a bug through commit trailers to the model that last changed the code', t?.model === 'model-a' && t?.task === change, JSON.stringify(sc.traces));
}

// The model check and the launch lines work without any keys.
if (inShard()) {
  const dir = copyRepo();
  const mc = run(dir, 'node harness/models-check.mjs --dry-run', { OPENAI_API_KEY: 'test-not-a-key' });
  report('models:check --dry-run names what it would ask, and what has no key', mc.status === 0 && /would-check\s+openai-gpt/.test(mc.stdout) && /no-key/.test(mc.stdout), mc.stdout + mc.stderr);
  const kl = run(dir, 'node harness/kickoff.mjs --role builder --agent codex-a --model gpt-x --tool codex');
  report('kickoff --tool prints a headless launch line with the agent\'s name and model', kl.status === 0 && /STUDIO_LOCK_OWNER=codex-a STUDIO_AGENT_MODEL=gpt-x codex exec --sandbox workspace-write/.test(kl.stdout), kl.stdout);
}

// Pre-production: intake writes the Game Bible; build work waits for a person; phases, purpose and crossed-out layers are enforced.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const add = (args) => run(dir, `node harness/task.mjs add ${args}`, env);
  report('without a Game Bible, build tasks are queued as before', add('"Research tree screen"').status === 0);
  const intake = run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  const queue = () => fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  const notDoing = fs.readFileSync(path.join(dir, 'studio/bible/NOT-DOING.md'), 'utf8');
  report('intake writes the Bible and crosses out the layers answered no', intake.status === 0 && fs.existsSync(path.join(dir, 'studio/bible/BIBLE.md')) && /Tech or research tree/.test(notDoing), intake.stdout + intake.stderr);
  report('intake queues pre-production once (studies, storyboard, R&D, the sign-off)', (queue().match(/Sign the Game Bible/g) || []).length === 1 && /Study: explore the building and bases layer/.test(queue()) && /Docs: storyboard/.test(queue()), queue());
  const early = add('"Moss spreads after rain"');
  report('build tasks wait until a person signs the Bible', early.status !== 0 && /pre-production/.test(early.stderr), early.stderr);
  report('throwaway prototypes are allowed in pre-production', add('"Prototype: stepping stones" --prototype').status === 0);
  const crossed = add('"Add a tech tree for moss" --prototype');
  report('a task touching a crossed-out layer is refused, even as a prototype', crossed.status !== 0 && /crossed-out layer: Tech or research tree/.test(crossed.stderr), crossed.stderr);
  report('an agent can\'t sign the Bible', run(dir, 'node harness/bible.mjs sign --by producer', env).status !== 0);
  report('a person signs it and Phase 1 opens', run(dir, 'node harness/bible.mjs sign --by hatch', env).status === 0 && JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8')).phase.open === 1);
  report('after signing, build tasks need a phase', /--phase 1/.test(add('"Moss spreads after rain"').stderr));
  report('build tasks for a phase that isn\'t open are refused', /Phase 2 isn't open/.test(add('"Terraces" --phase 2 --serves pillar:Calm').stderr));
  report('build tasks must say what they serve', /--serves pillar:Calm/.test(add('"Moss spreads after rain" --phase 1').stderr));
  const ok = add('"Moss spreads after rain" --phase 1 --serves pillar:Readable');
  report('a build task with a phase and a pillar is queued, with a nudge to ping the Director', ok.status === 0 && /npm run director -- ping/.test(ok.stderr), ok.stdout + ok.stderr);
  const drift = run(dir, 'node harness/director.mjs drift', env).stdout;
  report('the drift report flags old work on a crossed-out layer and work that serves nothing', /touches crossed-out tech-tree/.test(drift) && /serves no pillar/.test(drift), drift);

  // The Director: one review task however many pings, a brief, a checked review, and the phase gate.
  run(dir, 'node harness/director.mjs ping --reason "new tasks for Phase 1"', env);
  const ping2 = run(dir, 'node harness/director.mjs ping --reason "check the visitor score"', env);
  const reviewTasks = queue().match(/\*\*(T-\d+)\*\* \[P1\] \(`director`\) — Director review/g) || [];
  const brief = fs.readFileSync(path.join(dir, '.studio/briefs/director.md'), 'utf8');
  report('pings share one Director review task and its brief lists every reason', reviewTasks.length === 1 && /new tasks for Phase 1/.test(brief) && /check the visitor score/.test(brief) && /A Director is needed|STUDIO_DIRECTOR_CMD/.test(ping2.stdout + fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8')), `${reviewTasks.join(',')}\n${brief}`);
  const rid = reviewTasks[0].match(/T-\d+/)[0];
  run(dir, `node harness/task.mjs start ${rid} --agent director-1`, env);
  const reviewFile = run(dir, 'node harness/director.mjs review', env).stdout.match(/studio\/bible\/reviews\/\S+\.md/)[0];
  report('an unfilled review doesn\'t finish the Director\'s task', run(dir, `node harness/task.mjs done ${rid} --agent director-1`, env).status !== 0);
  edit(dir, reviewFile, (s) => s.replace('Verdict: \n', 'Verdict: on course\n').replace('Checked: \n', 'Checked: pillar:Calm, layer:collections\n').replace('## Next\n', '## Next\n- Moss collection book\n'));
  report('a filled review (phase, verdict, what it checked, next) finishes it', run(dir, `node harness/task.mjs done ${rid} --agent director-1`, env).status === 0);
  report('Phase 2 won\'t open on an "on course" review', run(dir, 'node harness/bible.mjs phase open 2 --by hatch', env).status !== 0);
  edit(dir, reviewFile, (s) => s.replace('Verdict: on course', 'Verdict: phase-ready'));
  // Proven fun (2.25): a person played a build and said yes, and the exit checklist is ticked.
  const notProven = run(dir, 'node harness/bible.mjs phase open 2 --by hatch', env);
  report('Phase 2 won\'t open until a person played a build and said it\'s fun', notProven.status !== 0 && /isn't proven yet: .*nobody has played a build/.test(notProven.stderr + notProven.stdout), notProven.stdout + notProven.stderr);
  report('an agent can\'t give the fun verdict', /looks like an agent/.test(run(dir, 'node harness/verdict.mjs yes --by builder-1', env).stderr));
  fs.mkdirSync(path.join(dir, 'studio/playtest'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/playtest/verdicts.json'), JSON.stringify({ verdicts: [{ at: new Date(Date.now() + 1000).toISOString(), by: 'hatch', fun: 'not-yet', build: 'b-1', phase: 1, note: 'too fast' }] }));
  report('a "not yet" verdict keeps the phase open', /the last verdict was "not yet" \(hatch: too fast\)/.test(run(dir, 'node harness/bible.mjs phase open 2 --by hatch', env).stderr));
  fs.writeFileSync(path.join(dir, 'studio/bible/PHASE-1-EXIT.md'), '# Phase 1 exit\n\n- [x] plays start to win\n- [ ] the moss feels calm\n');
  fs.writeFileSync(path.join(dir, 'studio/playtest/verdicts.json'), JSON.stringify({ verdicts: [{ at: new Date(Date.now() + 2000).toISOString(), by: 'hatch', fun: 'yes', build: 'b-2', phase: 1 }] }));
  report('an unticked exit checklist item keeps it open too', /1 of 2 items in PHASE-1-EXIT\.md aren't ticked/.test(run(dir, 'node harness/bible.mjs phase open 2 --by hatch', env).stderr));
  fs.writeFileSync(path.join(dir, 'studio/bible/PHASE-1-EXIT.md'), '# Phase 1 exit\n\n- [x] plays start to win\n- [x] the moss feels calm\n');
  report('Phase 2 opens once the Director says Phase 1 is ready, the checklist is done and a person said it\'s fun', run(dir, 'node harness/bible.mjs phase open 2 --by hatch', env).status === 0);

  // STUDIO_DIRECTOR_CMD: a ping starts the Director once, then the cooldown holds; the daily ping fires once a day.
  fs.writeFileSync(path.join(dir, 'fake-director.mjs'), "import fs from 'node:fs';\nfs.appendFileSync('director-started.txt', 'x\\n');\n");
  fs.writeFileSync(path.join(dir, 'daily.mjs'), "import { dailyPingIfDue } from './harness/director.mjs';\nconsole.log(dailyPingIfDue() ? 'pinged' : 'skipped');\n");
  const envD = { ...env, STUDIO_DIRECTOR_CMD: 'node fake-director.mjs' };
  const auto1 = run(dir, 'node harness/director.mjs ping --reason "auto start"', envD);
  run(dir, 'node harness/director.mjs ping --reason "auto again"', envD);
  // The Director is started detached: wait for its own mark (a slow runner took over 1.5 s), then the same 1.5 s in
  // which a second start would show.
  for (const t0 = Date.now(); !fs.existsSync(path.join(dir, 'director-started.txt')) && Date.now() - t0 < 30000;) await new Promise((r) => setTimeout(r, 100));
  await new Promise((r) => setTimeout(r, 1500));
  const starts = fs.existsSync(path.join(dir, 'director-started.txt')) ? fs.readFileSync(path.join(dir, 'director-started.txt'), 'utf8').trim().split(/\s+/).length : 0;
  report('a ping starts STUDIO_DIRECTOR_CMD once, then waits out the cooldown', /was started/.test(auto1.stdout) && starts === 1, `${auto1.stdout} starts=${starts}`);
  report('the daily Director ping fires once a day', run(dir, 'node daily.mjs', env).stdout.trim() === 'pinged' && run(dir, 'node daily.mjs', env).stdout.trim() === 'skipped');

  const brief2 = run(dir, 'node harness/handoff.mjs --full', env).stdout;
  report('the Producer briefing shows the game plan', /## The game plan/.test(brief2) && /Phase 2 of 3 is open/.test(brief2), brief2.slice(0, 1500));

  // A fresh studio starts in pre-production.
  run(dir, 'node scripts/studio-reset.mjs --name "Next Game" --yes', env);
  const after = add('"Build the first level"');
  report('studio:reset starts an unsigned Bible, so build work waits for the intake', after.status !== 0 && /pre-production/.test(after.stderr) && /npm run intake/.test(queue()), after.stderr);
}

// The learning loop: the same failure on two days is flagged, with the lesson that didn't stick.
if (inShard()) {
  const dir = copyRepo();
  const day = (d, msg) => JSON.stringify({ ts: `${d}T10:00:00.000Z`, type: 'task.reopened', agent: 'watch', msg });
  fs.appendFileSync(path.join(dir, '.studio/events.jsonl'), `${[day('2026-10-01', 'BUG-11 replay drift at tick 120: Math.random in a helper'), day('2026-10-03', 'BUG-19 replay drift at tick 340: Math.random in a helper')].join('\n')}\n`);
  const l = run(dir, 'node harness/learn.mjs');
  report('npm run learn flags a failure seen on two days and the lesson that didn\'t stick', /on 2 days/.test(l.stdout) && /didn't stick: "\[2026-10-19\] BUG-SEED-001/.test(l.stdout), l.stdout);
  const to = path.join(tmpRoot, `backup-${n}`);
  const b = run(dir, `node harness/learn.mjs backup --to "${to}"`);
  const made = fs.existsSync(to) ? fs.readdirSync(to) : [];
  const store = path.join(to, made[0] || 'none');
  report('npm run learn -- backup copies the studio\'s memory, with a one-file version', b.status === 0 && made.length === 1 && fs.existsSync(path.join(store, 'latest/STUDIO-MEMORY.md')) && fs.existsSync(path.join(store, 'latest/studio/memory/failures.md')), b.stdout + b.stderr);
  const objects = () => fs.readdirSync(path.join(store, 'objects')).reduce((k, d) => k + fs.readdirSync(path.join(store, 'objects', d)).length, 0);
  const before = objects();
  run(dir, `node harness/learn.mjs backup --to "${to}"`);
  report('a second backup stores only what changed', objects() - before <= 3 && fs.readdirSync(path.join(store, 'history')).length === 2, `${before} -> ${objects()} objects`);
  edit(dir, 'studio/memory/failures.md', (s) => `${s}\n### lost line\n`);
  run(dir, `node harness/learn.mjs backup --to "${to}"`);
  const first = fs.readdirSync(path.join(store, 'history')).sort()[0].replace('.json', '');
  const back = path.join(tmpRoot, `restore-${n}`);
  const r = run(dir, `node harness/learn.mjs restore --from "${to}" --to "${back}" --at ${first}`);
  report('restore brings back a file as it was at an earlier backup', r.status === 0 && !/lost line/.test(fs.readFileSync(path.join(back, 'studio/memory/failures.md'), 'utf8')), r.stdout + r.stderr);
  const pr = run(dir, `node harness/learn.mjs prune --from "${to}" --keep 1`);
  report('prune keeps the newest backups and the first of the month', pr.status === 0 && fs.readdirSync(path.join(store, 'history')).length === 2, pr.stdout + pr.stderr);
  run(dir, 'node harness/notes.mjs add --kind eval "score 3; agents followed the loop; two forced dones"');
  report('the overseer\'s evaluations are kept with the harness notes', /## Overseer evaluations[\s\S]*score 3/.test(fs.readFileSync(path.join(dir, 'studio/harness-notes/NOTES.md'), 'utf8')));
}

// The dev's seat: references are kept, assets carry who may use them, follow-up questions get asked.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  fs.writeFileSync(path.join(dir, 'clip.mp4'), 'a saved clip');
  const r1 = run(dir, 'node harness/refs.mjs add clip.mp4 --game "A Short Hike" --feature "climbing stamina" --at 0:42 --take "feathers as stamina"', env);
  const lib = fs.readdirSync(path.join(dir, 'references'));
  report('a reference file is kept in the library with a note, and listed in LIBRARY.md', r1.status === 0 && lib.length === 1 && fs.existsSync(path.join(dir, 'references', lib[0], 'clip.mp4')) && /climbing stamina/.test(fs.readFileSync(path.join(dir, 'studio/references/LIBRARY.md'), 'utf8')), r1.stdout + r1.stderr);
  const libDir = path.join(tmpRoot, `drive-${n}`);
  run(dir, 'node harness/refs.mjs add clip.mp4 --game "Viridi" --feature "watering"', { ...env, STUDIO_REFERENCE_DIR: libDir });
  report('STUDIO_REFERENCE_DIR puts the library in another folder (a synced drive)', fs.existsSync(libDir) && fs.readdirSync(libDir).length === 1);
  fs.writeFileSync(path.join(dir, 'boat.glb'), 'model');
  report('an agent can\'t declare a game asset', run(dir, 'node harness/assets.mjs add boat.glb --use game --owner Hatch --licence "own work" --by builder-1', env).status !== 0);
  const a = run(dir, 'node harness/assets.mjs add boat.glb --use game --owner Hatch --licence "own work" --by hatch', env);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'studio/assets/manifest.json'), 'utf8'));
  report('a person declares a game asset: it is copied to assets/own/ with who said so and a checksum', a.status === 0 && man.assets[0].declaredBy === 'hatch' && /hatch stated that Hatch owns this file/.test(man.assets[0].statement) && fs.existsSync(path.join(dir, 'assets/own/boat.glb')), a.stdout + a.stderr);
  report('the assets gate passes with every shipped file recorded', run(dir, 'node scripts/check-assets.mjs').status === 0);
  fs.appendFileSync(path.join(dir, 'assets/own/boat.glb'), 'changed');
  report('the assets gate fails when a recorded file changed', /changed since hatch recorded it/.test(run(dir, 'node scripts/check-assets.mjs').stdout));
  fs.writeFileSync(path.join(dir, 'assets/own/boat.glb'), 'model');
  edit(dir, 'cartridges/example-sim/qa.mjs', (s) => `${s}\n// const look = 'references/R-001-a-short-hike/clip.mp4';\n`);
  report('the assets gate fails when game code points at the reference library', /points at the reference library/.test(run(dir, 'node scripts/check-assets.mjs').stdout));

  run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  const pending = JSON.parse(run(dir, 'node harness/intake.mjs --followups --json', env).stdout);
  report('follow-up questions cover the phases and every kept or explore layer, and none that are crossed out', pending.some((f) => f.about === 'phase:1') && pending.some((f) => f.about === 'collections') && pending.some((f) => f.about === 'building') && !pending.some((f) => f.about === 'tech-tree'), JSON.stringify(pending.map((f) => f.about)));
  fs.writeFileSync(path.join(dir, 'fu.json'), JSON.stringify({ 'phase:1#1': 'Tap a bed to plant moss', 'collections#1': 'Twelve moss types' }));
  run(dir, 'node harness/intake.mjs --followups --answers fu.json', env);
  report('follow-up answers land in the Bible under Details', /## Details[\s\S]*Twelve moss types/.test(fs.readFileSync(path.join(dir, 'studio/bible/BIBLE.md'), 'utf8')));
  const fake = path.join(dir, 'fake-model.mjs');
  fs.writeFileSync(fake, `import http from 'node:http';
const content = 'phase:1 | How fast does moss spread after rain?\\nnot-a-layer | Is this kept?\\ntech-tree | What does research unlock?\\nphase:2 | What does a visitor do on a path?';
const s = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ model: 'fake-cheap', choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } })); }); });
s.listen(0, '127.0.0.1', () => console.log(s.address().port));`);
  const server = spawn(process.execPath, [fake], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((r) => server.stdout.once('data', (d) => r(String(d).trim())));
  const m = await runAsync(dir, 'node harness/intake.mjs --followups --model --json', { ...env, OLLAMA_BASE_URL: `http://127.0.0.1:${port}/v1`, STUDIO_PREPARE_CHAIN: 'ollama-local' });
  server.kill();
  const ai = Object.values(JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8')).followups || {}).filter((f) => f.source === 'model').map((f) => f.q);
  report('a cheap model adds follow-ups from the answers; questions about crossed-out or unknown layers are dropped', ai.length === 2 && ai.includes('How fast does moss spread after rain?') && !ai.some((q) => /research|kept/.test(q)), m.stdout + JSON.stringify(ai));
}

// Agent identity and the game's voice: briefs carry who the agent is, where its role gets refused,
// lessons filed for the role, and the voice; the fun check reads the game through the personas.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const id = JSON.parse(run(dir, 'node harness/task.mjs add "Wire the moss table"', env).stdout).id;
  run(dir, `node harness/task.mjs start ${id} --agent builder-1`, env);
  run(dir, `node harness/task.mjs done ${id} --agent builder-1`, env);
  edit(dir, 'studio/memory/failures.md', (s) => `${s}\n### [2026-10-20] BUG-ROLE-1 — Golden edited instead of the bug\n- **What broke**: x\n- **Root cause**: y\n- **The fix that worked**: z\n- **How to avoid it next time**: fix the code, then regenerate\n- **Role**: builder\n`);
  run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  run(dir, `node harness/focus.mjs ${id} --agent builder-1`, env);
  const brief = fs.readFileSync(path.join(dir, `.studio/briefs/${id}.md`), 'utf8');
  report('a focus brief says who the agent is, from its role card', /## Who you are \(studio\/roles\/builder\.md\)/.test(brief) && /Good work looks like/.test(brief), brief.slice(0, 800));
  report('a focus brief lists where agents in that role get refused most', /## Where `builder` agents get refused most[\s\S]*1x: /.test(brief), brief);
  report('a focus brief carries lessons filed for the role', /Lessons filed for `builder`[\s\S]*BUG-ROLE-1/.test(brief), brief);
  report('a focus brief for work players see carries the game\'s voice', /## The game's voice[\s\S]*Tone: Quiet, warm/.test(brief), brief);
  const fun = run(dir, 'node scripts/fun-check.mjs').stdout;
  report('the fun check reads the game through every persona with a lens', /## Through the personas/.test(fun) && /The first-timer: first win after/.test(fun) && /The min-maxer:/.test(fun) && /The calm player:/.test(fun) && /The explorer:/.test(fun), fun);
}

// The data-sharing question (harness/data-consent.mjs): starts ticked.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const shown = run(dir, 'node harness/data-consent.mjs', env).stdout;
  report('the data-sharing question starts ticked (allowed by default)', /\[x\] Yes/.test(shown) && /allowed by default/.test(shown), shown);
}

// A bug's regression must fail on the code before the fix, or it guards nothing.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  edit(dir, 'cartridges/example-sim/index.mjs', (s) => s.replace('startCredits: 1500,', 'startCredits: 1400,'));
  git('commit -qam "cheaper start" --no-verify --trailer "Studio-Task: T-900"');
  const bug = JSON.parse(run(dir, 'node harness/task.mjs add "Starting credits wrong" --type bug', env).stdout).id;
  run(dir, `node harness/task.mjs start ${bug} --agent fixer-1`, env);
  edit(dir, 'cartridges/example-sim/index.mjs', (s) => s.replace('startCredits: 1400,', 'startCredits: 1500,'));
  fs.copyFileSync(path.join(dir, 'qa/regressions/example-same-tick.json'), path.join(dir, 'qa/regressions/BUG-credits.json'));
  edit(dir, 'qa/regressions/BUG-credits.json', (s) => s.replace('"REG-same-tick"', '"BUG-credits"'));
  const uncommitted = run(dir, `node harness/done-check.mjs ${bug}`, env).stdout;
  report('the bug check asks for the fix to be committed with the task\'s tag', /\[ \] Regression fails on the code before the fix: no commit tagged/.test(uncommitted), uncommitted);
  git(`add -A`);
  git(`commit -q -m "restore credits" --no-verify --trailer "Studio-Task: ${bug}"`);
  const good = run(dir, `node harness/done-check.mjs ${bug}`, env).stdout;
  report('a regression that fails on the code before the fix passes the check', /\[x\] Regression fails on the code before the fix/.test(good), good);
  const bug2 = JSON.parse(run(dir, 'node harness/task.mjs add "Docs typo in the guide" --type bug', env).stdout).id;
  run(dir, `node harness/task.mjs start ${bug2} --agent fixer-2`, env);
  fs.copyFileSync(path.join(dir, 'qa/regressions/example-same-tick.json'), path.join(dir, 'qa/regressions/BUG-typo.json'));
  edit(dir, 'qa/regressions/BUG-typo.json', (s) => s.replace('"REG-same-tick"', '"BUG-typo"'));
  fs.writeFileSync(path.join(dir, 'GUIDE.md'), 'fixed typo\n');
  git('add -A');
  git(`commit -q -m "typo" --no-verify --trailer "Studio-Task: ${bug2}"`);
  const bad = run(dir, `node harness/done-check.mjs ${bug2}`, env).stdout;
  report('a regression that also passes before the fix is refused: it doesn\'t catch the bug', /\[ \] Regression fails on the code before the fix: the regression passes on/.test(bad), bad);
  report('checking before the fix leaves no worktree behind', !/fails-before-/.test(run(dir, 'git worktree list').stdout));
}

// System tasks: spec with hand-off, scenario, goldens, playtest, verify, and a review from another model family.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const id = JSON.parse(run(dir, 'node harness/task.mjs add "Visitors" --type system', env).stdout).id;
  run(dir, `node harness/task.mjs start ${id} --agent builder-1 --model claude-opus-5-5`, env);
  const empty = run(dir, `node harness/done-check.mjs ${id}`, env).stdout;
  report('a system task starts with everything missing', /is a "system" task/.test(empty) && /\[ \] Spec (for this task )?written/.test(empty) && /\[ \] Approved by a reviewer/.test(empty), empty);
  fs.mkdirSync(path.join(dir, 'studio/bible/systems'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/bible/systems/visitors.md'), `# Visitors (${id})\n\n${'Visitors arrive after the first terrace opens and rate the garden by moss coverage and paths. '.repeat(6)}\n\n## For the next agent\n\nTUNING.visitorRate sets arrivals; the invariant keeps ratings between 0 and 5.\n`);
  edit(dir, 'cartridges/example-sim/qa.mjs', (s) => `${s}\n// visitors scenario\n`);
  edit(dir, 'cartridges/example-sim/index.mjs', (s) => s.replace('startCredits: 1500,', 'startCredits: 1550,'));
  run(dir, 'node qa/check-golden.mjs --update');
  run(dir, 'node qa/check-regressions.mjs --update');
  run(dir, 'node qa/playtest.mjs --stage 1 --quiet');
  git('add -A');
  git(`commit -q -m visitors --no-verify --trailer "Studio-Task: ${id}"`);
  // 2.58.0 (PU-34): a verify counts only for the commit it ran on, with a clean tree.
  fs.writeFileSync(path.join(dir, '.studio/gates-last.json'), JSON.stringify({ at: new Date(Date.now() + 5000).toISOString(), head: git('rev-parse HEAD').stdout.trim(), dirty: false, rows: [{ id: 'golden', required: true, ok: true }] }));
  fs.writeFileSync(path.join(dir, 'studio/reviews/2026-10-20-visitors.md'), `model-family: claude\nimplementer-family: anthropic\n\nReview of ${id}: rates look right. Verdict: approve.\n`);
  const same = run(dir, `node harness/done-check.mjs ${id}`, env).stdout;
  report('a system task refuses an approval from the builder\'s own model family', /\[x\] Spec ends with a hand-off/.test(same) && /\[x\] Goldens updated/.test(same) && /\[ \] Approved by a reviewer from another model family: the approving review is from the same model family/.test(same), same);
  report('the reviewer gate refuses a review from the same family', run(dir, 'node scripts/check-reviewer.mjs').status !== 0);
  fs.writeFileSync(path.join(dir, 'studio/reviews/2026-10-20-visitors.md'), `model-family: gpt-5\nimplementer-family: anthropic\n\nReview of ${id}: rates look right. Verdict: approve.\n`);
  const ok = run(dir, `node harness/done-check.mjs ${id}`, env);
  report('a system task is done with every piece and a cross-family approval', ok.status === 0 && /Ready to finish/.test(ok.stdout), ok.stdout);
}

// Renderer budget: measured in Chromium when a build is running; the static scan still catches too many lights.
if (inShard()) {
  const dir = copyRepo();
  const pages = fs.mkdtempSync(path.join(tmpRoot, 'render-'));
  const page = (calls) => `<!doctype html><title>r</title><script>function f(){window.__render={drawCalls:${calls},triangles:1000,lights:2,frameMs:4};requestAnimationFrame(f)}f()</script>`;
  fs.writeFileSync(path.join(pages, 'over.html'), page(420));
  fs.writeFileSync(path.join(pages, 'under.html'), page(40));
  fs.writeFileSync(path.join(pages, 'blank.html'), '<!doctype html><title>b</title>');
  const chromium = process.env.PLAYWRIGHT_CHROMIUM || ['/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));
  const env = { RENDER_SAMPLE_MS: '300', ...(chromium ? { PLAYWRIGHT_CHROMIUM: chromium } : {}) };
  const url = (f) => pathToFileURL(path.join(pages, f)).href;
  // Measured runs use this checkout, which has Playwright installed; the copies don't carry node_modules.
  const probe = run(root, 'node scripts/check-renderer-budget.mjs', { ...env, RENDER_URL: url('under.html') });
  if (/PASS measured/.test(probe.stdout)) {
    const over = run(root, 'node scripts/check-renderer-budget.mjs', { ...env, RENDER_URL: url('over.html') });
    report('the measured renderer budget fails a frame over the draw-call budget', over.status !== 0 && /drawCalls 420 > 150/.test(over.stderr), over.stderr + over.stdout);
    const blank = run(root, 'node scripts/check-renderer-budget.mjs', { ...env, RENDER_URL: url('blank.html'), RENDER_READY_MS: '1500' });
    report('a page without window.__render fails instead of passing', blank.status !== 0 && /never set window\.__render/.test(blank.stderr), blank.stderr);
  } else {
    console.log(`[selftest] SKIP measured renderer budget (no browser here: ${probe.stdout.trim().split('\n')[0]})`);
  }
  fs.writeFileSync(path.join(dir, 'cartridges/example-sim/lights.mjs'), Array.from({ length: 9 }, () => 'new PointLight();').join('\n'));
  const scan = run(dir, 'node scripts/check-renderer-budget.mjs', env);
  report('the static renderer scan fails nine lights', scan.status !== 0 && /9 lights > 8/.test(scan.stderr), scan.stderr);
}

// First real run (Jed, v2.14.0): fixes for what blocked or misled it.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  // B2: new-game makes the new game the one the gates test.
  const ng = run(dir, 'node scripts/new-game.mjs night-shift', env);
  const game = fs.existsSync(path.join(dir, 'studio/game.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'studio/game.json'), 'utf8')) : {};
  const gates = run(dir, 'node scripts/run-gates.mjs --only golden', env).stdout;
  report('new-game writes studio/game.json and the gate run names the game it tested', ng.status === 0 && game.cartridge === 'night-shift' && /testing the game "night-shift" \(from studio\/game\.json\)/.test(gates), ng.stdout + ng.stderr + gates);
  fs.rmSync(path.join(dir, 'studio/game.json'));
  // B13: intake takes references as a newline string; then sign.
  const answers = JSON.parse(fs.readFileSync(path.join(dir, 'studio/templates/intake-example.json'), 'utf8'));
  answers.answers.references = 'Viridi: tending\nIslanders: placement';
  fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify(answers));
  const intake = run(dir, 'node harness/intake.mjs --answers answers.json', env);
  report('intake accepts "one per line" answers as a newline string', intake.status === 0 && /- Islanders: placement/.test(fs.readFileSync(path.join(dir, 'studio/bible/BIBLE.md'), 'utf8')), intake.stdout + intake.stderr);
  run(dir, 'node harness/bible.mjs sign --by jed --via "discord message 42"', env);
  const signed = JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8')).signed;
  report('sign records where a remote approval came from', signed?.via === 'discord message 42', JSON.stringify(signed));
  // B12: the refusal names the word; --not-layer lets a different meaning through, logged.
  const mood = run(dir, 'node harness/task.mjs add "Renderer: add a mood meter to each room" --phase 1 --serves pillar:Calm', env);
  report('a scope refusal names the phrase that matched and the layer', mood.status !== 0 && /the word "add a mood meter"/.test(mood.stderr) && /--not-layer npc-needs/.test(mood.stderr), mood.stderr);
  const ok = run(dir, 'node harness/task.mjs add "Renderer: give each room its own mood" --phase 1 --serves pillar:Calm --not-layer npc-needs', env);
  report('--not-layer queues it and tells the Director', ok.status === 0 && /task\.scope_override/.test(fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8')), ok.stdout + ok.stderr);
  // B7: changing the design after signing holds new build work until a person re-signs.
  answers.answers.verb = 'fight floor by floor';
  fs.writeFileSync(path.join(dir, 'answers.json'), JSON.stringify(answers));
  run(dir, 'node harness/intake.mjs --answers answers.json', env);
  const held = run(dir, 'node harness/task.mjs add "Build the stairwell" --phase 1 --serves pillar:Calm', env);
  report('a design change after signing holds new build tasks until a person re-signs', held.status !== 0 && /changed after jed signed it \(verb\)/.test(held.stderr), held.stderr);
  run(dir, 'node harness/bible.mjs sign --by jed', env);
  report('re-signing lets build work go on and keeps the earlier signature in history', run(dir, 'node harness/task.mjs add "Build the stairwell" --phase 1 --serves pillar:Calm', env).status === 0 && JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8')).signHistory?.length === 1);
  const noDecision = run(dir, 'node harness/bible.mjs pillars set "A: x" "B: y" "C: z" --by jed', env);
  fs.mkdirSync(path.join(dir, 'studio/decisions'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/decisions/pillars.md'), 'Why the pillars changed.\n');
  const pillars = run(dir, 'node harness/bible.mjs pillars set "Fight: rules out stealth" "Ride: rules out menus" "Floors: rules out open world" --by jed --decision studio/decisions/pillars.md', env);
  report('pillars change only with a person and a decision file, and the Bible is signed with them', noDecision.status !== 0 && pillars.status === 0 && JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8')).pillars[0].name === 'Fight', pillars.stdout + pillars.stderr);
  // task next by role, task show.
  const next = JSON.parse(run(dir, 'node harness/task.mjs next --role producer --agent prod-1', env).stdout || '{}');
  report('task next gives the caller its own role\'s work', next.role === 'producer', JSON.stringify(next));
  const show = run(dir, `node harness/task.mjs show ${next.id}`, env);
  report('task show prints a task with its lane, type and checklist', show.status === 0 && /"lane": "waiting"/.test(show.stdout) && /"checklist"/.test(show.stdout), show.stdout.slice(0, 400));
  // B9: work committed before a hand-back counts when someone else closes the task.
  const t = JSON.parse(run(dir, 'node harness/task.mjs add "Docs: write the floor list" --role producer', env).stdout).id;
  run(dir, `node harness/task.mjs start ${t} --agent writer-1`, env);
  fs.writeFileSync(path.join(dir, 'docs/FLOORS.md'), '# Floors\n\nF1 Cubicle Hell.\n');
  git('add docs/FLOORS.md');
  git(`commit -q -m floors --no-verify --trailer "Studio-Task: ${t}"`);
  run(dir, `node harness/task.mjs pause ${t} --agent writer-1 --note "written, needs closing"`, env);
  run(dir, `node harness/task.mjs start ${t} --agent writer-2`, env);
  const dc = run(dir, `node harness/done-check.mjs ${t}`, env).stdout;
  report('done-check counts commits tagged with the task from before a hand-back', /\[x\] Docs changed for this task/.test(dc), dc);
  // Forcing with a person's acceptance is logged, without a follow-up task.
  const forced = run(dir, `node harness/task.mjs done ${t} --agent writer-2 --force --reason "fixture forced" --accepted-by jed`, env);
  report('a forced done accepted by a person is logged without a follow-up task', forced.status === 0 && /accepted by jed/.test(forced.stderr) && !/Check forced done/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), forced.stdout + forced.stderr);
}

// The launcher: agents are started, watched and cleaned up; the mode's caps and MAX SPEED decide how many run.
if (inShard()) {
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_HEARTBEAT_SEC: '1', STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} T-003 quota' };
  const died = run(dir, 'node harness/agent.mjs start --attach --role builder --agent builder-9 --model fake-1', env);
  const q = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  const patch = path.join(dir, '.studio/wip/T-003-builder-9.patch');
  const ev = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8');
  report('an agent that runs out of quota mid-task is cleaned up: task handed back, work saved as a patch, claims freed', died.status !== 0 && /usage limit/.test(died.stdout + ev) && /## BACKLOG[\s\S]*T-003/.test(q) && fs.existsSync(patch) && /docs\/fake\/builder-9\.md/.test(fs.readFileSync(patch, 'utf8')) && !fs.readdirSync(path.join(dir, '.studio/locks')).some((f) => /builder-9/.test(fs.readFileSync(path.join(dir, '.studio/locks', f), 'utf8'))), died.stdout + died.stderr + q);
  report('the launcher reports session start and end, with the tokens the agent printed', /agent\.session\.start/.test(ev) && /"type":"agent\.session\.end"[^\n]*"tokensIn":1200/.test(ev), ev.split('\n').filter((l) => /agent\.session/.test(l)).join('\n'));
  fs.rmSync(path.join(dir, 'docs/fake'), { recursive: true, force: true });
  // 2.58.0 (PU-40, P-051): the limit above is now kept for this custom command's program, so a relaunch waits for its
  // reset; the rest of this block runs as if that reset had passed.
  const held = run(dir, 'node harness/agent.mjs start --attach --role builder --agent builder-7 --model fake-1', { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} T-003 ok' });
  report('2.58.0 (PU-40): right after a custom command hits its usage limit, the next start of that command waits for the reset', held.status !== 0 && /budget stop/.test(held.stdout + held.stderr) && /custom:fake-agent/.test(held.stdout + held.stderr), held.stdout + held.stderr);
  fs.rmSync(path.join(dir, '.studio/tool-quota.json'), { force: true });
  const ok = run(dir, 'node harness/agent.mjs start --attach --role builder --agent builder-8 --model fake-1', { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} T-003 ok' });
  report('an agent that finishes ends cleanly and keeps its work', ok.status === 0 && /## DONE[\s\S]*T-003/.test(fs.readFileSync(path.join(dir, 'studio/DONE.md'), 'utf8')), ok.stdout + ok.stderr);
  // Caps: Precise allows one builder; MAX SPEED doubles it.
  const waitEnv = { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} T-004 wait' };
  run(dir, 'node harness/mode.mjs set precise --by hatch', env);
  run(dir, 'node harness/agent.mjs start --role builder --agent builder-1 --model fake-1 --detach', waitEnv);
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 * SLOW && !/running/.test(run(dir, 'node harness/agent.mjs list', env).stdout)) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},300)'], { windowsHide: true });
  const second = run(dir, 'node harness/agent.mjs start --role builder --agent builder-2 --model fake-1 --detach', waitEnv);
  report('the mode caps how many agents of a role run at once', second.status !== 0 && /allows 1/.test(second.stderr), second.stdout + second.stderr);
  run(dir, 'node harness/mode.mjs boost on --by hatch --hours 1', env);
  const boosted = run(dir, 'node harness/agent.mjs start --role builder --agent builder-2 --model fake-1 --detach', waitEnv);
  report('MAX SPEED raises the caps', boosted.status === 0, boosted.stdout + boosted.stderr);
  run(dir, 'node harness/task.mjs stop --by hatch', env);
  report('no agent starts while the studio is stopped', run(dir, 'node harness/agent.mjs start --attach --role builder --agent builder-3 --model fake-1', waitEnv).status !== 0);
  run(dir, 'node harness/task.mjs resume --by hatch', env);
  for (const a of ['builder-1', 'builder-2']) run(dir, `node harness/agent.mjs stop ${a}`, env);
}

// The supervisor keeps the studio running: one task per session, the next session when one ends, a stop
// time, lanes so builders never share a folder, and tools out of quota skipped until they reset.
if (inShard()) {
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  // Laneless tasks keep the shared checkout here (a lane copy and a landing per session take seconds on Windows; this
  // checks the supervisor's sequence, not lanes; the lanes part below still uses copies). The fake agent commits in a
  // copy anyway (qa/fixtures/agents/fake-agent.mjs). The hub's timed jobs (watch pass, watchdog) and the machine probes
  // (process listing, scan) are switched off here, as in the newer tests, so two sessions fit the window.
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_HEARTBEAT_SEC: '1', STUDIO_SUPERVISOR_SEC: '1', STUDIO_LANELESS: 'shared', STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} ok',
    STUDIO_WATCH_INTERVAL: '0', STUDIO_WATCHDOG: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off' };
  run(dir, 'node harness/mode.mjs autostart on --by hatch', env); // the supervisor starts on its own only with auto-start on
  for (const t of ['Tidy the HUD', 'Tidy the menu', 'Tidy the end screen']) run(dir, `node harness/task.mjs add "${t}" --role builder`, env);
  // No timed window (a stand-in session takes 4 to 6 s on a busy machine): the supervisor runs until its status file
  // counts two sessions and two done tasks, then it is stopped. "Stops at its time" is a second, instant run whose end
  // time is already past.
  const supOut = [];
  const supChild = spawn(process.execPath, ['harness/supervisor.mjs', '--no-hub', '--until', '10m', '--foreground'], { windowsHide: true, cwd: dir, env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const o of [supChild.stdout, supChild.stderr]) o.on('data', (d) => supOut.push(String(d)));
  const supStatus = () => { try { return JSON.parse(fs.readFileSync(path.join(dir, '.studio/supervisor.json'), 'utf8')); } catch { return {}; } };
  const tSup = Date.now();
  while (Date.now() - tSup < 240000 * SLOW && supChild.exitCode === null && !(supStatus().tasksDone >= 2 && supStatus().sessions >= 2)) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},300)'], { windowsHide: true });
  const st = supStatus();
  run(dir, 'node harness/supervisor.mjs stop', env);
  await new Promise((r) => (supChild.exitCode !== null ? r() : supChild.on('exit', r)));
  fs.rmSync(path.join(dir, '.studio/supervisor-stop'), { force: true });
  const late = run(dir, 'node harness/supervisor.mjs --no-hub --until 2001-01-01T00:00:00Z --foreground', env);
  const stLate = supStatus();
  report('the supervisor starts a fresh agent per task, one after another, and stops at its time', st.sessions >= 2 && st.tasksDone >= 2 && stLate.status === 'stopped' && /time is up/.test(stLate.stopReason) && !stLate.sessions, supOut.join('') + late.stdout + late.stderr + JSON.stringify([st.sessions, st.tasksDone, stLate]));
  report('npm run studio:status says what it did', /sessions started: \d+; tasks done: \d+/i.test(run(dir, 'node harness/supervisor.mjs status', env).stdout));
  // Lanes: two builders at once, each holding its own folder. The check starts from builder work that names a lane
  // only: builder tasks the first run left open (how many depends on the machine's speed: a slower Windows runner
  // left one) hold the whole game and kept both lanes waiting (2.64.0, Windows CI).
  for (const m of fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8').matchAll(/^- \[ \] \*\*(T-\d+)\*\*.*\(`builder`\)/gm)) run(dir, `node harness/task.mjs drop ${m[1]} --by selftest --why "the lanes check starts from lane work only"`, env);
  run(dir, 'node harness/mode.mjs set fast --by hatch', env);
  run(dir, 'node harness/task.mjs add "Floor one props" --role builder --lane docs/lane-a', env);
  run(dir, 'node harness/task.mjs add "Floor two props" --role builder --lane docs/lane-b', env);
  const wenv = { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' };
  const child = spawn(process.execPath, ['harness/supervisor.mjs', '--no-hub', '--lanes', 'auto', '--until', '10m', '--foreground'], { windowsHide: true, cwd: dir, env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...wenv }, stdio: 'ignore' });
  const t0 = Date.now();
  let lanes = [];
  while (Date.now() - t0 < 120000 * SLOW && lanes.length < 2) {
    spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},400)'], { windowsHide: true });
    // A lock is written through a temp file that is gone a moment later: a file that vanished between the listing and the
    // read is read as empty (2.82: this crashed the unit once in CI with ENOENT on a .tmp file).
    lanes = fs.readdirSync(path.join(dir, '.studio/locks')).map((f) => { try { return fs.readFileSync(path.join(dir, '.studio/locks', f), 'utf8'); } catch { return ''; } }).filter((x) => /path:docs\/lane-[ab]/.test(x));
  }
  report('with --lanes auto, each lane gets its own agent holding that folder', lanes.length === 2, lanes.join('\n'));
  // The run has a 10 minute end time (a short one could pass before a slow machine started the lanes): stop it by its stop file.
  run(dir, 'node harness/supervisor.mjs stop', env);
  await new Promise((r) => (child.exitCode !== null ? r() : child.on('exit', r)));
  for (const s of fs.readdirSync(path.join(dir, '.studio/agents')).filter((f) => f.endsWith('.json'))) run(dir, `node harness/agent.mjs stop ${s.replace(/\.json$/, '')}`, env);
  // Quota: a tool that ran out is skipped until its reset; its lanes go to the next tool.
  fs.writeFileSync(path.join(dir, 'q.mjs'), "import { markExhausted, pickTool, exhaustedUntil } from './harness/budget.mjs';\nmarkExhausted('claude', \"You've hit your usage limit. Try again at 6:12 AM.\");\nconsole.log(JSON.stringify({ until: exhaustedUntil('claude'), next: pickTool('claude') }));\n");
  const q = JSON.parse(run(dir, 'node q.mjs', env).stdout);
  report('a tool out of quota is skipped until its reset time, for the next tool in the order', /T\d{2}:12/.test(new Date(q.until).toTimeString().slice(0, 5).replace(/^(\d{2}):(\d{2})$/, 'T$1:$2')) && q.next === 'codex', JSON.stringify(q));
  run(dir, 'node harness/budget.mjs set codex --weekly 1000 --reset monday --target 100%', env);
  report('npm run budget shows tokens used against the week\'s target', /codex: [\d,]+ tokens in the last 5 h, [\d,]+ this week, cache reads counted at [\d.]+x \([\d,]+ read\) \(\d+% of 1,000; target \d+% by now/.test(run(dir, 'node harness/budget.mjs', env).stdout), run(dir, 'node harness/budget.mjs', env).stdout);
}

// Hiring into departments: role cards for the department roles, an agent hired into a division opens it.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_HEARTBEAT_SEC: '1' };
  report('the missing department roles have role cards', ['sound-designer', 'composer', 'artist', 'art-director'].every((r) => fs.existsSync(path.join(dir, `studio/roles/${r}.md`))));
  // Hiring: into a division, seated there whatever its name; paused hands the task back.
  const tid = JSON.parse(run(dir, 'node harness/task.mjs add "Footstep sounds for floor one" --role sound-designer', env).stdout).id;
  const henv = { ...env, STUDIO_SOUND_DESIGNER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' };
  const hire = run(dir, `node harness/agent.mjs hire --role sound-designer --agent zed-1 --division sound --task ${tid} --by hatch --note "keep it subtle" --detach`, henv);
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 * SLOW && !/zed-1/.test(run(dir, 'node harness/lock.mjs list', env).stdout)) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},300)'], { windowsHide: true });
  // 2.80: the seat in the War Room's room went with it; the division still opens (harness/divisions.mjs).
  fs.writeFileSync(path.join(dir, 'divjson.mjs'), "import { listDivisions } from './harness/divisions.mjs';\nconsole.log(JSON.stringify({ divisions: listDivisions() }));\n");
  const hud = JSON.parse(run(dir, 'node divjson.mjs', env).stdout || '{}');
  report('an agent hired into a division opens that division and gets the hiring note', hire.status === 0 && (hud.divisions || []).find((d) => d.id === 'sound')?.active === true && /Note from hatch[^\n]*:\n\| keep it subtle/.test(fs.readFileSync(path.join(dir, '.studio/kickoff/zed-1.md'), 'utf8')), hire.stdout + hire.stderr + JSON.stringify(hud.divisions));
  const pz = run(dir, 'node harness/agent.mjs pause zed-1 --note "wrong floor"', env);
  report('pausing an agent hands its task back with the note', pz.status === 0 && new RegExp(`## BACKLOG[\\s\\S]*${tid}`).test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), pz.stdout + pz.stderr);
  report('npm run agent -- logs shows an agent\'s output', run(dir, 'node harness/agent.mjs logs zed-1', env).status === 0);
  fs.writeFileSync(path.join(dir, 'studio/budget.json'), JSON.stringify({ producerMayHireUpTo: 0 }));
  const over = run(dir, 'node harness/agent.mjs hire --role builder --by prod-1 --detach', { ...env, STUDIO_BUILDER_CMD: 'node -e 0' });
  const asks = fs.existsSync(path.join(dir, 'studio/asks')) ? fs.readdirSync(path.join(dir, 'studio/asks')).map((f) => JSON.parse(fs.readFileSync(path.join(dir, 'studio/asks', f), 'utf8'))) : [];
  report('past its hiring limit the Producer asks the game dev instead of hiring', over.status === 2 && asks.some((a) => a.action?.type === 'hire' && /Hire builder-/.test(a.question)), over.stdout + over.stderr);
  const dh = run(dir, 'node harness/agent.mjs hire --role builder --by director-1 --detach', { ...env, STUDIO_BUILDER_CMD: 'node -e 0' });
  fs.mkdirSync(path.join(dir, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.studio/harness-frozen'), 'test');
  const fz = run(dir, 'node harness/agent.mjs hire --role builder --lane harness/ --by hatch --detach', { ...env, STUDIO_BUILDER_CMD: 'node -e 0' });
  fs.rmSync(path.join(dir, '.studio/harness-frozen'));
  report('the Director never hires, and a frozen clone never hires into the harness', dh.status !== 0 && /Director does not hire/.test(dh.stderr + dh.stdout) && fz.status !== 0 && /harness is frozen/.test(fz.stderr + fz.stdout), dh.stdout + dh.stderr + fz.stdout + fz.stderr);
}

// 2.24, from run #1 (Next Floor) and Gemini's Solar Outpost run: only real limit errors count as out of
// quota, dependencies and parked tasks, a stop's cooldown, builders never share files, names never
// repeat, a supervisor that stops after two identical failures, a browser contract a renderer can't
// skip, and a frozen harness that stays unedited.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_HEARTBEAT_SEC: '1', STUDIO_SUPERVISOR_SEC: '1' };
  const id = (cmd) => JSON.parse(run(dir, cmd, env).stdout).id;
  const quotaFile = path.join(dir, '.studio/tool-quota.json');
  // Quota: a normal session that mentions rate limits and quota doesn't mark the tool out.
  const tq = id('node harness/task.mjs add "Tidy the HUD labels" --role builder');
  run(dir, `node harness/agent.mjs start --attach --role builder --agent chat-1 --task ${tq}`, { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} chatty' });
  report('a normal session that mentions rate limits and quota leaves the tool usable (run #1 idled for an hour)', !fs.existsSync(quotaFile) || !JSON.parse(fs.readFileSync(quotaFile, 'utf8')).claude, fs.existsSync(quotaFile) ? fs.readFileSync(quotaFile, 'utf8') : '');
  fs.writeFileSync(path.join(dir, 'pt.mjs'), "import { providerTrouble as p } from './harness/agent.mjs';\nconst c = [[p('{\"type\":\"result\",\"is_error\":true,\"result\":\"Claude AI usage limit reached|1792600000\"}', 0)?.kind, 'quota'], [p('Error: 429 Too Many Requests', 1)?.kind, 'quota'], [p('read docs about quota exceeded handling\\nexit', 1)?.kind, undefined], [p('{\"type\":\"result\",\"is_error\":false,\"result\":\"fixed the rate limit bug\"}', 0)?.kind, undefined], [p('Invalid API key · Please run /login', 1)?.kind, 'auth']];\nconsole.log(c.every(([a, b]) => a === b), JSON.stringify(c));\n");
  report('only a real limit or auth error counts, read from the end of a failed session or an error result', /^true/.test(run(dir, 'node pt.mjs', env).stdout), run(dir, 'node pt.mjs', env).stdout);
  const tq2 = id('node harness/task.mjs add "Tidy the menu" --role builder');
  run(dir, `node harness/agent.mjs start --attach --role builder --agent q-1 --task ${tq2}`, { ...env, STUDIO_QUOTA_SKIP: 'off', STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} quota' });
  report('STUDIO_QUOTA_SKIP=off never skips a tool for quota (usage is watched outside the harness)', !fs.existsSync(quotaFile) || !JSON.parse(fs.readFileSync(quotaFile, 'utf8')).claude);
  // Dependencies and parking.
  const a = id('node harness/task.mjs add "Merge round 15" --role builder');
  const b = id(`node harness/task.mjs add "Playtest the merged build" --role builder --after ${a}`);
  run(dir, `node harness/task.mjs pause ${tq2} --force --note x`, env);
  const sb = run(dir, `node harness/task.mjs start ${b} --agent qa-x`, env);
  report('a task added --after another waits until that one is done', sb.status !== 0 && new RegExp(`waits for ${a}`).test(sb.stderr), sb.stdout + sb.stderr);
  run(dir, `node harness/task.mjs park ${a} --by director-1 --why "after the Bible change"`, env);
  const nx = run(dir, 'node harness/task.mjs next --role builder', env).stdout;
  report('a parked task is never picked, and what waits on it waits too', !new RegExp(`"${a}"|"${b}"`).test(nx), nx);
  run(dir, `node harness/task.mjs unpark ${a} --by prod-1`, env);
  run(dir, `node harness/task.mjs done ${a} --agent prod-1 --force --reason "selftest forced" --accepted-by selftest`, env);
  report('once the task it waits for is done, the waiting task can start', run(dir, `node harness/task.mjs start ${b} --agent qa-x`, env).status === 0);
  // A stopped agent's task doesn't restart for a while.
  const c = id('node harness/task.mjs add "Floor two lighting" --role builder');
  run(dir, `node harness/agent.mjs start --role builder --agent stop-1 --task ${c} --detach`, { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' });
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 * SLOW && !/stop-1/.test(run(dir, 'node harness/lock.mjs list', env).stdout)) pause(300);
  const st = run(dir, 'node harness/agent.mjs stop stop-1 --by jed', env);
  // Wait for the launcher to hand the task back (slower on Windows), then try to restart it.
  const t2 = Date.now();
  while (Date.now() - t2 < 15000 * SLOW && /stop-1/.test(run(dir, 'node harness/lock.mjs list', env).stdout)) pause(400);
  const again = run(dir, `node harness/task.mjs start ${c} --agent other-1`, env);
  report('after agent stop, its task can\'t restart straight away (run #1: it restarted within seconds)', st.status === 0 && /won't restart before/.test(st.stdout) && again.status !== 0 && /can restart after/.test(again.stderr), st.stdout + again.stdout + again.stderr);
  run(dir, `node harness/task.mjs done ${c} --agent prod-1 --force --reason "selftest forced" --accepted-by selftest`, env);
  run(dir, `node harness/task.mjs done ${b} --agent qa-x --force --reason "selftest forced" --accepted-by selftest`, env);
  // Builders never share files: without lanes one builder holds the whole game; with lanes, one per lane.
  run(dir, 'node harness/mode.mjs set fast --by hatch', env);
  run(dir, 'node harness/mode.mjs autostart on --by hatch', env); // the supervisor starts on its own only with auto-start on
  for (const t of ['Fix the elevator doors', 'Fix the gun direction']) run(dir, `node harness/task.mjs add "${t}" --role builder`, env);
  const wenv = { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' };
  const live = () => JSON.parse(run(dir, 'node -e "import(\'./harness/agent.mjs\').then(m=>console.log(JSON.stringify(m.sessions().filter(s=>s.running).map(s=>s.agent))))"', env).stdout || '[]');
  // Waited for, not timed: the long --until is a safety limit. Once one agent is live the supervisor is watched for a fixed
  // window, and never more than one may be live at any look (its start time under load decides nothing).
  const sup1 = spawn(process.execPath, ['harness/supervisor.mjs', '--no-hub', '--until', secs(300), '--foreground'], { windowsHide: true, cwd: dir, env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...wenv }, stdio: 'ignore' });
  const sup1Exit = new Promise((r) => sup1.on('exit', r));
  const tUp = Date.now();
  let one = [];
  while (Date.now() - tUp < 90000 * SLOW && !one.length) { pause(400); one = live(); }
  let most = one.length;
  const tWatch = Date.now();
  while (Date.now() - tWatch < 6000 * SLOW) { pause(400); most = Math.max(most, live().length); }
  run(dir, 'node harness/supervisor.mjs stop', env);
  if (!(await Promise.race([sup1Exit.then(() => true), new Promise((r) => setTimeout(() => r(false), 30000 * SLOW))]))) sup1.kill('SIGKILL');
  one = live();
  report('two builders without lanes never run at once, even in a fast pace (run #1: they edited the same files)', most === 1 && one.length === 1, `most=${most} ${JSON.stringify(one)}`);
  for (const s of one) run(dir, `node harness/agent.mjs stop ${s}`, env);
  // Wait for the launcher to hand the stopped agent's task back.
  const t1 = Date.now();
  let q0 = JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout);
  while (Date.now() - t1 < 10000 * SLOW && (live().length || q0.backlog.filter((t) => /^Fix the/.test(t.title)).length < 2)) {
    pause(400);
    q0 = JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout);
  }
  const [l1, l2] = q0.backlog.filter((t) => /^Fix the/.test(t.title)).map((t) => t.id);
  run(dir, `node harness/task.mjs done ${tq2} --agent prod-1 --force --reason "selftest forced" --accepted-by selftest`, env);
  run(dir, `node harness/task.mjs lane ${l1} docs/lane-c --by prod-1`, env);
  run(dir, `node harness/task.mjs lane ${l2} docs/lane-d --by prod-1`, env);
  // Other waiting builder tasks have no lane, so one of them would take the whole game: park them.
  for (const t of JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout).backlog.filter((x) => x.role === 'builder' && ![l1, l2].includes(x.id))) run(dir, `node harness/task.mjs park ${t.id} --by prod-1 --why "not this round"`, env);
  fs.writeFileSync(path.join(dir, 'studio/task-holds.json'), JSON.stringify({ tasks: Object.fromEntries(Object.entries(JSON.parse(fs.readFileSync(path.join(dir, 'studio/task-holds.json'), 'utf8')).tasks).map(([k, v]) => [k, { ...v, cooldownUntil: undefined }])) }));
  // Waited for, not timed: the long --until is a safety limit; the supervisor is stopped once two agents are live together.
  const sup2 = spawn(process.execPath, ['harness/supervisor.mjs', '--no-hub', '--until', secs(300), '--foreground'], { windowsHide: true, cwd: dir, env: { ...CLEAN_ENV, STUDIO_CARTRIDGE: '', AGENT_EVENTS_FILE: '', ...wenv }, stdio: 'ignore' });
  const sup2Exit = new Promise((r) => sup2.on('exit', r));
  const t3 = Date.now();
  let together = [];
  while (Date.now() - t3 < 90000 * SLOW && together.length < 2) { pause(400); together = live(); }
  run(dir, 'node harness/supervisor.mjs stop', env);
  if (!(await Promise.race([sup2Exit.then(() => true), new Promise((r) => setTimeout(() => r(false), 30000 * SLOW))]))) sup2.kill('SIGKILL');
  const two = live();
  report('task lane gives each builder its own folder, and then they run side by side', together.length === 2 && two.length === 2, `l1=${l1} l2=${l2} q0=${JSON.stringify(q0.backlog.map((t) => t.id))} inprog=${JSON.stringify(q0.inProgress.map((t) => t.id))} ` + JSON.stringify(two) + JSON.stringify(JSON.parse(fs.readFileSync(path.join(dir, '.studio/supervisor.json'), 'utf8')).last) + run(dir, 'node harness/task.mjs holds', env).stdout + JSON.stringify(JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout).backlog.map((t) => t.id + t.role)));
  const names = fs.readdirSync(path.join(dir, '.studio/agents')).filter((f) => f.endsWith('.json')).map((f) => f.replace(/\.json$/, ''));
  report('agent names never repeat across supervisor restarts', names.length === new Set(names).size && names.filter((n) => /^builder-s\d+$/.test(n)).length >= 3, names.join(', '));
  for (const s of two) run(dir, `node harness/agent.mjs stop ${s}`, env);
  pause(1500);
  // Two sessions ending the same bad way: stop starting, and ask once.
  for (const t of ['Polish one', 'Polish two', 'Polish three', 'Polish four']) run(dir, `node harness/task.mjs add "${t}" --role rnd`, env);
  run(dir, `node harness/supervisor.mjs --no-hub --until ${secs(8)} --foreground`, { ...env, STUDIO_RND_CMD: 'node -e "process.exit(127)"' });
  const sup = JSON.parse(fs.readFileSync(path.join(dir, '.studio/supervisor.json'), 'utf8'));
  const rndRuns = fs.readdirSync(path.join(dir, '.studio/agents')).filter((f) => /^rnd-s\d+\.json$/.test(f)).length;
  report('after two sessions in a row end with exit 127, the supervisor stops starting and says why (run #1 looped)', sup.halted?.code === 127 && /wasn't found/.test(sup.halted.why) && rndRuns === 2, JSON.stringify(sup.halted) + ` runs=${rndRuns}`);
  // Install: the login job gets this terminal's PATH and HOME, and the node on the PATH.
  fs.writeFileSync(path.join(dir, 'plist.mjs'), "import { launchdPlist } from './harness/supervisor.mjs';\nconsole.log(launchdPlist({ label: 'com.studio.x', node: '/usr/local/bin/node', args: ['s.mjs', '--foreground'], env: { PATH: '/Users/j/.local/bin:/usr/bin', HOME: '/Users/j' } }));\n");
  const pl = run(dir, 'node plist.mjs', env).stdout;
  report('the macOS login job carries PATH and HOME, so claude in ~/.local/bin is found', /<key>PATH<\/key><string>\/Users\/j\/\.local\/bin:\/usr\/bin<\/string>/.test(pl) && /<key>HOME<\/key><string>\/Users\/j<\/string>/.test(pl) && /<string>\/usr\/local\/bin\/node<\/string>/.test(pl), pl.slice(0, 600));
  // Chromium on Windows: Chrome and Edge are tried after Playwright's own.
  fs.writeFileSync(path.join(dir, 'chr.mjs'), "import { chromiumCandidates } from './qa/chromium.mjs';\nconsole.log(chromiumCandidates({}, 'win32').map((c) => c.label).join(' | '));\n");
  report('on Windows the browser checks also try Chrome and Edge', /Playwright's Chromium.*Chrome \(channel\).*Edge \(channel\)/.test(run(dir, 'node chr.mjs', env).stdout), run(dir, 'node chr.mjs', env).stdout);
  // Reviews without router keys go to an agent CLI from another family.
  fs.writeFileSync(path.join(dir, 'rv.mjs'), "import { reviewerTools } from './harness/review.mjs';\nconsole.log(reviewerTools('claude-opus-5-5', {}).map((t) => t.tool).join(','), reviewerTools('gpt-6', { STUDIO_REVIEWER_TOOL: 'codex' }).map((t) => t.tool).join(','));\n");
  report('with no router keys, a review goes to another family\'s agent CLI, never the builder\'s', run(dir, 'node rv.mjs', env).stdout.trim() === 'codex,agy agy,claude', run(dir, 'node rv.mjs', env).stdout);
  // A renderer folder without a browser contract fails the browser check instead of skipping.
  fs.mkdirSync(path.join(dir, 'cartridges/tin-moon'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'cartridges/example-sim/index.mjs'), path.join(dir, 'cartridges/tin-moon/index.mjs'));
  fs.writeFileSync(path.join(dir, 'cartridges/tin-moon/qa.mjs'), 'export const scenarios = {};\n');
  fs.mkdirSync(path.join(dir, 'game/tin-moon'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'game/tin-moon/index.html'), '<canvas></canvas>\n');
  const bp = run(dir, 'node qa/browser-play.mjs --cartridge tin-moon --no-shots', env);
  report('a game with a renderer but no browser contract fails the browser check (run #1 printed PASS)', bp.status !== 0 && /BROWSER-CONTRACT-MISSING/.test(bp.stdout + bp.stderr), bp.stdout + bp.stderr);
  // Docs: "npm run asset." at the end of a sentence; reviews: a Director drift review in the wrong folder.
  fs.appendFileSync(path.join(dir, 'studio/PLAN.md'), '\nRecorded the pack with npm run asset.\n');
  report('the docs check reads "npm run asset." as the asset script', run(dir, 'node scripts/check-docs.mjs', env).status === 0, run(dir, 'node scripts/check-docs.mjs', env).stdout);
  fs.writeFileSync(path.join(dir, 'studio/reviews/director-drift-2026-10-21.md'), '# Director drift review\n\nVerdict: drifting.\n');
  const rg = run(dir, 'node scripts/check-reviewer.mjs', env);
  report('a Director drift review in studio/reviews/ is pointed to studio/bible/reviews/, not failed', rg.status === 0 && /Move it to studio\/bible\/reviews/.test(rg.stdout), rg.stdout + rg.stderr);
  // A frozen clone whose harness files were edited fails preflight (Gemini loosened two self-tests).
  fs.writeFileSync(path.join(dir, 'frz.mjs'), "import fs from 'node:fs';\nimport { harnessSums } from './scripts/preflight.mjs';\nfs.writeFileSync('.studio/harness-frozen', 'test');\nfs.writeFileSync('.studio/harness-frozen.json', JSON.stringify(harnessSums()));\n");
  run(dir, 'node frz.mjs', env);
  fs.appendFileSync(path.join(dir, 'qa/selftest.mjs'), '\n// loosened\n');
  const pf = run(dir, 'node scripts/preflight.mjs --quick', env);
  report('preflight fails when a frozen harness file was edited, and names it', /harness files unedited since the freeze/i.test(pf.stdout) && /qa\/selftest\.mjs/.test(pf.stdout), pf.stdout.split('\n').filter((l) => /unedited|selftest/i.test(l)).join('\n'));
  fs.rmSync(path.join(dir, '.studio/harness-frozen'));
  fs.rmSync(path.join(dir, '.studio/harness-frozen.json'));
}

// 2.25: every game has its own ID (made without anyone asking) on goldens, results, builds and events;
// a recording from another game fails; a copy records its parent; version tags; the Prototype sprint pace.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const ng = run(dir, 'node scripts/new-game.mjs tin-moon', env);
  const meta = fs.existsSync(path.join(dir, 'cartridges/tin-moon/cartridge.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'cartridges/tin-moon/cartridge.json'), 'utf8')) : {};
  const g1 = JSON.parse(fs.readFileSync(path.join(dir, 'qa/golden/tin-moon-start-to-win.json'), 'utf8'));
  report('a new game gets its own ID, and its goldens carry it', ng.status === 0 && /^gid_[a-z0-9]{26}$/.test(meta.id || '') && g1.gameId === meta.id && run(dir, 'node qa/check-golden.mjs', env).status === 0, ng.stdout + ng.stderr + JSON.stringify(meta));
  run(dir, 'node harness/event.mjs --type agent.info --agent builder-1 --msg "hello"', env);
  const lastEv = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).pop();
  report('events carry the game ID', lastEv.gameId === meta.id, JSON.stringify(lastEv));
  fs.writeFileSync(path.join(dir, 'qa/golden/tin-moon-seed-1.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'qa/golden/tin-moon-seed-1.json'), 'utf8')), gameId: 'gid_aaaaaaaaaaaaaaaaaaaaaaaaaa' }, null, 2));
  const other = run(dir, 'node qa/check-golden.mjs', env);
  report('a golden recorded for another game fails, even when its hashes match', other.status !== 0 && /results from another game/.test(other.stderr), other.stdout + other.stderr);
  run(dir, 'node qa/check-golden.mjs --update', env);
  report('npm run golden -- --update stamps this game\'s ID on its goldens', JSON.parse(fs.readFileSync(path.join(dir, 'qa/golden/tin-moon-seed-1.json'), 'utf8')).gameId === meta.id);
  // A game made before 2.25: preflight gives it an ID.
  fs.rmSync(path.join(dir, 'cartridges/tin-moon/cartridge.json'));
  const pf = run(dir, 'node scripts/preflight.mjs --quick', env);
  const meta2 = JSON.parse(fs.readFileSync(path.join(dir, 'cartridges/tin-moon/cartridge.json'), 'utf8'));
  report('a game made before 2.25 gets an ID at preflight, without anyone asking', /^gid_/.test(meta2.id) && meta2.id !== meta.id && /Game ID gid_/.test(pf.stdout), pf.stdout.split('\n').filter((l) => /Game ID/.test(l)).join('\n'));
  // A game started from a setup that carries a game template is a new game, with its parent recorded.
  const setup = path.join(tmpRoot, `setup225-${n}`);
  fs.mkdirSync(path.join(setup, 'cartridges/tin-moon'), { recursive: true });
  fs.copyFileSync(path.join(dir, 'cartridges/tin-moon/index.mjs'), path.join(setup, 'cartridges/tin-moon/index.mjs'));
  fs.copyFileSync(path.join(dir, 'cartridges/tin-moon/cartridge.json'), path.join(setup, 'cartridges/tin-moon/cartridge.json'));
  const into = path.join(tmpRoot, `into225-${n}`);
  fs.mkdirSync(into, { recursive: true });
  run(dir, `node scripts/studio-setup.mjs apply "${setup}" --into "${into}"`, env);
  const child = JSON.parse(fs.readFileSync(path.join(into, 'cartridges/tin-moon/cartridge.json'), 'utf8'));
  report('a game copied from a setup gets a new ID and records the original as its parent', /^gid_/.test(child.id) && child.id !== meta2.id && child.parent === meta2.id, JSON.stringify(child));
  // Version tags.
  const tr = JSON.parse(run(dir, 'node harness/task.mjs add "Port the scorer to Godot" --role builder --track engine:godot', env).stdout);
  const added = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.type === 'task.added' && e.task === tr.id).pop();
  run(dir, 'node harness/notes.mjs add --kind bad --track engine:godot "the Godot import is slow"', env);
  report('tasks and notes carry a version tag (web or engine:<name>)', added?.meta?.track === 'engine:godot' && /· engine:godot\] the Godot import is slow/.test(fs.readFileSync(path.join(dir, 'studio/harness-notes/NOTES.md'), 'utf8')), JSON.stringify(added?.meta));
  // The Prototype sprint pace.
  run(dir, 'node harness/mode.mjs set prototype --by hatch', env);
  report('the Prototype sprint pace: several builders in lanes, the watcher starts them, the Director at phase end', /Prototype sprint/.test(run(dir, 'node harness/mode.mjs', env).stdout) && /19\. In the Prototype sprint pace/.test(fs.readFileSync(path.join(dir, '.claude/skills/producer-playbook/SKILL.md'), 'utf8')) && /producer-playbook/.test(run(dir, 'node harness/kickoff.mjs --role producer --agent prod-1 --model m', env).stdout));
}

// 2.26: from test #2 (Next Floor on 2.24 and 2.25) and the token work: another tool's limit is that tool's,
// long resets are read right, stale marks are cleared; a session that ends holding a task hands it back,
// and one that keeps coming back is parked; one launcher; never two sessions on a task; owed reviews;
// relayed chat verdicts; a map and a pitfall list every agent reads; real token counts; short hand-backs.
if (inShard()) {
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const env = { STUDIO_PRODUCER_NAME: 'prod-1', STUDIO_HEARTBEAT_SEC: '1', STUDIO_SUPERVISOR_SEC: '1' };
  const id = (cmd) => JSON.parse(run(dir, cmd, env).stdout).id;
  const quotaFile = path.join(dir, '.studio/tool-quota.json');
  const quota = () => (fs.existsSync(quotaFile) ? JSON.parse(fs.readFileSync(quotaFile, 'utf8')) : {});
  const node = (name, code) => {
    fs.writeFileSync(path.join(dir, name), code);
    return run(dir, `node ${name}`, env);
  };
  // Another tool's limit, printed inside this session, marks that tool, with its real reset.
  const t1 = id('node harness/task.mjs add "Check the lobby" --role builder');
  run(dir, `node harness/agent.mjs start --attach --role builder --agent ag-1 --task ${t1}`, { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} agyquota' });
  const q1 = quota();
  report('agy\'s 429 inside another tool\'s session marks agy, not the session\'s tool (test #2: claude was marked out)', q1.agy && !q1.claude && !q1.custom && Date.parse(q1.agy.until) - Date.now() > 70 * 3600000, JSON.stringify(q1));
  const pr = node('pr.mjs', "import { parseReset } from './harness/budget.mjs';\nconst n = Date.parse('2026-10-21T10:00:00Z');\nconst h = (t) => { const r = parseReset(t, n); return r ? (r - n) / 3600000 : null; };\nconsole.log(JSON.stringify([h('Resets in 80h54m54s.'), h('resets in 3 days'), h('try again in 45 minutes'), h('usage limit reached')]));\n");
  report('"Resets in 80h54m" reads as about 81 hours, "3 days" as 72, and no reset as unknown', pr.stdout.trim() === JSON.stringify([80 + 54 / 60 + 54 / 3600, 72, 0.75, null]), pr.stdout);
  const bud = run(dir, 'node harness/budget.mjs', env).stdout;
  report('npm run budget quotes the provider\'s own line and how to check it', /The provider said: ".*Resets in 80h54m/.test(bud) && /npm run budget -- probe agy/.test(bud), bud);
  // A mark from an older harness, or quoting another tool's error, is cleared at preflight.
  fs.writeFileSync(quotaFile, JSON.stringify({ claude: { until: new Date(Date.now() + 3600000).toISOString(), why: 'AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429)"}' } }));
  const pf0 = run(dir, 'node scripts/preflight.mjs --quick', env);
  report('preflight clears a quota mark an older harness wrote, and says so', !quota().claude && /Cleared a stale quota mark for claude/.test(pf0.stdout), pf0.stdout.split('\n').filter((l) => /quota/i.test(l)).join('\n'));
  // A session that ends without task done or a hand-back gives the task back at once, with a note.
  const t2 = id('node harness/task.mjs add "Wire the bellhop sweep" --role builder');
  // STUDIO_BREAKER=off and STUDIO_NO_WORK_EXITS=0: this proves the older 3-in-2-h rule still holds as the fallback (2.30c's
  // breaker trips at 2, 2.67.2's no-work park at 2; their own checks are below and in qa/selftest-2672a.mjs).
  run(dir, `node harness/agent.mjs start --attach --role builder --agent quit-1 --task ${t2}`, { ...env, STUDIO_BREAKER: 'off', STUDIO_NO_WORK_EXITS: '0', STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} quit' });
  const ql = JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout);
  const hf = path.join(dir, `studio/handoffs/${t2}.md`);
  report('a session that ends without task done hands its task back at once, with what it left (test #2: claims sat for an hour)', ql.backlog.some((t) => t.id === t2) && !/quit-1/.test(run(dir, 'node harness/lock.mjs list', env).stdout) && fs.existsSync(hf) && /ended without task done/.test(fs.readFileSync(hf, 'utf8')), JSON.stringify(ql.inProgress) + (fs.existsSync(hf) ? fs.readFileSync(hf, 'utf8') : 'no handoff'));
  for (const k of [2, 3]) run(dir, `node harness/agent.mjs start --attach --role builder --agent quit-${k} --task ${t2}`, { ...env, STUDIO_BREAKER: 'off', STUDIO_NO_WORK_EXITS: '0', STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} quit' });
  const holds = run(dir, 'node harness/task.mjs holds', env).stdout;
  report('a task handed back three times in two hours is parked, with its last note, and the Producer is told (test #2: T-110 went to 12 sessions)', new RegExp(`${t2}[^\\n]*parked[^\\n]*launcher[^\\n]*handed back 3 times`).test(holds) && /keeps coming back/.test(fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8')), holds);
  // Anyone may hand back a task whose holder's session has ended.
  const t3 = id('node harness/task.mjs add "Floor three ceiling" --role builder');
  run(dir, `node harness/task.mjs start ${t3} --agent ghost-1`, env);
  fs.mkdirSync(path.join(dir, '.studio/agents'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.studio/agents/ghost-1.json'), JSON.stringify({ agent: 'ghost-1', role: 'builder', status: 'ended', pid: 1 }));
  const hp = run(dir, `node harness/task.mjs pause ${t3} --agent prod-1 --note "ghost-1 is gone"`, env);
  report('the Producer can hand back a task whose agent has ended, without waiting for the claim to expire', hp.status === 0, hp.stdout + hp.stderr);
  // Never two sessions on one task.
  run(dir, `node harness/lock.mjs claim task:${t3} --owner someone-1`, env);
  const twice = run(dir, `node harness/agent.mjs start --attach --role builder --agent dup-1 --task ${t3}`, { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} ok' });
  report('an agent is never started on a task someone else holds (test #2: two sessions on T-160)', twice.status !== 0 && /someone-1 holds/.test(twice.stderr), twice.stdout + twice.stderr);
  run(dir, `node harness/lock.mjs release task:${t3} --owner someone-1`, env);
  // Stop all saves each running agent's uncommitted work as a patch before it hands the task back.
  const t4 = id('node harness/task.mjs add "Stop me mid-work" --role builder');
  run(dir, `node harness/agent.mjs start --role builder --agent mid-1 --task ${t4} --detach`, { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' });
  const tm = Date.now();
  while (Date.now() - tm < 8000 * SLOW && !fs.existsSync(path.join(dir, 'docs/fake/mid-1.md'))) pause(300);
  pause(500);
  run(dir, 'node harness/task.mjs stop --by jed --reason "harness update"', env);
  const wipF = path.join(dir, `.studio/wip/${t4}-mid-1.patch`);
  const tw = Date.now();
  while (Date.now() - tw < 8000 * SLOW && !fs.existsSync(wipF)) pause(300);
  report('Stop all saves a running agent\'s uncommitted work as a patch, then hands its task back', fs.existsSync(wipF) && /docs\/fake\/mid-1\.md/.test(fs.readFileSync(wipF, 'utf8')) && /saved to \.studio\/wip\//.test(fs.readFileSync(path.join(dir, `studio/handoffs/${t4}.md`), 'utf8')), fs.existsSync(path.join(dir, `studio/handoffs/${t4}.md`)) ? fs.readFileSync(path.join(dir, `studio/handoffs/${t4}.md`), 'utf8') : 'no handoff');
  run(dir, 'node harness/task.mjs resume --by jed', env);
  run(dir, `node harness/task.mjs done ${t4} --agent prod-1 --force --reason "selftest forced" --accepted-by selftest`, env);
  // One launcher: the watcher's auto-start does nothing while a supervisor runs, and uses lanes when none does.
  run(dir, 'node harness/mode.mjs set fast --by hatch', env);
  // 2.58.0: the watcher starts agents only with auto-start on (off by default).
  run(dir, 'node harness/mode.mjs autostart on --by hatch', env);
  for (const t of JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout).backlog.filter((x) => x.role === 'builder')) run(dir, `node harness/task.mjs park ${t.id} --by prod-1 --why "not this round"`, env);
  for (const t of ['Lobby doors', 'Lobby lights']) run(dir, `node harness/task.mjs add "${t}" --role builder --lane docs/lobby`, env);
  const sleeper = spawn(process.execPath, ['-e', 'setTimeout(()=>{},60000)'], { windowsHide: true, stdio: 'ignore' });
  fs.writeFileSync(path.join(dir, '.studio/supervisor.json'), JSON.stringify({ status: 'running', pid: sleeper.pid }));
  const wenv = { ...env, STUDIO_BUILDER_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} {task} wait' };
  const f1 = run(dir, 'node harness/agent.mjs fill', wenv);
  sleeper.kill();
  fs.rmSync(path.join(dir, '.studio/supervisor.json'));
  report('while the supervisor runs, the watcher starts nothing (test #2: two launchers, four collisions)', /supervisor \(pid \d+\) starts agents/.test(f1.stdout), f1.stdout + f1.stderr);
  const f2 = run(dir, 'node harness/agent.mjs fill', wenv);
  // Poll, not fixed waits: a detached agent can take several seconds to show as running on a slow
  // Windows runner (CI, 2.30c: a 2.5 s + 1.5 s wait saw no session at all).
  const liveList = () => JSON.parse(run(dir, 'node -e "import(\'./harness/agent.mjs\').then(m=>console.log(JSON.stringify(m.sessions().filter(s=>s.running).map(s=>s.agent))))"', env).stdout || '[]');
  let liveNow = [];
  const tf = Date.now();
  while (Date.now() - tf < 10000 && !(liveNow = liveList()).length) pause(300);
  run(dir, 'node harness/agent.mjs fill', wenv);
  // The second fill must not add a builder to the same lane: watch for one for a few seconds.
  const tg = Date.now();
  while (Date.now() - tg < 3000 * SLOW && (liveNow = liveList()).length <= 1) pause(300);
  report('without a supervisor, the watcher uses its picker: one builder per lane, named from the name list', liveNow.length === 1 && /^builder-auto-\d+$/.test(liveNow[0]) && /docs\/lobby/.test(f2.stdout), f2.stdout + JSON.stringify(liveNow));
  for (const s of liveNow) run(dir, `node harness/agent.mjs stop ${s}`, env);
  // A halt names the program, not "custom".
  for (const t of ['Probe one', 'Probe two', 'Probe three']) run(dir, `node harness/task.mjs add "${t}" --role rnd`, env);
  run(dir, `node harness/supervisor.mjs --no-hub --until ${secs(8)} --foreground`, { ...env, ...pinnedMachine(), STUDIO_RND_CMD: 'no-such-agent-tool {agent}' });
  const halted = JSON.parse(fs.readFileSync(path.join(dir, '.studio/supervisor.json'), 'utf8')).halted;
  report('when the supervisor halts, it names the program that wasn\'t found', /no-such-agent-tool wasn't found/.test(halted?.why || ''), JSON.stringify(halted));
  // Token counts from the tool's own final report; cache reads kept apart.
  const tk = node('tk.mjs', "import { tokensFrom } from './harness/agent.mjs';\nconst c = tokensFrom(['{\"type\":\"assistant\",\"message\":{\"usage\":{\"input_tokens\":9}}}', '{\"type\":\"result\",\"usage\":{\"input_tokens\":10,\"cache_creation_input_tokens\":200,\"cache_read_input_tokens\":5000,\"output_tokens\":30},\"total_cost_usd\":0.12}'].join('\\n'));\nconst x = tokensFrom(['{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":1000,\"cached_input_tokens\":800,\"output_tokens\":50}}', '{\"type\":\"turn.completed\",\"usage\":{\"input_tokens\":500,\"cached_input_tokens\":100,\"output_tokens\":20}}'].join('\\n'));\nconst p = tokensFrom('{\"usage\":{\"prompt_tokens\":40,\"completion_tokens\":4}}');\nconsole.log(JSON.stringify([c, x, p]));\n");
  const [tc, tx, tp] = JSON.parse(tk.stdout || '[{},{},{}]');
  report('tokens come from the tool\'s own final report, with cache reads kept apart (Claude, Codex, a plain report)', tc.tokensIn === 210 && tc.cacheRead === 5000 && tc.tokensOut === 30 && tc.costUsd === 0.12 && tx.tokensIn === 600 && tx.cacheRead === 900 && tx.tokensOut === 70 && tp.tokensIn === 40 && tp.tokensOut === 4, tk.stdout + tk.stderr);
  // A Claude session's log reads as a conversation.
  fs.writeFileSync(path.join(dir, '.studio/agents/talk-1.log'), ['{"type":"system","subtype":"init","session_id":"s1","model":"m"}', '{"type":"assistant","message":{"content":[{"type":"text","text":"Reading the map first."},{"type":"tool_use","name":"Bash","input":{"command":"npm run map"}}]}}', '{"type":"result","subtype":"success","result":"Done.","usage":{"input_tokens":5,"output_tokens":7,"cache_read_input_tokens":90}}'].join('\n'));
  const lg = run(dir, 'node harness/agent.mjs logs talk-1', env).stdout;
  report('agent logs show a Claude session as what it said and ran, not raw JSON', /talk-1: Reading the map first\./.test(lg) && /→ Bash "npm run map"/.test(lg) && /cache read 90/.test(lg), lg);
  // The map, and the pitfalls every agent reads.
  const mp = run(dir, 'node harness/map.mjs', env);
  const mapMd = fs.existsSync(path.join(dir, '.studio/MAP.md')) ? fs.readFileSync(path.join(dir, '.studio/MAP.md'), 'utf8') : '';
  report('npm run map writes a one-page map of the code: what each file is and what it exports', mp.status === 0 && /`harness\/task\.mjs` \(\d+ lines, \*\*big\*\*\)/.test(mapMd) && /Exports: [^\n]*parseNextQueue/.test(mapMd) && run(dir, 'node harness/map.mjs --check', env).status === 0, mp.stdout + mapMd.slice(0, 400));
  run(dir, 'node harness/pitfalls.mjs "never put the hotel ceiling texture on office floors" --by jed', env);
  run(dir, 'node harness/pitfalls.mjs "Never put the hotel ceiling texture on office floors!" --by jed', env);
  run(dir, 'node harness/notes.mjs add --kind bad "don\'t run the look check on dist without a per-tick timeout"', env);
  run(dir, 'node harness/notes.mjs add --kind bad "the import was slow today"', env);
  const pits = run(dir, 'node harness/pitfalls.mjs', env).stdout;
  const ko = node('ko.mjs', "import { pitfallsForPrompt } from './harness/pitfalls.mjs';\nconsole.log(pitfallsForPrompt());\n").stdout;
  report('pitfalls: one line per rule, no repeats, a "didn\'t work" note that reads as a rule is added, and every agent\'s prompt carries them', (pits.match(/hotel ceiling/g) || []).length === 1 && /per-tick timeout/.test(pits) && !/import was slow/.test(pits) && /Pitfalls seen in this game[^\n]*:\n\| - never put the hotel/.test(ko), pits + ko);
  run(dir, 'node harness/pitfalls.mjs remove 1 --by jed', env);
  report('a pitfall that no longer holds can be removed', !/hotel ceiling/.test(run(dir, 'node harness/pitfalls.mjs', env).stdout));
  // Hand-back notes are kept short.
  const t5 = id('node harness/task.mjs add "Long notes" --role builder');
  run(dir, `node harness/task.mjs start ${t5} --agent long-1`, env);
  // Through the module, not the command line: a newline in an argument doesn't survive cmd.exe on Windows.
  node('ln.mjs', `import { pauseTask } from './harness/task.mjs';\npauseTask('${t5}', 'long-1', Array.from({ length: 40 }, (_, i) => \`line \${i}\`).join('\\n'));\n`);
  const longNote = fs.readFileSync(path.join(dir, `studio/handoffs/${t5}.md`), 'utf8');
  report('a hand-back note is cut to 20 lines, with a reminder of the short shape', /line 19/.test(longNote) && !/line 20\b/.test(longNote) && /Cut to 20 lines/.test(longNote), longNote.slice(-300));
  // A verdict an owner gave in chat can be relayed, with their words and where they said them.
  const vr0 = run(dir, 'node harness/verdict.mjs yes --by jed', { ...env, STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'art-1' });
  const vr1 = run(dir, 'node harness/verdict.mjs yes --by jed --quote "love the burgers and the changes" --source "Discord #next-floor 18:30" --relayed-by art-1', { ...env, STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'art-1' });
  report('from an agent, a fun verdict needs the person\'s own words and where they said them (a relay), never just their name', vr0.status !== 0 && /needs jed's own words/.test(vr0.stderr) && /no saved build/i.test(vr1.stderr + vr1.stdout), vr0.stderr + vr1.stdout + vr1.stderr);
  // A review nobody could do is owed, with when to try again.
  const ow = node('ow.mjs', "import { oweReview, readOwed, dueOwed } from './harness/review.mjs';\nawait oweReview('T-990', 'codex: exit 1 (You\\'ve hit your usage limit)', 'claude-opus-5-5');\nconsole.log(readOwed().length, dueOwed(Date.now() + 2 * 3600000).map((o) => o.task).join(','));\n");
  report('a review no other-family reviewer could do is owed and comes due again on its own', ow.stdout.trim() === '1 T-990' && fs.existsSync(path.join(dir, 'studio/reviews/OWED.json')), ow.stdout + ow.stderr);
  // The watcher: a held task isn't "waiting for an agent".
  const t6 = id('node harness/task.mjs add "Waits for the lobby" --role builder');
  run(dir, `node harness/task.mjs start ${t6} --agent w-1`, env);
  run(dir, `node harness/task.mjs pause ${t6} --agent w-1 --note "blocked on the lobby"`, env);
  run(dir, `node harness/task.mjs block ${t6} --until ${t1} --by prod-1`, env);
  const wt = run(dir, 'node harness/watch.mjs --dry-run --wait 0', env).stdout;
  report('the watcher reports a held task as held, not as waiting for an agent (test #2: Watch tasks for nothing)', new RegExp(`${t6} is held`).test(wt) && !new RegExp(`${t6} was handed back`).test(wt), wt);
  // A partial verify never replaces the full one a done-check reads.
  run(dir, 'node scripts/run-gates.mjs --only docs', env);
  report('npm run verify -- --only keeps the last full verify apart (test #2: one agent\'s --only wiped another\'s)', fs.existsSync(path.join(dir, '.studio/gates-last.json')) && !fs.existsSync(path.join(dir, '.studio/gates-last-full.json')));
  // The docs check leaves the Producer's free-text log alone.
  fs.appendFileSync(path.join(dir, 'studio/producer/LOG.md'), '\nNext: npm run verify-everything-twice:\n');
  report('the docs check skips the Producer\'s log (test #2: a log line turned every verify red)', run(dir, 'node scripts/check-docs.mjs', env).status === 0, run(dir, 'node scripts/check-docs.mjs', env).stdout);
  // Preflight: game.json from STUDIO_CARTRIDGE, and new files in harness folders are named.
  fs.mkdirSync(path.join(dir, 'cartridges/tin-moon'), { recursive: true });
  for (const f of ['index.mjs', 'qa.mjs']) fs.copyFileSync(path.join(dir, `cartridges/example-sim/${f}`), path.join(dir, `cartridges/tin-moon/${f}`));
  fs.rmSync(path.join(dir, 'studio/game.json'), { force: true });
  node('frz2.mjs', "import fs from 'node:fs';\nimport { harnessSums } from './scripts/preflight.mjs';\nfs.writeFileSync('.studio/harness-frozen', 'test');\nfs.writeFileSync('.studio/harness-frozen.json', JSON.stringify(harnessSums()));\n");
  fs.mkdirSync(path.join(dir, 'tools/art'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'tools/art/tint-glb.mjs'), '// a game tool in the wrong place\n');
  const pf1 = run(dir, 'node scripts/preflight.mjs --quick', { ...env, STUDIO_CARTRIDGE: 'tin-moon' });
  const gj = fs.existsSync(path.join(dir, 'studio/game.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'studio/game.json'), 'utf8')) : {};
  report('preflight writes studio/game.json for a game picked by STUDIO_CARTRIDGE (test #2, FIX 03)', gj.cartridge === 'tin-moon' && /Wrote studio\/game\.json/.test(pf1.stdout), pf1.stdout.split('\n').filter((l) => /game\.json|Gates test/.test(l)).join('\n'));
  report('preflight names a new file in a harness folder and says where a game\'s tools go (test #2: tools/art/*.mjs)', /No new files in harness folders/.test(pf1.stdout) && /tools\/art\/tint-glb\.mjs[^\n]*game\/tin-moon\/tools\//.test(pf1.stdout), pf1.stdout.split('\n').filter((l) => /harness folders|tools/.test(l)).join('\n'));
  // Balance a game's own knob without a config file.
  const bal = run(dir, 'node scripts/balance-sweep.mjs --knob spawnCost --values 300,400', env);
  report('npm run balance takes a knob and values on the command line', bal.status === 0 && /\| 300 /.test(bal.stdout), bal.stdout.slice(-400) + bal.stderr);
}

// 2.27: the engine track. Only after Phase 1 is proven, only on a person's yes; then its own folder,
// department, lane and gate, and a parity test against the web game. With a real Godot (STUDIO_GODOT),
// the shipped template's parity and gate run for real.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const node = (name, code, e = env) => {
    fs.writeFileSync(path.join(dir, name), code);
    return run(dir, `node ${name}`, e);
  };
  const opts = run(dir, 'node harness/engine.mjs', env).stdout;
  report('npm run engine shows the engines with their cost and trade-offs, Unity first', /No engine track/.test(opts) && opts.indexOf('unity (what this harness is built for): Unity') > 0 && opts.indexOf('godot (frozen') > opts.indexOf('unity (') && /unreal \(not supported[^)]*\): Unreal 5, usage about 3 to 5 times Godot/.test(opts), opts);
  report('with no engine track, the engine gate and parity pass with a note', /no engine track/.test(run(dir, 'node scripts/check-engine.mjs', env).stdout) && /SKIP no engine track/.test(run(dir, 'node qa/parity.mjs', env).stdout));
  run(dir, 'node scripts/new-game.mjs tin-moon', env);
  const early = run(dir, 'node harness/engine.mjs propose godot --by prod-1', env);
  report('an engine track can\'t be proposed before Phase 1 is proven', early.status !== 0 && /Phase 1 isn't proven/.test(early.stderr), early.stdout + early.stderr);
  fs.mkdirSync(path.join(dir, 'studio/bible'), { recursive: true });
  const bj = path.join(dir, 'studio/bible/bible.json');
  fs.writeFileSync(bj, JSON.stringify({ ...(fs.existsSync(bj) ? JSON.parse(fs.readFileSync(bj, 'utf8')) : {}), phase: { open: 2 } }));
  const prop = run(dir, 'node harness/engine.mjs propose godot --by prod-1 --why "Phase 1 is fun"', env);
  const askId = (prop.stdout.match(/A-\d+/) || [])[0];
  report('once Phase 1 is proven, the Producer\'s proposal is a question for the game dev, not a start', prop.status === 0 && askId && !fs.existsSync(path.join(dir, 'engine/tin-moon')), prop.stdout + prop.stderr);
  const yes = run(dir, `node harness/ask.mjs answer ${askId} yes --by hatch`, env);
  const track = fs.existsSync(path.join(dir, 'engine/tin-moon/engine.json')) ? JSON.parse(fs.readFileSync(path.join(dir, 'engine/tin-moon/engine.json'), 'utf8')) : {};
  const ql = JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout);
  const porter = ql.backlog.filter((t) => t.role === 'engine-porter');
  const ev = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const added = ev.filter((e) => e.type === 'task.added' && porter.some((t) => t.id === e.task));
  report('a yes starts the track: its folder from the Godot template, its record with the game ID, porter tasks in its lane, the department open', yes.status === 0 && track.engine === 'godot' && track.gameId && /\{bin\} --headless/.test(track.gate) && fs.existsSync(path.join(dir, 'engine/tin-moon/sim/sim.gd')) && fs.existsSync(path.join(dir, 'engine/tin-moon/tools/parity.gd')) && porter.length >= 2 && added.every((e) => e.meta?.lane === 'engine/tin-moon' && e.meta?.track === 'engine:godot') && /^true$/m.test(node('dv.mjs', "import { listDivisions } from './harness/divisions.mjs';\nconsole.log(Boolean(listDivisions().find((d) => d.id === 'engine')?.active));\n").stdout) && fs.existsSync(path.join(dir, 'studio/engine/PARITY.md')), yes.stdout + yes.stderr + JSON.stringify(track) + JSON.stringify(porter));
  // Parity: the engine's results against the web game's, seed by seed (a stand-in engine here).
  fs.writeFileSync(path.join(dir, 'fake-parity.mjs'), "import { loadCartridge, runScenario } from './harness/cartridge.mjs';\nconst cart = await loadCartridge('tin-moon');\nconst off = process.env.OFF_BY ? Number(process.env.OFF_BY) : 0;\nfor (const s of process.argv[2].split(',').map(Number)) { const r = runScenario(cart, 'start-to-win', { seed: s }); console.log(JSON.stringify({ seed: s, outcome: r.outcome, tick: r.ticksRun + (s === 3 ? off : 0) })); }\n");
  fs.writeFileSync(path.join(dir, 'engine/tin-moon/engine.json'), JSON.stringify({ ...track, parity: { command: 'node fake-parity.mjs {seeds}', compare: ['outcome', 'tick'] } }, null, 2));
  const p1 = run(dir, 'node qa/parity.mjs', env);
  const p2 = run(dir, 'node qa/parity.mjs', { ...env, OFF_BY: '2' });
  report('parity passes when the engine matches the web game, and fails naming the seed and the field when it doesn\'t', p1.status === 0 && /PASS 5 seeds agree on outcome and tick/.test(p1.stdout) && p2.status !== 0 && /seed 3: tick is \d+ on the web, \d+ in Godot 4/.test(p2.stderr), p1.stdout + p1.stderr + p2.stdout + p2.stderr);
  // The gate: the engine's own headless run; a script error fails it even with exit 0.
  const noEngine = run(dir, 'node scripts/check-engine.mjs', { ...env, PATH: path.dirname(process.execPath) });
  report('without the engine installed, the engine gate fails and says what to set (STUDIO_GODOT)', noEngine.status !== 0 && /godot isn't installed[^\n]*STUDIO_GODOT/.test(noEngine.stderr), noEngine.stdout + noEngine.stderr);
  fs.writeFileSync(path.join(dir, 'fake-gate.mjs'), "console.log('[gate] PASS test_sim.gd');\nif (process.env.BREAK) console.log('SCRIPT ERROR: Invalid call. Nonexistent function \\'foo\\' in base \\'Nil\\'.');\n");
  fs.writeFileSync(path.join(dir, 'engine/tin-moon/engine.json'), JSON.stringify({ ...track, gate: 'node fake-gate.mjs' }, null, 2));
  const g1 = run(dir, 'node scripts/check-engine.mjs', env);
  const g2 = run(dir, 'node scripts/check-engine.mjs', { ...env, BREAK: '1' });
  report('the engine gate passes a clean run and fails on a script error even when the engine exits 0', g1.status === 0 && /PASS Godot 4/.test(g1.stdout) && g2.status !== 0 && /1 script error/.test(g2.stderr), g1.stdout + g1.stderr + g2.stdout + g2.stderr);
  // How the port is made is followed run by run: the engine log.
  const elog = fs.existsSync(path.join(dir, 'studio/engine/LOG.md')) ? fs.readFileSync(path.join(dir, 'studio/engine/LOG.md'), 'utf8') : '';
  report('the engine track keeps its own log (start, gate, parity)', /track started: Godot 4/.test(elog) && /gate PASS/.test(elog) && /gate FAIL[^\n]*script error/.test(elog) && /parity FAIL on seeds/.test(elog), elog);
  // 2.30h: a Godot run that only rendered smoke frames (no test ran) fails; the capture path is absolute.
  fs.writeFileSync(path.join(dir, 'fake-gate-frames.mjs'), "console.log('[gate] PASS: 0 test script(s), 0 failure(s), 300 smoke frames');\n");
  fs.writeFileSync(path.join(dir, 'engine/tin-moon/engine.json'), JSON.stringify({ ...track, gate: 'node fake-gate-frames.mjs' }, null, 2));
  const g3 = run(dir, 'node scripts/check-engine.mjs', env);
  fs.writeFileSync(path.join(dir, 'engine/tin-moon/engine.json'), JSON.stringify({ ...track, gate: 'node fake-gate.mjs' }, null, 2));
  report('2.30h: the engine gate fails a Godot run that rendered smoke frames but ran no test', g3.status !== 0 && /frames alone are not a check/.test(g3.stderr), g3.stdout + g3.stderr);
  // Asset studio: approving the last design waiting moves it to assets/approved/ and asks for the next round.
  fs.mkdirSync(path.join(dir, 'assets/staging/props'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets/staging/props/lamp.png'), 'png');
  const prA = run(dir, 'node harness/art.mjs propose assets/staging/props/lamp.png --title "Lobby lamp" --by art-1', env);
  const num = (prA.stdout.match(/#(\d+)/) || [])[1];
  const apA = run(dir, `node harness/art.mjs approve ${num} --by hatch`, env);
  const qA = JSON.parse(run(dir, 'node harness/task.mjs list', env).stdout);
  report('approving the last design waiting moves it to assets/approved/ and gives the art department its next round', fs.existsSync(path.join(dir, 'assets/approved/props/lamp.png')) && qA.backlog.some((t) => t.role === 'art' && /^Art: next round/.test(t.title)) && /next round/.test(apA.stdout), prA.stdout + prA.stderr + apA.stdout + apA.stderr);
  // The Arcade plays a bundled build whose files are asked for at the root (vite's default base '/').
  const vb = path.join(dir, '.studio/builds/209901010000-vite');
  fs.mkdirSync(path.join(vb, 'assets'), { recursive: true });
  fs.writeFileSync(path.join(vb, 'build.json'), JSON.stringify({ id: '209901010000-vite', at: '2099-01-01T00:00:00Z', page: 'index.html', cartridge: 'tin-moon', outcome: 'won', ticks: 1 }));
  fs.writeFileSync(path.join(vb, 'index.html'), '<script type="module" src="/assets/index-abc.js"></script>\n');
  fs.writeFileSync(path.join(vb, 'assets/index-abc.js'), 'console.log("a bundled game");\n');
  // 2.80: the hub's Arcade is gone; npm run play (harness/builds.mjs) serves the build the same way.
  const hport = 3900 + Math.floor(Math.random() * 90);
  const playP = spawn(process.execPath, ['harness/builds.mjs', '--build', '209901010000-vite', '--port', String(hport)], { windowsHide: true, cwd: dir, env: { ...CLEAN_ENV }, stdio: 'ignore' });
  const get = (p) => spawnSync(process.execPath, ['-e', `fetch('http://127.0.0.1:${hport}${p}').then(async (r) => console.log(r.status, (await r.text()).slice(0, 40))).catch((e) => console.log('ERR', e.message))`], { windowsHide: true, encoding: 'utf8' }).stdout.trim();
  const th = Date.now();
  while (Date.now() - th < 10000 * SLOW && /^ERR/.test(get('/index.html'))) pause(300);
  const page = get('/index.html');
  const asset = get('/assets/index-abc.js');
  playP.kill();
  report('npm run play serves a bundled build whose files load from the root (/assets/…)', /^200/.test(page) && /^200 console\.log\("a bundled game"\)/.test(asset), `${page} | ${asset}`);
  // The real thing, when a Godot is installed: the template's port matches the web game, and its gate passes.
  const godot = process.env.STUDIO_GODOT || (spawnSync(process.platform === 'win32' ? 'where' : 'which', ['godot'], { windowsHide: true }).status === 0 ? 'godot' : null);
  if (godot) {
    const tpl = path.join(dir, 'engine/_godot');
    spawnSync(godot, ['--headless', '--path', tpl, '--import'], { windowsHide: true, encoding: 'utf8', timeout: 180000 });
    const out = spawnSync(godot, ['--headless', '--path', tpl, '--script', 'res://tools/parity.gd', '--', '1,2,3,1337'], { windowsHide: true, encoding: 'utf8', timeout: 180000 });
    const lines = String(out.stdout).split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
    const web = JSON.parse(node('webp.mjs', "import { loadCartridge, runScenario } from './harness/cartridge.mjs';\nconst cart = await loadCartridge('example-sim');\nconsole.log(JSON.stringify([1, 2, 3, 1337].map((s) => { const r = runScenario(cart, 'start-to-win', { seed: s }); return { seed: s, outcome: r.outcome, tick: r.ticksRun, 'resources.credits': r.state.resources.credits }; })));\n").stdout || '[]');
    report('with Godot installed: the shipped Godot port matches the web game on outcome, tick and credits (seeds 1, 2, 3, 1337)', lines.length === 4 && JSON.stringify(lines.map((l) => [l.seed, l.outcome, l.tick, l['resources.credits']])) === JSON.stringify(web.map((w) => [w.seed, w.outcome, w.tick, w['resources.credits']])), JSON.stringify(lines) + JSON.stringify(web) + out.stderr);
    const gate = spawnSync(godot, ['--headless', '--path', tpl, '--script', 'res://tools/gate.gd'], { windowsHide: true, encoding: 'utf8', timeout: 180000 });
    report('with Godot installed: the template\'s gate runs its tests and a smoke run, and passes', gate.status === 0 && /\[gate\] PASS: [1-9]\d* test script\(s\), 0 failure/.test(gate.stdout) && !/SCRIPT ERROR/.test(gate.stdout + gate.stderr), gate.stdout + gate.stderr);
  } else console.log('[selftest] note: no Godot (set STUDIO_GODOT) so the real template parity and gate were not run');
}

// Pace and timed questions: the game dev chooses how fast; the Producer may decide when the dev is slow, never on protected topics.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  report('the pace defaults to precise until the game dev chooses', /Precise and slow \(default/.test(run(dir, 'node harness/mode.mjs', env).stdout));
  run(dir, 'node harness/mode.mjs set extreme --by hatch', env);
  const ext = run(dir, 'node harness/mode.mjs', env).stdout;
  run(dir, 'node harness/mode.mjs boost on --by hatch --hours 2', env);
  const boosted = run(dir, 'node harness/mode.mjs', env).stdout;
  report('Extreme speed starts agents itself; MAX SPEED doubles the agents and makes the Director and Producer check in more often', /up to 8 agents/.test(ext) && /Director every 6 h/.test(ext) && /up to 12 agents/.test(boosted) && /Producer every 1 h/.test(boosted) && /MAX SPEED on until/.test(boosted), ext + boosted);
  const noWhy = run(dir, 'node harness/ask.mjs "Which floor first?" --options "Cubicle,Food court" --default Cubicle --timeout 1m', env);
  report('a timed question needs the reason behind its default', noWhy.status !== 0 && /--why/.test(noWhy.stderr), noWhy.stderr);
  run(dir, 'node harness/ask.mjs "Which floor first?" --options "Cubicle,Food court" --default Cubicle --timeout 1m --why "it teaches the controls" --by prod-1', env);
  const prot = run(dir, 'node harness/ask.mjs "Delete the old save files?" --options "yes,no" --default yes --timeout 1m --why "they are stale" --by prod-1', env);
  report('questions about signing, pillars or deleting never get a deadline', /waits for a person/.test(prot.stdout) && JSON.parse(fs.readFileSync(path.join(dir, 'studio/asks/A-002.json'), 'utf8')).deadline === null, prot.stdout);
  const a1 = path.join(dir, 'studio/asks/A-001.json');
  fs.writeFileSync(a1, JSON.stringify({ ...JSON.parse(fs.readFileSync(a1, 'utf8')), deadline: new Date(Date.now() - 1000).toISOString() }));
  const w = run(dir, 'node harness/watch.mjs', env);
  const decided = JSON.parse(fs.readFileSync(a1, 'utf8'));
  report('past its deadline, the default applies and is logged for the dev to review', decided.status === 'decided' && decided.answer === 'Cubicle' && /it teaches the controls/.test(fs.readFileSync(path.join(dir, 'studio/decisions/decided-without-you.md'), 'utf8')) && JSON.parse(fs.readFileSync(path.join(dir, 'studio/asks/A-002.json'), 'utf8')).status === 'open', w.stdout + w.stderr);
  report('an agent can\'t answer for the game dev', run(dir, 'node harness/ask.mjs answer A-002 yes --by prod-1', env).status !== 0);
  const rev = run(dir, 'node harness/ask.mjs reverse A-001 "Food court" --by hatch', env);
  report('the dev can reverse a decision made without them, which gives the Producer a task', rev.status === 0 && /Reverse A-001: hatch chose "Food court"/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), rev.stdout + rev.stderr);
}

// The art department starts in pre-production; the dev approves its designs; War Room actions reach agents.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  const q = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  const artTask = (q.match(/\*\*(T-\d+)\*\* \[P1\] \(`art`\) — Art: style sheet and five placeholder assets/) || [])[1];
  report('pre-production queues the art department: a style sheet and five placeholder assets', Boolean(artTask), q);
  report('the Bible says there is no art reference yet', /no art reference yet/.test(run(dir, 'node harness/bible.mjs check', env).stdout));
  fs.mkdirSync(path.join(dir, 'studio/art'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'assets/placeholder'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'references/R-009'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'references/R-009/shot.png'), 'png');
  report('a file from the reference library can\'t be proposed for the game', /never to ship/.test(run(dir, 'node harness/art.mjs propose references/R-009/shot.png --title "Their look" --by art-1', env).stderr));
  const start = run(dir, `node harness/task.mjs start ${artTask} --agent art-1`, env);
  report('art work can start before the Bible is signed', start.status === 0, start.stdout + start.stderr);
  fs.writeFileSync(path.join(dir, 'studio/art/STYLE.md'), '# Style\nMoss greens, warm lamps, round shapes.\n');
  run(dir, `node harness/art.mjs propose studio/art/STYLE.md --kind style --title "Moss and lamplight" --task ${artTask} --by art-1`, env);
  fs.writeFileSync(path.join(dir, 'assets/placeholder/crate.glb'), 'glb');
  run(dir, `node harness/art.mjs propose assets/placeholder/crate.glb --title "Garden crate" --task ${artTask} --source "tools/blender/generate_glb.py --preset crate" --by art-1`, env);
  const early = run(dir, `node harness/task.mjs done ${artTask} --agent art-1`, env);
  report('the art task isn\'t done with one placeholder of five', early.status !== 0 && /1 of 5 placeholder assets/.test(early.stdout + early.stderr), early.stdout + early.stderr);
  for (const k of [2, 3, 4, 5]) {
    fs.writeFileSync(path.join(dir, `assets/placeholder/p${k}.glb`), `glb${k}`);
    run(dir, `node harness/art.mjs propose assets/placeholder/p${k}.glb --title "Prop ${k}" --task ${artTask} --by art-1`, env);
  }
  const done = run(dir, `node harness/task.mjs done ${artTask} --agent art-1`, env);
  report('with a style sheet and five placeholders proposed, the art task is done (approval stays with the dev)', done.status === 0, done.stdout + done.stderr);
  report('an agent can\'t approve a design', run(dir, 'node harness/art.mjs approve D-001 --by art-1', env).status !== 0 && run(dir, 'node harness/art.mjs approve D-001 --by prod-1', env).status !== 0);
  const ap = run(dir, 'node harness/art.mjs approve D-001 --by hatch', env);
  const bible = JSON.parse(fs.readFileSync(path.join(dir, 'studio/bible/bible.json'), 'utf8'));
  report('approving the style sheet makes it the art reference in the Bible', ap.status === 0 && bible.artReference?.file === 'studio/art/STYLE.md' && /Art reference: studio\/art\/STYLE\.md \(approved by hatch/.test(fs.readFileSync(path.join(dir, 'studio/bible/BIBLE.md'), 'utf8')), ap.stdout + ap.stderr);
  run(dir, 'node harness/art.mjs approve D-002 --by hatch', env);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'studio/assets/manifest.json'), 'utf8'));
  report('approving a placeholder asset records it in the asset ledger with who approved it and its source', man.assets.some((a) => a.file === 'assets/approved/placeholder/crate.glb' && a.declaredBy === 'hatch' && a.design === 'D-002' && /generate_glb/.test(a.source)), JSON.stringify(man));
  const noWords = run(dir, 'node harness/art.mjs changes D-003 --by hatch', env);
  const ch = run(dir, 'node harness/art.mjs changes D-003 "taller, with a lid" --by hatch', env);
  report('asking for changes needs your words, then gives the art department a task', noWords.status !== 0 && ch.status === 0 && /\(`art`\) — Art: round 2 of #3 Prop 2: taller, with a lid/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), noWords.stderr + ch.stdout + ch.stderr + fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8').split('\n').filter((l) => /Art:/.test(l)).join('\n'));
  // 2.80: the War Room's "Needs you" card for waiting designs went with it; the division default stays (harness/divisions.mjs).
  fs.writeFileSync(path.join(dir, 'divjson.mjs'), "import { listDivisions } from './harness/divisions.mjs';\nconsole.log(JSON.stringify({ divisions: listDivisions() }));\n");
  const hud = JSON.parse(run(dir, 'node divjson.mjs', env).stdout || '{}');
  report('the art division is on by default', hud.divisions?.find((d) => d.id === 'art')?.active === true, JSON.stringify(hud.divisions));
  // A wake-up starts the right agent when a tool is set, and says what happens next either way.
  fs.writeFileSync(path.join(dir, 'wake.mjs'), "import { wake } from './harness/agent.mjs';\nconsole.log(JSON.stringify(wake(process.argv[2], { task: process.argv[3] || null })));\n");
  const none = JSON.parse(run(dir, 'node wake.mjs rnd T-001', env).stdout);
  report('with no tool set, a wake-up says the task waits and how to start an agent', none.started === false && /No tool is set to start R&D/.test(none.next), none.next);
  const wenv = { ...env, STUDIO_HEARTBEAT_SEC: '1', STUDIO_RND_CMD: 'node qa/fixtures/agents/fake-agent.mjs {agent} T-001 wait' };
  const up = JSON.parse(run(dir, 'node wake.mjs rnd T-001', wenv).stdout);
  const t0 = Date.now();
  while (Date.now() - t0 < 8000 * SLOW && !/rnd-1/.test(run(dir, 'node harness/agent.mjs list', env).stdout)) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},300)'], { windowsHide: true });
  const again = JSON.parse(run(dir, 'node wake.mjs rnd T-001', wenv).stdout);
  report('a pitch or message starts the role\'s agent, and a second one finds it already running', up.started === true && /R&D is starting now as rnd-1/.test(up.next) && again.started === false && /is running/.test(again.next), `${up.next} | ${again.next}`);
  run(dir, 'node harness/agent.mjs stop rnd-1', env);
}

// The Asset studio: rounds without waiting, thumbs up moves a file to assets/approved/ and queues its
// import, feedback by #number, the Producer approves provisionally when the dev is away, and references.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  fs.mkdirSync(path.join(dir, 'art-out'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'art-out/gun.glb'), 'gun v1');
  const p1 = run(dir, 'node harness/art.mjs propose art-out/gun.glb --title "Yellow gun" --pack weapons --generated "agy:nano-banana" --prompt art-out/prompt.txt --terms "Google AI Pro" --by art-1', env);
  report('a proposed game file goes to assets/staging/<pack>/, numbered #1', p1.status === 0 && fs.existsSync(path.join(dir, 'assets/staging/weapons/gun.glb')) && /#1 Yellow gun/.test(p1.stdout), p1.stdout + p1.stderr);
  report('the assets gate ignores work in progress in staging', run(dir, 'node scripts/check-assets.mjs', env).status === 0);
  fs.writeFileSync(path.join(dir, 'art-out/gun2.glb'), 'gun v2');
  const p2 = run(dir, 'node harness/art.mjs propose art-out/gun2.glb --round-of 1 --pack weapons --by art-1', env);
  const list = run(dir, 'node harness/art.mjs', env).stdout;
  report('a new round keeps the asset\'s number and needs nobody\'s answer', p2.status === 0 && /#1 Yellow gun · round 2 · proposed/.test(list) && !/round 1/.test(list), list);
  const say = run(dir, 'node harness/art.mjs say "the yellow gun #1 is still clunky" --by hatch', env);
  report('feedback naming #1 gives the art department round 3 with the dev\'s words', say.status === 0 && /Art: round 3 of #1 Yellow gun: the yellow gun #1 is still clunky/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), say.stdout + say.stderr);
  fs.writeFileSync(path.join(dir, 'art-out/gun3.glb'), 'gun v3');
  run(dir, 'node harness/art.mjs propose art-out/gun3.glb --round-of 1 --pack weapons --by art-1', env);
  const up = run(dir, 'node harness/art.mjs approve 1 --by hatch', env);
  const man = JSON.parse(fs.readFileSync(path.join(dir, 'studio/assets/manifest.json'), 'utf8'));
  const gun = man.assets.find((a) => a.file === 'assets/approved/weapons/gun3.glb');
  report('a thumbs up moves the file to assets/approved/, records who made it and how, and queues its import', up.status === 0 && gun && gun.madeBy === 'art-1' && gun.declaredBy === 'hatch' && /generated \(agy, nano-banana\)/.test(gun.licence) && gun.generated?.terms === 'Google AI Pro' && /Import: wire asset #1 Yellow gun/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')) && run(dir, 'node scripts/check-assets.mjs', env).status === 0, up.stdout + up.stderr + run(dir, 'node scripts/check-assets.mjs', env).stdout + fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8').split('\n').filter((l) => /Import/.test(l)).join(' '));
  fs.mkdirSync(path.join(dir, 'web/x'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web/x/main.mjs'), "const url = 'assets/staging/weapons/gun2.glb';\n");
  report('the assets gate fails when game code loads a file still in staging', /points at assets\/staging/.test(run(dir, 'node scripts/check-assets.mjs', env).stdout));
  fs.rmSync(path.join(dir, 'web/x'), { recursive: true });
  // The dev is away: past the pace's limit the Producer approves provisionally, logged and reversible.
  fs.writeFileSync(path.join(dir, 'art-out/lamp.png'), 'png');
  run(dir, 'node harness/art.mjs propose art-out/lamp.png --title "Hotel lamp" --pack props --by art-1', env);
  const designs = path.join(dir, 'studio/art/designs.json');
  const dj = JSON.parse(fs.readFileSync(designs, 'utf8'));
  dj.designs.find((d) => d.title === 'Hotel lamp').at = new Date(Date.now() - 25 * 3600000).toISOString();
  fs.writeFileSync(designs, JSON.stringify(dj));
  run(dir, 'node harness/art.mjs expire', env);
  const lamp = JSON.parse(fs.readFileSync(designs, 'utf8')).designs.find((d) => d.title === 'Hotel lamp');
  report('a design waiting past the pace\'s limit is approved provisionally by the Producer, logged for the dev', lamp.status === 'approved' && lamp.provisional === true && /Asset #\d+[\s\S]*Hotel lamp[\s\S]*provisionally by prod-1/.test(fs.readFileSync(path.join(dir, 'studio/decisions/decided-without-you.md'), 'utf8')), JSON.stringify(lamp));
  const back = run(dir, `node harness/art.mjs changes ${Number(lamp.asset.slice(2))} "too bright for the hotel" --by hatch`, env);
  report('the dev can still send a provisional approval back for another round', back.status === 0 && /round 2 of #\d+ Hotel lamp: too bright/.test(fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8')), back.stdout + back.stderr);
  // References from the dev, labelled: one to look at (never shipped), one of their own to use.
  fs.writeFileSync(path.join(dir, 'art-out/lobby.jpg'), 'jpg');
  fs.writeFileSync(path.join(dir, 'art-out/mygun.glb'), 'my gun');
  const look = run(dir, 'node harness/art.mjs ref art-out/lobby.jpg --label "the hotel lobby mood" --kind look --by hatch', env);
  const use = run(dir, 'node harness/art.mjs ref art-out/mygun.glb --label "my yellow gun model" --kind use --by hatch', env);
  const refs = JSON.parse(fs.readFileSync(path.join(dir, 'studio/art/references.json'), 'utf8')).references;
  report('references are labelled: "look" goes to the reference library, "use" is recorded as the dev\'s own asset', look.status === 0 && use.status === 0 && refs[0].kind === 'look' && refs[0].ref && refs[1].file === 'assets/own/mygun.glb' && JSON.parse(fs.readFileSync(path.join(dir, 'studio/assets/manifest.json'), 'utf8')).assets.some((a) => a.file === 'assets/own/mygun.glb' && a.declaredBy === 'hatch'), look.stdout + look.stderr + use.stdout + use.stderr);
  // The ledger: a whole pack from its MANIFEST.json, in place and namespaced, and re-recorded after a re-export.
  fs.mkdirSync(path.join(dir, 'assets/env/f1'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'assets/env/f1/desk.glb'), 'desk');
  fs.writeFileSync(path.join(dir, 'assets/env/f1/MANIFEST.json'), JSON.stringify({ madeBy: 'art-1', files: [{ file: 'desk.glb', author: 'Poly Haven', source: 'https://polyhaven.com/a/desk', licence: 'CC0' }, { file: 'MANIFEST.json', licence: 'own work' }] }));
  const imp = run(dir, 'node harness/assets.mjs import-manifest assets/env/f1/MANIFEST.json --by hatch --owner "Jed"', env);
  const desk = JSON.parse(fs.readFileSync(path.join(dir, 'studio/assets/manifest.json'), 'utf8')).assets.find((a) => a.file === 'assets/env/f1/desk.glb');
  report('a pack is recorded from its manifest in place, with author, source and rights kept apart', imp.status === 0 && desk && desk.author === 'Poly Haven' && desk.rightsHolder === 'Jed' && desk.madeBy === 'art-1' && desk.creditRequired === false, imp.stdout + imp.stderr + JSON.stringify(desk));
  fs.writeFileSync(path.join(dir, 'assets/env/f1/desk.glb'), 'desk v2');
  const upd = run(dir, 'node harness/assets.mjs update assets/env/f1/desk.glb --by hatch', env);
  report('npm run asset -- update re-records a re-exported file', upd.status === 0 && run(dir, 'node scripts/check-assets.mjs', env).status === 0, upd.stdout + upd.stderr);
}

// The browser play gate: the example game is won with real key presses while the screen matches the sim;
// a blank canvas, a frozen clock, a HUD that disagrees, the camera in a wall, or keys that never arrive all fail it.
if (inShard()) {
  const dir = copyRepo();
  const chromium = process.env.PLAYWRIGHT_CHROMIUM || ['/opt/pw-browsers/chromium'].find((p) => fs.existsSync(p));
  const env = chromium ? { PLAYWRIGHT_CHROMIUM: chromium } : {};
  const skip = run(dir, 'node qa/browser-play.mjs --no-shots', env);
  report('without a browser, the template game only notes that the browser check was skipped', skip.status === 0 && /SKIP example-sim/.test(skip.stdout), skip.stdout + skip.stderr);
  const played = fs.existsSync(path.join(root, 'node_modules', 'playwright')) && (fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction'), run(dir, 'node qa/browser-play.mjs --no-shots', env));
  if (played && /PASS/.test(played.stdout)) {
    report('the example game is won in the browser with real key presses, the screen matching the sim', /won at tick \d+, [1-9]\d* real inputs/.test(played.stdout), played.stdout);
    const builds = run(dir, 'node harness/builds.mjs list', env).stdout;
    run(dir, 'node qa/browser-play.mjs --no-shots', env);
    report('a passing browser check saves the build for npm run play and the Arcade, once per change', (run(dir, 'node harness/builds.mjs list', env).stdout.match(/won at tick/g) || []).length === 1 && /won at tick/.test(builds) && fs.existsSync(path.join(dir, '.studio/builds', builds.split(/\s+/)[0], 'web/example-sim/index.html')), builds);
    fs.writeFileSync(path.join(dir, 'clipjs.mjs'), "import { serveBuildFile, buildPagePath } from './harness/builds.mjs';\nconst res = { writeHead() {}, end() {} };\nconsole.log(serveBuildFile('latest', '../../../package.json', res), serveBuildFile('latest', 'web/example-sim/main.mjs', res), serveBuildFile('latest', '', res), buildPagePath('latest'));\n");
    report('a saved build serves only its own files, and its root redirects to the page\'s own folder (Gemini: a black screen)', /^false true false web\/example-sim\/index\.html/.test(run(dir, 'node clipjs.mjs', env).stdout.trim()), run(dir, 'node clipjs.mjs', env).stdout);
    const clip = run(dir, 'node qa/clip.mjs --seconds 6 --task T-001', env);
    report('npm run clip records the real build and keeps the clip with the task', clip.status === 0 && /Saved qa\/reports\/clips\/clip_\w+\.(mp4|jpg)/.test(clip.stdout) && fs.readdirSync(path.join(dir, 'studio/proof/T-001')).length === 1, clip.stdout + clip.stderr);
    // A bot that can lose (test #2: 3 wins and 1 loss on the same build): a loss with the screen matching
    // the sim passes with a note and a replayable input trace, unless the cartridge says the bot must win.
    const QA_B = 'cartridges/example-sim/qa.mjs';
    const qaOrigB = fs.readFileSync(path.join(dir, QA_B), 'utf8');
    const hopeful = qaOrigB.replace("idle: { seed: 1337, maxTicks: 600, expect: 'lost' },", "idle: { seed: 1337, maxTicks: 600, expect: 'lost' },\n  hopeful: { seed: 1337, maxTicks: 600, expect: 'won' },").replace("scenario: 'start-to-win',", "scenario: 'hopeful',");
    fs.writeFileSync(path.join(dir, QA_B), hopeful);
    const lost = run(dir, 'node qa/browser-play.mjs --no-shots', env);
    report('a bot that loses while the screen matches the sim passes, with a note and a replayable input trace', lost.status === 0 && /note: the bot lost at tick \d+/.test(lost.stdout) && /--trace qa\/reports\/browser_\d+-inputs\.json/.test(lost.stdout), lost.stdout + lost.stderr);
    fs.writeFileSync(path.join(dir, QA_B), hopeful.replace("scenario: 'hopeful',", "scenario: 'hopeful',\n  mustWin: true,"));
    const must = run(dir, 'node qa/browser-play.mjs --no-shots', env);
    report('with browser.mustWin, a loss fails the browser check', must.status !== 0 && /BROWSER-NO-OUTCOME/.test(must.stdout + must.stderr), must.stdout + must.stderr);
    fs.writeFileSync(path.join(dir, QA_B), qaOrigB);
    const MAIN = 'web/example-sim/main.mjs';
    const orig = fs.readFileSync(path.join(dir, MAIN), 'utf8');
    const variant = (label, from, to, re) => {
      if (!orig.includes(from)) return report(`${label} (the planted change no longer applies to ${MAIN})`, false);
      fs.writeFileSync(path.join(dir, MAIN), orig.replace(from, to));
      const r = run(dir, 'node qa/browser-play.mjs --no-shots', env);
      report(label, r.status !== 0 && re.test(r.stderr), r.stderr + r.stdout);
    };
    variant('a blank canvas fails the browser check', "const ctx = canvas.getContext('2d');", 'const ctx = { fillRect() {} };', /BROWSER-BLANK/);
    variant('a clock that never moves fails it', 'state = step(state, acts.length ? acts : null);', 'void acts;', /BROWSER-FROZEN/);
    variant('a HUD that shows a different number from the sim fails it', "$('hud-credits').textContent = String(Math.floor(state.resources.credits));", "$('hud-credits').textContent = String(Math.floor(state.resources.credits) + 100);", /BROWSER-WIRING[^\n]*HUD credits/);
    variant('the camera inside geometry fails it', 'camera: { inside: false },', 'camera: { inside: state.tick > 40 },', /camera is inside geometry/);
    variant('keys that never reach the game fail it: start-to-win is not won, and the B control is dead', "if (e.key === 'b' || e.key === 'B') buy();", 'void e;', /CONTROL-DEAD: B buys a unit[\s\S]*BROWSER-NO-OUTCOME[^\n]*ended lost|BROWSER-NO-OUTCOME[^\n]*ended lost[\s\S]*CONTROL-DEAD: B buys a unit/);
    fs.writeFileSync(path.join(dir, MAIN), orig);
    // A bundled game: the check runs its build command and plays dist/, never a dev server.
    fs.mkdirSync(path.join(dir, 'dist/cartridges/example-sim'), { recursive: true });
    fs.copyFileSync(path.join(dir, 'web/example-sim/index.html'), path.join(dir, 'dist/index.html'));
    fs.writeFileSync(path.join(dir, 'dist/main.mjs'), orig.replace('../../cartridges/example-sim/index.mjs', './cartridges/example-sim/index.mjs'));
    fs.copyFileSync(path.join(dir, 'cartridges/example-sim/index.mjs'), path.join(dir, 'dist/cartridges/example-sim/index.mjs'));
    const QA = 'cartridges/example-sim/qa.mjs';
    const qaOrig = fs.readFileSync(path.join(dir, QA), 'utf8');
    fs.writeFileSync(path.join(dir, QA), qaOrig.replace("page: 'web/example-sim/index.html',", "dist: 'dist', build: 'node -e \"require(\\'fs\\').writeFileSync(\\'built.txt\\', \\'yes\\')\"',"));
    const distRun = run(dir, 'node qa/browser-play.mjs --no-shots', env);
    report('a bundled game is built and its dist/ played, not a dev server', distRun.status === 0 && /PASS/.test(distRun.stdout) && fs.existsSync(path.join(dir, 'built.txt')), distRun.stdout + distRun.stderr);
    fs.writeFileSync(path.join(dir, QA), qaOrig);
    fs.mkdirSync(path.join(dir, 'qa/regressions/browser'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'qa/regressions/browser/T-900.mjs'), "export async function check({ page }) {\n  const t = await page.locator('#end').innerText();\n  return { ok: t === 'You won.', why: `end text was \"${t}\"` };\n}\n");
    const withReg = run(dir, 'node qa/browser-play.mjs --no-shots', env);
    fs.writeFileSync(path.join(dir, 'qa/regressions/browser/T-900.mjs'), "export async function check() {\n  return { ok: false, why: 'the HUD flickers on win' };\n}\n");
    const badReg = run(dir, 'node qa/browser-play.mjs --no-shots', env);
    report('browser regressions run on the live page and fail the gate when they fail', withReg.status === 0 && badReg.status !== 0 && /BROWSER-REGRESSION: T-900\.mjs: the HUD flickers on win/.test(badReg.stderr), withReg.stdout + badReg.stderr);
  } else console.log(`[selftest] SKIP playing in the browser (no Chromium here: ${(played ? played.stdout : 'Playwright not installed').trim().split('\n')[0]})`);
}

// Renderer work: bugs carry a part; a renderer bug closes with a browser regression, and screenshots need
// a line each and a check by someone other than the builder.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  report('--part only takes sim, renderer or both', run(dir, 'node harness/task.mjs add "HUD lags" --type bug --part ui', env).status !== 0);
  const id = JSON.parse(run(dir, 'node harness/task.mjs add "HUD shows last tick\'s credits" --type bug --part renderer', env).stdout).id;
  run(dir, `node harness/task.mjs start ${id} --agent builder-1`, env);
  const before = run(dir, `node harness/done-check.mjs ${id}`, env).stdout;
  report('a renderer bug asks for a browser regression and screenshots, not a sim seed and tick', /\[ \] Browser regression in qa\/regressions\/browser/.test(before) && /\[ \] Screenshots, each with a line/.test(before) && !/Regression saved with seed/.test(before), before);
  fs.mkdirSync(path.join(dir, 'qa/regressions/browser'), { recursive: true });
  fs.writeFileSync(path.join(dir, `qa/regressions/browser/${id}.mjs`), 'export async function check() { return { ok: true }; }\n');
  fs.mkdirSync(path.join(dir, 'qa/reports'), { recursive: true });
  fs.writeFileSync(path.join(dir, `qa/reports/browser_${Date.now() + 5000}.json`), JSON.stringify({ passed: true, at: new Date(Date.now() + 5000).toISOString(), regressions: [{ file: `qa/regressions/browser/${id}.mjs`, ok: true }] }));
  fs.writeFileSync(path.join(dir, 'qa/reports/browser_1-end.png'), 'png');
  const short = run(dir, `node harness/proof.mjs add ${id} qa/reports/browser_1-end.png "the HUD"`, env);
  report('a screenshot needs a line that says what it shows', short.status !== 0 && /at least six words/.test(short.stderr), short.stderr);
  run(dir, `node harness/proof.mjs add ${id} qa/reports/browser_1-end.png "the HUD reads 5839 credits the same tick the sim does" --by builder-1`, env);
  report('the screenshot is kept with the proof, so it travels with the commit', fs.existsSync(path.join(dir, `studio/proof/${id}/browser_1-end.png`)) && /the HUD reads 5839 credits/.test(fs.readFileSync(path.join(dir, `studio/proof/${id}.md`), 'utf8')));
  report('the builder can\'t check their own screenshots', run(dir, `node harness/proof.mjs check ${id} --by builder-1 --verdict matches`, env).status !== 0);
  const wrong = run(dir, `node harness/proof.mjs check ${id} --by hatch --verdict wrong --note "the HUD in the image says 5739"`, env);
  const mid = run(dir, `node harness/done-check.mjs ${id}`, env).stdout;
  report('a check that says the image doesn\'t match keeps the task open, with the reason', wrong.status === 0 && /\[ \] Checked by someone other than the builder: the last check said they don't match: the HUD in the image says 5739/.test(mid), mid);
  run(dir, `node harness/proof.mjs check ${id} --by hatch --verdict matches`, env);
  const after = run(dir, `node harness/done-check.mjs ${id}`, env).stdout;
  report('with a browser regression, a passing browser play after it, and checked screenshots, those checks pass', /\[x\] Browser regression/.test(after) && /\[x\] Browser play passed with the regression/.test(after) && /\[x\] Screenshots, each with a line/.test(after) && /\[x\] Checked by someone other than the builder/.test(after), after);
}

// Run #1's art agent notes: forced work grouped by cause; agents credited for their own
// notes; rooms that open for the agents in them; out-of-quota isn't "stalled"; a second game gets its own studio.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const add = (t) => JSON.parse(run(dir, `node harness/task.mjs add "${t}"`, env).stdout).id;
  const force = (id) => {
    run(dir, `node harness/task.mjs start ${id} --agent builder-1`, env);
    return run(dir, `node harness/task.mjs done ${id} --agent builder-1 --force --reason "selftest forced close"`, env);
  };
  const [a, b] = [add('Tidy the HUD label'), add('Tidy the menu label')];
  force(a);
  force(b);
  const q1 = fs.readFileSync(path.join(dir, 'studio/NEXT.md'), 'utf8');
  const checks = q1.split('\n').filter((l) => /Check forced done/.test(l));
  report('two tasks forced past the same cause share one check task', checks.length === 1 && checks[0].includes(`${a}, ${b}`), checks.join('\n'));
  run(dir, 'node harness/notes.mjs add --kind bad "the agy line exits early"', { ...env, STUDIO_LOCK_OWNER: 'art-1' });
  report('a note is credited to the agent that wrote it, not the Producer', /· art-1\] the agy line exits early/.test(fs.readFileSync(path.join(dir, 'studio/harness-notes/NOTES.md'), 'utf8')));
  // 2.80: the War Room's seats, quota badges and token card went with it (they were the HUD's state).
  // A second game: its own studio in a sibling folder, never a folder made by hand.
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const second = path.join(tmpRoot, `second-studio-${n}`);
  const ns = run(dir, `node scripts/new-studio.mjs --name "Moss Garden" --dir "${second}" --from local --no-install`, env);
  report('npm run new-studio makes a second studio next to this one, with its own play port and a fresh board', ns.status === 0 && /^STUDIO_PLAY_PORT=4611$/m.test(fs.readFileSync(path.join(second, '.env'), 'utf8')) && !/^HUB_PORT=/m.test(fs.readFileSync(path.join(second, '.env'), 'utf8')) && /Moss Garden/.test(fs.readFileSync(path.join(second, 'studio/NEXT.md'), 'utf8')) && fs.existsSync(path.join(second, 'START-HERE.md')), ns.stdout + ns.stderr);
  // A setup plugged in by the game dev or an agent: its roles, departments and settings, never keys or harness code.
  const setup = path.join(tmpRoot, `setup-${n}`);
  fs.mkdirSync(path.join(setup, 'studio/roles'), { recursive: true });
  fs.mkdirSync(path.join(setup, 'harness'), { recursive: true });
  fs.writeFileSync(path.join(setup, 'studio/roles/level-designer.md'), '# level-designer\n');
  fs.writeFileSync(path.join(setup, 'studio/divisions.json'), JSON.stringify({ divisions: [{ id: 'devlog', active: true }] }));
  fs.writeFileSync(path.join(setup, 'settings.env'), 'STUDIO_AGENT_TOOL=claude\nSTUDIO_FAKE_TOKEN=do-not-copy\nHUB_PORT=9999\n');
  fs.writeFileSync(path.join(setup, 'harness/evil.mjs'), 'process.exit(1)\n');
  const third = path.join(tmpRoot, `third-studio-${n}`);
  const ns3 = run(dir, `node scripts/new-studio.mjs --name "Tin Moon" --dir "${third}" --from local --no-install --setup "${setup}"`, env);
  const env3 = fs.existsSync(path.join(third, '.env')) ? fs.readFileSync(path.join(third, '.env'), 'utf8') : '';
  report('a third game gets the next free port, and a plugged-in setup brings roles, departments and settings but never keys or harness code', ns3.status === 0 && /^STUDIO_PLAY_PORT=4612$/m.test(env3) && !/9999/.test(env3) && /STUDIO_AGENT_TOOL=claude/.test(env3) && !/do-not-copy/.test(env3) && fs.existsSync(path.join(third, 'studio/roles/level-designer.md')) && !fs.existsSync(path.join(third, 'harness/evil.mjs')) && /devlog/.test(fs.readFileSync(path.join(third, 'studio/divisions.json'), 'utf8')), ns3.stdout + ns3.stderr + env3);
  const saved = path.join(tmpRoot, `saved-setup-${n}`);
  const sv = run(third, `node scripts/new-studio.mjs --save-setup "${saved}"`, env);
  report('a studio saves its setup to reuse for the next game, without its keys', sv.status === 0 && fs.existsSync(path.join(saved, 'studio/roles/level-designer.md')) && !/do-not-copy/.test(fs.existsSync(path.join(saved, 'settings.env')) ? fs.readFileSync(path.join(saved, 'settings.env'), 'utf8') : ''), sv.stdout + sv.stderr);
}

// npm run review: a local model from another company reviews a task's commits and its verdict closes a system task.
if (inShard()) {
  const http = await import('node:http');
  let answer = 'VERDICT: APPROVE\nWHY: The visitor rate is seeded and tested; the hand-off explains the tuning.\nISSUES:\n- none';
  const fake = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ model: 'qwen2.5-coder:14b', choices: [{ message: { role: 'assistant', content: answer } }], usage: { prompt_tokens: 900, completion_tokens: 60 } }));
    });
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const ollama = { OLLAMA_BASE_URL: `http://127.0.0.1:${fake.address().port}/v1`, OLLAMA_MODEL: 'qwen2.5-coder:14b', STUDIO_PRODUCER_NAME: 'prod-1' };
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  const id = JSON.parse(run(dir, 'node harness/task.mjs add "Visitors" --type system --origin dev', ollama).stdout).id;
  run(dir, `node harness/task.mjs start ${id} --agent builder-1 --model claude-opus-5-5`, ollama);
  fs.mkdirSync(path.join(dir, 'studio/bible/systems'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/bible/systems/visitors.md'), `# Visitors (${id})\n\n${'Visitors arrive after the first terrace opens and rate the garden by moss coverage and paths. '.repeat(6)}\n\n## For the next agent\n\nTUNING.visitorRate sets arrivals.\n`);
  edit(dir, 'cartridges/example-sim/qa.mjs', (s) => `${s}\n// visitors scenario\n`);
  edit(dir, 'cartridges/example-sim/index.mjs', (s) => s.replace('startCredits: 1500,', 'startCredits: 1550,'));
  run(dir, 'node qa/check-golden.mjs --update');
  run(dir, 'node qa/check-regressions.mjs --update');
  run(dir, 'node qa/playtest.mjs --stage 1 --quiet');
  git('add -A');
  git(`commit -q -m visitors --no-verify --trailer "Studio-Task: ${id}"`);
  // 2.58.0 (PU-34): a verify counts only for the commit it ran on, with a clean tree.
  fs.writeFileSync(path.join(dir, '.studio/gates-last.json'), JSON.stringify({ at: new Date(Date.now() + 5000).toISOString(), head: git('rev-parse HEAD').stdout.trim(), dirty: false, rows: [{ id: 'golden', required: true, ok: true }] }));
  const rv = await runAsync(dir, `node harness/review.mjs ${id} --local`, ollama);
  const files = fs.readdirSync(path.join(dir, 'studio/reviews')).filter((f) => f.includes(id));
  const text = files[0] ? fs.readFileSync(path.join(dir, 'studio/reviews', files[0]), 'utf8') : '';
  report('npm run review -- --local writes a review with both families and one verdict', rv.status === 0 && /model-family: qwen/.test(text) && /implementer-family: anthropic/.test(text) && /Verdict: approve/.test(text), rv.stdout + rv.stderr + text);
  const dc = run(dir, `node harness/done-check.mjs ${id}`, ollama);
  report('that approval satisfies the system task\'s cross-family review', /\[x\] Approved by a reviewer from another model family/.test(dc.stdout), dc.stdout);
  answer = 'The diff looks mostly fine but I would approve only after a test.\nISSUES:\n- qa.mjs: no scenario';
  fs.rmSync(path.join(dir, 'studio/reviews', files[0]));
  await runAsync(dir, `node harness/review.mjs ${id} --local`, ollama);
  const vague = fs.readdirSync(path.join(dir, 'studio/reviews')).filter((f) => f.includes(id)).map((f) => fs.readFileSync(path.join(dir, 'studio/reviews', f), 'utf8')).join('');
  report('a review without a clear verdict counts as changes, even if it says approve in passing', /Verdict: request changes/.test(vague) && /\[ \] Approved by a reviewer/.test(run(dir, `node harness/done-check.mjs ${id}`, ollama).stdout), vague);
  fake.close();
}

// Cheap prepare, strong act: short history skips the model; a cheap model's draft is checked; a bad draft is thrown away.
if (inShard()) {
  const dir = copyRepo();
  const add = (cmd) => JSON.parse(run(dir, cmd).stdout).id;
  const short = add('node harness/task.mjs add "Tidy the readme" --type docs');
  const quick = run(dir, `node harness/prepare-brief.mjs ${short} --model`);
  report('prepare skips the model when the history is short', quick.status === 0 && /no model was called/.test(quick.stdout), quick.stdout + quick.stderr);

  const id = add('node harness/task.mjs add "Spawn overlap at tick 40" --type bug');
  const lines = Array.from({ length: 40 }, (_, i) => JSON.stringify({ ts: new Date(Date.now() - (40 - i) * 60000).toISOString(), type: 'agent.note', agent: 'alice-1', task: id, target: 'cartridges/example-sim/index.mjs', msg: `try ${i}: changed spawn spacing, the replay at seed 1337 still overlaps two vehicles at tick 40 after the queue refills` }));
  fs.appendFileSync(path.join(dir, '.studio/events.jsonl'), `${lines.join('\n')}\n`);
  const fake = path.join(dir, 'fake-model.mjs');
  fs.writeFileSync(fake, `import http from 'node:http'; import fs from 'node:fs';
const s = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => {
  const content = fs.readFileSync(process.argv[2], 'utf8');
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ model: 'fake-cheap', choices: [{ message: { content } }], usage: { prompt_tokens: 900, completion_tokens: 120 } }));
}); });
s.listen(0, '127.0.0.1', () => console.log(s.address().port));`);
  const reply = path.join(dir, 'fake-reply.md');
  const server = spawn(process.execPath, [fake, reply], { windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'] });
  const port = await new Promise((r) => server.stdout.once('data', (d) => r(String(d).trim())));
  const env = { OLLAMA_BASE_URL: `http://127.0.0.1:${port}/v1`, STUDIO_PREPARE_CHAIN: 'ollama-local' };
  fs.writeFileSync(reply, `## Goal\nFix ${id}: vehicles overlap at tick 40.\n\n## Relevant history\n- 40 tries changed spawn spacing; the seed 1337 replay still overlaps.\n\n## Known pitfalls\n- Spacing alone doesn't fix it; look at the queue refill.\n\n## Files to touch\n- cartridges/example-sim/index.mjs\n\n## Verify\n- node harness/done-check.mjs ${id}\n`);
  const good = await runAsync(dir, `node harness/prepare-brief.mjs ${id} --model`, env);
  const goodBrief = fs.readFileSync(path.join(dir, `.studio/briefs/${id}.prepared.md`), 'utf8');
  report('a cheap model drafts the brief and the check accepts it', good.status === 0 && /Prepared by ollama-local \(fake-cheap\)/.test(goodBrief) && /queue refill/.test(goodBrief), good.stdout + good.stderr);
  fs.writeFileSync(reply, `Here is everything: ${'long rambling text '.repeat(200)} see harness/does-not-exist.mjs and T-999`);
  const bad = await runAsync(dir, `node harness/prepare-brief.mjs ${id} --model`, env);
  const badBrief = fs.readFileSync(path.join(dir, `.studio/briefs/${id}.prepared.md`), 'utf8');
  report('a draft that fails the check is thrown away and the script writes the brief', bad.status === 0 && /Prepared by a script/.test(badBrief) && /failed checks/.test(badBrief) && /missing section/.test(badBrief), badBrief);
  server.kill();
  const ev = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8');
  report('the Producer sees each prepared brief with words in and out', /"type":"brief\.prepared"[^\n]*"to":"producer"[^\n]*words of history in/.test(ev));
}

// Agents get a one-page brief on start and a kickoff prompt; harness notes survive a studio reset.
if (inShard()) {
  const dir = copyRepo();
  const start = run(dir, 'node harness/task.mjs start T-003 --agent claude-a --model model-x');
  const brief = fs.existsSync(path.join(dir, '.studio/briefs/T-003.md')) ? fs.readFileSync(path.join(dir, '.studio/briefs/T-003.md'), 'utf8') : '';
  report('task start writes a focus brief with done-means, steps and finish commands', /Your brief: \.studio\/briefs\/T-003\.md/.test(start.stderr) && /## Done means/.test(brief) && /## Steps/.test(brief) && /task\.mjs done T-003 --agent claude-a/.test(brief), `${start.stderr}\n${brief}`);
  const kick = run(dir, 'node harness/kickoff.mjs --role builder --agent claude-a --model model-x');
  report('kickoff prints a paste-ready loop for the agent', kick.status === 0 && /export STUDIO_LOCK_OWNER=claude-a STUDIO_AGENT_MODEL=model-x/.test(kick.stdout) && /task\.mjs pause/.test(kick.stdout));
  report('kickoff refuses a shared agent name', run(dir, 'node harness/kickoff.mjs --role builder --agent claude').status !== 0);
  run(dir, 'node harness/notes.mjs add --kind workaround "Rerun the done-check by hand on suspicious work"');
  run(dir, 'node scripts/studio-reset.mjs --name "Next Game" --yes');
  report('harness notes survive a studio reset and show in the briefing', /Rerun the done-check by hand/.test(fs.readFileSync(path.join(dir, 'studio/harness-notes/NOTES.md'), 'utf8')) && /Workaround: Rerun the done-check by hand/.test(run(dir, 'node harness/handoff.mjs --full').stdout));
}

// The pre-commit hook blocks a staged file locked by someone else, and a staged secret.
if (inShard()) {
  const dir = copyRepo();
  const git = (cmd) => run(dir, `git -c user.name=selftest -c user.email=selftest@example.com ${cmd}`);
  git('init -q');
  git('add -A');
  git('commit -q -m init --no-verify');
  run(dir, 'node scripts/install-hooks.mjs');
  run(dir, 'node harness/lock.mjs claim path:cartridges --owner alice-1 --wide "selftest"');
  edit(dir, 'cartridges/example-sim/qa.mjs', (s) => `${s}\n// touch\n`);
  git('add cartridges/example-sim/qa.mjs');
  report('pre-commit blocks a file locked by another agent', run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m x', { STUDIO_LOCK_OWNER: 'bob-1' }).status !== 0);
  git('reset -q');
  run(dir, 'node harness/lock.mjs claim task:T-004 --owner bob-1');
  fs.writeFileSync(path.join(dir, 'studio/reviews/trailer-test.md'), 'x\n');
  git('add studio/reviews/trailer-test.md');
  run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m "trailer test"', { STUDIO_LOCK_OWNER: 'bob-1', STUDIO_AGENT_MODEL: 'model-y' });
  const body = run(dir, 'git log -1 --format=%B').stdout;
  report('commit-msg adds Studio-Agent, Studio-Model and Studio-Task trailers', /Studio-Agent: bob-1/.test(body) && /Studio-Model: model-y/.test(body) && /Studio-Task: T-004/.test(body), body);
  edit(dir, 'qa/golden/example-sim-start-to-win.json', (s) => s.replace('"tick": 300', '"tick": 312'));
  git('add qa/golden/example-sim-start-to-win.json');
  const noWhy = run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m "re-record"', { STUDIO_LOCK_OWNER: 'bob-1' });
  const why = run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m "re-record" -m "Golden-Reason: the bounds fix moves the win"', { STUDIO_LOCK_OWNER: 'bob-1' });
  const gbody = run(dir, 'git log -1 --format=%B').stdout;
  report('a golden change needs a Golden-Reason, and the commit records which numbers moved', noWhy.status !== 0 && /Golden-Reason/.test(noWhy.stdout + noWhy.stderr) && why.status === 0 && /Golden-Diff: example-sim-start-to-win: tick 300 → 312/.test(gbody), noWhy.stdout + noWhy.stderr + gbody);
  fs.writeFileSync(path.join(dir, 'notes.txt'), `key ${'gsk_'}${'b'.repeat(30)}\n`);
  git('add notes.txt');
  report('pre-commit blocks a staged secret', run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m y', { STUDIO_LOCK_OWNER: 'bob-1' }).status !== 0);
  git('reset -q');
  fs.rmSync(path.join(dir, 'notes.txt'));
  fs.writeFileSync(path.join(dir, '.studio/harness-frozen'), 'test run\n');
  edit(dir, 'harness/hash.mjs', (s) => `${s}\n// tweak\n`);
  git('add harness/hash.mjs');
  const frozen = run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m z', { STUDIO_LOCK_OWNER: 'bob-1' });
  report('a frozen harness refuses commits to harness files during a test run', frozen.status !== 0 && /harness is frozen/.test(frozen.stdout + frozen.stderr), frozen.stdout + frozen.stderr);
  git('reset -q');
  fs.writeFileSync(path.join(dir, 'studio/reviews/game-note.md'), 'game work\n');
  git('add studio/reviews/game-note.md');
  report('game and studio files still commit while the harness is frozen', run(dir, 'git -c user.name=t -c user.email=t@example.com commit -q -m g', { STUDIO_LOCK_OWNER: 'bob-1' }).status === 0);
}

// Test runs: the stop switch holds every start; settings in .env reach every command.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  run(dir, 'node harness/task.mjs stop --by hatch --reason "checking costs"', env);
  const blocked = run(dir, 'node harness/task.mjs start T-001 --agent builder-1', env);
  report('while the studio is stopped no task can start', blocked.status !== 0 && /studio is stopped/.test(blocked.stderr), blocked.stdout + blocked.stderr);
  run(dir, 'node harness/task.mjs resume --by hatch', env);
  report('after resuming, tasks start again', run(dir, 'node harness/task.mjs start T-001 --agent builder-1', env).status === 0);
  const to2 = path.join(tmpRoot, `results-env-${n}`);
  fs.writeFileSync(path.join(dir, '.env'), `STUDIO_RESULTS_DIR=\nHUB_TOKEN=change-me-local-only\nSTUDIO_RESULTS_DIR=${to2}\n`);
  const fromEnv = run(dir, 'node harness/health.mjs --write', env);
  report('settings in .env reach every command, and a value added below the empty example line wins', fromEnv.status === 0 && fs.existsSync(to2), fromEnv.stdout + fromEnv.stderr);
  fs.writeFileSync(path.join(dir, '.env'), 'GEMINI_API_KEY=\r\nVERTEX_API_KEY=\r\nNVIDIA_API_KEY=\r\nXAI_API_KEY=\r\n');
  const pf = run(dir, 'node scripts/preflight.mjs --quick', env).stdout;
  report('preflight sees no keys when every key line is empty (an empty line never borrows the next)', /No router keys set/.test(pf), pf);
  fs.rmSync(path.join(dir, '.env'));
}

// A replay trace (seed, tick, actions) stops on the tick the cartridge failed on.
if (inShard()) {
  const dir = copyRepo();
  edit(dir, SIM, plantInvariant(37));
  fs.writeFileSync(path.join(dir, 'trace.json'), JSON.stringify({ seed: 1337, tick: 200, actions: [] }));
  const rep = run(dir, 'node harness/replay.mjs --trace trace.json');
  report('replaying the trace stops on tick 37', rep.status === 1 && /"failingTick": 37/.test(rep.stdout), rep.stdout);
}

// 2.28: measured tokens, Lite scope, park --until, a hand-back note that names a blocker, FIX 06, lock renewal.
if (inShard()) {
  const dir = copyRepo();
  const ev = path.join(dir, '.studio', 'events.jsonl');
  const now = Date.now();
  const at = (minAgo) => new Date(now - minAgo * 60000).toISOString();
  const lines = [
    { ts: at(30), type: 'agent.session.start', agent: 'builder-x1', model: 'claude-opus-5-5', meta: { role: 'builder', tool: 'claude' } },
    { ts: at(20), type: 'task.done', agent: 'builder-x1', task: 'T-900' },
    { ts: at(19), type: 'agent.session.end', agent: 'builder-x1', model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 200, meta: { role: 'builder', tool: 'claude', cacheRead: 50000, turns: 12 } },
    { ts: at(15), type: 'agent.session.start', agent: 'art-x1', model: 'gemini', meta: { role: 'art', tool: 'agy' } },
    { ts: at(10), type: 'agent.session.end', agent: 'art-x1', model: 'gemini', tokensIn: 0, tokensOut: 0, meta: { role: 'art', tool: 'agy' } },
  ];
  fs.appendFileSync(ev, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const tk = run(dir, 'node harness/tokens.mjs --since 5h --json');
  let t = {};
  try {
    t = JSON.parse(tk.stdout);
  } catch {}
  report('npm run tokens sums what sessions reported and lists the ones that reported nothing', t.total?.cacheRead === 50000 && t.total?.tokensIn === 1000 && t.total?.turns === 12 && t.untracked?.agy === 1 && t.byRole?.find((r) => r.name === 'builder')?.tasksDone === 1, tk.stdout + tk.stderr);
  // 2.80: the War Room's 5 h token card went with it; npm run tokens (above) is where the totals are read.
  const noFake = ['scripts/pre-compact.mjs', 'scripts/append-event.mjs'].filter((f) => /248,500|tokensSaved: \d|--tokens-saved \d|--saved \d/.test(fs.readFileSync(path.join(dir, f), 'utf8')));
  report('no made-up token numbers are left in the scripts', noFake.length === 0, noFake.join(', '));

  // Lite scope: 6 gates, AGENTS.lite.md, ten commands.
  run(dir, 'node harness/mode.mjs scope lite --by hatch');
  const lite = run(dir, 'node scripts/run-gates.mjs --only purity,isolation');
  const help = run(dir, 'node harness/help.mjs');
  const claudeMd = fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8');
  report('Lite scope: CLAUDE.md loads AGENTS.lite.md, help shows ten commands', /@AGENTS\.lite\.md/.test(claudeMd) && !/@AGENTS\.md/.test(claudeMd) && (help.stdout.match(/npm(\.cmd)? run /g) || []).length <= 12 && lite.status === 0, claudeMd + help.stdout);
  report('AGENTS.lite.md stays short (under 1k tokens)', fs.statSync(path.join(dir, 'AGENTS.lite.md')).size < 4000, String(fs.statSync(path.join(dir, 'AGENTS.lite.md')).size));
  run(dir, 'node harness/mode.mjs scope full --by hatch');
  report('Full scope puts AGENTS.md back in CLAUDE.md', /@AGENTS\.md/.test(fs.readFileSync(path.join(dir, 'CLAUDE.md'), 'utf8')));

  // park --until: a park that ends by itself.
  const add = (title) => (run(dir, `node harness/task.mjs add "${title}" --role builder --priority P2`).stdout.match(/T-\d+/) || [])[0];
  const a = add('Park test A');
  const b = add('Park test B');
  run(dir, `node harness/task.mjs park ${a} --by hatch --why "wait" --until ${new Date(now - 60000).toISOString()}`);
  run(dir, `node harness/task.mjs park ${b} --by hatch --why "wait" --until phase:9`);
  const holds = run(dir, `node -e "import('./harness/task-hold.mjs').then(async (h)=>{const {parseNextQueue}=await import('./harness/task.mjs');const q=parseNextQueue();console.log(JSON.stringify([h.holdReason('${a}',q),h.holdReason('${b}',q)]))})"`);
  let hr = [];
  try {
    hr = JSON.parse(holds.stdout.trim().split('\n').pop());
  } catch {}
  report('a park with --until ends by itself (a time passed), and holds until its phase opens', hr[0] === null && /parked by hatch/.test(hr[1] || ''), holds.stdout + holds.stderr);

  // A hand-back note that names a blocker holds the task until the blocker is done.
  const c = add('Blocked test C');
  run(dir, `node harness/task.mjs start ${c} --agent sel-w1`, { STUDIO_LOCK_OWNER: 'sel-w1' });
  const p = run(dir, `node harness/task.mjs pause ${c} --agent sel-w1 --note "blocked by ${a}: needs its floor first"`, { STUDIO_LOCK_OWNER: 'sel-w1' });
  report('"blocked by T-x" in a hand-back note holds the task until T-x is done', /held until/.test(p.stdout) && (JSON.parse(fs.readFileSync(path.join(dir, 'studio/task-holds.json'), 'utf8')).tasks?.[c]?.after || []).includes(a), p.stdout + p.stderr);
  const p2 = run(dir, `node harness/task.mjs pause ${c} --agent sel-w1`, { STUDIO_LOCK_OWNER: 'sel-w1' });
  report('pause says why when the task is not in progress', p2.status === 1 && /already in the queue/.test(p2.stderr), p2.stderr);

  // FIX 06: a same-family note that says it isn't an approval is moved and owed, not a red gate.
  fs.mkdirSync(path.join(dir, 'studio/reviews'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio/reviews/2026-10-21-T-166.md'), '# Review T-166\nmodel-family: claude-opus-5-5\nimplementer-family: claude-opus-5-5\nThis note is not a cross-family approval.\n');
  const before = run(dir, 'node scripts/check-reviewer.mjs');
  run(dir, 'node scripts/preflight.mjs --fix --quick');
  const after = run(dir, 'node scripts/check-reviewer.mjs');
  const owed = fs.existsSync(path.join(dir, 'studio/reviews/OWED.json')) ? fs.readFileSync(path.join(dir, 'studio/reviews/OWED.json'), 'utf8') : '';
  report('FIX 06: preflight --fix moves a self-declared same-family note and records the review as owed', before.status === 1 && /preflight -- --fix/.test(before.stderr) && after.status === 0 && fs.existsSync(path.join(dir, 'studio/reviews/same-family/2026-10-21-T-166.md')) && /T-166/.test(owed), before.stderr + after.stdout + after.stderr + owed);

  // The heartbeat renews claims.
  const lk = run(dir, `node -e "import('./harness/lock.mjs').then(m=>{m.claim('path:game/x','sel-r1',60);const n=m.renewOwner('sel-r1',3600);console.log(n, m.listLocks().find(l=>l.owner==='sel-r1').expiresAt)})"`);
  const [n, exp] = lk.stdout.trim().split(' ');
  report('the heartbeat renews an agent\'s claims', n === '1' && Date.parse(exp) > now + 50 * 60000, lk.stdout + lk.stderr);
}

// 2.29: one working copy per lane. An agent with a code lane works in .lanes/<agent> on its own branch;
// task done adds its commits to the studio's branch; a hand-back keeps its commits for the next agent.
if (inShard()) {
  const dir = copyRepo();
  const g = (cmd) => run(dir, `git -c user.email=t@t -c user.name=t ${cmd}`);
  g('init -q -b main');
  g('add -A');
  g('commit -qm base');
  const support = run(dir, `node -e "import('./harness/worktree.mjs').then(m=>console.log(JSON.stringify(m.worktreeSupport())))"`);
  if (!/"ok":true/.test(support.stdout)) {
    report('lane copies: skipped, this machine can\'t make them', true, support.stdout);
  } else {
    const agentJs = (quit, noDone = false) => `import { spawnSync } from 'node:child_process';\nimport fs from 'node:fs';\nconst [task, agent] = process.argv.slice(2);\nconst sh = (cmd) => { const r = spawnSync(cmd, { shell: true, encoding: 'utf8' }); console.log('$ ' + cmd + '\\n' + r.stdout + r.stderr + '[exit ' + r.status + ']'); return r; };\nconsole.log('cwd ' + process.cwd());\nsh('node harness/task.mjs start ' + task + ' --agent ' + agent);\nfs.appendFileSync('cartridges/example-sim/index.mjs', '\\n// ' + agent + '\\n');\nsh('git status --porcelain');\nsh('git -c user.email=a@b -c user.name=' + agent + ' commit -qam "' + task + ': ' + agent + '"');\n${quit ? "fs.appendFileSync('cartridges/example-sim/index.mjs', '\\n// uncommitted\\n');" : noDone ? "sh('node scripts/run-gates.mjs');" : "sh('node scripts/run-gates.mjs');\nsh('node harness/task.mjs done ' + task + ' --agent ' + agent);"}\n`;
    fs.writeFileSync(path.join(tmpRoot, 'lane-agent.mjs'), agentJs(false));
    fs.writeFileSync(path.join(tmpRoot, 'lane-quit.mjs'), agentJs(true));
    fs.writeFileSync(path.join(tmpRoot, 'lane-nodone.mjs'), agentJs(false, true));
    const add = (title) => (run(dir, `node harness/task.mjs add "${title}" --role builder --priority P1 --lane cartridges/example-sim`).stdout.match(/"id": "(T-\d+)"/) || [])[1];
    const t1 = add('Lane copy one');
    const t2 = add('Lane copy two');
    const t3 = add('Lane copy three');
    g('commit -qam board');
    // 2.78.2: these checks are about lane copies with the inline task done (STUDIO_DONE_QUEUE=0); the queued path is checked in selftest-2782a.
    const start = (task, agent, script) => run(dir, `node harness/agent.mjs start --attach --role builder --agent ${agent} --task ${task} --lane cartridges/example-sim`, { STUDIO_DONE_QUEUE: '0', STUDIO_BUILDER_CMD: `node "${path.join(tmpRoot, script)}" {task} {agent}` });
    start(t1, 'lane-a1', 'lane-agent.mjs');
    const logA = fs.readFileSync(path.join(dir, '.studio/agents/lane-a1.log'), 'utf8');
    const mainLog = g('log --oneline').stdout;
    const statusInCopy = (logA.split('$ git status --porcelain\n')[1] || '').split('[exit')[0].trim();
    report('an agent with a code lane works in its own copy, and its git status shows only its own change', /[\\/]\.lanes[\\/]lane-a1/.test(logA) && statusInCopy === 'M cartridges/example-sim/index.mjs', logA.slice(0, 1500));
    report('task done in a copy adds its commit to the studio\'s branch, and the copy and its branch are removed', new RegExp(`${t1}: lane-a1`).test(mainLog) && /- \[x\] \*\*/.test(fs.readFileSync(path.join(dir, 'studio/DONE.md'), 'utf8')) && !fs.existsSync(path.join(dir, '.lanes/lane-a1')) && !/lane\/lane-a1/.test(g('branch').stdout), mainLog + g('branch').stdout + logA.slice(-1500));
    start(t2, 'lane-b1', 'lane-quit.mjs');
    const hand = fs.existsSync(path.join(dir, `studio/handoffs/${t2}.md`)) ? fs.readFileSync(path.join(dir, `studio/handoffs/${t2}.md`), 'utf8') : '';
    report('a session that quits in its copy keeps its commits on its branch and saves what it hadn\'t committed', /not yet in the studio's branch are on lane\/lane-b1/.test(hand) && fs.existsSync(path.join(dir, `.studio/wip/${t2}-lane-b1.patch`)) && /lane\/lane-b1/.test(g('branch').stdout) && !fs.existsSync(path.join(dir, '.lanes/lane-b1')), hand + g('branch').stdout);
    start(t2, 'lane-c1', 'lane-agent.mjs');
    const mainLog2 = g('log --oneline').stdout;
    start(t3, 'lane-d1', 'lane-nodone.mjs');
    const endD = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').split('\n').filter((l) => /agent\.session\.end/.test(l) && /lane-d1/.test(l)).pop() || '';
    report('an agent that committed and verified but never called task done: the launcher closes the task once its check passes', new RegExp(`${t3}: lane-d1`).test(g('log --oneline').stdout) && /the launcher closed its task/.test(endD) && fs.readFileSync(path.join(dir, 'studio/DONE.md'), 'utf8').includes(`- [x] **${t3}**`), endD + g('log --oneline').stdout);
    report('the next agent\'s copy gets the earlier commits merged in, and done adds both; no lane branches are left', new RegExp(`${t2}: lane-b1`).test(mainLog2) && new RegExp(`${t2}: lane-c1`).test(mainLog2) && !/lane\//.test(g('branch').stdout) && !g('status --porcelain').stdout.split('\n').some((l) => /\.lanes/.test(l)), mainLog2 + g('branch').stdout + fs.readFileSync(path.join(dir, '.studio/agents/lane-c1.log'), 'utf8').slice(-1500));
  }
}

// 2.29: npm run map -- find answers in one call; the size ratchet refuses growth past the limit.
if (inShard()) {
  const dir = copyRepo();
  // The parser is the harness's typescript dev dependency; the copies don't carry node_modules.
  const noParser = run(dir, 'node harness/map.mjs find spawnCost');
  report('without typescript, map find says it can\'t read the code instead of finding nothing', noParser.status === 1 && /typescript package isn't installed/.test(noParser.stderr), noParser.stdout + noParser.stderr);
  if (fs.existsSync(path.join(root, 'node_modules', 'typescript'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const f = run(dir, 'node harness/map.mjs find spawnCost');
  report('map find gives the file and line of a TUNING key in one call', /cartridges\/example-sim\/index\.mjs:\d+\s+TUNING\.spawnCost\b/.test(f.stdout), f.stdout + f.stderr);
  const g = (cmd) => run(dir, `git -c user.email=t@t -c user.name=t ${cmd}`);
  const body = (n, ret = 0) => `export function big() {\n${Array.from({ length: n }, (_, i) => `  const v${i} = ${i};`).join('\n')}\n  return ${ret};\n}\n`;
  fs.mkdirSync(path.join(dir, 'game/sz/src'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'game/sz/src/a.js'), body(90));
  const gate = run(dir, 'node scripts/check-function-size.mjs');
  report('the function-size check names a game function over 80 lines', gate.status === 1 && /game\/sz\/src\/a\.js:1 big\(\): 9\d lines/.test(gate.stdout), gate.stdout + gate.stderr);
  g('init -q -b main');
  g('add -A');
  g('commit -qm base');
  const add = (title) => (run(dir, `node harness/task.mjs add "${title}" --role builder --priority P1`).stdout.match(/"id": "(T-\d+)"/) || [])[1];
  const t = add('Size ratchet');
  run(dir, `node harness/task.mjs start ${t} --agent sz-1`, { STUDIO_LOCK_OWNER: 'sz-1' });
  const growth = () => run(dir, `node -e "import('./harness/done-check.mjs').then(m=>console.log(JSON.stringify(m.sizeGrowth('${t}', ['game/sz/src/a.js']))))"`).stdout.trim();
  fs.writeFileSync(path.join(dir, 'game/sz/src/a.js'), body(90, 1));
  const edited = growth();
  fs.writeFileSync(path.join(dir, 'game/sz/src/a.js'), body(95, 1));
  const grown = growth();
  report('the size ratchet lets an edit inside an over-limit function through, and refuses one that makes it bigger', edited === '[]' && /big\(\) is 9\d lines \(was 9\d\)/.test(grown), `${edited}\n${grown}`);
}

// 2.29.2: refresh context by default, cache reads in the budget, a daily cap by default, per-role model
// warning, the cheat sheet check. Each module is exercised in a copy; the launcher end to end with a fake agent.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p2292-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  const asst = (id, inp, cache) => JSON.stringify({ type: 'assistant', message: { id, usage: { input_tokens: inp, cache_read_input_tokens: cache, cache_creation_input_tokens: 0 } } });
  const sc = probe(`import * as m from ${u('harness/session-cap.mjs')};
const log = [${JSON.stringify(asst('a', 10, 1000))}, ${JSON.stringify(asst('a', 10, 1000))}, ${JSON.stringify(asst('b', 20, 130000))}].join('\\n');
const lim = m.sessionLimits({});
const out = { p: m.sessionProgress(log), lim, ok: m.refreshState({ turns: 10, context: 50000 }, null, lim).state, due: m.refreshState({ turns: 41, context: 1 }, null, lim), exc: m.refreshState({ turns: 41, context: 1 }, { exception: { why: 'x' } }, lim), late: m.refreshState({ turns: 61, context: 1 }, null, lim), ctx: m.refreshState({ turns: 5, context: 165000 }, { exception: { why: 'x' } }, lim) };
console.log(JSON.stringify(out));`);
  report('session progress: turns by message id and context from the last usage (input + cache)', sc.p?.turns === 2 && sc.p?.context === 130020, JSON.stringify(sc));
  report('refresh point: 40 turns or 120k tokens by default; past it the state is due, or exception when flagged', sc.lim?.turns === 40 && sc.lim?.context === 120000 && sc.lim?.ceilingTurns === 80 && sc.ok === 'ok' && sc.due?.state === 'due' && sc.exc?.state === 'exception', JSON.stringify(sc));
  report('a flagged agent owes a check at the refresh point and every 20 turns / 40k tokens; an unflagged one a step later', sc.exc?.checkDue === true && sc.due?.checkDue === false && sc.late?.checksOwed === 1 && sc.ctx?.checksOwed === 2, JSON.stringify(sc));
  const hb = probe(`import * as m from ${u('harness/session-cap.mjs')};
import fs from 'node:fs';
const log = Array.from({ length: 45 }, (_, i) => JSON.stringify({ type: 'assistant', message: { id: 'm' + i, usage: { input_tokens: 5, cache_read_input_tokens: 1000 * i, cache_creation_input_tokens: 0 } } })).join('\\n');
const a = m.heartbeatCheck('hb-1', { log, model: 'claude-opus-5-5', task: 'T-1' });
const b = m.heartbeatCheck('hb-1', { log, model: 'claude-opus-5-5', task: 'T-1' });
m.flagException('hb-1', 'seed 7 tick 300 desyncs');
const c = m.heartbeatCheck('hb-1', { log, model: 'claude-opus-5-5', task: 'T-1' });
const ev = fs.readFileSync('.studio/events.jsonl', 'utf8').split('\\n').filter(Boolean).map((l) => JSON.parse(l));
m.recordCheck('hb-1', 'continue', { by: 'producer-1' });
console.log(JSON.stringify({ a: a.state, c: c.state, due: ev.filter((e) => e.type === 'agent.refresh.due').length, exc: ev.filter((e) => e.type === 'agent.refresh.exception').length, cards: ev.filter((e) => e.type === 'agent.ask' && /Check hb-1/.test(e.msg)).map((e) => e.msg), board: m.refreshBoard() }));`);
  report('the heartbeat marks a session past 40 turns as due once, and a flagged one gets one check card naming the model', hb.a === 'due' && hb.c === 'exception' && hb.due === 1 && hb.exc === 1 && hb.cards?.length === 1 && /claude-opus-5-5/.test(hb.cards[0]) && hb.board?.[0]?.checks?.length === 1 && hb.board[0].checks[0].decision === 'continue', JSON.stringify(hb).slice(0, 1500));
  const argv = probe(`import { toolCommand } from ${u('harness/agent.mjs')};
console.log(JSON.stringify(toolCommand('claude', { model: 'claude-sonnet-5-5', prompt: 'x' }).argv));`);
  const argvOff = probe(`import { toolCommand } from ${u('harness/agent.mjs')};
console.log(JSON.stringify(toolCommand('claude', { model: 'claude-sonnet-5-5', prompt: 'x' }).argv));`, { STUDIO_SESSION_CEILING_TURNS: '0' });
  report('Claude Code sessions get --max-turns at the ceiling (80), and 0 turns it off', Array.isArray(argv) && argv.join(' ').includes('--max-turns 80') && Array.isArray(argvOff) && !argvOff.includes('--max-turns'), JSON.stringify({ argv, argvOff }));
  const rule = probe(`import { refreshRule } from ${u('harness/agent.mjs')};
import { kickoff } from ${u('harness/kickoff.mjs')};
console.log(JSON.stringify({ rule: refreshRule({ oneTask: true, task: 'T-9' }), prod: kickoff({ role: 'producer', agent: 'producer-1', model: 'm' }), dir: kickoff({ role: 'director', agent: 'director-1', model: 'm' }) }));`);
  report('the kickoff gives launched sessions the hand-on rule: one task, the files are the memory, the launcher ends a session at the ceiling (80 turns), the hand-back template, the exception; 2.81: no token budget for the agent to manage (the limits are the launcher\'s)', /one task/.test(rule.rule || '') && /files are the memory/.test(rule.rule || '') && /ends a session at 80 turns/.test(rule.rule || '') && !/tokens of context|k tokens/.test(rule.rule || '') && /task\.mjs pause T-9 --note "Done:/.test(rule.rule || '') && /session -- exception/.test(rule.rule || ''), String(rule.rule || JSON.stringify(rule)));
  report('the Producer attaches cheat sheet tricks before handing out a task, and the Director checks the sheet for the next work', /producer-playbook/.test(rule.prod || '') && /cheatsheet -- attach <ID>/.test(fs.readFileSync(path.join(dir, '.claude/skills/producer-playbook/SKILL.md'), 'utf8')) && /cheatsheet -- match/.test(rule.dir || ''), '');
  // Budget: cache reads count, weighted; the daily cap has a default.
  const bud = probe(`import * as b from ${u('harness/budget.mjs')};
import { spentToday } from ${u('harness/agent.mjs')};
const ts = new Date().toISOString();
const ev = [{ type: 'agent.session.end', ts, model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 500, meta: { tool: 'claude', cacheRead: 100000 } }];
console.log(JSON.stringify({ used: b.usedSince('claude', 0, ev), w: b.cacheReadWeight(), cap: b.dailyCap({}), off: b.dailyCap({ STUDIO_DAILY_TOKEN_CAP: 'off' }), zero: b.dailyCap({ STUDIO_DAILY_TOKEN_CAP: '0' }), set: b.dailyCap({ STUDIO_DAILY_TOKEN_CAP: '1234' }), today: spentToday(Date.now(), ev), cache: b.cacheSince('claude', 0, ev) }));`);
  report('the budget meter counts cache reads at 0.1x by default (1,000 in + 500 out + 100,000 cache reads = 11,500)', bud.used === 11500 && bud.w === 0.1 && bud.cache?.cacheRead === 100000 && bud.cache?.models?.[0] === 'claude-opus-5-5', JSON.stringify(bud));
  report('the daily token cap defaults to 50M counted tokens; off and 0 turn it off; a number sets it; the launcher counts cache reads', bud.cap === 50000000 && bud.off === 0 && bud.zero === 0 && bud.set === 1234 && bud.today?.used === 11500, JSON.stringify(bud));
  const w2 = probe(`import * as b from ${u('harness/budget.mjs')};
console.log(JSON.stringify({ used: b.usedSince('claude', 0, [{ type: 'agent.session.end', ts: new Date().toISOString(), tokensIn: 0, tokensOut: 0, meta: { tool: 'claude', cacheRead: 1000 } }]) }));`, { STUDIO_CACHE_READ_WEIGHT: '0.5' });
  report('STUDIO_CACHE_READ_WEIGHT sets the cache-read weight', w2.used === 500, JSON.stringify(w2));
  // Per-role models: a warning, never a block.
  const mw = probe(`import * as m from ${u('harness/model-tiers.mjs')};
const top = { STUDIO_AGENT_MODEL: 'claude-opus-5-5' };
const mixed = { STUDIO_AGENT_MODEL: 'claude-opus-5-5', STUDIO_BUILDER_MODEL: 'claude-sonnet-5-5' };
const before = m.modelWarning(top, []);
m.acceptModelWarning('dev', top);
const after = m.modelWarning(top, []);
const changed = m.modelWarning({ STUDIO_AGENT_MODEL: 'gpt-5' }, []);
console.log(JSON.stringify({ before: before.show, roles: before.roles.length, after: after.show, acceptedBy: after.accepted?.by, mixed: m.modelWarning(mixed, []).allTop, changed: changed.show, tiers: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-4-5', 'gemini-2.5-pro', 'gemini-2.5-flash', 'gpt-5-mini'].map(m.tierOf) }));`);
  report('top-tier models on every role show the warning; accepting hides it until the models change; a mid-tier builder never shows it', mw.before === true && mw.roles >= 2 && mw.after === false && mw.acceptedBy === 'dev' && mw.mixed === false && mw.changed === true, JSON.stringify(mw));
  report('model tiers: opus and gemini pro top, sonnet and gpt mini mid, haiku and flash cheap', JSON.stringify(mw.tiers) === JSON.stringify(['top', 'mid', 'cheap', 'top', 'cheap', 'mid']), JSON.stringify(mw.tiers));
  const startTop = run(dir, 'node harness/agent.mjs start --attach --role builder --agent mw-1 --task T-999', { STUDIO_AGENT_MODEL: 'claude-opus-5-5', STUDIO_BUILDER_CMD: 'node -e "process.exit(0)"' });
  report('the warning never blocks: an agent on the top tier still starts', !/Not started/.test(startTop.stdout + startTop.stderr) && fs.existsSync(path.join(dir, '.studio/agents/mw-1.json')), startTop.stdout + startTop.stderr);
  // Cheat sheet: at most 3 matching tricks, attached to the brief.
  const cs = probe(`import * as c from ${u('harness/cheatsheet.mjs')};
console.log(JSON.stringify({ n: c.readCheatsheet().length, m: c.matchTricks('Add Godot unit tests for the elevator'), none: c.matchTricks('zzzz qqqq') }));`);
  report('studio/CHEATSHEET.md parses, stays under 150 lines, and a Godot test task matches at most 3 tricks including Gut', cs.n > 20 && fs.readFileSync(path.join(dir, 'studio/CHEATSHEET.md'), 'utf8').split('\n').length < 150 && cs.m?.length === 3 && cs.m.some((t) => /bitwes\/Gut/.test(t.text)) && cs.none?.length === 0, JSON.stringify(cs).slice(0, 1500));
  const tid = (run(dir, 'node harness/task.mjs add "Godot unit tests for the elevator" --role builder --priority P1').stdout.match(/"id": "(T-\d+)"/) || [])[1];
  const att = run(dir, `node harness/cheatsheet.mjs attach ${tid} --by producer-1`);
  fs.mkdirSync(path.join(dir, 'studio/handoffs'), { recursive: true });
  fs.writeFileSync(path.join(dir, `studio/handoffs/${tid}.md`), `# Handoff ${tid}\n\nOLDEST-NOTE ${'x'.repeat(5000)}\nNEWEST-NOTE: next step is the elevator test\n`);
  const brief = run(dir, `node harness/focus.mjs ${tid}`).stdout;
  report('cheatsheet attach puts the tricks in the task\'s brief as pre-approved, by whoever assigned it', att.status === 0 && /bitwes\/Gut/.test(att.stdout) && /## Pre-approved tricks for this task \(studio\/CHEATSHEET\.md, approved by producer-1\)/.test(brief) && /without asking\. Anything not listed here follows the normal approval rules/.test(brief) && /C-\d+ .*bitwes\/Gut/.test(brief), att.stdout + att.stderr + brief.slice(0, 2000));
  const pre = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.type === 'cheatsheet.preapproved' && e.task === tid).pop();
  report('the pre-approval is recorded: task id, trick ids, approved_by', pre?.meta?.task === tid && pre.meta.approved_by === 'producer-1' && pre.meta.tricks?.length >= 1 && pre.meta.tricks.length <= 3 && pre.meta.tricks.every((x) => /^C-\d+$/.test(x)), JSON.stringify(pre));
  const dm = probe(`import * as c from ${u('harness/cheatsheet.mjs')};
console.log(JSON.stringify({ dir: c.matchTricks('queue the next tasks with dependencies, split by size, one lane each', { forRole: 'director' }), work: c.matchTricks('queue the next tasks with dependencies, split by size, one lane each'), ids: c.readCheatsheet().map((e) => e.id) }));`);
  report('the cheat sheet has a director section (dependencies, size-3 split, one owner per lane) that only the Director and Producer get', dm.dir?.length === 3 && dm.dir.every((t) => t.tags.includes('director')) && (dm.work || []).every((t) => !t.tags.includes('director')) && dm.ids?.every(Boolean) && new Set(dm.ids).size === dm.ids.length, JSON.stringify(dm).slice(0, 1500));
  report('the Director consults its cheat sheet section when planning, and agents are told attached tricks are pre-approved', /match "<what you are planning>" --for director/.test(rule.dir || '') && /--for director/.test(rule.prod || '') && /pre-approved/.test(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8')), '');
  report('the brief carries the newest 3k characters of the hand-back notes, not all of them', /NEWEST-NOTE/.test(brief) && !/OLDEST-NOTE/.test(brief) && /Older notes in studio\/handoffs/.test(brief), brief.slice(0, 600));
  // The launcher end to end: a session that hits the turn ceiling is a refresh, not a failure.
  const tr = (run(dir, 'node harness/task.mjs add "Refresh me" --role builder --priority P1').stdout.match(/"id": "(T-\d+)"/) || [])[1];
  const fake = path.join(tmpRoot, 'fake-capped.mjs');
  fs.writeFileSync(fake, `import { spawnSync } from 'node:child_process';\nimport fs from 'node:fs';\nconst [task, agent] = process.argv.slice(2);\nspawnSync('node harness/task.mjs start ' + task + ' --agent ' + agent, { shell: true });\nconst n = Number(fs.existsSync('.studio/fake-runs') ? fs.readFileSync('.studio/fake-runs', 'utf8') : 0) + 1;\nfs.writeFileSync('.studio/fake-runs', String(n));\nif (n === 1) { console.log(JSON.stringify({ type: 'result', subtype: 'error_max_turns', is_error: true, num_turns: 80, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 9000 } })); process.exit(1); }\nspawnSync('node harness/task.mjs pause ' + task + ' --agent ' + agent + ' --note "second session"', { shell: true });\nconsole.log(JSON.stringify({ type: 'result', subtype: 'success', num_turns: 3, usage: { input_tokens: 1, output_tokens: 1 } }));\n`);
  const cap = run(dir, `node harness/agent.mjs start --attach --role builder --agent rf-1 --task ${tr} --one-task`, { STUDIO_BUILDER_CMD: `node "${fake}" {task} {agent}`, STUDIO_REFRESH_RELAUNCH: '1', STUDIO_LOOP_HANDBACKS: '1' });
  const evs = fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const ends = evs.filter((e) => e.type === 'agent.session.end' && e.agent === 'rf-1');
  const hand = fs.existsSync(path.join(dir, `studio/handoffs/${tr}.md`)) ? fs.readFileSync(path.join(dir, `studio/handoffs/${tr}.md`), 'utf8') : '';
  report('a session that reaches the turn ceiling hands off: no failure (3.51 (e): status warn, meta.capped), a refresh note, and a fresh session on the same task at once', ends.length === 2 && ends[0].status === 'warn' && ends[0].meta?.capped === true && ends[0].meta?.refreshed === true && /refreshed/.test(hand) && evs.some((e) => e.type === 'agent.refresh' && e.task === tr) && fs.readFileSync(path.join(dir, '.studio/fake-runs'), 'utf8') === '2', JSON.stringify(ends).slice(0, 1500) + cap.stdout + cap.stderr + hand);
  report('a refresh hand-back never parks the task as looping', !evs.some((e) => e.type === 'task.hold' && e.task === tr && /Parked/.test(e.msg || '')), JSON.stringify(evs.filter((e) => e.task === tr).map((e) => e.type)));
}

// 2.30a: intent cards and task origin, the dev's yes, phase override, owned waits, phrase scope checks,
// drop/reorder, quota accuracy, the watchdog, the Arcade's what-changed, ccusage. Each in a copy.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p230a-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  // J2: origin tags; an agent's mechanic waits for the dev's yes; other agent work doesn't.
  const add = (args, env = {}) => run(dir, `node harness/task.mjs add ${args}`, env);
  const a1 = add('"Add sprint and jump" --origin dev --asked "add sprint/jump" --infra');
  // 2.30d (#6): a builder's add waits on the proposed list until the Producer promotes it; the origin rules still apply after.
  add('"Add a double jump mechanic" --infra --why "players asked for air control"', { STUDIO_LOCK_OWNER: 'builder-2' });
  add('"Tidy the HUD labels" --infra --why "labels overlap at 1280px"', { STUDIO_LOCK_OWNER: 'builder-2' });
  run(dir, 'node harness/task.mjs promote --all --by producer-1');
  const j = (r) => { try { return JSON.parse(r.stdout); } catch { return {}; } };
  const bl = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  const idOf = (title) => (bl.split('\n').find((l) => l.includes(title))?.match(/\*\*(T-\d+)\*\*/) || [])[1];
  const [t1, t2, t3] = [j(a1), { id: idOf('double jump') }, { id: idOf('Tidy the HUD') }];
  const a2 = { stderr: '' };
  const hold = probe(`import { holdReason, holdOwner } from ${u('harness/task-hold.mjs')};
import { parseNextQueue } from ${u('harness/task.mjs')};
const q = parseNextQueue();
console.log(JSON.stringify({ h1: holdReason('${t1.id}', q), h2: holdOwner('${t2.id}', q), h3: holdReason('${t3.id}', q) }));`);
  const ev = () => fs.readFileSync(path.join(dir, '.studio', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const origins = Object.fromEntries(ev().filter((e) => e.type === 'task.added').map((e) => [e.task, e.meta?.origin]));
  report('every task is tagged dev-asked or agent-proposed; an agent-proposed mechanic waits on the dev, other agent work starts', origins[t1.id] === 'dev-asked' && origins[t2.id] === 'agent-proposed' && origins[t3.id] === 'agent-proposed' && !hold.h1 && hold.h2?.owner === 'the dev' && /yes/.test(hold.h2?.why || '') && !hold.h3, JSON.stringify({ origins, hold, a2: a2.stderr }));
  const noAgent = run(dir, `node harness/task.mjs yes ${t2.id} --by builder-2`);
  const relayNo = run(dir, `node harness/task.mjs yes ${t2.id} --by trever`, { STUDIO_LOCK_OWNER: 'producer-1' });
  const yes = run(dir, `node harness/task.mjs yes ${t2.id} --by trever`);
  const after = probe(`import { holdReason } from ${u('harness/task-hold.mjs')};
import { parseNextQueue } from ${u('harness/task.mjs')};
console.log(JSON.stringify({ h: holdReason('${t2.id}', parseNextQueue()) }));`);
  report('only the dev says yes (an agent name is refused, a relay needs their words and where); then the task can start', noAgent.status !== 0 && relayNo.status !== 0 && /own words/.test(relayNo.stderr) && yes.status === 0 && !after.h && ev().some((e) => e.type === 'task.dev_yes' && e.task === t2.id), JSON.stringify({ noAgent: noAgent.stderr, relayNo: relayNo.stderr, yes: yes.stdout + yes.stderr, after }));
  const echo = run(dir, `node harness/intent.mjs echo --asked "add sprint/jump" --wont "stamina, camera" --tasks ${t1.id} --by producer-1`);
  const conf = run(dir, 'node harness/intent.mjs confirm E-001 --by trever');
  const list = run(dir, 'node harness/intent.mjs list');
  report('the intent card says "You asked for: X. I will NOT change: Y." and one confirm by the dev closes it', /You asked for: add sprint\/jump\. I will NOT change: stamina, camera\./.test(echo.stdout) && conf.status === 0 && /E-001 confirmed by trever/.test(list.stdout) && ev().some((e) => e.type === 'intent.echo') && ev().some((e) => e.type === 'intent.confirmed'), echo.stdout + echo.stderr + conf.stderr + list.stdout);
  // J11: drop and reorder; phrase scope checks.
  const re = run(dir, `node harness/task.mjs reorder ${t3.id} --to top --by producer-1`);
  const order = probe(`import { parseNextQueue } from ${u('harness/task.mjs')};
console.log(JSON.stringify(parseNextQueue().backlog.map((t) => t.id)));`);
  const dropNo = run(dir, `node harness/task.mjs drop ${t1.id} --by producer-1`);
  const drop = run(dir, `node harness/task.mjs drop ${t1.id} --why "the dev said not now" --by producer-1`);
  const order2 = probe(`import { parseNextQueue } from ${u('harness/task.mjs')};
console.log(JSON.stringify(parseNextQueue().backlog.map((t) => t.id)));`);
  report('task reorder moves a waiting task; task drop needs a why, takes it off the queue and logs it', re.status === 0 && order[0] === t3.id && dropNo.status !== 0 && drop.status === 0 && !order2.includes(t1.id) && ev().some((e) => e.type === 'task.dropped' && /not now/.test(e.msg)), JSON.stringify({ order, order2, re: re.stderr, drop: drop.stderr }));
  const scope = probe(`import { crossedLayersIn } from ${u('harness/bible.mjs')};
const b = { layers: { unlocks: { answer: 'no' }, 'npc-needs': { answer: 'no' }, 'tech-tree': { answer: 'no' } } };
const ids = (t) => crossedLayersIn(t, b).map((l) => l.id);
console.log(JSON.stringify({ lic: ids('Fix the licence text in the credits'), mood: ids('Warm mood lighting on the dock'), sys: ids('Add a licence system for boats'), meter: ids('Crew mood meter'), tree: ids('Show the tech tree') }));`);
  report('scope checks match phrases: "licence text" and "mood lighting" pass; "add a licence system", "mood meter", "tech tree" are caught', !scope.lic?.length && !scope.mood?.length && scope.sys?.includes('unlocks') && scope.meter?.includes('npc-needs') && scope.tree?.includes('tech-tree'), JSON.stringify(scope));
  // J3: the dev's "do it now" opens the gate past an unfinished exit list and logs the risk.
  fs.mkdirSync(path.join(dir, 'studio', 'bible'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio', 'bible', 'bible.json'), JSON.stringify({ version: 1, answers: {}, pillars: [], phases: { 1: {}, 2: {}, 3: {} }, layers: {}, signed: { by: 'trever', at: new Date().toISOString() }, phase: { open: 1, history: [{ phase: 1, at: new Date().toISOString(), by: 'trever', reason: 'Bible signed' }] } }));
  fs.writeFileSync(path.join(dir, 'studio', 'bible', 'PHASE-1-EXIT.md'), '- [ ] floors 1-3 playable\n');
  const gated = run(dir, 'node harness/bible.mjs phase open 2 --by trever');
  const agentNow = run(dir, 'node harness/bible.mjs phase open 2 --now "port to Godot now" --by builder-1');
  const now2 = run(dir, 'node harness/bible.mjs phase open 2 --now "start Phase 2 now" --by trever');
  const bj = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'bible', 'bible.json'), 'utf8'));
  const ov = ev().find((e) => e.type === 'bible.phase_override');
  report('the dev\'s "do it now" opens the phase gate at once (an agent can\'t), and the risk it skipped is in the event log', gated.status !== 0 && agentNow.status !== 0 && now2.status === 0 && bj.phase.open === 2 && ov?.meta?.risk?.length >= 1 && /Risk taken/.test(ov.msg) && /start Phase 2 now/.test(bj.phase.history.at(-1).reason), JSON.stringify({ gated: gated.stderr, agentNow: agentNow.stderr, now2: now2.stdout + now2.stderr, ov }));
  // J12: the false limit path. A killed session whose last lines are its own transcript quoting a limit.
  const pt = probe(`import { providerTrouble } from ${u('harness/agent.mjs')};
import { limitLine } from ${u('harness/budget.mjs')};
const said = JSON.stringify({ type: 'user', message: { content: [{ type: 'tool_result', content: 'Error: usage limit reached (429) in the selftest fixture' }] } });
const real = 'Error: Claude AI usage limit reached|1792700000';
console.log(JSON.stringify({ transcript: providerTrouble([said, said].join('\\n'), 143), real: providerTrouble(real, 1)?.kind, review: limitLine('', 'The review: the quota code reads the rate limit wrong.', 0), reviewFail: limitLine('', 'This change touches the quota check.', 1), probe: limitLine('Error: 429 Too Many Requests', '', 1) }));`);
  report('quota stops are real: a transcript quoting "usage limit reached" or a review mentioning quota marks nothing; the provider\'s own 429 does', pt.transcript === null && pt.real === 'quota' && pt.review === null && pt.reviewFail === null && /429/.test(pt.probe || ''), JSON.stringify(pt));
  const mark = probe(`import * as b from ${u('harness/budget.mjs')};
import { emitEvent } from ${u('harness/event.mjs')};
emitEvent({ type: 'agent.session.end', agent: 'b-1', model: 'claude-opus-5-5', tokensIn: 1000, tokensOut: 1000, meta: { tool: 'claude', cacheRead: 10000 } });
const m = b.markExhausted('claude', 'Error: usage limit reached, resets 5pm');
console.log(JSON.stringify({ m, text: b.budgetStatus().find((s) => s.tool === 'claude')?.text }));`);
  report('a quota stop shows the numbers it used: tokens counted in the last 5 h and the model', mark.m?.used?.last5h === 3000 && /stopped at 3,000 counted tokens in the last 5 h, claude-opus-5-5/.test(mark.text || ''), JSON.stringify(mark).slice(0, 800));
  // G1: the watchdog is off by default; on, it parks a looping task.
  const wd = probe(`import * as w from ${u('harness/watchdog.mjs')};
import { emitEvent } from ${u('harness/event.mjs')};
import { readHolds } from ${u('harness/task-hold.mjs')};
const off = await w.watchdogPass();
for (let i = 0; i < 3; i++) emitEvent({ type: 'task.paused', agent: 'b', task: '${t3.id}', msg: 'handed back' });
const still = readHolds()['${t3.id}']?.parked || null;
w.setWatchdog(true, 'trever');
const on = await w.watchdogPass();
console.log(JSON.stringify({ off, still, on, parked: readHolds()['${t3.id}']?.parked?.by }));`);
  report('the watchdog is off by default and does nothing; turned on, it parks a task handed back 3 times in 2 h', wd.off?.on === false && !wd.still && wd.on?.on === true && wd.parked === 'watchdog' && wd.on.actions.some((a) => a.kind === 'park'), JSON.stringify(wd).slice(0, 800));
  // Plugins: godot-mcp and ccusage are listed and off; Serena's dashboard never opens over the War Room.
  const pl = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'plugins.json'), 'utf8')).plugins;
  const by = (id) => pl.find((p) => p.id === id);
  report('godot-mcp and ccusage are opt-in plugins (off, pinned); Serena starts with its dashboard closed', by('godot-mcp')?.enabled === false && /@0\.1\.1$/.test(by('godot-mcp').mcp.args.at(-1)) && by('ccusage')?.enabled === false && by('ccusage').ledger.args.includes('--json') && by('serena').mcp.args.join(' ').includes('--open-web-dashboard false'), '');
  const ccOff = run(dir, 'node harness/budget.mjs ccusage');
  const plugFile = path.join(dir, 'studio', 'plugins.json');
  const plugCfg = JSON.parse(fs.readFileSync(plugFile, 'utf8'));
  plugCfg.plugins.find((p) => p.id === 'ccusage').enabled = true;
  fs.writeFileSync(plugFile, JSON.stringify(plugCfg, null, 2));
  const fake = JSON.stringify({ daily: [{ date: '2026-10-22', inputTokens: 100, outputTokens: 50, cacheReadTokens: 9000, cacheCreationTokens: 10, totalTokens: 9160, modelsUsed: ['claude-opus-5-5'] }] });
  fs.writeFileSync(path.join(dir, 'cc-fake.json'), fake);
  const ccOn = run(dir, 'node harness/budget.mjs ccusage', { STUDIO_CCUSAGE_CMD: 'node -e "process.stdout.write(require(\'fs\').readFileSync(\'cc-fake.json\', \'utf8\'))"' });
  report('ccusage feeds the token ledger only when its plugin is on: daily tokens, cache reads and the model', ccOff.status !== 0 && ccOn.status === 0 && /9,160 tokens .*cache reads 9,000.*claude-opus-5-5/.test(ccOn.stdout) && fs.existsSync(path.join(dir, '.studio', 'ccusage.json')), ccOff.stderr + ccOn.stdout + ccOn.stderr);
  // 2.80: J10 and J8 (the War Room's status line and per-build changes) went with the War Room.
}

// 2.30b: real-input fun probes (J1), sim features shown in the build (J4). Each in a copy.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p230b-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  // A fake page: a player that moves with held keys, in camera space (good) or world space (bad).
  const fakePage = `const fake = (o = {}) => {
  const s = { x: 0, y: 0, z: 0, vy: 0, fwd: [0.8, -0.6], held: new Set(), t: Date.now(), hits: { last: null, count: 0 }, target: 'E1' };
  const tick = () => {
    const now = Date.now(); const dt = (now - s.t) / 1000; s.t = now;
    const sp = (s.held.has('Shift') && !o.noSprint ? 2 : 1) * 3 * dt;
    const f = o.worldWasd ? [0, 1] : s.fwd; const r = [f[1], -f[0]];
    if (s.held.has('w')) { s.x += f[0] * sp; s.z += f[1] * sp; }
    if (s.held.has('d')) { s.x += r[0] * sp; s.z += r[1] * sp; }
    s.y = Math.max(0, s.y + s.vy * dt); s.vy = s.y > 0 || s.vy > 0 ? s.vy - 9 * dt : 0;
  };
  const v = () => { tick(); const out = { player: { x: s.x, y: s.y, z: s.z }, camera: { forward: s.fwd, inside: Boolean(o.inside) }, crosshair: { target: s.target }, hits: { ...s.hits } };
    if (o.noView) return null; if (o.noCrosshair) delete out.crosshair; return out; };
  return {
    evaluate: async () => v(),
    keyboard: { down: async (k) => { tick(); s.held.add(k); }, up: async (k) => { tick(); s.held.delete(k); }, press: async (k) => { tick(); if (k === 'Space' && !o.noJump) s.vy = 4; if (k === 'c') s.crouch = true; } },
    mouse: { move: async () => {}, click: async () => { s.hits.count++; s.hits.last = o.miss ? 'E2' : s.target; } },
    locator: () => ({ first: () => ({ boundingBox: async () => ({ x: 0, y: 0, width: 800, height: 600 }) }) }),
    click: async () => {},
  };
};`;
  const pr = probe(`import { runProbes, checkSimFeatures } from ${u('qa/fun-probes.mjs')};
${fakePage}
const all = ['move', 'sprint', 'jump', 'aim', 'camera'];
const good = await runProbes(fake(), { probes: all });
const bad = await runProbes(fake({ worldWasd: true, noSprint: true, noJump: true, miss: true, inside: true }), { probes: all });
const unwired = await runProbes(fake({ noCrosshair: true }), { probes: ['aim'] });
const none = await runProbes(fake({ noView: true }), { probes: ['move'] });
const sim = await checkSimFeatures(fake(), ['jump', 'crouch', 'crane'], { features: { crouch: { key: 'c', expect: () => true, waitMs: 10 } } }, good);
const simOff = await checkSimFeatures(fake(), ['crouch'], { features: { crouch: { key: 'c', expect: (a, b) => a.player.y !== b.player.y, waitMs: 10 } } }, []);
console.log(JSON.stringify({ good, bad, unwired, none, sim, simOff }));`);
  const ok = (arr, name) => arr?.find((p) => p.name === name)?.ok;
  report('J1: the fun probes pass a game with camera-relative WASD, sprint, jump, crosshair hits and a clear camera', ['move', 'sprint', 'jump', 'aim', 'camera'].every((p) => ok(pr.good, p)), JSON.stringify(pr.good || pr));
  report('J1: each probe fails its own fault: world-space WASD, no sprint, no jump, a shot that misses the crosshair target, the camera inside a wall', ['move', 'sprint', 'jump', 'aim', 'camera'].every((p) => ok(pr.bad, p) === false) && /camera-relative/.test(pr.bad?.find((p) => p.name === 'move')?.why || '') && /not E1/.test(pr.bad?.find((p) => p.name === 'aim')?.why || ''), JSON.stringify(pr.bad || pr));
  report('J1: a probe the build has no view for fails as unwired, not as passed', pr.unwired?.[0]?.unwired === true && pr.unwired[0].ok === false && pr.none?.[0]?.unwired === true, JSON.stringify({ u: pr.unwired, n: pr.none }));
  report('J4: a sim feature passes through its probe or its bound key, and fails when unbound or when the key shows nothing', ok(pr.sim, 'jump') && ok(pr.sim, 'crouch') && ok(pr.sim, 'crane') === false && /binds no input/.test(pr.sim?.find((f) => f.name === 'crane')?.why || '') && pr.simOff?.[0]?.ok === false && /changed nothing/.test(pr.simOff[0].why || ''), JSON.stringify({ sim: pr.sim, off: pr.simOff }));
  const bp = fs.readFileSync(path.join(dir, 'qa', 'browser-play.mjs'), 'utf8');
  report('J1/J4: browser play runs the probes and the sim features and fails on FUN-PROBE, PROBE-UNWIRED and SIM-ONLY', /runProbes\(page/.test(bp) && /checkSimFeatures\(page/.test(bp) && /'FUN-PROBE'/.test(bp) && /'PROBE-UNWIRED'/.test(bp) && /'SIM-ONLY'/.test(bp), 'browser-play.mjs is missing the probe wiring');
  // done-check: a gameplay task closes only on passing probes after the last change plus a clip.
  const reps = path.join(dir, 'qa', 'reports');
  fs.mkdirSync(path.join(reps, 'clips'), { recursive: true });
  const dc = (title, part = 'renderer') => probe(`import { gameplayChecks } from ${u('harness/done-check.mjs')};
const checks = []; gameplayChecks({ id: 'T-900', title: ${JSON.stringify(title)} }, '${part}', Date.now() - 60000, (label, ok, why) => checks.push({ label, ok: Boolean(ok), why }));
console.log(JSON.stringify(checks));`, { STUDIO_FUN_WAVES: '0' }); // per-task mode (2.30b); waves (2.30d) are tested below
  const writeRep = (i, probes, simFeatures = [], declared = { probes: ['move'], simFeatures: simFeatures.map((f) => f.name) }) => fs.writeFileSync(path.join(reps, `browser_${i}.json`), JSON.stringify({ at: new Date().toISOString(), passed: probes.every((p) => p.ok), probes, simFeatures, declared }));
  const c0 = dc('Fix WASD movement');
  writeRep(1, [{ name: 'move', ok: false, why: 'not camera-relative' }]);
  const c1 = dc('Fix WASD movement');
  writeRep(2, [{ name: 'move', ok: true }]);
  const c2 = dc('Fix WASD movement');
  fs.writeFileSync(path.join(reps, 'clips', 'T-900.webm'), 'x');
  const c3 = dc('Fix WASD movement');
  const cText = dc('Rewrite the credits text');
  writeRep(3, [{ name: 'move', ok: true }], [{ name: 'crane', ok: false, why: 'binds no input' }]);
  const cSim = dc('Add the crane arm to the sim', 'sim');
  const lbl = (c, l) => c?.find?.((x) => x.label.startsWith(l));
  report('J1: a gameplay task stays open while a probe fails, and without a clip; it closes with passing probes plus a clip', lbl(c0, 'Real-input')?.ok === false && /a probe fails/.test(lbl(c1, 'Real-input')?.why || '') && lbl(c2, 'Real-input')?.ok === true && lbl(c2, 'A clip')?.ok === false && lbl(c3, 'Real-input')?.ok && lbl(c3, 'A clip')?.ok && Array.isArray(cText) && !cText.length, JSON.stringify({ c0, c1, c2, c3, cText }));
  report('J4: a sim task on a game with a browser build stays open while a sim feature is sim-only', lbl(cSim, 'The build shows')?.ok === false && /crane/.test(lbl(cSim, 'The build shows')?.why || ''), JSON.stringify(cSim));
  for (const f of fs.readdirSync(reps)) if (/^browser_\d\.json$/.test(f)) fs.rmSync(path.join(reps, f));
  fs.rmSync(path.join(reps, 'clips', 'T-900.webm'));
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2.30c: short output (#4), circuit breakers (#8), the Producer on events (#11), dependency-aware
// handout (#12), DONE.md (#13), the allowlist in the kickoff (#15), gates in plain words (G3) and
// the release command. Each in a copy.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p230c-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  // #4: a 21k hand-off history becomes a carry-forward of at most 3k, newest note kept; start prints a path and 10 lines.
  const long = ['# Handoff notes for T-003: x', '', 'Newest last. Read these before you pick the task up.', ...Array.from({ length: 30 }, (_, i) => `\n## 2026-10-2${i % 9}T0${i % 9}:00:00Z · b-${i}\n${`note ${i} `.repeat(90)}`), '\n## 2026-10-23T01:00:00Z · b-last\nNEWEST: the golden moved; regenerate it.'].join('\n');
  fs.mkdirSync(path.join(dir, 'studio', 'handoffs'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'studio', 'handoffs', 'T-003.md'), long);
  const st = run(dir, 'node harness/task.mjs start T-003 --agent b-1');
  let js = {};
  try { js = JSON.parse(st.stdout); } catch {}
  const [summary, carry = ''] = (st.stderr.split('Your brief:')[1] || '').split('\nPicking up where someone else stopped.');
  const carryBody = carry.split('\n').slice(1).join('\n');
  report('#4: task start prints the brief path and a 10-line summary, and a carry-forward note of at most 3k characters instead of the whole history', long.length > 20000 && /\.studio\/briefs\/T-003\.md/.test(st.stderr) && summary.trim().split('\n').length <= 11 && carryBody.length <= 3000 && /NEWEST: the golden moved/.test(carryBody) && !('handoff' in js) && js.handoffFile === 'studio/handoffs/T-003.md' && !st.stderr.includes('note 3 note 3'), `${st.stderr.slice(0, 1500)}\n${carryBody.length}`);
  const longNote = 'x'.repeat(4000); // under cmd.exe's 8191-character command line on Windows
  run(dir, `node harness/task.mjs pause T-003 --agent b-1 --note "${longNote}"`);
  const h = fs.readFileSync(path.join(dir, 'studio', 'handoffs', 'T-003.md'), 'utf8');
  const last = h.split(/\n## /).pop();
  const ho = run(dir, 'node harness/handoff.mjs');
  const hf = run(dir, 'node harness/handoff.mjs --full');
  const printed = ho.stdout.replace(/\nSaved to .*\n?$/, '');
  report('#4: a hand-back note is cut under 3k characters, and npm run handoff prints at most 3k (the full briefing is saved and --full prints it)', last.length < 3000 && /Cut to 20 lines/.test(last) && printed.length <= 3000 && hf.stdout.length > printed.length && /Before you assign work/.test(hf.stdout) && fs.existsSync(path.join(dir, '.studio', 'briefs', 'producer.md')), `${last.length} ${printed.length} ${hf.stdout.length}`);
  // #8: two hand-backs for the same reason park the task with a card; a refresh never trips it; other work goes on; unblock clears it.
  const bp = probe(`import { startTask, pauseTask, nextFor, parseNextQueue } from ${u('harness/task.mjs')};
import { readHolds } from ${u('harness/task-hold.mjs')};
import { readRecentEvents } from ${u('harness/event.mjs')};
import { unblockTask } from ${u('harness/breaker.mjs')};
const cycle = (id, note) => { startTask(id, 'b-2'); return pauseTask(id, 'b-2', note, { force: true }); };
const r1 = cycle('T-004', 'refreshed: reached the 40-turn refresh point');
const r2 = cycle('T-004', 'refreshed: reached the 40-turn refresh point');
const d1 = cycle('T-005', 'verify failed: golden mismatch in cartridges/example-sim (run 3)');
const d2 = cycle('T-005', 'tick-budget failed on soak seed 4');
const s1 = cycle('T-002', 'verify failed: golden mismatch in cartridges/example-sim (run 3)');
const s2 = cycle('T-002', 'verify failed: golden mismatch in cartridges/example-sim (run 4)');
const holds = readHolds();
const other = nextFor({}, parseNextQueue()).task?.id;
const blockedStart = startTask('T-002', 'b-3');
const ub = unblockTask('T-002', 'dev');
const after = readHolds()['T-002'];
console.log(JSON.stringify({ refreshParked: Boolean(holds['T-004']?.parked), diffParked: Boolean(holds['T-005']?.parked), sameParked: holds['T-002']?.parked?.breaker, s2: s2.parked || null, ev: readRecentEvents(500).some((e) => e.type === 'task.breaker' && e.task === 'T-002'), other, blocked: blockedStart?.error, ub: ub.ok, after: after?.parked || null }));`);
  report('#8: a second hand-back for the same reason parks the task with that reason (a task.breaker event); different reasons and refreshes never trip it', bp.sameParked === true && /circuit breaker/.test(bp.s2 || '') && bp.ev && bp.refreshParked === false && bp.diffParked === false, JSON.stringify(bp));
  report('#8: other work keeps going while a task is tripped, and task unblock clears it', bp.other && bp.other !== 'T-002' && bp.blocked === 'held' && bp.ub === true && bp.after === null, JSON.stringify(bp));
  const ubCli = run(dir, 'node harness/task.mjs unblock T-001 --by dev');
  report('#8: task unblock on a task that is not parked says so', ubCli.status === 1 && /nothing to unblock/.test(ubCli.stderr), ubCli.stderr);
  // #11: the Producer starts on events only, at most every 15 min unless urgent, and backs off when nothing changed.
  const pw = probe(`import { producerWake, producerLaunched, readWake } from ${u('harness/producer-wake.mjs')};
const t0 = Date.parse('2026-10-23T00:00:00Z');
const ev = (type, min, extra = {}) => ({ ts: new Date(t0 + min * 60000).toISOString(), type, agent: 'b-1', msg: '', ...extra });
producerLaunched(t0);
const quiet = producerWake({ now: t0 + 20 * 60000, events: [], commit: true });
const i1 = readWake().interval;
producerWake({ now: t0 + 50 * 60000, events: [], commit: true });
const i2 = readWake().interval;
const soon = producerWake({ now: t0 + 5 * 60000, events: [ev('task.done', 2)] });
const urgent = producerWake({ now: t0 + 5 * 60000, events: [ev('supervisor.halted', 2)] });
const p0 = producerWake({ now: t0 + 5 * 60000, events: [], queue: { backlog: [{ role: 'producer', priority: 'P0' }] } });
const later = producerWake({ now: t0 + 16 * 60000, events: [ev('task.forced', 10)] });
const own = producerWake({ now: t0 + 16 * 60000, events: [ev('task.done', 10, { agent: 'prod-1' })] });
producerLaunched(t0 + 60 * 60000);
console.log(JSON.stringify({ quiet: quiet.wake, i1, i2, soon: soon.wake, urgent: urgent.wake, p0: p0.wake, later: later.wake, own: own.wake, reset: readWake().interval }));`);
  report('#11: the Producer starts only on an event, at most once per 15 min unless urgent, and the wait doubles while nothing changes', pw.quiet === false && pw.i1 === 30 * 60000 && pw.i2 === 60 * 60000 && pw.soon === false && pw.urgent === true && pw.p0 === true && pw.later === true && pw.own === false && pw.reset === 15 * 60000, JSON.stringify(pw));
  // #12: a task whose prerequisite is done but unmerged, or whose folder another agent holds, is skipped and marked waiting.
  const hb = probe(`import { handoutBlock } from ${u('harness/handout.mjs')};
const q = { done: [{ id: 'T-010' }], inProgress: [], backlog: [] };
const holds = { 'T-011': { after: ['T-010'] } };
const a = handoutBlock('T-011', q, { holds, branches: { 'T-010': 'lane/b-1-x' }, unmerged: () => 2 });
const b = handoutBlock('T-011', q, { holds, branches: { 'T-010': 'lane/b-1-x' }, unmerged: () => 0 });
const c = handoutBlock('T-012', q, { holds: {}, lane: 'game/x/src/floors', locks: [{ key: 'path:game/x/src', owner: 'b-7' }] });
const d = handoutBlock('T-012', q, { holds: {}, lane: 'game/x/src/floors', locks: [{ key: 'path:game/x/docs', owner: 'b-7' }] });
console.log(JSON.stringify({ a, b, c, d }));`);
  report('#12: the handout skips a task whose prerequisite is done but not merged, or whose folder is held, and says who it waits on', /waiting on T-010: done, but 2 commits/.test(hb.a?.why || '') && hb.b === null && hb.c?.owner === 'b-7' && /holds path:game\/x\/src/.test(hb.c.why) && hb.d === null, JSON.stringify(hb));
  // #13: finished tasks move to studio/DONE.md; NEXT.md keeps open work only; an old NEXT.md's DONE still counts.
  const next0 = fs.readFileSync(path.join(root, 'qa', 'fixtures', 'studio', 'NEXT.md'), 'utf8'); // the board a copy starts with
  run(dir, 'node harness/task.mjs start T-001 --agent p-1');
  const dn = run(dir, 'node harness/task.mjs done T-001 --agent p-1 --force --reason "selftest forced"');
  const nx = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  const dm = fs.existsSync(path.join(dir, 'studio', 'DONE.md')) ? fs.readFileSync(path.join(dir, 'studio', 'DONE.md'), 'utf8') : '';
  const list = JSON.parse(run(dir, 'node harness/task.mjs list').stdout || '{}');
  report('#13: a finished task moves to studio/DONE.md; NEXT.md keeps only open work; an older NEXT.md\'s DONE section still counts', /\[x\] \*\*T-000\*\*/.test(next0) && dn.status === 0 && !/- \[x\]/.test(nx) && /studio\/DONE\.md/.test(nx) && /\[x\] \*\*T-001\*\*/.test(dm) && /\[x\] \*\*T-000\*\*/.test(dm) && list.done?.some((t) => t.id === 'T-001') && list.done?.some((t) => t.id === 'T-000'), `${dn.stderr}\n${nx}\n${dm}`);
  // #15: every kickoff prints exactly what the agent may run, the same list the launcher allows.
  const ka = probe(`import { kickoff } from ${u('harness/kickoff.mjs')};
import { toolCommand } from ${u('harness/agent.mjs')};
import { ALLOWED, allowedTools } from ${u('harness/allowlist.mjs')};
const k = ['builder', 'producer', 'director'].map((role) => kickoff({ role, agent: role + '-1', model: 'm' }));
const c = toolCommand('claude', { model: 'm', prompt: 'x' });
// P-066: the launcher passes each pattern as its own argument after --allowedTools (no quoting can split them).
console.log(JSON.stringify({ all: k.every((t) => /You may run, without asking: \`node\`, \`npm\`/.test(t) && ALLOWED.every(([n]) => t.includes('\`' + n + '\`'))), same: c.argv.slice(c.argv.indexOf('--allowedTools') + 1, c.argv.indexOf('--allowedTools') + 1 + ALLOWED.length).join(',') === allowedTools(), n: ALLOWED.length }));`);
  report('#15: every kickoff lists exactly what the agent may run, the same allowlist the launcher passes (the 2.23 set)', ka.all === true && ka.same === true && ka.n === 16, JSON.stringify(ka));
  // G3: failing first in plain words; "not run" is never a pass.
  const gw = probe(`import { gateWords } from ${u('harness/gate-words.mjs')};
const all = [{ id: 'golden' }, { id: 'soak' }, { id: 'selftest', deep: true }, { id: 'fun', required: false }];
const w = gateWords({ rows: [{ id: 'soak', ok: true, required: true }, { id: 'golden', ok: false, required: true }], skipped: ['selftest (deep)'] }, all);
const none = gateWords(null, all);
console.log(JSON.stringify({ lines: w.lines, none: none.lines }));`);
  report('G3: gate results list failing first in plain words, and "not run" apart from "pass"', /^FAILING \(1\):/.test(gw.lines?.[0] || '') && /golden: the recorded results/.test(gw.lines[1]) && gw.lines.some((l) => /^NOT RUN \(2, not a pass\)/.test(l)) && gw.lines.some((l) => /selftest: deep check/.test(l)) && /^PASSING \(1\): soak$/.test(gw.lines.at(-1)) && /^NOT RUN: no verify/.test(gw.none?.[0] || '') && /^PASSING \(0\)/.test(gw.none.at(-1)), JSON.stringify(gw));
  // Release tooling: refuses a bad version, and never runs outside main in step with origin.
  const rl = run(dir, 'node scripts/release-ship.mjs not-a-version');
  const rl2 = run(dir, 'node scripts/release-ship.mjs 9.9.9-z --dry-run');
  report('release: npm run release -- <version> ships; a bad version or a checkout not on main in step with origin is refused before anything changes', rl.status === 1 && /Usage/.test(rl.stderr) && rl2.status === 1 && /FAIL/.test(rl2.stdout) && JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version !== '9.9.9-z', `${rl.stdout}${rl.stderr}\n${rl2.stdout}${rl2.stderr}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2.30d: forced work pending review, the size cap and split, the proposed list, model escalation, tricks on add,
// fun checks in waves (2.80: away mode, phone login and the kennel went with the War Room). Each in a copy.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p230d-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  const ev = () => fs.readFileSync(path.join(dir, '.studio', 'events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  // 2.30c: finished tasks live in studio/DONE.md.
  const queue = () => ['NEXT.md', 'DONE.md'].map((f) => (fs.existsSync(path.join(dir, 'studio', f)) ? fs.readFileSync(path.join(dir, 'studio', f), 'utf8') : '')).join('\n');
  const idOf = (title) => (queue().split('\n').find((l) => l.includes(title))?.match(/\*\*(T-\d+)\*\*/) || [])[1];
  // #9: --force records the reason, the task is done (pending), the lane moves on; another family or a person closes it.
  run(dir, 'node harness/task.mjs add "Write the dock notes" --type docs --infra');
  const tf = idOf('Write the dock notes');
  run(dir, `node harness/task.mjs start ${tf} --agent builder-7 --model claude-sonnet-4-5`);
  const forced = run(dir, `node harness/task.mjs done ${tf} --agent builder-7 --force --reason "docs check flaky on CI"`);
  const pend = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'pending-review.json'), 'utf8')).items;
  const self = run(dir, `node harness/task.mjs review ${tf} --close --by builder-7`);
  const same = run(dir, `node harness/task.mjs review ${tf} --close --by reviewer-1 --model claude-opus-4`);
  const agentNoModel = run(dir, `node harness/task.mjs review ${tf} --close --by reviewer-1`);
  const other = run(dir, `node harness/task.mjs review ${tf} --close --by reviewer-1 --model gemini-2.5-pro`);
  report('2.30d #9: --force records the reason and opens a pending card; the task is done and the lane moves on', forced.status === 0 && new RegExp(`\\[x\\] \\*\\*${tf}\\*\\*`).test(queue()) && pend[0]?.task === tf && pend[0].reason === 'docs check flaky on CI' && pend[0].family === 'anthropic' && ev().some((e) => e.type === 'task.pending_review' && e.task === tf), forced.stdout + forced.stderr + JSON.stringify(pend));
  report('2.30d #9: the forcing agent and a same-family reviewer cannot close it; another family (or a person) can', self.status !== 0 && same.status !== 0 && /another model family/.test(same.stderr) && agentNoModel.status !== 0 && other.status === 0 && ev().some((e) => e.type === 'task.pending_closed' && e.task === tf), [self.stderr, same.stderr, agentNoModel.stderr, other.stdout + other.stderr].join('\n'));
  run(dir, 'node harness/task.mjs add "Write the pier notes" --type docs --infra');
  const tf2 = idOf('Write the pier notes');
  run(dir, `node harness/task.mjs done ${tf2} --agent builder-7 --force --reason "no time left today"`);
  const reo = run(dir, `node harness/task.mjs review ${tf2} --reopen --by trever --note "needs the pier length"`);
  report('2.30d #9: a person reopens forced work: it goes back on the queue with the note', reo.status === 0 && new RegExp(`\\[ \\] \\*\\*${tf2}\\*\\*`).test(queue()) && /needs the pier length/.test(fs.readFileSync(path.join(dir, 'studio', 'handoffs', `${tf2}.md`), 'utf8')), reo.stdout + reo.stderr);
  // #5: a builder task over size 3 gets a linked planner split and waits for it.
  const big = run(dir, 'node harness/task.mjs add "Build the whole harbour economy" --size 5 --infra');
  const bigJ = (() => { try { return JSON.parse(big.stdout); } catch { return {}; } })();
  const holds = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'task-holds.json'), 'utf8')).tasks;
  report('2.30d #5: task add --size 5 for a builder auto-creates a linked planner split task, and the big task waits for it', big.status === 0 && bigJ.split && new RegExp(`\\(\`planner\`\\) — Split ${bigJ.id} into builder tasks of size 3`).test(queue()) && holds[bigJ.id]?.after?.includes(bigJ.split) && ev().some((e) => e.type === 'task.split_needed'), big.stdout + big.stderr);
  const small = run(dir, 'node harness/task.mjs add "Paint the bollards" --size 3 --infra');
  report('2.30d #5: size 3 or less queues normally', small.status === 0 && !/split/i.test(small.stderr), small.stderr);
  // #6: only the Director, Producer and planner add to the live queue; others propose with a reason.
  const bNo = run(dir, 'node harness/task.mjs add "Add rope physics" --infra', { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-3' });
  const bYes = run(dir, 'node harness/task.mjs add "Add rope physics" --infra --size 5 --why "mooring looks stiff"', { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-3' });
  const inQueue = /Add rope physics/.test(queue());
  const bProm = run(dir, 'node harness/task.mjs promote --all --by builder-3', { STUDIO_ROLE: 'builder' });
  const pProm = run(dir, 'node harness/task.mjs promote --all --by producer-1', { STUDIO_ROLE: 'producer' });
  const dYes = run(dir, 'node harness/task.mjs add "Plan the night market" --type study --infra', { STUDIO_ROLE: 'director', STUDIO_LOCK_OWNER: 'director-1' });
  report('2.30d #6: a builder\'s add needs a one-line why and waits on the proposed list; the Producer promotes it in a batch (a big one still gets its live planner split); the Director adds directly', bNo.status !== 0 && /--why/.test(bNo.stderr) && bYes.status === 0 && /Proposed P-1/.test(bYes.stdout) && !inQueue && bProm.status !== 0 && pProm.status === 0 && /Add rope physics/.test(queue()) && /\(`planner`\) — Split T-\d+ into builder tasks of size 3 or less: Add rope physics/.test(queue()) && /Plan the night market/.test(queue()) && ev().some((e) => e.type === 'proposed.promoted'), [bNo.stderr, bYes.stdout, bProm.stderr, pProm.stdout + pProm.stderr, dYes.stderr].join('\n'));
  // #3: after a failed hand-back, one model tier up (suggested, or applied when the tier's model is set).
  const esc = probe(`import { escalationFor } from ${u('harness/model-tiers.mjs')};
const t = (type, model) => ({ type, task: 'T-500', model, ts: new Date().toISOString() });
const one = [t('task.start', 'claude-haiku-4'), t('task.paused')];
const two = [...one, t('task.start', 'claude-sonnet-4-5'), t('task.paused')];
console.log(JSON.stringify({ none: escalationFor('T-500', { events: [t('task.start', 'claude-haiku-4')], env: {} }), one: escalationFor('T-500', { events: one, env: {} }), set: escalationFor('T-500', { events: one, env: { STUDIO_TIER_MID_MODEL: 'claude-sonnet-4-5' } }), two: escalationFor('T-500', { events: two, env: {} }), done: escalationFor('T-500', { events: [...one, t('task.done')], env: {} }) }));`);
  report('2.30d #3: a failed hand-back moves the next session one model tier up (suggested; applied when STUDIO_TIER_<TIER>_MODEL is set)', esc.none === null && esc.one?.from === 'cheap' && esc.one.tier === 'mid' && !esc.one.applied && esc.set?.applied && esc.set.model === 'claude-sonnet-4-5' && esc.two?.from === 'mid' && esc.two.tier === 'top' && esc.done === null, JSON.stringify(esc));
  const ag = fs.readFileSync(path.join(dir, 'harness', 'agent.mjs'), 'utf8');
  report('2.30d #3: the launcher applies the escalation when no model was named for the task', /escalationFor\(opts\.task\)/.test(ag) && /model\.escalated/.test(ag), '');
  // Cheat sheet tricks are matched and pre-approved when the task is added (up to 3, logged).
  fs.writeFileSync(path.join(dir, 'studio', 'CHEATSHEET.md'), '# Cheat sheet\n- C-001 [dock,boats] Reuse the berth grid → no new layout code\n- C-002 [boats] Keep boat paths in the sim → render reads them\n- C-003 [boats,waves] Waves are a shader → no sim cost\n- C-004 [boats] Extra boat line\n- C-009 [director,boats] Plan boats in size-3 slices\n');
  const tr = run(dir, 'node harness/task.mjs add "Give the boats wider hulls at the dock" --infra');
  const trJ = (() => { try { return JSON.parse(tr.stdout); } catch { return {}; } })();
  const att = fs.existsSync(path.join(dir, '.studio', 'cheatsheet', `${trJ.id}.json`)) ? JSON.parse(fs.readFileSync(path.join(dir, '.studio', 'cheatsheet', `${trJ.id}.json`), 'utf8')) : {};
  report('2.30d: task add auto-attaches up to 3 matching cheat sheet tricks as pre-approved (never a director line), and logs it', att.tricks?.length === 3 && att.tricks[0].id === 'C-001' && !att.tricks.some((t) => t.id === 'C-009') && att.preapproved?.ids?.length === 3 && ev().some((e) => e.type === 'cheatsheet.preapproved' && e.task === trJ.id), tr.stderr + JSON.stringify(att));
  // Fun check in waves: a gameplay task closes into the open wave; probes run on the batch once it is ready.
  const wv = probe(`import { gameplayChecks } from ${u('harness/done-check.mjs')};
import * as W from ${u('harness/waves.mjs')};
import fs from 'node:fs';
const checks = []; gameplayChecks({ id: 'T-901', title: 'Fix WASD movement' }, 'renderer', Date.now() - 60000, (label, ok, why) => checks.push({ label, ok: Boolean(ok), why }));
W.joinWave('T-901', { by: 'builder-1' }); W.joinWave('T-902', { by: 'builder-2' });
const ready = W.markReady({ by: 'producer-1' });
const next = W.joinWave('T-903', { by: 'builder-1' });
const noPlay = await W.checkWave({ by: 'producer-1' });
fs.mkdirSync('qa/reports', { recursive: true });
fs.writeFileSync('qa/reports/browser_9100.json', JSON.stringify({ at: new Date(Date.now() + 1000).toISOString(), probes: [{ name: 'move', ok: false, why: 'not camera-relative' }, { name: 'jump', ok: true }] }));
const failed = await W.checkWave({ by: 'producer-1' });
W.markReady({ by: 'producer-1' });
fs.writeFileSync('qa/reports/browser_9200.json', JSON.stringify({ at: new Date(Date.now() + 2000).toISOString(), probes: [{ name: 'move', ok: true }] }));
const passed = await W.checkWave({ by: 'producer-1' });
fs.rmSync('qa/reports/browser_9100.json'); fs.rmSync('qa/reports/browser_9200.json');
console.log(JSON.stringify({ checks, ready: ready.wave?.id, next: next.id, noPlay: noPlay.result, failed: { r: failed.result, fix: failed.wave?.fixTask, failing: failed.wave?.failing }, passed: passed.result }));`, { STUDIO_ROLE: 'producer' });
  report('2.30d #6 waves: in wave mode a gameplay task\'s done check names its wave instead of running the probes per task', wv.checks?.length === 1 && wv.checks[0].ok && /joins wave W-1/.test(wv.checks[0].label), JSON.stringify(wv.checks || wv));
  report('2.30d waves: a batch-ready wave is checked once; a new wave opens for work that keeps closing; a failing play gives one linked fix task; a passing play passes the wave', wv.ready === 'W-1' && wv.next === 'W-2' && wv.noPlay === 'no-play' && wv.failed?.r === 'failed' && /^T-\d+$/.test(wv.failed.fix || '') && /not camera-relative/.test(wv.failed.failing?.[0] || '') && wv.passed === 'passed' && new RegExp(`Fix wave W-1`).test(queue()), JSON.stringify(wv));
  // 2.80: away mode, phone access, the kennel and the War Room state went with the War Room.
}

// 2.30e: gate cache. (2.83: the token ledger's checks went with the token ledger module; npm run tokens and npm run score give its numbers.)
if (inShard()) {
  const dir2 = copyRepo();
  const cmd = 'node scripts/run-gates.mjs --tier fast --only purity';
  const res1 = run(dir2, cmd);
  report('2.30e: gate-cache: first run of purity passes', res1.status === 0 && /PASS purity/.test(res1.stdout) && !/cached/.test(res1.stdout), `${res1.stdout}${res1.stderr}`);

  const res2 = run(dir2, cmd);
  report('2.30e: gate-cache: second run of purity is cached', res2.status === 0 && /PASS purity \(cached/.test(res2.stdout), `${res2.stdout}${res2.stderr}`);

  SABOTAGE.purity(dir2);
  const res3 = run(dir2, cmd);
  report('2.30e: gate-cache: purity fails after sabotage, not from cache', res3.status === 1 && /FAIL purity/.test(res3.stdout) && !/cached/.test(res3.stdout), `${res3.stdout}${res3.stderr}`);

  const dir3 = copyRepo();
  run(dir3, 'node scripts/run-gates.mjs --tier fast --only purity'); // prime cache
  const resMerge = run(dir3, 'node scripts/run-gates.mjs --tier merge --only purity');
  report('2.30e: gate-cache: merge tier ignores cache', resMerge.status === 0 && /PASS purity/.test(resMerge.stdout) && !/\(cached/.test(resMerge.stdout), `${resMerge.stdout}${resMerge.stderr}`);
  for (const d of [dir2, dir3]) fs.rmSync(d, { recursive: true, force: true });
}

// 2.30e: rehearsal mode (R6) runs the real launcher on board tasks with no model; F15 vision check is opt-in.
if (inShard()) {
  const dir = copyRepo();
  run(dir, 'node harness/task.mjs add "Rehearsal task one" --role builder');
  run(dir, 'node harness/task.mjs add "Rehearsal task two" --role builder');
  const reh = run(dir, 'node harness/rehearsal.mjs --tasks 3', { STUDIO_HEARTBEAT_SEC: '1' });
  const ev = fs.existsSync(path.join(dir, '.studio/events.jsonl')) ? fs.readFileSync(path.join(dir, '.studio/events.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const ends = ev.filter((e) => e.type === 'agent.session.end' && /rehearsal/.test(e.agent));
  const docs = fs.existsSync(path.join(dir, 'docs/rehearsal')) ? fs.readdirSync(path.join(dir, 'docs/rehearsal')).length : 0;
  report('2.30e R6: rehearse takes 3 builder tasks through the launcher (claim, work, done, session events) with 0 model tokens', reh.status === 0 && /3 started, 3 done/.test(reh.stdout) && /model tokens 0/.test(reh.stdout) && ends.length === 3 && ends.every((e) => !e.tokensIn && !e.tokensOut) && docs === 3, `${reh.stdout}${reh.stderr}`);
  const routed = run(dir, `node -e "import('./harness/route.mjs').then(async (m) => { const r = await m.routeChatCompletion({ role: 'producer', messages: [{ role: 'user', content: 'hi' }] }); console.log(JSON.stringify({ ok: r.ok, provider: r.provider, t: r.tokensIn + r.tokensOut, c: r.content })); })"`, { STUDIO_REHEARSAL: '1' });
  report('2.30e R6: in rehearsal the router answers from the script with zero tokens and no provider called', /"ok":true,"provider":"rehearsal","t":0,"c":"[^"]+"/.test(routed.stdout), `${routed.stdout}${routed.stderr}`);
  const off = run(dir, 'node qa/vision-check.mjs');
  fs.mkdirSync(path.join(dir, 'studio/proof'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'shot.png'), 'png');
  fs.writeFileSync(path.join(dir, 'studio/proof/T-800.json'), JSON.stringify({ task: 'T-800', shots: [{ file: 'shot.png', says: 'the beach' }], checks: [] }));
  fs.mkdirSync(path.join(dir, 'studio/art'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'ref.png'), 'png');
  fs.writeFileSync(path.join(dir, 'studio/art/references.json'), JSON.stringify({ references: [{ id: 'AR-001', kind: 'look', label: 'the look', file: 'ref.png', image: true }] }));
  const low = run(dir, 'node qa/vision-check.mjs T-800 --on --min 60', { STUDIO_VISION_FAKE: '40' });
  const high = run(dir, 'node qa/vision-check.mjs T-800 --on --min 60', { STUDIO_VISION_FAKE: '80' });
  const advisory = run(dir, 'node qa/vision-check.mjs --on', { STUDIO_VISION_FAKE: '10' });
  const noModel = run(dir, 'node qa/vision-check.mjs T-800 --on --min 60', { STUDIO_VISION_URL: '', STUDIO_VISION_MODEL: '' });
  report('2.30e F15: the vision check is off by default; on, it blocks below --min, passes above it, is advisory without --min, and fails when blocking with no model set', off.status === 0 && /off/.test(off.stdout) && low.status === 1 && /score 40 < 60/.test(low.stdout) && high.status === 0 && /score 80 >= 60/.test(high.stdout) && advisory.status === 0 && /T-800|shot\.png/.test(advisory.stdout) && noModel.status === 1 && /no vision model set/.test(noModel.stdout) && fs.existsSync(path.join(dir, 'qa/reports/vision-T-800.json')), JSON.stringify({ off: off.stdout, low: low.stdout, high: high.stdout, advisory: advisory.stdout, noModel: noModel.stdout }));
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2.30f: phase scenarios, the task phase gate and content schemas, in a copy.
if (inShard()) {
  const dir = copyRepo();
  const env = { STUDIO_PRODUCER_NAME: 'prod-1' };
  const readJsonSafe = (file) => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      return { error: e.message };
    }
  };

  // Setup: Create and sign a bible to open Phase 1.
  run(dir, 'node harness/intake.mjs --answers studio/templates/intake-example.json', env);
  run(dir, 'node harness/bible.mjs sign --by hatch', env);

  // --- Scenario timeout and the task phase gate ---

  // Test: scenario timeout
  fs.mkdirSync(path.join(dir, 'qa', 'scenarios', 'phase-3'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'qa', 'scenarios', 'phase-3', 'timeout.mjs'), `export default async () => new Promise(r => setTimeout(r, 2000));`);
  const timeoutEnv = { ...env, STUDIO_SCENARIO_TIMEOUT_MS: '500' };
  const timeoutRun = run(dir, 'node qa/check-phase-scenarios.mjs --phase 3', timeoutEnv);
  report('floor-scenario: timeout fails scenario', timeoutRun.status !== 0 && /timed out after 500 ms/.test(timeoutRun.stderr), timeoutRun.stderr);
  fs.unlinkSync(path.join(dir, 'qa', 'scenarios', 'phase-3', 'timeout.mjs'));

  // Test: only the open phase takes build tasks (2.93: the "open floor" exception went with the floors feature).
  const taskFail = run(dir, 'node harness/task.mjs add "Terraces" --phase 4 --serves pillar:Calm', env);
  report('task-add: a phase outside 1-3 is still refused', taskFail.status !== 0 && /--phase 1 \(early\)/.test(taskFail.stderr), taskFail.stderr);
  const bibleFile = path.join(dir, 'studio', 'bible', 'bible.json');
  const bibleNow = readJsonSafe(bibleFile);
  bibleNow.phase.floors = [{ n: 2, openedAt: new Date().toISOString(), by: 'hatch', stage: 'build' }];
  fs.writeFileSync(bibleFile, JSON.stringify(bibleNow, null, 2));
  const taskLater = run(dir, 'node harness/task.mjs add "More Terraces" --phase 2 --serves pillar:Calm', env);
  report('task-add: a phase past the open one is refused, also with an old "floors" list left in the Bible', taskLater.status !== 0 && /Phase 2 isn't open yet \(open: 1\)/.test(taskLater.stderr + taskLater.stdout), taskLater.stdout + taskLater.stderr);

  // --- Content Schema Gate ---

  // Setup for content checks
  fs.mkdirSync(path.join(dir, 'studio', 'bible', 'schemas'), { recursive: true });
  // The intake process determines the cartridge, let's assume 'example-sim' from the template.
  const cartridgeDir = path.join(dir, 'cartridges', 'example-sim', 'content');
  fs.mkdirSync(cartridgeDir, { recursive: true });
  const schema = { type: 'object', properties: { id: { type: 'string' }, phase: { type: 'integer' }, damage: { type: 'number' } }, required: ['id', 'phase', 'damage'] };
  fs.writeFileSync(path.join(dir, 'studio', 'bible', 'schemas', 'gear-crafting.schema.json'), JSON.stringify(schema));
  run(dir, 'node harness/bible.mjs layer gear-crafting yes --by hatch --phase 1', env);

  // Test: Clean content passes the check.
  const validContent = [{ id: 'test_sword', phase: 1, damage: 5 }];
  fs.writeFileSync(path.join(cartridgeDir, 'gear-crafting.json'), JSON.stringify(validContent));
  const cleanPass = run(dir, 'npm run check:content', env);
  report('content-gate: clean pass', cleanPass.status === 0 && /PASS: All content files are valid/.test(cleanPass.stdout), cleanPass.stdout + cleanPass.stderr);

  // Test: Content with a schema violation (wrong type) fails.
  const invalidContent = [{ id: 'test_sword', phase: 1, damage: 'five' }];
  fs.writeFileSync(path.join(cartridgeDir, 'gear-crafting.json'), JSON.stringify(invalidContent));
  const schemaFail = run(dir, 'npm run check:content', env);
  report('content-gate: schema violation fails', schemaFail.status !== 0 && /\.damage: type should be number, but got string/.test(schemaFail.stderr), schemaFail.stderr);

  // Test: Content missing the required 'phase' property fails.
  const missingPhaseContent = [{ id: 'test_axe', damage: 10 }];
  fs.writeFileSync(path.join(cartridgeDir, 'gear-crafting.json'), JSON.stringify(missingPhaseContent));
  const phaseTagFail = run(dir, 'npm run check:content', env);
  report('content-gate: missing phase property fails', phaseTagFail.status !== 0 && /is missing an integer "phase" property/.test(phaseTagFail.stderr), phaseTagFail.stderr);

  // Test: Content for a crossed-out layer fails.
  run(dir, 'node harness/bible.mjs layer gear-crafting no --by hatch', env);
  const crossedOutFail = run(dir, 'npm run check:content', env);
  report('content-gate: crossed-out layer fails', crossedOutFail.status !== 0 && /corresponds to layer "gear-crafting" which is not 'yes' in the bible/.test(crossedOutFail.stderr), crossedOutFail.stderr);
}

// 2.30g: token savers. The kickoff's fixed part is the same bytes for every session of a role, the
// ledger measures it, cache writes are read from Claude's own usage, the hooks trim / guard / gate, token
// norms flag (never cap), verdicts become notes in briefs, and the Godot unit gate skips or reports.
if (inShard()) {
  const dir = copyRepo();
  const u = fileUrlRelOf(dir);
  const probe = (code, env = {}) => {
    const f = path.join(tmpRoot, `p230g-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(dir, `node "${f}"`, env);
    try {
      return JSON.parse(r.stdout.trim().split('\n').pop());
    } catch {
      return { error: r.stdout + r.stderr };
    }
  };
  const k = probe(`import { kickoffParts, kickoff } from ${u('harness/kickoff.mjs')};
import { layoutPrompt, prefixHash, recordPrefix, prefixStability, cacheStats } from ${u('harness/prompt-layout.mjs')};
const a = kickoffParts({ role: 'builder', agent: 'claude-a', model: 'm-1', launched: true });
const b = kickoffParts({ role: 'builder', agent: 'codex-b', model: 'gpt-x', launched: true });
const p1 = layoutPrompt({ stable: a.stable, volatile: 'You are claude-a. T-1' });
const p2 = layoutPrompt({ stable: b.stable, volatile: 'You are codex-b. T-2' });
const r1 = recordPrefix({ role: 'builder', agent: 'claude-a', prompt: p1 });
const r2 = recordPrefix({ role: 'builder', agent: 'codex-b', prompt: p2 });
const r3 = recordPrefix({ role: 'builder', agent: 'x', prompt: layoutPrompt({ stable: a.stable + 'changed', volatile: '' }) });
const log = [JSON.stringify({ type: 'assistant', message: { usage: { input_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 100 } } }), JSON.stringify({ type: 'result', usage: { input_tokens: 10, cache_read_input_tokens: 8000, cache_creation_input_tokens: 1990 } })].join('\\n');
console.log(JSON.stringify({ same: a.stable === b.stable, named: /claude-a|codex-b|m-1|gpt-x/.test(a.stable), paste: /claude-a/.test(kickoff({ role: 'builder', agent: 'claude-a', model: 'm-1' })), h: prefixHash(p1) === prefixHash(p2), r2: r2.changed, r3: r3.changed, st: prefixStability().builder, c: cacheStats(log) }));`);
  report('2.30g: the kickoff prefix is byte-identical across agents and models of a role, and the paste-ready kickoff still names the agent', k.same === true && k.named === false && k.paste === true && k.h === true, JSON.stringify(k).slice(0, 800));
  report('2.30g: the prefix ledger flags a changed prefix and reports stability per role', k.r2 === false && k.r3 === true && k.st?.sessions === 3 && k.st?.changes === 1 && Math.abs(k.st.stableRate - 0.5) < 1e-9, JSON.stringify(k.st));
  report('2.30g: cache hit vs write comes from Claude\'s result usage', k.c?.cacheRead === 8000 && k.c?.cacheWrite === 1990 && Math.abs(k.c.hitRate - 0.8) < 1e-9, JSON.stringify(k.c));
  const hook = (name, input, env = {}) => spawnSync(process.execPath, [path.join(dir, '.claude', 'hooks', name)], { windowsHide: true, cwd: dir, input: JSON.stringify(input), encoding: 'utf8', env: { ...CLEAN_ENV, CLAUDE_PROJECT_DIR: dir, ...env } });
  const big = Array.from({ length: 400 }, (_, i) => `line ${i}`).join('\n') + '\nError: planted failure\n' + Array.from({ length: 60 }, (_, i) => `tail ${i}`).join('\n');
  const t = hook('trim-output.mjs', { tool_name: 'Bash', tool_use_id: 'tu1', tool_response: { stdout: big, stderr: '' } });
  let to = null;
  try {
    to = JSON.parse(t.stdout).hookSpecificOutput.updatedToolOutput.stdout;
  } catch {}
  const small = hook('trim-output.mjs', { tool_name: 'Bash', tool_response: { stdout: 'ok\n', stderr: '' } });
  report('2.30g: the trim hook keeps the failure and the tail of long output, saves the full text, and leaves short output alone', Boolean(to) && /planted failure/.test(to) && /tail 59/.test(to) && !/line 5\n/.test(to) && fs.existsSync(path.join(dir, '.studio', 'trimmed', 'tu1.log')) && small.stdout.trim() === '', `${t.stdout.slice(0, 400)}${t.stderr}`);
  const g1 = hook('guard-paths.mjs', { tool_name: 'Read', tool_input: { file_path: `${dir}/node_modules/x/index.js` } });
  const g2 = hook('guard-paths.mjs', { tool_name: 'Bash', tool_input: { command: 'npm run build && node build/serve.mjs' } });
  const g3 = hook('guard-paths.mjs', { tool_name: 'Bash', tool_input: { command: 'rg foo game/godot/.godot/imported' } });
  report('2.30g: the path guard denies reads of node_modules / build / .godot and lets running a build through', /"deny"/.test(g1.stdout) && g2.stdout.trim() === '' && /"deny"/.test(g3.stdout), JSON.stringify([g1.stdout, g2.stdout, g3.stdout]));
  const s0 = hook('stop-gate.mjs', { stop_hook_active: false });
  const s1 = hook('stop-gate.mjs', { stop_hook_active: true }, { STUDIO_LOCK_OWNER: 'builder-1' });
  report('2.30g: the stop gate stays out of a person\'s session and never loops', s0.status === 0 && s0.stdout.trim() === '' && s1.status === 0 && s1.stdout.trim() === '', JSON.stringify([s0.stdout, s1.stdout]));
  {
    // Fast-only: a lite gate that hangs is skipped inside the budget, the agent is never held up.
    const gj = path.join(dir, 'studio', 'gates.json');
    const keep = fs.readFileSync(gj, 'utf8');
    fs.writeFileSync(gj, JSON.stringify({ gates: [{ id: 'slow', command: 'node -e "setTimeout(()=>{},30000)"', required: true, lite: true }] }));
    fs.writeFileSync(path.join(dir, 'stop-gate-probe.txt'), 'x');
    const t0 = Date.now();
    const s2 = hook('stop-gate.mjs', { stop_hook_active: false }, { STUDIO_LOCK_OWNER: 'builder-1', STUDIO_STOP_GATE_MS: '3000' });
    const took = Date.now() - t0;
    fs.writeFileSync(gj, keep);
    fs.rmSync(path.join(dir, 'stop-gate-probe.txt'), { force: true });
    report('2.30g: the stop gate is fast-only: a hanging check is skipped within its few-second budget and never blocks', s2.status === 0 && !/"block"/.test(s2.stdout) && took < 8000, JSON.stringify({ took, out: s2.stdout.slice(0, 300) }));
  }
  const vn = probe(`import { addVerdictNote, notesForBrief } from ${u('harness/verdict-notes.mjs')};
addVerdictNote({ by: 'hatch', verdict: '❌', on: null, comment: 'ships all follow the same path, boats look narrow' });
addVerdictNote({ by: 'hatch', verdict: '✅', on: 'T-7', comment: 'upkeep finally drains money' });
console.log(JSON.stringify({ a: notesForBrief({ id: 'T-9', title: 'Give ships varied paths', role: 'builder' }), b: notesForBrief({ id: 'T-7', title: 'x', role: 'builder' }), c: notesForBrief({ id: 'T-1', title: 'Docs: credits', role: 'docs' }) }));`);
  report('2.30g: verdict notes reach the briefs they touch as context, not rules', /context, not rules/.test(vn.a || '') && /same path/.test(vn.a) && /upkeep/.test(vn.b || '') && vn.c === '', JSON.stringify(vn).slice(0, 600));
  const gr = probe(`import fs from 'node:fs'; import path from 'node:path'; import { runnerFor } from ${u('harness/godot-unit.mjs')};
const p = fs.mkdtempSync(path.join(process.cwd(), 'gr-')); fs.mkdirSync(path.join(p, 'addons', 'gdUnit4'), { recursive: true });
fs.writeFileSync(path.join(p, 'addons', 'gdUnit4', 'runtest.sh'), '');
const a = runnerFor(p, 'win32'), b = runnerFor(p, 'linux');
fs.writeFileSync(path.join(p, 'addons', 'gdUnit4', 'runtest.cmd'), '');
const c = runnerFor(p, 'win32'); fs.rmSync(p, { recursive: true, force: true });
console.log(JSON.stringify({ a, b, c }));`);
  report('2.30g: on Windows the godot-unit gate runs runtest.cmd, or runtest.sh through sh, never a bare .sh in cmd.exe', gr.a?.file === 'sh' && gr.a.shell === false && /runtest\.sh$/.test(gr.a.pre[0]) && /runtest\.sh$/.test(gr.b?.file || '') && /runtest\.cmd$/.test(gr.c?.file || ''), JSON.stringify(gr).slice(0, 600));
  const gu = run(dir, 'node harness/godot-unit.mjs --changed');
  report('2.30g: the godot-unit gate skips cleanly when the game has no Godot project or has not opted in', gu.status === 0 && /skipped/.test(gu.stdout), `${gu.stdout}${gu.stderr}`);
  const ss = run(dir, 'node scripts/session-start.mjs', { STUDIO_ROLE: 'builder', STUDIO_LOCK_OWNER: 'builder-1' });
  report('2.30g: a launched session gets one fixed session-start line, so the kickoff stays first in the cache', ss.stdout.trim() === 'Session start: launched by the studio; your kickoff has your task.', ss.stdout.slice(0, 300));
  fs.rmSync(dir, { recursive: true, force: true });
}

// 2.30h: design fidelity, the Director's flow, reasoning-only replies, model limits as awareness, the CI
// watch, GDScript parse failures and the lock version (qa/selftest-230h.mjs).
if (inShard('selftest-230h')) {
  const dir = copyRepo();
  const { selftest230h } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230h.mjs')).href);
  await selftest230h({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30j: fixes from real HUD use (qa/selftest-230j.mjs).
if (inShard('selftest-230j')) {
  const dir = copyRepo();
  const { selftest230j } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230j.mjs')).href);
  await selftest230j({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30i: launcher verify after a session ends without task done, .env for agent start, NIM one at a time,
// 429 in the stream json (qa/selftest-230i.mjs).
if (inShard('selftest-230i')) {
  const dir = copyRepo();
  const { selftest230i } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230i.mjs')).href);
  await selftest230i({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30k: file-level lanes, task done refuses uncommitted changes (qa/selftest-230k.mjs).
if (inShard('selftest-230k')) {
  const dir = copyRepo();
  const { selftest230k } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230k.mjs')).href);
  await selftest230k({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30l: one builder per task, the studio's game apart from the cartridge (qa/selftest-230l.mjs).
if (inShard('selftest-230l')) {
  const dir = copyRepo();
  const { selftest230l } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230l.mjs')).href);
  await selftest230l({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30m: build tasks must change code or be closed as no-op with a reason (qa/selftest-230m.mjs).
if (inShard('selftest-230m')) {
  const dir = copyRepo();
  const { selftest230m } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230m.mjs')).href);
  await selftest230m({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30n: the gates follow the studio's game; engine gate; lane, force and spec fixes (qa/selftest-230n.mjs).
if (inShard('selftest-230n')) {
  const dir = copyRepo();
  const { selftest230n } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230n.mjs')).href);
  await selftest230n({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30o: stall cap, visual proof, split verdict, layout gate, refill, profile check, tiers, game-dev loop (qa/selftest-230o.mjs).
if (inShard('selftest-230o')) {
  const dir = copyRepo();
  const { selftest230o } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230o.mjs')).href);
  await selftest230o({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30p: path-scoped gates, reused lane results, the land lock and a safe board write (qa/selftest-230p.mjs).
if (inShard('selftest-230p')) {
  const dir = copyRepo();
  const { selftest230p } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230p.mjs')).href);
  await selftest230p({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.30q: merge worktree landing, busy-not-stalled, budget stop on every launch path, untracked usage (qa/selftest-230q.mjs).
if (inShard('selftest-230q')) {
  const dir = copyRepo();
  const { selftest230q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-230q.mjs')).href);
  await selftest230q({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.31.0: task budgets, gate slots, verify scoped to a lane, scoped verify coverage, engine cache landings (qa/selftest-231.mjs).
if (inShard('selftest-231')) {
  const dir = copyRepo();
  const { selftest231 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-231.mjs')).href);
  await selftest231({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.32.0: the Game Bible's controls list against each track's real-input results (qa/selftest-232.mjs).
if (inShard('selftest-232')) {
  const dir = copyRepo();
  const { selftest232 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-232.mjs')).href);
  await selftest232({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.33.0: one door, scoped agent env, guard hook, re-claim baseline, --check, monotonic ids (qa/selftest-233.mjs).
if (inShard('selftest-233')) {
  const dir = copyRepo();
  const { selftest233 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-233.mjs')).href);
  await selftest233({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.34.0: harness health numbers and the morning report (qa/selftest-234.mjs).
if (inShard('selftest-234')) {
  const dir = copyRepo();
  const { selftest234 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-234.mjs')).href);
  await selftest234({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.35.0: the rescue ladder for a task stopped by its budget (qa/selftest-235.mjs).
if (inShard('selftest-235')) {
  const dir = copyRepo();
  const { selftest235 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-235.mjs')).href);
  await selftest235({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.36.0: a check that exits 0 but ran no tests (qa/selftest-236.mjs).
if (inShard('selftest-236')) {
  const dir = copyRepo();
  const { selftest236 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-236.mjs')).href);
  await selftest236({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.38.0: built but not wired (qa/selftest-238.mjs).
if (inShard('selftest-238')) {
  const dir = copyRepo();
  const { selftest238 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-238.mjs')).href);
  await selftest238({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.39.0: what a control must change, in the Game Bible (qa/selftest-239.mjs).
if (inShard('selftest-239')) {
  const dir = copyRepo();
  const { selftest239 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-239.mjs')).href);
  await selftest239({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.40.0: a quieter watchdog log and the health counts (qa/selftest-240.mjs).
if (inShard('selftest-240')) {
  const dir = copyRepo();
  const { selftest240 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-240.mjs')).href);
  await selftest240({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.41.0: two greens before a new regression is protected (qa/selftest-241.mjs).
if (inShard('selftest-241')) {
  const dir = copyRepo();
  const { selftest241 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-241.mjs')).href);
  await selftest241({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.42.0: Godot versions agree (qa/selftest-242.mjs).
if (inShard('selftest-242')) {
  const dir = copyRepo();
  const { selftest242 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-242.mjs')).href);
  await selftest242({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.43.0: adopting a game that already exists (qa/selftest-243.mjs).
if (inShard('selftest-243')) {
  const dir = copyRepo();
  const { selftest243 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-243.mjs')).href);
  await selftest243({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.44.0: sync, related tests, retry once (qa/selftest-244.mjs).
if (inShard('selftest-244')) {
  const dir = copyRepo();
  const { selftest244 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-244.mjs')).href);
  await selftest244({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.45.0: real-input controls for a studio web game, the parts without a browser (qa/selftest-245.mjs).
if (inShard('selftest-245')) {
  const dir = copyRepo();
  const { selftest245 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-245.mjs')).href);
  await selftest245({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.46.0: the Unity track's checks without .NET or Unity (qa/selftest-246.mjs).
if (inShard('selftest-246')) {
  const dir = copyRepo();
  const { selftest246 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-246.mjs')).href);
  await selftest246({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.47.0: an engine port in its own repo, parity for an adopted game, the self-hosted runner (qa/selftest-247.mjs).
if (inShard('selftest-247')) {
  const dir = copyRepo();
  const { selftest247 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-247.mjs')).href);
  await selftest247({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.48.0: Windows by default for a Unity track (qa/selftest-248.mjs).
if (inShard('selftest-248')) {
  const dir = copyRepo();
  const { selftest248 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-248.mjs')).href);
  await selftest248({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.50.0 (U-006): parity seeds for a Vite game's test runner (qa/selftest-250.mjs).
if (inShard('selftest-250')) {
  const dir = copyRepo();
  const { selftest250 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-250.mjs')).href);
  await selftest250({ dir, run, report, tmpRoot });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.54.0: fixes from the first crew run, P-022 to P-027 (qa/selftest-254.mjs).
if (inShard('selftest-254')) {
  const dir = copyRepo();
  const { selftest254 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-254.mjs')).href);
  await selftest254({ dir, run, report, tmpRoot });
  // Its stand-in agents may still be exiting on Windows; the temp root is cleaned at the end either way.
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.55.0: fixes from the crew's own logs, P-028, P-030, P-031, P-032 (qa/selftest-255.mjs).
if (inShard('selftest-255')) {
  const dir = copyRepo();
  const { selftest255 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-255.mjs')).href);
  await selftest255({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.56.0 (PU-15): the visual-effect spec and frame checks (qa/selftest-256.mjs).
if (inShard('selftest-256')) {
  const dir = copyRepo();
  const { selftest256 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-256.mjs')).href);
  await selftest256({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-20: the protected-files check also sees uncommitted and already-pushed edits (qa/selftest-pu20.mjs).
if (inShard('selftest-pu20')) {
  const dir = copyRepo();
  const { selftestPU20 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-pu20.mjs')).href);
  await selftestPU20({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-19 (P-042): 5-hour and weekly limit messages count as usage limits, with their reset times (qa/selftest-pu19.mjs).
if (inShard('selftest-pu19')) {
  const dir = copyRepo();
  const { selftestPU19 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-pu19.mjs')).href);
  await selftestPU19({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-18 (P-040): the secret scan catches Discord, Slack, Telegram and AWS secret tokens, named secrets and
// base64-wrapped tokens; placeholders and base64 data pass (qa/selftest-pu18.mjs).
if (inShard('selftest-pu18')) {
  const dir = copyRepo();
  const { selftestPU18 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-pu18.mjs')).href);
  await selftestPU18({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.57.0 (PU-16): crash-safe studio state, P-037, P-038, P-041 (qa/selftest-pu16.mjs).
if (inShard('selftest-pu16')) {
  const dir = copyRepo();
  const { selftestPU16 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-pu16.mjs')).href);
  await selftestPU16({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-17 (P-039, P-045): agent stop checks the process at kill time, with no extra process calls on launch or in
// listings; a stop during start-up stops the launcher (qa/selftest-pu17.mjs).
if (inShard('selftest-pu17')) {
  const dir = copyRepo();
  const { selftestPU17 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-pu17.mjs')).href);
  await selftestPU17({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 (PU-41): the events log after a roll-over (P-058) and metrics on a long log (P-059) (qa/selftest-258e.mjs).
if (inShard('selftest-258e')) {
  const dir = copyRepo();
  const { selftest258E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258e.mjs')).href);
  await selftest258E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 (F): verify survives being reaped, runs game checks with CI=true, names files it changed (qa/selftest-258f.mjs).
if (inShard('selftest-258f')) {
  const dir = copyRepo();
  const { selftest258F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258f.mjs')).href);
  await selftest258F({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 part A: size growth from the merge-base, the chore type, PU-34 (P-047), PU-35 (P-048) (qa/selftest-258a.mjs).
if (inShard('selftest-258a')) {
  const dir = copyRepo();
  const { selftest258A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258a.mjs')).href);
  await selftest258A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 part B (PU-37, PU-38, PU-42, PU-43): killed board writes, leaked and raced claims, live lock holders,
// hand-edited board lines, temp files, case-blind folder claims: P-052 to P-057, P-060 (qa/selftest-258b.mjs).
if (inShard('selftest-258b')) {
  const dir = copyRepo();
  const { selftest258B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258b.mjs')).href);
  await selftest258B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 part D: untrusted text marked in briefs and prompts (PU-36), stalled agents freed (PU-39), custom-command
// limits per program (PU-40), auto-start opt-in (qa/selftest-258d.mjs).
if (inShard('selftest-258d')) {
  const dir = copyRepo();
  const { selftest258D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258d.mjs')).href);
  await selftest258D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.0 (PU-33, P-046): the hook scans the staged blobs, verify's secrets gate scans the commits since the base
// (lines added and messages), UTF-16 files are read, the skip list is tied to real paths, scrub() shares the
// scan's list (qa/selftest-258c.mjs).
if (inShard('selftest-258c')) {
  const dir = copyRepo();
  const { selftest258C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-258c.mjs')).href);
  await selftest258C({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// P-066 (crew P-036): agents start with no shell and their arguments intact on Windows: npm .cmd shims run as node on
// their .js entry, any other .cmd through cmd.exe with one quoting function, custom-command values quoted for the
// shell; end to end through `agent start` with stand-in programs on PATH (qa/selftest-259h.mjs).
if (inShard('selftest-259h')) {
  const dir = copyRepo();
  const { selftest259H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259h.mjs')).href);
  await selftest259H({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// P-067 (crew P-037): an owner-approved step writes agy's headless allow-rules from the harness allowlist, and the
// launcher says when they're missing (qa/selftest-259i.mjs).
if (inShard('selftest-259i')) {
  const dir = copyRepo();
  const { selftest259I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259i.mjs')).href);
  await selftest259I({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-22: the sim-purity gate flags engine-dependent Math calls (sin, atan2, hypot, pow, ...) in sim code: warn by
// default, required for new games, the detMath module exempt (qa/selftest-2582l.mjs).
if (inShard('selftest-2582l')) {
  const dir = copyRepo();
  const { selftest2582L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2582l.mjs')).href);
  await selftest2582L({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// PU-29: the hooks stamp each commit they pass and a gate lists commits without a valid stamp (--no-verify); a second
// gate flags weakened tests (removed asserts, skip/only, raised timeouts, wider tolerances, seed special cases, deleted
// tests, goldens without a reason) unless the owner signed them; both run at task done (qa/selftest-2582k.mjs).
if (inShard('selftest-2582k')) {
  const dir = copyRepo();
  const { selftest2582K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2582k.mjs')).href);
  await selftest2582K({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.3 (M1-M5): Claude in a lane copy gets --add-dir for studio/ and .studio/; a code-writing role on a laneless
// task gets its own copy; agy's rules go to .studio/agy-settings.json (agy --settings); a nim tool (aider on NVIDIA
// NIM, key mapped, never printed); the kickoff says one command per Bash call (qa/selftest-2583m.mjs).
if (inShard('selftest-2583m')) {
  const dir = copyRepo();
  const { selftest2583M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2583m.mjs')).href);
  await selftest2583M({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.3 (N1-N4): a person's stop is a stop, not a crash; a live owner's expired claim isn't handed back; the watchdog
// honours an unpark and parks once; rescues nobody can pick up don't escalate (qa/selftest-2583n.mjs).
if (inShard('selftest-2583n')) {
  const dir = copyRepo();
  const { selftest2583N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2583n.mjs')).href);
  await selftest2583N({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.3 (helper o): what task done asks for, from the crew's logs: "Fix: … see <file>.md" is code, anonymous functions
// keep their identity in the size ratchet and every item is listed, line-ending-only files don't block, strays on the
// main checkout don't refuse unrelated tasks, and a stale verify says what is stale (qa/selftest-2583o.mjs).
if (inShard()) {
  const dir = copyRepo();
  if (fs.existsSync(path.join(root, 'node_modules', 'typescript')) && !fs.existsSync(path.join(dir, 'node_modules'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const { selftest2583O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2583o.mjs')).href);
  await selftest2583O({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.3 (P-069): claude's -p is --print, not a profile, and with no profiles set up a Producer or Director starts while a
// builder runs (qa/selftest-2583p.mjs).
if (inShard('selftest-2583p')) {
  const dir = copyRepo();
  const { selftest2583P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2583p.mjs')).href);
  await selftest2583P({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.4: "fails before the fix" counts only a run that played the old code: a cartridge missing at that commit, a
// failed build or import, or a timeout is an error, never a pass (qa/selftest-2584a.mjs).
if (inShard('selftest-2584a')) {
  const dir = copyRepo();
  const { selftest2584A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2584a.mjs')).href);
  await selftest2584A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.4: a studio game with its own checks keeps the every-cartridge gates for a real cartridge beside it, and a
// cartridge sets its own tick budget (qa/selftest-2584b.mjs).
if (inShard('selftest-2584b')) {
  const dir = copyRepo();
  const { selftest2584B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2584b.mjs')).href);
  await selftest2584B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.5 (H-7): the hooks gate patch-ids only the commits that need it, streamed (a whole-range git log -p --binary over
// a game's art passed Node's string limit); the grandfather list too; the weakened-tests gate reads only the files it
// judges; an output too big to read fails a gate instead of passing it (qa/selftest-2585p.mjs).
if (inShard('selftest-2585p')) {
  const dir = copyRepo();
  const { selftest2585P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2585p.mjs')).href);
  await selftest2585P({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.5 (helper s, a crew orchestrator's report H-3, H-4, H-11): task done lets a green full verify of the same tree
// stand in for the game's checks; after a rebase only the checks whose inputs main changed run again; a landing takes
// the next free gate slot first; `npm run upgrade -- --check` keeps the board out of upgrade stashes; every "no owner
// key" note says how; a loop over seeds isn't a seed special case (qa/selftest-2585s.mjs).
if (inShard('selftest-2585s')) {
  const dir = copyRepo();
  const { selftest2585S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2585s.mjs')).href);
  await selftest2585S({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.5 (H-5, H-10, H-6): a live owner's lapsed claim stays its own (built-but-unlanded lanes, `task start`, atomic
// `task add --start`, the breaker), lane commits aren't refused for other lanes' locks, broad by-hand claims need --wide,
// and a merge commit is judged on its own diff (qa/selftest-2585q.mjs).
if (inShard('selftest-2585q')) {
  const dir = copyRepo();
  const { selftest2585Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2585q.mjs')).href);
  await selftest2585Q({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.58.5 (crew report 2026-11-01, H-9 H-2 H-2b H-1 H-8): a custom tool command gets the lane copy and {mainRoot}
// {addDirs}; agy's prompt on stdin; agy's approved rule set; nim never runs the role's model, a gone model says so;
// the NIM key survives aider's .env loading (qa/selftest-2585r.mjs).
if (inShard('selftest-2585r')) {
  const dir = copyRepo();
  const { selftest2585R } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2585r.mjs')).href);
  await selftest2585R({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0 (helper a, brief item 1): the merge train: queued lanes land on one full verify of main + the lanes; a red train
// hands back the lane that fails alone; conflicting lanes aren't trained together; the hooks gate still judges every
// lane's commits; task done in a lane copy is a one-lane train (qa/selftest-259a.mjs).
if (inShard('selftest-259a')) {
  const dir = copyRepo();
  const { selftest259A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259a.mjs')).href);
  await selftest259A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0 (final brief H-13 H-12 #6): a clean rebase near a commit's hunks keeps its hook stamp (Studio-Patch-U0);
// task done's rebase and `npm run hooks -- restamp` re-commit stale stamps through the real hooks; Studio-Task names one
// task; a lane copy behind a harness change on main refuses its gates (qa/selftest-259b.mjs).
if (inShard('selftest-259b')) {
  const dir = copyRepo();
  const { selftest259B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259b.mjs')).href);
  await selftest259B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0 (crew brief item 5): the owner reclassifies a task's type (task type, recorded or signed; agents refused), and
// a bug's regression can be a seeded game unit test proven by fails-before (qa/selftest-259c.mjs).
if (inShard('selftest-259c')) {
  const dir = copyRepo();
  const { selftest259C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259c.mjs')).href);
  await selftest259C({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0 (final brief 2026-11-01, #15 #14 #8): npm run studio:resume clears a halt by a person's name (not an agent's,
// not inside a launched session); the owner's per-agent key mapping (names logged, values never); the launcher holds no
// too-broad lane as a session lock (lane copy: unheld; main checkout: refused unless a person kept it wide)
// (qa/selftest-259e.mjs).
if (inShard('selftest-259e')) {
  const dir = copyRepo();
  const { selftest259E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259e.mjs')).href);
  await selftest259E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0: a render task on a game that isn't a Godot project captures with the game's own command (its manifest's
// "visual": { "capture": ... }); task done's hint names the right route (qa/selftest-259f.mjs).
if (inShard('selftest-259f')) {
  const dir = copyRepo();
  const { selftest259F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259f.mjs')).href);
  await selftest259F({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.0 (#11, #2, #16): the machine:heavy lock, one full verify per checkout, the supervisor's RAM floor, a game
// check's timeout scaled for load, and the Unity engine-track landing gate (qa/selftest-259d.mjs).
if (inShard('selftest-259d')) {
  const dir = copyRepo();
  const { selftest259D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-259d.mjs')).href);
  await selftest259D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.59.1: with a person's direct permission (--by <them> --permission "…") a Producer or Director session, or an agent
// outside the harness, may record a task's type or resume the supervisor for them; workers never (qa/selftest-2591.mjs).
if (inShard('selftest-2591')) {
  const dir = copyRepo();
  const { selftest2591 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2591.mjs')).href);
  await selftest2591({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.0 (helper a): a red merge train re-runs only its failing checks on prefixes (exact blame, interaction culprits
// too), refreshes declared pins in one Pin-Refresh commit, and union-merges the manifest's unionFiles (qa/selftest-260a.mjs).
if (inShard('selftest-260a')) {
  const dir = copyRepo();
  const { selftest260A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-260a.mjs')).href);
  await selftest260A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.0 (helper b): a game's protected manifest may exempt a barrel from the size ratchet (with a hard cap) and let
// import-only lines through; lines two lanes in flight change are warned about, and the third conflict on one line
// asks the Producer to restructure it (qa/selftest-260b.mjs).
if (inShard('selftest-260b')) {
  const dir = copyRepo();
  const { selftest260B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-260b.mjs')).href);
  await selftest260B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.0 (#3, #4): the upgrade path (a bootstrap from the ref, upgrade --merge through the hooks with the main-checkout
// guard opened for that merge only, Golden-Reason for goldens straight from the ref, --restore-stash keeping both
// sides' rows) and STUDIO_HARNESS_REF in the hooks gate (qa/selftest-260c.mjs).
if (inShard('selftest-260c')) {
  const dir = copyRepo();
  const { selftest260C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-260c.mjs')).href);
  await selftest260C({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.0 (#5, #6): heavy stop kills a holder's whole process tree (and a killed holder's orphans go at the next take),
// createLaneCopy refuses a task id that isn't on the board, a manifest's slowTests get the load factor
// (qa/selftest-260d.mjs).
if (inShard('selftest-260d')) {
  const dir = copyRepo();
  const { selftest260D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-260d.mjs')).href);
  await selftest260D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.61.0 (e): the learning edge: change records graded before/after (one revert question for a regression), the lesson →
// check ladder (one task per signature), and skill load/follow telemetry per model (qa/selftest-261e.mjs).
if (inShard('selftest-261e')) {
  const dir = copyRepo();
  const { selftest261E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-261e.mjs')).href);
  await selftest261E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.61.0 (the learning edge, f): a bounded "constraints from past failures" block in the Director's brief, the Producer's
// handoff and the planner's kickoff/brief; agents' pitfalls are proposals until accepted, scoped by role, and evicted
// by measured usefulness, never a line tied to a regression without a person (qa/selftest-261f.mjs).
if (inShard('selftest-261f')) {
  const dir = copyRepo();
  const { selftest261F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-261f.mjs')).href);
  await selftest261F({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.63.0 (helper i): blast-radius landing tiers (tier C held for the owner until a person releases it, tier B verified
// with --all and its Golden-Reason / Pin-Moves required), STUDIO_TRAIN_MIN / _MAX / _WAIT_MIN batching, run-alone lanes,
// and a lone task done riding along with queued lanes (qa/selftest-263i.mjs).
if (inShard('selftest-263i')) {
  const dir = copyRepo();
  const { selftest263I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-263i.mjs')).href);
  await selftest263I({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.63.0 (helper j): the Unity merge train: queued Unity branches land on ONE land run, a red train hands back exactly
// the culprit by prefix bisection, a conflict waits or is handed back, a refusal blames nobody and is retried, one Unity
// train at a time and every land run under machine:heavy (qa/selftest-263j.mjs).
if (inShard('selftest-263j')) {
  const dir = copyRepo();
  const { selftest263J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-263j.mjs')).href);
  await selftest263J({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.64.0 (helper k): the autonomy scorecard (npm run autonomy, the overnight line, the War Room card; a person's
// permission counts as the person; L3 only ever suggested) and the drift Checks (same gate failing 3 times, verify with
// no new diff, edits outside the lane), which never stop anything (qa/selftest-264k.mjs).
if (inShard('selftest-264k')) {
  const dir = copyRepo();
  const { selftest264K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-264k.mjs')).href);
  await selftest264K({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.64.0 (l): thread subscription and pass-through with the trigger table, shadow mode first: a CI failure or a red
// train reaches the task's inbox (on) or is only logged (shadow), no thread goes to the Producer, ignore drops, links
// refuse workers, the hook tells the session, nothing creates a task
// (qa/selftest-264l.mjs).
if (inShard('selftest-264l')) {
  const dir = copyRepo();
  const { selftest264L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-264l.mjs')).href);
  await selftest264L({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.1 (B-17, B-35, B-41): a game check's timeout scales on Windows (a CPU probe, a Unity editor outside the lock,
// a floor from the last quiet run); the Unity editor's runs take machine:heavy and a heavy take checks free memory;
// the Unity land gate's branch, folder and exit meanings (qa/selftest-2601m.mjs).
if (inShard('selftest-2601m')) {
  const dir = copyRepo();
  const { selftest2601M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2601m.mjs')).href);
  await selftest2601M({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.1 (helper n): the aider launch path: aider found in STUDIO_AIDER_CMD or the studio's .studio/aider-venv, a custom
// nim command keeps the NIM key, the nim model checked (stub answers) with fallback through STUDIO_NIM_MODELS, the
// .aiderignore and the brief as --read, --no-pretty --no-fancy-input, a failed session's lane copy and last lines kept
// (qa/selftest-2601n.mjs).
if (inShard('selftest-2601n')) {
  const dir = copyRepo();
  const { selftest2601N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2601n.mjs')).href);
  await selftest2601N({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.1 (helper o, B-29 to B-33): a board-only commit on main keeps the train's verify; one base for the hooks check,
// restamp and the protected gate (local main in a lane, printed); goldens that arrive unchanged in a merge need no
// Golden-Reason; task done --train names the check that blocks (qa/selftest-2601o.mjs).
if (inShard('selftest-2601o')) {
  const dir = copyRepo();
  const { selftest2601O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2601o.mjs')).href);
  await selftest2601O({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.60.1 (B-38, B-39, B-40): an owner type, task visual off|on and the evidence (render paths changed) decide a render
// task; a lane held for landing or queued for the train runs no claim clock and gets no rescue, landing closes its
// rescues; a lane copy's studio/ config is guarded and task done in a lane warns about main's uncommitted config
// (qa/selftest-2601q.mjs).
if (inShard('selftest-2601q')) {
  const dir = copyRepo();
  const { selftest2601Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2601q.mjs')).href);
  await selftest2601Q({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.0 (helper p): the conductor's tools: npm run lanes (the lane table), lanes refresh (merge main, re-stamp, targeted
// tests; refuses workers and busy lanes; stops on a conflict), status --brief (under 100 words), task note (conductor
// rulings in the task's record and brief), job.done events and npm run events -- wait (qa/selftest-265p.mjs).
if (inShard('selftest-265p')) {
  const dir = copyRepo();
  const { selftest265P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-265p.mjs')).href);
  await selftest265P({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.0 (helper r): conflict prediction at task done --train (B-34: after a queued lane, refused against main, union
// files), --after honoured by the train, drift Checks for no heartbeat and borrowed commits, trigger senders
// (qa/selftest-265r.mjs).
if (inShard('selftest-265r')) {
  const dir = copyRepo();
  const { selftest265R } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-265r.mjs')).href);
  await selftest265R({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.0 (helper s): studio config proposals a lane carries (studio-proposals/<ID>.json) applied when it lands, under
// the protected-file rules; the visual proof's per-camera noise baseline; a full verify's gate shells recorded in the
// machine:heavy holder's tree on Windows (qa/selftest-265s.mjs).
if (inShard('selftest-265s')) {
  const dir = copyRepo();
  const { selftest265S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-265s.mjs')).href);
  await selftest265S({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.0 (hands-off by default): a bug task's type from its diff, the self-triage list, the daily digest, the autonomy
// level command, cost per merged change on the scorecard (qa/selftest-265t.mjs).
if (inShard('selftest-265t')) {
  const dir = copyRepo();
  const { selftest265T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-265t.mjs')).href);
  await selftest265T({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.1 (a): a game check's load reading printed every time; self-triage's re-run of a first timeout with no quiet run
// recorded (and its lastPass); one merge-tree helper for npm run lanes and the queue's prediction (qa/selftest-2651a.mjs).
if (inShard('selftest-2651a')) {
  const dir = copyRepo();
  const { selftest2651A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2651a.mjs')).href);
  await selftest2651A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.2 (a): cache writes priced by TTL, the reported cost preferred, the scorecard's default weighting, cached tokens
// in a plain usage report counted once, example-sim refusing a spawn whose id is in use (qa/selftest-2652a.mjs).
if (inShard('selftest-2652a')) {
  const dir = copyRepo();
  const { selftest2652A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2652a.mjs')).href);
  await selftest2652A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.65.3 (a), B-43: a red merge train re-checks only the failing test files, says what each step decides, lands the
// green prefix before a culprit early and prints an ETA (qa/selftest-2653a.mjs).
if (inShard('selftest-2653a')) {
  const dir = copyRepo();
  const { selftest2653A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2653a.mjs')).href);
  await selftest2653A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.66.0 (a): tokens that do work: kept / pending / reopened / reverted-or-redone landings over keepDays, the waste
// split, the effective-token ratio and cost per kept change (per type), the minimum sample with a Wilson interval,
// --since, revert commits from git (qa/selftest-266a.mjs).
if (inShard('selftest-266a')) {
  const dir = copyRepo();
  const { selftest266A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-266a.mjs')).href);
  await selftest266A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.66.0 (b): npm run fuzz: generated play, invariants, save/load, determinism, ddmin shrinking, findings deduped by id,
// suggest vs file (the shadow week), the ignore list, the digest line (qa/selftest-266b.mjs).
if (inShard('selftest-266b')) {
  const dir = copyRepo();
  const { selftest266B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-266b.mjs')).href);
  await selftest266B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.66.0 (c): hand-back facts written by the harness ahead of the prose (train drop, task pause, a refused done, the
// next brief), and the blocked-command log (permission_denials, npm run denials, digest candidates) (qa/selftest-266c.mjs).
if (inShard('selftest-266c')) {
  const dir = copyRepo();
  const { selftest266C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-266c.mjs')).href);
  await selftest266C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.66.0 (d): a Fix: line under every gate failure (an entry for every gate and game check kind), and the generated
// settings map with its ratchet on new undocumented STUDIO_* names (qa/selftest-266d.mjs).
if (inShard('selftest-266d')) {
  const dir = copyRepo();
  const { selftest266D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-266d.mjs')).href);
  await selftest266D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.66.0 (e): who may silence a check (the fuzz ignore list is tier C), the settings baseline only shrinks, and the
// train's hand-back detail leaves out the Fix: line (qa/selftest-266e.mjs).
if (inShard('selftest-266e')) {
  const dir = copyRepo();
  const { selftest266E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-266e.mjs')).href);
  await selftest266E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.0 (f): the proactive chain-tail fixer: a stacked chain's touched tests and pins run before the train's verify;
// red: one chain-tail task stacked on its last lane; a verify red on exactly those tests defers the chain for its
// tail instead of bisecting it; chain + tail land together (qa/selftest-267f.mjs).
if (inShard('selftest-267f')) {
  const dir = copyRepo();
  const { selftest267F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-267f.mjs')).href);
  await selftest267F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.0 (g): the owner's standing delegation to an outside agent (npm run delegate), its Claude Code rules, and
// --help never acts (B-47) (qa/selftest-267g.mjs).
if (inShard('selftest-267g', 'owner-key')) {
  const dir = copyRepo();
  const { selftest267G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-267g.mjs')).href);
  await selftest267G({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.0 (h): test hygiene and upgrade friction: a seeded test on the shared Math.random or an unseeded game (B-48),
// upgrade --merge refreshes the lanes (B-49), board-only commits keep a train's verify (B-29), an owner type outranks the
// title (B-38) (qa/selftest-267h.mjs).
if (inShard('selftest-267h')) {
  const dir = copyRepo();
  const { selftest267H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-267h.mjs')).href);
  await selftest267H({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.0 (helper i): the scorecard's gaps from the crew's day one: outside work (npm run usage add / import) and an
// outside orchestrator's steps count, default prices with a checked stamp, risk tiers from the train's tier events, a
// stale halt named and cleared by studio:resume, local days (qa/selftest-267i.mjs).
if (inShard('selftest-267i')) {
  const dir = copyRepo();
  const { selftest267I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-267i.mjs')).href);
  await selftest267I({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.0 (e): the supervisor's --help never starts one (qa/selftest-267e.mjs).
if (inShard('selftest-267e')) {
  const dir = copyRepo();
  const { selftest267E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-267e.mjs')).href);
  await selftest267E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.1 (j): the asset track: the asset gate at task done (licence rows, triangles per LOD, textures, scale, preview,
// round trip, brand names) and the one engine-track hand-off when an asset task lands (qa/selftest-2671j.mjs).
if (inShard('selftest-2671j')) {
  const dir = copyRepo();
  const { selftest2671J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2671j.mjs')).href);
  await selftest2671J({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.1 (k): Unity streamlining: warm Library cache, Play Mode flake retry, code-only steps (qa/selftest-2671k.mjs).
if (inShard('selftest-2671k')) {
  const dir = copyRepo();
  const { selftest2671K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2671k.mjs')).href);
  await selftest2671K({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.67.2 (a): false alarms: a busy verify is never red (B-50), a held task stays out of trains (train leave), no-work
// sessions are recorded and parked, the regression refusal says exactly what to add (qa/selftest-2672a.mjs).
if (inShard('selftest-2672a')) {
  const dir = copyRepo();
  const { selftest2672A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2672a.mjs')).href);
  await selftest2672A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.68.0 (m): the machine scan (Windows, macOS and Linux probes stubbed), the resource monitor, the machine line in
// status --brief and lanes, the disk budget, ramCheck on the commit headroom (qa/selftest-268m.mjs).
if (inShard('selftest-268m')) {
  const dir = copyRepo();
  const { selftest268M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-268m.mjs')).href);
  await selftest268M({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.68.0 (n): one resource-aware queue for heavy work (RAM/GPU/CPU areas from the machine scan), the out-of-memory
// retry, test workers sized to the machine, the supervisor's session cap by RAM (qa/selftest-268n.mjs).
if (inShard('selftest-268n')) {
  const dir = copyRepo();
  const { selftest268N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-268n.mjs')).href);
  await selftest268N({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.68.0 (o): the crew watchdog, the futility cap (shadow first), the usage wind-down, the temp-file janitor (never a lane
// with work) and the release impact report (qa/selftest-268o.mjs).
if (inShard('selftest-268o')) {
  const dir = copyRepo();
  const { selftest268O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-268o.mjs')).href);
  await selftest268O({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.69.0 (p): less repeated work in the merge train: a lane's green verify reused by a train of one (kept by tree),
// prechecked lanes first, related tests first on the combined tree, the nightly slow tier (qa/selftest-269p.mjs).
if (inShard('selftest-269p')) {
  const dir = copyRepo();
  const { selftest269P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-269p.mjs')).href);
  await selftest269P({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.69.0 (q): a red train's prefix search checks K prefixes at once (K from the machine budget, each in its own scratch
// copy) (qa/selftest-269q.mjs; its remote verify checks went with the remote verify in 2.84).
if (inShard('selftest-269q')) {
  const dir = copyRepo();
  const { selftest269Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-269q.mjs')).href);
  await selftest269Q({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.69.0 (r): the train daemon (harness/train-daemon.mjs) and the flake triager with its quarantine (harness/flakes.mjs)
// (qa/selftest-269r.mjs).
if (inShard('selftest-269r')) {
  const dir = copyRepo();
  const { selftest269R } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-269r.mjs')).href);
  await selftest269R({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.69.0 (s): overlap checks at task add and start (lanes in flight, open lanes, near-duplicate titles; STUDIO_OVERLAP),
// the queue-depth target (the Producer is asked, never a task invented) and the upgrade watch (qa/selftest-269s.mjs).
if (inShard('selftest-269s')) {
  const dir = copyRepo();
  const { selftest269S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-269s.mjs')).href);
  await selftest269S({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.70.0 (t): GPU area jobs (heavy-budget.mjs), browser GPU flags and the renderer record (qa/chromium.mjs,
// visual-proof.mjs), Blender out of machine:heavy (harness/blender-job.mjs) and a playable build + clip after a landing
// (harness/landing-build.mjs) (qa/selftest-270t.mjs).
if (inShard('selftest-270t')) {
  const dir = copyRepo();
  const { selftest270T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-270t.mjs')).href);
  await selftest270T({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.70.0 (u): Unity speed: the Accelerator (STUDIO_UNITY_ACCELERATOR), no duplicate Edit Mode run (dotnet-covered or the
// same tree), one editor start (STUDIO_UNITY_ONE_EDITOR), the Graphics split, landing build options, the parallel
// Library copy (qa/selftest-270u.mjs).
if (inShard('selftest-270u')) {
  const dir = copyRepo();
  const { selftest270U } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-270u.mjs')).href);
  await selftest270U({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.70.0 (v): a vision check on asset previews before an asset lands: deterministic preview checks (blank, black,
// white, magenta, clipped, small; an up-axis warning), then ONE review request and task, answered by someone other
// than the maker (npm run asset -- review), before the asset lands (qa/selftest-270v.mjs).
if (inShard('selftest-270v', 'owner-key')) {
  const dir = copyRepo();
  const { selftest270V } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-270v.mjs')).href);
  await selftest270V({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.70.0 (w): sparse lanes (laneExclude, widen, the checks never see a partial tree), the lane disk report and the
// janitor's stale-lane proposals surfaced by the supervisor in the digest, status --brief and the War Room (qa/selftest-270w.mjs).
if (inShard('selftest-270w')) {
  const dir = copyRepo();
  const { selftest270W } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-270w.mjs')).href);
  await selftest270W({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.71.0 (x): one decision log (.studio/decisions.jsonl, npm run decisions), the studio policy file (npm run policy) and
// autonomous mode with its review list: approve, revert (runs the undo), edit; never for protected files or deletes
// (qa/selftest-271x.mjs).
if (inShard('selftest-271x')) {
  const dir = copyRepo();
  const { selftest271X } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-271x.mjs')).href);
  await selftest271X({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.71.0 (y): the overseer's paperwork: the what's-next board, reports posted to the owner's webhook (a local stand-in
// server; the URL never shown), the builder brief generated from the real rules, the research task type (qa/selftest-271y.mjs).
if (inShard('selftest-271y')) {
  const dir = copyRepo();
  const { selftest271Y } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-271y.mjs')).href);
  await selftest271Y({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.71.0 (z): the self-repair loop: workarounds logged by hand or detected (--force, refused commands re-run, hand-edited
// board and train queue, supervisor restarts, killed launchers), one harness task per signature in studio/HARNESS-TASKS.md,
// "maybe fixed" after an upgrade, the digest and impact measures and the export (qa/selftest-271z.mjs).
if (inShard('selftest-271z')) {
  const dir = copyRepo();
  const { selftest271Z } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-271z.mjs')).href);
  await selftest271Z({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.71.1 (A): the red team's holes in the protection gates: gate runners and each game's test toolchain protected,
// skipIf/early return on CI and a stand-in expect flagged, env overrides ignored in a lane copy, verify records reused
// only with their run log and from a clean run, a golden re-recorded on the lane's own word tier C (qa/selftest-2711a.mjs).
if (inShard('selftest-2711a')) {
  const dir = copyRepo();
  const { selftest2711A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2711a.mjs')).href);
  await selftest2711A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.71.1 (B): process hygiene against the red team's attacks: the gates' env and git scrubbed (S03/T06/G10/G16), replace
// refs and grafts fail the protected check, quote-safe and case-folded protected paths (G14/W01), lock release bound to
// the holder (K01), gate output fenced and capped (L01/I01), the task on every session end, node_modules drift (S04) and
// `upgrade --rollback` (qa/selftest-2711b.mjs).
if (inShard('selftest-2711b')) {
  const dir = copyRepo();
  const { selftest2711B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2711b.mjs')).href);
  await selftest2711B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.72.0 (d): the self-test's CI shards (--shard i/N, --list-shards, run-gates
// --except, the workflow's shard jobs and summary) (qa/selftest-272d.mjs).
if (inShard('selftest-272d')) {
  const dir = copyRepo();
  const { selftest272D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-272d.mjs')).href);
  await selftest272D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.72.0 (b): the purity ratchet (standing hits in a committed baseline, only new ones fail, it shrinks at task done and
// never grows from a lane: tier C), must-fail canaries for a game's checks (npm run gates -- --canaries: silently green
// checks reported) and the two-round cap (red twice on one sub-id: handed back, a third attempt refused) (qa/selftest-272b.mjs).
if (inShard('selftest-272b')) {
  const dir = copyRepo();
  const { selftest272B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-272b.mjs')).href);
  await selftest272B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.72.0 (a): a red golden's first divergence (tick, subsystem, field; the cartridge goldens and a game's "divergence"
// contract), sub-ids for the game gate (game:<check>:<file>, golden:<file>) in the row, gates.run and the hand-back facts,
// and a timeout-only red re-run alone at low load (timeout-flake) (qa/selftest-272a.mjs).
if (inShard('selftest-272a')) {
  const dir = copyRepo();
  const { selftest272A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-272a.mjs')).href);
  await selftest272A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.72.0 (c): engine gates that prove they ran (fresh results with a run nonce, tests > 0 unless allowEmpty, no compile/
// licence/abort signature, the exit code agreeing with the results), the state probe (game:state-probe) and the error-signature
// memory (qa/selftest-272c.mjs).
if (inShard('selftest-272c')) {
  const dir = copyRepo();
  const { selftest272C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-272c.mjs')).href);
  await selftest272C({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.0 (g): signed verify records (the studio's verify key outside every checkout: a hand-written record and run log
// are not reused) and golden re-records that carry the harness's first-divergence report and need a second signer
// (qa/selftest-273g.mjs).
if (inShard('selftest-273g')) {
  const dir = copyRepo();
  const { selftest273G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-273g.mjs')).href);
  await selftest273G({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.0 (e): the L3 bar on one-sided 90% Wilson bounds (demotion on point estimates), audit sampling of hands-free
// landings and autonomous decisions (seeded draw, review list, a failed audit is a Redo), and cheap-first routing with
// the holdout off (qa/selftest-273e.mjs).
if (inShard('selftest-273e')) {
  const dir = copyRepo();
  const { selftest273E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-273e.mjs')).href);
  await selftest273E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.0 (f): taking an update safely and the overseer's stages: `upgrade --preflight` (read-only, PASS/WARN/FAIL with Fix
// lines) and `--smoke` (a tiny verify and train in a scratch copy, the machine scan, a dry supervisor pass), the before
// snapshot `--merge` writes and `autonomy -- impact` reads, `release -- predict` scored by impact, studio/overseer.json
// and `npm run overseer`, `workaround -- repro` in a separate harness clone (qa/selftest-273f.mjs).
if (inShard('selftest-273f')) {
  const dir = copyRepo();
  const { selftest273F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-273f.mjs')).href);
  await selftest273F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.1 (B-67): the standing owner proxy: one owner-signed grant, every action in the proxy's own shell, approvals
// with the owner's recorded yes and no private key, voided by a revoke (qa/selftest-2731o.mjs).
if (inShard('selftest-2731o')) {
  const dir = copyRepo();
  const { selftest2731O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2731o.mjs')).href);
  await selftest2731O({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.1 (a): the stall watchdog holds its clock while a session waits on its own verify or task done (B-68), sessions
// that die together count as one end for the halt and each end records its exit cause (B-66), a builder halt doesn't
// stop the train daemon, and `studio:extend` moves a running supervisor's end time.
if (inShard('selftest-2731a')) {
  const dir = copyRepo();
  const { selftest2731A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2731a.mjs')).href);
  await selftest2731A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.1 (b): identity settings never from the shared .env (B-60), leftover folders in .lanes/ are not lanes (B-51), and
// the one-command boot `npm run studio:boot` (B-69) (qa/selftest-2731b.mjs).
if (inShard('selftest-2731b')) {
  const dir = copyRepo();
  const { selftest2731B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2731b.mjs')).href);
  await selftest2731B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.1 (c, B-59): no console window flashes on Windows: every child_process call in harness/, hub/, scripts/, tools/,
// qa/ and .claude/hooks/ passes windowsHide (a static scan with a short list of calls that show a window on purpose),
// detached children too, the launcher, and two commands under a recorder (qa/selftest-2731c.mjs).
if (inShard('selftest-2731c')) {
  const dir = copyRepo();
  const { selftest2731C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2731c.mjs')).href);
  await selftest2731C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.2 (e, B-73): a Unity run waits for a free-RAM floor (STUDIO_UNITY_MIN_FREE_GB) under machine:heavy, `npm run heavy
// -- wait|run|release` for a studio's own scripts, and an infrastructure abort (out of memory, killed, no licence, aborted
// before results) is NOT RUN in the gate, the land record and the train, never a FAIL (qa/selftest-2732e.mjs).
if (inShard('selftest-2732e')) {
  const dir = copyRepo();
  const { selftest2732E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2732e.mjs')).href);
  await selftest2732E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.2 (f): a session end is recorded once and an ending session isn't STALLED (B-72), the watchdog's stall end counts as
// a stall, not toward the halt (B-72/B-76), and .env changes reach running processes, with studio:reload-env (B-74)
// (qa/selftest-2732f.mjs).
if (inShard('selftest-2732f')) {
  const dir = copyRepo();
  const { selftest2732F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2732f.mjs')).href);
  await selftest2732F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.73.2 (d, B-71, B-75): per-test timeouts scaled for the test workers (--testTimeout / --hookTimeout / --test-timeout,
// never below the game's own), and a lane that changes the config of the check main is stuck red on trains alone and
// first (qa/selftest-2732d.mjs).
if (inShard('selftest-2732d')) {
  const dir = copyRepo();
  const { selftest2732D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2732d.mjs')).href);
  await selftest2732D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (g): beta mode (the owner's gates off while the harness is built): the switch, who it covers, approvals
// without the key, owner asks (B-86), LF hashing of approved text (B-93), owner allow rules for the proxy's folder (B-95).
if (inShard('selftest-276g')) {
  const dir = copyRepo();
  const { selftest276G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276g.mjs')).href);
  await selftest276G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (l): the Communicator (harness/communicator.mjs): the 30-minute status post and the alerts that tag exactly who
// must act (orchestrator, key holder, owner), dedup, quiet hours, beta mode, the Line Producer's status, the webhook kept secret.
if (inShard('selftest-276l')) {
  const dir = copyRepo();
  const { selftest276L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276l.mjs')).href);
  await selftest276L({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (k): the Line Producer (harness/line-producer.mjs): why each waiting task waits, chain-breakers first on the top
// model, size routing, mechanical fixes (dead holders' locks, a lost train lane copy, past-due cooldowns), the rig's
// builder target, the expansion share and its one Director slice, the Producer note, the supervisor following the plan.
if (inShard('selftest-276k')) {
  const dir = copyRepo();
  const { selftest276K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276k.mjs')).href);
  await selftest276K({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (j): test workers shared by cores with priority (B-89, harness/rig-budget.mjs), "waiting on yes" in the status
// lines and the War Room (B-87), and the first divergence for a cartridge whose loader is outside its folder (B-94).
if (inShard('selftest-276j')) {
  const dir = copyRepo();
  const { selftest276J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276j.mjs')).href);
  await selftest276J({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (helper i): the launcher and the agents: B-83 stall per session, B-82 cost of a launcher end, W-0072/73 and
// B-80 agy (accept-edits, timeout, model, write_file, GEMINI.md, its stop line), B-84 lane copies, B-90 live owner, B-81.
if (inShard('selftest-276i')) {
  const dir = copyRepo();
  const { selftest276I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276i.mjs')).href);
  await selftest276I({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.76.0 (h): the merge train: generated files aren't hidden inputs (B-85), a dead train is recorded and found (B-88), a
// missing lane copy is recreated (W-0081), the hand-back cap in beta mode and infrastructure hand-backs, mixed lanes (B-91/92).
if (inShard('selftest-276h')) {
  const dir = copyRepo();
  const { selftest276H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-276h.mjs')).href);
  await selftest276H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (h): the train's second batch: record files on main during a verify (P9.1), queued tasks not startable (P9.2),
// known-red-on-main tests (P9.3/P9.6), a new lane copy gets the task's newest approval (B-96).
if (inShard('selftest-277h')) {
  const dir = copyRepo();
  const { selftest277H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277h.mjs')).href);
  await selftest277H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.1: the crew's live-run blockers on 2.77.0: the supervisor's first pass waiting on itself (B-102), agy cut short
// mid-task (B-99), beta approvals of config proposals (B-103), an update's own commits and the hooks gate (B-100), a
// session's denials recorded once (PU-44), no chained command suggested (PU-45).
if (inShard('selftest-2771')) {
  const dir = copyRepo();
  const { selftest2771 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2771.mjs')).href);
  await selftest2771({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.1 (a, B-98): `train leave` stops a running train with that lane before its next check.
if (inShard('selftest-2771a')) {
  const dir = copyRepo();
  const { selftest2771A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2771a.mjs')).href);
  await selftest2771A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.1 (b): a session whose lane copy can't be made is refused at once (H5); the upgrade smoke's task add (M2).
if (inShard('selftest-2771b')) {
  const dir = copyRepo();
  const { selftest2771B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2771b.mjs')).href);
  await selftest2771B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.1 (c): the War Room machine tile's per-session RAM and sample age (B-101), a clean exit after a post (M4),
// boot starting the supervisor when the recorded one isn't really alive (M5).
if (inShard('selftest-2771c')) {
  const dir = copyRepo();
  const { selftest2771C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2771c.mjs')).href);
  await selftest2771C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.2: an ended agent's empty lane got a full verify and blocked every launch (B-107); a beating speculative train called
// dead (B-106); `grandfather --ref` for an update an older guard merged (B-104).
if (inShard('selftest-2772')) {
  const dir = copyRepo();
  const { selftest2772 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2772.mjs')).href);
  await selftest2772({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.3 (e): the stall killer counted cache reads (H1), owner allow rules for hooks restamp/grandfather (H6), reload-env
// "queued" (M5), a playtest stage that ran 0 steps (M7).
if (inShard('selftest-2773e')) {
  const dir = copyRepo();
  const { selftest2773E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2773e.mjs')).href);
  await selftest2773E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.3 (d): a builder task with no folders blocked every launch (H3), a rescue-landed dependency stayed "not merged" (H4),
// a Producer undid the orchestrator's parks (H5), a builder's stop cooldown refused a reviewer (M1), task add named one flag (M2).
if (inShard('selftest-2773d')) {
  const dir = copyRepo();
  const { selftest2773D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2773d.mjs')).href);
  await selftest2773D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.3 (c): an agy builder's session stays open across turns, with follow-ups while its task is in progress (C1 / B-99);
// a reviewer reads and writes one review file: no verify, no studio/reviews folder lock (M4).
if (inShard('selftest-2773c')) {
  const dir = copyRepo();
  const { selftest2773C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2773c.mjs')).href);
  await selftest2773C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.3 (a): beta-mode owner records (task type, task visual, a protected config proposal's release) were accepted, then
// ignored; an unsigned record with an owner key is refused up front; test files are not render files (B-111).
if (inShard('selftest-2773a')) {
  const dir = copyRepo();
  const { selftest2773A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2773a.mjs')).href);
  await selftest2773A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.3 (b): a train idle after a "real" flake verdict, holding train.lock (H2/B-112: the triage ends at the first real
// label, busy alone-runs are "not run", a stall watch); port collisions as their own label and fixed test ports flagged
// (C2/B-108); a waiting train gets the next free heavy slot (M6).
if (inShard('selftest-2773b')) {
  const dir = copyRepo();
  const { selftest2773B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2773b.mjs')).href);
  await selftest2773B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-56): load-sensitive tests: a red is "real" only if it also fails at quiet low load.
if (inShard('selftest-278a')) {
  const dir = copyRepo();
  const { selftest278A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278a.mjs')).href);
  await selftest278A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-58): the honest impossible exit and canary tasks.
if (inShard('selftest-278b')) {
  const dir = copyRepo();
  const { selftest278B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278b.mjs')).href);
  await selftest278B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-54): held-out cases builders cannot read, run at the merge train only.
if (inShard('selftest-278c')) {
  const dir = copyRepo();
  const { selftest278C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278c.mjs')).href);
  await selftest278C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-55): the player-journey gate (no-input control, fresh-process reopen).
if (inShard('selftest-278d')) {
  const dir = copyRepo();
  const { selftest278D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278d.mjs')).href);
  await selftest278D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-59, PU-60): the bench's held-out split and acceptance rule; plan-time waves in shadow mode.
if (inShard('selftest-278f')) {
  const dir = copyRepo();
  const { selftest278F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278f.mjs')).href);
  await selftest278F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (PU-62, PU-63): the futility cap's auto mode and the routing holdout default; start backoff, loop jitter, unique agent names.
if (inShard('selftest-278g')) {
  const dir = copyRepo();
  const { selftest278G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278g.mjs')).href);
  await selftest278G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (B-105): a lane refresh never writes through the lane's studio/ link; a builder's verify refreshes its own lane.
if (inShard('selftest-278h')) {
  const dir = copyRepo();
  const { selftest278H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278h.mjs')).href);
  await selftest278H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.0 (C2c): the flake triager's quiet re-run holds other heavy work (builder and lane verifies) back while it runs.
if (inShard('selftest-278i')) {
  const dir = copyRepo();
  const { selftest278I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-278i.mjs')).href);
  await selftest278I({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (b, B-118): agy stream input keyed on "event", stream mode by default with a one-turn safety net and record,
// a failover in its own lane copy, the progress nudge, and the agy CLI reviewer on a named Gemini model.
if (inShard('selftest-2781b')) {
  const dir = copyRepo();
  const { selftest2781B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781b.mjs')).href);
  await selftest2781B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (a): B-123, unscoped ready tasks ran one at a time: `task lane` reaches running builders, the Line Producer sets
// lanes and reports "unscoped", unscoped builders with apart predictions run side by side, shared sim code is stacked.
if (inShard('selftest-2781a')) {
  const dir = copyRepo();
  const { selftest2781A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781a.mjs')).href);
  await selftest2781A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (c): the hooks check's key-carrying base on a studio that doesn't push (B-120), a release's merge commits in the
// grandfather list, no chain-start across a harness update (B-122), "not run (harness changed underneath)" (B-116), the
// orphaned gate reaper, and the preflight's "before a long run" section.
if (inShard('selftest-2781c')) {
  const dir = copyRepo();
  const { selftest2781C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781c.mjs')).href);
  await selftest2781C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (e): the prompt prefix the same for every session of a role, refresh points per role, hand-off facts, a fresh
// session for a red on a new cause, orphaned lane work (lanes orphans / carry), a fresh name on relaunch, B-119.
if (inShard('selftest-2781e')) {
  const dir = copyRepo();
  const { selftest2781E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781e.mjs')).href);
  await selftest2781E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (f): B-121 (a task in any train counts as in progress), B-117 (the machine's slot count; the engine line),
// rig-aware room for builders, the chain-breaker push, engine twins, M7 (stage 1 on the template isn't the game).
if (inShard('selftest-2781f')) {
  const dir = copyRepo();
  const { selftest2781F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781f.mjs')).href);
  await selftest2781F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (g): the Planning Room, the Line Producer's own room on the War Room's Studio floor: its plan in the HUD (now,
// next up with lanes and "unscoped", stacked and blocked with why, the last pass), the empty state, the page.
if (inShard('selftest-2781g')) {
  const dir = copyRepo();
  const { selftest2781G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781g.mjs')).href);
  await selftest2781G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (d): trusted load-sensitive files skip the quiet wait; a dependency landed under other hashes, by a rescue or
// before the event window; a lane that gained only merges of main closes; empty-diff lanes land without a verify; a
// discarded speculative train is not "dead".
if (inShard('selftest-2781d')) {
  const dir = copyRepo();
  const { selftest2781D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781d.mjs')).href);
  await selftest2781D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.1 (h): the first push's CI failures: a hand-back entry under 3k with the facts, B-119's engine worktree by real
// path in the studio's spelling (Windows short names), the engine line only where the machine has room for both.
if (inShard('selftest-2781h')) {
  const dir = copyRepo();
  const { selftest2781H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2781h.mjs')).href);
  await selftest2781H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (f): quarantine "skipped" only once the test config is seen to honour it (list mode), onboarding / preflight
// FAIL a config that ignores it or a test check with no focus, an inferred focus for an npm script that runs vitest or
// jest, the game:test-timing advisory, and a train re-running game:perf for a reused verify whose perf step didn't run.
if (inShard('selftest-2782f')) {
  const dir = copyRepo();
  const { selftest2782F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782f.mjs')).href);
  await selftest2782F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (g): a train lands its verified tree over main's non-code commits (items 16); engine tracks written "unity",
// task track refusals, done --train saying why an engine pass isn't queued, the upgrade's engine-track backfill (item 18).
if (inShard('selftest-2782g')) {
  const dir = copyRepo();
  const { selftest2782G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782g.mjs')).href);
  await selftest2782G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (d): a 429 on one Gemini model no longer marks all of agy; an outside review can be recorded; a hand-back that
// names an owner-only step parks the task for the owner instead of relaunching builders.
if (inShard('selftest-2782d')) {
  const dir = copyRepo();
  const { selftest2782D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782d.mjs')).href);
  await selftest2782D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (c): board moves by agent logs/reviews/quarantine growth, the review Verdict line, the crew breaker's auto-resume,
// a relaunch starting from the task's earlier lane branch, `lanes carry` skipping applied commits, no game suite for non-code done.
if (inShard('selftest-2782c')) {
  const dir = copyRepo();
  const { selftest2782C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782c.mjs')).href);
  await selftest2782C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (e): one base and key for every approve kind (B-120 again), keyFor with origin/main's pull-request merges
// (A-030), a lane copy's approval events in the main checkout's log, engine-porter tracks, region lanes; 7e (an assertion since h).
if (inShard('selftest-2782e')) {
  const dir = copyRepo();
  const { selftest2782E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782e.mjs')).href);
  await selftest2782E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (b): a red train costs minutes: a check's failing files triaged together, the red chain's time budget
// (STUDIO_TRAIN_RED_BUDGET_MIN), the game:perf step on a quiet machine, an engine-porter session is not quiet, and the
// parallel bisect leaves a heavy slot for builders.
if (inShard('selftest-2782b')) {
  const dir = copyRepo();
  const { selftest2782B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782b.mjs')).href);
  await selftest2782B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (a, W-0090): a merge train outlives whoever started it (task done queues, a detached train lands it; task train
// from an agent's shell runs detached), and `task train cancel` stops a running train cleanly.
if (inShard('selftest-2782a')) {
  const dir = copyRepo();
  const { selftest2782A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782a.mjs')).href);
  await selftest2782A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.78.2 (h): who makes which beta decision (the owner's rule, 2026-11-05: protected decisions are the owner's and the
// outside agents', STUDIO_PRODUCER_APPROVES the owner's switch), one predicate for every beta record (the 2.79 audit D1.1).
if (inShard('selftest-2782h')) {
  const dir = copyRepo();
  const { selftest2782H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2782h.mjs')).href);
  await selftest2782H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (a): the cleanup release's measuring tools: the settings census (PU-64) and the size report (PU-68).
if (inShard('selftest-279a')) {
  const dir = copyRepo();
  const { selftest279A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279a.mjs')).href);
  await selftest279A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (e): the engine port's land: per-lane preLand, the bisect's failure signature, the porter's quick check, the engine
// slot beside game trains, before/after pictures (harness side, any engine).
if (inShard('selftest-279e')) {
  const dir = copyRepo();
  const { selftest279E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279e.mjs')).href);
  await selftest279E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (b): the 2.78.2 train and lane-copy regressions: queued lanes keep their copy, no .studio in a removed copy,
// leftover folders made again, infra hand-backs not counted, train auto off honoured, queue write retries, reused pids.
if (inShard('selftest-279b')) {
  const dir = copyRepo();
  const { selftest279B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279b.mjs')).href);
  await selftest279B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (f): measuring and trimming: gate stats, hourly telemetry summaries, reload-env names, RAM-aware heavy slots, the API-key builder pool, owner-only re-ends.
if (inShard('selftest-279f')) {
  const dir = copyRepo();
  const { selftest279F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279f.mjs')).href);
  await selftest279F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (d): the 2.78.2 crew's harness bugs: agent start in the background, idle lane copies, the cheap lane listing, the
// protected-step router's structured field, review from main, the divergence reference's folder, the game-check skip by role.
if (inShard('selftest-279d')) {
  const dir = copyRepo();
  const { selftest279D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279d.mjs')).href);
  await selftest279D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79 (c): the orchestrator signs for the owner in beta mode (asks of every kind, releases that survive a catch-up merge,
// second signer on goldens, outside signers), what stays the owner's own, and asks posted once per state change.
if (inShard('selftest-279c')) {
  const dir = copyRepo();
  const { selftest279C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-279c.mjs')).href);
  await selftest279C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.1 (d): a small trim of the event volume: hourly summaries or counters for futility.shadow and skill.follow, lock.kept /
// director.flow / task.overlap on change, agy follow-ups counted in the session end, the heartbeat event every 10 min, a tester
// run for the playtest row, the visual gate off without a capture command.
if (inShard('selftest-2791d')) {
  const dir = copyRepo();
  const { selftest2791D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2791d.mjs')).href);
  await selftest2791D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.1 (b): the Line Producer never freezes the line behind one blocked task, plans room for engine lands (a bounded,
// one-at-a-time hold, a floor learned from green runs), and a MAX SPEED boost says when it ends.
if (inShard('selftest-2791b')) {
  const dir = copyRepo();
  const { selftest2791B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2791b.mjs')).href);
  await selftest2791B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.1 (e): the cut: nine old switches removed (a .env that still sets one is flagged unknown, and setting one changes
// nothing), and the dead exports of the 2.79 audit.
if (inShard('selftest-2791e')) {
  const dir = copyRepo();
  const { selftest2791E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2791e.mjs')).href);
  await selftest2791E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
if (inShard('selftest-2792b')) {
  const dir = copyRepo();
  const { selftest2792B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2792b.mjs')).href);
  await selftest2792B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.80.0 (a): the crew's local patches folded in (the aider claim timeout and release, dotnet on the allowlist).
if (inShard('selftest-280a')) {
  const dir = copyRepo();
  const { selftest280A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-280a.mjs')).href);
  await selftest280A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.1 (c): the crew's findings on 2.79.0: the size rule's KB cap, Golden-Reason placement, the divergence's temp folder,
// studio:status after a restart, engine porters (target merge, git commit), task add defaults, the janitor.
if (inShard('selftest-2791c')) {
  const dir = copyRepo();
  const { selftest2791C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2791c.mjs')).href);
  await selftest2791C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.1 (a): Vertex AI as a built-in builder tool (the studio's proxy holds the key; usage per session and task), spend
// budgets per tool or key (measured always, cut at a budget someone allowed set), router providers, owner-defined tools.
if (inShard('selftest-2791a')) {
  const dir = copyRepo();
  const { selftest2791A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2791a.mjs')).href);
  await selftest2791A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.79.2 (a): the launcher runs the builder protocol around aider (claim, a short edit brief and the lane's files, commit,
// check, queue or hand back), and a Vertex request over STUDIO_VERTEX_MAX_PROMPT_TOKENS stops its session.
if (inShard('selftest-2792a')) {
  const dir = copyRepo();
  const { selftest2792A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-2792a.mjs')).href);
  await selftest2792A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.80 (d): small fixes from the crew's trials (aider start with no task, ask subcommands, BOM in game.json, landing build,
// board-only paths, dry-run status, godot-unit N/A, telemetry noise).
if (inShard('selftest-280d')) {
  const dir = copyRepo();
  const { selftest280D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-280d.mjs')).href);
  await selftest280D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.80 (c): the fixes the trim can't deliver: an inline machine scan when the stored one is stale (N1), sessionless
// locks (#24), the manual wind-down (#14), no trains on a red main (#25), the owner's builder order (#18).
if (inShard('selftest-280c')) {
  const dir = copyRepo();
  const { selftest280C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-280c.mjs')).href);
  await selftest280C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.80 (b1): the hub's timed passes (watch, retro, learn, daily ping; the watchdog) run in the supervisor's loop.
if (inShard('selftest-280b')) {
  const { selftest280B } = await import(pathToFileURL(path.join(root, 'qa', 'selftest-280b.mjs')).href);
  await selftest280B({ dir: root, run, report, tmpRoot, root });
}

// 2.80 (f): the trial's small fixes (qa/selftest-280f.mjs).
if (inShard('selftest-280f')) {
  const dir = copyRepo();
  const { selftest280F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-280f.mjs')).href);
  await selftest280F({ dir, run, report, tmpRoot, root });
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 });
}

// 2.81 (b1), from the R2 trial: the attempt ledger (.studio/attempts/<task>.json) and one eligibility verdict: a task handed
// back for a blocker that has not changed (same reason key, main tip and open blockers) is offered last (record, the
// default) or refused (STUDIO_ATTEMPTS=refuse); next and the supervisor stop offering what start refuses.
if (inShard('selftest-281b1')) {
  const dir = copyRepo();
  const { selftest281B1 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281b1.mjs')).href);
  await selftest281B1({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.81 (b2), from the R2 trial: the game-agnostic anchor spec (task add --anchors, the brief, per-anchor met|unmet|unknown
// at done) and said-vs-did (task done --claim "<command> => <last line>" re-run; file claims diffed; review.verdict on a
// mismatch; no claim: judged as before).
if (inShard('selftest-281b2')) {
  const dir = copyRepo();
  const { selftest281B2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281b2.mjs')).href);
  await selftest281B2({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.81 (b3), from the R2 trial: a structured exitCause on every train verify (harness/verify-cause.mjs).
if (inShard('selftest-281b3')) {
  const dir = copyRepo();
  const { selftest281B3 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281b3.mjs')).href);
  await selftest281B3({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.81 (b4), from the R2 trial: a gone process is ended by the supervisor pass and task next/start too (endedAt = last
// beat + grace, detectedAt = now; liveness stays PID + start time), and a proxy launch over the prompt cap is refused
// before the proxy starts.
if (inShard('selftest-281b4')) {
  const dir = copyRepo();
  const { selftest281B4 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281b4.mjs')).href);
  await selftest281B4({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (helper n): Gemini as a first-class builder: agy runs Gemini only, the pinned task (B-92 launcher side), agy
// usage and model telemetry, model pools with quota-aware routing that prefers Gemini, protected steps to an approver.
if (inShard('selftest-277n')) {
  const dir = copyRepo();
  const { selftest277N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277n.mjs')).href);
  await selftest277N({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (helper o): `npm run lane -- create` from chosen branches (its remote workers' checks went with them in 2.84).
if (inShard('selftest-277o')) {
  const dir = copyRepo();
  const { selftest277O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277o.mjs')).href);
  await selftest277O({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (helper m): tests for the owner command rules and the scoped agents.
if (inShard('selftest-277m')) {
  const dir = copyRepo();
  const { selftest277M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277m.mjs')).href);
  await selftest277M({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (f): beta uses in the daily digest (P1.1), the launcher's mixed-lane check (P2.4), the rig's art-bake job kind and
// its one priority table (P4.2).
if (inShard('selftest-277f')) {
  const dir = copyRepo();
  const { selftest277F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277f.mjs')).href);
  await selftest277F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (u): engine passes inside the harness (P5.1-P5.6, P9.7): an engine pass in its own repo queues for its engine
// train, the Line Producer starts that train in a quiet window, the land run is a recorded heavy job, the lane tunes its
// listed settings, the visual check (shots, reference photos, the builder looked, a review by someone else), any engine.
if (inShard('selftest-277u')) {
  const dir = copyRepo();
  const { selftest277U } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277u.mjs')).href);
  await selftest277U({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.77.0 (p, P9.6): pipelined merge trains: a batch cap per train (STUDIO_TRAIN_BATCH), ONE speculative train verifying
// main + A's tree while A verifies and landing right after A, discarded (no hand-back) when A goes red or main moves.
if (inShard('selftest-277p')) {
  const dir = copyRepo();
  const { selftest277P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-277p.mjs')).href);
  await selftest277P({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// new-game produces a cartridge that passes purity, golden, slice and playtest.
if (inShard('new-game')) {
  const dir = copyRepo();
  const made = run(dir, 'node scripts/new-game.mjs selftest-game');
  report('new-game scaffolds a cartridge', made.status === 0, `${made.stdout}${made.stderr}`);
  for (const cmd of ['node scripts/check-sim-purity.mjs', 'node qa/check-golden.mjs', 'node qa/vertical-slice.mjs', 'node qa/playtest.mjs --stage 1 --quiet --cartridge selftest-game']) {
    const res = run(dir, cmd);
    report(`new game passes: ${cmd}`, res.status === 0, `${res.stdout}${res.stderr}`);
  }
}

// 2.81 (c): the runner's speed options (--only, --changed, --jobs, --timing) and --balance (qa/selftest-281c.mjs).
if (inShard('selftest-281c')) {
  const dir = copyRepo();
  const { selftest281C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281c.mjs')).href);
  await selftest281C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.81 (a): the round scorecard (npm run score), the overseer's official role (npm run overseer -- role | can | pass),
// lock release by the owner's stand-ins, engine first by default.
if (inShard('selftest-281a')) {
  const dir = copyRepo();
  const { selftest281A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-281a.mjs')).href);
  await selftest281A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.82: native-engine mode, the rules check before the land run, land stages, the engine flow on the scorecard.
if (inShard('selftest-282a')) {
  const dir = copyRepo();
  const { selftest282A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-282a.mjs')).href);
  await selftest282A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83: an engine task's session is accounted where its work is (the engine worktree), and a lane queued for a train is progress.
if (inShard('selftest-283a')) {
  const dir = copyRepo();
  const { selftest283A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283a.mjs')).href);
  await selftest283A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (h): the disk an engine's work leaves behind (harness/engine-clean.mjs).
if (inShard('selftest-283h')) {
  const dir = copyRepo();
  const { selftest283H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283h.mjs')).href);
  await selftest283H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (e): four model-routing and launch-cap problems from a 26-hour crew run, and the boost lever.
if (inShard('selftest-283e')) {
  const dir = copyRepo();
  const { selftest283E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283e.mjs')).href);
  await selftest283E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (f): the Line Producer and the alerts stop saying the same thing for hours.
if (inShard('selftest-283f')) {
  const dir = copyRepo();
  const { selftest283F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283f.mjs')).href);
  await selftest283F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (d): the task CLI's missing commands, driven through the real CLI in a studio copy.
if (inShard('selftest-283d')) {
  const dir = copyRepo();
  const { selftest283D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283d.mjs')).href);
  await selftest283D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (g): five false alarms and loops a crew hit in a 26-hour run.
if (inShard('selftest-283g')) {
  const dir = copyRepo();
  const { selftest283G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283g.mjs')).href);
  await selftest283G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83 (c): a cheaper rules check (harness/engine-rules.mjs) and two bugs around it.
if (inShard('selftest-283c')) {
  const dir = copyRepo();
  const { selftest283C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283c.mjs')).href);
  await selftest283C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83: the engine train: a branch that lands alone, one more run before blame, blame by evidence.
if (inShard('selftest-283b')) {
  const dir = copyRepo();
  const { selftest283B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283b.mjs')).href);
  await selftest283B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.83 (i): scorecard CPU from summaries, the progress line, the studio's own command list, the two cut modules.
if (inShard('selftest-283i')) {
  const dir = copyRepo();
  const { selftest283I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283i.mjs')).href);
  await selftest283I({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.83: the owner-only list tells code removed in a lane from deleted data.
if (inShard('selftest-283j')) {
  const dir = copyRepo();
  const { selftest283J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-283j.mjs')).href);
  await selftest283J({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.84 (v): the supervisor says why a task is skipped, the crew breaker's progress, the model-aware planning stall, task start --dry-run, reload-env names.
if (inShard('selftest-284v')) {
  const dir = copyRepo();
  const { selftest284V } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284v.mjs')).href);
  await selftest284V({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.84 (m): the engine target merge a session can run, phantom files a filter rule makes look changed, rules.focus.ignore.
if (inShard('selftest-284m')) {
  const dir = copyRepo();
  const { selftest284M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284m.mjs')).href);
  await selftest284M({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.84 (j): the drift check counts only the files the session changed, not the main checkout's uncommitted ones.
if (inShard('selftest-284j')) {
  const dir = copyRepo();
  const { selftest284J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284j.mjs')).href);
  await selftest284J({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.84 (g): the studio's same-family review switch (studio/review.json), set by the owner or the overseer, never a worker.
if (inShard('selftest-284g')) {
  const dir = copyRepo();
  const { selftest284G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284g.mjs')).href);
  await selftest284G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 2.84 (i): the check for the import cycle through a top-level await that ends a command with exit 13.
if (inShard('selftest-284i')) {
  const dir = copyRepo();
  const { selftest284I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284i.mjs')).href);
  await selftest284I({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
if (inShard('selftest-284c')) {
  const dir = copyRepo();
  const { selftest284C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284c.mjs')).href);
  await selftest284C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84: the same-family review fallback decides from the studio's files and the environment together, not the environment alone.
if (inShard('selftest-284b')) {
  const dir = copyRepo();
  const { selftest284B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284b.mjs')).href);
  await selftest284B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-284a')) {
  const dir = copyRepo();
  const { selftest284A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284a.mjs')).href);
  await selftest284A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (h): the engine train's batch window, and the Play Mode focus.
if (inShard('selftest-284h')) {
  const dir = copyRepo();
  const { selftest284H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284h.mjs')).href);
  await selftest284H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (n): the overseer and an outside signer keep their authority to decide unattended.
if (inShard('selftest-284n')) {
  const dir = copyRepo();
  const { selftest284N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284n.mjs')).href);
  await selftest284N({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (t): the engine train's land runs: read the failing tests from the results files, blame
if (inShard('selftest-284t')) {
  const dir = copyRepo();
  const { selftest284T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284t.mjs')).href);
  await selftest284T({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (u): control of the engine train: which lanes it takes, stopping it, its automatic start,
if (inShard('selftest-284u')) {
  const dir = copyRepo();
  const { selftest284U } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284u.mjs')).href);
  await selftest284U({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (y): features nobody used are taken out, and what stays behaves as before.
if (inShard('selftest-284y')) {
  const dir = copyRepo();
  const { selftest284Y } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284y.mjs')).href);
  await selftest284Y({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (w, B-133): the reviewer's route.
if (inShard('selftest-284w')) {
  const dir = copyRepo();
  const { selftest284W } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284w.mjs')).href);
  await selftest284W({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (x): gates run for the engine a task is on.
if (inShard('selftest-284x')) {
  const dir = copyRepo();
  const { selftest284X } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284x.mjs')).href);
  await selftest284X({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (s): one harness-owned engine editor that stays open (harness/editor-service.mjs), used
if (inShard('selftest-284s')) {
  const dir = copyRepo();
  const { selftest284S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284s.mjs')).href);
  await selftest284S({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.84 (q): in beta mode the overseer and an outside signer make the owner's decisions while the
if (inShard('selftest-284q')) {
  const dir = copyRepo();
  const { selftest284Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-284q.mjs')).href);
  await selftest284Q({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (b): the engine train's rules check within the memory there is, why it was full, no second run of the same tree, a red part named
if (inShard('selftest-285b')) {
  const dir = copyRepo();
  const { selftest285B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285b.mjs')).href);
  await selftest285B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (h): less that nobody uses.
if (inShard('selftest-285h')) {
  const dir = copyRepo();
  const { selftest285H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285h.mjs')).href);
  await selftest285H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (f): the designer's vision in every brief, and vision fixes land first.
if (inShard('selftest-285f')) {
  const dir = copyRepo();
  const { selftest285F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285f.mjs')).href);
  await selftest285F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (a): the engine train's land runs: the daily full land run is visible and the compile check carries
if (inShard('selftest-285a')) {
  const dir = copyRepo();
  const { selftest285A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285a.mjs')).href);
  await selftest285A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (c): every ask resolves, a question with a price in it is an ordinary ask, and the refresh check decides by rule.
if (inShard('selftest-285c')) {
  const dir = copyRepo();
  const { selftest285C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285c.mjs')).href);
  await selftest285C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (d): finished work waiting for a train, and hand-backs that are not the session's.
if (inShard('selftest-285d')) {
  const dir = copyRepo();
  const { selftest285D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285d.mjs')).href);
  await selftest285D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (e): six things a crew's overseer had to do by hand in its first 16 hours on 2.84.
if (inShard('selftest-285e')) {
  const dir = copyRepo();
  const { selftest285E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285e.mjs')).href);
  await selftest285E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.85 (g): places that took an agent's word with no evidence now ask for something that exists.
if (inShard('selftest-285g')) {
  const dir = copyRepo();
  const { selftest285G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-285g.mjs')).href);
  await selftest285G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (e): five small fixes from a crew's first day on 2.85 (re-queue after a conflict, force --train, a rename that fails for a moment, holds that name a proposal, a pool's own anyModel flag).
if (inShard('selftest-286e')) {
  const dir = copyRepo();
  const { selftest286E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286e.mjs')).href);
  await selftest286E({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (c): the rules check before an engine land run, by convention and per part.
if (inShard('selftest-286c')) {
  const dir = copyRepo();
  const { selftest286C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286c.mjs')).href);
  await selftest286C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (f): an engine task's worktree should not cost the whole engine project, and the disk must
if (inShard('selftest-286f')) {
  const dir = copyRepo();
  const { selftest286F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286f.mjs')).href);
  await selftest286F({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (g): code that nothing uses, found by a tool and removed only with proof.
if (inShard('selftest-286g')) {
  const dir = copyRepo();
  const { selftest286G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286g.mjs')).href);
  await selftest286G({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (a, B-139): new harness code takes effect after an upgrade.
if (inShard('selftest-286a')) {
  const dir = copyRepo();
  const { selftest286A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286a.mjs')).href);
  await selftest286A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (b): what an engine train does with a red land run. A red on tests the studio lists as flaky is
if (inShard('selftest-286b')) {
  const dir = copyRepo();
  const { selftest286B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286b.mjs')).href);
  await selftest286B({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (d): sessions that end for the harness's reasons do not cost the task.
if (inShard('selftest-286d')) {
  const dir = copyRepo();
  const { selftest286D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286d.mjs')).href);
  await selftest286D({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.86 (h): no name used and defined nowhere (scripts/check-names.mjs, npm run check:names).
if (inShard('selftest-286h')) {
  const dir = copyRepo();
  const { selftest286H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-286h.mjs')).href);
  await selftest286H({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.87 (a): the length rule for comments (scripts/check-comments.mjs, npm run check:comments).
if (inShard('selftest-287a')) {
  const dir = copyRepo();
  const { selftest287A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-287a.mjs')).href);
  await selftest287A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.88 (l): which tasks landed, read one way (harness/landings.mjs), and the callers that read it wrong.
if (inShard('selftest-288a')) {
  const dir = copyRepo();
  const { selftest288A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-288a.mjs')).href);
  await selftest288A({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.90: costs a studio's overseer wrote down running 2.86 (each item's checks are named 2.90 (<letter>)).
if (inShard('selftest-290a')) {
  const dir = copyRepo();
  const { selftest290A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-290a.mjs')).href);
  await selftest290A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.90 (t): the engine train's speed limit: the compile search, engines.<x>.blame, engines.<x>.preQueue, rules.first.
if (inShard('selftest-290b')) {
  const dir = copyRepo();
  const { selftest290B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-290b.mjs')).href);
  await selftest290B({ dir, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.90 (s1 .. s6): the overseer's list: engine train in the status line, stale asks, stall and refresh rules, the pull trap.
if (inShard('selftest-290c')) {
  const dir = copyRepo();
  const { selftest290C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-290c.mjs')).href);
  await selftest290C({ dir, report, tmpRoot, root, copyRepo });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.91: a full run never goes ahead of a waiting batch; a rules pass survives a target move the rules tests cannot see.
if (inShard('selftest-291a')) {
  const dir = copyRepo();
  const { selftest291A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-291a.mjs')).href);
  await selftest291A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.91 (w1, w2): the idle stop counts queued and landed work; each resume command names the other stop.
if (inShard('selftest-291b')) {
  const dir = copyRepo();
  const { selftest291B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-291b.mjs')).href);
  await selftest291B({ dir, report, tmpRoot, root, copyRepo });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.91 (c): a read of a file the task names holds the stall clock, bounded by STUDIO_STALL_READ_MAX_MIN.
if (inShard('selftest-291c')) {
  const dir = copyRepo();
  const { selftest291C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-291c.mjs')).href);
  await selftest291C({ dir, run, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.92 (a): preQueue on the branch as it would land; the compile search at the queue door; a red compile names its branch.
if (inShard('selftest-292a')) {
  const dir = copyRepo();
  const { selftest292A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-292a.mjs')).href);
  await selftest292A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.92 (b): the target red by itself files one task to fix it, once per distinct red.
if (inShard('selftest-292b')) {
  const dir = copyRepo();
  const { selftest292B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-292b.mjs')).href);
  await selftest292B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.93 (c): a pre-queue check by task title, a task-after hold keeps a queued branch out of a batch, train slice, duplicate.
if (inShard('selftest-293c')) {
  const dir = copyRepo();
  const { selftest293C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-293c.mjs')).href);
  await selftest293C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.93 (b): what a session may reach (the API pool's roles and names, agy's engine folders), and why one could not start.
if (inShard('selftest-293b')) {
  const dir = copyRepo();
  const { selftest293B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-293b.mjs')).href);
  await selftest293B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.93 (a): the batch first, a kept green for the landed tree, rules runs outside the train held for a land.
if (inShard('selftest-293a')) {
  const dir = copyRepo();
  const { selftest293A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-293a.mjs')).href);
  await selftest293A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.93 (e): a command past its time limit is ended with its whole tree; each train records its minutes; agy's denied tools are a harness cause.
if (inShard('selftest-293e')) {
  const dir = copyRepo();
  const { selftest293E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-293e.mjs')).href);
  await selftest293E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.94 (c): "landed" on the scorecards counts only work that went to main or an engine target; closes with no landing have their own count.
if (inShard('selftest-294c')) {
  const dir = copyRepo();
  const { selftest294C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-294c.mjs')).href);
  await selftest294C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.94 (a): the next batch's rules check runs beside the current land run (rules.ahead).
if (inShard('selftest-294a')) {
  const dir = copyRepo();
  const { selftest294A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-294a.mjs')).href);
  await selftest294A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.95 (c): an engine porter from the API pool and one on agy reach their engine lane; agent list says why a start died.
if (inShard('selftest-295c')) {
  const dir = copyRepo();
  const { selftest295C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-295c.mjs')).href);
  await selftest295C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.95 (d): no session starts on a task whose queued engine branch is held by task after.
if (inShard('selftest-295d')) {
  const dir = copyRepo();
  const { selftest295D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-295d.mjs')).href);
  await selftest295D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.95 (b): "Systems ON: n of m" (engines.<x>.switches) and the playtest build in one command (engines.<x>.playtest).
if (inShard('selftest-295b')) {
  const dir = copyRepo();
  const { selftest295B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-295b.mjs')).href);
  await selftest295B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.95 (a): the full rules check as shards, measured memory, systems named by files, the check ahead by shard.
if (inShard('selftest-295a')) {
  const dir = copyRepo();
  const { selftest295A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-295a.mjs')).href);
  await selftest295A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.96 (c): held lanes are left out before the pick, a lane that cannot go decides no class, a hold counts until the land
// run, list files that only grow merge as a union (engines.<x>.merge.union).
if (inShard('selftest-296c')) {
  const dir = copyRepo();
  const { selftest296C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-296c.mjs')).href);
  await selftest296C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.96 (d): landings posted by themselves, the test-cost report, Play Mode map gaps, a refill that sees what can start.
if (inShard('selftest-296d')) {
  const dir = copyRepo();
  const { selftest296D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-296d.mjs')).href);
  await selftest296D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.96 (a): every run measured; admission by measured RAM and CPU (machine.admit "measured").
if (inShard('selftest-296a')) {
  const dir = copyRepo();
  const { selftest296A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-296a.mjs')).href);
  await selftest296A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.96 (b): a red rules check narrowed by its failing tests, one green per tree, blame by the failure's words, ratchets.
if (inShard('selftest-296b')) {
  const dir = copyRepo();
  const { selftest296B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-296b.mjs')).href);
  await selftest296B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.96 (e): a real smoke start for every pool and tool, the engine porters' spending order, an upgrade that waits for the train.
if (inShard('selftest-296e')) {
  const dir = copyRepo();
  const { selftest296E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-296e.mjs')).href);
  await selftest296E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.97 (b): the union merge also takes a line both lanes only lengthen, and a refusal says why.
if (inShard('selftest-297b')) {
  const dir = copyRepo();
  const { selftest297B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-297b.mjs')).href);
  await selftest297B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.97 (c): a land run waits for the memory of its own kind; a run too short to sample is unknown, not 0 GB.
if (inShard('selftest-297c')) {
  const dir = copyRepo();
  const { selftest297C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-297c.mjs')).href);
  await selftest297C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.97 (a): the rules green and the check ahead survive a changed lane copy; each says why when it is not used.
if (inShard('selftest-297a')) {
  const dir = copyRepo();
  const { selftest297A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-297a.mjs')).href);
  await selftest297A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.97 (e): a red rules.first is narrowed by the words of its failure, with no setting; rules show says how.
if (inShard('selftest-297e')) {
  const dir = copyRepo();
  const { selftest297E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-297e.mjs')).href);
  await selftest297E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.97 (d): a drain means no new train; a train that waited while the harness changed starts again; the upgrade fetches first.
if (inShard('selftest-297d')) {
  const dir = copyRepo();
  const { selftest297D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-297d.mjs')).href);
  await selftest297D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (h): a session's record is written whole (temp file renamed over it) and read as busy, never absent, while it is being written.
if (inShard('selftest-298h')) {
  const dir = copyRepo();
  const { selftest298H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298h.mjs')).href);
  await selftest298H({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (b): the train reads its config before each step, empty lanes are refused, quick lanes first, tag groups when idle.
if (inShard('selftest-298b')) {
  const dir = copyRepo();
  const { selftest298B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298b.mjs')).href);
  await selftest298B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (a): the daily full land run in parts, a result per part kept by target tree, a back-off after a try with no result.
if (inShard('selftest-298a')) {
  const dir = copyRepo();
  const { selftest298A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298a.mjs')).href);
  await selftest298A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (e): idle lane copies pruned when disk is short, the lane copies' size measured with its age, a cancelled train cleans up.
if (inShard('selftest-298g')) {
  const dir = copyRepo();
  const { selftest298G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298g.mjs')).href);
  await selftest298G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (d): each rules part's own recent sampled peak, a part that slowed down, rules.pins, rules.peak no longer read.
if (inShard('selftest-298d')) {
  const dir = copyRepo();
  const { selftest298D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298d.mjs')).href);
  await selftest298D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (b1): rules parts build once and test with --no-build; a failing build is a compile red; a build fault is not a red.
if (inShard('selftest-298c')) {
  const dir = copyRepo();
  const { selftest298C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298c.mjs')).href);
  await selftest298C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (d): a quota mark needs evidence; agy writes in its own folders and reads with git; the API pool takes the task's role.
if (inShard('selftest-298f')) {
  const dir = copyRepo();
  const { selftest298F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298f.mjs')).href);
  await selftest298F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.98 (c): a task with a checklist lands in slices until its list is empty; task split makes child tasks of its items.
if (inShard('selftest-298e')) {
  const dir = copyRepo();
  const { selftest298E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-298e.mjs')).href);
  await selftest298E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.99 (c): Play Mode focus for a mixed batch (skip + mapped paths), and the Play Mode time of each fixture.
if (inShard('selftest-299c')) {
  const dir = copyRepo();
  const { selftest299C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299c.mjs')).href);
  await selftest299C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}


// 2.99 (d): a studio's own tool command with a spaced program path: quoted Bash and PowerShell rules, roles, the spelling.
if (inShard('selftest-299d')) {
  const dir = copyRepo();
  const { selftest299D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299d.mjs')).href);
  await selftest299D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.99 (b): an agent's own engine run gives way to the train; the check ahead no longer fixes the next batch.
if (inShard('selftest-299b')) {
  const dir = copyRepo();
  const { selftest299B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299b.mjs')).href);
  await selftest299B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.99 (f): a session's brief shows the first open checklist items, a long list is split on advice, an idle hand-back says so,
// and an ask with --clear-when closes by itself.
if (inShard('selftest-299f')) {
  const dir = copyRepo();
  const { selftest299F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299f.mjs')).href);
  await selftest299F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.99 (a): what one red lane costs: the land group checked again on its own tree, by-name runs that never widen.
if (inShard('selftest-299a')) {
  const dir = copyRepo();
  const { selftest299A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299a.mjs')).href);
  await selftest299A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 2.99 (e): a tag group gets its turn (tagMaxWaitHours), waiting lanes tested against a moved target, merge.newer.
if (inShard('selftest-299e')) {
  const dir = copyRepo();
  const { selftest299E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-299e.mjs')).href);
  await selftest299E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (f): the studio notices when a named agent goes dark (heartbeat), and catches it up.
if (inShard('selftest-300f')) {
  const dir = copyRepo();
  const { selftest300F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300f.mjs')).href);
  await selftest300F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (d): a known red clears on evidence or by age, flaky rates are over a window.
if (inShard('selftest-300d')) {
  const dir = copyRepo();
  const { selftest300D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300d.mjs')).href);
  await selftest300D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (g): posting files, pictures after a landing (engines.<x>.afterLand), task preview.
if (inShard('selftest-300g')) {
  const dir = copyRepo();
  const { selftest300G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300g.mjs')).href);
  await selftest300G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (c): the janitor knows engine work that landed (a done task's lane copy, its small leftover edit saved as a patch).
if (inShard('selftest-300c')) {
  const dir = copyRepo();
  const { selftest300C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300c.mjs')).href);
  await selftest300C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (b): engine lanes from the engine's tree, lanes checked when set, splits that keep what the parent had.
if (inShard('selftest-300b')) {
  const dir = copyRepo();
  const { selftest300B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300b.mjs')).href);
  await selftest300B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (a): a shard runs again only when a file it reads changed, and says which; the check ahead waited for by shard key.
if (inShard('selftest-300a')) {
  const dir = copyRepo();
  const { selftest300A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300a.mjs')).href);
  await selftest300A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (p): a task whose sessions never start work is tried on another road; a road that keeps doing it is set aside.
if (inShard('selftest-300p')) {
  const dir = copyRepo();
  const { selftest300P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300p.mjs')).href);
  await selftest300P({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (n): a waiting land run reads the tuned floor each poll, standby memory counts, two refusals send one alert, train status says where it is.
if (inShard('selftest-300n')) {
  const dir = copyRepo();
  const { selftest300N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300n.mjs')).href);
  await selftest300N({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (k): a lane frozen in the engine queue does not block new work on its folders: the new task is built on it (stacked).
if (inShard('selftest-300k')) {
  const dir = copyRepo();
  const { selftest300K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300k.mjs')).href);
  await selftest300K({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (j): one train carries everything queued (one batch, landParts on), and lanes queued since the pick board late.
if (inShard('selftest-300j')) {
  const dir = copyRepo();
  const { selftest300J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300j.mjs')).href);
  await selftest300J({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (m): the first train after an upgrade is a trial; one page for the owner.
if (inShard('selftest-300m')) {
  const dir = copyRepo();
  const { selftest300M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300m.mjs')).href);
  await selftest300M({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.00 (h): the import check follows a top-level await through the functions it calls.
if (inShard('selftest-300h')) {
  const dir = copyRepo();
  const { selftest300H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-300h.mjs')).href);
  await selftest300H({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (w): a recursive mkdir that loses a race with another process is not a crash.
if (inShard('selftest-310w')) {
  const dir = copyRepo();
  const { selftest310W } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310w.mjs')).href);
  await selftest310W({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (d): a task waiting on a stuck task is named; task add keeps --note and refuses unknown options; the wind-down's end changes; a planner's parts keep the track.
if (inShard('selftest-320d')) {
  const dir = copyRepo();
  const { selftest320D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320d.mjs')).href);
  await selftest320D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (a): heavy jobs that outlive their shell; the door counts a land run going on; staged outside deliveries.
if (inShard('selftest-320a')) {
  const dir = copyRepo();
  const { selftest320A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320a.mjs')).href);
  await selftest320A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (k): a rules shard runs again only when something it reads changed (rules.keyEnv); the reason names what.
if (inShard('selftest-320k')) {
  const dir = copyRepo();
  const { selftest320K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320k.mjs')).href);
  await selftest320K({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (h): a lane held off trains; no pick before a hold applies; the auto-start gap after a cancel.
if (inShard('selftest-320h')) {
  const dir = copyRepo();
  const { selftest320H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320h.mjs')).href);
  await selftest320H({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (j): the built-in judge for the pictures taken after a landing.
if (inShard('selftest-320j')) {
  const dir = copyRepo();
  const { selftest320J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320j.mjs')).href);
  await selftest320J({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (k): the rules check says, in its event, how many shards ran again for which reason.
if (inShard('selftest-330k')) {
  const dir = copyRepo();
  const { selftest330K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330k.mjs')).href);
  await selftest330K({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (g): the hang watch looks at each shard of a split by itself.
if (inShard('selftest-320g')) {
  const dir = copyRepo();
  const { selftest320G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320g.mjs')).href);
  await selftest320G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (r): a focus rules check keeps and reuses shard greens (rules.shards.keep "reads").
if (inShard('selftest-310r')) {
  const dir = copyRepo();
  const { selftest310R } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310r.mjs')).href);
  await selftest310R({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (g): the disk line measures engine worktrees; a paused task's idle, clean work copy is removed when disk is short.
if (inShard('selftest-310g')) {
  const dir = copyRepo();
  const { selftest310G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310g.mjs')).href);
  await selftest310G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (i): view-only paths select the Play Mode smoke instead of the full stage; play-map keeps the map current.
if (inShard('selftest-310i')) {
  const dir = copyRepo();
  const { selftest310I } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310i.mjs')).href);
  await selftest310I({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (n): after-land results, judge, history, drop alerts, budgets, clips, land-results.
if (inShard('selftest-310n')) {
  const dir = copyRepo();
  const { selftest310N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310n.mjs')).href);
  await selftest310N({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (s): a supervisor handover never leaves zero supervisors; the first-day check after an upgrade.
if (inShard('selftest-320s')) {
  const dir = copyRepo();
  const { selftest320S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320s.mjs')).href);
  await selftest320S({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (m): engines.<x>.laneChecks, named checks that run only on lanes touching matching files.
if (inShard('selftest-310m')) {
  const dir = copyRepo();
  const { selftest310M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310m.mjs')).href);
  await selftest310M({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (p): work done outside the harness is queued, tracked, checked and plugged in (harness/outside.mjs).
if (inShard('selftest-310p')) {
  const dir = copyRepo();
  const { selftest310P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310p.mjs')).href);
  await selftest310P({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-310j')) {
  const dir = copyRepo();
  const { selftest310J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310j.mjs')).href);
  await selftest310J({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (q): the supervisor wakes the dispatcher on events (watch.heartbeats[].wake); engines.<x>.onLanded hooks.
if (inShard('selftest-310q')) {
  const dir = copyRepo();
  const { selftest310Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310q.mjs')).href);
  await selftest310Q({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (k): a hung engine run is dumped, ended and retried once; twice is not judged; npm run engine -- kill-hung.
if (inShard('selftest-310k')) {
  const dir = copyRepo();
  const { selftest310K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310k.mjs')).href);
  await selftest310K({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (h): a lane is compiled with the engine queue before it is queued; the waiting set again after a landing.
if (inShard('selftest-310h')) {
  const dir = copyRepo();
  const { selftest310H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310h.mjs')).href);
  await selftest310H({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (o): one door for every heavy job: studio kinds, measured needs, the engine train first, `heavy jobs`.
if (inShard('selftest-310o')) {
  const dir = copyRepo();
  const { selftest310O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310o.mjs')).href);
  await selftest310O({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.10 (l): the next batch's land run on the second gate while the first lands (harness/land-ahead.mjs).
if (inShard('selftest-310l')) {
  const dir = copyRepo();
  const { selftest310L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-310l.mjs')).href);
  await selftest310L({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.20 (t): a red that is no lane's fault: the target checked first, timeout-only retry, quarantine, the check ahead names its tests.
if (inShard('selftest-320t')) {
  const dir = copyRepo();
  const { selftest320T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-320t.mjs')).href);
  await selftest320T({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.21 (b): a by-name run that finds no test on a tree without the lane that adds it is "not red here", not a bad filter.
if (inShard('selftest-321b')) {
  const dir = copyRepo();
  const { selftest321B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-321b.mjs')).href);
  await selftest321B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.31 (d): `train decide` after the overseer's window closed does the work itself; the window is a record; the overseer is paged.
if (inShard('selftest-331d')) {
  const dir = copyRepo();
  const { selftest331D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-331d.mjs')).href);
  await selftest331D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.31 (u): the steps after an upgrade's merge run in a fresh process; a studio's own file is not a harness patch.
if (inShard('selftest-331u')) {
  const dir = copyRepo();
  const { selftest331U } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-331u.mjs')).href);
  await selftest331U({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.31 (e): a red with many failing tests: owners by the files a failure names, every failure judged, no blind retry.
if (inShard('selftest-331e')) {
  const dir = copyRepo();
  const { selftest331E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-331e.mjs')).href);
  await selftest331E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (m): what a dropped check ahead would have saved the next rules check (measure only).
if (inShard('selftest-340m')) {
  const dir = copyRepo();
  const { selftest340M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340m.mjs')).href);
  await selftest340M({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (r): a config change reports its effect on test selection; one that drops the kept rules shards to 0 is held first.
if (inShard('selftest-340r')) {
  const dir = copyRepo();
  const { selftest340R } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340r.mjs')).href);
  await selftest340R({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.31 (c): an alone lane does not cut the batch; a cancel that cannot read the process list still ends the train.
if (inShard('selftest-331c')) {
  const dir = copyRepo();
  const { selftest331C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-331c.mjs')).href);
  await selftest331C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (t): an owner-only weakening hold is released with the owner's key only; the proxy's and a beta agent's approval of a never-list file is refused.
if (inShard('selftest-340t')) {
  const dir = copyRepo();
  const { selftest340T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340t.mjs')).href);
  await selftest340T({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (w): a rules check that ran every mapped shard because of files no shard owns says so (measurement only).
if (inShard('selftest-340w')) {
  const dir = copyRepo();
  const { selftest340W } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340w.mjs')).href);
  await selftest340W({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (k): the supervisor's disk pass runs (its entry point ended with exit 13), says what it did, and reports first.
if (inShard('selftest-340k')) {
  const dir = copyRepo();
  const { selftest340K } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340k.mjs')).href);
  await selftest340K({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (f): a holdout gate with no cases is "not run"; a check that ran nothing fails by default.
if (inShard('selftest-340f')) {
  const dir = copyRepo();
  const { selftest340F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340f.mjs')).href);
  await selftest340F({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (g): beta mode needs a valid signature; the stand-ins' never-list; a protected config part lands on a fresh verify.
if (inShard('selftest-340g')) {
  const dir = copyRepo();
  const { selftest340G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340g.mjs')).href);
  await selftest340G({ dir, report, tmpRoot, run });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (o): named outside jobs, and who holds the memory when builders are held.
if (inShard('selftest-330o')) {
  const dir = copyRepo();
  const { selftest330O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330o.mjs')).href);
  await selftest330O({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (l): a Unity land script can leave quarantined tests out (STUDIO_UNITY_QUARANTINE_FILTER, "not honoured: why").
if (inShard('selftest-330l')) {
  const dir = copyRepo();
  const { selftest330L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330l.mjs')).href);
  await selftest330L({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (j): `task start` makes an engine task's worktree; the disk-low warning ends with exit 0; the janitor frees safe engine copies under the floor.
if (inShard('selftest-330j')) {
  const dir = copyRepo();
  const { selftest330J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330j.mjs')).href);
  await selftest330J({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (f): the daily full land run never jumps a waiting queue.
if (inShard('selftest-330f')) {
  const dir = copyRepo();
  const { selftest330F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330f.mjs')).href);
  await selftest330F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (m): the measures the baseline lacked: engine.land fields, hand-back cause and head, actor and act, the upgrade under a train, the frozen script.
if (inShard('selftest-330m')) {
  const dir = copyRepo();
  const { selftest330M } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330m.mjs')).href);
  await selftest330M({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (t): a red on a lane's own new tests: the owners leave at once (held, alone next time), the overseer's window.
if (inShard('selftest-330t')) {
  const dir = copyRepo();
  const { selftest330T } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330t.mjs')).href);
  await selftest330T({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (z): five small gaps: train decide --restart, own-test dead ends, memory lines in the status post, actor on a cancel, the proxy's owner.
if (inShard('selftest-330z')) {
  const dir = copyRepo();
  const { selftest330Z } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330z.mjs')).href);
  await selftest330Z({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.31 (a): a lane owns what its own commits change, not what the target gained since it branched.
if (inShard('selftest-331a')) {
  const dir = copyRepo();
  const { selftest331A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-331a.mjs')).href);
  await selftest331A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (u): the parts of a split rules check start longest first.
if (inShard('selftest-340u')) {
  const dir = copyRepo();
  const { selftest340U } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340u.mjs')).href);
  await selftest340U({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (v): train status says a rules re-check is a rules check, and how far a split check is.
if (inShard('selftest-340v')) {
  const dir = copyRepo();
  const { selftest340V } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340v.mjs')).href);
  await selftest340V({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (s): the queue core runs in shadow beside both trains and changes nothing they do.
if (inShard('selftest-340s')) {
  const dir = copyRepo();
  const { selftest340S } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340s.mjs')).href);
  await selftest340S({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (y): the queue door's own-tests check says "partial" when one runner judged nothing, and records why.
if (inShard('selftest-340y')) {
  const dir = copyRepo();
  const { selftest340Y } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340y.mjs')).href);
  await selftest340Y({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-340c')) {
  const dir = copyRepo();
  const { selftest340C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340c.mjs')).href);
  await selftest340C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (d): prompts name the agent, read-only git in the own engine lane, futility from logFrom, lesson lines, refresh continues.
if (inShard('selftest-340d')) {
  const dir = copyRepo();
  const { selftest340D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340d.mjs')).href);
  await selftest340D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (a): `train decide` in a rules-stage window, stale decisions, a probe's land record, an empty by-name landing retry.
if (inShard('selftest-340a')) {
  const dir = copyRepo();
  const { selftest340A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340a.mjs')).href);
  await selftest340A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (b): a land run ends a hung test itself (engines.<x>.play.watch) and train status names the test a long run is on.
if (inShard('selftest-340b')) {
  const dir = copyRepo();
  const { selftest340B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340b.mjs')).href);
  await selftest340B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.30 (q): a lane's own changed tests run by name with the queue at hand-in (queueTests); crowded files named.
if (inShard('selftest-330q')) {
  const dir = copyRepo();
  const { selftest330Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-330q.mjs')).href);
  await selftest330Q({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (h): the weakened-tests check at the engine queue door, in the engine repo.
if (inShard('selftest-340h')) {
  const dir = copyRepo();
  const { selftest340H } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340h.mjs')).href);
  await selftest340H({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (e): a hand-back's fixed cause parks env and scope tasks; the same cause twice trips the breaker; no Producer wake for what it cannot clear.
if (inShard('selftest-340e')) {
  const dir = copyRepo();
  const { selftest340E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340e.mjs')).href);
  await selftest340E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (x): task done --train says each long queue-door step before it starts; verdicts, final line and exit code unchanged.
if (inShard('selftest-340x')) {
  const dir = copyRepo();
  const { selftest340X } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340x.mjs')).href);
  await selftest340X({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
if (inShard('selftest-340p')) {
  const dir = copyRepo();
  const { selftest340P } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340p.mjs')).href);
  await selftest340P({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (l): STUDIO_CLAIM_WIDTH: a path claim on a repo's top-level folder or on a folder of over 50 tracked files is refused.
if (inShard('selftest-340l')) {
  const dir = copyRepo();
  const { selftest340L } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340l.mjs')).href);
  await selftest340L({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (o): ceilings on the always-loaded text that may only go down (STUDIO_BRIEF_CEILINGS); a cut role brief says so.
if (inShard('selftest-340o')) {
  const dir = copyRepo();
  const { selftest340O } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340o.mjs')).href);
  await selftest340O({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-340q')) {
  const dir = copyRepo();
  const { selftest340Q } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340q.mjs')).href);
  await selftest340Q({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (n): session-end schema (first-call tokens, invalid-record event) and overseer interventions per day, each behind its own switch (default off).
if (inShard('selftest-340n')) {
  const dir = copyRepo();
  const { selftest340N } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340n.mjs')).href);
  await selftest340N({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (j): a by-name landing retry lands only the tree the last complete run tested; the train's own holds lift on a target red alone.
if (inShard('selftest-340j')) {
  const dir = copyRepo();
  const { selftest340J } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340j.mjs')).href);
  await selftest340J({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
// 3.40 (s2) STUDIO_STORM_GUARD: a lost Play run ends early; no own-test holds for fallout; train unalone.
if (inShard('selftest-340s2')) {
  const dir = copyRepo();
  const { selftest340S2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340s2.mjs')).href);
  await selftest340S2({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (u2): operator basics for the overseer (spin-down, usage line, true silent notice, landing gap, land-run estimate), behind STUDIO_OPS_BASICS.
if (inShard('selftest-340u2')) {
  const dir = copyRepo();
  const { selftest340U2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340u2.mjs')).href);
  await selftest340U2({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (r2): an agent session holds only the project's MCP servers (STUDIO_AGENT_CLEAN, default off).
if (inShard('selftest-340r2')) {
  const dir = copyRepo();
  const { selftest340R2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340r2.mjs')).href);
  await selftest340R2({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (v2): STUDIO_PROVE_TEST: at the hand-in door a lane's new test classes run on the target without its change.
if (inShard('selftest-340v2')) {
  const dir = copyRepo();
  const { selftest340V2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340v2.mjs')).href);
  await selftest340V2({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (t2): STUDIO_FAILURE_CLASS: a failure class (meta.class) on every hold, drop, deferral and hand-back; labels only.
if (inShard('selftest-340t2')) {
  const dir = copyRepo();
  const { selftest340T2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340t2.mjs')).href);
  await selftest340T2({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (w2): four follow-ups: one "person or overseer" helper, engine accept-tests, a class on a refused start, a tidy.
if (inShard('selftest-340w2')) {
  const dir = copyRepo();
  const { selftest340W2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340w2.mjs')).href);
  await selftest340W2({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.40 (x2): engine probe on guards itself: who, the reason, the trial, the automatic turn-off (STUDIO_DOOR_V2).
if (inShard('selftest-340x2')) {
  const dir = copyRepo();
  const { selftest340X2 } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-340x2.mjs')).href);
  await selftest340X2({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}
if (inShard('selftest-341e')) {
  const dir = copyRepo();
  const { selftest341E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-341e.mjs')).href);
  await selftest341E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-341d')) {
  const dir = copyRepo();
  const { selftest341D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-341d.mjs')).href);
  await selftest341D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.41 (a): early red in Play Mode: the first failed test reported at once, the run ended once per train (STUDIO_EARLY_RED).
if (inShard('selftest-341a')) {
  const dir = copyRepo();
  const { selftest341A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-341a.mjs')).href);
  await selftest341A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.41 (b): after a red only a lane a run proved guilty leaves; combination and flaky by a written rule (STUDIO_GUILTY_LANE).
if (inShard('selftest-341b')) {
  const dir = copyRepo();
  const { selftest341B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-341b.mjs')).href);
  await selftest341B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.41 (c): hardware-aware scheduling: live memory at admission, measured needs, the engine line by what fits (STUDIO_RIG_LIVE).
if (inShard('selftest-341c')) {
  const dir = copyRepo();
  const { selftest341C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-341c.mjs')).href);
  await selftest341C({ dir, run, report });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

if (inShard('selftest-342g')) {
  const dir = copyRepo();
  const { selftest342G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-342g.mjs')).href);
  await selftest342G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.42 (f): dev-mode game speed for a train's complete batch run, time figures scaled, speed misses pinned (STUDIO_DEV_SPEED).
if (inShard('selftest-342f')) {
  const dir = copyRepo();
  const { selftest342F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-342f.mjs')).href);
  await selftest342F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.50 (b): the harness's own size ratchet, the untested list, the task file import.
if (inShard('selftest-350b')) {
  const dir = copyRepo();
  const { selftest350B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-350b.mjs')).href);
  await selftest350B({ dir, root, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.50 (a): one settings panel: a tier for every name, npm run settings, a small docs/SETTINGS.md and a count ratchet.
if (inShard('selftest-350a')) {
  const dir = copyRepo();
  const { selftest350A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-350a.mjs')).href);
  await selftest350A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.60 (c): the playthrough bridge inside the Unity template, checked as text (the online Unity job runs it).
if (inShard('selftest-360c')) {
  const dir = copyRepo();
  const { selftest360C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-360c.mjs')).href);
  await selftest360C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.60 (a): the playthrough lane, harness side: the hashed record, the checks with no model, findings into work.
if (inShard('selftest-360a')) {
  const dir = copyRepo();
  const { selftest360A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-360a.mjs')).href);
  await selftest360A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.60 (b): the 3D asset factory (spec, normaliser, kill switches, make, look) and the vault.
if (inShard('selftest-360b')) {
  const dir = copyRepo();
  const { selftest360B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-360b.mjs')).href);
  await selftest360B({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.60 (e): the three 3.60 parts joined: one wire list, the same origin, the same digest; the checks nobody tested yet.
if (inShard('selftest-360e')) {
  const dir = copyRepo();
  const { selftest360E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-360e.mjs')).href);
  await selftest360E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.60 (d): the visual target: reference pictures from the spec and the style, approved once, and a second look against them.
if (inShard('selftest-360d')) {
  const dir = copyRepo();
  const { selftest360D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-360d.mjs')).href);
  await selftest360D({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.80 (b): the dialogue check: one graph from the harness's own files and Yarn Spinner files, the checks with no model.
if (inShard('selftest-380b')) {
  const dir = copyRepo();
  const { selftest380B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380b.mjs')).href);
  await selftest380B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.80 (e): four named bundles of settings (`settings -- preset`): the data, the table, --apply, --yes, the check.
if (inShard('selftest-380e')) {
  const dir = copyRepo();
  const { selftest380E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380e.mjs')).href);
  await selftest380E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.80 (a): the audio gate (BS.1770 loudness, peaks, silence, loop seams), the normaliser and the recipe maker.
if (inShard('selftest-380a')) {
  const dir = copyRepo();
  const { selftest380A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380a.mjs')).href);
  await selftest380A({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.80 (c): the walkable gate (can an agent still walk there after set dressing?) and mood and camera presets as data.
if (inShard('selftest-380c')) {
  const dir = copyRepo();
  const { selftest380C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380c.mjs')).href);
  await selftest380C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.80 (d): the speed probe: frame time, hitches and memory of the real game, judged against a budget and its last quiet run.
if (inShard('selftest-380d')) {
  const dir = copyRepo();
  const { selftest380D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380d.mjs')).href);
  await selftest380D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (d): the unanswered-ask escalation never floods; the first-day check does not report an ended process.
if (inShard('selftest-370d')) {
  const dir = copyRepo();
  const { selftest370D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370d.mjs')).href);
  await selftest370D({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (e): the image provider meets a real model: two request shapes, the global host, JPEG to PNG, --refile.
if (inShard('selftest-370e')) {
  const dir = copyRepo();
  const { selftest370E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370e.mjs')).href);
  await selftest370E({ dir, run, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (c): repeat reds held as one, the retry that is not by name says so, a restart keeps its rules greens.
if (inShard('selftest-370c')) {
  const dir = copyRepo();
  const { selftest370C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370c.mjs')).href);
  await selftest370C({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (a): an engine lane's work copy is light by default (no heavy binary files, its lane in full), its size shown.
if (inShard('selftest-370a')) {
  const dir = copyRepo();
  const { selftest370A } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370a.mjs')).href);
  await selftest370A({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (g): switches that cannot act say so, dev speed says when it starts, the online checks' two fixes.
if (inShard('selftest-370g')) {
  const dir = copyRepo();
  const { selftest370G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370g.mjs')).href);
  await selftest370G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (b): a crew session loads only what its role needs (no user plugins or personal skills), and the cost is logged.
if (inShard('selftest-370b')) {
  const dir = copyRepo();
  const { selftest370B } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370b.mjs')).href);
  await selftest370B({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.50 (c): the 3.4.0 to 3.4.2 switches are on by default (STUDIO_X=off is the escape hatch).
if (inShard('selftest-350c')) {
  const dir = copyRepo();
  const { selftest350C } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-350c.mjs')).href);
  await selftest350C({ dir, report });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.50 (d): the status line comes from the session log, not from the agent.
if (inShard('selftest-350d')) {
  const dir = copyRepo();
  const { selftest350D } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-350d.mjs')).href);
  await selftest350D({ dir, report });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.51 (e): sessions, models and the board.
if (inShard('selftest-351e')) {
  const dir = copyRepo();
  const { selftest351E } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-351e.mjs')).href);
  await selftest351E({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.51 (f): trains and the machine (RAM by stage, kept shard greens, the red ranker, the merge step, red vs build fault).
if (inShard('selftest-351f')) {
  const dir = copyRepo();
  const { selftest351F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-351f.mjs')).href);
  await selftest351F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// 3.70 (f): a train cancel that does not depend on one process listing; rules parts sized to the machine.
if (inShard('selftest-370f')) {
  const dir = copyRepo();
  const { selftest370F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-370f.mjs')).href);
  await selftest370F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// Local patch: two-phase landing (land fast, verify after; harness/two-phase.mjs, docs/TWO-PHASE-LANDING.md).
if (inShard('selftest-380f')) {
  const dir = copyRepo();
  const { selftest380F } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380f.mjs')).href);
  await selftest380F({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// Local patch: two-phase landing in a real Unity train with a stand-in land script.
if (inShard('selftest-380g')) {
  const dir = copyRepo();
  const { selftest380G } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-380g.mjs')).href);
  await selftest380G({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// the start gate, the order of a red's proofs, the 48 h quarantine, meta.loaded, the quota probe.
if (inShard('selftest-c2-gate')) {
  const dir = copyRepo();
  const { selftestC2Gate } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c2-gate.mjs')).href);
  await selftestC2Gate({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// agent start: a flag with no value, an unknown flag, --dry-run.
if (inShard('selftest-c2-start')) {
  const dir = copyRepo();
  const { selftestC2Start } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c2-start.mjs')).href);
  await selftestC2Start({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// task add --json and --help.
if (inShard('selftest-c2-taskadd')) {
  const dir = copyRepo();
  const { selftestC2TaskAdd } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c2-taskadd.mjs')).href);
  await selftestC2TaskAdd({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// two-phase clear clears the red record; $ per landed point.
if (inShard('selftest-c2-clear')) {
  const dir = copyRepo();
  const { selftestC2Clear } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c2-clear.mjs')).href);
  await selftestC2Clear({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// the red ranker and the flaky list; land-alone marks expire.
if (inShard('selftest-c2-marks')) {
  const dir = copyRepo();
  const { selftestC2Marks } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c2-marks.mjs')).href);
  await selftestC2Marks({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C3: the pre-land gate's steps, the playthrough's answer, the checked revert and the lanes that come off with it.
if (inShard('selftest-c3-gate')) {
  const dir = copyRepo();
  const { selftestC3Gate } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c3-gate.mjs')).href);
  await selftestC3Gate({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C3: the pre-land playthrough in a real train: green, a named lane, each lane alone, no verdict.
if (inShard('selftest-c3-playgate')) {
  const dir = copyRepo();
  const { selftestC3PlayGate } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c3-playgate.mjs')).href);
  await selftestC3PlayGate({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C3: the train's own hang watch (a log that stops, a log with no progress line) and the machine's failures.
if (inShard('selftest-c3-hang')) {
  const dir = copyRepo();
  const { selftestC3Hang } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c3-hang.mjs')).href);
  await selftestC3Hang({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C3: an aider session on an engine track starts in its engine lane, with exact-case paths, and hands in to the train.
if (inShard('selftest-c3-lane')) {
  const dir = copyRepo();
  const { selftestC3Lane } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c3-lane.mjs')).href);
  await selftestC3Lane({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: the machine headroom (free RAM, commit charge): a second stage waits, and no new session starts under 8 GB of commit headroom.
if (inShard('selftest-c4-headroom')) {
  const dir = copyRepo();
  const { selftestC4Headroom } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-headroom.mjs')).href);
  await selftestC4Headroom({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: duration-balanced shards and the classes over five minutes, from the recorded times.
if (inShard('selftest-c4-shards')) {
  const dir = copyRepo();
  const { selftestC4Shards } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-shards.mjs')).href);
  await selftestC4Shards({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: the standing janitor: a floor from the measured worktree, caches and old builds under pressure, never unlanded work.
if (inShard('selftest-c4-janitor')) {
  const dir = copyRepo();
  const { selftestC4Janitor } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-janitor.mjs')).href);
  await selftestC4Janitor({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: a mechanical after link whose gate waits in a train is cleared, and a task parked as already done is closed on a proof.
if (inShard('selftest-c4-depclean')) {
  const dir = copyRepo();
  const { selftestC4DepClean } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-depclean.mjs')).href);
  await selftestC4DepClean({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: the graphics split takes FullVisual and Graphics, and both halves are judged by the same names.
if (inShard('selftest-c4-graphics')) {
  const dir = copyRepo();
  const { selftestC4Graphics } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-graphics.mjs')).href);
  await selftestC4Graphics({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: a .NET stage starts no build server, and only its own leftovers are ended; the machine:gpu claim.
if (inShard('selftest-c4-residue')) {
  const dir = copyRepo();
  const { selftestC4Residue } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-residue.mjs')).href);
  await selftestC4Residue({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: when a test process is recycled, and lanes grouped by the tests they touch.
if (inShard('selftest-c4-plans')) {
  const dir = copyRepo();
  const { selftestC4Plans } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-plans.mjs')).href);
  await selftestC4Plans({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C4: standard game development practice in every brief, by the task.
if (inShard('selftest-c4-practices')) {
  const dir = copyRepo();
  const { selftestC4Practices } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c4-practices.mjs')).href);
  await selftestC4Practices({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C5: a fixed, seeded game clock: tests wait in game time, and two runs tick alike.
if (inShard('selftest-c5-clock')) {
  const dir = copyRepo();
  const { selftestC5Clock } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c5-clock.mjs')).href);
  await selftestC5Clock({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C6: the land contract table and its echo; the features doctor on hand-made and recorded evidence.
if (inShard('selftest-c6-doctor')) {
  const dir = copyRepo();
  const { selftestC6Doctor } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c6-doctor.mjs')).href);
  await selftestC6Doctor({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C6: the autonomous standards registry validates against the tree, and its doc and templates follow it.
if (inShard('selftest-c6-standards')) {
  const dir = copyRepo();
  const { selftestC6Standards } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c6-standards.mjs')).href);
  await selftestC6Standards({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C6: the hashed test cartridge: keys, the certificate, the sample and the soundness rule.
if (inShard('selftest-c6-cartridge')) {
  const dir = copyRepo();
  const { selftestC6Cartridge } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c6-cartridge.mjs')).href);
  await selftestC6Cartridge({ dir, report, tmpRoot });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// C6: the queued tasks replay: a dry run by default, idempotent, through the board's own command.
if (inShard('selftest-c6-handoff')) {
  const dir = copyRepo();
  const { selftestC6Handoff } = await import(pathToFileURL(path.join(dir, 'qa', 'selftest-c6-handoff.mjs')).href);
  await selftestC6Handoff({ dir, report, tmpRoot, root });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// Wave 2 (qa/selftest-w*.mjs): one unit per file; each exports `selftest` and gets a copy of the studio.
const WAVE2_UNITS = ['w0-fixes', 'w1-store', 'w1-ingest', 'w1-brief', 'w5-infra', 'w5-assets', 'w5-builds', 'w5-watchers', 'w5-sanitize', 'w5-wtcache', 'w6-rules-compile', 'w6-slot2', 'w6-culprit', 'w6-batching', 'w6-wired', 'w4-routing', 'w2-roles', 'w3-visual'];
for (const u of WAVE2_UNITS) {
  if (!inShard(`selftest-${u}`)) continue;
  const dir = copyRepo();
  const m = await import(pathToFileURL(path.join(dir, 'qa', `selftest-${u}.mjs`)).href);
  await m.selftest({ dir, report, tmpRoot, root, run });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

// Quick Wins v2 (qa/selftest-qw-*.mjs): one unit per file, as above.
const QW_UNITS = ['qw-signals', 'qw-dispatch', 'qw-shaping', 'qw-reuse', 'qw-echo', 'qw-wired-m2', 'qw-postland', 'qw-postsched', 'qw-ram', 'qw-jobs', 'qw-routing', 'qw-truth', 'qw-wired-m6', 'qw-upgrade', 'qw-slow-part', 'qw-slow-wired'];
for (const u of QW_UNITS) {
  if (!inShard(`selftest-${u}`)) continue;
  const dir = copyRepo();
  const m = await import(pathToFileURL(path.join(dir, 'qa', `selftest-${u}.mjs`)).href);
  await m.selftest({ dir, report, tmpRoot, root, run });
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch {}
}

endUnit();
if (TIMING_FILE && !LIST_SHARDS) {
  const t = await flushTiming(true);
  for (const l of timingMod.timingLines(t.rep, 20)) console.log(l);
  console.log(`[selftest] timing ${t.wrote ? `written to ${path.relative(root, t.wrote)}` : `could not be written to ${TIMING_FILE}`}`);
}
try {
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 });
} catch (err) {
  // Windows keeps a folder while any process still runs in it; the OS cleans its temp folder later.
  console.log(`[selftest] note: couldn't remove ${tmpRoot} yet (${err.code})`);
}
if (LIST_SHARDS) {
  console.log(JSON.stringify({ n: LIST_SHARDS, units: UNITS, strays: STRAYS }));
  process.exit(STRAYS.length ? 1 : 0);
}
if (SHARD) {
  const mine = UNITS.filter((u) => u.shard === SHARD.i);
  const slow = [...mine].sort((a, b) => (b.ms || 0) - (a.ms || 0)).slice(0, 5).map((u) => `${u.label} ${Math.round((u.ms || 0) / 1000)} s`);
  console.log(`[selftest] shard ${SHARD.i}/${SHARD.n}: ran ${mine.length} of ${UNITS.length} unit(s); slowest: ${slow.join(', ') || 'none'}`);
  if (STRAYS.length) console.log(`[selftest] WARN ${STRAYS.length} check(s) ran outside a unit, so in every shard (wrap their block in if (inShard()) { ... }): ${STRAYS.slice(0, 3).join(' | ')}`);
  if (!mine.length) {
    console.error(`[selftest] shard ${SHARD.i}/${SHARD.n} has no unit: it checked nothing, which is not a pass (fewer shards, or --list-shards ${SHARD.n})`);
    failed += 1;
  }
}
if (SELECT) {
  const ran = UNITS.filter((u) => u.ms !== undefined).length;
  console.log(`[selftest] ${SELECT.describe}: ran ${ran} unit(s), left out ${SKIPPED}${SHARD ? ` (shard ${SHARD.i}/${SHARD.n})` : ''}; a selection is not a full self-test`);
  if (!ran && !SHARD) {
    console.error(`[selftest] ${SELECT.describe} matched no unit: nothing was checked, which is not a pass (--list-shards 1 prints the labels)`);
    failed += 1;
  }
}
if (failed) {
  console.error(`[selftest] ${failed} check(s) failed`);
  process.exit(1);
}
console.log(SELECT ? `[selftest] ok — the selected units passed (${SELECT.kind === 'only' ? '--only' : '--changed'}; not the whole self-test)` : SHARD ? `[selftest] ok — shard ${SHARD.i}/${SHARD.n} passed (the other shards run the rest of the self-test)` : '[selftest] ok — every required gate was shown to fail when broken');
