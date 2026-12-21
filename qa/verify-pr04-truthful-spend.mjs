#!/usr/bin/env node
/**
 * qa/verify-pr04-truthful-spend.mjs — Wave 4 PR-04 (NGS-11 truthful spend reader & advisory pacing) regression suite.
 * INV-11.1 unverified heuristic estimates never block/throttle builders;
 * INV-11.2 enforced mode degrades to advisory with an alert when verified_api is missing or stale (> 30 min).
 * Run: node qa/verify-pr04-truthful-spend.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-pr04-'));
const results = [];
const rec = (id, ok, detail = '') => results.push({ id, ok: Boolean(ok), detail: ok ? '' : String(detail).slice(0, 1400) });
async function check(id, fn) {
  try { const r = await fn(); rec(id, r?.ok, r?.detail); } catch (e) { rec(id, false, `THREW: ${e?.stack || e}`); }
}
const imp = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);

const baseDeps = {
  autostartOn: () => true, readWinddown: () => null, exhaustedUntil: () => null,
  spendBreaker: () => ({ action: 'normal', deny: false }), queuedRefusal: () => null,
  launchGuard: () => ({ ok: true }), diskGuard: () => ({ ok: true }),
};

await check('PR04-01 unverified heuristic at 85% (and 105%) in advisory mode allows builder launch with warning', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { resolvePacing, DEFAULT_PACING_MODE } = await imp('harness/pacing-mode.mjs');
  const now = Date.parse('2026-12-20T12:00:00Z');
  const p = resolvePacing({ source: 'heuristic', lastSyncedAt: new Date(now - 60000).toISOString(), now });
  const rows85 = [{ tool: 'claude', weekly: 1000, pct: 0.85, source: 'heuristic', lastSyncedAt: null, mode: 'advisory' }];
  const rows105 = [{ tool: 'claude', weekly: 1000, pct: 1.05, source: 'heuristic', lastSyncedAt: null, mode: 'advisory' }];
  const g85 = startGate({
    role: 'builder', tool: 'claude', now, env: { STUDIO_USAGE_WINDDOWN_PCT: '80', STUDIO_MACHINE_SCAN: 'off' },
    rows: rows85, deps: baseDeps,
  });
  const g105 = startGate({
    role: 'builder', tool: 'claude', now, env: { STUDIO_MACHINE_SCAN: 'off' },
    rows: rows105, deps: baseDeps,
  });
  return {
    ok: DEFAULT_PACING_MODE === 'advisory' && p.mode === 'advisory' && p.degraded === false
      && g85.allow === true && (g85.pacingWarnings?.length || 0) === 1
      && g105.allow === true && (g105.pacingWarnings?.length || 0) === 1,
    detail: JSON.stringify({ p, g85, g105 }),
  };
});

await check('PR04-02 enforced mode with stale (>30m) or unverified feed degrades to advisory with alert (never holds at 0/6)', async () => {
  const { resolvePacing } = await imp('harness/pacing-mode.mjs');
  const { startGate } = await imp('harness/start-gate.mjs');
  const { evalSpendBreaker } = await imp('harness/spend-breaker.mjs');
  const now = Date.parse('2026-12-20T12:00:00Z');
  const staleIso = new Date(now - 35 * 60000).toISOString();
  const freshIso = new Date(now - 5 * 60000).toISOString();
  const stale = resolvePacing({ configuredMode: 'enforced', source: 'verified_api', lastSyncedAt: staleIso, now });
  const unverified = resolvePacing({ configuredMode: 'enforced', source: 'heuristic', lastSyncedAt: freshIso, now });
  const valid = resolvePacing({ configuredMode: 'enforced', source: 'verified_api', lastSyncedAt: freshIso, now });

  const gateStale = startGate({
    role: 'builder', tool: 'claude', now, env: { STUDIO_MACHINE_SCAN: 'off' },
    rows: [{ tool: 'claude', weekly: 1000, pct: 1.05, source: 'verified_api', lastSyncedAt: staleIso, configuredMode: 'enforced' }],
    deps: baseDeps,
  });
  const gateValid = startGate({
    role: 'builder', tool: 'claude', now, env: { STUDIO_MACHINE_SCAN: 'off' },
    rows: [{ tool: 'claude', weekly: 1000, pct: 1.05, source: 'verified_api', lastSyncedAt: freshIso, configuredMode: 'enforced' }],
    deps: baseDeps,
  });
  const brStale = evalSpendBreaker({
    spend1hUsd: 50, cfg: { hourlyUsdCap: 20, pacingMode: 'enforced' },
    source: 'verified_api', lastSyncedAt: staleIso, now,
  });
  const brValid = evalSpendBreaker({
    spend1hUsd: 50, cfg: { hourlyUsdCap: 20, pacingMode: 'enforced' },
    source: 'verified_api', lastSyncedAt: freshIso, now,
  });
  return {
    ok: stale.mode === 'advisory' && stale.degraded === true && Boolean(stale.alert)
      && unverified.mode === 'advisory' && unverified.degraded === true && Boolean(unverified.alert)
      && valid.mode === 'enforced' && valid.degraded === false
      && gateStale.allow === true && gateValid.allow === false
      && brStale.action === 'advisory' && brStale.emitAlert === true && brValid.action === 'pause',
    detail: JSON.stringify({ stale, unverified, valid, gateStale, gateValid, brStale, brValid }),
  };
});

await check('PR04-03 spend-guard advisory mode logs warning without emitting quota mark', async () => {
  const { spendGuardPass } = await imp('harness/spend-guard.mjs');
  const dir = path.join(TMP, 'sg');
  const stDir = path.join(dir, '.studio');
  fs.mkdirSync(stDir, { recursive: true });
  fs.writeFileSync(path.join(stDir, 'credit.json'), JSON.stringify({ claude: { used: 96, guard: 100 } }));
  const now = Date.parse('2026-12-20T12:00:00Z');
  const adv = spendGuardPass({ root: dir, stateDir: stDir, now, events: [], pacingMode: 'advisory' });
  const deg = spendGuardPass({ root: dir, stateDir: stDir, now, events: [], pacingMode: 'enforced' });
  return {
    ok: adv.length >= 1 && adv[0].advisory === true && adv[0].mode === 'advisory'
      && deg.length >= 1 && deg[0].advisory === true && deg[0].degraded === true && Boolean(deg[0].alert),
    detail: JSON.stringify({ adv, deg }),
  };
});

await check('PR04-04 npm run budget prints source, lastSyncedAt, and mode beside percentages; policy.json untouched', async () => {
  const { decorateBudgetRow } = await imp('harness/pacing-mode.mjs');
  const now = Date.parse('2026-12-20T12:00:00Z');
  const row = decorateBudgetRow(
    { tool: 'claude', pct: 0.85, text: 'claude: 85% of 1,000' },
    { root: TMP, stateDir: path.join(TMP, 'empty'), now, events: [] },
  );
  const cli = spawnSync(process.execPath, [path.join(REPO, 'harness', 'budget.mjs')], {
    cwd: REPO, encoding: 'utf8', windowsHide: true, timeout: 30000,
    env: { ...process.env, STUDIO_MAIN_ROOT: TMP, AGENT_EVENTS_FILE: path.join(TMP, 'events.jsonl') },
  });
  const polPath = path.join(REPO, 'studio', 'policy.json');
  const polCheck = !fs.existsSync(polPath) || JSON.parse(fs.readFileSync(polPath, 'utf8'))?.routing?.dataDriven !== true;
  return {
    ok: row.source === 'heuristic' && row.mode === 'advisory'
      && /source=heuristic/.test(row.text) && /lastSyncedAt=/.test(row.text) && /mode=advisory/.test(row.text)
      && cli.status === 0 && polCheck,
    detail: JSON.stringify({ text: row.text, cliStatus: cli.status, cliOut: (cli.stdout || '').slice(0, 300) }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`[${r.ok ? 'PASS' : 'FAIL'}] ${r.id}${r.detail ? ` — ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-04 verify summary: ${results.length - fail}/${results.length} PASS, ${fail} FAIL`);
process.exit(fail ? 1 : 0);
