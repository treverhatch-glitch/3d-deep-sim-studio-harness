/**
 * qa/selftest-272b.mjs — must-fail canaries for game checks, the two-round cap.
 * canaries  `npm run gates -- --canaries`: a check whose canary makes it fail is proven; one that stays green is
 *   silently green (event, digest line, a task in studio/HARNESS-TASKS.md); none is unproven; exit 1.
 * round cap  two full verifies red on the same sub-id + first FAIL line hand the task back; a third attempt in the
 *   session is refused; STUDIO_ROUND_CAP=0 or a new session don't cap.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileUrlIn as u, guardOf, out, readJsonFile as readJson, readJsonl as events } from './kit.mjs';

export async function selftest272B({ dir, run, report, tmpRoot }) {
  const ident = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = (cwd, args) => { const e = { ...process.env, ...ident }; for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete e[k]; return spawnSync('git', args, { windowsHide: true, cwd, encoding: 'utf8', env: e }); };
  const guard = guardOf(report);
  const nm = path.join(dir, 'node_modules');
  const base = {
    STUDIO_REFILL_WAKE: 'off', STUDIO_TASK_BUDGET: 'off', STUDIO_GATE_SLOTS: '0', STUDIO_WATCHDOG: 'off', STUDIO_VISUAL_GATE: 'off', STUDIO_MAIN_ROOT: '', STUDIO_PROTECT_BASE: '', STUDIO_PROTECT_ROOT: '',
    STUDIO_LOCK_OWNER: '', STUDIO_ROLE: '', STUDIO_AGENT: '', STUDIO_GAME: '', STUDIO_LANE_INFER: 'off', STUDIO_OVERLAP: '', STUDIO_COMPACT_OUTPUT: '', STUDIO_ROUND_CAP: '',
    STUDIO_HOOKS_CHECK: 'off', STUDIO_VERIFY_DETACH: 'off', STUDIO_WORKAROUND_DETECT: 'off', STUDIO_SLOW_TIER: '', CLAUDECODE: '', AI_AGENT: '', CODEX_SANDBOX: '', GEMINI_CLI: '', AGENT_EVENTS_MIRROR: '', ...ident,
  };
  let n = 0;
  const studio = (name) => {
    const S = path.join(tmpRoot, `272b-${name}-${process.pid}`);
    fs.cpSync(dir, S, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules)$/.test(src) });
    if (fs.existsSync(nm)) { try { fs.symlinkSync(fs.realpathSync(nm), path.join(S, 'node_modules'), 'junction'); } catch {} }
    for (const x of ['.studio/agents', '.studio/train', '.studio/locks', '.studio/ratchet', '.studio/gates']) fs.rmSync(path.join(S, x), { recursive: true, force: true });
    for (const x of ['.studio/workarounds.jsonl', '.studio/harness-tasks.json', '.studio/decisions.jsonl', 'studio/HARNESS-TASKS.md', 'studio/delegation.json']) fs.rmSync(path.join(S, x), { force: true });
    const ev = path.join(S, '.studio', 'events-272b.jsonl');
    fs.mkdirSync(path.dirname(ev), { recursive: true }); fs.writeFileSync(ev, '');
    g(S, ['init', '-q', '-b', 'main']); g(S, ['config', 'core.autocrlf', 'false']); g(S, ['config', 'core.hooksPath', '/dev/null']);
    g(S, ['add', '-A']); g(S, ['commit', '-qm', 'studio', '--no-verify']);
    return { S, ev, env: { ...base, AGENT_EVENTS_FILE: ev } };
  };
  const probe = (S, code, env) => {
    const f = path.join(S, `.probe-272b-${++n}.mjs`);
    fs.writeFileSync(f, code);
    const r = run(S, `node ${path.basename(f)}`, env);
    fs.rmSync(f, { force: true });
    let j = null;
    try { j = JSON.parse(String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop()); } catch {}
    return { ...(j || {}), _out: out(r).slice(-2500) };
  };
  const have = (S, p) => fs.existsSync(path.join(S, p));

  // ---- a studio game with canaries -----------------------------------------------------------
  const B = studio('b');
  const genv = { ...B.env, STUDIO_GAME: 'pond' };
  const P = (p) => path.join(B.S, 'game', 'pond', p);
  fs.mkdirSync(P('src'), { recursive: true }); fs.mkdirSync(P('tools/canary'), { recursive: true }); fs.mkdirSync(P('test'), { recursive: true }); fs.mkdirSync(P('canary'), { recursive: true });
  // A made-up lint: every `var ` is a hit; --dir <d> lints another folder; --crash exits 2 with no hit line.
  fs.writeFileSync(P('tools/lint.mjs'), `import fs from 'node:fs'; import path from 'node:path';
const a = process.argv.slice(2); if (a.includes('--crash') || process.env.POND_CRASH) { console.error('lint: config not found'); process.exit(2); }
const d = a.includes('--dir') ? a[a.indexOf('--dir') + 1] : 'game/pond/src'; let n = 0;
for (const f of fs.readdirSync(d)) fs.readFileSync(path.join(d, f), 'utf8').split('\\n').forEach((l, i) => { if (/\\bvar /.test(l)) { console.log(path.join(d, f).split(path.sep).join('/') + ':' + (i + 1) + ':1: no var allowed [no-var]'); n++; } });
process.exit(n ? 1 : 0);\n`);
  fs.writeFileSync(P('tools/smoke.mjs'), "console.log('smoke: ok');\n");
  fs.writeFileSync(P('tools/canary/bad.mjs'), 'var broken = 1;\n');
  fs.writeFileSync(P('src/fish.mjs'), 'var a = 1;\nvar b = 2;\nexport const c = a + b;\n');
  fs.writeFileSync(P('test/fish.test.mjs'), "import test from 'node:test'; import assert from 'node:assert'; test('fish', () => assert.equal(1, 1));\n");
  fs.writeFileSync(P('canary/bad.test.mjs'), "import test from 'node:test'; import assert from 'node:assert'; test('must fail', () => assert.equal(1, 2));\n");
  fs.writeFileSync(P('studio.gates.json'), JSON.stringify({ gates: [
    { id: 'lint', command: 'node game/pond/tools/lint.mjs', canary: 'node game/pond/tools/lint.mjs --dir game/pond/tools/canary' },
    { id: 'unit', command: 'node --test game/pond/test/fish.test.mjs', canary: 'game/pond/canary/bad.test.mjs' },
    { id: 'smoke', command: 'node game/pond/tools/smoke.mjs', canary: 'node game/pond/tools/smoke.mjs --broken' },
    { id: 'docs', command: 'node game/pond/tools/smoke.mjs' },
  ] }, null, 2));
  g(B.S, ['add', '-A']); g(B.S, ['commit', '-qm', 'pond', '--no-verify']);
  const canMod = have(B.S, 'harness/canaries.mjs');
  const can = canMod ? run(B.S, 'node scripts/run-gates.mjs --canaries', genv) : { status: null, stdout: 'harness/canaries.mjs is missing', stderr: '' };
  const ev = events(B.ev);
  const md = have(B.S, 'studio/HARNESS-TASKS.md') ? fs.readFileSync(path.join(B.S, 'studio', 'HARNESS-TASKS.md'), 'utf8') : '';
  const dg = canMod ? probe(B.S, `import { buildDigest } from ${u(B.S, 'harness/digest.mjs')}; const d = await buildDigest({}); console.log(JSON.stringify({ text: d.text }));`, genv) : {};
  await guard('272b canaries: `npm run gates -- --canaries` proves a check whose command canary makes it fail and one whose fixture canary does (node --test with the fixture appended), reports a check that stays green on its canary as SILENTLY GREEN (gate.silently_green event, one task in studio/HARNESS-TASKS.md, a digest line) and one with no canary as UNPROVEN; exit 1 (fails on 2.71.1: no --canaries)', () => [
    can.status === 1 && /PROVEN game:lint/.test(out(can)) && /PROVEN game:unit/.test(out(can)) && /SILENTLY GREEN game:smoke/.test(out(can)) && /UNPROVEN game:docs/.test(out(can))
      && ev.some((e) => e.type === 'gate.silently_green' && e.meta?.gate === 'game:smoke') && /game:smoke/.test(md) && /Canaries \(pond\): 2 proven, 1 silently green \(game:smoke/.test(dg.text || ''),
    `${out(can).slice(-1200)}\n${md.slice(0, 400)}\n${String(dg.text || dg._out || '').slice(-600)}`]);
  const slow = canMod ? probe(B.S, `import { runSlowTier } from ${u(B.S, 'harness/slow-tier.mjs')}; const r = await runSlowTier({ root: process.cwd(), log: () => {} }); console.log(JSON.stringify({ canaries: r.canaries }));`, genv) : {};
  await guard('272b canaries: the slow tier runs the canaries too (a game with canaries and no slow tier still gets them) and its result counts them (fails on 2.71.1)', () => [
    slow.canaries?.silent === 1 && slow.canaries?.proven === 2 && slow.canaries?.unproven === 1, JSON.stringify(slow).slice(0, 800)]);

  // ---- C: the two-round cap -----------------------------------------------------------------------------------------
  const C = studio('c');
  const cenv = { ...C.env, STUDIO_LOCK_OWNER: 'claude-r' };
  const start = (env = cenv, extra = '') => run(C.S, `node harness/task.mjs start T-003 --agent claude-r${extra}`, env);
  const red = (fail, env = cenv) => probe(C.S, `import { verifyRound } from ${u(C.S, 'harness/round-cap.mjs')}; const r = await verifyRound({ ok: false, failGate: 'game', failText: ${JSON.stringify(fail)}, log: (m) => console.error(m) }); console.log(JSON.stringify(r || {}));`, env);
  const green = (env = cenv) => probe(C.S, `import { verifyRound } from ${u(C.S, 'harness/round-cap.mjs')}; const r = await verifyRound({ ok: true }); console.log(JSON.stringify(r || {}));`, env);
  const F1 = '[game-gates] FAIL game:unit: exit 1: FAIL src/pay.test.ts > pays 3 coins (12 ms)\n FAIL src/pay.test.ts > pays 3 coins\n AssertionError: expected 3 to be 4';
  const F1b = '[game-gates] FAIL game:unit: exit 1: FAIL src/pay.test.ts > pays 3 coins (40 ms)\n FAIL src/pay.test.ts > pays 3 coins\n AssertionError: expected 3 to be 4';
  const F2 = '[game-gates] FAIL game:lint: exit 1: src/a.ts:3:1: no var [no-var]';
  const st = start();
  const r1 = red(F1);
  const r2 = red(F2);
  const r3 = red(F1);
  const g4 = green();
  const r5 = red(F1);
  const diffNoCap = !r1.capped && !r2.capped && !r3.capped && !r5.capped;
  const r6 = red(F1b);
  const board = fs.readFileSync(path.join(C.S, 'studio', 'NEXT.md'), 'utf8');
  const hand = (() => { try { return fs.readFileSync(path.join(C.S, 'studio', 'handoffs', 'T-003.md'), 'utf8'); } catch { return ''; } })();
  const capEv = events(C.ev).filter((e) => e.type === 'task.round_cap');
  await guard('272b round cap: red, other red, red, green, red don\'t cap; two full verifies red in a row on the same sub-id and first FAIL line (times differ) hand the task back with the harness\'s facts, the sub-id, both red signatures, the decisions and "restart from the spec" (one task.round_cap event) (fails on 2.71.1)', () => [
    st.status === 0 && diffNoCap && r6.capped === true && r6.handedBack === true && !/T-003/.test(board.split('## BACKLOG')[0]) && /T-003/.test((board.split('## BACKLOG')[1] || '').split('## DONE')[0])
      && /Round cap \(STUDIO_ROUND_CAP=2\)/.test(hand) && /Sub-id: game:unit/.test(hand) && /Red 2 \(verify/.test(hand) && /restart from the spec/.test(hand) && /Hand-back facts/.test(hand) && /Decisions on T-003/.test(hand) && capEv.length === 1,
    `${out(st).slice(-300)}\n${JSON.stringify({ r1, r2, r3, g4, r5, r6 }).slice(0, 900)}\n${hand.slice(-1200)}`]);
  const again = start();
  const forced = start(cenv, ' --force');
  const vr = run(C.S, 'node scripts/run-gates.mjs --only docs --no-detach', cenv);
  await guard('272b round cap: a third attempt in the same session is refused: task start of the task (round-cap) and, while the agent still holds it (a person\'s --force reassignment), npm run verify, before any gate runs (fails on 2.71.1)', () => [
    again.status !== 0 && /round cap/.test(out(again)) && forced.status === 0 && vr.status !== 0 && /refused \(STUDIO_ROUND_CAP\)/.test(out(vr)) && !/PASS docs/.test(out(vr)),
    `${out(again).slice(-500)}\n---\n${out(vr).slice(-500)}`]);
  fs.appendFileSync(C.ev, `${JSON.stringify({ id: `evt_272b_${Date.now()}`, ts: new Date(Date.now() + 1000).toISOString(), type: 'agent.session.start', agent: 'claude-r', status: 'running', msg: 'new session', meta: {} })}\n`);
  const vr2 = run(C.S, 'node scripts/run-gates.mjs --only docs --no-detach', cenv);
  const off1 = red(F1, { ...cenv, STUDIO_ROUND_CAP: '0' });
  const off2 = red(F1, { ...cenv, STUDIO_ROUND_CAP: '0' });
  await guard('272b round cap: a new session may verify the task again, and STUDIO_ROUND_CAP=0 never caps (fails on 2.71.1)', () => [
    vr2.status === 0 && /PASS docs/.test(out(vr2)) && off1.capped === false && off2.capped === false && !events(C.ev).filter((e) => e.type === 'task.round_cap').slice(1).length,
    `${out(vr2).slice(-400)}\n${JSON.stringify({ off1, off2 })}`]);
  const tr = probe(C.S, `import { trainRound } from ${u(C.S, 'harness/train.mjs')}; const lane = { task: 'T-004', agent: 'claude-s' }; const a = trainRound(lane, 'red in a full verify (game): FAIL src/x.test.ts > y (3 s)'); const b = trainRound(lane, 'red in a full verify (game): FAIL src/x.test.ts > y (9 s)'); console.log(JSON.stringify({ a: a?.capped, b: b?.capped, note: b?.note || '' }));`, C.env);
  await guard('272b round cap: a merge-train hand-back is a round too: the second train red on the same failure caps it and the hand-back gets the summary (fails on 2.71.1: no trainRound)', () => [
    tr.a === false && tr.b === true && /restart from the spec/.test(tr.note || ''), JSON.stringify(tr).slice(0, 1200)]);
}
