/**
 * qa/selftest-236.mjs — the 2.36.0 checks: a check that exits 0 but ran no tests is a silent green.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileUrlOf as fileUrlRelOf, out } from './kit.mjs';

export async function selftest236({ dir, run, report, tmpRoot }) {
  const u = fileUrlRelOf(dir);
  const evFile = path.join(dir, '.studio', 'events-236.jsonl');
  const base = { AGENT_EVENTS_FILE: evFile, STUDIO_GATE_SLOTS: '0' };

  // 1. The phrases: each runner's "nothing ran" is caught; ordinary passes are not.
  const f = path.join(tmpRoot, `p236-${process.pid}.mjs`);
  fs.writeFileSync(f, `import { nothingRan } from ${u('harness/silent-green.mjs')};
const empty = ['Nothing was run.', 'No test files found, exiting with code 0', 'No tests found, exiting with code 0', 'collected 0 items', '# tests 0\\n# pass 0', 'Tests:       0 total', 'Test Files  0 passed', 'GUT: 0 tests, 0 passed', 'Total: 0'];
const real = ['Test Files  3 passed (3)\\n Tests  41 passed (41)', '# tests 12\\n# pass 12', 'Tests:       5 passed, 5 total', '9 passing\\n0 failing', 'collected 14 items', '[qa] PASS 6 scenarios', 'Total: 10, failures: 0'];
console.log(JSON.stringify({ empty: empty.map(nothingRan), real: real.map(nothingRan) }));`);
  const p = run(dir, `node "${f}"`, base);
  let j = {};
  try { j = JSON.parse(p.stdout.trim().split('\n').pop()); } catch {}
  report('2.36.0: "nothing ran" is recognised for GUT, vitest, jest, pytest, node:test and summary lines; ordinary passes (including "0 failing") are not flagged', Array.isArray(j.empty) && j.empty.every(Boolean) && j.real.every((x) => x === null), out(p));

  // 2. A studio game whose check exits 0 having run nothing: failed by default (3.4.0), warned with STUDIO_SILENT_GREEN=warn.
  fs.writeFileSync(path.join(dir, 'studio/game.json'), JSON.stringify({ game: 'zz-sg' }));
  fs.mkdirSync(path.join(dir, 'web/zz-sg/sim'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'web/zz-sg/index.html'), '<!doctype html>\n');
  const qa = path.join(dir, 'web/zz-sg/sim/qa.mjs');
  fs.writeFileSync(qa, "console.log('Nothing was run.'); process.exit(0);\n");
  const warn = run(dir, 'node harness/game-gates.mjs', { ...base, STUDIO_SILENT_GREEN: 'warn' });
  const fail = run(dir, 'node harness/game-gates.mjs', base);
  fs.writeFileSync(qa, "console.log('[qa] PASS 6 scenarios'); process.exit(0);\n");
  const real = run(dir, 'node harness/game-gates.mjs', base);
  const evs = fs.existsSync(evFile) ? fs.readFileSync(evFile, 'utf8') : '';
  report('2.36.0 (default changed in 3.4.0): a game check that exits 0 but ran nothing fails by default, passes with a WARN with STUDIO_SILENT_GREEN=warn, and a real pass still passes; each is logged as gate.silent_green', warn.status === 0 && /WARN .*passed but ran no tests \(GUT: nothing was run\)/.test(out(warn)) && fail.status !== 0 && /a check that ran nothing is not a pass/.test(out(fail)) && real.status === 0 && !/ran no tests/.test(out(real)) && (evs.match(/gate\.silent_green/g) || []).length === 2, `${out(warn)}\n---\n${out(fail)}\n---\n${out(real)}`);
  fs.rmSync(path.join(dir, 'studio/game.json'));
}
