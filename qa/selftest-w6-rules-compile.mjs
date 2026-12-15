// Self-test for harness/rules-skip.mjs (W6.a), harness/compile-reuse.mjs (W6.b) and harness/train-replay.mjs (unit w6-rules-compile).
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOUR = 3600000;

export async function selftest({ dir, report, tmpRoot, root = null }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  let S; let C; let R; let L;
  try { [S, C, R, L] = await Promise.all([imp('rules-skip.mjs'), imp('compile-reuse.mjs'), imp('train-replay.mjs'), imp('land-contract.mjs')]); } catch (e) {
    for (const n of ['W6-1', 'W6-2', 'W6-12']) report(`${n}: the modules load`, false, String(e?.message || e));
    return;
  }
  const newRoot = (name, engineCfg = {}) => {
    const r = path.join(tmpRoot, `w6rc-${name}`);
    fs.mkdirSync(path.join(r, 'studio'), { recursive: true });
    fs.mkdirSync(path.join(r, '.studio', 'engine'), { recursive: true });
    fs.writeFileSync(path.join(r, 'studio', 'game.json'), JSON.stringify({ engines: { unity: engineCfg } }));
    return r;
  };
  const now = Date.parse('2026-12-15T12:00:00Z');

  // ---- W6-1: the ignore-only skip and its debt ----
  const cfg = { command: 'full-cmd', focus: { test: 'run {filter}', map: [{ match: '^Sim/', filter: 'Sim' }], smoke: '', ignore: ['^Art/', '\\.png$', '[unclosed'], fullEveryHours: 0 } };
  const art = ['Art/a.fbx', 'UI/b.png'];
  const d1 = S.rulesSkip({ changed: art, cfg, owed: null, now });
  report('W6-1: an ignore-only batch gives 0 rules shards and owe full, even with fullEveryHours 0',
    d1.skip === true && d1.shards === 0 && d1.owe === 'full' && cfg.focus.fullEveryHours === 0, JSON.stringify(d1));
  const mixed = S.rulesSkip({ changed: ['Art/a.fbx', 'Sim/x.cs'], cfg, owed: null, now });
  const empty = S.rulesSkip({ changed: [], cfg, owed: null, now });
  const unknown = S.rulesSkip({ changed: null, cfg, owed: null, now });
  const badOnly = S.rulesSkip({ changed: ['Sim/x.cs'], cfg: { ...cfg, focus: { ...cfg.focus, ignore: ['[unclosed'] } }, owed: null, now });
  report('W6-1: a mixed batch, an empty or unknown change list, and an invalid ignore pattern are never a skip',
    !mixed.skip && !empty.skip && !unknown.skip && !badOnly.skip, JSON.stringify({ mixed, empty, unknown, badOnly }));
  const off = S.rulesSkip({ changed: art, cfg: { ...cfg, focus: { ...cfg.focus, skipIgnoreOnly: false } }, owed: null, now });
  report('W6-1: rules.focus.skipIgnoreOnly false gives today\'s decision (no skip)', off.skip === false && off.runFull === false, JSON.stringify(off));

  // Through the gate wrapper: the debt is kept, the next code batch runs full, only a green full run pays it.
  const rt = newRoot('skip');
  const calls = [];
  let answer = { ran: true, kept: [], dropped: [], mode: 'full', green: 'abc' };
  const gate = (o) => { calls.push({ full: Boolean(o.full) }); return { ...answer, kept: o.lanes }; };
  let changed = art;
  const wrapped = S.withRulesSkip(gate, { changedOf: () => changed, now: () => now });
  const lanes = [{ task: 'A', head: 'h1' }];
  const g1 = wrapped({ root: rt, engine: 'unity', cfg, lanes, id: 'train-1' });
  const owed1 = S.readRulesOwed(rt, 'unity');
  report('W6-1: the wrapped gate runs no rules test on an ignore-only batch and records the debt (.studio/engine/<x>-rules-owed.json)',
    calls.length === 0 && g1.skipped && g1.shards === 0 && owed1?.owe === 'full' && owed1.trains.includes('train-1')
      && fs.existsSync(path.join(rt, '.studio', 'engine', 'unity-rules-owed.json')), JSON.stringify({ g1, owed1 }));
  changed = ['Sim/x.cs'];
  answer = { ran: true, dropped: [], mode: 'full', status: 'red' };
  const g2 = wrapped({ root: rt, engine: 'unity', cfg, lanes, id: 'train-2' });
  report('W6-1: the next batch with a non-ignored path runs the FULL rules run, and a red one keeps the debt',
    calls.length === 1 && calls[0].full === true && g2.owedFull && !g2.owedPaid && S.readRulesOwed(rt, 'unity')?.owe === 'full', JSON.stringify({ calls, g2 }));
  answer = { ran: true, dropped: [], mode: 'focus', green: 'abc' };
  wrapped({ root: rt, engine: 'unity', cfg, lanes, id: 'train-3' });
  const keptByFocus = S.readRulesOwed(rt, 'unity');
  answer = { ran: true, dropped: [], mode: 'full', green: 'abc' };
  const g4 = wrapped({ root: rt, engine: 'unity', cfg, lanes, id: 'train-4' });
  report('W6-1: a green focus run does not pay the debt; only a green full run clears it',
    keptByFocus?.owe === 'full' && calls[2].full === true && g4.owedPaid === true && S.readRulesOwed(rt, 'unity') === null, JSON.stringify({ keptByFocus, g4 }));
  const g5 = wrapped({ root: rt, engine: 'unity', cfg, lanes, id: 'train-5' });
  report('W6-1: with no debt a code batch runs the gate as before (not forced full)', calls.length === 4 && calls[3].full === false && !g5.owedFull, JSON.stringify(calls));
  const rk = newRoot('kill', { rules: { focus: { skipIgnoreOnly: false } } });
  const kc = [];
  changed = art;
  const g6 = S.withRulesSkip((o) => { kc.push(o); return { ran: true, mode: 'full' }; }, { changedOf: () => changed, now: () => now })({ root: rk, engine: 'unity', cfg, lanes, id: 't' });
  report('W6-1: the kill-switch in studio/game.json restores today\'s behaviour (the gate runs, no debt)',
    kc.length === 1 && !kc[0].full && g6.ran === true && S.readRulesOwed(rk, 'unity') === null, JSON.stringify({ n: kc.length }));

  // ---- W6-2: one compile per tree ----
  const rc = newRoot('compile');
  const key = { tree: 't1', command: 'land:cmd', version: '6000.0.1f1', defines: ['B', 'A'] };
  C.noteCompileKey(rc, 'unity', { ...key, now: now - HOUR, by: 'train x' });
  const yes = () => true;
  const no = () => false;
  const hint = (o) => C.skipCompileHint({ root: rc, engine: 'unity', cfg: {}, tree: 't1', version: '6000.0.1f1', defines: ['A', 'B'], now, honours: yes, ...o });
  const h1 = hint({});
  const tune = JSON.parse(C.tuneWithHints({ x: 1 }, h1.hints));
  report('W6-2: a green compile of exactly (tree, version, defines) within 6 h puts run.skipCompile in STUDIO_ENGINE_TUNE when the echo honours it',
    h1.hints.skipCompile === true && tune.run?.skipCompile === true && tune.x === 1, JSON.stringify({ h1, tune }));
  const cases = {
    older: hint({ now: now + 6 * HOUR }),
    otherTree: hint({ tree: 't2' }),
    otherDefines: hint({ defines: ['A'] }),
    otherVersion: hint({ version: '6000.0.2f1' }),
    noEcho: hint({ honours: no }),
    off: hint({ cfg: { compileReuse: false } }),
  };
  C.noteCompileKey(rc, 'unity', { tree: 't3', command: 'land:cmd', version: '6000.0.1f1', defines: ['A', 'B'], status: 'red', now });
  cases.red = hint({ tree: 't3' });
  const plain = path.join(rc, '.studio', 'engine', 'unity-compiled.json');
  fs.writeFileSync(plain, JSON.stringify([...JSON.parse(fs.readFileSync(plain, 'utf8')), { tree: 't4', command: 'land:cmd', status: 'pass', at: new Date(now).toISOString() }]));
  cases.noKey = hint({ tree: 't4' });
  const bad = Object.entries(cases).filter(([, v]) => v.hints.skipCompile).map(([k]) => k);
  report('W6-2: an older record, another tree, other defines or version, a red record, a keyless record, no echo, or the switch off: no skip',
    bad.length === 0, `skipped wrongly: ${bad.join(', ')}`);
  const echoRoot = newRoot('echo');
  C.noteCompileKey(echoRoot, 'unity', { ...key, now });
  const plainEcho = C.skipCompileHint({ root: echoRoot, engine: 'unity', tree: 't1', version: key.version, defines: key.defines, now });
  L.recordEcho(echoRoot, 'unity', L.contractLine(['run.skipCompile']), { now });
  const realEcho = C.skipCompileHint({ root: echoRoot, engine: 'unity', tree: 't1', version: key.version, defines: key.defines, now });
  report('W6-2: the real contractHonours decides: no echo line, no skip; an echo listing run.skipCompile, the skip',
    !plainEcho.hints.skipCompile && realEcho.hints.skipCompile === true && L.CONTRACT.some((r) => r.name === 'run.skipCompile'), JSON.stringify({ plainEcho, realEcho }));

  const T = await imp('engine-tracks.mjs');
  const tf = T.tunePath(rc, 'unity');
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  fs.writeFileSync(tf, JSON.stringify({ values: { 'batch-flags': ['-b', '-a', '-b'] } }));
  const kn = C.compileKeyNow({ root: rc, engine: 'unity' });
  report('W6-2: the key\'s defines are the lane\'s tuned batch flags, sorted and unique', kn.defines === '-a;-b' && kn.version === '', JSON.stringify(kn));

  // ---- W6-12: the replay model on the recorded train ----
  const base = fs.existsSync(path.join(dir, 'studio', 'handoff', 'replay')) ? dir : (root || process.env.UNIT_ROOT || dir);
  const rec = JSON.parse(fs.readFileSync(path.join(base, 'studio', 'handoff', 'replay', 'train-121705.json'), 'utf8'));
  const all = Object.fromEntries(R.FEATURES.map((f) => [f, true]));
  const full = R.replayTrain(rec, rec.measured, all);
  report('W6-12: with every feature on the recorded train takes <= 45 min, and every feature states its assumption',
    full.minutes <= 45 && R.FEATURES.every((f) => full.assumptions.some((a) => a.feature === f && a.says.length > 20)), JSON.stringify(full).slice(0, 900));
  const none = R.replayTrain(rec, rec.measured, {});
  report('W6-12: with no feature on it gives the recorded 117.6', none.minutes === 117.6, String(none.minutes));
  const off1 = R.FEATURES.map((f) => {
    const one = R.replayTrain(rec, rec.measured, { [f]: true });
    const a = one.assumptions.find((x) => x.feature === f);
    const moved = Math.round((117.6 - one.minutes) * 100) / 100;
    return { f, ok: Boolean(a) && moved === a.saves && a.says.includes(`-${a.saves.toFixed(2)} min`), moved, saves: a?.saves };
  });
  report('W6-12: each single feature moves the total by exactly the minutes its assumption states',
    off1.every((x) => x.ok) && off1.filter((x) => x.saves > 0).length >= 4, JSON.stringify(off1));
}
