#!/usr/bin/env node
/**
 * qa/verify-pr14-unity-speed.mjs — Wave 4 PR-14 (UT-1 Steps 0 & 3: baseline recorder, static-reset audit,
 * EnterPlayModeOptions 1/3 + rollback switch) regression suite.
 * Run: node qa/verify-pr14-unity-speed.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr14-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

await check('PR14-01 ut1-baseline.mjs schema validates complete baseline and rejects missing/invalid fields', async () => {
  const { validateBaseline, writeBaseline, readBaseline } = await imp('scripts/ut1-baseline.mjs');
  const root = path.join(TMP, 'base');
  const bad = validateBaseline({ peakRamGb: 12 });
  const badPct = validateBaseline({
    recordedAt: '2026-12-20T12:00:00Z', unityVersion: '6000.6.7f1',
    peakRamGb: 4.2, coldStartSec: 60, importSec: 45, testWallClockSec: 8.2, buildersBusyPct: 150,
    verdicts: { passed: 21, failed: 0 },
  });
  const written = writeBaseline(root, {
    unityVersion: '6000.6.7f1', peakRamGb: 4.2, coldStartSec: 60, importSec: 45,
    testWallClockSec: 8.2, buildersBusyPct: 65, landP90Gb: 11.5, verdicts: { passed: 21, failed: 0 },
  });
  const loaded = readBaseline(root);
  return {
    ok: bad.ok === false && badPct.ok === false && written.ok === true && loaded?.peakRamGb === 4.2
      && loaded?.verdicts?.passed === 21,
    detail: JSON.stringify({ bad, badPct, written: written.ok, loaded }),
  };
});

await check('PR14-02 static-reset audit passes on stacked engine/_unity (StudioBridge, GameDriver, StudioDevSpeed, ControlsTests)', async () => {
  const { auditStaticResets } = await imp('scripts/ut1-baseline.mjs');
  const r = auditStaticResets(path.join(REPO, 'engine', '_unity'));
  return {
    ok: r.ok === true && r.checked.length === 4 && r.problems.length === 0,
    detail: JSON.stringify(r),
  };
});

await check('PR14-03 EditorSettings.asset ships EnterPlayModeOptions 1/3 and rollback switch restores 0/0 cleanly', async () => {
  const { readEnterPlayModeOptions, applyEnterPlayModeOptions, enterPlayModeConfig } = await imp('scripts/ut1-baseline.mjs');
  const tplDir = path.join(REPO, 'engine', '_unity');
  const shipped = readEnterPlayModeOptions(tplDir);
  const copy = path.join(TMP, 'proj');
  fs.mkdirSync(path.join(copy, 'ProjectSettings'), { recursive: true });
  fs.copyFileSync(path.join(tplDir, 'ProjectSettings', 'EditorSettings.asset'), path.join(copy, 'ProjectSettings', 'EditorSettings.asset'));
  const rolled = applyEnterPlayModeOptions(copy, { fast: false });
  const afterRollback = readEnterPlayModeOptions(copy);
  const reEnabled = applyEnterPlayModeOptions(copy, { fast: true });
  const afterFast = readEnterPlayModeOptions(copy);
  const cfgRoot = path.join(TMP, 'cfg');
  fs.mkdirSync(path.join(cfgRoot, 'studio'), { recursive: true });
  const defCfg = enterPlayModeConfig(cfgRoot);
  fs.writeFileSync(path.join(cfgRoot, 'studio', 'game.json'), JSON.stringify({ engines: { unity: { trim: { enterPlayModeFast: false } } } }));
  const offCfg = enterPlayModeConfig(cfgRoot);
  return {
    ok: shipped.exists && shipped.fast === true && shipped.enabled === 1 && shipped.options === 3
      && rolled.ok && afterRollback.enabled === 0 && afterRollback.options === 0 && afterRollback.fast === false
      && reEnabled.ok && afterFast.fast === true
      && defCfg.fast === true && offCfg.fast === false,
    detail: JSON.stringify({ shipped, afterRollback, afterFast, defCfg, offCfg }),
  };
});

await check('PR14-04 DevSpeedTests includes repeat-apply static reset test and StudioTrimCheck reports EditorSettings', async () => {
  const devTests = fs.readFileSync(path.join(REPO, 'engine', '_unity', 'Assets', 'Tests', 'PlayMode', 'DevSpeedTests.cs'), 'utf8');
  const trimChk = path.join(REPO, 'engine', '_unity', 'Assets', 'Editor', 'StudioTrimCheck.cs');
  const trimSrc = fs.existsSync(trimChk) ? fs.readFileSync(trimChk, 'utf8') : '';
  return {
    ok: /ResetStaticsAllowsRepeatApply/.test(devTests) && /StudioDevSpeed\.ResetStatics/.test(devTests)
      && /ReportEnterPlayMode/.test(trimSrc) && /EditorSettings\.enterPlayModeOptions/.test(trimSrc),
    detail: JSON.stringify({ hasDevTest: /ResetStaticsAllowsRepeatApply/.test(devTests), hasTrimCheck: fs.existsSync(trimChk) }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-14 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
