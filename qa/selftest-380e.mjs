/**
 * qa/selftest-380e.mjs — 3.80 (e): named bundles of settings (`npm run settings -- preset`). e1 the data (each name on the panel, or a hatch switch set to its
 * stricter level; none at its default, no key or path); e2 the table changes nothing; e3 --apply writes exactly the lines, one
 * backup, other lines byte for byte, one event of names without values; e4 a less strict change needs --yes; e5 the settings
 * check fails on a preset naming a setting outside the panel, or a value outside the listed ones; e6 an empty preset fails it;
 * e7 a hatch switch set to off or to its default fails it.
 * Made-up values are plain words, so this file adds no STUDIO_* name to the settings scan.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { guardCap3000Of, out } from './kit.mjs';

const sha = (f) => crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex');

export async function selftest380E({ dir, report, tmpRoot }) {
  const guard = guardCap3000Of(report);
  const T = path.join(tmpRoot, `s380e-${process.pid}`);
  fs.mkdirSync(T, { recursive: true });
  const clean = {};
  for (const k of Object.keys(process.env)) if (/^STUDIO_/.test(k)) clean[k] = '';
  const events = path.join(T, 'events.jsonl');
  const env = { ...process.env, ...clean, STUDIO_SETTINGS_BASE_REF: '', AGENT_EVENTS_FILE: events };
  const node = (args, cwd = dir) => spawnSync(process.execPath, args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000, env });
  const settings = (args) => node(['scripts/settings.mjs', ...args]);
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const names = Object.keys(JSON.parse(fs.readFileSync(path.join(dir, 'scripts', 'settings-presets.json'), 'utf8')));
  const STRICT = { STUDIO_AGENT_CLEAN: 'strict', STUDIO_PROVE_TEST: 'block', STUDIO_REACHABILITY: 'fail', STUDIO_GODOT_PIN: 'fail',
    STUDIO_ANCHORS: 'fail', STUDIO_GOLDEN_REASON: 'strict' };
  const odd = { one: 'valuezq1', two: 'valuezq2' };
  const custom = path.join(T, 'presets.json');
  fs.writeFileSync(custom, JSON.stringify({
    mixed: { about: 'a test bundle', set: {
      STUDIO_EVENTS_MAX_MB: { value: odd.one, why: 'test one' }, STUDIO_WATCH_INTERVAL: { value: odd.two, why: 'test two' } } },
    loose: { about: 'a looser bundle', set: { STUDIO_AGENT_CLEAN: { value: 'on', why: 'test loose' } } },
  }));
  const jsonl = (f) => { try { return fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)); } catch { return []; } };
  const backups = (f) => fs.readdirSync(path.dirname(f)).filter((n) => n.startsWith(`${path.basename(f)}.bak`));

  await guard('3.80 (e1): the presets load, each with an about line, at least one name and a why per name; every name is a plain panel name, or a hatch switch set to the one stricter level its code accepts; none is set to its default or off, none is a key, token, path or model (fails before the 3.80 follow-up: a preset that sets nothing, a name that is no strict level)', async () => {
    const m = await imp('scripts/settings-presets.mjs');
    const t = await imp('scripts/settings-tiers.mjs');
    const presets = m.readPresets(dir);
    const panel = new Map(t.panelRows(t.readTiers(dir)).map((r) => [r.name, r]));
    const hatch = t.readTiers(dir).hatch;
    const bad = [];
    for (const [p, def] of Object.entries(presets)) {
      if (!def.about) bad.push(`${p}: no about`);
      if (!Object.keys(def.set).length) bad.push(`${p}: sets nothing`);
      for (const [n, s] of Object.entries(def.set)) {
        const row = panel.get(n);
        if (n in hatch) { if (STRICT[n] !== s.value) bad.push(`${p}: ${n} is not set to its strict level`); }
        else if (!row || n.includes('<') || n.endsWith('_')) bad.push(`${p}: ${n} is not a plain panel name`);
        else if (String(s.value) === row.default) bad.push(`${p}: ${n} is set to its default`);
        if (!s.why || /KEY|TOKEN|SECRET|WEBHOOK|MODEL|DIR|UNITY$|BUDGET|CAP|THREADS/.test(n)) bad.push(`${p}: ${n} has no why, or is a key, path, model or no strict level`);
      }
    }
    const ok = names.length >= 1 && JSON.stringify(Object.keys(presets).sort()) === JSON.stringify([...names].sort()) && bad.length === 0
      && m.presetProblems(dir).length === 0 && Object.keys(presets.strict?.set || {}).length >= 5;
    return [ok, `${Object.keys(presets)} ${bad.join('; ')}`];
  });

  const env0 = path.join(T, 'a.env');
  const text0 = ['# a comment', 'STUDIO_GATE_SLOTS=3', 'OTHER_THING=1', 'STUDIO_EVENTS_MAX_MB=10', 'STUDIO_AGENT_CLEAN=strict', ''].join('\r\n');
  fs.writeFileSync(env0, text0);

  await guard('3.80 (e2): `preset` lists the four with their about; `preset strict` prints name, now, preset value and why, and changes nothing (fails before 3.80)', async () => {
    const before = sha(env0);
    const list = settings(['preset', '--env', env0]);
    const table = settings(['preset', 'strict', '--env', env0]);
    const j = (() => { try { return JSON.parse(settings(['preset', 'strict', '--env', env0, '--json']).stdout); } catch { return null; } })();
    const unknown = settings(['preset', 'nope', '--env', env0]);
    const ok = list.status === 0 && names.every((n) => out(list).includes(n)) && !/four|Four/.test(out(list)) && table.status === 0
      && Array.isArray(j?.rows) && j.rows.length > 0 && j.rows.every((r) => r.name && r.why && r.to !== undefined && r.now !== undefined)
      && j.rows.every((r) => out(table).includes(r.name) && out(table).includes(r.why))
      && sha(env0) === before && backups(env0).length === 0 && unknown.status === 1;
    return [ok, `${out(list).slice(0, 600)}\n---\n${out(table).slice(0, 1200)}`];
  });

  await guard('3.80 (e3): --apply writes exactly the preset lines (a changed one in place, a new one at the end, the file\'s line ends kept), one backup of the old file, every other line byte for byte, one settings.preset event with names and no value (fails before 3.80)', async () => {
    const f = path.join(T, 'b.env');
    fs.writeFileSync(f, text0);
    const noBy = settings(['preset', 'mixed', '--apply', '--presets', custom, '--env', f]);
    const r = settings(['preset', 'mixed', '--apply', '--by', 'tester', '--presets', custom, '--env', f]);
    const after = fs.readFileSync(f, 'utf8');
    const want = ['# a comment', 'STUDIO_GATE_SLOTS=3', 'OTHER_THING=1', `STUDIO_EVENTS_MAX_MB=${odd.one}`, 'STUDIO_AGENT_CLEAN=strict',
      `STUDIO_WATCH_INTERVAL=${odd.two}`, ''].join('\r\n');
    const bk = backups(f);
    const ev = jsonl(events).filter((e) => e.type === 'settings.preset');
    const evText = JSON.stringify(ev);
    const again = settings(['preset', 'mixed', '--apply', '--by', 'tester', '--presets', custom, '--env', f]);
    const ok = noBy.status === 1 && r.status === 0 && after === want && bk.length === 1
      && fs.readFileSync(path.join(T, bk[0]), 'utf8') === text0 && ev.length === 1 && ev[0].agent === 'tester'
      && /STUDIO_EVENTS_MAX_MB/.test(evText) && /STUDIO_WATCH_INTERVAL/.test(evText) && !evText.includes(odd.one) && !evText.includes(odd.two)
      && /reload-env/.test(out(r)) && again.status === 0 && backups(f).length === 1 && jsonl(events).filter((e) => e.type === 'settings.preset').length === 1;
    return [ok, `${JSON.stringify(after)}\n${bk}\n${evText.slice(0, 500)}\n${out(r).slice(0, 500)}\n${out(again).slice(0, 300)}`];
  });

  await guard('3.80 (e4): a preset that would set a setting to a less strict value than the .env has prints those names and needs --yes; with --yes it applies (fails before 3.80)', async () => {
    const f = path.join(T, 'c.env');
    fs.writeFileSync(f, text0);
    const before = sha(f);
    const r = settings(['preset', 'loose', '--apply', '--by', 'tester', '--presets', custom, '--env', f]);
    const held = sha(f) === before && backups(f).length === 0;
    const y = settings(['preset', 'loose', '--apply', '--by', 'tester', '--yes', '--presets', custom, '--env', f]);
    const ok = r.status === 1 && held && /STUDIO_AGENT_CLEAN/.test(out(r)) && /--yes/.test(out(r)) && y.status === 0
      && /^STUDIO_AGENT_CLEAN=on\r?$/m.test(fs.readFileSync(f, 'utf8')) && backups(f).length === 1;
    return [ok, `${out(r).slice(0, 500)}\n${out(y).slice(0, 300)}`];
  });

  await guard('3.80 (e5): the settings check fails on a preset that names a setting off the panel, one set to its default and a value outside the listed ones; the real data passes (fails before 3.80)', async () => {
    const C = path.join(T, 'copy');
    fs.cpSync(dir, C, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio)$/.test(src) });
    const check = () => node(['scripts/settings-map.mjs', '--check'], C);
    const file = path.join(C, 'scripts', 'settings-presets.json');
    const real = fs.readFileSync(file, 'utf8');
    const base = check();
    const put = (set) => fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(real), bad: { about: 'bad', set } }));
    put({ STUDIO_BOARD_LOCK_WAIT_MS: { value: '900', why: 'tuning, not the panel' } });
    const off = check();
    put({ STUDIO_EVENTS_MAX_MB: { value: '25', why: 'its default' } });
    const def = check();
    const tf = path.join(C, 'scripts', 'settings-tiers.json');
    const tiers = JSON.parse(fs.readFileSync(tf, 'utf8'));
    const row = tiers.panel.flatMap((g) => Object.entries(g.rows)).find(([n]) => n === 'STUDIO_AGENT_CLEAN');
    row[1][2] = ['on', 'strict'];
    fs.writeFileSync(tf, JSON.stringify(tiers));
    put({ STUDIO_AGENT_CLEAN: { value: 'sloppy', why: 'not a listed value' } });
    const val = check();
    const ok = base.status === 0 && off.status === 1 && /STUDIO_BOARD_LOCK_WAIT_MS.*preset|preset.*STUDIO_BOARD_LOCK_WAIT_MS/.test(out(off))
      && def.status === 1 && /STUDIO_EVENTS_MAX_MB.*default|default.*STUDIO_EVENTS_MAX_MB/.test(out(def))
      && val.status === 1 && /STUDIO_AGENT_CLEAN/.test(out(val)) && fs.readFileSync(path.join(dir, 'scripts', 'settings-presets.json'), 'utf8') === real;
    return [ok, [base, off, def, val].map((x) => `${x.status}: ${out(x).slice(-350)}`).join('\n---\n')];
  });

  await guard('3.80 (e6): the settings check fails on a preset that sets nothing (fails before the 3.80 follow-up)', async () => {
    const C = path.join(T, 'copy6');
    fs.cpSync(dir, C, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio)$/.test(src) });
    const file = path.join(C, 'scripts', 'settings-presets.json');
    const real = JSON.parse(fs.readFileSync(file, 'utf8'));
    fs.writeFileSync(file, JSON.stringify({ ...real, hollow: { about: 'does nothing', set: {} } }));
    const r = node(['scripts/settings-map.mjs', '--check'], C);
    const ok = r.status === 1 && /hollow.*sets nothing|sets nothing.*hollow/.test(out(r));
    return [ok, `${r.status}: ${out(r).slice(-400)}`];
  });

  await guard('3.80 (e7): a hatch switch set to off, to its default, or to a value that is no stricter level fails the check; its strict level passes (fails before the 3.80 follow-up)', async () => {
    const C = path.join(T, 'copy7');
    fs.cpSync(dir, C, { recursive: true, filter: (src) => !/[\\/](\.git|\.lanes|node_modules|\.studio)$/.test(src) });
    const file = path.join(C, 'scripts', 'settings-presets.json');
    const real = JSON.parse(fs.readFileSync(file, 'utf8'));
    const run = (name, value) => { fs.writeFileSync(file, JSON.stringify({ ...real, odd: { about: 'a test', set: { [name]: { value, why: 'test' } } } }));
      return node(['scripts/settings-map.mjs', '--check'], C); };
    const off = run('STUDIO_PROVE_TEST', 'off');
    const def = run('STUDIO_PROVE_TEST', 'report');
    const other = run('STUDIO_PROVE_TEST', 'sloppy');
    const plainOn = run('STUDIO_CLAIM_WIDTH', 'on');
    const good = run('STUDIO_PROVE_TEST', 'block');
    const ok = off.status === 1 && /STUDIO_PROVE_TEST.*\boff\b/.test(out(off)) && def.status === 1 && /STUDIO_PROVE_TEST.*default/.test(out(def))
      && other.status === 1 && /STUDIO_PROVE_TEST.*stricter/.test(out(other)) && plainOn.status === 1 && /STUDIO_CLAIM_WIDTH.*stricter/.test(out(plainOn))
      && good.status === 0;
    return [ok, [off, def, other, plainOn, good].map((x) => `${x.status}: ${out(x).slice(-300)}`).join('\n---\n')];
  });
}
