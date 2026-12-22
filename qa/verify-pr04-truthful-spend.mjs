#!/usr/bin/env node
/**
 * qa/verify-pr04-truthful-spend.mjs: usage figures carry a provenance tag, budget enforcement is the default whatever the
 * tag, and advisory pacing is an owner opt-in that is logged at every launch it lets through.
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

const root = path.join(TMP, 'studio-root');
const NOW = Date.parse('2026-12-20T12:00:00Z');
const setMode = (pacingMode) => {
  fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
  fs.writeFileSync(path.join(root, 'studio', 'game.json'), JSON.stringify(pacingMode === undefined ? {} : { budget: { pacingMode } }));
};
/** Run a function of the copied harness in a child, so its state files and events are the copy's own. */
const copy = path.join(TMP, 'copy');
for (const d of ['harness', 'scripts', 'qa']) fs.cpSync(path.join(REPO, d), path.join(copy, d), { recursive: true });
fs.copyFileSync(path.join(REPO, 'package.json'), path.join(copy, 'package.json'));
fs.mkdirSync(path.join(copy, 'studio'), { recursive: true });
function inCopy(body) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], {
    cwd: copy, encoding: 'utf8', windowsHide: true, timeout: 60000, env: { ...process.env, STUDIO_MACHINE_SCAN: 'off', STUDIO_RAM_FLOOR_GB: '0' },
  });
  if (r.status !== 0) throw new Error(`${r.stderr || r.stdout}`.slice(-900));
  return JSON.parse(r.stdout.trim().split('\n').at(-1));
}
const events = () => {
  const f = path.join(copy, '.studio', 'events.jsonl');
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : [];
};

await check('PR04-01 the default refuses at the weekly cap and the wind-down line, whatever the figure\'s tag', async () => {
  const { startGate } = await imp('harness/start-gate.mjs');
  const { DEFAULT_PACING_MODE } = await imp('harness/pacing-mode.mjs');
  const bad = [];
  for (const mode of [undefined, 'enforced', 'ADVISED']) {
    setMode(mode);
    for (const source of [undefined, 'estimated', 'verified_api']) {
      for (const [pct, byHand] of [[1, false], [1.05, false], [1.05, true], [0.92, false]]) {
        const g = startGate({ role: 'builder', tool: 'claude', byHand, now: NOW, root, env: { STUDIO_RAM_FLOOR_GB: '0' },
          rows: [{ tool: 'claude', weekly: 1000, pct, source }], deps: baseDeps });
        if (g.allow) bad.push({ mode, source, pct, byHand });
      }
    }
  }
  setMode('enforced');
  const why = startGate({ role: 'builder', tool: 'claude', byHand: true, overBudget: true, why: 'demo tonight', now: NOW, root, env: { STUDIO_RAM_FLOOR_GB: '0' },
    rows: [{ tool: 'claude', weekly: 1000, pct: 0.5 }], deps: baseDeps });
  return { ok: DEFAULT_PACING_MODE === 'enforced' && !bad.length && why.allow, detail: JSON.stringify({ bad, why }) };
});

await check('PR04-02 advisory, the owner\'s opt-in, lets the launch through and logs it; a provider quota mark still refuses', async () => {
  fs.writeFileSync(path.join(copy, 'studio', 'game.json'), JSON.stringify({ budget: { pacingMode: 'advisory' } }));
  const n = events().length;
  const deps = `{ autostartOn: () => true, readWinddown: () => null, spendBreaker: () => ({ action: 'normal' }), queuedRefusal: () => null,
    launchGuard: () => null, diskGuard: () => ({ ok: true }), exhaustedUntil: () => OUT }`;
  const ask = (out) => inCopy(`import { startGate } from './harness/start-gate.mjs';
    const g = startGate({ role: 'builder', tool: 'claude', rows: [{ tool: 'claude', weekly: 1000, pct: 1.05 }], deps: ${deps.replace('OUT', out)} });
    console.log(JSON.stringify(g));`);
  const on = ask('null');
  const logged = events().slice(n).filter((e) => e.type === 'budget.pacing.advisory');
  const marked = ask("'2026-12-21'");
  return {
    ok: on.allow && on.pacingWarnings?.length === 1 && logged.length === 1 && /105%/.test(logged[0].msg) && logged[0].meta.where === 'start-gate' && !marked.allow,
    detail: JSON.stringify({ on, logged, marked }),
  };
});

await check('PR04-03 the spend guard marks a tool out at its guard by default; advisory logs and makes no mark', async () => {
  fs.mkdirSync(path.join(copy, '.studio'), { recursive: true });
  fs.writeFileSync(path.join(copy, '.studio', 'credit.json'), JSON.stringify({ claude: { used: 96, guard: 100 } }));
  const quota = path.join(copy, '.studio', 'tool-quota.json');
  const pass = () => inCopy("import { spendGuardPass } from './harness/spend-guard.mjs'; console.log(JSON.stringify(spendGuardPass({ events: [] })));");
  fs.writeFileSync(path.join(copy, 'studio', 'game.json'), JSON.stringify({ budget: { pacingMode: 'advisory' } }));
  const n = events().length;
  const adv = pass();
  const noMark = !fs.existsSync(quota);
  const logged = events().slice(n).filter((e) => e.type === 'budget.pacing.advisory').length;
  fs.writeFileSync(path.join(copy, 'studio', 'game.json'), '{}');
  const enf = pass();
  const mark = fs.existsSync(quota) ? JSON.parse(fs.readFileSync(quota, 'utf8')).claude : null;
  return {
    ok: adv[0]?.advisory === true && noMark && logged === 1 && enf[0]?.advisory === false && enf[0]?.source === 'estimated' && mark?.guard === true,
    detail: JSON.stringify({ adv, noMark, logged, enf, mark }),
  };
});

await check('PR04-04 the spend breaker pauses at its hard cap unless the mode is advisory', async () => {
  const { evalSpendBreaker, breakerConfig } = await imp('harness/spend-breaker.mjs');
  const at = (pacingMode) => evalSpendBreaker({ spend1hUsd: 50, cfg: breakerConfig({ budget: { hourlyUsdCap: 20, pacingMode } }), now: NOW }).action;
  const got = [undefined, 'enforced', 'advisory'].map(at);
  return { ok: got.join() === 'pause,pause,advisory', detail: got.join() };
});

await check('PR04-05 rows carry the tag; a verified figure can raise the share used, never lower it; npm run budget prints the tag', async () => {
  const { decorateBudgetRow } = await imp('harness/pacing-mode.mjs');
  const stateDir = path.join(TMP, 'feed');
  fs.mkdirSync(stateDir, { recursive: true });
  const feed = (pct, minAgo = 5) => fs.writeFileSync(path.join(stateDir, 'verified-usage.json'), JSON.stringify({
    tools: { claude: { source: 'verified_api', lastSyncedAt: new Date(NOW - minAgo * 60000).toISOString(), pct } } }));
  const row = () => decorateBudgetRow({ tool: 'claude', pct: 0.85, text: 'claude: 85%' }, { root, stateDir, now: NOW, events: [] });
  const none = row(); feed(0.97); const up = row(); feed(0.2); const down = row(); feed(0.97, 40); const stale = row();
  const cli = spawnSync(process.execPath, [path.join(copy, 'harness', 'budget.mjs')], { cwd: copy, encoding: 'utf8', windowsHide: true, timeout: 30000 });
  return {
    ok: none.source === 'estimated' && /source=estimated, lastSyncedAt=never, mode=enforced/.test(none.text) && up.pct === 0.97 && up.source === 'verified_api'
      && down.pct === 0.85 && stale.pct === 0.85 && stale.source === 'estimated' && cli.status === 0 && /source=estimated/.test(cli.stdout),
    detail: JSON.stringify({ none, up, down, stale, cli: cli.stdout?.slice(0, 400), err: cli.stderr?.slice(0, 300) }),
  };
});

fs.rmSync(TMP, { recursive: true, force: true });
let fail = 0;
for (const r of results) { console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id.replace(' ', ': ')}${r.detail ? ` -> ${r.detail}` : ''}`); if (!r.ok) fail += 1; }
console.log(`\nPR-04 verify summary: ${results.length - fail}/${results.length} PASS`);
process.exit(fail ? 1 : 0);
