#!/usr/bin/env node
/**
 * qa/verify-v4-02-asset-catalog.mjs — the asset catalog (harness/pipelines/asset/catalog.mjs, harness/asset-catalog.mjs):
 * plan, stamp, verify in a temp studio with an engine project; each rule broken, named, put right and passed again; then
 * the same through a real `task done`, a lane's commit and the gate `assets`. A check whose id has "structure" reads C# as
 * text only: nothing here compiles it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { catalogAll, findAssets, planAsset, retireAsset, stampAsset } from '../harness/asset-catalog.mjs';
import settings, { entryProblems } from '../harness/config-schemas/asset-catalog.mjs';
import { sha256File, sha256Hex } from '../harness/helpers.mjs';
import {
  catalogGate,
  catalogOfChange,
  hashFile,
  laneCatalog,
  libraryText,
  readCatalog,
  verifyCatalog,
} from '../harness/pipelines/asset/catalog.mjs';
import { validateLane } from '../harness/pipelines/unity-validation/core.mjs';
import { lintUnityFiles } from '../harness/engines/unity/yaml-lint.mjs';
import { closeWith, mediaStudio, png } from './fixtures/media-studio.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.mkdtempSync(path.join(os.tmpdir(), 'verify-v402-'));
const PROJECT = 'engine/sample';
const HERO = 'Assets/Art/Characters/hero_knight_01/hero_knight_01.png';
let passed = 0;
let total = 0;
const ok = (id, good, detail = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${id}` : `FAIL ${id} -> ${typeof detail === 'string' ? detail : JSON.stringify(detail)}`.slice(0, 1600));
};
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));

/** The engine project of a studio, written through `write(rel, data)`. */
function projectIn(write) {
  write(`${PROJECT}/ProjectSettings/ProjectVersion.txt`, 'm_EditorVersion: 6000.3.26f1\n');
  write(`${PROJECT}/Assets/Game/Combat.cs`, 'class Combat {}\n');
}

function studio(name, game = {}) {
  const root = path.join(T, name);
  const at = (rel) => path.join(root, rel);
  const write = (rel, data) => {
    fs.mkdirSync(path.dirname(at(rel)), { recursive: true });
    fs.writeFileSync(at(rel), data);
    return rel;
  };
  write('studio/game.json', JSON.stringify(game));
  projectIn(write);
  const s = { root, at, write, art: (rel) => at(`${PROJECT}/${rel}`), rows: [], verify: (o = {}) => verifyCatalog({ root, ...o }) };
  s.ledger = (change) => {
    const m = json(at('studio/assets/manifest.json'));
    change(m);
    write('studio/assets/manifest.json', JSON.stringify(m, null, 2));
  };
  /** A file with an approved ledger row for its bytes. */
  s.asset = (rel, data, row = {}) => {
    write(rel, data);
    s.rows.push({ id: `A-${s.rows.length + 1}`, file: rel, use: 'game', licence: 'own work', sha256: sha256File(at(rel)), ...row });
    const was = fs.existsSync(at('studio/assets/manifest.json')) ? json(at('studio/assets/manifest.json')) : {};
    write('studio/assets/manifest.json', JSON.stringify({ ...was, assets: s.rows }));
    return rel;
  };
  return s;
}
const kinds = (r) => [...new Set(r.problems.map((p) => p.kind))].sort().join();

/** Breaks a sound studio with `harm`, expects exactly one kind of problem, mends it and expects none. */
function rule(id, s, harm, mend, kind, re = /./) {
  const before = s.verify();
  harm();
  const bad = s.verify();
  mend();
  const after = s.verify();
  ok(id, before.ok && !bad.ok && kinds(bad) === kind && bad.problems.some((p) => re.test(`${p.file} ${p.why}`)) && after.ok, {
    before: before.problems,
    bad: bad.problems,
    after: after.problems,
  });
}

function lifecycle() {
  const s = studio('main', { dimension: '2.5d', assets: { qualityPreset: 'best-graphics' } });
  const plan = planAsset(s.root, { id: 'hero_knight_01', system: 'combat', assetClass: 'hero', tags: ['player', 'playable'] });
  const lib = json(s.at('studio/asset-library.json')).assets[0];
  ok(
    'V402-01: plan seeds a planned slot with its lane, class, place and expected tests, in the library, and verify passes',
    plan.ok &&
      lib.status === 'planned' &&
      lib.sha256 === null &&
      lib.canonicalPath === HERO.replace('.png', '.prefab') &&
      lib.dimension === '2.5d' &&
      lib.tags.join() === 'player,playable,lane:combat' &&
      lib.boundTests.headlessIntake.startsWith('EditMode.Combat.') &&
      !entryProblems(lib).length &&
      s.verify().ok,
    { plan, lib },
  );
  const lost = [
    planAsset(s.root, { id: 'x', system: 'no where', assetClass: 'hero' }),
    planAsset(s.root, { id: 'x', system: 'combat', assetClass: 'king' }),
    planAsset(s.root, { id: 'X/../y', system: 'combat', assetClass: 'hero' }),
  ];
  ok(
    'V402-02: a plan with a bad system name, an unknown class or a bad id is refused',
    lost.every((r) => !r.ok) && readCatalog(s.root).entries.length === 1,
    lost,
  );

  const src = s.asset('assets/own/knight.png', png(512, 512), {
    generated: { tool: 'image-tool', model: 'm', prompt: 'a knight', terms: 'paid plan' },
  });
  const st = stampAsset(s.root, src, { id: 'hero_knight_01', seed: '42' });
  const e = st.entry || {};
  const stamp = fs.existsSync(s.at('studio/stamps/hero_knight_01.stamp.json')) ? json(s.at('studio/stamps/hero_knight_01.stamp.json')) : {};
  ok(
    'V402-03: stamp puts the file in its place, hashes the file alone, keeps the stamp outside Assets/ with the budget figures',
    st.ok &&
      e.status === 'stamped' &&
      e.canonicalPath === HERO &&
      e.sha256 === sha256Hex(png(512, 512)) &&
      stamp.sha256 === e.sha256 &&
      stamp.budget?.preset === 'best-graphics' &&
      stamp.budget.figures[HERO].maxTexturePx === 512,
    { st, stamp },
  );
  ok(
    'V402-04: its provenance comes from the ledger row',
    e.provenance?.generator === 'image-tool' &&
      e.provenance.promptHash === sha256Hex('a knight') &&
      e.provenance.seed === 42 &&
      /^\d{4}-.*Z$/.test(e.provenance.createdAt),
    e,
  );
  const under = fs
    .readdirSync(path.dirname(s.art(HERO)))
    .sort()
    .join();
  ok(
    'V402-05: plan -> stamp -> verify PASS in a tree with .meta files (its own is written, no stamp.json is under Assets/)',
    s.verify().ok &&
      under === 'hero_knight_01.png,hero_knight_01.png.meta' &&
      /^guid: [0-9a-f]{32}$/m.test(fs.readFileSync(s.art(`${HERO}.meta`), 'utf8')) &&
      !lintUnityFiles(s.at(PROJECT), [HERO, `${HERO}.meta`]).problems.length,
    { under, v: s.verify() },
  );
  return s;
}

function rules(s) {
  const good = fs.readFileSync(s.art(HERO));
  rule(
    'V402-06: one changed byte is a hash mismatch',
    s,
    () => {
      const b = Buffer.from(good);
      b[30] ^= 1;
      fs.writeFileSync(s.art(HERO), b);
    },
    () => fs.writeFileSync(s.art(HERO), good),
    'drift',
    /hero_knight_01\.png its SHA-256/,
  );
  const loose = 'Assets/Art/Props/crate.png';
  rule(
    'V402-07: an uncataloged file is an orphan',
    s,
    () => s.write(`${PROJECT}/${loose}`, png(8, 8)),
    () => fs.rmSync(s.art(loose)),
    'orphan',
    /crate\.png/,
  );
  for (const f of ['Assets/Art/Characters.meta', 'Assets/Art/.hidden', 'Assets/Art/Old~/a.png', 'Assets/Art/x.stamp.json'])
    s.write(`${PROJECT}/${f}`, 'x');
  ok('V402-08: .meta and stamp files and what the engine ignores are no orphans', s.verify().ok, s.verify().problems);
  const book = fs.readFileSync(s.at('studio/assets/manifest.json'));
  const library = fs.readFileSync(s.at('studio/asset-library.json'));
  const edit = (change) => () => {
    s.ledger((m) => change(m.catalog[0]));
    s.write('studio/asset-library.json', libraryText(readCatalog(s.root)));
  };
  const back = () => {
    s.write('studio/assets/manifest.json', book);
    s.write('studio/asset-library.json', library);
  };
  rule(
    'V402-09: no boundTests.playthroughScene is unbound',
    s,
    edit((x) => {
      x.boundTests.playthroughScene = '';
    }),
    back,
    'tests',
    /playthroughScene is empty/,
  );
  rule(
    'V402-10: an Edit Mode name where a Play Mode test belongs is unbound',
    s,
    edit((x) => {
      x.boundTests.playthroughScene = x.boundTests.headlessIntake;
    }),
    back,
    'tests',
    /not a PlayMode test/,
  );
  rule(
    'V402-12: a stamped entry whose file is gone',
    s,
    () => fs.rmSync(s.art(HERO)),
    () => fs.writeFileSync(s.art(HERO), good),
    'missing',
  );
  const meta = fs.readFileSync(s.art(`${HERO}.meta`));
  rule(
    'V402-13: an asset without its .meta',
    s,
    () => fs.rmSync(s.art(`${HERO}.meta`)),
    () => fs.writeFileSync(s.art(`${HERO}.meta`), meta),
    'meta',
  );
  rule(
    'V402-14: a ledger hash changed by hand does not agree with the stamp and the file',
    s,
    edit((x) => {
      x.sha256 = 'a'.repeat(64);
    }),
    back,
    'drift,stamp',
  );
  rule('V402-15: a library changed by hand', s, () => s.write('studio/asset-library.json', `${library} `), back, 'library');
  rule('V402-16: a ledger that cannot be read', s, () => s.write('studio/assets/manifest.json', '{'), back, 'library', /cannot be read/);
  const shuffled = { ...readCatalog(s.root), entries: [...readCatalog(s.root).entries].reverse() };
  catalogAll(s.root);
  ok(
    'V402-18: the library has the same bytes whenever it is made',
    libraryText(shuffled) === library.toString() && fs.readFileSync(s.at('studio/asset-library.json')).equals(library),
  );
}

/** Everything a refused stamp could have left behind. */
const state = (s) =>
  JSON.stringify([
    fs.readFileSync(s.at('studio/assets/manifest.json'), 'utf8'),
    fs.readdirSync(s.at('studio/stamps')),
    fs
      .readdirSync(s.art('Assets/Art'), { recursive: true })
      .filter((f) => !fs.statSync(s.art(`Assets/Art/${f}`)).isDirectory())
      .sort(),
  ]);

function refusals(s) {
  const as = { system: 'art-vfx', assetClass: 'standard-prop' };
  const no = (id, file, o, re, before) => {
    const was = before || state(s);
    const r = stampAsset(s.root, file, { ...as, ...o });
    ok(id, !r.ok && re.test(r.why) && state(s) === was, { r, moved: state(s) !== was });
  };
  s.write('assets/own/found.png', png(16, 16));
  no(
    'V402-19: a picture with no ledger row is not stamped, and nothing is left behind',
    'assets/own/found.png',
    {},
    /no approved row in the asset ledger/,
  );
  s.asset('assets/own/nc.png', png(17, 16), { licence: 'CC-BY-NC 4.0' });
  no('V402-20: a licence that cannot ship is refused', 'assets/own/nc.png', {}, /does not let it ship/);
  s.asset('assets/own/wait.png', png(18, 16), { pending: true });
  no('V402-21: a row that waits for approval does not count', 'assets/own/wait.png', {}, /no approved row/);
  s.asset('assets/own/huge.png', png(4096, 4096));
  no('V402-22: a file over the budget of its class is refused', 'assets/own/huge.png', {}, /over the 2048 a standard-prop may have/);
  s.asset('assets/own/broken.glb', Buffer.from('not a model'));
  no('V402-23: a model that cannot be measured is refused, not passed', 'assets/own/broken.glb', {}, /cannot be read/);
  no('V402-24: a new file needs a class', 'assets/own/found.png', { assetClass: undefined }, /not planned: --class/);
}

function moreFiles(s) {
  const prefab = 'Assets/Art/Characters/hero_knight_01/hero_knight_01.prefab';
  s.write(`${PROJECT}/${prefab}`, '%YAML 1.1\n--- !u!1 &1\nGameObject:\n');
  const open = s.verify();
  const r = stampAsset(s.root, prefab, { main: true });
  ok(
    "V402-25: a file added to an asset's folder is an orphan until the asset is stamped again; --main makes it the asset itself",
    kinds(open) === 'orphan' &&
      r.ok &&
      r.entry.canonicalPath === prefab &&
      r.entry.parts.map((p) => p.file).join() === HERO &&
      s.verify().ok,
    { open: open.problems, r },
  );
  const lf = fs.readFileSync(s.art(prefab), 'utf8');
  fs.writeFileSync(s.art(prefab), lf.replace(/\n/g, '\r\n'));
  const crlf = s.verify();
  const picture = fs.readFileSync(s.art(HERO));
  fs.writeFileSync(s.art(HERO), `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256Hex(picture)}\nsize 45\n`);
  const lfs = s.verify();
  fs.writeFileSync(s.art(HERO), `version https://git-lfs.github.com/spec/v1\noid sha256:${'b'.repeat(64)}\nsize 45\n`);
  const other = s.verify();
  fs.writeFileSync(s.art(HERO), picture);
  fs.writeFileSync(s.art(prefab), `${lf}  m_Name: x\n`);
  const edited = s.verify();
  fs.writeFileSync(s.art(prefab), lf);
  ok(
    'V402-26: Windows line ends in a text asset and a Git LFS pointer to the same bytes hold; another pointer and an edit do not',
    crlf.ok && lfs.ok && kinds(other) === 'drift' && kinds(edited) === 'drift' && s.verify().ok,
    { crlf: crlf.problems, lfs: lfs.problems, edited: kinds(edited) },
  );
  const big = path.join(T, 'big.bin');
  fs.writeFileSync(big, Buffer.alloc(9 * 1048576 + 5, 7));
  ok('V402-27: a file is hashed in pieces to the same SHA-256', hashFile(big) === sha256File(big));
  const inside = s.asset(`${PROJECT}/Assets/Imported/Crate.png`, png(64, 64));
  s.write(`${inside}.meta`, `fileFormatVersion: 2\nguid: ${'c'.repeat(32)}\n`);
  const c = stampAsset(s.root, inside, { system: 'art-vfx', assetClass: 'standard-prop', tags: ['wood'] });
  ok(
    'V402-28: a file of the project moves with its .meta, so nothing that points at it breaks',
    c.ok &&
      c.entry.canonicalPath === 'Assets/Art/Props/crate/crate.png' &&
      !fs.existsSync(s.at(inside)) &&
      !fs.existsSync(s.at(`${inside}.meta`)) &&
      fs.readFileSync(s.art('Assets/Art/Props/crate/crate.png.meta'), 'utf8').includes('c'.repeat(32)) &&
      s.verify().ok,
    { c, v: s.verify().problems },
  );
  const by = [
    { id: 'crate' },
    { sha: c.entry?.sha256.slice(0, 10) },
    { system: 'art-vfx' },
    { assetClass: 'standard-prop' },
    { tag: 'Wood' },
  ];
  ok(
    'V402-29: every asset is found by id, SHA-256, system, class or tag',
    by.every(
      (q) =>
        findAssets(s.root, q)
          .map((x) => x.assetId)
          .join() === 'crate',
    ) &&
      findAssets(s.root, { status: 'stamped' }).length === 2 &&
      !findAssets(s.root, { tag: 'stone' }).length,
  );
  const gone = retireAsset(s.root, 'crate');
  fs.rmSync(s.art('Assets/Art/Props/crate'), { recursive: true });
  ok('V402-30: a retired asset may go', gone.ok && s.verify().ok, s.verify().problems);
}

function tests(s) {
  const names = readCatalog(s.root).entries.find((x) => x.assetId === 'hero_knight_01').boundTests;
  const list = (rows, at = Date.now() + 5000) =>
    s.write('.studio/compiled-tests.json', JSON.stringify({ schema: 1, source: 'TestRunnerApi', at, tests: rows }));
  const row = (full, runState = 'Runnable') => ({ mode: full.split('.')[0], name: full.slice(full.indexOf('.') + 1), runState });
  const both = [row(names.headlessIntake), row(names.playthroughScene)];
  const none = catalogAll(s.root);
  const free = s.verify();
  s.write(`${PROJECT}/Assets/Tests/Fake.cs`, `// ${names.headlessIntake} ${names.playthroughScene}\n`);
  ok(
    'V402-31: with no list of compiled tests an asset stays stamped (its name in a comment is no test), art still lands, a release does not',
    none.ok &&
      !none.verified.length &&
      /there is no \.studio\/compiled-tests\.json/.test(none.held.join()) &&
      free.ok &&
      kinds(s.verify({ release: true })) === 'tests',
    none,
  );
  list([both[0], row(names.playthroughScene, 'Ignored')]);
  const ignored = catalogAll(s.root);
  list(both, 1000);
  const stale = catalogAll(s.root);
  ok(
    'V402-32: an [Ignore]d test and a list older than the code verify nothing',
    !ignored.verified.length &&
      /is Ignored/.test(ignored.held.join()) &&
      !stale.verified.length &&
      /older than the project's code/.test(stale.held.join()),
    { ignored, stale },
  );
  list([row(`${names.headlessIntake}(1,"a")`), both[1]]);
  const done = catalogAll(s.root);
  ok(
    'V402-33: both compiled and run: verified, and a release passes',
    done.verified.join() === 'hero_knight_01' && s.verify({ release: true }).ok,
    { done, r: s.verify({ release: true }) },
  );
  rule(
    'V402-34: a verified asset whose test is ignored fails',
    s,
    () => list([both[0], row(names.playthroughScene, 'Ignored')]),
    () => list(both),
    'tests',
    /compiled and Ignored/,
  );
  rule(
    'V402-35: a verified asset whose test was renamed fails',
    s,
    () => list([row(`${names.headlessIntake}_New`), both[1]]),
    () => list(both),
    'tests',
    /not a compiled test/,
  );
  const again = catalogAll(s.root);
  ok(
    'V402-36: the catalog command never takes a verified asset back to silence it',
    again.ok && readCatalog(s.root).entries.find((x) => x.assetId === 'hero_knight_01').status === 'verified',
  );
  fs.appendFileSync(s.art('Assets/Art/Characters/hero_knight_01/hero_knight_01.prefab'), '# more\n');
  const r = stampAsset(s.root, 'Assets/Art/Characters/hero_knight_01/hero_knight_01.prefab', {});
  ok('V402-37: other bytes are stamped, not verified', r.ok && r.entry.status === 'stamped', r);
}

/** A new Unity project in a media studio: a hand-over of the catalog's commands in its own process. */
function media(game = {}) {
  const s = mediaStudio(ROOT, game);
  projectIn(s.write);
  s.commit('a project');
  const add = (rel, data, id, cls = 'standard-prop') => {
    s.write(rel, data);
    const m = json(path.join(s.dir, 'studio/assets/manifest.json'));
    m.assets.push({
      id: `A-${m.assets.length + 1}`,
      file: rel,
      use: 'game',
      licence: 'own work',
      source: 'drawn here',
      sha256: sha256Hex(data),
      intake: { status: 'passed', rules: [] },
    });
    s.json('studio/assets/manifest.json', m);
    return s.node(['harness/asset-catalog.mjs', 'stamp', rel, '--id', id, '--system', 'combat', '--class', cls]);
  };
  return { ...s, stamp: add, catalogRow: (id) => s.record('asset', id)?.stages.find((x) => x.id === 'catalog') };
}

function atDone() {
  const s = media();
  try {
    const cli = s.node(['harness/asset-catalog.mjs', 'verify']);
    s.write(`${PROJECT}/Assets/Art/Old/old.png`, png(9, 9));
    s.commit('from before the catalog');
    const red = s.node(['harness/asset-catalog.mjs', 'verify']);
    ok(
      'V402-38: the command `verify` ends with 0 and with 1',
      cli.code === 0 && red.code === 1 && /orphan engine\/sample\/Assets\/Art\/Old\/old\.png/.test(red.text),
      { cli, red },
    );
    const bad = closeWith(s, 'asset', 'cat-a', () => s.write(`${PROJECT}/Assets/Art/Props/loose.png`, png(32, 32)));
    ok(
      'V402-39: a real task done with an uncataloged art file is refused, with no setting',
      bad.out.code !== 0 && bad.verdict === 'fail' && /catalog engine\/sample\/Assets\/Art\/Props\/loose\.png/.test(bad.out.text),
      bad.detail,
    );
    fs.rmSync(path.join(s.dir, PROJECT, 'Assets/Art/Props/loose.png'));
    s.commit('taken out again');
    let made;
    const good = closeWith(s, 'asset', 'cat-b', () => {
      made = s.stamp('assets/own/barrel.png', png(64, 64), 'barrel');
    });
    const row = json(path.join(s.dir, 'studio/asset-library.json')).assets.find((x) => x.assetId === 'barrel');
    ok(
      'V402-40: the same with a stamped one is done; the older orphan is only named',
      made.code === 0 &&
        good.out.code === 0 &&
        good.verdict === 'pass' &&
        row?.status === 'stamped' &&
        /older than this change: engine\/sample\/Assets\/Art\/Old\/old\.png/.test(good.out.text),
      `${made.text} ${good.detail}`,
    );
    const cut = closeWith(s, 'asset', 'cat-c', () => fs.rmSync(path.join(s.dir, PROJECT, 'Assets/Art/Props/barrel/barrel.png')));
    ok(
      'V402-41: a change that takes a stamped file away is refused',
      cut.out.code !== 0 && /catalog engine\/sample\/Assets\/Art\/Props\/barrel\/barrel\.png: the file is gone/.test(cut.out.text),
      cut.detail,
    );
  } finally {
    s.end();
  }
}

function forged() {
  const s = media({ assets: { qualityPreset: 'standard', previewRequired: false } });
  try {
    s.stamp('assets/own/rock.png', png(64, 64), 'rock', 'background-prop');
    s.commit('a rock');
    const heavy = png(1500, 1500);
    const lie = closeWith(s, 'asset', 'cat-d', () => {
      const file = 'Assets/Art/Props/rock/rock.png';
      s.write(`${PROJECT}/${file}`, heavy);
      const m = json(path.join(s.dir, 'studio/assets/manifest.json'));
      Object.assign(m.catalog[0], { sha256: sha256Hex(heavy), assetClass: 'hero' });
      s.json('studio/assets/manifest.json', m);
      s.write('studio/asset-library.json', libraryText({ entries: m.catalog, packages: [] }));
      s.json('studio/stamps/rock.stamp.json', { ...json(path.join(s.dir, 'studio/stamps/rock.stamp.json')), sha256: sha256Hex(heavy) });
    });
    ok(
      'V402-42: a stamp and class written by hand do not carry a heavier file past the budget',
      lie.out.code !== 0 && /was a background-prop and is now a hero/.test(lie.out.text),
      lie.detail,
    );
  } finally {
    s.end();
  }
}

function laneAndGate() {
  const s = media();
  const git = (...a) => spawnSync('git', a, { cwd: s.dir, encoding: 'utf8', windowsHide: true }).stdout.trim();
  try {
    const base = git('rev-parse', 'HEAD');
    s.stamp('assets/own/sign.png', png(64, 64), 'sign');
    s.write(`${PROJECT}/Assets/Art/Props/notes.txt`, 'x\n');
    s.commit('lane work');
    const head = git('rev-parse', 'HEAD');
    const lane = {
      repo: s.dir,
      target: 'main',
      head,
      base,
      root: s.dir,
      task: 'T-9',
      paths: git('diff', '--name-only', base, head).split('\n'),
    };
    s.commit('the checkout moves on, so no editor is asked');
    const r = laneCatalog(lane, `${PROJECT}/`);
    ok(
      "V402-43: a lane's commit is read from git: its stamped file holds, its orphan is named",
      r.problems.length === 1 && /notes\.txt/.test(r.problems[0]),
      r,
    );
    const scratch = fs.mkdtempSync(path.join(T, 'lane-'));
    const v = validateLane({ ...lane, scratch }, { checkOnly: true });
    ok(
      'V402-44: the lane check asks it before anything lands',
      v.ok === false && /asset catalog: engine\/sample\/Assets\/Art\/Props\/notes\.txt/.test(v.why),
      v,
    );
    fs.rmSync(path.join(s.dir, PROJECT, 'Assets/Art/Props/notes.txt'));
    const art = path.join(s.dir, PROJECT, 'Assets/Art/Props/sign/sign.png');
    const gate = () => s.node(['scripts/check-assets.mjs']);
    const clean = gate();
    fs.writeFileSync(art, png(65, 65));
    const drift = gate();
    fs.writeFileSync(art, png(64, 64));
    ok(
      'V402-45: the required gate `assets` fails on drift',
      clean.code === 0 && drift.code === 1 && /sign\.png: its SHA-256/.test(drift.text),
      { clean, drift },
    );
    s.write(`${PROJECT}/Assets/Art/Props/loose.txt`, 'x\n');
    const lax = catalogGate({ root: s.dir });
    s.json('studio/game.json', { assetCatalog: { strict: true } });
    const strict = catalogGate({ root: s.dir });
    ok(
      'V402-46: there an old orphan is named, and fails with assetCatalog.strict, which a new game starts with',
      !lax.problems.length &&
        lax.warnings.some((w) => /loose\.txt/.test(w)) &&
        strict.problems.some((p) => /loose\.txt/.test(p)) &&
        settings.starterDefaults.assetCatalog.strict === true,
      { lax, strict },
    );
    fs.rmSync(path.join(s.dir, PROJECT, 'Assets/Art/Props/loose.txt'));
    const copy = path.join(s.dir, '.lanes', 'maker');
    fs.cpSync(path.join(s.dir, 'engine'), path.join(copy, 'engine'), { recursive: true });
    fs.symlinkSync(path.join(s.dir, 'studio'), path.join(copy, 'studio'), 'junction');
    fs.symlinkSync(path.join(s.dir, '.studio'), path.join(copy, '.studio'), 'junction');
    fs.writeFileSync(path.join(copy, PROJECT, 'Assets/Art/Props/sign/sign.txt'), 'by a lane\n');
    const mine = stampAsset(copy, path.join(copy, PROJECT, 'Assets/Art/Props/sign/sign.txt'), {});
    const main = catalogGate({ root: s.dir });
    fs.rmSync(copy, { recursive: true, force: true });
    const left = catalogGate({ root: s.dir });
    ok(
      'V402-47: what a lane stamped and has not landed is no red in the main checkout, until the lane is gone',
      mine.ok &&
        !main.problems.length &&
        main.warnings.some((w) => /sign\.txt: the file is gone/.test(w)) &&
        left.problems.some((p) => /sign\.txt/.test(p)),
      { mine, main, left },
    );
  } finally {
    s.end();
  }
}

function elsewhere() {
  const s = studio('outside', { engines: { sample: { cwd: '../outside-game' } } });
  fs.renameSync(s.at(PROJECT), path.join(T, 'outside-game'));
  const files = ['studio/game.json'];
  const skip = [
    catalogOfChange({ root: s.root, files, cfg: {} }).skip,
    catalogOfChange({ root: path.join(T, 'nothing'), files, cfg: {} }).skip,
  ];
  let threw = '';
  try {
    catalogOfChange({ root: path.join(T, 'main'), files: null, base: 'no-such-commit', cfg: {} });
  } catch (err) {
    threw = err.message;
  }
  ok(
    'V402-51: a project in a repository of its own is left to its lane check, no project is a skip, and a git that cannot answer is an error',
    /its lane check asks/.test(skip[0]) && /no engine project/.test(skip[1]) && /cannot say what changed/.test(threw),
    { skip, threw },
  );
}

/** A game that is a repository of its own, with a lane's working copy beside it. */
function ownRepo() {
  const s = studio('apart', { engines: { sample: { cwd: '../apart-game' } } });
  const home = path.join(T, 'apart-game');
  fs.renameSync(s.at(PROJECT), home);
  const git = (cwd, ...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], {
      cwd,
      encoding: 'utf8',
      windowsHide: true,
    });
    if (r.status !== 0) throw new Error(`git ${a[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git(home, 'init', '-q', '-b', 'main');
  git(home, 'add', '-A');
  git(home, 'commit', '-qm', 'start');
  const base = git(home, 'rev-parse', 'HEAD');
  const lane = path.join(T, 'apart-lane');
  git(home, 'worktree', 'add', '-q', '-b', 'art', lane);
  s.asset('assets/own/tree.png', png(64, 64));
  fs.mkdirSync(path.join(lane, 'Assets/Art/Props/tree'), { recursive: true });
  fs.copyFileSync(s.at('assets/own/tree.png'), path.join(lane, 'Assets/Art/Props/tree/tree.png'));
  const as = { system: 'art-vfx', assetClass: 'standard-prop' };
  const commit = () => {
    git(lane, 'add', '-A');
    git(lane, 'commit', '-qm', 'a tree');
    return git(lane, 'rev-parse', 'HEAD');
  };
  const judged = (head) =>
    laneCatalog({ repo: home, root: s.root, head, base, paths: git(home, 'diff', '--name-only', base, head).split('\n') }, '');
  const loose = judged(commit());
  const r = stampAsset(s.root, path.join(lane, 'Assets/Art/Props/tree/tree.png'), as);
  const stamped = judged(commit());
  const waits = catalogGate({ root: s.root });
  const stranger = path.join(T, 'stranger');
  fs.mkdirSync(path.join(stranger, 'ProjectSettings'), { recursive: true });
  fs.mkdirSync(path.join(stranger, 'Assets'), { recursive: true });
  s.asset('assets/own/bush.png', png(48, 64));
  fs.copyFileSync(s.at('assets/own/bush.png'), path.join(stranger, 'Assets/bush.png'));
  const far = stampAsset(s.root, path.join(stranger, 'Assets/bush.png'), as);
  ok(
    'V402-52: in a game with its own repository a file is stamped in the lane it is in, its commit passes the lane check, and the main checkout waits for it',
    loose.problems.length === 1 &&
      r.ok &&
      !fs.existsSync(path.join(home, 'Assets/Art/Props/tree')) &&
      !stamped.problems.length &&
      !waits.problems.length &&
      waits.warnings.some((w) => /tree\.png: the file is gone/.test(w)),
    { loose, r, stamped, waits },
  );
  ok(
    "V402-53: a file of somebody else's project is copied, never moved or stamped where it is",
    far.ok &&
      fs.existsSync(path.join(stranger, 'Assets/bush.png')) &&
      fs.existsSync(path.join(home, 'Assets/Art/Props/bush/bush.png')) &&
      !fs.existsSync(path.join(stranger, 'Assets/Art')),
    far,
  );
  const relicense = (row, entry) =>
    s.ledger((m) => {
      for (const x of m.assets) x.licence = row;
      for (const e of m.catalog) e.provenance.license = entry;
    });
  const head = git(lane, 'rev-parse', 'HEAD');
  const said = [
    ['CC-BY-NC-ND 4.0', 'own work'],
    ['own work', 'CC-BY-NC-ND 4.0'],
    ['own work', 'own work'],
  ].map(([row, entry]) => {
    relicense(row, entry);
    s.write('studio/asset-library.json', libraryText({ entries: json(s.at('studio/assets/manifest.json')).catalog, packages: [] }));
    return judged(head).problems.join(' ');
  });
  ok(
    "V402-55: art in the game's own repository is licence-checked, by its ledger row and by its catalog entry",
    /does not let it ship/.test(said[0]) && /catalog licence "CC-BY-NC-ND 4\.0"/.test(said[1]) && said[2] === '',
    said,
  );
}

async function rest() {
  const bad = [
    { assetCatalog: [] },
    { assetCatalog: { strict: 'yes' } },
    { assetCatalog: { libraries: '../x' } },
    { assetCatalog: { stric: true } },
    { studioPackages: { id: 'core' } },
    { studioPackages: { modules: [] } },
  ];
  ok(
    'V402-48: a wrong setting is named',
    bad.every((c) => settings.validate(c).length === 1) &&
      !settings.validate({
        assetCatalog: { strict: false, libraries: ['../other'] },
        studioPackages: { id: 'com.a.b', modules: ['StudioBridge'] },
      }).length &&
      !settings.validate({}).length,
    bad.map((c) => settings.validate(c)),
  );
  const cs = fs.readFileSync(path.join(ROOT, 'engine/_unity/Assets/Editor/Validators/StudioAssetCatalogValidator.cs'), 'utf8');
  const service = fs.readFileSync(path.join(ROOT, 'engine/_unity/Assets/Editor/StudioService/StudioEditorService.cs'), 'utf8');
  const even = (t) => (t.match(/\{/g) || []).length === (t.match(/\}/g) || []).length;
  ok(
    'V402-structure-49: the C# twin implements IStudioValidator, has one public type, its .meta and balanced braces',
    /^#if UNITY_EDITOR/.test(cs) &&
      /class StudioAssetCatalogValidator : IStudioValidator/.test(cs) &&
      (cs.match(/^public /gm) || []).length === 1 &&
      even(cs) &&
      fs.existsSync(path.join(ROOT, 'engine/_unity/Assets/Editor/Validators/StudioAssetCatalogValidator.cs.meta')),
  );
  const s = studio('release');
  s.write(`${PROJECT}/Assets/Art/loose.txt`, 'x');
  const build = path.join(T, 'build');
  for (const [f, v] of [
    ['Game.exe', 'x'],
    ['studio-build.json', { development: false, version: '1.0.0' }],
    ['studio-release.json', { ship: true, defines: ['SHIP_BUILD'] }],
  ]) {
    fs.mkdirSync(build, { recursive: true });
    fs.writeFileSync(path.join(build, f), typeof v === 'string' ? v : JSON.stringify(v));
  }
  const { packageRelease } = await import('../harness/release-package.mjs');
  const pack = packageRelease({ root: s.root, build });
  ok(
    'V402-54: the store package refuses a game whose art is not in the catalog',
    !pack.ok && /asset catalog: .*loose\.txt/.test(pack.problems.join()),
    pack.problems,
  );
  ok(
    'V402-structure-50: the editor service writes the list of compiled tests from TestRunnerApi.RetrieveTestList (NOT compiled)',
    /RetrieveTestList\(TestMode\.EditMode/.test(service) &&
      /RetrieveTestList\(TestMode\.PlayMode/.test(service) &&
      /compiled-tests\.json/.test(service),
    'the wiring of StudioEditorService.cs is not there',
  );
}

const groups = {
  lifecycle: () => {
    const s = lifecycle();
    rules(s);
    refusals(s);
    moreFiles(s);
    tests(s);
  },
  atDone,
  forged,
  laneAndGate,
  elsewhere,
  ownRepo,
  rest,
};
for (const [name, run] of Object.entries(groups)) {
  try {
    await run();
  } catch (err) {
    ok(`V402-${name}: the checks ran`, false, err.stack);
  }
}
fs.rmSync(T, { recursive: true, force: true });
console.log(`V4-02 verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
