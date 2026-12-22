#!/usr/bin/env node
/**
 * qa/verify-pipe-media.mjs — the asset and audio pipelines at task done, through harness/done-gates.mjs gatesAtDone with
 * task.mjs's own assetGateAtDone, in a temp studio: the order, the evidence rule, collect-all, forced closes, and that the
 * answer is never a Promise. The real `task done` is in qa/pipeline-probes/{asset,audio}.mjs.
 *   node qa/verify-pipe-media.mjs [--root <checkout>]      exit 0 only when every check passes
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mediaStudio, png } from './pipeline-probes/asset.mjs';
import { tone } from './pipeline-probes/audio.mjs';
import { classifyLicence } from '../harness/asset-gate.mjs';

const at = process.argv.indexOf('--root');
const ROOT = at > 0 ? path.resolve(process.argv[at + 1]) : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const J = (x) => JSON.stringify(x);
let n = 0;
let passed = 0;
const failedIds = [];
function ok(id, what, good, detail = '') {
  n += 1;
  if (good) passed += 1; else failedIds.push(id);
  console.log(good ? `PASS ${id}: ${what}` : `FAIL ${id}: ${what} -> ${String(detail).slice(0, 1500)}`);
}

const DRIVER = `import { assetGateForTest } from './harness/task.mjs';
import { gatesAtDone } from './harness/done-gates.mjs';
const [id, o] = [process.argv[2], JSON.parse(process.argv[3])];
const asset = o.promise ? async () => null : assetGateForTest;
let out;
try {
  const r = gatesAtDone({ id, role: 'asset-3d', title: 'Plan it' }, { agent: 'maker', ...o, asset });
  out = { thenable: typeof r?.then === 'function', error: r?.error || null, message: r?.message || '', blocked: Boolean(r) };
} catch (err) { out = { threw: err.message }; }
console.log('RESULT ' + JSON.stringify(out));
`;
const STAMP = { status: 'passed', rules: [] };
const LOCK_ID = 'style-lock-abc123';
const LOCK = { lookRubricId: LOCK_ID, styleLock: { frames: [{ file: 'studio/look/frame.png' }] } };

/** A studio with one started task, and gate(o): gatesAtDone on it, with the records it left. */
function studio(game = {}) {
  const s = mediaStudio(ROOT, game);
  s.write('drive.mjs', DRIVER);
  fs.appendFileSync(path.join(s.dir, 'harness', 'task.mjs'), '\nexport { assetGateAtDone as assetGateForTest };\n');
  s.write('studio/look/frame.png', png(8, 8));
  s.commit('driver');
  const id = s.add('media', 'maker');
  const gate = (o = {}, env = {}) => {
    const r = s.node(['drive.mjs', id, J(o)], env);
    const line = r.text.split('\n').find((l) => l.startsWith('RESULT '));
    return { ...(line ? JSON.parse(line.slice(7)) : { threw: r.text.slice(-800) }), text: r.text, asset: s.record('asset', id), audio: s.record('audio', id) };
  };
  const row = (file, more) => ({ id: 'A-1', file, use: 'game', licence: 'own work', ...more });
  const rows = (...list) => s.json('studio/assets/manifest.json', { assets: list });
  const forget = () => fs.rmSync(path.join(s.dir, '.studio', 'records'), { recursive: true, force: true });
  return { ...s, id, gate, row, rows, forget };
}
const stageOf = (rec, id) => rec?.stages?.find((x) => x.id === id);
const sync = (g) => g.thenable === false;

function assetChecks() {
  const s = studio();
  const none = s.gate();
  ok('ASSET-NONE', 'a change with no asset or sound file is let through and leaves no record', sync(none) && !none.blocked && !none.asset && !none.audio, J(none));
  const file = s.write('assets/tex/wall.png', png(64, 64));
  const noRow = s.gate();
  ok('ASSET-ROW', 'a PNG with no ledger row is refused, in a game with no assets block and off the asset track, and the record says fail',
    sync(noRow) && noRow.error === 'asset-gate' && /FAIL licence assets\/tex\/wall\.png/.test(noRow.message) && noRow.asset?.verdict === 'fail', J(noRow));
  ok('ASSET-ORDER', 'the record has the stages in the plan\'s order',
    J(noRow.asset?.stages.map((x) => x.id)) === J(['select', 'style-lock', 'intake', 'class-budgets', 'gate', 'evidence', 'catalog', 'outputs']), J(noRow.asset?.stages));
  s.rows(s.row(file, {}));
  const old = s.gate();
  ok('EVIDENCE-LEGACY', 'a row from before intake existed passes with the warning "no evidence recorded"',
    !old.blocked && old.asset?.verdict === 'pass' && /no evidence recorded \(source\)/.test(J(stageOf(old.asset, 'evidence')?.warn)) && /no evidence recorded/.test(old.text), J(old));
  s.rows(s.row(file, { intake: STAMP, source: '' }));
  const noSource = s.gate();
  ok('EVIDENCE-SOURCE', 'a new row that does not say where the file came from fails, with the field named',
    noSource.error === 'asset-gate' && /FAIL evidence assets\/tex\/wall\.png: no source:/.test(noSource.message) && noSource.asset?.verdict === 'fail', J(noSource));
  s.rows(s.row(file, { intake: STAMP, licence: 'generated (x)', generated: { tool: 'x', terms: '' } }));
  const noTerms = s.gate();
  ok('EVIDENCE-TERMS', 'an AI-made file with no terms fails, with the field named', /no generation terms:/.test(noTerms.message), J(noTerms));
  s.write('assets/tex/broken.png', Buffer.from('not a picture'));
  s.rows(s.row(file, { intake: STAMP, source: 'made here' }));
  const two = s.gate();
  ok('ASSET-COLLECT', 'one refusal tells the intake problem and the licence problem of a file',
    /FAIL intake assets\/tex\/broken\.png: failed intake \(texture-header\)/.test(two.message) && /FAIL licence assets\/tex\/broken\.png/.test(two.message), J(two));
  s.end();
}

function lockChecks() {
  const s = studio({ visual: LOCK });
  const file = s.write('assets/tex/wall.png', png(64, 64));
  s.rows(s.row(file, { intake: STAMP, source: 'made by the asset factory', provenance: { provider: 'blender-script' } }));
  const factory = s.gate();
  ok('EVIDENCE-LOCK', 'with a style lock, a factory-made file that names no lock id fails, with the field and the id named',
    new RegExp(`no style-lock id: .*${LOCK_ID}`).test(factory.message) && factory.asset?.verdict === 'fail', J(factory));
  s.json('assets/tex/wall.asset.json', { styleLock: 'style-lock-old' });
  ok('EVIDENCE-LOCK-OLD', 'a lock id that is not the one in force fails', /made to style-lock-old/.test(s.gate().message));
  s.json('assets/tex/wall.asset.json', { styleLock: LOCK_ID });
  s.rows(s.row(file, { intake: STAMP, source: 'drawn by hand' }));
  const hand = s.gate();
  const kept = stageOf(hand.asset, 'evidence')?.data?.assets?.[0];
  ok('EVIDENCE-FULL', 'a hand-made file with full evidence passes and the record holds source, lock id and look state',
    !hand.blocked && hand.asset?.verdict === 'pass' && kept?.source === 'drawn by hand' && kept?.styleLock === LOCK_ID && /^not required/.test(kept?.lookReview), J(hand));
  s.forget();
  const quick = s.gate({ checkOnly: true });
  ok('CHECK-ONLY', 'done --check judges and writes no record', !quick.blocked && !quick.asset && /PASS 1 asset file/.test(quick.text), J(quick));
  fs.rmSync(path.join(s.dir, 'studio', 'look', 'frame.png'));
  const gone = s.gate();
  ok('LOCK-FRAME', 'a locked frame that is gone fails the style-lock stage', /FAIL style-lock studio\/look\/frame\.png/.test(gone.message), J(gone));
  s.end();
}

function audioChecks() {
  const s = studio();
  s.write('game/sfx/step.wav', tone(0.05));
  const quiet = s.gate();
  ok('AUDIO-PASS', 'a sound off its loudness target passes with a warning kept in the record, and the capture stage says why it did not run',
    sync(quiet) && !quiet.blocked && quiet.audio?.verdict === 'pass' && /loudness/.test(J(stageOf(quiet.audio, 'gate')?.warn))
      && stageOf(quiet.audio, 'capture')?.status === 'skip' && /no captured WAV/.test(stageOf(quiet.audio, 'capture')?.why), J(quiet));
  s.json('studio/audio.json', { strict: true });
  const strict = s.gate();
  ok('AUDIO-STRICT', 'the same sound fails where studio/audio.json is strict', strict.error === 'audio-gate' && strict.audio?.verdict === 'fail', J(strict));
  fs.rmSync(path.join(s.dir, 'studio', 'audio.json'));
  s.write('game/sfx/hit.wav', tone(4));
  s.write('assets/tex/wall.png', png(64, 64));
  const both = s.gate();
  const facts = JSON.parse(fs.readFileSync(path.join(s.dir, '.studio', 'handback-facts', `${s.id}.json`), 'utf8'));
  ok('MEDIA-BOTH', 'a bad asset and a clipped sound are told in one refusal, and the hand-back names both gates',
    both.blocked && /FAIL licence/.test(both.message) && /FAIL clipped/.test(both.message) && J(facts.gates.map((g) => g.id)) === J(['asset', 'audio']), J({ both, facts }));
  const shim = s.node(['--input-type=module', '-e', `const { audioGateAtDone } = await import('./harness/audio-done.mjs');
    console.log('ERR ' + audioGateAtDone({ id: '${s.id}' }, 'maker', true)?.error);`]);
  ok('AUDIO-SHIM', 'the old name audioGateAtDone answers the same and says it is deprecated', /ERR audio-gate/.test(shim.text) && /deprecated/.test(shim.text), shim.text);
  const cap = s.node(['--input-type=module', '-e', `const { captureAtLanding } = await import('./harness/pipelines/audio/core.mjs');
    const a = captureAtLanding({ files: ['game/sfx/hit.wav'] }), b = captureAtLanding({ files: ['src/x.mjs'] });
    console.log(JSON.stringify([a.ok, a.alert, b.ok, b.alert]));`]);
  ok('AUDIO-CAPTURE', 'after a landing with sound and no captured WAV the capture check is an alert, without sound it is not', cap.text.includes('[false,true,true,false]'), cap.text);
  const p = s.gate({ promise: true });
  ok('SYNC', 'an asset gate that returns a Promise is an error, not an answer', /returned a Promise/.test(p.threw || ''), J(p));
  s.end();
}

function forcedChecks() {
  const s = studio();
  s.write('assets/tex/wall.png', png(64, 64));
  s.write('game/sfx/hit.wav', tone(4));
  const open = s.gate({ force: true, reason: 'the boss wants the demo' });
  const waived = (r) => r?.verdict === 'bypassed' && r.failures.length > 0;
  ok('FORCE-OPEN', 'with no owner key enforced a forced done goes on, and both records say bypassed, by whom, why and what was waived',
    sync(open) && !open.blocked && waived(open.asset) && waived(open.audio) && open.asset.approval.kind === 'unenforced' && open.audio.approval.by === 'maker'
      && open.audio.reason === 'the boss wants the demo' && /no row in/.test(J(open.asset.failures)) && /clipped/.test(J(open.audio.failures)), J(open));
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  s.write('studio/keys/owner-ed25519.pub.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  s.commit('owner key');
  const keyFile = path.join(s.dir, '.studio', 'test-owner.pem');
  fs.writeFileSync(keyFile, privateKey.export({ type: 'pkcs8', format: 'pem' }));
  const env = { STUDIO_MAIN_CHECKOUT_ENFORCE: 'on', STUDIO_OWNER_KEY: keyFile };
  s.forget();
  const no = s.gate({ force: true, reason: 'the boss wants the demo' }, env);
  ok('FORCE-REFUSED', 'with an owner key and no approval a red is refused with the approve command, and the records say fail',
    sync(no) && no.blocked && no.message.includes(`npm run approve -- force ${s.id}`) && no.asset?.verdict === 'fail' && no.audio?.verdict === 'fail', J(no));
  const signed = s.node(['harness/approve.mjs', 'force', s.id, '--reason', 'the demo is tonight', '--by', 'pat'], env);
  const yes = s.gate({ force: true, reason: 'the boss wants the demo' }, env);
  ok('FORCE-APPROVED', 'with the owner\'s signed approval it goes on, and the records name the approval\'s file',
    sync(yes) && !yes.blocked && waived(yes.asset) && waived(yes.audio) && /studio\/approvals\//.test(yes.audio.approval.file || ''), J({ signed, yes }));
  s.end();
}

/** A model that waits for a look: a normal done files the review task, a forced one files none and records what it waived. */
function lookChecks() {
  const s = studio();
  const tasks = () => (fs.readFileSync(path.join(s.dir, '.studio', 'events.jsonl'), 'utf8').match(/Review asset /g) || []).length;
  const tri = { asset: { version: '2.0' }, buffers: [], meshes: [{ name: 'Box', primitives: [{ attributes: { POSITION: 0 } }] }],
    nodes: [{ name: 'Box', mesh: 0 }], scenes: [{ nodes: [0] }], accessors: [{ componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 1] }] };
  const file = s.json('assets/props/box.gltf', tri);
  s.write('assets/props/box.preview.png', png(64, 64));
  s.rows(s.row(file, { intake: STAMP, source: 'made here' }));
  const forced = s.gate({ force: true, reason: 'the boss wants the demo' });
  ok('FORCE-LOOK', 'a forced done files no review task, and the look nobody passed is in the record as waived',
    !forced.blocked && tasks() === 0 && forced.asset?.verdict === 'bypassed' && forced.asset.failures[0]?.stage === 'look-review', J({ forced, n: tasks() }));
  const normal = s.gate();
  ok('LOOK', 'a normal done files the review task and waits; the record says the look was not asked yet',
    normal.error === 'asset-review' && tasks() > 0 && stageOf(normal.asset, 'evidence')?.data?.assets?.[0]?.lookReview === 'not asked yet', J({ normal, n: tasks() }));
  s.end();
}

/** A licence line that names a free licence and then takes selling back is a refusal, in plain words as well as by its code. */
function licenceChecks() {
  const no = ['CC BY 4.0, not for commercial use', 'CC0 (no commercial use)', 'Royalty free, personal use only', 'MIT, noncommercial', 'CC BY-NC 4.0'];
  const yes = ['CC0', 'CC BY 4.0', 'CC BY 4.0. Commercial use allowed, no attribution removal', 'No restrictions, commercial use ok, CC0'];
  const seen = [...no, ...yes].map((l) => `${l}: ${classifyLicence(l)}`);
  ok('LICENCE-WORDS', 'terms that forbid selling block, whatever licence the line names first', no.every((l) => classifyLicence(l) === 'block')
    && yes.every((l) => classifyLicence(l) === 'allow'), seen);
}

for (const run of [licenceChecks, assetChecks, lockChecks, audioChecks, forcedChecks, lookChecks]) {
  try { run(); } catch (err) { ok(run.name, 'ran to its end', false, err.stack); }
}
console.log(`PIPE-MEDIA verify summary: ${passed}/${n} PASS`);
process.exitCode = failedIds.length ? 1 : 0;
