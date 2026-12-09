/**
 * qa/selftest-350b.mjs — 3.50 (b): the harness under its own size checks, the untested list, the task file import.
 * b1 the size ratchet passes on the tree; b2 it fails, naming the file, when a baseline file grows, a new file passes 400
 * lines, a function over 80 lines grows or a file gains a line over 140 characters; b3 --prune never raises a number.
 * b4 the marker word fails the comment check and the list file may carry it.
 * b5 `mode scope lite` and `mode scope full` write a CLAUDE.md with no import of studio/CURRENT_TASK.md.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export async function selftest350B({ dir, root, run, report, tmpRoot }) {
  // The comment check needs the typescript parser; the copies carry no node_modules.
  if (!fs.existsSync(path.join(dir, 'node_modules')) && fs.existsSync(path.join(root, 'node_modules', 'typescript'))) fs.symlinkSync(path.join(root, 'node_modules'), path.join(dir, 'node_modules'), 'junction');
  const MARK = ['UNTEST', 'ED'].join('');
  const T = path.join(tmpRoot, `s350b-${process.pid}`);
  const put = (root, rel, text) => { fs.mkdirSync(path.dirname(path.join(root, rel)), { recursive: true }); fs.writeFileSync(path.join(root, rel), text); };
  const comments = (root, ...extra) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-comments.mjs'), '--root', root, ...extra], { encoding: 'utf8', windowsHide: true });

  const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
  const shipped = read('CLAUDE.md');
  run(dir, 'node harness/mode.mjs scope lite --by hatch');
  const lite = read('CLAUDE.md');
  run(dir, 'node harness/mode.mjs scope full --by hatch');
  const full = read('CLAUDE.md');
  report('3.50 (b5): `mode scope lite` and `mode scope full` write a CLAUDE.md that loads the rules file and no CURRENT_TASK import',
    /@AGENTS\.lite\.md/.test(lite) && /@AGENTS\.md/.test(full) && !/CURRENT_TASK/.test(lite) && !/CURRENT_TASK/.test(full) && !/CURRENT_TASK/.test(shipped), JSON.stringify({ shipped, lite, full }));

  // b4: the marker word fails in harness/ (and names the file); the list file, a release document and a plain tree pass.
  const bad = path.join(T, 'bad');
  put(bad, 'harness/a.mjs', `// A bridge. ${MARK} on a real editor.\nexport const a = 1;\n`);
  put(bad, 'engine/b.cs', `// ${MARK}\n`);
  const rb = comments(bad);
  const okRoot = path.join(T, 'ok');
  put(okRoot, 'docs/REAL-RUNS.md', `| bridge | ${MARK} | look |\n`);
  put(okRoot, 'docs/RELEASE-9.0.0.md', `${MARK}\n`);
  put(okRoot, 'harness/a.mjs', '// A bridge.\nexport const a = 1;\n');
  const ro = comments(okRoot);
  // A checkout that sits under a folder named Temp or Library (a Windows temp folder) is still read: the skip is by the path inside it.
  const under = path.join(T, 'Temp', 'Library', 'bad');
  put(under, 'harness/a.mjs', `// ${MARK}\nexport const a = 1;\n`);
  const ru = comments(under);
  report('3.50 (b4): a tree under a folder named Temp or Library is still checked (fails before this fix: skipped whole)',
    ru.status === 1 && /harness\/a\.mjs:1/.test(ru.stderr), ru.stderr + ru.stdout);
  report('3.50 (b4): the marker word in harness/ or engine/ fails the comment check, names the file and says docs/REAL-RUNS.md',
    rb.status === 1 && /harness\/a\.mjs:1/.test(rb.stderr) && /engine\/b\.cs:1/.test(rb.stderr) && /docs\/REAL-RUNS\.md/.test(rb.stderr), rb.stderr + rb.stdout);
  report('3.50 (b4): docs/REAL-RUNS.md and a release document may carry the word', ro.status === 0, ro.stderr + ro.stdout);
  const real = comments(dir);
  report('3.50 (b4): no marker word is left in the tree', real.status === 0, (real.stderr + real.stdout).slice(-1500));
  const rr = fs.existsSync(path.join(dir, 'docs', 'REAL-RUNS.md')) ? fs.readFileSync(path.join(dir, 'docs', 'REAL-RUNS.md'), 'utf8') : '';
  const rows = rr.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*(Bridge|-)/i.test(l));
  report('3.50 (b4): docs/REAL-RUNS.md holds one table row per bridge, each naming a file that exists', rows.length >= 10 && rows.every((l) => { const f = (l.match(/`([^`]+\.[a-z]+)`/) || [])[1]; return f && fs.existsSync(path.join(dir, f)); }), rows.join('\n'));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}

  // b1 to b3: scripts/check-harness-size.mjs on small trees, each with its own baseline.
  const size = (root, ...a) => spawnSync(process.execPath, [path.join(dir, 'scripts', 'check-harness-size.mjs'), '--root', root, ...a], { encoding: 'utf8', windowsHide: true });
  const say = (r) => `${r.stderr}${r.stdout}`.slice(-1200);
  const code = (n, tag = 'v') => Array.from({ length: n }, (_, i) => `export const ${tag}${i} = ${i};`).join('\n') + '\n';
  const fnText = (n) => `export function big() {\n${Array.from({ length: n - 2 }, (_, i) => `  const a${i} = ${i};`).join('\n')}\n}\n`;
  const long = `export const wide = [${Array.from({ length: 30 }, (_, i) => `'item-${i}'`).join(', ')}];\n`;
  const exempt = `import { aVeryLongName${'x'.repeat(150)} } from './elsewhere.mjs';\n  '${'y'.repeat(160)}',\n`;
  const tree = (name) => {
    const R = path.join(T, name);
    fs.rmSync(R, { recursive: true, force: true });
    put(R, 'harness/big.mjs', code(419));
    put(R, 'harness/fn.mjs', fnText(90));
    put(R, 'scripts/wide.mjs', long + exempt);
    return R;
  };
  const baseOf = (R) => { try { return JSON.parse(fs.readFileSync(path.join(R, 'docs', 'harness-size-baseline.json'), 'utf8')); } catch { return { files: {} }; } };
  const RT = tree('ratchet');
  const init = size(RT, '--init');
  const again = size(RT, '--init');
  const base0 = baseOf(RT);
  const clean = size(RT);
  const realRun = size(dir);
  report('3.50 (b1): the size ratchet passes on the harness tree itself', realRun.status === 0, say(realRun));
  report('3.50 (b1): --init writes a baseline once (a second --init refuses) and the tree then passes; exempt lines are not counted',
    init.status === 0 && again.status !== 0 && clean.status === 0 && base0.files?.['harness/big.mjs']?.lines >= 420 && base0.files?.['harness/fn.mjs'] && base0.files?.['scripts/wide.mjs']?.long === 1,
    JSON.stringify(base0) + say(init) + say(again) + say(clean));
  const mutate = (rel, fn, want, label) => {
    const R = tree(`ratchet-${label}`);
    size(R, '--init');
    const f = path.join(R, rel);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fn(f, R);
    const r = size(R);
    report(`3.50 (b2): ${label}: the check fails and names ${want}`, r.status === 1 && new RegExp(want.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).test(r.stderr + r.stdout) && /split it|own module/.test(r.stderr + r.stdout), say(r));
  };
  mutate('harness/big.mjs', (f) => fs.appendFileSync(f, 'export const extra = 1;\n'), 'harness/big.mjs', 'a baseline file over 400 lines grows by a line');
  mutate('harness/new-big.mjs', (f) => fs.writeFileSync(f, code(400, 'n')), 'harness/new-big.mjs', 'a new file of 401 lines appears');
  mutate('harness/fn.mjs', (f) => fs.writeFileSync(f, fnText(91)), 'harness/fn.mjs', 'a function over 80 lines grows by a line');
  mutate('harness/fn2.mjs', (f) => fs.writeFileSync(f, fnText(81)), 'harness/fn2.mjs', 'a new function over 80 lines appears');
  mutate('scripts/wide.mjs', (f) => fs.appendFileSync(f, long), 'scripts/wide.mjs', 'a file gains a line over 140 characters');
  mutate('scripts/new-wide.mjs', (f) => fs.writeFileSync(f, long), 'scripts/new-wide.mjs', 'a new file has a line over 140 characters');
  // b3: --prune lowers and drops, never raises, never adds.
  const RP = tree('prune');
  size(RP, '--init');
  const bf = path.join(RP, 'docs', 'harness-size-baseline.json');
  const b = baseOf(RP);
  if (!b.files['harness/big.mjs']) b.files = { 'harness/big.mjs': {}, 'scripts/wide.mjs': {}, 'harness/fn.mjs': { functions: {} } };
  b.files['harness/big.mjs'].lines = 300;
  b.files['scripts/wide.mjs'].long = 5;
  b.files['harness/fn.mjs'].functions = Object.fromEntries(Object.keys(b.files['harness/fn.mjs'].functions).map((k) => [k, 200]));
  fs.writeFileSync(bf, JSON.stringify(b, null, 2));
  put(RP, 'harness/new-big.mjs', code(450, 'n'));
  const pr = size(RP, '--prune');
  const a = baseOf(RP);
  report('3.50 (b3): --prune lowers numbers that are too high, leaves one that is too low, adds no file, and the too-low file still fails',
    pr.status === 0 && a.files['harness/big.mjs'].lines === 300 && a.files['scripts/wide.mjs'].long === 1 && Object.values(a.files['harness/fn.mjs'].functions).every((v) => v === 90) && !a.files['harness/new-big.mjs'] && size(RP).status === 1,
    JSON.stringify(a) + say(pr));
  fs.writeFileSync(path.join(RP, 'harness', 'big.mjs'), code(50));
  fs.rmSync(path.join(RP, 'harness', 'new-big.mjs'));
  size(RP, '--prune');
  const c = baseOf(RP);
  report('3.50 (b3): --prune drops a file that is now under every limit', !c.files['harness/big.mjs'] && !!c.files['harness/fn.mjs'] && size(RP).status === 0, JSON.stringify(c));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
