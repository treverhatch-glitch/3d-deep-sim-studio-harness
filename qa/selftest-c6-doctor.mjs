/**
 * qa/selftest-c6-doctor.mjs — the land-contract table and the features doctor: the table's shape, the echo line, what the
 * land script is told against what the harness sends (a structural check), the doctor's rules on hand-made evidence, the
 * frozen B6 evidence, the evidence gatherer on a fake studio, and the digest. No child process, no network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function selftestC6Doctor({ dir, report, tmpRoot }) {
  const contract = await import(pathToFileURL(path.join(dir, 'harness', 'land-contract.mjs')).href);
  const doc = await import(pathToFileURL(path.join(dir, 'harness', 'features-doctor.mjs')).href);
  const { CONTRACT, CONTRACT_VERSION, contractHints, contractLine, parseEcho, hintsIgnored, contractGaps } = contract;
  const { FEATURES, doctorScan, gatherEvidence, doctorDigestLines } = doc;
  const names = CONTRACT.map((r) => r.name);

  // 1. The table: unique names, a sentence per row, version 1, and the four hints the doctor's audit depends on.
  const four = ['STUDIO_DEV_SPEED', 'STUDIO_EDITOR_SERVICE', 'STUDIO_LAND_KNOWN_RED', 'STUDIO_LAND_VERIFIED'];
  report('C6 contract: unique STUDIO_ names, a what on every row, CONTRACT_VERSION 1, the four unread hints',
    new Set(names).size === names.length
      && CONTRACT.every((r) => typeof r.what === 'string' && r.what.length > 20 && r.since === 1)
      && CONTRACT_VERSION === 1 && four.every((h) => names.includes(h)),
    JSON.stringify({ dup: names.length - new Set(names).size, v: CONTRACT_VERSION }));

  // 2. The echo line round-trips; the last line wins; none gives null.
  const line = contractLine(['STUDIO_LAND_PROBE', 'STUDIO_DEV_SPEED']);
  const two = `${contractLine(['HINT_A'])}\nnoise\n${line}\n`;
  const e1 = parseEcho(two);
  report('C6 contract: contractLine sorts its names, and parseEcho takes the last honours line (null when there is none)',
    line === '[land-contract] honours v1: STUDIO_DEV_SPEED, STUDIO_LAND_PROBE' && e1?.version === 1
      && JSON.stringify(e1.honoured) === '["STUDIO_DEV_SPEED","STUDIO_LAND_PROBE"]' && parseEcho('nothing here') === null,
    JSON.stringify(e1));

  // 3. hintsIgnored: no echo ignores every sent name; an echo that honours two of three leaves the third.
  const sent = ['HINT_A', 'HINT_B', 'HINT_C'];
  const all = hintsIgnored({ sent, echo: null });
  const third = hintsIgnored({ sent, echo: { version: 1, honoured: ['HINT_A', 'HINT_B'] } });
  report('C6 contract: hintsIgnored with no echo gives every sent name; an echo honouring two of three leaves the third',
    JSON.stringify(all) === JSON.stringify(sent) && JSON.stringify(third) === '["HINT_C"]', JSON.stringify({ all, third }));

  // 4. Structural: every STUDIO_ name the train or the two-phase land stages put into a land command is in the table, for the
  //    families that are land-script hints by definition (the LAND, PLAY and RULES families).
  const sets = new Set();
  for (const f of ['harness/unity-train.mjs', 'harness/two-phase.mjs']) {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of text.matchAll(/landEnv\.([A-Z0-9_]+)\s*=/g)) sets.add(m[1]);
    for (const m of text.matchAll(/set\.(STUDIO_[A-Z0-9_]+)\s*=/g)) sets.add(m[1]);
    for (const m of text.matchAll(/set = \{ (STUDIO_[A-Z0-9_]+)/g)) sets.add(m[1]);
    for (const l of text.split('\n')) {
      if (!/(landEnv|compileEnv|const e) = \{/.test(l)) continue;
      for (const m of l.matchAll(/(STUDIO_[A-Z0-9_]+)(?=\s*:)/g)) sets.add(m[1]);
    }
  }
  const family = [...sets].filter((n) => /^STUDIO_(LAND_|PLAY_|RULES_)/.test(n));
  const gaps = contractGaps({ sets: family });
  report('C6 contract: every name of the LAND, PLAY and RULES families the train sets for a land command is in the table',
    gaps.length === 0, `gaps: ${gaps.join(', ') || 'none'} (of ${family.length} family names set by runner code)`);

  // 5. doctorScan on hand-made evidence.
  const ev = (n, o) => ({ n, logLines: 0, eventRows: 0, samples: [], ...o });
  const base = FEATURES.map((f) => ev(f.n));
  const put = (list, n, o) => list.map((x) => (x.n === n ? { ...x, ...o } : x));
  let feats = put(base, 5, { logLines: 3, samples: [{ where: 'a.out.log:1', text: 'a line that shows nothing' }] });
  const unread = doctorScan({ engine: 'unity', features: feats, scriptReads: [], contractEcho: null })
    .rows.find((r) => r.n === 5);
  const zero = doctorScan({ engine: 'unity', features: base, scriptReads: ['STUDIO_DEV_SPEED'], contractEcho: null })
    .rows.find((r) => r.n === 10);
  feats = put(base, 2, { logLines: 4, samples: [{ where: 'b.out.log:9', text: 'the target alone: STUDIO_LAND_PROBE=1 ran' }] });
  const inEff = doctorScan({ engine: 'unity', features: feats, scriptReads: ['STUDIO_LAND_PROBE'], contractEcho: null })
    .rows.find((r) => r.n === 2);
  feats = put(base, 1, { logLines: 2, samples: [
    { where: 'c.out.log:1', text: 'the run ended at its first failure' }, { where: 'c.out.log:2', text: 'early stop is off' }] });
  const both = doctorScan({ engine: 'unity', features: feats, scriptReads: [], contractEcho: null }).rows.find((r) => r.n === 1);
  const scan5 = doctorScan({ engine: 'unity', features: base, scriptReads: [], contractEcho: null });
  report('C6 doctor: unread hint and zero lines are NOT_IN_EFFECT; in-effect sample is IN_EFFECT quoted; both kinds'
    + ' is PARTIAL; 14 rows in order',
    unread.status === 'NOT_IN_EFFECT' && unread.evidence.includes('STUDIO_DEV_SPEED')
      && zero.status === 'NOT_IN_EFFECT' && /0 log lines/.test(zero.evidence)
      && inEff.status === 'IN_EFFECT' && inEff.evidence.includes('STUDIO_LAND_PROBE=1')
      && both.status === 'PARTIAL' && scan5.rows.length === 14
      && scan5.rows.every((r, i) => r.n === i + 1 && r.evidence.length > 0),
    JSON.stringify({ unread, zero, inEff, both }));

  // 5b. eventsProve: its own event rows prove it fired (IN_EFFECT at least as many rows as log lines, else PARTIAL), with the
  //     earlier "is off" line quoted. Without eventsProve the same kind of evidence is NOT_IN_EFFECT by the not-in-effect rule.
  const offSample = [{ where: 'd.out.log:3', text: 'early stop is off (a red run goes on to its end)' }];
  const row1 = (o) => doctorScan({ engine: 'unity', features: put(base, 1, o), scriptReads: [], contractEcho: null })
    .rows.find((r) => r.n === 1);
  const ep10 = row1({ logLines: 4, eventRows: 10, samples: offSample });
  const ep2 = row1({ logLines: 9, eventRows: 2, samples: offSample });
  const noEp = doctorScan({ engine: 'unity', features: put(base, 9, { logLines: 4, eventRows: 10,
    samples: [{ where: 'd.out.log:3', text: 'two land runs at once are on, not used' }] }), scriptReads: [], contractEcho: null })
    .rows.find((r) => r.n === 9);
  report('C6 doctor: eventsProve: own rows >= log lines is IN_EFFECT quoting rows and earlier line; fewer is PARTIAL; '
    + 'without eventsProve, NOT_IN_EFFECT',
    ep10.status === 'IN_EFFECT' && ep10.evidence.includes('10 event row(s)') && ep10.evidence.includes('earlier: d.out.log:3')
      && ep2.status === 'PARTIAL' && noEp.status === 'NOT_IN_EFFECT' && /not used/.test(noEp.evidence),
    JSON.stringify({ ep10, ep2, noEp }));
  const withProve = FEATURES.filter((f) => f.eventsProve).map((f) => f.n);
  report('C6 doctor: only feature 1 has eventsProve, and every feature names its events as a list',
    JSON.stringify(withProve) === '[1]' && FEATURES.every((f) => Array.isArray(f.events)), JSON.stringify(withProve));
  const docSrc = fs.readFileSync(path.join(dir, 'harness', 'features-doctor.mjs'), 'utf8')
    .replace(/export const FEATURES = Object\.freeze\(\[[\s\S]*?\]\);/, '');
  const literalCmp = docSrc.match(/\bn\s*(===?|!==?|==)\s*\d/g) || [];
  report('C6 doctor: no code path compares a feature number to a literal outside the FEATURES table',
    literalCmp.length === 0, `found: ${literalCmp.join(', ')}`);

  // 6. An echo that honours a feature's hint: rule (a) no longer applies to it.
  const echo = parseEcho(contractLine(['STUDIO_DEV_SPEED']));
  const honoured = doctorScan({ engine: 'unity', features: base, scriptReads: [], contractEcho: echo })
    .rows.find((r) => r.n === 5);
  report('C6 doctor: with an echo that honours the hint, the unread-hint rule no longer applies to that feature',
    honoured.evidence !== 'the land script never reads STUDIO_DEV_SPEED' && honoured.status === 'NOT_IN_EFFECT',
    JSON.stringify(honoured));

  // 7. The frozen B6 evidence (bench/ is not copied into the unit copy: read it from the repo under test).
  const evPath = [path.join(dir, 'bench', 'frozen', 'B6', 'evidence.json'),
    path.join(process.env.UNIT_ROOT || '', 'bench', 'frozen', 'B6', 'evidence.json')].find((p) => fs.existsSync(p));
  if (!evPath) {
    report('C6 doctor: the frozen B6 evidence gives the six graded verdicts', false, 'bench/frozen/B6/evidence.json not found');
  } else {
    const frozen = JSON.parse(fs.readFileSync(evPath, 'utf8'));
    const scan = doctorScan({ engine: frozen.engine, features: frozen.features,
      scriptReads: Object.keys(frozen.landScript.studioEnvRead), contractEcho: frozen.contractEcho });
    const want = { 1: 'IN_EFFECT', 5: 'NOT_IN_EFFECT', 7: 'NOT_IN_EFFECT', 9: 'NOT_IN_EFFECT',
      10: 'NOT_IN_EFFECT', 11: 'IN_EFFECT' };
    const got = Object.fromEntries(Object.keys(want).map((n) => [n, scan.rows.find((r) => r.n === Number(n))?.status]));
    report('C6 doctor: the frozen B6 evidence gives the six graded verdicts', JSON.stringify(got) === JSON.stringify(want),
      `want ${JSON.stringify(want)} got ${JSON.stringify(got)}; #1 evidence: ${scan.rows[0].evidence}`);
  }

  // 8. gatherEvidence on a fake studio: counts and file:line samples; no folder gives zeros.
  const root = path.join(tmpRoot, `c6-studio-${process.pid}`);
  const runs = path.join(root, '.studio', 'train', 'runs');
  fs.mkdirSync(runs, { recursive: true });
  const aLines = ['start', 'the target alone: x (STUDIO_LAND_PROBE=1)', 'plain', 'the target alone again', ''];
  fs.writeFileSync(path.join(runs, 'a.out.log'), aLines.join('\n'));
  fs.writeFileSync(path.join(runs, 'b.out.log'), ['x', 'the target alone: y', ''].join('\n'));
  const g = gatherEvidence({ root, engine: 'unity', events: [] });
  const f2 = g.features.find((f) => f.n === 11);
  const sampleOk = f2.samples.length === 2 && /^a\.out\.log:2$/.test(f2.samples[0].where)
    && /^b\.out\.log:2$/.test(f2.samples[1].where);
  const emptyRoot = path.join(tmpRoot, `c6-empty-${process.pid}`);
  fs.mkdirSync(emptyRoot, { recursive: true });
  const z = gatherEvidence({ root: emptyRoot, engine: 'unity', events: [] });
  report('C6 doctor: gatherEvidence counts matching log lines, keeps first and last sample as file:line; no folder: zeros',
    f2.logLines === 3 && sampleOk && z.logs === 0
      && z.features.every((f) => f.logLines === 0 && f.eventRows === 0 && f.samples.length === 0),
    JSON.stringify({ logLines: f2.logLines, samples: f2.samples, zero: z.logs }));

  // 8b. Event rows count by their own types only: a feature with eventsProve counts its typed rows (first_red and an
  //     engine.land row with meta.early), and a feature without events counts none, whatever the text says.
  const now = new Date().toISOString();
  const typed = [
    { ts: now, type: 'engine.land.first_red', meta: {} },
    { ts: now, type: 'engine.land', meta: { early: { savedMin: 3 } } },
    { ts: now, type: 'engine.land', meta: {} },
    { ts: now, type: 'agent.info', msg: 'ended at its first failure, the target alone' },
  ];
  const g2 = gatherEvidence({ root, engine: 'unity', events: typed });
  const typed1 = g2.features.find((f) => f.n === 1);
  const typed11 = g2.features.find((f) => f.n === 11);
  report('C6 doctor: gatherEvidence counts event rows by their own types only (feature 1: 2 rows; feature 11: 0)',
    typed1.eventRows === 2 && typed11.eventRows === 0,
    JSON.stringify({ f1: typed1.eventRows, f11: typed11.eventRows }));

  // 9. The digest: at most three lines.
  const lines = doctorDigestLines(scan5);
  report('C6 doctor: doctorDigestLines gives at most three short lines',
    lines.length >= 1 && lines.length <= 3 && lines.every((l) => l.length < 200),
    JSON.stringify(lines));

  // 10. No task id and no game name in the patterns or the table.
  const gameDir = path.join(dir, 'game');
  const gameNames = fs.existsSync(gameDir) ? fs.readdirSync(gameDir).filter((x) => !x.startsWith('.')) : [];
  const texts = [...FEATURES.flatMap((f) => [...f.inEffect, ...f.notInEffect]), ...CONTRACT.map((r) => `${r.name} ${r.what}`)];
  const bad = texts.filter((t) => /\bT-\d+\b/.test(t) || gameNames.some((g) => new RegExp(`\\b${g}\\b`, 'i').test(t)));
  report('C6 doctor: no pattern and no table row names a task id or a game', bad.length === 0,
    `offending: ${bad.slice(0, 3).join(' | ')}; game folders checked: ${gameNames.length}`);

  // The hints the table gives one engine: its own rows and the engine-free ones.
  report('C6 contract: contractHints gives the engine-free rows and the rows of that engine only',
    contractHints({ engine: 'unity' }).some((r) => r.name === 'STUDIO_UNITY_GRAPHICS_SPLIT')
      && !contractHints({ engine: 'godot' }).some((r) => r.name === 'STUDIO_UNITY_GRAPHICS_SPLIT')
      && contractHints({ engine: 'godot' }).some((r) => r.name === 'STUDIO_LAND_PROBE'));
}
