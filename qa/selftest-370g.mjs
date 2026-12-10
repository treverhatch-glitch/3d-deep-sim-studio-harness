/**
 * qa/selftest-370g.mjs — 3.70 (g): say the true thing, and two fixes for the online checks.
 * g1 a switch that is on but cannot act (early red, the storm guard, no play.watch in the game's config): one event per
 *    train, the old log lines kept; `settings why` ends with a "needs:" line read from scripts/settings-tiers.json;
 *    the status says it in one line.
 * g2 `engine speed <n>` says it starts at the next land run, and names a land run going on that keeps its speed.
 * g3 a crashed test runner (exit 1, no error of its own) is tried once more; a real config error is not.
 * g4 a failed check's long detail prints head, cut marker and tail and is saved whole; the verdict is untouched.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardOf, out, pinnedMachine, writeIn } from './kit.mjs';

export async function selftest370G({ dir, report, tmpRoot }) {
  const guard = guardOf(report);
  const T = path.join(tmpRoot, `s370g-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (/^(STUDIO_|AGENT_|CLAUDE|AI_AGENT)/.test(k)) env[k] = '';
  const events = path.join(T, 'events.jsonl');
  const studio = (name, engines) => {
    const S = path.join(T, name);
    writeIn(S, 'studio/game.json', `${JSON.stringify({ engines })}\n`);
    return S;
  };
  const envOf = (S, extra = {}) => ({ ...env, ...pinnedMachine(), STUDIO_MAIN_ROOT: S, AGENT_EVENTS_FILE: events, ...extra });
  const href = (p) => JSON.stringify(pathToFileURL(path.join(dir, p)).href);
  const node = (S, args, extra = {}) => spawnSync(process.execPath, args, { windowsHide: true, cwd: dir, env: envOf(S, extra), encoding: 'utf8', timeout: 120000 });
  const probe = (S, body, extra = {}) => {
    const f = path.join(T, `probe-${Math.random().toString(36).slice(2)}.mjs`);
    fs.writeFileSync(f, body);
    return node(S, [f], extra);
  };
  const evs = () => { try { return fs.readFileSync(events, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const bare = studio('bare', { unity: { land: 'x' } });
  const withWatch = studio('with', { unity: { land: 'x', play: { watch: { log: 'a.log', fail: 'FAIL (.+)' } } } });

  await guard('3.70 (g1) on but no play.watch: one engine.land.watch_missing (warn) per train, not per round; the old log lines stay; a watch with a fail regex says nothing', async () => {
    fs.rmSync(events, { force: true });
    const r = probe(bare, `import { sayWatchGap } from ${href('harness/watch-gap.mjs')};
import { stormOf, earlyOf } from ${href('harness/land-watch.mjs')};
const play = {}; const said = new Set(); const log = (l) => console.log('LOG ' + l);
const go = (train, p = play) => sayWatchGap({ engine: 'unity', cfg: { play: p }, storm: stormOf(p, process.env), early: earlyOf(p, process.env), lw: null, said, log, train });
go('TR-1'); go('TR-1'); go('TR-2');
const ok = { watch: { log: 'a.log', fail: 'FAIL' } }; sayWatchGap({ engine: 'unity', cfg: { play: ok }, storm: stormOf(ok), early: earlyOf(ok), lw: { fail: 'FAIL', storm: {} }, said: new Set(), log, train: 'TR-3' });`);
    const e = evs().filter((x) => x.type === 'engine.land.watch_missing');
    const logs = out(r).split('\n').filter((l) => /^LOG /.test(l));
    return [e.length === 2 && e.every((x) => x.status === 'warn') && /cannot act: studio\/game\.json engines\.unity\.play\.watch is not set/.test(e[0].msg)
      && /a red test ends the land run at once/.test(e[0].msg) && /docs\/NATIVE-ENGINE\.md/.test(e[0].msg)
      && logs.filter((l) => /STUDIO_EARLY_RED is on, but engines\.unity\.play\.watch is not set: the early stop is off/.test(l)).length === 1
      && logs.filter((l) => /STUDIO_STORM_GUARD is on, but engines\.unity\.play\.watch is not set: the storm rule is off/.test(l)).length === 1
      && /sayWatchGap\(/.test(fs.readFileSync(path.join(dir, 'harness', 'unity-gate.mjs'), 'utf8')), JSON.stringify({ e, logs }) + out(r).slice(-600)];
  });

  await guard('3.70 (g1) settings why STUDIO_EARLY_RED / STUDIO_STORM_GUARD end with "needs: studio/game.json engines.<x>.play.watch (set / NOT set here)", from a `needs` map in settings-tiers.json', async () => {
    const tiers = JSON.parse(fs.readFileSync(path.join(dir, 'scripts', 'settings-tiers.json'), 'utf8'));
    const why = (S, n) => node(S, ['scripts/settings.mjs', 'why', n, '--env', path.join(T, 'none.env')]);
    const a = out(why(bare, 'STUDIO_EARLY_RED')).trimEnd().split('\n').pop();
    const b = out(why(withWatch, 'STUDIO_STORM_GUARD')).trimEnd().split('\n').pop();
    const j = JSON.parse(node(bare, ['scripts/settings.mjs', 'why', 'STUDIO_EARLY_RED', '--json', '--env', path.join(T, 'none.env')]).stdout).needs?.[0] === a;
    return [a === 'needs: studio/game.json engines.unity.play.watch (NOT set here)' && b === 'needs: studio/game.json engines.unity.play.watch (set here)'
      && tiers.needs?.STUDIO_EARLY_RED?.file === 'studio/game.json' && tiers.needs?.STUDIO_STORM_GUARD?.key === 'engines.<x>.play.watch' && j, JSON.stringify({ a, b })];
  });

  await guard('3.70 (g1) the status prints one line when the switch is on and the watch is missing; none with the watch set or the switch off', async () => {
    const line = (S, extra = {}) => {
      const r = probe(S, `import { briefFacts, briefText } from ${href('harness/brief-status.mjs')};
const f = await briefFacts({ root: ${JSON.stringify(S)}, env: process.env }); console.log('TEXT ' + JSON.stringify(briefText(f)));`, extra);
      const l = out(r).split('\n').find((x) => x.startsWith('TEXT '));
      return l ? JSON.parse(l.slice(5)) : out(r).slice(-500);
    };
    const a = line(bare); const b = line(withWatch); const c = line(bare, { STUDIO_EARLY_RED: 'off', STUDIO_STORM_GUARD: 'off' });
    const re = /cannot act.*engines\.unity\.play\.watch is not set/;
    return [re.test(a) && !re.test(b) && !re.test(c), JSON.stringify({ a, b, c })];
  });

  await guard('3.70 (g2) engine speed <n> prints and logs "speed <n> takes effect at the next land run"; with a land run going on it also names its train and start and says it keeps its speed', async () => {
    const S = studio('speed', { unity: { land: 'x' } });
    const args = (n) => ['harness/engine.mjs', 'speed', String(n), '--engine', 'unity', '--by', 'pat', '--why', 'faster checks tonight'];
    const quiet = node(S, args(5), { STUDIO_DEV_SPEED: 'on' });
    writeIn(S, '.studio/locks/machine-heavy-1.lock', JSON.stringify({ pid: process.pid, label: 'unity land (T-1)', owner: 'x', at: Date.now() }));
    writeIn(S, '.studio/locks/train.lock', JSON.stringify({ id: 'TR-9', pid: process.pid, at: Date.now() }));
    writeIn(S, '.studio/train/TR-9/status.json', JSON.stringify({ train: 'TR-9', step: 'land', text: 'landing' }));
    const busy = node(S, args(7), { STUDIO_DEV_SPEED: 'on' });
    const dec = fs.readFileSync(path.join(S, '.studio', 'decisions.jsonl'), 'utf8');
    return [/speed 5 takes effect at the next land run/.test(out(quiet)) && !/keeps its speed/.test(out(quiet))
      && /speed 7 takes effect at the next land run/.test(out(busy)) && /the land run going on \(train TR-9, started \S+\) keeps its speed/.test(out(busy))
      && /speed 7 takes effect at the next land run/.test(dec), out(quiet) + out(busy)];
  });

  await guard('3.70 (g3) the runner\'s list call: a crash with no error of its own is run once more after a second (the second result stands); two crashes say "tried twice"; a config error is not retried', async () => {
    const mk = (name, crashes, errText) => {
      const S = path.join(T, name);
      writeIn(S, 'package.json', '{"name":"x","private":true,"type":"module"}\n');
      writeIn(S, 'vitest.config.mjs', 'export default {};\n');
      writeIn(S, 'a.test.mjs', '//\n');
      writeIn(S, 'fake.mjs', `import fs from 'node:fs';
const f = 'count.txt'; const n = (fs.existsSync(f) ? Number(fs.readFileSync(f, 'utf8')) : 0) + 1; fs.writeFileSync(f, String(n));
if (${JSON.stringify(errText)}) { console.error(${JSON.stringify(errText)}); process.exit(1); }
if (n <= ${crashes}) { console.error('node:internal/process\\n    at crash (x:1:1)\\n\\nNode.js v22.11.0'); process.exit(1); }
console.log('a.test.mjs');\n`);
      writeIn(S, 'node_modules/.bin/vitest', '#!/bin/sh\nexec node "$(dirname "$0")/../../fake.mjs" "$@"\n');
      try { fs.chmodSync(path.join(S, 'node_modules/.bin/vitest'), 0o755); } catch { /* windows */ }
      writeIn(S, 'node_modules/.bin/vitest.cmd', '@node "%~dp0\\..\\..\\fake.mjs" %*\r\n');
      return S;
    };
    const run = (S) => {
      const r = probe(S, `import { verifySkip } from ${href('harness/test-config-check.mjs')};
const v = verifySkip({ root: ${JSON.stringify(S)}, cacheRoot: ${JSON.stringify(path.join(S, 'cache'))}, gate: { command: 'npx --no vitest run' }, files: ['a.test.mjs'], write: false });
console.log('V ' + JSON.stringify(v));`, { STUDIO_QUARANTINE_VERIFY: '' });
      const l = out(r).split('\n').find((x) => x.startsWith('V '));
      const count = Number(fs.existsSync(path.join(S, 'count.txt')) ? fs.readFileSync(path.join(S, 'count.txt'), 'utf8') : 0);
      return { v: l ? JSON.parse(l.slice(2)) : { raw: out(r).slice(-500) }, count };
    };
    const once = run(mk('crash1', 1, '')); const twice = run(mk('crash2', 9, '')); const cfg = run(mk('cfgerr', 0, 'Error: Failed to load config file vitest.config.mjs'));
    return [once.count >= 2 && !/list mode failed/.test(once.v.why || '') && twice.v.state === 'unknown' && /list mode failed.*tried twice/.test(twice.v.why)
      && cfg.v.state === 'unknown' && /list mode failed/.test(cfg.v.why) && !/tried twice/.test(cfg.v.why) && cfg.count === 1, JSON.stringify({ once, twice, cfg })];
  });

  await guard('3.70 (g4) a long failing detail prints its first 2,000 and last 4,000 characters, "... (N characters cut) ...", and the path of a file holding all of it; a short one prints whole; the verdict is not touched', async () => {
    const { failDetail } = await import(pathToFileURL(path.join(dir, 'harness', 'fail-detail.mjs')).href);
    const long = `HEAD${'a'.repeat(3000)}${'m'.repeat(5000)}${'z'.repeat(1990)}TAIL`;
    const dest = path.join(T, 'fail');
    const t = failDetail(long, { dir: dest, label: 'a made-up check', n: 1 });
    const lines = t.split('\n');
    const file = lines.at(-1).replace(/^.*?: /, '');
    const cut = long.length - 6000;
    const small = failDetail('short', { dir: dest, label: 'x', n: 2 });
    const saved = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const src = fs.readFileSync(path.join(dir, 'qa', 'selftest.mjs'), 'utf8');
    return [t.startsWith(`\n${long.slice(0, 2000)}`) && t.includes(`\n... (${cut} characters cut) ...\n`) && t.includes(long.slice(-4000)) && saved === long
      && small === '\nshort' && /failDetail\(/.test(src) && /count\('asserts'\)/.test(src) && /if \(!ok\) failed \+= 1;/.test(src), JSON.stringify({ file, head: t.slice(0, 40), cut })];
  });

  await guard('3.70 (g4) the CI workflow uploads the saved details of a failed self-test job (if failure, 7 days), Linux and Windows', async () => {
    const y = fs.readFileSync(path.join(dir, '.github', 'workflows', 'ci.yml'), 'utf8').replace(/\r\n/g, '\n');
    const n = (y.match(/if: failure\(\)\n\s+with:\n\s+name: selftest-fail-[^\n]*\n\s+path: \.studio\/selftest-fail\n\s+retention-days: 7/g) || []).length;
    return [n === 2, `matches ${n}`];
  });
}
