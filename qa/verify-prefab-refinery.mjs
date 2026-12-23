#!/usr/bin/env node
/**
 * qa/verify-prefab-refinery.mjs — harness/engines/unity/prefab-refinery.mjs from a sentence to a stamped prefab, in a studio copied to a
 * temp folder with a new Unity game. The generators, the gates, the Asset studio and the catalog are real; the editor is a
 * stand-in (qa/fixtures/refine-editor.mjs). The real editor builds the same files in RefineryLiveTests.cs, whose fixtures
 * this suite holds to what the generators make now (--write makes them again).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { geometryReport } from '../harness/asset-shape.mjs';
import { generate } from '../harness/generators.mjs';
import { cleanEnv } from '../harness/helpers.mjs';
import { compileSheet } from '../harness/pipelines/asset/sprite-sheet.mjs';
import { decodePng } from '../harness/png.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = path.join(HERE, 'qa', 'fixtures', 'unity-live', 'Assets', 'Tests', 'Live', 'Refinery');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-refinery-')));
const S = path.join(T, 'studio');
const G = path.join(S, 'engine', 'moth-run');
const LOG = path.join(T, 'editor.log');
let passed = 0; let total = 0;
const ok = (name, good, seen = '') => {
  total += 1; if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${(typeof seen === 'string' ? seen : JSON.stringify(seen)).slice(-1200)}`);
};
const base = Object.fromEntries(Object.entries(cleanEnv()).filter(([k]) => !/^(STUDIO_|AGENT_|CLAUDE)/.test(k)));
const env = { ...base, STUDIO_MACHINE_SCAN: 'off', STUDIO_HEAVY_PROGRAMS: 'off', STUDIO_CPU_PROBE: 'off', STUDIO_RAM_FLOOR_GB: '0',
  STUDIO_UNITY_MIN_FREE_GB: '0', STUDIO_TEST_LIVE_MEM: JSON.stringify({ freeGb: 64, commitUsedGb: 10, commitLimitGb: 128 }),
  STUDIO_HEAVY_POLL_MS: '100', AGENT_EVENTS_FILE: path.join(S, '.studio', 'events.jsonl'), FAKE_EDITOR_LOG: LOG,
  STUDIO_UNITY: path.join(S, 'qa', 'fixtures', 'refine-editor.mjs') };
const run = (args, more = {}) => {
  const r = spawnSync(process.execPath, args, { cwd: S, encoding: 'utf8', windowsHide: true, timeout: 5 * 60000,
    env: { ...env, ...more } });
  return { code: r.status, text: `${r.stdout || ''}${r.stderr || ''}` };
};
const make = (name, kind, ...more) => run(['harness/assets.mjs', 'generate', name, '--kind', kind, '--prompt', `a ${name}`, '--by',
  'art-1', ...more]);
const prefab = (name, fake = null) => run(['harness/assets.mjs', 'prefab', name], fake ? { FAKE_EDITOR: JSON.stringify(fake) } : {});
const json = (rel) => JSON.parse(fs.readFileSync(path.join(S, rel), 'utf8'));
const designs = () => json('studio/art/designs.json').designs;
const library = () => (fs.existsSync(path.join(S, 'studio/asset-library.json')) ? json('studio/asset-library.json').assets : []);
const starts = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').split('\n').filter(Boolean).length : 0);
const approve = (name) => run(['harness/art.mjs', 'approve', designs().filter((d) => d.title === name).pop().id, '--by', 'Hatch']);

function studio() {
  const skip = /(^|[\\/])(node_modules|\.git|\.studio|obj|bin|Library|dist)([\\/]|$)|^qa[\\/](selftest|verify-)/;
  for (const d of ['harness', 'scripts', 'studio', 'docs', 'engine/_unity', 'cartridges', 'qa', 'package.json', 'tools', 'game',
    '.claude', 'AGENTS.md']) {
    const from = path.join(HERE, d);
    if (fs.existsSync(from)) fs.cpSync(from, path.join(S, d), { recursive: true, filter: (f) => !skip.test(path.relative(HERE, f)) });
  }
  fs.rmSync(path.join(S, 'studio', 'game.json'), { force: true });
  const made = run(['scripts/new-game.mjs', 'moth-run', '--engine', 'unity']);
  ok('a studio with a Unity game', made.code === 0, made.text);
  return made.code === 0;
}

/** One asset the whole way. */
function wayOf(name, kind, ext, ...more) {
  const m = make(name, kind, ...more);
  const d = designs().filter((x) => x.title === name).pop();
  ok(`${kind}: made, through its gates, and waiting in the Asset studio with a picture`, m.code === 0 && d?.status === 'proposed'
    && fs.statSync(path.join(S, d.thumb)).size > 100, m.text);
  const before = starts();
  const early = prefab(name);
  ok(`${kind}: no prefab before a person approved it, and no editor was started`, early.code === 1
    && /a person approves it/.test(early.text) && starts() === before, early.text);
  const said = approve(name);
  const p = prefab(name);
  const entry = library().find((a) => a.assetId === name);
  ok(`${kind}: approved, built and stamped, with the prefab as the asset and ${ext} as a part`, said.code === 0 && p.code === 0
    && entry?.canonicalPath.endsWith(`/${name}.prefab`) && entry.parts.some((x) => x.file.endsWith(`/${name}${ext}`)),
      `${said.text}${p.text}`);
  return entry;
}

function kinds() {
  const crate = wayOf('crate', 'mesh', '.glb', '--size', '1x1x1');
  wayOf('coin', 'sprite', '.png');
  const walk = wayOf('walk', 'sheet', '.png');
  ok('sheet: the book of its frames lies beside it, where Unity reads it',
    walk?.parts.some((x) => x.file.endsWith('/walk.sprites.json')), walk);
  wayOf('floor', 'texture', '.png');
  wayOf('ping', 'sound', '.wav');
  wayOf('theme', 'music', '.wav');
  ok('the whole catalog is sound', run(['harness/asset-catalog.mjs', 'verify']).code === 0, run(['harness/asset-catalog.mjs', 'verify'])
    .text);
  ok('an order names the licence of the ledger and the bytes that were approved', crate?.provenance.license.startsWith('own work'), crate);
}

function faults() {
  ok('a kind there is not', /--kind is one of/.test(make('x', 'smell').text));
  ok('a name that is a path', /name the asset/.test(make('../x', 'mesh').text));
  ok('a size that is none', /--size/.test(make('x', 'mesh', '--size', '1x0x1').text));
  const poor = make('ogre', 'mesh', '--provider', 'meshy');
  ok('a paid provider nobody set up says what to set, and proposes nothing', poor.code === 1 && /studio\/vault\.json/.test(poor.text)
    && !designs().some((d) => d.title === 'ogre'), poor.text);
  make('lamp', 'mesh', '--size', '0.3x1.2x0.3');
  approve('lamp');
  const said = (fake) => { const r = prefab('lamp', fake); return r.code === 1 ? r.text : `exit ${r.code}: ${r.text}`; };
  ok('what Unity refuses is said, and nothing is stamped as a prefab', /it has no hull/.test(said({ problems: ['it has no hull'] }))
    && !library().find((a) => a.assetId === 'lamp')?.canonicalPath.endsWith('.prefab'));
  ok('an editor that falls over is no prefab', /exit 7/.test(said({ exit: 7 })), said({ exit: 7 }));
  ok('an editor that answers nothing is no prefab', /did not answer/.test(said({ silent: true })));
  ok('an answer to another order is no answer to this one', /did not answer/.test(said({ stale: true })));
  const lock = path.join(G, 'Temp', 'UnityLockfile');
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, '', { mode: 0o444 }); // a file that cannot be opened for writing is what an open editor leaves on Windows
  if (process.platform !== 'win32') console.log('NOTE only Windows tells an open editor by its lock file: the menu line is checked there');
  else ok('with the project open in an editor the menu is named', /Studio > Build waiting prefabs/.test(said()), said());
  fs.chmodSync(lock, 0o644);
  fs.rmSync(lock);
  const was = starts();
  ok('then it is built', prefab('lamp').code === 0 && starts() === was + 1);
  ok('asking again does not start Unity again: the answer is there', prefab('lamp').code === 0 && starts() === was + 1);
  fs.rmSync(path.join(G, library().find((a) => a.assetId === 'lamp').canonicalPath));
  ok('a prefab somebody deleted is built again', prefab('lamp').code === 0 && starts() === was + 2);
  const at = path.join(S, designs().find((d) => d.title === 'lamp').file);
  fs.appendFileSync(at, Buffer.from([0]));
  ok('bytes that changed after the approval have no approved row', /no approved row/.test(prefab('lamp').text), prefab('lamp').text);
}

/** The files the real editor is given are what the generators make. */
async function fixtures(write) {
  const crate = await generate({ root: T, kind: 'mesh', name: 'crate', prompt: 'a wooden crate',
    size: { width: 1, height: 1, length: 1 }, by: 't' });
  const walk = await generate({ root: T, kind: 'sheet', name: 'walk', prompt: 'a walk', by: 't' });
  const folder = path.join(T, 'walk');
  fs.mkdirSync(folder);
  for (const f of walk.files) fs.writeFileSync(path.join(folder, f.name), f.bytes);
  const sheet = compileSheet(T, folder, { id: 'walk' });
  const book = `${JSON.stringify(sheet.manifest, null, 2)}\n`;
  if (write) {
    fs.mkdirSync(LIVE, { recursive: true });
    fs.writeFileSync(path.join(LIVE, 'crate.glb'), crate.bytes);
    fs.writeFileSync(path.join(LIVE, 'walk.png'), sheet.png);
    fs.writeFileSync(path.join(LIVE, 'walk.sprites.json'), book);
  }
  const kept = (n) => { try { return fs.readFileSync(path.join(LIVE, n)); } catch { return Buffer.alloc(0); } };
  // By its shape and not its bytes: the last digit of a sine is not the same in every version of Node.
  const shape = (buf) => { try { return JSON.stringify(geometryReport(buf, '.glb', {})); } catch (e) { return e.message; } };
  ok('the crate the real editor builds is the one the generator makes', kept('crate.glb').length === crate.bytes.length
    && shape(kept('crate.glb')) === shape(crate.bytes) && /"lods"/.test(shape(crate.bytes)), [shape(kept('crate.glb')), shape(crate.bytes)]);
  ok('so is the walk sheet, by its pixels, and its book', kept('walk.sprites.json').toString().replace(/\r\n/g, '\n') === book
    && Buffer.from(decodePng(kept('walk.png')).rgba).equals(Buffer.from(decodePng(sheet.png).rgba)));
}

try {
  await fixtures(process.argv.includes('--write'));
  if (studio()) { kinds(); faults(); }
} catch (e) { ok('the suite ran to its end', false, e.stack); } finally { fs.rmSync(T, { recursive: true, force: true, maxRetries: 5,
  retryDelay: 200 }); }
console.log(`PREFAB-REFINERY verify summary: ${passed}/${total} ${passed === total ? 'PASS' : 'FAIL'}`);
process.exit(passed === total ? 0 : 1);
