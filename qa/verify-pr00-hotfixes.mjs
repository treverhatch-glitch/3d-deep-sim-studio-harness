/**
 * qa/verify-pr00-hotfixes.mjs — fail-before / pass-after regressions for PR-00
 * (HF-01..HF-10, HF-12..HF-15, completed HF-04 callers, dead-code removal, and stripCs interpolation).
 * Pure unit checks run directly; process-global modules run in isolated temp fixtures via spawnSync.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);
const mk = (p) => { fs.mkdirSync(p, { recursive: true }); return p; };
const wf = (p, text) => { mk(path.dirname(p)); fs.writeFileSync(p, text); };
const url = (dir, rel) => pathToFileURL(path.join(dir, rel)).href;

function cloneCode(dir, dest) {
  for (const rel of ['harness', 'scripts', 'qa', 'package.json']) {
    fs.cpSync(path.join(dir, rel), path.join(dest, rel), { recursive: true });
  }
  return dest;
}

function runProbe(cwd, code, extraEnv = {}) {
  const f = path.join(cwd, `.probe-pr00-${process.pid}-${Math.random().toString(16).slice(2)}.mjs`);
  fs.writeFileSync(f, code);
  try {
    const r = spawnSync(process.execPath, [f], {
      cwd, encoding: 'utf8', windowsHide: true, timeout: 60000,
      env: {
        ...process.env, STUDIO_MAIN_ROOT: cwd, AGENT_EVENTS_FILE: path.join(cwd, '.studio', 'events.jsonl'),
        STUDIO_MACHINE_SCAN: 'off', STUDIO_HOOKS_CHECK: 'off', ...extraEnv,
      },
    });
    const line = String(r.stdout || '').trim().split('\n').filter((l) => l.startsWith('{')).pop();
    return line ? JSON.parse(line) : { _err: `${r.status}: ${r.stderr || r.stdout}`.slice(-800) };
  } finally { fs.rmSync(f, { force: true }); }
}

function initGit(cwd) {
  const env = {
    ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
  const g = (...a) => spawnSync('git', a, { cwd, env, encoding: 'utf8', windowsHide: true });
  g('init', '-q', '-b', 'main'); g('add', '-A'); g('commit', '-qm', 'init', '--no-verify');
  return g;
}

export async function verify({ dir, report, tmpRoot }) {
  const imp = (rel) => import(url(dir, rel));
  const T = mk(path.join(tmpRoot, `pr00-${process.pid}`));
  const ok = (name, cond, detail) => report(name, Boolean(cond), cond ? '' : String(detail).slice(0, 1200));

  await testDiskAndRestart({ dir, imp, T, ok });
  await testRolesAndSchedule({ dir, imp, T, ok });
  await testRamSlotAndPostLand({ dir, imp, T, ok });
  await testReviewHooksConfigDeadAndStrip({ dir, imp, T, ok });
}

async function testDiskAndRestart({ dir, imp, T, ok }) {
  // HF-01: janitorPass runs routine cleanup before pressure cleanup
  const jp = await imp('harness/janitor-pressure.mjs');
  const r1 = mk(path.join(T, 'hf01'));
  const oldTmp = path.join(r1, '.studio', 'tmp', 'stale.tmp');
  const oldBuild = path.join(r1, '.studio', 'builds', 'b0');
  wf(oldTmp, 'x'.repeat(2048));
  const oldAt = new Date(Date.now() - 48 * 3600000);
  fs.utimesSync(oldTmp, oldAt, oldAt);
  for (const [i, n] of ['b0', 'b1', 'b2'].entries()) {
    wf(path.join(r1, '.studio', 'builds', n, 'build.json'), J({ at: new Date(1e12 + i * 1000).toISOString() }));
  }
  await jp.janitorPass({
    root: r1, now: Date.now(), deps: {
      freeGb: () => 5, lanes: () => [], worktrees: () => [],
      inUse: () => false, emit: () => {}, measure: () => null,
    },
  });
  ok('PR00-HF01: janitorPass under pressure clears both routine tmp and old builds',
    !fs.existsSync(oldTmp) && !fs.existsSync(oldBuild), J({ tmp: fs.existsSync(oldTmp), build: fs.existsSync(oldBuild) }));

  // HF-03: carryGreens preserves original rec.at + new-game writes roles.shadow: false
  const tr = await imp('harness/train-restart.mjs');
  const er = await imp('harness/engine-rules.mjs');
  const r3 = mk(path.join(T, 'hf03'));
  const oldIso = '2026-12-01T00:00:00.000Z';
  const kNew = 'shard:reads:part:aa|own:11|shared:da|cc|in:22|loose:02';
  wf(er.rulesFile(r3, 'unity'), J({ parts: {} }));
  tr.carryGreens(r3, 'unity', {
    parent: 'P1', now: Date.parse('2026-12-19T12:00:00Z'),
    carry: [{ id: 'F~A', key: kNew, rec: { status: 'pass', filter: 'F~A', at: oldIso, train: 'P1' } }],
  });
  const got = JSON.parse(fs.readFileSync(er.rulesFile(r3, 'unity'), 'utf8')).parts[kNew];
  const { newGameConfig } = await imp('scripts/new-game-config.mjs');
  const made = newGameConfig({ root: dir, name: 'hf03-game', registry: { error: null, defaults: {} } });
  ok('PR00-HF03: carryGreens preserves original at and new-game disables roles.shadow',
    got?.at === oldIso && made.config?.roles?.shadow === false, J({ at: got?.at, roles: made.config?.roles }));
}

async function testRolesAndSchedule({ dir, imp, T, ok }) {
  // HF-02: kickoffParts appends verify timing instead of overwriting roleCardLine
  const r2 = cloneCode(dir, mk(path.join(T, 'hf02')));
  wf(path.join(r2, 'studio', 'game.json'), J({ roles: { compact: true, shadow: false } }));
  wf(path.join(r2, 'studio', 'roles', 'builder.md'), '# Builder\n');
  wf(path.join(r2, 'studio', 'roles', 'packs', 'art.md'), '# Art\n');
  wf(path.join(r2, '.studio', 'gates-last-full.json'), J({ rows: [{ ms: 60000 }] }));
  const p2 = runProbe(r2, `import { kickoffParts } from ${J(url(r2, 'harness/kickoff.mjs'))};
    console.log(JSON.stringify(kickoffParts({ role: 'art', agent: 'a1', model: 'm1', task: 'T-1' })));`);
  ok('PR00-HF02: kickoffParts preserves roleCardLine alongside verify duration',
    /Your role card:/.test(String(p2.volatile)) && /npm run verify/.test(String(p2.volatile)), J(p2));

  // HF-04 unit: roleCardLine forwards task type to PACK_RULES
  const ra = await imp('harness/role-assembly.mjs');
  const r4 = mk(path.join(T, 'hf04-unit'));
  wf(path.join(r4, 'studio', 'game.json'), J({ roles: { compact: true, shadow: false } }));
  wf(path.join(r4, 'studio', 'roles', 'builder.md'), '# Builder\n');
  wf(path.join(r4, 'studio', 'roles', 'packs', 'balancing.md'), '# Balance\n');
  const line = ra.roleCardLine({ root: r4, role: 'builder', task: 'T-9', type: 'balance' });
  ok('PR00-HF04-unit: roleCardLine loads balancing pack for task type balance',
    line.includes('studio/roles/packs/balancing.md'), line);

  // HF-04 callers: kickoffParts and promptCharsOf resolve board task type automatically
  const r4c = cloneCode(dir, mk(path.join(T, 'hf04-callers')));
  wf(path.join(r4c, 'studio', 'game.json'), J({ roles: { compact: true, shadow: false } }));
  wf(path.join(r4c, 'studio', 'roles', 'builder.md'), '# Builder\n');
  wf(path.join(r4c, 'studio', 'roles', 'packs', 'balancing.md'), '# Balance\n');
  wf(path.join(r4c, 'studio', 'NEXT.md'),
    '# Queue\n\n## BACKLOG\n- [ ] **T-9** [P1] (`builder`) — Balance: tune dock turnaround\n');
  const p4k = runProbe(r4c, `import { kickoffParts } from ${J(url(r4c, 'harness/kickoff.mjs'))};
    const hit = kickoffParts({ role: 'builder', agent: 'b1', model: 'm1', task: 'T-9' });
    const miss = kickoffParts({ role: 'builder', agent: 'b1', model: 'm1', task: 'T-404' });
    console.log(JSON.stringify({ hitVol: hit.volatile, missVol: miss.volatile }));`);
  ok('PR00-HF04-kickoff: kickoffParts resolves board task type and loads balancing pack',
    String(p4k.hitVol).includes('studio/roles/packs/balancing.md')
      && !String(p4k.missVol).includes('studio/roles/packs/balancing.md'), J(p4k));

  const p4a = runProbe(r4c, `import fs from 'node:fs';
    import path from 'node:path';
    import { promptCharsOf } from ${J(url(r4c, 'harness/agent-start-extra.mjs'))};
    promptCharsOf({ stable: 's', volatile: 'v', task: 'T-9', role: 'builder', agent: 'b1' });
    promptCharsOf({ stable: 's', volatile: 'v', task: 'T-404', role: 'builder', agent: 'b1' });
    const f = path.join(process.cwd(), '.studio', 'stats', 'spool-prompt_arms.jsonl');
    const rows = fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\\n').map((l) => JSON.parse(l)) : [];
    console.log(JSON.stringify({ rows }));`);
  const rowHit = (p4a.rows || []).find((r) => r.task === 'T-9');
  const rowMiss = (p4a.rows || []).find((r) => r.task === 'T-404');
  ok('PR00-HF04-agent-start: promptCharsOf resolves board task type and spools balancing pack',
    String(rowHit?.packs || '').split(',').includes('balancing') && !rowMiss?.packs, J(p4a));

  // HF-05: preemptGate loads board priorities when only deps.queue is supplied
  const r5 = cloneCode(dir, mk(path.join(T, 'hf05')));
  wf(path.join(r5, 'studio', 'NEXT.md'), '# Queue\n\n## BACKLOG\n- [ ] **T-1** [P0] (`builder`) — Urgent\n');
  const p5 = runProbe(r5, `import { preemptGate } from ${J(url(r5, 'harness/post-land-schedule.mjs'))};
    const r = await preemptGate({ root: process.cwd(), engine: 'unity', cfg: { twoPhase: { maxUnverified: 2 } },
      tp: { maxUnverified: 2 }, st: { entries: [{ train: 't0' }] }, due: { due: true }, tip: 'a'.repeat(40),
      deps: { queue: [{ task: 'T-1' }], signal: () => {} } });
    console.log(JSON.stringify({ preempt: r.preempt, action: r.decision?.action }));`);
  ok('PR00-HF05: preemptGate resolves P0 priority via liveLookups when only deps.queue is passed',
    p5.preempt === true && p5.action === 'preempt', J(p5));
}

async function testRamSlotAndPostLand({ dir, imp, T, ok }) {
  // HF-06: RAM_STAGES includes post-land & playthrough; landStageNow falls back to JOB_KINDS
  const tram = await imp('harness/train-ram.mjs');
  const sr = await imp('harness/stage-reserve.mjs');
  const hb = await imp('harness/heavy-budget.mjs');
  const r6 = mk(path.join(T, 'hf06'));
  wf(path.join(r6, '.studio', 'locks', 'unity-train.lock'),
    J({ pid: process.pid, engine: 'unity', stage: 'post-land', at: Date.now() }));
  const stage = sr.landStageNow(r6, { alive: () => true });
  ok('PR00-HF06: post-land & playthrough hold RAM and landStageNow falls back to JOB_KINDS',
    tram.trainRam({ pid: process.pid, stage: 'post-land', at: Date.now() }, { alive: () => true }).holds
      && tram.trainRam({ pid: process.pid, stage: 'playthrough', at: Date.now() }, { alive: () => true }).holds
      && stage?.reserveGb === hb.JOB_KINDS.unity.ramGb, J(stage));

  // HF-07: slot2 keeps suspended state when resume fails and ends slot when suspend fails
  const s2 = await imp('harness/slot2.mjs');
  const r7 = mk(path.join(T, 'hf07'));
  const failCmd = [process.execPath, '-e', 'process.exit(1)'];
  const cfg7 = {
    slot2: true, commitFloorGb: 10, resumeMarginGb: 2, hysteresisMin: 0, suspendMaxMin: 20,
    suspendCmd: failCmd, resumeCmd: failCmd,
  };
  wf(path.join(r7, '.studio', 'engine', 'unity-slot2.json'),
    J({ pid: process.pid, started: true, suspended: { at: Date.now(), how: 'command' }, admit: { since: 1 } }));
  const res7 = await s2.slot2Tick({
    root: r7, engine: 'unity', cfg: cfg7, now: Date.now(),
    deps: { platform: 'win32', alive: () => true, headroom: { commitHeadroomGb: 30 }, log: () => {} },
  });
  const stillSusp = Boolean(s2.slot2State(r7, 'unity')?.suspended);
  let ended = false;
  wf(path.join(r7, '.studio', 'engine', 'unity-slot2.json'), J({ pid: process.pid, started: true }));
  const sus7 = await s2.slot2Tick({
    root: r7, engine: 'unity', cfg: cfg7, now: Date.now(),
    deps: {
      platform: 'win32', alive: () => true, headroom: { commitHeadroomGb: 2 },
      end: () => { ended = true; }, log: () => {},
    },
  });
  ok('PR00-HF07: slot2 fails closed on failing Windows suspend/resume commands',
    res7.action === 'resume_failed' && stillSusp && sus7.action === 'ended' && ended, J({ res7, stillSusp, sus7 }));

  // HF-08: bisect build red without test failures does not shrink Play test interval
  const bu = await imp('harness/bisect-units.mjs');
  const iv = bu.intervals({
    n: 3, results: [
      { k: 3, status: 'red', failures: ['PlayA'], redStages: ['play'] },
      { k: 1, status: 'red', failures: [], redStages: ['build'] },
    ],
  });
  ok('PR00-HF08: build red with empty failures is ignored for Play test bisect interval',
    iv.length === 1 && iv[0].hi === 3, J(iv));

  // HF-09: nextSize never widens size 1 on failure or infra
  const lad = await imp('harness/post-land-ladder.mjs');
  ok('PR00-HF09: nextSize keeps size 1 on red_unpinned and infra',
    lad.nextSize(1, 'red_unpinned', { step: 2, min: 2 }).next === 1
      && lad.nextSize(1, 'infra', { step: 2, min: 2 }).next === 1
      && lad.nextSize(3, 'red_unpinned', { step: 2, min: 2 }).next === 2,
    J([lad.nextSize(1, 'red_unpinned'), lad.nextSize(1, 'infra')]));

  // HF-10: twoPhaseTick stops with go:false on cancelled runPost
  const tp = await imp('harness/two-phase-post.mjs');
  const ts = await imp('harness/two-phase-state.mjs');
  const r10 = mk(path.join(T, 'hf10'));
  const repo10 = mk(path.join(T, 'hf10-repo'));
  wf(path.join(repo10, 'a.txt'), 'a\n');
  const g10 = initGit(repo10);
  const sha = g10('rev-parse', 'HEAD').stdout.trim();
  ts.saveState(r10, 'unity', { entries: [{ train: 't1', from: sha, to: sha, deferred: ['build'], lanes: [{ task: 'T-1' }] }] });
  const out10 = await tp.twoPhaseTick({
    root: r10, engine: 'unity', repo: repo10, target: 'main', id: 'c1', queued: 0,
    cfg: { twoPhase: { on: true, maxUnverified: 4, ladder: false, buildOnRed: false } },
    deps: {
      land: async () => ({ status: 'cancelled', why: 'user cancel' }),
      schedule: { queue: [], priorityOf: () => 9, isHeld: () => false },
    },
  });
  ok('PR00-HF10: twoPhaseTick returns go:false & cancelled:true when post-land is cancelled',
    out10.go === false && out10.cancelled === true, J(out10));
}

async function testReviewHooksConfigDeadAndStrip({ dir, imp, T, ok }) {
  // HF-12: done-check rejects pre-since and implementer-family-spoofed reviews
  const r12 = cloneCode(dir, mk(path.join(T, 'hf12')));
  wf(path.join(r12, 'studio', 'reviews', 'r1.md'),
    'T-77\nVerdict: approved\nimplementer-family: openai\nmodel-family: anthropic\n');
  wf(path.join(r12, 'studio', 'reviews', 'r2-old.md'),
    'T-78\nVerdict: approved\nimplementer-family: anthropic\nmodel-family: openai\n');
  const oldRev = new Date(Date.now() - 3600000);
  fs.utimesSync(path.join(r12, 'studio', 'reviews', 'r2-old.md'), oldRev, oldRev);
  wf(path.join(r12, '.studio', 'events.jsonl'),
    `${J({ type: 'task.start', task: 'T-77', model: 'claude-sonnet-4', ts: new Date().toISOString() })}\n`);
  const p12 = runProbe(r12, `import { checkDone } from ${J(url(r12, 'harness/done-check.mjs'))};
    const since = Date.now() - 60000;
    const row = (t) => checkDone(t, since).checks.find((c) => /another model family/i.test(c.label));
    console.log(JSON.stringify({ spoof: row({ id: 'T-77', role: 'builder', title: 'System: T-77' })?.ok ?? null,
      stale: row({ id: 'T-78', role: 'builder', title: 'System: T-78' })?.ok ?? null }));`);
  ok('PR00-HF12: checkDone rejects spoofed implementer-family and pre-since reviews',
    p12.spoof === false && p12.stale === false, J(p12));

  // HF-13: stop-gate.mjs does not trim leading space on unstaged studio/ edit
  const r13 = mk(path.join(T, 'hf13'));
  wf(path.join(r13, 'studio', 'NEXT.md'), '# A\n');
  wf(path.join(r13, 'scripts', 'run-gates.mjs'),
    'import fs from "node:fs"; fs.writeFileSync("gate-ran.flag", "1"); process.exit(1);\n');
  initGit(r13);
  wf(path.join(r13, 'studio', 'NEXT.md'), '# B\n');
  spawnSync(process.execPath, [path.join(dir, '.claude', 'hooks', 'stop-gate.mjs')], {
    cwd: r13, input: '{}', encoding: 'utf8', windowsHide: true,
    env: { ...process.env, CLAUDE_PROJECT_DIR: r13, STUDIO_LOCK_OWNER: 'b1' },
  });
  ok('PR00-HF13: stop-gate skips gates when only studio/NEXT.md has an unstaged edit',
    !fs.existsSync(path.join(r13, 'gate-ran.flag')), 'gate-ran.flag created');

  // HF-14: task alone T-123 --by alice off sets alone=false
  const r14 = cloneCode(dir, mk(path.join(T, 'hf14')));
  wf(path.join(r14, '.studio', 'engine', 'tasks.json'), J({ 'T-123': { engine: 'unity', track: 'engine:unity', alone: true } }));
  wf(path.join(r14, 'studio', 'NEXT.md'), '# Q\n\n## BACKLOG\n- [ ] **T-123** [P1] (`builder`) — Test\n');
  spawnSync(process.execPath, [path.join(r14, 'harness', 'task.mjs'), 'alone', 'T-123', '--by', 'alice', 'off'], {
    cwd: r14, encoding: 'utf8', windowsHide: true,
    env: { ...process.env, STUDIO_MAIN_ROOT: r14, AGENT_EVENTS_FILE: path.join(r14, '.studio', 'events.jsonl') },
  });
  const et14 = JSON.parse(fs.readFileSync(path.join(r14, '.studio', 'engine', 'tasks.json'), 'utf8'));
  ok('PR00-HF14: task alone parses off after --by flag', et14['T-123']?.alone === false, J(et14));

  // HF-15: game-config-check accepts active keys & status-truth uses word boundary
  const gc = await imp('harness/game-config-check.mjs');
  const st = await imp('harness/status-truth.mjs');
  const r15 = gc.checkGameConfig({ config: { strict: true }, visual: {}, world: {}, dispatch: {}, jobs: {}, statsTick: {} });
  const l15 = st.withAllBuilders({ running: 1, text: '11 of 12; 1 of 6' }, 3);
  ok('PR00-HF15: strict config accepts active keys and withAllBuilders preserves 11 of 12',
    r15.errors.length === 0 && l15.text === '11 of 12; 3 of 6', J({ errors: r15.errors, text: l15.text }));

  // DEADCODE: qa/visual-check.mjs removed, restartReuseOf removed, qa/README.md repointed
  const rr = await imp('harness/restart-reuse.mjs');
  const trSrc = fs.readFileSync(path.join(dir, 'harness', 'train-restart.mjs'), 'utf8');
  const readme = fs.readFileSync(path.join(dir, 'qa', 'README.md'), 'utf8');
  ok('PR00-DEADCODE: qa/visual-check.mjs deleted, restartReuseOf removed, qa/README.md updated',
    !fs.existsSync(path.join(dir, 'qa', 'visual-check.mjs'))
      && !('restartReuseOf' in rr)
      && !/\brestartReuseOf\b/.test(trSrc)
      && !readme.includes('qa/visual-check.mjs'),
    J({ visExists: fs.existsSync(path.join(dir, 'qa', 'visual-check.mjs')), hasExport: 'restartReuseOf' in rr }));

  // STRIPCS: interpolation holes preserved, escaped braces & plain/verbatim literals blanked, line numbers intact
  const un = await imp('harness/unity.mjs');
  const s1 = un.stripCs('var a = $"t={DateTime.Now}";');
  const s2 = un.stripCs('var b = $"x={f($"{Guid.NewGuid()}")}";');
  const s3 = un.stripCs('var c = $"{{DateTime.Now}}";');
  const s4 = un.stripCs('var d = $"{{{DateTime.Now}}}";');
  const s5 = un.stripCs('var e = @"line1\nDateTime.Now\nline3";');
  const s6 = un.stripCs('var f = $@"line1\n{DateTime.Now}\nline3";');
  const s7 = un.stripCs('var g = @$"\n{Guid.NewGuid()}";');
  const s8 = un.stripCs('var h = $"""\n{DateTime.Now}\n""";');
  const s9 = un.stripCs('var k = $$"""\n{DateTime.Now}\n{{Guid.NewGuid()}}\n""";');
  const rStrip = mk(path.join(T, 'stripcs-proj'));
  wf(path.join(rStrip, 'Assets', 'Sim', 'Sim.asmdef'), J({ name: 'Sim', noEngineReferences: true, references: [] }));
  wf(path.join(rStrip, 'Assets', 'Sim', 'Clock.cs'), 'class C {\n  string F() {\n    // ok\n    return $"t={DateTime.Now}";\n  }\n}\n');
  const pur = un.simPurity(rStrip);
  const stripOk = /\bDateTime\.Now\b/.test(s1)
    && /\bGuid\.NewGuid\(\)/.test(s2)
    && !/\bDateTime\.Now\b/.test(s3)
    && /\bDateTime\.Now\b/.test(s4)
    && !/\bDateTime\.Now\b/.test(s5) && s5.split('\n').length === 3
    && /\bDateTime\.Now\b/.test(s6.split('\n')[1] || '')
    && /\bGuid\.NewGuid\(\)/.test(s7.split('\n')[1] || '')
    && /\bDateTime\.Now\b/.test(s8.split('\n')[1] || '')
    && !/\bDateTime\.Now\b/.test(s9.split('\n')[1] || '') && /\bGuid\.NewGuid\(\)/.test(s9.split('\n')[2] || '')
    && !pur.ok && pur.problems.some((p) => /:4 uses the wall clock/.test(p));
  ok('PR00-STRIPCS: stripCs keeps interpolation holes, handles escapes/raw/verbatim, preserves line numbers',
    stripOk, J({ s1, s2, s3, s4, s5, s6, s7, s8, s9, pur }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr00-'));
  let bad = 0;
  let total = 0;
  const report = (label, pass, detail = '') => {
    total += 1;
    console.log(`[pr00] ${pass ? 'PASS' : 'FAIL'} ${label}${pass ? '' : ` :: ${detail}`}`);
    if (!pass) bad += 1;
  };
  verify({ dir, report, tmpRoot })
    .catch((e) => { bad += 1; console.error(`[pr00] ERROR ${e.stack || e}`); })
    .finally(() => {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      console.log(`[pr00] SUMMARY ${total - bad}/${total} PASS, ${bad}/${total} FAIL`);
      process.exit(bad ? 1 : 0);
    });
}
