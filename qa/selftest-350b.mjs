/**
 * qa/selftest-350b.mjs — 3.50 (b): the harness under its own size checks, the untested list, the task file import.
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
  report('3.50 (b4): the marker word in harness/ or engine/ fails the comment check, names the file and says docs/REAL-RUNS.md',
    rb.status === 1 && /harness\/a\.mjs:1/.test(rb.stderr) && /engine\/b\.cs:1/.test(rb.stderr) && /docs\/REAL-RUNS\.md/.test(rb.stderr), rb.stderr + rb.stdout);
  report('3.50 (b4): docs/REAL-RUNS.md and a release document may carry the word', ro.status === 0, ro.stderr + ro.stdout);
  const real = comments(dir);
  report('3.50 (b4): no marker word is left in the tree', real.status === 0, (real.stderr + real.stdout).slice(-1500));
  const rr = fs.existsSync(path.join(dir, 'docs', 'REAL-RUNS.md')) ? fs.readFileSync(path.join(dir, 'docs', 'REAL-RUNS.md'), 'utf8') : '';
  const rows = rr.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*(Bridge|-)/i.test(l));
  report('3.50 (b4): docs/REAL-RUNS.md holds one table row per bridge, each naming a file that exists', rows.length >= 10 && rows.every((l) => { const f = (l.match(/`([^`]+\.[a-z]+)`/) || [])[1]; return f && fs.existsSync(path.join(dir, f)); }), rows.join('\n'));
  try { fs.rmSync(T, { recursive: true, force: true }); } catch {}
}
