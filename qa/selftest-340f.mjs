/**
 * qa/selftest-340f.mjs — 3.40 (f): two checks stop passing when nothing ran.
 *   f1-f5 the holdout gate with no cases says NOT RUN (exit 0, recorded as not run, one digest line); a case with no
 *         expectation fails; f6-f9 STUDIO_SILENT_GREEN fails by default, warn and off still select the old ways, and the
 *         two game-gates sites that judge in warn mode on purpose still treat a run of nothing as not green.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gEnvOf, gitEolLfOf, guardOf, out, writeIn } from './kit.mjs';

export async function selftest340F({ dir, run, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const gitIn = gitEolLfOf(gEnvOf(ident));
  const guard = guardOf(report);
  const base = {
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_MAIN_ROOT: '', STUDIO_PROTECT_BASE: '', STUDIO_PROTECT_ROOT: '',
    STUDIO_LOCK_OWNER: '', STUDIO_ROLE: '', STUDIO_AGENT: '', STUDIO_COMPACT_OUTPUT: '', STUDIO_VERIFY_DETACH: 'off', STUDIO_VERIFY_RUN: '', STUDIO_HEAVY_SLOTS: '0', STUDIO_GATE_CHANGED: '', STUDIO_GATE_PATHS: '',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_GAME: '', STUDIO_GATE_PRIORITY: '', STUDIO_HOLDOUT_DIR: '', STUDIO_GUARD_PATHS: '', STUDIO_SILENT_GREEN: '', STUDIO_GATE_FOCUS: '', NODE_OPTIONS: '', CI: '', ...ident,
  };
  const nm = path.join(dir, 'node_modules');
  let n = 0;
  const studio = (name, git = true) => {
    const S = path.join(tmpRoot, `340f-${name}-${process.pid}-${++n}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch {} }
    fs.rmSync(path.join(S, '.studio'), { recursive: true, force: true });
    fs.mkdirSync(path.join(S, '.studio'), { recursive: true });
    if (git) { gitIn(S, 'init', '-q', '-b', 'main'); gitIn(S, 'config', 'core.autocrlf', 'false'); gitIn(S, 'add', '-A'); gitIn(S, 'commit', '-qm', 'studio', '--no-verify'); }
    return { S, env: { ...base, AGENT_EVENTS_FILE: path.join(S, '.studio', 'events-340f.jsonl') } };
  };
  const holdDir = (name) => { const d = path.join(tmpRoot, `340f-hold-${name}-${process.pid}-${++n}`); fs.mkdirSync(d, { recursive: true }); return d; };
  const lastJson = (r) => { try { return JSON.parse(String(r.stdout).trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch { return { _raw: out(r).slice(-1500) }; } };
  const evsOf = (S) => { try { return fs.readFileSync(path.join(S, '.studio', 'events-340f.jsonl'), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const TRAIN = { STUDIO_GATE_PRIORITY: 'landing' };

  // ---- f1, f2: no cases is "not run" (exit 0), recorded as not run, never as a pass ----
  {
    const { S, env } = studio('h1');
    const missing = path.join(tmpRoot, `340f-nonexistent-${process.pid}`);
    const empty = holdDir('empty');
    const direct = (H) => run(S, 'node harness/holdout.mjs run', { ...env, ...TRAIN, STUDIO_HOLDOUT_DIR: H });
    const viaGates = (H) => run(S, 'node scripts/run-gates.mjs --no-detach --only holdout', { ...env, ...TRAIN, STUDIO_HOLDOUT_DIR: H });
    const rowOf = () => { const evs = evsOf(S).filter((e) => e.type === 'gates.run'); return evs[evs.length - 1]; };
    for (const [id, H, kind] of [['f1', missing, 'missing'], ['f2', empty, 'empty']]) {
      await guard(`3.40 (${id}) the holdout gate with a ${kind} folder prints NOT RUN, exits 0, and the run records it as not run, not passed (fails on 3.3.1: "PASS no held-out cases" and a pass row)`, async () => {
        const d = direct(H);
        const g = viaGates(H);
        const ev = rowOf();
        const o = out(g);
        const ok = d.status === 0 && new RegExp(`\\[holdout\\] NOT RUN: no held-out cases \\(.*: ${kind}\\)`).test(out(d)) && !/PASS no held-out/.test(out(d))
          && g.status === 0 && /NOT RUN holdout/.test(o) && !/\[gates\] PASS holdout/.test(o) && /holdout: not run/.test(o)
          && Array.isArray(ev?.meta?.notRun) && ev.meta.notRun.includes('holdout') && /^verify: 0\/1 passed/.test(ev.msg || '');
        return [ok, JSON.stringify({ direct: out(d), status: g.status, gates: o.slice(-900), ev: ev && { msg: ev.msg, notRun: ev.meta?.notRun } })];
      });
    }

    // ---- f3: one passing case is a PASS, as before ----
    await guard('3.40 (f3) a folder with one passing case still prints PASS and the gate row passes (unchanged)', async () => {
      const H = holdDir('one');
      fs.writeFileSync(path.join(H, 'ok.json'), JSON.stringify({ id: 'ok', command: 'node -e "process.exit(0)"', expect: { exit: 0 }, note: 'n' }));
      const d = direct(H);
      const g = viaGates(H);
      const ev = rowOf();
      const ok = d.status === 0 && /\[holdout\] PASS 1 held-out case/.test(out(d)) && g.status === 0 && /\[gates\] PASS holdout/.test(out(g)) && !/not run/i.test(out(g).split('[gates] in plain words')[0] || '') && !ev?.meta?.notRun;
      return [ok, JSON.stringify({ direct: out(d), gates: out(g).slice(-600), notRun: ev?.meta?.notRun })];
    });

    // ---- f4: a case with no expectation is a broken case ----
    await guard('3.40 (f4) a case whose expect is empty (or missing) fails and the line names it, whatever the exit code (fails on 3.3.1: it passes on any exit code)', async () => {
      const H = holdDir('noexp');
      fs.writeFileSync(path.join(H, 'blank.json'), JSON.stringify({ id: 'blank', command: 'node -e "process.exit(0)"', expect: {}, note: 'checks nothing' }));
      fs.writeFileSync(path.join(H, 'absent.json'), JSON.stringify({ id: 'absent', command: 'node -e "process.exit(7)"', note: 'no expect key' }));
      const d = direct(H);
      const o = out(d);
      return [d.status === 1 && /\[holdout\] FAIL blank: checks nothing/.test(o) && /\[holdout\] FAIL absent: no expect key/.test(o) && /2 of 2 held-out case/.test(o), o.slice(-600)];
    });
  }

  // ---- f5: the digest says it once while a required holdout gate has no cases ----
  await guard('3.40 (f5) the daily digest has one warning line while the required holdout gate has no cases, and none once a case exists; it does not count as something that needs you (fails on 3.3.1: no line)', async () => {
    const { S, env } = studio('digest', false);
    const probe = (H) => {
      const f = path.join(S, '.probe-340f.mjs');
      fs.writeFileSync(f, `import { buildDigest } from './harness/digest.mjs';\nconst d = await buildDigest({ root: process.cwd(), events: [] });\nconsole.log(JSON.stringify({ n: d.text.split('\\n').filter((x) => /holdout/.test(x)).length, need: d.need.filter((x) => /holdout/.test(x.line)).length }));\n`);
      const r = run(S, 'node .probe-340f.mjs', { ...env, STUDIO_HOLDOUT_DIR: H });
      fs.rmSync(f, { force: true });
      return lastJson(r);
    };
    const none = probe(path.join(tmpRoot, `340f-none-${process.pid}`));
    const H = holdDir('has');
    fs.writeFileSync(path.join(H, 'ok.json'), JSON.stringify({ id: 'ok', command: 'node -e "0"', expect: { exit: 0 }, note: '' }));
    const some = probe(H);
    return [none.n === 1 && none.need === 0 && some.n === 0, JSON.stringify({ none, some })];
  });

  // ---- f7-f9: the silent-green default ----
  {
    const { S, env } = studio('sg', false);
    writeIn(S, 'studio/game.json', JSON.stringify({ game: 'zz-sg' }));
    writeIn(S, 'web/zz-sg/index.html', '<!doctype html>\n');
    const qa = path.join(S, 'web/zz-sg/sim/qa.mjs');
    fs.mkdirSync(path.dirname(qa), { recursive: true });
    const gg = (body, extra = {}) => { fs.writeFileSync(qa, body); return run(S, 'node harness/game-gates.mjs', { ...env, ...extra }); };
    const NOTHING = "console.log('Nothing was run.'); process.exit(0);\n";
    const def = gg(NOTHING);
    const warn = gg(NOTHING, { STUDIO_SILENT_GREEN: 'warn' });
    const real = gg("console.log('[qa] PASS 6 scenarios'); process.exit(0);\n");
    await guard('3.40 (f7) a test command that ran no test fails the gate by default (fails on 3.3.1: it passed with a WARN)', async () => [def.status !== 0 && /a check that ran nothing is not a pass/.test(out(def)), out(def).slice(-700)]);
    await guard('3.40 (f8) STUDIO_SILENT_GREEN=warn still passes with the note, as before', async () => [warn.status === 0 && /WARN .*passed but ran no tests \(GUT: nothing was run\)/.test(out(warn)) && /STUDIO_SILENT_GREEN=fail makes this fail the gate/.test(out(warn)), out(warn).slice(-700)]);
    await guard('3.40 (f9) a command that ran tests is unchanged: it passes with no note, by default', async () => [real.status === 0 && !/ran no tests/.test(out(real)), out(real).slice(-500)]);

    // ---- f6: the two sites that judge in warn mode on purpose still treat "ran nothing" as not green ----
    await guard('3.40 (f6a) the timeout-only re-run (game-gates) still counts a file whose lone re-run ran nothing as red, with the default now fail (a silent green would count it green)', async () => {
      const f = path.join(S, '.probe-340f-a.mjs');
      fs.writeFileSync(f, `import { timeoutOnlyRerun } from './harness/game-gates.mjs';
const text = [' FAIL  src/soak.test.ts > soak > 30 days', 'Error: Test timed out in 5000ms.', ' Test Files  1 failed | 3 passed (4)', '      Tests  1 failed | 30 passed (31)'].join('\\n');
const g = { id: 'game:test', command: 'node x.mjs', focus: 'node x.mjs {files}' };
const say = [];
const quietRun = async () => ({ status: 0, stdout: 'Nothing was run.\\n', stderr: '' });
const r = await timeoutOnlyRerun({ g, r: { stdout: text, stderr: '' }, runOnce: quietRun, log: (m) => say.push(m), root: process.cwd(), env: { STUDIO_SILENT_GREEN: '' } });
console.log(JSON.stringify({ green: r?.green, red: r?.red, allGreen: r?.allGreen, say: say.slice(-3) }));
`);
      const j = lastJson(run(S, 'node .probe-340f-a.mjs', { ...env, STUDIO_TIMEOUT_RERUN: '' }));
      fs.rmSync(f, { force: true });
      return [Array.isArray(j.red) && j.red.length === 1 && j.green?.length === 0 && j.allGreen === false, JSON.stringify(j)];
    });
    await guard('3.40 (f6b) a focused re-check that passes having run nothing still runs the whole check instead (the forced warn keeps the note that says so)', async () => {
      const T = studio('focus', false);
      writeIn(T.S, 'game/zzf/studio.gates.json', JSON.stringify({ gates: [{ id: 'unit', command: 'node game/zzf/run.mjs', focus: 'node game/zzf/run.mjs {files}' }] }));
      writeIn(T.S, 'game/zzf/index.html', '<!doctype html>\n');
      writeIn(T.S, 'game/zzf/run.mjs', "if (process.argv.length > 2) { console.log('Nothing was run.'); process.exit(0); }\nconsole.log('[qa] PASS 3 tests'); process.exit(0);\n");
      writeIn(T.S, 'studio/game.json', JSON.stringify({ game: 'zzf' }));
      const r = run(T.S, 'node harness/game-gates.mjs', { ...T.env, STUDIO_GATE_FOCUS: JSON.stringify({ 'game:unit': ['tests/a.test.mjs'] }) });
      const o = out(r);
      return [/the focused run passed having run no test; running the whole check instead/.test(o), o.slice(-900)];
    });
  }
}
