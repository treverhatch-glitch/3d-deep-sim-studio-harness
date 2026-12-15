/**
 * qa/selftest-c6-cartridge.mjs — the hashed cartridge's checks (harness/play-cartridge.mjs): the test key, the change
 * certificate, the deterministic sample, the train verdict, the result store and the backtest, plus the CLI's backtest.
 * No browser and no engine: every check runs on plain inputs under tmpRoot.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (xs) => [...xs].sort();

function walk(root) {
  const out = [];
  const go = (d) => {
    for (const name of fs.readdirSync(d).sort()) {
      const p = path.join(d, name);
      out.push(path.relative(root, p) + (fs.statSync(p).isDirectory() ? '/' : ''));
      if (fs.statSync(p).isDirectory()) go(p);
    }
  };
  if (fs.existsSync(root)) go(root);
  return out;
}

export async function selftestC6Cartridge({ dir, report, tmpRoot }) {
  const file = path.join(dir, 'harness', 'play-cartridge.mjs');
  const m = await import(pathToFileURL(file).href);
  const closure = [{ path: 'src/a.ts', hash: 'h1' }, { path: 'src/b.ts', hash: 'h2' }];
  const assets = [{ path: 'art/x.png', hash: 'a1' }];
  const env = { LANG: 'en', MODE: 'fast' };
  const base = { test: 'T1', closure, assets, seed: 's1', env };
  const k0 = m.testKey(base);

  // testKey (1)-(6)
  const reordered = m.testKey({
    test: 'T1', closure: [...closure].reverse(), assets, seed: 's1', env: { MODE: 'fast', LANG: 'en' },
  });
  report('C6 cartridge: testKey is stable when the closure, assets and env keys are given in another order', reordered === k0, `${reordered} vs ${k0}`);
  const k2 = m.testKey({ ...base, closure: [{ path: 'src/a.ts', hash: 'CHANGED' }, closure[1]] });
  report('C6 cartridge: testKey changes when one closure hash changes', k2 !== k0, k2);
  const k3 = m.testKey({ ...base, assets: [...assets, { path: 'art/new.png', hash: 'a2' }] });
  report('C6 cartridge: testKey changes when an asset file is added', k3 !== k0, k3);
  const k4 = m.testKey({ ...base, seed: 's2' });
  report('C6 cartridge: testKey changes when the seed changes', k4 !== k0, k4);
  const k5 = m.testKey({ ...base, env: { ...env, MODE: 'slow' } });
  report('C6 cartridge: testKey changes when an env value changes', k5 !== k0, k5);
  const k6 = m.testKey({ ...base, test: 'T2' });
  report('C6 cartridge: two tests with the same inputs get different keys', k6 !== k0, k6);

  // certificate (7)-(11)
  const keys = { A: 'kA', B: 'kB2', C: 'kC', D: 'kD' };
  const store = {
    A: { key: 'kA', status: 'pass', at: 't', runs: 1 },
    B: { key: 'kB1', status: 'pass', at: 't', runs: 1 },
    D: { key: 'kD', status: 'fail', at: 't', runs: 1 },
  };
  const cert = m.certificate({ tests: ['D', 'C', 'B', 'A'], store, keys });
  report('C6 cartridge: a stored pass with an unchanged key is certified', cert.certified.includes('A'), JSON.stringify(cert));
  report('C6 cartridge: a stored pass whose key changed is reported changed', cert.changed.includes('B') && !cert.certified.includes('B'), JSON.stringify(cert));
  report('C6 cartridge: a test with no stored entry is unknown', cert.unknown.includes('C'), JSON.stringify(cert));
  report('C6 cartridge: a stored fail with an unchanged key is not certified', !cert.certified.includes('D') && cert.unknown.includes('D'), JSON.stringify(cert));
  const parts = [...cert.certified, ...cert.changed, ...cert.unknown];
  const partitioned = same(sorted(parts), sorted(['A', 'B', 'C', 'D']))
    && same(cert.certified, sorted(cert.certified)) && same(cert.changed, sorted(cert.changed)) && same(cert.unknown, sorted(cert.unknown));
  report('C6 cartridge: certificate outputs are sorted and partition the input tests', partitioned, JSON.stringify(cert));

  // sampleOf (12)-(16)
  const names20 = Array.from({ length: 20 }, (_, i) => `Test${String(i + 1).padStart(2, '0')}`);
  const s20 = m.sampleOf({ certified: names20, seed: 'fable-bench-1215', rate: 0.1 });
  report('C6 cartridge: sampleOf takes 2 of 20 at rate 0.1', s20.length === 2, JSON.stringify(s20));
  const shuffled = [...names20].reverse();
  report('C6 cartridge: the same seed with shuffled input gives the same sample', same(m.sampleOf({ certified: shuffled, seed: 'fable-bench-1215' }), s20)
    && same(m.sampleOf({ certified: shuffled, seed: 'fable-bench-1215' }), m.sampleOf({ certified: names20, seed: 'fable-bench-1215' })), '');
  report('C6 cartridge: every sampled name is one of the certified names', s20.every((n) => names20.includes(n)), JSON.stringify(s20));
  const n0 = m.sampleOf({ certified: [], seed: 'x' });
  const n3 = m.sampleOf({ certified: ['a', 'b', 'c'], seed: 'x' });
  report('C6 cartridge: an empty set samples nothing and 3 names sample 1', n0.length === 0 && n3.length === 1, `${JSON.stringify(n0)} ${JSON.stringify(n3)}`);
  const many = Array.from({ length: 200 }, (_, i) => `N${i}`);
  const sa = m.sampleOf({ certified: many, seed: 'seed-a' });
  const sb = m.sampleOf({ certified: many, seed: 'seed-b' });
  report('C6 cartridge: two different seeds over 200 names give different samples', !same(sa, sb), `${sa.length} ${sb.length}`);

  // trainVerdict (17)-(20)
  const cert20 = [...names20];
  const allPass = Object.fromEntries(s20.map((n) => [n, 'pass']));
  const v1 = m.trainVerdict({ certified: cert20, sample: s20, rerun: allPass });
  report('C6 cartridge: when every sampled test passes the verdict is skip with all certified tests and no invalidation',
    v1.verdict === 'skip' && same(v1.skip, cert20) && v1.invalidate === false, JSON.stringify({ ...v1, skip: v1.skip.length }));
  const v2 = m.trainVerdict({ certified: cert20, sample: s20, rerun: { [s20[0]]: 'fail', [s20[1]]: 'pass' } });
  report('C6 cartridge: one failing sampled test gives run-all, invalidate, and an empty skip list',
    v2.verdict === 'run-all' && v2.invalidate === true && v2.skip.length === 0, JSON.stringify(v2));
  const v3 = m.trainVerdict({ certified: cert20, sample: s20, rerun: { [s20[0]]: 'pass' } });
  report('C6 cartridge: a sampled test with no re-run result counts as unsound', v3.verdict === 'run-all' && v3.unsound.includes(s20[1]), JSON.stringify(v3));
  const v4 = m.trainVerdict({ certified: cert20, sample: [], rerun: {} });
  report('C6 cartridge: certified tests with an empty sample give run-all (no proof)', v4.verdict === 'run-all' && v4.invalidate === true, JSON.stringify(v4));
  report('C6 cartridge: a single unsound test is said to be over 1% on a 10% sample', /over 1%/.test(v2.why), v2.why);

  // recordResults and the store (21)-(22)
  const storeIn = { A: { key: 'kA', status: 'pass', at: 't0', runs: 1 } };
  const snapshot = JSON.stringify(storeIn);
  const storeOut = m.recordResults({ store: storeIn, results: [{ test: 'A', status: 'fail' }], keys: { A: 'kA' }, at: 't1' });
  const certAfter = m.certificate({ tests: ['A'], store: storeOut, keys: { A: 'kA' } });
  report('C6 cartridge: a failed result is stored as fail, so it is not certified afterwards, and runs counts up',
    storeOut.A.status === 'fail' && storeOut.A.runs === 2 && certAfter.certified.length === 0, JSON.stringify(storeOut));
  report('C6 cartridge: recordResults does not mutate its input store', JSON.stringify(storeIn) === snapshot, JSON.stringify(storeIn));

  const root = path.join(tmpRoot, `c6-store-${process.pid}`);
  fs.mkdirSync(root, { recursive: true });
  const written = { T1: { key: 'k1', status: 'pass', at: 't', runs: 3 } };
  m.writeStore(root, 'unity', written);
  const back = m.readStore(root, 'unity');
  const inv = (m.invalidateStore(root, 'unity', 'bad sample'), m.readStore(root, 'unity'));
  const invalidated = Object.keys(inv).filter((k) => k !== '_meta').length === 0 && inv._meta?.why === 'bad sample';
  const badFile = m.storeFile(root, 'unity');
  fs.writeFileSync(badFile, '{not json');
  const corrupt = m.readStore(root, 'unity');
  report('C6 cartridge: a store writes, reads back, is emptied by invalidateStore keeping the reason, and a corrupt file reads as empty',
    same(back, written) && invalidated && same(corrupt, {}), JSON.stringify({ back, inv, corrupt }));

  // backtest (23)-(24)
  const trainA = { id: 'T-a', keys: { p: 'k1', q: 'k2', r: 'k3', s: 'k4' }, results: { p: 'pass', q: 'pass', r: 'pass', s: 'pass' } };
  const bt1 = m.backtest({ history: [trainA, { ...trainA, id: 'T-b' }, { ...trainA, id: 'T-c' }] });
  report('C6 cartridge: three unchanged trains: the 2nd and 3rd skip everything, hit rate 2/3, no unsound skips',
    bt1.wouldSkip === 8 && bt1.tests === 12 && Math.abs(bt1.hitRate - 0.667) < 0.001 && bt1.unsound === 0, JSON.stringify(bt1));
  const bt2 = m.backtest({ history: [trainA, { id: 'T-b', keys: trainA.keys, results: { p: 'fail', q: 'pass', r: 'pass', s: 'pass' } }] });
  report('C6 cartridge: a certified test that fails in a train is counted unsound, and the rates say so',
    bt2.unsound === 1 && bt2.sound === 3 && bt2.wouldSkip === 4 && bt2.unsoundRate === 0.25 && bt2.hitRate === 0.5, JSON.stringify(bt2));

  // recordHook: missing keys are said, and a bad root never throws (extra)
  const noKey = m.recordHook({ root, engine: 'unity', results: [{ test: 'T1', status: 'pass' }] });
  report('C6 cartridge: the record hook without keys records nothing and says MISSING TELEMETRY',
    noKey.ok === false && noKey.recorded === 0 && /MISSING TELEMETRY: no test keys for this run/.test(noKey.why), JSON.stringify(noKey));

  // CLI backtest (25): prints the hit rate and writes no file under the root
  const hist = path.join(tmpRoot, `c6-history-${process.pid}.json`);
  fs.writeFileSync(hist, JSON.stringify({ history: [trainA, { ...trainA, id: 'T-b' }, { ...trainA, id: 'T-c' }] }));
  const cliRoot = path.join(tmpRoot, `c6-cli-root-${process.pid}`);
  fs.mkdirSync(cliRoot, { recursive: true });
  const before = walk(cliRoot);
  const r = spawnSync(process.execPath, [file, 'backtest', '--engine', 'unity', '--history', hist], {
    cwd: cliRoot, encoding: 'utf8', windowsHide: true,
  });
  const after = walk(cliRoot);
  report('C6 cartridge: the CLI backtest prints the hit rate and the no-saving sentence, and writes no file under the root',
    r.status === 0 && /hit rate 0\.667/.test(r.stdout) && /no saving is claimed beyond it/.test(r.stdout) && same(before, after),
    `${r.status} ${r.stdout} ${r.stderr} ${JSON.stringify(before)} ${JSON.stringify(after)}`);
}
