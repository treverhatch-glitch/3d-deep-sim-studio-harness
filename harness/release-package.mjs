#!/usr/bin/env node
/**
 * harness/release-package.mjs — the store package of a Unity game. It uploads nothing: a person does that.
 *   node harness/release-package.mjs --build <dir> | --project <dir> [--root <studio>] [--json]
 *   node harness/release-package.mjs --verify <package>    are the files still what the manifest says?
 * --project makes the store build first (StudioReleaseBuild.cs). A build is packed only when it is a release build with
 * SHIP_BUILD and no cheat define, is under release.maxSizeMb, starts, ends and logs cleanly from the packed copy with no
 * dev door in its code (the engine's smoke run, --ship), and draws its store pictures (the engine's tour).
 * Every asset, voice line and package that ships has a recorded licence that lets it (release-licences.mjs), and no text
 * file of the packed copy names a folder of the machine it was made on.
 * dist/storefront/<version>/: game/ (what players get, with THIRD-PARTY-NOTICES.txt and .itch.toml), screenshots/, steam/
 * (with release.steam), manifest.json and SHA256SUMS. A package that fails leaves nothing there.
 */
import { onlyFor } from './engines/contract.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { findExe } from './build-marks.mjs';
import release, { RELEASE_DEFAULTS } from './config-schemas/release.mjs';
import { verifyCatalog } from './pipelines/asset/catalog.mjs';
import { diskFloorGb } from './machine.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagValueOf, freeDiskGb, r1, relPosix, sha256File, walkFiles } from './helpers.mjs';
import { projectDirOf } from './engine-tracks.mjs';
import { NOTICES, pathLeaks, shippedLicences } from './release-licences.mjs';
import { storeCheck } from './steam-preflight.mjs';
import { editorOf } from './engines/editor.mjs';
import { playerOf } from './engines/player.mjs';
import { projectOf } from './engines/project.mjs';

const SHIP_INFO = 'studio-release.json';
const DEV_DEFINES = ['DEV_CHEATS', 'DEVELOPMENT_BUILD'];
/** What a build leaves beside the player for its developers, by any part of the path. */
const NOT_FOR_PLAYERS = /DoNotShip|DontShipItWithYourGame|\.pdb$|(^|\/)(player|output_log)\.(log|txt)$/i;
/** Files of a developer that the player itself would act on: a build that holds one is made again without it. */
const DEV_FILE = /(^|\/)steam_appid\.txt$/i;
/** For a 2D or 2.5D game with no shot list of its own: the default list has 3D cameras. */
const OWN_CAMERA = [{ preset: 'play-view', ui: false, settleFrames: 30 }];
const MB = 1024 * 1024;

/** What is wrong with a build before it is touched, and the files players get: { problems, exe, files, bytes, info }. */
export function inspectBuild(dir, cfg = RELEASE_DEFAULTS) {
  const info = readJson(path.join(dir, playerOf().smoke.infoFile), null);
  const ship = readJson(path.join(dir, SHIP_INFO), null);
  const exe = findExe(dir, null, 1);
  const files = walkFiles(dir).map((f) => relPosix(dir, f))
    .filter((f) => ![playerOf().smoke.infoFile, SHIP_INFO].includes(f) && !NOT_FOR_PLAYERS.test(f)).sort();
  const bytes = files.reduce((n, f) => n + fs.statSync(path.join(dir, f)).size, 0);
  const problems = [];
  const defines = Array.isArray(ship?.defines) ? ship.defines : [];
  if (!exe) problems.push(`there is no player in ${dir}`);
  if (info?.development !== false) problems.push(`${playerOf().smoke.infoFile} does not say that this is a release build`);
  if (ship?.ship !== true || !defines.includes('SHIP_BUILD')) {
    problems.push(`${SHIP_INFO} does not say SHIP_BUILD: make the build with StudioReleaseBuild.Windows`);
  }
  for (const d of DEV_DEFINES.filter((x) => defines.includes(x))) problems.push(`the build defines ${d}`);
  for (const f of files.filter((x) => DEV_FILE.test(x))) {
    problems.push(`${f} is a development file: with it the game starts outside Steam. Take it out of the build`);
  }
  if (files.some((f) => f.toLowerCase() === NOTICES.toLowerCase())) {
    problems.push(`${NOTICES} is in the build: the packager writes that file`);
  }
  const named = /^[0-9A-Za-z][\w.-]{0,40}$/.test(info?.version || '');
  if (!named) problems.push(`the version ${JSON.stringify(info?.version)} is no folder name`);
  if (bytes > cfg.maxSizeMb * MB) problems.push(`the game is ${r1(bytes / MB)} MB, over the ${cfg.maxSizeMb} MB of release.maxSizeMb`);
  return { problems, exe: exe ? path.basename(exe) : null, files, bytes, info, il2cpp: /^IL2CPP$/i.test(ship?.backend || '') };
}

const vdf = (name, o, pad = '') => `${pad}"${name}"\n${pad}{\n${Object.entries(o).map(([k, v]) => (v && typeof v === 'object'
  ? vdf(k, v, `${pad}\t`) : `${pad}\t"${k}" "${v}"\n`)).join('')}${pad}}\n`;

/** The stores' own files. Neither holds an account or a key, and setlive stays empty: a person publishes the build. */
function writeStoreFiles(stage, { cfg, exe, version }) {
  fs.writeFileSync(path.join(stage, 'game', '.itch.toml'), `[[actions]]\nname = "play"\npath = "${exe}"\n`);
  const notes = [cfg.itch ? `itch.io: butler push game ${cfg.itch.target}:windows --userversion ${version}`
    : 'itch.io: release.itch.target is not set'];
  if (cfg.steam) {
    const { appId, depotId } = cfg.steam;
    const depot = { FileMapping: { LocalPath: '*', DepotPath: '.', Recursive: 1 }, FileExclusion: '.itch.toml' };
    fs.mkdirSync(path.join(stage, 'steam'));
    fs.writeFileSync(path.join(stage, 'steam', `app_build_${appId}.vdf`), vdf('AppBuild',
      { AppID: appId, Desc: version, SetLive: '', ContentRoot: '../game/', BuildOutput: './output/', Depots: { [depotId]: depot } }));
    notes.push(`Steam: steamcmd +login <account> +run_app_build <this folder>/steam/app_build_${appId}.vdf +quit`);
  } else notes.push('Steam: release.steam is not set, so there is no build script');
  return notes;
}

/** Store pictures from the packed player: the shots of the game's list that show no interface. */
function takePictures({ root, stage, player, cfg, work, deps }) {
  const flat = editorOf().statics.config(root).dimension !== '3d'
    && !readJson(path.join(root, 'studio', 'game.json'), null)?.visual?.presets;
  const list = flat ? { ok: true, shots: OWN_CAMERA } : playerOf().capture.shots(root);
  if (!list.ok) return { problems: [list.why], pictures: [] };
  const clean = list.shots.filter((s) => s.ui !== true);
  const file = path.join(work, 'store-shots.json');
  writeJson(file, { schemaVersion: 1, timeScale: 1, presets: clean.length ? clean : list.shots });
  const [width, height] = cfg.shotSize;
  const out = path.join(work, 'shots');
  const r = playerOf().capture.run({ root, exe: player, outDir: out, shotList: file, engine: 'unity-store', width, height, deps });
  const problems = [...(r.problems || [])];
  const shots = r.report?.presets || [];
  for (const s of shots.filter((x) => x.w !== width || x.h !== height)) {
    problems.push(`picture ${s.preset} is ${s.w}x${s.h}, not ${width}x${height}`);
  }
  if (problems.length) return { problems, pictures: [] };
  fs.mkdirSync(path.join(stage, 'screenshots'));
  for (const s of shots) fs.copyFileSync(path.join(out, `${s.preset}.png`), path.join(stage, 'screenshots', `${s.preset}.png`));
  return { problems, pictures: shots.map((s) => `screenshots/${s.preset}.png`) };
}

const listed = (dir) => walkFiles(dir).map((f) => relPosix(dir, f)).sort();
const OWN = ['manifest.json', 'SHA256SUMS'];

/** Does a package hold exactly the files of its manifest? { ok, problems }. */
export function verifyPackage(dir) {
  const m = readJson(path.join(dir, 'manifest.json'), null);
  if (!Array.isArray(m?.files)) return { ok: false, problems: [`${dir} has no manifest.json that lists its files`] };
  const known = new Map(m.files.map((f) => [f.path, f]));
  const here = listed(dir).filter((f) => !OWN.includes(f));
  const problems = [...here.filter((f) => !known.has(f)).map((f) => `${f} is not in the manifest`),
    ...[...known.keys()].filter((f) => !here.includes(f)).map((f) => `${f} is missing`),
    ...here.filter((f) => known.has(f) && known.get(f).sha256 !== sha256File(path.join(dir, f))).map((f) => `${f} was changed`)];
  return { ok: !problems.length, problems };
}

function fill(stage, { root, project, build, cfg, look, work, deps, legal, stripping }) {
  for (const f of look.files) {
    fs.mkdirSync(path.dirname(path.join(stage, 'game', f)), { recursive: true });
    fs.copyFileSync(path.join(build, f), path.join(stage, 'game', f));
  }
  const game = path.join(stage, 'game');
  const leaks = pathLeaks(game, look.files);
  if (leaks.problems.length) return { problems: leaks.problems };
  const player = path.join(game, look.exe);
  const smoke = playerOf().smoke.run({ root, player, outDir: work, ship: true, deps,
    cfg: readJson(path.join(root, 'studio', 'game.json'), null)?.visual?.smoke });
  const problems = smoke.checks.filter((x) => x.ok === false).map((x) => `${x.id}: ${x.why}`);
  if (problems.length) return { problems };
  const shots = takePictures({ root, stage, player, cfg, work, deps });
  if (shots.problems.length) return { problems: shots.problems.map((p) => `store pictures: ${p}`) };
  const left = listed(game).filter((f) => !look.files.includes(f));
  if (left.length) return { problems: [`the player wrote into its own folder: ${left.slice(0, 5).join(', ')}`] };
  const { version, productName } = look.info;
  const next = writeStoreFiles(stage, { cfg, exe: look.exe, version });
  fs.writeFileSync(path.join(game, NOTICES), legal.notices(`${productName || 'This game'} ${version}`));
  const store = cfg.steam ? storeCheck({ root, project, stage, deps }) : [];
  if (store.length) return { problems: store };
  const added = pathLeaks(stage, listed(stage).filter((f) => !look.files.includes(f.replace(/^game\//, ''))));
  if (added.problems.length) return { problems: added.problems };
  const files = listed(stage).map((f) => ({ f, at: path.join(stage, f) }))
    .map(({ f, at }) => ({ path: f, size: fs.statSync(at).size, sha256: sha256File(at) }));
  const checks = [...smoke.checks, { id: 'licences', ok: true, why: legal.why }, { id: 'path-leaks', ok: true, why: leaks.why },
    { id: 'il2cpp', ok: null, why: stripping.il2cpp ? 'link.xml keeps the save classes; saving and loading in this player is not tested'
      : 'not an IL2CPP build' }];
  writeJson(path.join(stage, 'manifest.json'), { schemaVersion: 1, product: productName || '', version, exe: `game/${look.exe}`,
    unity: look.info.unityVersion || null, gameBytes: look.bytes, pictures: shots.pictures,
    checks: checks.map(({ id, ok, why }) => ({ id, ok, why })), upload: next, files });
  fs.writeFileSync(path.join(stage, 'SHA256SUMS'), files.map((f) => `${f.sha256}  ${f.path}\n`).join(''));
  return { problems: [], next };
}

/**
 * Packs one build: { ok, dir, problems, next }. next: the upload commands a person runs. project: what the build was made
 * from (else the studio's own). deps: stand-ins for tests.
 */
export function packageRelease({ root, build, project = projectDirOf(root, 'unity'), deps = {} }) {
  const no = (problems) => ({ ok: false, dir: null, problems, next: [] });
  const game = readJson(path.join(root, 'studio', 'game.json'), null);
  const cfg = { ...RELEASE_DEFAULTS, ...game?.release };
  const bad = release.validate(game);
  if (bad.length) return no(bad);
  if (!fs.existsSync(build)) return no([`${build} does not exist`]);
  const look = inspectBuild(build, cfg);
  if (look.problems.length) return no(look.problems);
  const art = verifyCatalog({ root, dir: project, release: true });
  if (!art.ok) return no(art.problems.map((p) => `asset catalog: ${p.file}: ${p.why}`));
  if (!project) return no(['there is no engine project, so what is in the build, and under what licences, is unknown']);
  const legal = shippedLicences({ root, dir: project, declared: cfg.packageLicences });
  const stripping = projectOf().shipped.stripping(project, { il2cpp: look.il2cpp });
  if (legal.problems.length + stripping.problems.length) return no([...legal.problems, ...stripping.problems]);
  const shelf = path.join(root, 'dist', 'storefront');
  const dir = path.join(shelf, look.info.version);
  const there = `version ${look.info.version} is already packed in ${dir}: raise the version, or move that folder away`;
  if (fs.existsSync(dir)) return no([there]);
  const need = r1(diskFloorGb() + look.bytes / 1024 ** 3 + 0.1);
  const free = freeDiskGb(root, deps.statfs);
  const disk = free === null ? 'free disk is unknown' : `${r1(free)} GB of disk is free`;
  if (free === null || free < need) return no([`${disk}, ${need} GB is needed`]);
  const name = `${look.info.version}-${process.pid}`;
  const stage = path.join(shelf, `.making-${name}`);
  const work = path.join(root, '.studio', 'storefront', name);
  fs.mkdirSync(path.join(stage, 'game'), { recursive: true });
  try {
    const r = fill(stage, { root, project, build, cfg, look, work, deps, legal, stripping });
    if (r.problems.length) return no(r.problems);
    fs.renameSync(stage, dir);
    return { ok: true, dir, problems: [], next: r.next };
  } finally {
    fs.rmSync(stage, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

async function main(argv) {
  const flag = flagValueOf(argv);
  const root = path.resolve(flag('root') || process.cwd());
  const at = (k) => path.resolve(root, flag(k));
  const say = (r, good) => {
    if (argv.includes('--json')) console.log(JSON.stringify(r));
    else if (r.ok) console.log(good);
    for (const p of r.problems) console.error(`[release-package] FAIL ${p}`);
    return r.ok ? 0 : 1;
  };
  if (flag('verify')) return say(verifyPackage(at('verify')), '[release-package] PASS every file is as the manifest says');
  if (!flag('build') && !flag('project')) {
    console.error('usage: node harness/release-package.mjs --build <dir> | --project <dir> | --verify <package>'
      + ' [--root <studio>] [--json]');
    return 2;
  }
  let build = flag('build') && at('build');
  if (!build) {
    build = path.join(at('project'), 'Build', 'Store');
    const made = editorOf().build(at('project'), 'store', { out: build, release: true });
    if (!made.ok) return say(made, '');
  }
  const r = packageRelease({ root, build, ...(flag('project') ? { project: at('project') } : {}) });
  return say(r, `[release-package] PASS ${r.dir}\n  to publish, a person runs:\n  ${r.next.join('\n  ')}`);
}

if (isMain(import.meta.url)) {
  const notHere = onlyFor('unity', 'packaging a release for a shop');
  if (notHere) {
    console.error(notHere);
    process.exit(1);
  }
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
