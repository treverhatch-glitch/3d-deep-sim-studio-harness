#!/usr/bin/env node
/**
 * qa/verify-tla-gate.mjs — scripts/check-top-level-await.mjs follows a top-level await through a dynamic import's result.
 * Each case is a tiny harness/ of made-up modules in a temp folder: cli.mjs (the command), x.mjs (what it imports
 * dynamically), y.mjs (what x's function imports), back.mjs (y's static import, which imports cli.mjs back). Cases marked
 * `hangs` are also run with node, which must end them with exit 13; the safe ones must run to the end.
 *   node qa/verify-tla-gate.mjs      Exit 0 when every check passes.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GATE = path.join(REPO, 'scripts', 'check-top-level-await.mjs');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tla-gate-'));
const count = { pass: 0, fail: 0 };
function check(id, what, fn) {
  let ok; let seen;
  try { [ok, seen] = fn(); } catch (e) { [ok, seen] = [false, `THREW: ${e.stack}`]; }
  count[ok ? 'pass' : 'fail'] += 1;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${id}: ${what}${ok ? '' : ` -> ${JSON.stringify(seen).slice(0, 1500)}`}`);
}
const node = (args, cwd) => {
  const env = { ...process.env, NODE_OPTIONS: '' };
  return spawnSync(process.execPath, args, { cwd, env, encoding: 'utf8', windowsHide: true, timeout: 120000 });
};
const HEAD = "if (process.argv[1] && process.argv[1].endsWith('cli.mjs')) {\n"; // line 1; the command's lines start at 2
const BASE = {
  'x.mjs': "export async function f() { const y = await import('./y.mjs'); return y.v; }\n",
  'y.mjs': "import './back.mjs';\nexport const v = 1;\n",
  'back.mjs': "import './cli.mjs';\n",
};
let n = 0;
/** What the gate and node say about a command whose body is `lines`. */
function look(lines, files = {}) {
  const root = path.join(TMP, `p${++n}`);
  const all = { ...BASE, 'cli.mjs': `${HEAD}${lines.join('\n')}\n  console.log('the end');\n}\n`, ...files };
  for (const [f, text] of Object.entries(all)) {
    fs.mkdirSync(path.join(root, 'harness'), { recursive: true });
    fs.writeFileSync(path.join(root, 'harness', f), text);
  }
  const text = node([GATE, '--root', root], root);
  const json = JSON.parse(node([GATE, '--json', '--root', root], root).stdout);
  const run = node([path.join(root, 'harness', 'cli.mjs')], root);
  return { code: text.status, out: text.stdout, found: json.offenders.map((o) => `${o.file}:${o.line} ${o.imports} ${o.via.join('>')}`), exit: run.status, end: /the end/.test(run.stdout) };
}
const hangs = (s, ...found) => [s.code === 1 && JSON.stringify(s.found) === JSON.stringify(found) && s.exit === 13 && !s.end
  && found.every((f) => s.out.includes(`${f.split(' ')[0]} awaits import(`)), s];
const safe = (s) => [s.code === 0 && s.found.length === 0 && s.exit === 0 && s.end, s];
const hit = (line, via = 'f') => `harness/cli.mjs:${line} harness/y.mjs ${via}`;

try {
  check('TLA-01', "`await (await import('./x.mjs')).f()` is reported with file:line, and node ends it with exit 13", () => (
    hangs(look(['  const a = 1;', "  const r = await (await import('./x.mjs')).f(a);"]), hit(3))));
  check('TLA-02', "`const m = await import('./x.mjs'); await m.f()` is reported at the call", () => (
    hangs(look(["  const m = await import('./x.mjs');", '  await m.f();']), hit(3))));
  check('TLA-03', "`const { f } = await import('./x.mjs'); await f()` is reported, renamed or not", () => {
    const a = hangs(look(["  const { f } = await import('./x.mjs');", '  await f();']), hit(3));
    const b = hangs(look(["  const { v, f: go } = await import('./x.mjs');", '  await go();'], { 'x.mjs': `${BASE['x.mjs']}export const v = 2;\n` }), hit(3));
    return [a[0] && b[0], [a[1], b[1]]];
  });
  check('TLA-04', "a function taken off the import, `.then((m) => m.f())` and an awaited call inside another call are reported", () => {
    const all = [
      hangs(look(["  const f = (await import('./x.mjs')).f;", '  await f();']), hit(3)),
      hangs(look(["  await import('./x.mjs').then((m) => m.f());"]), hit(2)),
      hangs(look(["  console.log(await (await import('./x.mjs')).f());"]), hit(2)),
    ];
    return [all.every(([ok]) => ok), all.map(([, s]) => s)];
  });
  check('TLA-05', 'CRLF line ends give the same line', () => (
    hangs(look(["  const m = await import('./x.mjs');\r", '  await m.f();\r']), hit(3))));
  check('TLA-06', 'the import is found through a re-export and through a second dynamic import on the way', () => {
    const real = { 'real.mjs': BASE['x.mjs'] };
    const all = [
      hangs(look(["  await (await import('./x.mjs')).f();"], { ...real, 'x.mjs': "export { f } from './real.mjs';\n" }), hit(2)),
      hangs(look(["  await (await import('./x.mjs')).f();"], { ...real, 'x.mjs': "export * from './real.mjs';\n" }), hit(2)),
      hangs(look(["  await (await import('./x.mjs')).g();"], { ...real, 'x.mjs': "export async function g() { return (await import('./real.mjs')).f(); }\n" }), hit(2, 'g>f')),
    ];
    return [all.every(([ok]) => ok), all.map(([, s]) => s)];
  });
  check('TLA-07', "a top-level `await import('./x.mjs')` counts when x imports the command back, directly or through others", () => {
    const direct = look(["  await import('./x.mjs');"], { 'x.mjs': "import './cli.mjs';\n" });
    const far = look(["  const { f } = await import('./x.mjs');"], { 'x.mjs': "import './y.mjs';\nexport const f = 1;\n" });
    const ok = [direct, far].every((s) => hangs(s, 'harness/cli.mjs:2 harness/x.mjs ')[0]);
    return [ok && /x → y → back → cli/.test(far.out), [direct, far]];
  });
  check('TLA-08', 'a function that imports the command itself is reported', () => (
    hangs(look(["  await (await import('./x.mjs')).f();"], { 'x.mjs': "export async function f() { return import('./cli.mjs'); }\n" }), 'harness/cli.mjs:2 harness/cli.mjs f')));

  check('TLA-20', 'safe: a call that is not awaited, so its import runs after the command has settled', () => (
    safe(look(["  const m = await import('./x.mjs');", '  m.f().catch(() => process.exit(1));']))));
  check('TLA-21', 'safe: the dynamic import sits in a function that is only called later, or in the async wrapper', () => {
    const later = safe(look(['  const go = async () => {', "    const m = await import('./x.mjs');", '    await m.f();', '  };', '  setTimeout(go, 1);']));
    const wrap = safe(look(['  (async () => {', "    await (await import('./x.mjs')).f();", '  })().catch(() => process.exit(1));']));
    return [later[0] && wrap[0], [later[1], wrap[1]]];
  });
  check('TLA-22', 'safe: the work is done in a child process', () => (
    safe(look(["  const { spawnSync } = await import('node:child_process');", "  const m = await import('./x.mjs');", '  await m.f(spawnSync);'],
      { 'x.mjs': "export async function f(run) { return run(process.execPath, ['y.mjs'], { cwd: import.meta.dirname, windowsHide: true }).status; }\n" }))));
  check('TLA-23', 'safe: another function of the same module is called, or the import leads nowhere near the command', () => {
    const other = safe(look(["  await (await import('./x.mjs')).g();"], { 'x.mjs': `${BASE['x.mjs']}export async function g() { return 1; }\n` }));
    const away = safe(look(["  await (await import('./x.mjs')).f();"], { 'y.mjs': 'export const v = 1;\n' }));
    return [other[0] && away[0], [other[1], away[1]]];
  });
  const guarded = "export async function f({ deps = null, late = false } = {}) {\n  const y = deps || (await import('./y.mjs'));\n  if (!late) { await import('./y.mjs'); }\n  return y.v;\n}\n";
  check('TLA-24', 'safe: the caller passes in what the function would else import, and turns its other import off', () => (
    safe(look(["  await (await import('./x.mjs')).f({ deps: { v: 1 }, late: true });"], { 'x.mjs': guarded }))));
  check('TLA-25', 'the same function is reported when either is missing, null, or something that may hold nothing', () => {
    const args = ['{ deps: { v: 1 } }', '{ late: true }', '{ deps: null, late: true }', '{ deps: { v: 1 }, late: false }', '{ deps: { v: 1 }, late: !process.argv }', '{ deps: none, late: true }', ''];
    const all = args.map((a) => hangs(look(['  const none = null;', `  await (await import('./x.mjs')).f(${a});`, '  void none;'], { 'x.mjs': guarded }), hit(3)));
    return [all.every(([ok]) => ok), all.map(([, s]) => s)];
  });

  check('TLA-26', 'a loop behind a condition, in a function past a turned-off guard and a template literal, is reported (the shape that slipped through)', () => {
    const x = "export async function f({ on = true } = {}) {\n  if (!on) { console.log(`off ${[on].join('')}`); }\n"
      + "  const still = on ? null : (await import('./y.mjs')).v;\n  return still;\n}\n";
    return hangs(look(["  const r = await (await import('./x.mjs')).f({ on: !process.argv });", '  void r;'], { 'x.mjs': x }), hit(2));
  });

  check('TLA-30', 'this repo passes', () => {
    const r = node([GATE], REPO);
    return [r.status === 0 && /^PASS — \d+ modules checked/m.test(r.stdout), r.stdout];
  });
} finally {
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`TLA-GATE verify summary: ${count.pass}/${count.pass + count.fail} PASS`);
process.exitCode = count.fail ? 1 : 0;
