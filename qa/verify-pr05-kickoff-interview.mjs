#!/usr/bin/env node
/**
 * qa/verify-pr05-kickoff-interview.mjs — Wave 4 PR-05 (NGS-1 kickoff interview v2 & project lock) regression suite.
 * INV-1.1 no build task starts while bible v2 has open checklist items or lacks signed techProfile;
 * INV-1.2 systemMap entries validate and surface in vision-card.mjs.
 * Run: node qa/verify-pr05-kickoff-interview.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr05-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

const baseDeps = {
  autostartOn: () => true, readWinddown: () => null, budgetStatus: () => [],
  exhaustedUntil: () => null, spendBreaker: () => ({ action: 'normal', deny: false }),
  queuedRefusal: () => null, launchGuard: () => ({ ok: true }), diskGuard: () => ({ ok: true }),
};

function makeCompleteV2({ signed = true, pipeline = 'URP', openKey = null } = {}) {
  const keys = ['direction', 'audience', 'success', 'visual', 'feel', 'coreLoop', 'playtime', 'progression', 'systemMap', 'constraints'];
  const checklist = Object.fromEntries(keys.map((k) => [
    k,
    k === openKey ? { status: 'open' }
      : k === 'constraints' ? { status: 'deferred', reason: 'budget finalized after prototype' }
        : { status: 'answered', summary: `Covered ${k}` },
  ]));
  return {
    version: 2,
    answers: {
      title: 'Skyline Foundry', fantasy: 'Run an orbital shipyard', verb: 'route and build',
      playLength: 'short', win: 'launch 3 ships', slice: '1 dock + 1 ship', never: 'Never add pay-to-win.',
      feelGreat: 'Snappy crane placement.',
    },
    pillars: [
      { name: 'Logistics', rulesOut: 'instant teleporting cargo' },
      { name: 'Clarity', rulesOut: 'hidden math' },
      { name: 'Tension', rulesOut: 'zero-risk idling' },
    ],
    phases: { 1: { player: 'Manual docking' }, 2: { player: 'Automate cranes' }, 3: { player: 'Orbital fleet' } },
    checklist,
    systemMap: [
      { id: 'Core', name: 'Game.Core', scope: 'M1', deps: [] },
      { id: 'Economy', name: 'Game.Economy', scope: 'M1', deps: ['Game.Core'] },
    ],
    techProfile: {
      engine: 'unity', unityVersion: '6000.6.7f1', renderPipeline: pipeline,
      targetPlatform: 'Windows Desktop', targetFps: 60, minSpecGpu: 'RTX 2060', colorSpace: 'Linear',
    },
    ...(signed ? { signed: { by: 'Hatch', at: '2026-12-20T10:00:00Z' }, signedBy: 'Hatch', signedAt: '2026-12-20T10:00:00Z' } : {}),
  };
}

await check('PR05-01 unsigned or incomplete bible v2 blocks startGate with bible_unsigned_or_incomplete', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { validateBibleV2 } = await imp('harness/kickoff-interview.mjs');
  const unsigned = makeCompleteV2({ signed: false });
  const withOpen = makeCompleteV2({ signed: true, openKey: 'coreLoop' });
  const bothPipelines = makeCompleteV2({ signed: true, pipeline: 'URP+HDRP' });
  const badDefer = makeCompleteV2({ signed: true });
  badDefer.checklist.constraints = { status: 'deferred', reason: '' };

  const gUnsigned = startGate({ role: 'builder', tool: 'claude', env: { STUDIO_MACHINE_SCAN: 'off' }, deps: { ...baseDeps, bible: unsigned } });
  const gOpen = startGate({ role: 'builder', tool: 'claude', env: { STUDIO_MACHINE_SCAN: 'off' }, deps: { ...baseDeps, bible: withOpen } });
  const gPreprod = startGate({
    role: 'builder', tool: 'claude', task: { id: 'T-1', tags: ['preproduction'] },
    env: { STUDIO_MACHINE_SCAN: 'off' }, deps: { ...baseDeps, bible: unsigned },
  });
  const vPipe = validateBibleV2(bothPipelines, { requireSigned: true });
  const vDefer = validateBibleV2(badDefer, { requireSigned: true });
  return {
    ok: gUnsigned.allow === false && gUnsigned.exitCode === 1 && gUnsigned.reasons.some((r) => /bible_unsigned_or_incomplete/.test(r))
      && gOpen.allow === false && gOpen.reasons.some((r) => /coreLoop/.test(r))
      && gPreprod.allow === true
      && vPipe.ok === false && vDefer.ok === false,
    detail: JSON.stringify({ gUnsigned, gOpen, gPreprod, vPipe: vPipe.missing, vDefer: vDefer.missing }),
  };
});

await check('PR05-02 interview round missing trade-off alternatives on major decisions is rejected; valid round logs', async () => {
  const { recordInterviewRound, readInterviewLog, nextInterviewPrompts } = await imp('harness/kickoff-interview.mjs');
  const root = path.join(TMP, 'interview');
  fs.mkdirSync(path.join(root, 'studio', 'bible'), { recursive: true });
  const bad = recordInterviewRound(root, {
    by: 'director',
    majorDecisions: [{ decision: 'Render Pipeline: URP', alternatives: [] }],
  });
  const badEmpty = recordInterviewRound(root, {
    by: 'director',
    majorDecisions: [{ decision: 'Render Pipeline: URP', alternatives: [{ option: 'HDRP', tradeoff: '' }] }],
  });
  const good = recordInterviewRound(root, {
    by: 'director',
    openBefore: ['visual'],
    answers: { visual: 'Stylized industrial daylight' },
    majorDecisions: [{
      decision: 'Render Pipeline: URP',
      alternatives: [{ option: 'HDRP', tradeoff: 'Higher visual ceiling but 2x GPU min-spec and heavier shader compiles' }],
    }],
  });
  const log = readInterviewLog(root);
  const prompts = nextInterviewPrompts({ checklist: { direction: { status: 'answered', summary: 'x' } } });
  const cli = spawnSync(process.execPath, [path.join(REPO, 'harness', 'bible.mjs'), 'interview'], {
    cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 20000,
    env: { ...process.env, STUDIO_MAIN_ROOT: root },
  });
  return {
    ok: bad.ok === false && badEmpty.ok === false && good.ok === true
      && log.rounds.length === 1 && log.rounds[0].majorDecisions[0].alternatives[0].option === 'HDRP'
      && prompts.length === 9 && cli.status === 0 && /Kickoff Interview v2/.test(cli.stdout || ''),
    detail: JSON.stringify({ bad, badEmpty, good: good.ok, rounds: log.rounds.length, prompts: prompts.length, cliStatus: cli.status }),
  };
});

await check('PR05-03 signed v2 bible unlocks build tasks and populates vision-card with techProfile & system boundaries', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { visionCard } = await imp('harness/vision-card.mjs');
  const signed = makeCompleteV2({ signed: true, pipeline: 'URP' });
  const g = startGate({ role: 'builder', tool: 'claude', env: { STUDIO_MACHINE_SCAN: 'off' }, deps: { ...baseDeps, bible: signed } });
  const card = visionCard({
    task: { id: 'T-50', title: 'Add crane logistics queue', role: 'builder' },
    meta: { serves: 'pillar:Logistics', phase: 1 },
    type: 'change',
    bible: signed,
    root: TMP,
    env: {},
  });
  const joined = (card?.lines || []).join('\n');
  return {
    ok: g.allow === true && card !== null
      && /pipeline=URP/.test(joined) && /targetFps=60/.test(joined)
      && /System boundaries:.*Game\.Economy -> \[Game\.Core\]/.test(joined),
    detail: JSON.stringify({ g, joined }),
  };
});

await check('PR05-04 starter studio/templates/game.unity-starter.json carries 8/+2/20 ladder and passes strict config', async () => {
  const { checkGameConfig } = await imp('harness/game-config-check.mjs');
  const p = path.join(REPO, 'studio', 'templates', 'game.unity-starter.json');
  const cfg = JSON.parse(fs.readFileSync(p, 'utf8'));
  const r = checkGameConfig({ ...cfg, config: { strict: true } });
  const tp = cfg.engines?.unity?.twoPhase;
  return {
    ok: r.errors.length === 0 && tp?.preempt === true && tp?.maxPreempt === 1
      && tp?.ladder?.start === 8 && tp?.ladder?.step === 2 && tp?.ladder?.max === 20,
    detail: JSON.stringify({ errors: r.errors, tp }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-05 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
