/**
 * qa/selftest-350a.mjs — 3.50 (a): one settings panel. Every STUDIO_* name has a tier in scripts/settings-tiers.json
 * (panel, hatch, tuning, internal); `npm run settings` shows the panel, what a studio's .env sets, a search and one name
 * in full; docs/SETTINGS.md is the panel only and docs/SETTINGS-ALL.md the full map; the settings check fails on an
 * untiered name, a panel over its cap, a panel name nothing reads and more names than maxNames.
 * Made-up names and the fake secrets are put together at run time, so this file adds none to the settings scan.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { guardCap3000Of, out, writeIn as write } from './kit.mjs';

const GROUPS = ['Who runs (tools and models)', 'How many at once', 'Sessions', 'Cost', 'Trains and the engine', 'Machine and disk',
  'Watching and reports', 'Folders and backup', 'Who may decide'];

export async function selftest350A({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s350a-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^STUDIO_/.test(k)) clean[k] = '';
  const env = { ...process.env, ...clean, STUDIO_SETTINGS_BASE_REF: '' };
  const node = (args, cwd = dir) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  const settings = (args) => node(['scripts/settings.mjs', ...args]);
  const json = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };
  const S = (rest) => ['STUDIO', ...rest].join('_');
  const none = path.join(T, 'no-such.env');

  // A stand-in .env: two panel names, a tuning one, a typo nothing reads, a session identity, other names, a comment.
  const typo = S(['GATE', 'SLOTZ']);
  const standIn = path.join(T, 'stand-in.env');
  fs.writeFileSync(standIn, ['# a comment', 'STUDIO_AGENT_TOOL=codex', 'STUDIO_GATE_SLOTS=3', 'STUDIO_BOARD_LOCK_WAIT_MS=900', `${typo}=2`,
    'STUDIO_LOCK_OWNER=someone', 'OTHER_THING=1', ''].join('\n'));

  await guard('3.50 (a1): npm run settings shows the panel: every group in order, at most 70 rows, each line under 100 characters; with no .env every row says default (fails before 3.50: no such command)', async () => {
    const r = settings(['--env', none, '--json']);
    const j = json(r);
    const plain = settings(['--env', none]);
    const rows = (j?.groups || []).flatMap((g) => g.rows);
    const names = (j?.groups || []).map((g) => g.name);
    const ok = r.status === 0 && JSON.stringify(names) === JSON.stringify(GROUPS) && rows.length > 0 && rows.length <= 70
      && j.panelMax === 70
      && rows.every((x) => x.line && x.line.length < 100 && x.value === 'default') && GROUPS.every((g) => out(plain).includes(g))
        && plain.status === 0;
    return [ok, `${out(r).slice(0, 1200)}\n---\n${out(plain).slice(0, 800)}`];
  });

  await guard('3.50 (a2): settings set shows exactly the names the .env sets, each with its tier, and names the one no code reads with the closest name (fails before 3.50)', async () => {
    const r = settings(['set', '--env', standIn, '--json']);
    const j = json(r);
    const plain = settings(['set', '--env', standIn]);
    const listed = (j?.rows || []).map((x) => x.name).sort();
    const want = ['STUDIO_AGENT_TOOL', 'STUDIO_BOARD_LOCK_WAIT_MS', 'STUDIO_GATE_SLOTS', 'STUDIO_LOCK_OWNER', typo].sort();
    const tier = (n) => (j?.rows || []).find((x) => x.name === n)?.tier;
    const unknown = (j?.unknown || []).map((u) => u.name);
    const ok = r.status === 0 && JSON.stringify(listed) === JSON.stringify(want) && tier('STUDIO_AGENT_TOOL') === 'panel'
      && tier('STUDIO_BOARD_LOCK_WAIT_MS') === 'tuning' && tier('STUDIO_LOCK_OWNER') === 'internal'
      && JSON.stringify(unknown) === JSON.stringify([typo]) && j.unknown[0].closest === 'STUDIO_GATE_SLOTS'
      && /codex/.test(out(plain)) && new RegExp(`${typo}.*no code reads`).test(out(plain)) && !/OTHER_THING/.test(out(plain));
    return [ok, `${out(r).slice(0, 1500)}\n---\n${out(plain).slice(0, 1200)}`];
  });

  await guard('3.50 (a3): a secret-looking name or value is never printed, plain or --json, on any path: set (hidden) instead (fails before 3.50)', async () => {
    const fakeKey = ['sk', 'ant', 'api03', 'Zq7'.repeat(12)].join('-');
    const hook = `https://${['discord', 'com'].join('.')}/api/webhooks/1234567/${'Ab9'.repeat(15)}`;
    const random = 'q8Zr2'.repeat(9);
    const mapping = `ANTHROPIC_API_KEY:${'KEEPOUT'.repeat(3)}`;
    const f = path.join(T, 'secret.env');
    fs.writeFileSync(f, [`STUDIO_AGENT_MODEL=${fakeKey}`, `STUDIO_REPORT_WEBHOOK=${hook}`, `STUDIO_REVIEW_TOOLS=${random}`,
      `${S(['KEYMAP', 'BUILDER'])}=${mapping}`, 'STUDIO_GATE_SLOTS=3', ''].join('\n'));
    const runs = [[], ['set'], ['find', 'model'], ['find', 'webhook'], ['why', 'STUDIO_AGENT_MODEL'], ['why', 'STUDIO_REPORT_WEBHOOK'],
      ['why', 'STUDIO_REVIEW_TOOLS'], ['why', S(['KEYMAP', 'BUILDER'])], ['hatches']];
    const texts = [];
    for (const a of runs) for (const j of [[], ['--json']]) texts.push(out(settings([...a, '--env', f, ...j])));
    const all = texts.join('\n');
    const leaked = [fakeKey, hook, random, mapping, 'KEEPOUT', fakeKey.slice(-20), random.slice(0, 20)].filter((s) => all.includes(s));
    const set = json(settings(['set', '--env', f, '--json']));
    const row = (n) => (set?.rows || []).find((x) => x.name === n);
    const ok = leaked.length === 0 && row('STUDIO_AGENT_MODEL')?.value === 'set (hidden)'
      && row('STUDIO_REPORT_WEBHOOK')?.value === 'set (hidden)'
      && row('STUDIO_REVIEW_TOOLS')?.value === 'set (hidden)' && row('STUDIO_GATE_SLOTS')?.shown === '3' && /set \(hidden\)/.test(texts[0]);
    return [ok, `leaked: ${leaked.length} | ${JSON.stringify(set?.rows || null).slice(0, 900)}`];
  });

  await guard('3.50 (a4): find searches every tier by name and by line, why shows one name in full (tier, default, readers, docs page and line), hatches oldest first (fails before 3.50)', async () => {
    const f1 = json(settings(['find', 'slots', '--env', none, '--json']));
    const f2 = json(settings(['find', 'rolls over', '--env', none, '--json']));
    const tiers = new Set((f1?.hits || []).map((h) => h.tier));
    const w1 = json(settings(['why', 'STUDIO_GATE_SLOTS', '--env', none, '--json']));
    const w2 = json(settings(['why', 'STUDIO_BREAKER', '--env', none, '--json']));
    const w3 = json(settings(['why', 'STUDIO_LOCK_OWNER', '--env', none, '--json']));
    const w4 = json(settings(['why', 'STUDIO_BUILDER_MODEL', '--env', none, '--json']));
    const bad = settings(['why', S(['NO', 'SUCH', 'NAME', 'A4']), '--env', none]);
    const h = json(settings(['hatches', '--env', none, '--json']));
    const vers = (h?.hatches || []).map((x) => x.since).filter(Boolean);
    const cmp = (a, b) => { const x = a.split('.').map(Number); const y = b.split('.').map(Number); for (let i = 0; i < 3;
      i += 1) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) - (y[i] || 0); return 0; };
    const sorted = vers.every((v, i) => i === 0 || cmp(vers[i - 1], v) <= 0);
    const ok = tiers.has('panel') && tiers.size >= 2 && (f2?.hits || []).some((x) => x.name === 'STUDIO_EVENTS_MAX_MB'
      && x.tier === 'panel')
      && w1?.tier === 'panel' && w1.group === 'How many at once' && w1.readers.includes('harness/merge-lane.mjs')
        && /^docs\/[A-Z-]+\.md:\d+$/.test(w1.doc || '')
      && w1.default === '2' && w2?.tier === 'hatch' && /^\d+\.\d+/.test(w2.since || '') && w3?.tier === 'internal' && w4?.tier === 'panel'
      && bad.status === 1 && /no code reads/.test(out(bad)) && vers.length > 20 && sorted;
    return [ok, JSON.stringify({ f1: f1?.hits?.slice(0, 6), f2: f2?.hits, w1, w2, w3, w4, bad: out(bad).slice(0, 200),
      first: vers.slice(0, 5) }).slice(0, 2800)];
  });

  await guard('3.50 (a5): the settings check fails on a new untiered name, on a 71st panel row, on a panel name nothing reads and on a count above maxNames, each with its message; --prune lowers maxNames to the count (fails before 3.50)', async () => {
    const C = path.join(T, 'copy');
    fs.cpSync(dir, C, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio)$/.test(src) });
    const tiersFile = path.join(C, 'scripts', 'settings-tiers.json');
    const tiersText = fs.readFileSync(tiersFile, 'utf8');
    const check = () => node(['scripts/settings-map.mjs', '--check'], C);
    const base = check();
    // (1) a new name in the code with no tier
    const fresh = S(['FRESH', 'A5']);
    write(C, 'harness/zz-350a.mjs', `export const n = Number(process.env.${fresh} || 3);\n`);
    write(C, 'docs/ZZ-350A.md', `# A\n\n\`${fresh}\` (default 3) sets how many.\n`);
    const untiered = check();
    // (2) the same name given a tier and room under maxNames: passes
    const t2 = JSON.parse(tiersText);
    t2.tuning.push(fresh); t2.maxNames += 1;
    fs.writeFileSync(tiersFile, `${JSON.stringify(t2, null, 2)}\n`);
    const tiered = check();
    fs.rmSync(path.join(C, 'harness/zz-350a.mjs')); fs.rmSync(path.join(C, 'docs/ZZ-350A.md'));
    // (3) more names than maxNames
    const t3 = JSON.parse(tiersText); t3.maxNames -= 1;
    fs.writeFileSync(tiersFile, `${JSON.stringify(t3, null, 2)}\n`);
    const over = check();
    // (4) a panel at 71 rows: tuning names moved onto it
    const t4 = JSON.parse(tiersText);
    const count = t4.panel.reduce((n, g) => n + Object.keys(g.rows).length, 0);
    const moved = t4.tuning.filter((n) => !n.endsWith('_')).slice(0, 71 - count);
    t4.tuning = t4.tuning.filter((n) => !moved.includes(n));
    for (const n of moved) t4.panel[0].rows[n] = ['-', 'a test row'];
    fs.writeFileSync(tiersFile, `${JSON.stringify(t4, null, 2)}\n`);
    const full = check();
    // (5) a panel name nothing reads
    const t5 = JSON.parse(tiersText);
    const ghost = S(['GHOST', 'A5']);
    t5.panel[0].rows[ghost] = ['-', 'nothing reads this'];
    fs.writeFileSync(tiersFile, `${JSON.stringify(t5, null, 2)}\n`);
    const ghostRun = check();
    // (6) --prune lowers maxNames to the count
    const t6 = JSON.parse(tiersText); t6.maxNames += 5;
    fs.writeFileSync(tiersFile, `${JSON.stringify(t6, null, 2)}\n`);
    const prune = node(['scripts/settings-map.mjs', '--prune'], C);
    const after = JSON.parse(fs.readFileSync(tiersFile, 'utf8'));
    fs.writeFileSync(tiersFile, tiersText);
    const ok = base.status === 0 && untiered.status === 1
      && new RegExp(`give ${fresh} a tier in scripts/settings-tiers\\.json; the panel holds \\d+ of 70`).test(out(untiered))
      && tiered.status === 0 && over.status === 1 && /over maxNames/.test(out(over)) && full.status === 1
        && /panel holds 71 rows, over panelMax 70/.test(out(full))
      && ghostRun.status === 1 && new RegExp(`${ghost}.*no code reads`).test(out(ghostRun)) && prune.status === 0
        && after.maxNames === JSON.parse(tiersText).maxNames;
    return [ok, [base, untiered, tiered, over, full, ghostRun, prune].map((r) => `${r.status}: ${out(r).slice(-400)}`).join('\n---\n')];
  });

  await guard('3.50 (a6): docs/SETTINGS.md is the panel only, under 12 KB, pointing to docs/SETTINGS-ALL.md, which lists every name; both are up to date (fails before 3.50: one 127 KB page)', async () => {
    const small = fs.readFileSync(path.join(dir, 'docs', 'SETTINGS.md'), 'utf8');
    const big = (() => { try { return fs.readFileSync(path.join(dir, 'docs', 'SETTINGS-ALL.md'), 'utf8'); } catch { return ''; } })();
    const r = node(['--input-type=module', '-e',
      "const m = await import('./scripts/settings-map.mjs'); console.log(JSON.stringify(m.settingsMap('.').map((x) => x.display)))"]);
    const names = (() => { try { return JSON.parse(r.stdout); } catch { return []; } })();
    const missing = names.filter((n) => !big.includes(`\`${n}\``));
    const bytes = Buffer.byteLength(small);
    const chk = node(['scripts/settings-map.mjs', '--check']);
    const ok = bytes < 12 * 1024 && /SETTINGS-ALL\.md/.test(small.split('\n').slice(0, 6).join('\n'))
      && GROUPS.every((g) => small.includes(`## ${g}`))
      && names.length > 600 && missing.length === 0 && chk.status === 0 && !/out of date/.test(out(chk));
    return [ok,
      `SETTINGS.md ${bytes} bytes; names ${names.length}; missing from SETTINGS-ALL.md: ${missing.slice(0, 10).join(', ')}\n${out(chk).slice(-500)}`];
  });
}
