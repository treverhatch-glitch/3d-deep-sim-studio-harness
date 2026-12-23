/**
 * qa/stage-faults/unity-validation.mjs — one planted fault for each stage of the lane check (validateLane). One repo made
 * from engine/_unity: a branch is a lane, and its good twin is the same lane without the fault. The editor stage runs a
 * game with a land script of its own, with qa/fixtures/land-editor.mjs standing in for the editor.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { validateLane } from '../../harness/pipelines/unity-validation/core.mjs';
import { libraryText, readCatalog } from '../../harness/pipelines/asset/catalog.mjs';
import { seedLanes } from '../../harness/pipelines/lane-hardware/lifecycle.mjs';
import { declaredValidators } from '../../harness/engines/unity/validator-batch.mjs';
import { writeMissingMetas } from '../../harness/engines/unity/meta.mjs';
import { tone } from '../pipeline-probes/audio.mjs';

const TARGET = 'port/main';
const IDENT = { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid' };
/** A machine with room to spare and no scan of its programs: the stand-in editor needs neither. */
const ROOMY = { STUDIO_MACHINE_SCAN: 'off', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_RAM_FLOOR_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_HEAVY_POLL_MS: '100',
  STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }) };
const ART = 'Assets/Art/props/crate/crate.png';
const CRATE = 'the stamped bytes of a crate';
const SETTINGS = 'ProjectSettings/ProjectSettings.asset';

const write = (dir, rel, body) => {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), body);
};
const json = (dir, rel, value) => write(dir, rel, `${JSON.stringify(value, null, 2)}\n`);

/** The game repo: the template on the target branch. lane(files) commits them on a branch of their own. */
function gameRepo(root, repo) {
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, encoding: 'utf8', windowsHide: true, env: { ...process.env, ...IDENT } });
    if (r.status !== 0) throw new Error(`git ${args[0]}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const built = /[\\/](?:bin|obj|TestResults|Library)$/;
  fs.cpSync(path.join(root, 'engine', '_unity'), repo, { recursive: true, filter: (from) => !built.test(from) });
  writeMissingMetas(repo);
  git('init', '-q', '-b', TARGET);
  git('add', '-A');
  git('commit', '-qm', 'start');
  const base = git('rev-parse', 'HEAD');
  let n = 0;
  const lane = (files) => {
    const branch = `feat/lane-${n += 1}`;
    git('checkout', '-q', '-b', branch);
    for (const [rel, body] of Object.entries(files)) write(repo, rel, body);
    writeMissingMetas(repo);
    git('add', '-A');
    git('commit', '-qm', branch);
    const head = git('rev-parse', 'HEAD');
    const paths = git('diff', '--name-only', '--no-renames', base, head).split('\n').filter(Boolean);
    git('checkout', '-q', TARGET);
    return { repo, target: TARGET, base, head, paths, branch };
  };
  const read = (rel) => fs.readFileSync(path.join(repo, rel), 'utf8');
  return { lane, read };
}

/** A studio with the group map, the golden saves, one stamped art asset and these game settings. */
function studio(harness, root, game) {
  json(root, 'studio/game.json', game);
  json(root, 'studio/system-lanes.json', seedLanes([]));
  fs.cpSync(path.join(harness, 'studio', 'fixtures', 'saves'), path.join(root, 'studio', 'fixtures', 'saves'), { recursive: true });
  const sha256 = crypto.createHash('sha256').update(CRATE).digest('hex');
  const entry = { assetId: 'crate', status: 'stamped', sha256, dimension: '3d', domain: 'props', assetClass: 'standard-prop',
    qualityPreset: 'standard', canonicalPath: ART, tags: ['crate'], systemLane: 'art-vfx',
    provenance: { generator: 'hand', promptHash: '', seed: 0, license: 'own', createdAt: '2026-01-01' },
    boundTests: { headlessIntake: 'EditMode.Art.Crate', playthroughScene: 'PlayMode.Art.Crate' } };
  const row = { id: 'A-1', file: ART, use: 'game', licence: 'own work', sha256 };
  json(root, 'studio/assets/manifest.json', { assets: [row], catalog: [entry] });
  json(root, 'studio/stamps/crate.stamp.json', { canonicalPath: ART, sha256 });
  write(root, 'studio/asset-library.json', libraryText(readCatalog(root)));
}

/** The stage rows of one lane check, read from the record it writes. */
function rowsOf(root, task, lane) {
  const r = validateLane({ ...lane, task, root, scratch: path.join(root, 'scratch') }, { emit: () => {} });
  const file = path.join(root, '.studio', 'records', 'unity-validation', `${task}.json`);
  if (!fs.existsSync(file)) throw new Error(`no record of the lane check: ${r.error || r.why || r.skipped}`);
  return JSON.parse(fs.readFileSync(file, 'utf8')).stages;
}

/** Runs fn with these environment variables, then puts back what was there. */
function withEnv(more, fn) {
  const was = Object.keys(more).map((k) => [k, process.env[k]]);
  Object.assign(process.env, more);
  try { return fn(); } finally {
    for (const [k, v] of was) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** The faults that are in the lane's own files: { stage, what, says, bad: files, good: files, game }. */
function fileFaults(read) {
  const count = (body) => `using UnityEngine;\n\nnamespace Studio.Game\n{\n    public static class Visits\n    {\n${body}    }\n}\n`;
  const reset = '        [RuntimeInitializeOnLoadMethod(RuntimeInitializeLoadType.SubsystemRegistration)]\n'
    + '        static void Reset()\n        {\n            Total = 0;\n        }\n';
  const shop = (end) => ({ 'Assets/Sim/Shop.cs': `public static class Shop\n{\n    public static int Price() { return 3; }\n${end}` });
  const envelope = 'Assets/Sim/SimSaveEnvelope.cs';
  const saved = read(envelope);
  const settings = read(SETTINGS);
  const tables = (de) => ({ 'Assets/Localization/en.json': '{ "hud.buy": "Buy", "hud.sell": "Sell" }\n',
    'Assets/Localization/de.json': `${JSON.stringify(de)}\n` });
  const test = 'using NUnit.Framework;\n\npublic class ShopTests\n{\n    [Test]\n    public void Pays() { }\n}\n';
  const meta = (guid) => `fileFormatVersion: 2\nguid: ${guid}\n`;
  const art = (body) => ({ [ART]: body, [`${ART}.meta`]: meta('c'.repeat(32)) });
  const notes = (second) => ({ 'Assets/Game/a.txt': 'a', 'Assets/Game/a.txt.meta': meta('a'.repeat(32)),
    'Assets/Game/b.txt': 'b', 'Assets/Game/b.txt.meta': meta(second.repeat(32)) });
  const manifest = JSON.parse(read('Packages/manifest.json'));
  const packaged = (id, version) => ({ 'Packages/manifest.json':
    `${JSON.stringify({ ...manifest, dependencies: { ...manifest.dependencies, [id]: version } }, null, 2)}\n` });
  const defines = (name) => ({ [SETTINGS]: settings.replace(/^( {2}scriptingDefineSymbols:).*$/m, `$1\n    Standalone: ${name}`) });
  return [
    { stage: 'static', what: 'a project switched to Gamma colour', says: /color space is Gamma/,
      bad: { [SETTINGS]: settings.replace(/m_ActiveColorSpace: 1/, 'm_ActiveColorSpace: 0') },
      good: { [SETTINGS]: `${settings}\n` } },
    { stage: 'csharp', what: 'a class with no closing brace', says: /Shop\.cs.*not closed/, bad: shop(''), good: shop('}\n') },
    { stage: 'system-lanes', what: 'a test class no lane would run', says: /UNOWNED_TEST: ShopTests/,
      bad: { 'Assets/Stray/ShopTests.cs': test }, good: { 'Assets/Stray/ShopTests.cs': 'public class ShopTests { }\n' } },
    { stage: 'groups', what: 'a file in a new folder no group owns', says: /UNASSIGNED_FILE: Assets\/Nobody\/notes\.txt/,
      bad: { 'Assets/Nobody/notes.txt': 'n' }, good: { 'Assets/Scenes/notes.txt': 'n' } },
    { stage: 'art-catalog', what: 'art changed after it was stamped', says: /crate\.png: its SHA-256 is not its stamp/,
      bad: art('other bytes'), good: art(CRATE) },
    { stage: 'sound', what: 'a clipped sound', says: /clipped/,
      bad: { 'Assets/Audio/hit.wav': tone(4) }, good: { 'Assets/Audio/hit.wav': tone(0.1) } },
    { stage: 'play-statics', what: 'a static that survives Play with domain reload off', says: /Visits\.cs.*never reset/,
      bad: { 'Assets/Game/Visits.cs': count('        public static int Total;\n') },
      good: { 'Assets/Game/Visits.cs': count(`        public static int Total;\n${reset}`) } },
    { stage: 'text-assets', what: 'two assets with one guid', says: /duplicate guid/, bad: notes('a'), good: notes('b') },
    { stage: 'saves', what: 'a save field added with no new version', says: /Coins is a field of today's save/,
      bad: { [envelope]: saved.replace(/^(\s*)(public int SchemaVersion[^\n]*)$/m, '$1$2\n$1public int Coins;') },
      good: { [envelope]: `${saved}\n` } },
    { stage: 'l10n', what: 'a language that lacks a text', says: /no text for "hud\.sell"/, game: { l10n: { locales: ['en', 'de'] } },
      bad: tables({ 'hud.buy': 'Kaufen' }), good: tables({ 'hud.buy': 'Kaufen', 'hud.sell': 'Verkaufen' }) },
    { stage: 'release-text', what: 'a development define committed for every build', says: /defines DEV_CHEATS/,
      bad: defines('DEV_CHEATS'), good: defines('GAME_SHOP') },
    { stage: 'packages', what: 'an editor bridge for agents in the manifest', says: /com\.example\.unity-mcp is an editor bridge/,
      bad: packaged('com.example.unity-mcp', '1.0.0'), good: packaged('com.unity.modules.physics2d', '1.0.0') },
  ];
}

/** The editor stage: a validator that refuses, and an editor that answers nothing. */
function editorFaults({ root, tmp, repo, lane, run }) {
  const version = /m_EditorVersion: (\S+)/.exec(lane.read('ProjectSettings/ProjectVersion.txt'))[1];
  const editor = path.join(tmp, 'Hub', version, 'Editor', 'unity.mjs');
  write(path.dirname(editor), 'unity.mjs', fs.readFileSync(path.join(root, 'qa', 'fixtures', 'land-editor.mjs'), 'utf8'));
  const own = lane.lane({ 'Assets/Game/own.txt': 'own' });
  const ids = declaredValidators(repo);
  const unity = { land: 'pwsh own.ps1 {branch}', target: TARGET, cwd: repo, gateWorktree: path.join(tmp, 'gate') };
  const check = (answer) => () => withEnv({ ...ROOMY, STUDIO_UNITY: editor, FAKE_EDITOR: JSON.stringify({ ids, ...answer }),
    FAKE_EDITOR_LOG: path.join(tmp, 'editor.log') }, () => run(own, { engines: { unity } }));
  return [
    { stage: 'editor', what: 'what a validator refuses', says: /Player has a missing script/,
      bad: check({ validators: { [ids[0]]: ['Assets/Game/own.txt: Player has a missing script'] } }), good: check({}) },
    { stage: 'editor', what: 'an editor that gives no answer', says: /editor validators: .*(?:no answer|no report|no verdict)/i,
      bad: check({ silent: true }), good: check({}) },
  ];
}

export function faults({ root, tmp }) {
  const repo = path.join(tmp, 'repo');
  const lane = gameRepo(root, repo);
  let n = 0;
  const run = (of, game = {}) => {
    const at = path.join(tmp, `s${n += 1}`);
    studio(root, at, game);
    return rowsOf(at, `F-${n}`, of);
  };
  const planted = fileFaults(lane.read).map(({ bad, good, game, ...f }) => {
    const [red, clean] = [lane.lane(bad), lane.lane(good)];
    return { ...f, bad: () => run(red, game), good: () => run(clean, game) };
  });
  return [...planted, ...editorFaults({ root, tmp, repo, lane, run })];
}
