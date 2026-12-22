#!/usr/bin/env node
/**
 * harness/unity-smoke.mjs — starts a built Unity player once and checks that it boots, plays, takes input and ends clean.
 *   bridge   a build that answers -studioBridge: the whole script is put in the mailbox before the start (ping, ui, the
 *            buttons of visual.smoke.press, the keys, a wait, quit) and the answers are read after the player ended
 *   release  a non-development build (studio-build.json beside the player says so): the read-only -sliceShotTour run,
 *            which boots, draws one frame and quits by itself; its input is not tested, and the report says that
 * Every run has its own folder and passes -logFile into it, so no other run's log is ever read. The start, its measured
 * RAM and its slot are harness/unity-capture.mjs launchPlayer. ship: a dev door left in the build is a failure.
 *   node harness/unity-smoke.mjs --exe <Game.exe> [--out <dir>] [--root <studio>] [--ship] [--json]
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';
import { launchPlayer } from './unity-capture.mjs';

export const SMOKE_DEFAULTS = Object.freeze({ press: [], keys: ['w', 'a', 's', 'd', 'space'], bootSec: 30, timeoutSec: 120 });
export const BUILD_INFO = 'studio-build.json';
/** Command-line flags only a development build may know: each is a text in the compiled code when its door is open. */
export const DEV_DOORS = Object.freeze(['-studioBridge']);
const LOG_BAD = [
  ['native crash', /^Crash!!!|0xC0000005|Obtained \d+ stack frames/],
  ['unhandled exception', /unhandled exception\b|^\s*(?:Uncaught\s+)?(?:[A-Za-z_]\w*\.)*[A-Z]\w*Exception\b\s*(?::|$)/i],
  ['shader error', /^Shader error in|^ERROR: Shader/],
  ['assertion', /^Assertion failed/],
];
const strings = (v, d) => (Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()) : d);
const secs = (v, d) => (typeof v === 'number' && v > 0 ? v : d);

/** studio/game.json visual.smoke with its defaults. */
export function smokeConfig(v = {}) {
  const o = v && typeof v === 'object' ? v : {};
  const d = SMOKE_DEFAULTS;
  return { press: strings(o.press, d.press), keys: strings(o.keys, d.keys), bootSec: secs(o.bootSec, d.bootSec),
    timeoutSec: secs(o.timeoutSec, d.timeoutSec) };
}

/** What in a player log is a failure: [{ kind, line }], at most 20. */
export function logProblems(text) {
  return String(text || '').split(/\r?\n/).flatMap((line) => {
    const hit = LOG_BAD.find(([, re]) => re.test(line));
    return hit ? [{ kind: hit[0], line: line.trim().slice(0, 200) }] : [];
  }).slice(0, 20);
}

const OURS = (name) => /\.dll$/i.test(name) && !/^(System|Unity|Mono|mscorlib|netstandard)/.test(name);
/** The compiled code of a player folder: the managed assemblies, or the metadata file of an ahead-of-time build. */
function codeFiles(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) codeFiles(p, out);
    else if (e.name === 'global-metadata.dat' || (path.basename(dir) === 'Managed' && OURS(e.name))) out.push(p);
  }
  return out;
}

/** The dev doors compiled into a player: { files, open: [{ door, file }] }. files 0: nothing could be looked at. */
export function openDoors(playerDir, doors = DEV_DOORS) {
  const files = codeFiles(playerDir);
  const open = files.flatMap((file) => {
    const code = fs.readFileSync(file);
    const has = (d) => code.includes(Buffer.from(d, 'utf16le')) || code.includes(Buffer.from(d, 'utf8'));
    return doors.filter(has).map((door) => ({ door, file: path.basename(file) }));
  });
  return { files: files.length, open };
}

/** The mailbox script: [[id, request]], answered in this order. */
export function smokeScript(cfg) {
  const steps = [
    ['boot', { cmd: 'ping' }], ['menu', { cmd: 'ui' }],
    ...cfg.press.map((name, i) => [`press-${i}`, { cmd: 'press', name, waitFrames: 120 }]),
    ['playable', { cmd: 'wait', seconds: 1 }],
    ...cfg.keys.map((key, i) => [`key-${i}`, { cmd: 'key', key }]),
    ['after', { cmd: 'wait', seconds: 1 }],
    ['perf-start', { cmd: 'perf', op: 'start', windowSec: 1 }], ['perf-run', { cmd: 'wait', seconds: 4 }],
    ['perf', { cmd: 'perf', op: 'stop', since: 0 }], ['quit', { cmd: 'quit' }],
  ];
  return steps.map(([id, req], i) => [`${String(i).padStart(3, '0')}-${id}`, req]);
}

/** Writes the script; one time stamp for all, so the player answers in name order. */
function fillBox(box, script) {
  fs.mkdirSync(path.join(box, 'in'), { recursive: true });
  const at = new Date();
  for (const [id, req] of script) {
    const f = path.join(box, 'in', `${id}.json`);
    fs.writeFileSync(f, JSON.stringify(req));
    fs.utimesSync(f, at, at);
  }
}

const check = (id, ok, why) => ({ id, ok, why });

/** The checks only the mailbox can answer. */
function bridgeChecks({ box, script, startedAt, cfg }) {
  const file = (id) => path.join(box, 'out', `${id}.json`);
  const answers = Object.fromEntries(script.map(([id]) => [id.slice(4), readJson(file(id), null)]));
  const said = (k) => answers[k]?.error || 'no answer';
  const pong = fs.existsSync(file(script[0][0])) ? (fs.statSync(file(script[0][0])).mtimeMs - startedAt) / 1000 : null;
  const bootSec = pong === null ? null : Math.max(0, Math.round(pong * 10) / 10);
  const inTime = answers.boot?.ok === true && bootSec <= cfg.bootSec;
  const pressed = Object.keys(answers).filter((k) => k.startsWith('press-') && answers[k]?.ok !== true);
  const moved = answers.playable?.ok === true && Number(answers.playable.tick) > Number(answers.boot?.tick);
  const clock = moved ? 'the game clock runs'
    : `the game clock does not run: ${answers.playable?.ok ? 'its tick stands still' : said('playable')}`;
  const keys = Object.keys(answers).filter((k) => k.startsWith('key-') && answers[k]?.ok !== true);
  const { screen, buttons, labels } = answers.menu || {};
  const ui = answers.menu?.ok === true ? { screen, buttons, labels } : null;
  const boot = bootSec === null ? 'it never answered' : `it answered after ${bootSec} s (limit ${cfg.bootSec} s)`;
  return { ui, bootSec, perf: answers.perf || null, checks: [
    check('boot', inTime, answers.boot?.ok === false ? `${boot}: ${said('boot')}` : boot),
    check('menu', Boolean(ui), ui ? `${buttons?.length || 0} button(s) on the first screen`
      : `the first screen was not listed: ${said('menu')}`),
    check('playable', !pressed.length && moved, pressed.length
      ? `button ${cfg.press[Number(pressed[0].slice(6))]}: ${said(pressed[0])}` : clock),
    check('input', !keys.length && answers.after?.ok === true, keys.length ? `key ${cfg.keys[Number(keys[0].slice(4))]}: ${said(keys[0])}`
      : answers.after?.ok ? `${cfg.keys.length} key(s) taken, the clock still runs` : `after the keys: ${said('after')}`),
  ] };
}

/** The checks of a player that only runs its tour: one picture shows it booted. */
function releaseChecks({ shots }) {
  const drawn = (readJson(path.join(shots, 'shots.json'), null)?.shots || []).filter((s) => s?.ok === true).length;
  return { ui: null, bootSec: null, checks: [
    check('boot', drawn > 0, drawn ? 'it drew its first scene' : 'it drew no frame'),
    check('input', null, 'not tested: a release build takes no scripted input'),
  ] };
}

function doorCheck({ info, playerDir, ship }) {
  if (info?.development !== false && !ship) return [];
  const { files, open } = openDoors(playerDir);
  const names = [...new Set(open.map((o) => `${o.door} in ${o.file}`))].join(', ');
  if (!files) return [check('dev-doors', ship ? false : null, `no compiled code found under ${slash(playerDir)}: not looked at`)];
  if (!open.length) return [check('dev-doors', true, `no dev door in ${files} assembly file(s)`)];
  return [check('dev-doors', ship ? false : null, `a release build still answers ${names}`)];
}

/**
 * One smoke run of `player` in outDir/<run>. bridge: false says the project has no -studioBridge.
 * { ok, kind, contract, checks: [{ id, ok (null: not tested), why }], warnings, ui, logPath, metrics }.
 */
export function runUnitySmoke({ root, player, outDir, cfg = {}, bridge = true, ship = false, deps = {} }) {
  const c = smokeConfig(cfg);
  const dir = path.join(outDir, `smoke-${new Date().toISOString().replace(/[-:.]/g, '')}-${process.pid}`);
  const playerDir = path.dirname(player);
  const info = readJson(path.join(playerDir, BUILD_INFO), null);
  const contract = ship || !bridge || info?.development === false ? 'release' : 'bridge';
  const box = path.join(dir, 'box');
  const shots = path.join(dir, 'shots');
  const logPath = path.join(dir, 'player.log');
  const script = smokeScript(c);
  let args;
  if (contract === 'bridge') {
    fillBox(box, script);
    args = ['-studioBridge', box, '-studioBridgeMode', 'blue', '-screen-width', '1280', '-screen-height', '720', '-screen-fullscreen', '0',
      '-logFile', logPath];
  } else {
    const list = path.join(dir, 'shot-list.json');
    writeJson(list, { presets: [{ preset: 'smoke', ui: true, settleFrames: 4 }] });
    args = ['-sliceShotTour', shots, '-studioShotList', list, '-batchmode', '-logFile', logPath];
  }
  let startedAt = 0;
  const start = deps.spawnSync || spawnSync;
  const run = launchPlayer({ root, player, args, logPath, timeoutMs: Math.round(c.timeoutSec * 1000),
    deps: { ...deps, spawnSync: (...a) => { startedAt = Date.now(); return start(...a); } } });
  if (run.kind === 'refused') {
    return { ok: false, kind: 'refused', contract, checks: [check('start', false, run.problems[0])], warnings: [], ui: null,
      logPath: null, metrics: {} };
  }
  const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
  const bad = logProblems(log);
  const got = contract === 'bridge' ? bridgeChecks({ box, script, startedAt, cfg: c }) : releaseChecks({ shots });
  const clean = log.trim() ? 'no exception, crash or shader error' : 'the player wrote no log';
  const checks = [...got.checks,
    check('log', log.trim() !== '' && !bad.length, bad.length
      ? `${bad.length} problem line(s), first: ${bad[0].kind}: ${bad[0].line}` : clean),
    check('exit', run.ok, run.ok ? 'it quit by itself with code 0' : run.problems[0]), ...doorCheck({ info, playerDir, ship })];
  const warnings = checks.filter((x) => x.ok === null).map((x) => `${x.id}: ${x.why}`);
  const out = { ok: checks.every((x) => x.ok !== false), kind: run.kind || 'ended', contract, checks, warnings,
    ui: got.ui, perf: got.perf || null, logPath,
    metrics: { bootSec: got.bootSec, exitCode: run.ok ? 0 : run.exitCode ?? null, logProblems: bad.length } };
  writeJson(path.join(dir, 'smoke.json'), out);
  return out;
}

function main(argv) {
  const get = (k) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : ''; };
  const root = path.resolve(get('root') || process.cwd());
  if (!get('exe')) {
    console.error('usage: node harness/unity-smoke.mjs --exe <Game.exe> [--out <dir>] [--root <studio>] [--ship] [--json]');
    return 2;
  }
  const outDir = path.resolve(root, get('out') || path.join('.studio', 'smoke'));
  const r = runUnitySmoke({ root, player: path.resolve(root, get('exe')), outDir,
    cfg: readJson(path.join(root, 'studio', 'game.json'), null)?.visual?.smoke, ship: argv.includes('--ship') });
  if (argv.includes('--json')) console.log(JSON.stringify(r, null, 2));
  else for (const x of r.checks) console.log(`${x.ok ? 'PASS' : x.ok === null ? 'SKIP' : 'FAIL'} ${x.id}: ${x.why}`);
  return r.ok ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
