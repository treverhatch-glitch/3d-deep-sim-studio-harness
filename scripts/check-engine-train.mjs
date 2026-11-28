#!/usr/bin/env node
/**
 * scripts/check-engine-train.mjs: the engine merge train against a real engine, from nothing.
 *
 *   STUDIO_GODOT=/path/to/godot node scripts/check-engine-train.mjs
 *   node scripts/check-engine-train.mjs --stand-in     (a tiny script plays the engine: tests this script itself)
 *
 * Builds a studio (a copy of this repository) and a small Godot 4 engine repository in a temp folder, queues three
 * lanes (two green, one red) with the board's own commands, runs the real engine train, and checks what landed.
 * With no STUDIO_GODOT it prints SKIPPED and exits 0. The CI job engine-godot runs it after the template check.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const standIn = process.argv.includes('--stand-in');
if (!standIn && !process.env.STUDIO_GODOT) {
  console.log('SKIPPED: STUDIO_GODOT is not set');
  process.exit(0);
}
const t0 = Date.now();
if (!fs.existsSync(path.join(ROOT, 'node_modules'))) { console.error('[engine-train] node_modules is missing: run npm ci first'); process.exit(2); }
const T = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'engine-train-check-')));
const fwd = (p) => p.replace(/\\/g, '/');
const write = (dir, rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };

// ---- the engine: one tiny script that plays Godot's command line (only for --stand-in) ----
const STAND_IN = `import fs from 'node:fs';
import path from 'node:path';
const a = process.argv.slice(2);
if (a.includes('--version')) { console.log('0.0.0.stand-in.official'); process.exit(0); }
const project = a[a.indexOf('--path') + 1];
if (a.includes('--import')) { fs.mkdirSync(path.join(project, '.godot'), { recursive: true }); process.exit(0); }
const filter = a.includes('--') ? a[a.indexOf('--') + 1] || '' : '';
const wanted = (n) => !filter || (filter[0] === '!' ? !n.includes(filter.slice(1)) : n.includes(filter));
const funcs = {};
for (const f of fs.readdirSync(path.join(project, 'lib'))) {
  const src = fs.readFileSync(path.join(project, 'lib', f), 'utf8');
  for (const m of src.matchAll(/static func (\\w+)\\(([^)]*)\\)[^\\n]*:\\n\\treturn (.+)/g)) {
    funcs[path.basename(f, '.gd')] = { ...funcs[path.basename(f, '.gd')], [m[1]]: new Function(...m[2].split(',').map((x) => x.split(':')[0].trim()).filter(Boolean), 'return ' + m[3]) };
  }
}
let failed = 0;
for (const f of fs.readdirSync(path.join(project, 'tests')).filter((x) => /^t_.*\\.gd$/.test(x))) {
  const src = fs.readFileSync(path.join(project, 'tests', f), 'utf8');
  const alias = Object.fromEntries([...src.matchAll(/const (\\w+) = preload\\("res:\\/\\/lib\\/(\\w+)\\.gd"\\)/g)].map((m) => [m[1], funcs[m[2]] || {}]));
  for (const m of src.matchAll(/t\\.check\\("([^"]+)", (.+), (-?\\d+)\\)/g)) {
    if (!wanted(m[1])) continue;
    const got = new Function('M', 'return ' + m[2].replace(/\\b(\\w+)\\.(\\w+)\\(/g, 'M.$1.$2('))(alias);
    if (got === Number(m[3])) console.log('  Passed ' + m[1]);
    else { failed += 1; console.log('  Failed ' + m[1] + ' [got ' + got + ', wanted ' + m[3] + ']'); }
  }
}
console.log(failed ? failed + ' test(s) failed' : 'all tests passed');
process.exit(failed ? 1 : 0);
`;
const godotBin = standIn ? path.join(T, 'stand-in-godot.mjs') : process.env.STUDIO_GODOT;
if (standIn) fs.writeFileSync(godotBin, STAND_IN);

// ---- the engine repository: a Godot 4 project, its headless tests, and the land and rules scripts ----
const GODOT_MJS = `import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export function godot(project, args) {
  const bin = process.env.STUDIO_GODOT;
  const [cmd, pre] = /\\.mjs$/.test(bin) ? [process.execPath, [bin]] : [bin, []];
  return spawnSync(cmd, [...pre, '--headless', '--path', project, ...args], { windowsHide: true, encoding: 'utf8', timeout: 240000 });
}

export function version() {
  return String(godot('.', ['--version']).stdout || '').trim().split('\\n').pop();
}

export function runTests(project, filter = '') {
  if (!fs.existsSync(path.join(project, '.godot'))) godot(project, ['--import']);
  const r = godot(project, ['--script', 'res://tests/run.gd', '--', filter]);
  process.stdout.write(String(r.stdout || ''));
  process.stderr.write(String(r.stderr || ''));
  return r.status ?? 1;
}
`;
const LAND_MJS = `import { spawnSync } from 'node:child_process';
import { runTests, version } from './godot.mjs';

const [gw, branch] = process.argv.slice(2);
const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: gw, encoding: 'utf8', windowsHide: true });
const before = git('rev-parse', 'HEAD').stdout.trim();
const back = () => { git('merge', '--abort'); git('reset', '-q', '--hard', before); };
const m = git('merge', '--no-ff', '-m', 'land ' + branch, 'refs/heads/' + branch);
if (m.status !== 0) { back(); console.log('conflict merging ' + branch); process.exit(2); }
console.log('engine version: ' + version());
const code = process.env.STUDIO_LAND_ONLY === 'compile' ? 0 : runTests(gw);
if (process.env.STUDIO_LAND_PROBE === '1') console.log('[land-probe] honoured');
if (code !== 0 || process.env.STUDIO_LAND_PROBE === '1' || process.env.STUDIO_LAND_ONLY) back();
console.log(code === 0 ? 'land run green' : 'land run red');
process.exit(code === 0 ? 0 : 1);
`;
const QUICK_MJS = `import fs from 'node:fs';
import path from 'node:path';

const files = fs.readdirSync('lib').map((f) => path.join('lib', f)).concat(fs.readdirSync('tests').map((f) => path.join('tests', f)));
const missing = files.flatMap((f) => [...fs.readFileSync(f, 'utf8').matchAll(/preload\\("res:\\/\\/([^"]+)"\\)/g)].map((m) => m[1])).filter((p) => !fs.existsSync(p));
if (!fs.existsSync('project.godot') || missing.length) { console.log('broken: ' + (missing.join(', ') || 'no project.godot')); process.exit(1); }
console.log('project files in place: ' + files.length);
`;
const RULES_MJS = `import { runTests } from './godot.mjs';

process.exit(runTests(process.cwd(), process.argv[2] || ''));
`;
const RUN_GD = `extends SceneTree

var failed := 0
var filter := ""

func wanted(n: String) -> bool:
	if filter == "":
		return true
	if filter.begins_with("!"):
		return not n.contains(filter.substr(1))
	return n.contains(filter)

func check(n: String, got, want) -> void:
	if not wanted(n):
		return
	if got == want:
		print("  Passed ", n)
	else:
		failed += 1
		print("  Failed ", n, " [got ", got, ", wanted ", want, "]")

func _init() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() > 0:
		filter = args[0]
	for f in DirAccess.get_files_at("res://tests"):
		if f.begins_with("t_") and f.ends_with(".gd"):
			load("res://tests/" + f).new().run(self)
	print("all tests passed" if failed == 0 else str(failed) + " test(s) failed")
	quit(1 if failed > 0 else 0)
`;
const testFile = (mod, lines) => `extends RefCounted

const ${mod} = preload("res://lib/${mod.toLowerCase()}.gd")

func run(t) -> void:
${lines.map((l) => `\tt.check(${l})`).join('\n')}
`;
const libFile = (fn, expr, params = 'n: int') => `extends RefCounted

static func ${fn}(${params}) -> int:
\treturn ${expr}
`;
const MAIN_FILES = {
  'project.godot': 'config_version=5\n\n[application]\nconfig/name="Train Check"\n',
  '.gitignore': '.godot/\n',
  'lib/fees.gd': `extends RefCounted

static func total(base: int, qty: int) -> int:
\treturn base * qty

static func fee(base: int) -> int:
\treturn base + 2
`,
  'tests/run.gd': RUN_GD,
  'tests/t_fees.gd': testFile('Fees', ['"Fees.total_basic", Fees.total(3, 4), 12', '"Fees.fee_basic", Fees.fee(5), 7']),
  'tools/godot.mjs': GODOT_MJS, 'tools/land.mjs': LAND_MJS, 'tools/quick.mjs': QUICK_MJS, 'tools/rules.mjs': RULES_MJS,
};
const LANES = {
  'feat/tax': { 'lib/tax.gd': libFile('double', 'n * 2'), 'tests/t_tax.gd': testFile('Tax', ['"Tax.double_basic", Tax.double(21), 42']) },
  'feat/late': { 'lib/late.gd': libFile('surcharge', 'n + 10'), 'tests/t_late.gd': testFile('Late', ['"Late.surcharge_basic", Late.surcharge(5), 15']) },
  'feat/fee-bug': { 'lib/fees.gd': MAIN_FILES['lib/fees.gd'].replace('base + 2', 'base + 3') },
};

// ---- the studio: a copy of this repository with an empty board, and git ----
const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
const env = { ...process.env, ...ident };
for (const k of Object.keys(env)) if (/^(CLAUDE|CODEX|CURSOR|AIDER|GEMINI|AGENT_|AI_AGENT|ANTHROPIC|OPENAI|STUDIO_(?!GODOT$))/i.test(k)) delete env[k];
Object.assign(env, {
  CI: '', GITHUB_ACTIONS: '', NODE_OPTIONS: '', STUDIO_GODOT: godotBin, STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off',
  STUDIO_VERIFY_DETACH: 'off', STUDIO_HOOKS_CHECK: 'off', STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0', STUDIO_HEAVY_RAM_FLOOR_GB: '0', STUDIO_HEAVY_PROGRAMS: 'off',
  STUDIO_CPU_PROBE: 'off', STUDIO_HEAVY_SLOTS: '1', STUDIO_VISUAL_GATE: 'off', STUDIO_REACHABILITY: 'off', STUDIO_OWNER_KEY: path.join(T, 'no-owner-key.pem'),
});
const run = (cmd, args, cwd) => spawnSync(cmd, args, { windowsHide: true, cwd, env, encoding: 'utf8', timeout: 300000 });
const git = (cwd, ...args) => run('git', args, cwd);
const out = (r) => `${r.stdout || ''}${r.stderr || ''}`;
const S = path.join(T, 'studio');
const R = path.join(T, 'engine');
const GW = path.join(T, 'engine-gate');
const problems = [];
const must = (ok, what, detail = '') => { if (!ok) problems.push(`${what}${detail ? `\n${String(detail).trim().split('\n').slice(-12).join('\n')}` : ''}`); };

try {
  fs.cpSync(ROOT, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio|dist)$/.test(src) && !/[\\/]qa[\\/]reports[\\/]/.test(src) });
  fs.rmSync(path.join(S, '.env'), { force: true });
  fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
  fs.symlinkSync(fs.realpathSync(path.join(ROOT, 'node_modules')), path.join(S, 'node_modules'), 'junction');
  fs.cpSync(path.join(ROOT, 'qa', 'fixtures', 'studio'), path.join(S, 'studio'), { recursive: true });
  for (const x of ['game.json', 'mode.json', 'task-holds.json']) fs.rmSync(path.join(S, 'studio', x), { force: true });
  fs.writeFileSync(path.join(S, 'studio', 'game.json'), `${JSON.stringify({ engines: { godot: {
    land: `node tools/land.mjs "${fwd(GW)}" {branch}`, target: 'main', cwd: fwd(R), gateWorktree: fwd(GW), timeoutMin: 5, batchMax: 3, quickCheck: 'node tools/quick.mjs',
    rules: { test: 'node tools/rules.mjs', timeoutMin: 5, focus: { test: 'node tools/rules.mjs "{filter}"' }, shards: { filters: ['Fees.'], rest: '!Fees.' } },
  } } }, null, 2)}\n`);
  git(S, 'init', '-q', '-b', 'main'); git(S, 'add', '-A'); git(S, 'commit', '-qm', 'studio', '--no-verify');

  git(T, 'init', '-q', '-b', 'main', R);
  for (const [f, text] of Object.entries(MAIN_FILES)) write(R, f, text);
  git(R, 'add', '-A'); git(R, 'commit', '-qm', 'start');
  git(R, 'checkout', '-q', '-b', 'dev');
  git(R, 'worktree', 'add', '-q', GW, 'main');
  for (const [br, files] of Object.entries(LANES)) {
    git(R, 'checkout', '-q', '-B', br, 'main');
    for (const [f, text] of Object.entries(files)) write(R, f, text);
    git(R, 'add', '-A'); git(R, 'commit', '-qm', `${br} work`);
    git(R, 'checkout', '-q', 'dev');
  }

  // ---- three tasks on the engine track, queued with the board's own commands ----
  const task = (...args) => run(process.execPath, [path.join(S, 'harness', 'task.mjs'), ...args], S);
  const ids = {};
  for (const [br, title] of [['feat/tax', 'Tax: double a fee'], ['feat/late', 'Late: add a surcharge'], ['feat/fee-bug', 'Fees: change the flat fee']]) {
    const added = task('add', title, '--role', 'engine-porter', '--track', 'engine:godot', '--branch', br, '--priority', 'P1');
    ids[br] = (out(added).match(/"id":\s*"(T-\d+)"/) || [])[1];
    const agent = `porter-${br.split('/')[1]}`;
    const started = task('start', ids[br], '--agent', agent);
    const queued = task('done', ids[br], '--train', '--branch', br, '--agent', agent);
    must(ids[br] && started.status === 0 && queued.status === 0, `${br}: the task was not added, started and queued (${ids[br]})`, out(added) + out(started) + out(queued));
  }

  // ---- the real train ----
  const train = task('train', '--engine', 'godot', '--by', 'tester', '--foreground');
  const log = (() => { try { return fs.readFileSync(path.join(S, '.studio', 'gates', 'out', 'godot.log'), 'utf8'); } catch { return ''; } })();
  const mainHas = (br) => git(R, 'merge-base', '--is-ancestor', `refs/heads/${br}`, 'main').status === 0;
  const events = fs.readdirSync(path.join(S, '.studio')).filter((f) => /^events.*\.jsonl$/.test(f)).flatMap((f) => fs.readFileSync(path.join(S, '.studio', f), 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return {}; } }));
  const board = fs.readFileSync(path.join(S, 'studio', 'NEXT.md'), 'utf8');
  const doneText = fs.readFileSync(path.join(S, 'studio', 'DONE.md'), 'utf8');
  const ev = (re, id) => events.filter((e) => re.test(e.type) && (!id || e.task === id));
  for (const br of ['feat/tax', 'feat/late']) {
    must(mainHas(br), `${br} is not on the engine target`, out(train));
    must(new RegExp(`\\b${ids[br]}\\b`).test(doneText), `${ids[br]} is not done on the board`, board);
    must(ev(/^task\.train\.godot\.landed$/).some((e) => e.meta?.lanes?.includes(ids[br])), `no landed event for ${ids[br]}`, out(train));
  }
  const bug = ids['feat/fee-bug'];
  must(!mainHas('feat/fee-bug') && !new RegExp(`\\b${bug}\\b`).test(doneText), 'the red lane reached the target or was closed', out(train));
  must(/Fees\.fee_basic/.test(out(train) + JSON.stringify(events.filter((e) => e.task === bug))), `the red lane's hand-back does not name Fees.fee_basic`, out(train));
  must(ev(/handback|handed|dropped/, bug).length > 0, 'no hand-back event for the red lane', JSON.stringify(events.map((e) => e.type)));
  must(ev(/^task\.train\.godot\.queued$/).length === 3, 'not three queued events', JSON.stringify(events.map((e) => e.type)));
  must(new RegExp(standIn ? 'engine version: 0\\.0\\.0\\.stand-in' : 'engine version: \\d+\\.\\d+(\\.\\d+)?\\.stable').test(log), 'the land log has no engine version line (the engine did not run)', log);
  must(/Passed Fees\.total_basic/.test(log), 'the land log has no passing test line from the engine', log);
  if (problems.length) console.error(`train output:\n${out(train).slice(-3000)}\nevents: ${[...new Set(events.map((e) => e.type))].join(' ')}`);
} finally {
  for (const dir of [GW, R, S]) { try { git(R, 'worktree', 'prune'); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the folder goes with the temp root */ } }
  try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* left in the temp folder */ }
}
const secs = Math.round((Date.now() - t0) / 1000);
for (const p of problems) console.error(`[engine-train] FAIL ${p}`);
if (problems.length) process.exit(1);
console.log(`[engine-train] PASS two green lanes landed and closed, the red lane was handed back by test name, the engine ${standIn ? '(a stand-in)' : 'binary'} ran in the land log (${secs} s)`);
