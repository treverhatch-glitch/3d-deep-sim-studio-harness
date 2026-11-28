/**
 * qa/selftest-300h.mjs — 3.00 (h): scripts/check-top-level-await.mjs follows a top-level `await f()` through the
 * functions f calls (in its own module and through static imports) to the dynamic imports it finds, and reports the ones
 * whose static closure reaches the command module. The 2.99 case, a function called by name, and two harmless near-misses.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { guardCap3000Of, writeIn as write } from './kit.mjs';

export async function selftest300H({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s300h-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const check = path.join(dir, 'scripts', 'check-top-level-await.mjs');
  const MAIN = "if (process.argv[1] && process.argv[1].endsWith('a.mjs'))";
  // A tree of harness/*.mjs files; returns what the check says about it.
  const run = (name, files) => {
    const root = path.join(T, name);
    for (const [f, text] of Object.entries(files)) write(root, `harness/${f}`, text);
    const r = spawnSync(process.execPath, [check, '--json', '--root', root], { windowsHide: true, encoding: 'utf8', timeout: 60000 });
    let j = null; try { j = JSON.parse(r.stdout); } catch { /* shown below */ }
    return { code: r.status, offenders: j?.offenders || [], raw: `${r.stdout}${r.stderr}`.slice(-800) };
  };
  try {
    // The 2.99 case: a's command awaits runX; runX calls helper, which does `await import('./b.mjs')`; b imports c; c imports a.
    const cycle = (cToA) => ({
      'a.mjs': `async function helper() { await import('./b.mjs'); }\nexport async function runX() { await helper(); }\n${MAIN} {\n  await runX();\n}\n`,
      'b.mjs': "import './c.mjs';\nexport const b = 1;\n",
      'c.mjs': cToA ? "import './a.mjs';\nexport const c = 1;\n" : 'export const c = 1;\n',
    });
    const hit = run('cycle', cycle(true));
    await guard('3.00 (h2) a command that awaits runX, which calls a function that imports b, which imports c, which imports the command, is reported with the calls on the way (fails before this fix: the check saw only an import in the awaited function itself, so exit 0)', () => [
      hit.code === 1 && hit.offenders.length === 1 && hit.offenders[0].file === 'harness/a.mjs' && hit.offenders[0].imports === 'harness/b.mjs' && hit.offenders[0].via?.join() === 'runX,helper', hit.raw]);
    const miss = run('no-cycle', cycle(false));
    await guard('3.00 (h3) the same command and calls, where c does not import the command back, is clean (a dynamic import that cannot reach the command is no hazard)', () => [
      miss.code === 0 && miss.offenders.length === 0, miss.raw]);
    const wrapped = run('wrapped', { ...cycle(true), 'a.mjs': cycle(true)['a.mjs'].replace('  await runX();', '  runX().catch(() => process.exit(1));') });
    await guard('3.00 (h4) the same cycle where the command calls runX without a top-level await is clean (the module finishes evaluating first, so the import settles)', () => [
      wrapped.code === 0 && wrapped.offenders.length === 0, wrapped.raw]);
    const across = run('across', {
      'a.mjs': `import { runY } from './d.mjs';\n${MAIN} {\n  await runY();\n}\n`,
      'd.mjs': "async function inner() { const x = await import('./b.mjs'); return x; }\nexport async function runY() { return inner(); }\n",
      'b.mjs': "import './c.mjs';\n",
      'c.mjs': "import './a.mjs';\n",
    });
    await guard('3.00 (h5) a command that awaits a function imported from another module is followed into it: its import of b, which reaches the command, is reported (fails before this fix: only functions of the command\'s own file were read)', () => [
      across.code === 1 && across.offenders.length === 1 && across.offenders[0].via?.join() === 'runY,inner', across.raw]);
  } finally {
    try { fs.rmSync(T, { recursive: true, force: true, maxRetries: 8, retryDelay: 500 }); } catch { /* the sweep */ }
  }
}
