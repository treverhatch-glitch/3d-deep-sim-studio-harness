/**
 * qa/selftest-350b.mjs — 3.50 (b): the harness under its own size checks, the untested list, the task file import.
 * b5 `mode scope lite` and `mode scope full` write a CLAUDE.md with no import of studio/CURRENT_TASK.md.
 */
import fs from 'node:fs';
import path from 'node:path';

export async function selftest350B({ dir, run, report }) {
  const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8').replace(/\r\n/g, '\n');
  const shipped = read('CLAUDE.md');
  run(dir, 'node harness/mode.mjs scope lite --by hatch');
  const lite = read('CLAUDE.md');
  run(dir, 'node harness/mode.mjs scope full --by hatch');
  const full = read('CLAUDE.md');
  report('3.50 (b5): `mode scope lite` and `mode scope full` write a CLAUDE.md that loads the rules file and no CURRENT_TASK import',
    /@AGENTS\.lite\.md/.test(lite) && /@AGENTS\.md/.test(full) && !/CURRENT_TASK/.test(lite) && !/CURRENT_TASK/.test(full) && !/CURRENT_TASK/.test(shipped), JSON.stringify({ shipped, lite, full }));
}
