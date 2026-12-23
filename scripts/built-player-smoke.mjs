#!/usr/bin/env node
/**
 * scripts/built-player-smoke.mjs — does the built player play? It starts a real build and plays it through its playthrough bridge
 * with real keys and clicks until a minute of the game's own time has gone by: it pauses, goes on, saves and loads on the way and
 * takes frames. Then the policy that wins plays the same build to its end (-studioAutoplay). Judged: the clock ran, the keys moved
 * the hero, a load brings the saved game back, the frames show a picture that changes and is not pink, the log holds no exception,
 * the game can be won. The keys and the clock are "play" in the game's kit.json.
 *   node scripts/built-player-smoke.mjs --exe <player> --out <folder> --kit <kit.json> [--seconds 60] [-- <player arguments>]
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { isMain } from '../harness/is-main.mjs';
import { parseArgs } from 'node:util';
import { killHolderTree } from '../harness/heavy.mjs';
import { decodePng } from '../harness/png.mjs';
import { pingUntil, send } from '../harness/playthrough-wire.mjs';
import { spawnedIdentity } from '../harness/proc-identity.mjs';

const GAMES_MAX = 8;
const STEP_SECONDS = 2;
/** Seconds of the game between two frames of the game the policy plays. */
const WATCH_SECONDS = 3;
const SHOT_EVERY = 2;
const START_SECONDS = 120;
const BROKEN = /\b\w*Exception\b|Shader error|shader is not supported|\bCrash!!!|Aborting batchmode/;

/** One frame in numbers: how many different colours, how much it varies, how much of it is the pink of a missing shader. */
export function frameNumbers({ width, height, rgba }) {
  const colours = new Set();
  let sum = 0; let squares = 0; let pink = 0;
  const n = width * height;
  for (let i = 0; i < n * 4; i += 4) {
    const [r, g, b] = [rgba[i], rgba[i + 1], rgba[i + 2]];
    colours.add(((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4));
    const light = 0.299 * r + 0.587 * g + 0.114 * b;
    sum += light; squares += light * light;
    if (r > 230 && b > 230 && g < 40) pink += 1;
  }
  const mean = sum / n;
  return { colours: colours.size, spread: Math.sqrt(Math.max(0, squares / n - mean * mean)), pink: pink / n };
}

/** The share of pixels that differ between two frames of one size; 1 when the sizes differ. */
export function changed(a, b) {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let n = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    if (Math.abs(a.rgba[i] - b.rgba[i]) + Math.abs(a.rgba[i + 1] - b.rgba[i + 1]) + Math.abs(a.rgba[i + 2] - b.rgba[i + 2]) > 24) n += 1;
  }
  return n / (a.width * a.height);
}

/** What is wrong with the games that were played: [] when the player is fit to be called playable. */
export function judge({ games, seconds, ticks }) {
  const bad = [];
  const played = games.reduce((s, g) => s + (g.auto ? 0 : g.ticks), 0) / ticks;
  if (played < seconds) bad.push(`only ${played.toFixed(1)} s of the game's own time went by, not ${seconds}`);
  for (const g of games) {
    const at = `game ${g.n} (seed ${g.seed})`;
    for (const e of g.errors) bad.push(`${at}: ${e}`);
    if (g.auto) { if (!g.won) bad.push(`${at}: the policy that wins did not win the build (it stopped at tick ${g.ticks})`); }
    else if (!g.answered) bad.push(`${at}: ${g.presses} key presses, and the hero never moved`);
    if (g.paused === false) bad.push(`${at}: the pause button did not stop the game, or it did not go on`);
    if (!g.frames.length) bad.push(`${at}: it gave no frame`);
    for (const f of g.frames) {
      if (f.colours < 6 || f.spread < 3) bad.push(`${at}: ${f.name} is blank (${f.colours} colours, spread ${f.spread.toFixed(1)})`);
      if (f.pink > 0.01) bad.push(`${at}: ${f.name} is ${Math.round(f.pink * 100)}% the pink of a missing shader`);
    }
    if (g.frames.length > 1 && !(g.moved > 0.0005)) bad.push(`${at}: its first and last frame are the same picture`);
    for (const l of g.log) bad.push(`${at}: the player's log: ${l}`);
  }
  if (!games.some((g) => g.loaded === true)) bad.push('no saved game came back as it was saved');
  return bad;
}

const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

function start({ exe, wrap, extra, box, log, seed }) {
  fs.mkdirSync(box, { recursive: true });
  const args = [...extra, '-studioBridge', box, '-studioBridgeMode', 'red', '-studioSeed', String(seed), '-logFile', log];
  const words = [...wrap, exe, ...args];
  const child = spawn(words[0], words.slice(1), { stdio: 'inherit', windowsHide: true, detached: process.platform !== 'win32' });
  child.on('error', (e) => { child.failed = e.message; });
  return { child, identity: spawnedIdentity(child.pid, words[0]) };
}

/** What a game answers and shows: one conversation with a running player. */
function talk(g, box, dir) {
  const ask = (cmd, args = {}) => {
    const r = send(box, cmd, args, { waitSec: 60 });
    if (!r.ok) throw new Error(`${cmd}: ${r.error}`);
    return r;
  };
  const dump = () => JSON.parse(fs.readFileSync(ask('dump', { file: path.join(box, 'dump.json') }).file, 'utf8'));
  const shot = () => {
    const name = `${g.auto ? 'auto' : 'game'}${g.n}-${String(g.frames.length).padStart(2, '0')}.png`;
    const file = path.join(dir, name);
    fs.copyFileSync(ask('shot', { file: path.join(box, name) }).file, file);
    const image = decodePng(fs.readFileSync(file));
    g.frames.push({ name, ...frameNumbers(image) });
    if (g.first) g.moved = Math.max(g.moved, changed(g.first, image)); else g.first = image;
  };
  const press = (name) => {
    const button = ask('ui').buttons.find((b) => b.enabled && b.name === name);
    if (button) { const [x, y] = String(button.at).split(',').map(Number); ask('click', { x, y }); }
    return Boolean(button);
  };
  return { ask, dump, shot, press };
}

/** The pause button stops the clock, and "Go on" starts it. */
function pauses({ ask, dump, shot, press }) {
  if (!press('Pause')) return false;
  ask('wait', { seconds: 0.5, stallSeconds: 2 });
  const stood = dump().tick;
  shot();
  ask('wait', { seconds: 0.5, stallSeconds: 2 });
  const still = dump().tick === stood;
  if (!press('Go on')) return false;
  ask('wait', { seconds: 1 });
  return still && dump().tick > stood;
}

/** Plays one game with keys to its end, or until `ticksLeft` ticks went by. */
function play(g, box, dir, ticksLeft, kit) {
  const t = talk(g, box, dir);
  const [go, act] = kit.keys;
  const counted = (d) => JSON.stringify(d.entities?.find((e) => e.id === 'hero')?.pos);
  let now = t.dump();
  const from = now.tick;
  t.shot();
  for (let step = 0; g.ticks < ticksLeft; step += 1) {
    const before = now;
    t.ask('key', { key: step % 2 ? `${go}+${act}` : go, seconds: STEP_SECONDS / 2 });
    t.ask('key', { key: act, seconds: 0.2 });
    g.presses += 2;
    // A menu that came up in play (an upgrade to choose) is answered by its first button.
    const menu = t.ask('ui').buttons.filter((b) => b.enabled);
    if (menu.length > 1 && !menu.some((b) => /^(Play again|Pause)$/.test(b.name))) t.press(menu[0].name);
    t.ask('wait', { seconds: STEP_SECONDS / 2, stallSeconds: 3 });
    now = t.dump();
    g.ticks = now.tick - from;
    if (counted(now) !== counted(before)) g.answered += 1;
    if (step === 1 && g.paused === null) { g.paused = pauses(t); now = t.dump(); }
    if (step === 2 && g.loaded === null) {
      t.ask('save', { slot: 'smoke' });
      const saved = t.dump();
      t.ask('wait', { seconds: STEP_SECONDS, stallSeconds: 3 });
      t.ask('load', { slot: 'smoke' });
      const back = t.dump();
      // The clock runs on between the commands: a tick or two is not another game.
      g.loaded = Math.abs(back.tick - saved.tick) <= kit.ticks;
      if (!g.loaded) g.errors.push(`the saved game (tick ${saved.tick}) came back as tick ${back.tick}`);
      now = back;
    }
    if (step % SHOT_EVERY === 1) t.shot();
    if (now.tick === before.tick) break; // the game is over
  }
  t.shot();
  send(box, 'quit', {}, { waitSec: 10 });
}

/** The policy plays; a frame every few seconds until the game has an end. */
function watch(g, box, dir) {
  const t = talk(g, box, dir);
  for (let now = t.dump(), before = -1; now.tick !== before; now = t.dump()) {
    before = now.tick;
    t.shot();
    t.ask('wait', { seconds: WATCH_SECONDS, stallSeconds: 5 });
    g.ticks = now.tick;
    g.won = Boolean(now.milestones?.won);
  }
  const end = t.dump();
  g.ticks = end.tick;
  g.won = Boolean(end.milestones?.won);
  t.shot();
  send(box, 'quit', {}, { waitSec: 10 });
}

export async function smoke({ exe, out, kit, seconds = 60, wrap = [], extra = [], startSeconds = START_SECONDS }) {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  const games = [];
  const ticks = () => games.reduce((s, g) => s + (g.auto ? 0 : g.ticks), 0);
  const one = async (g, run) => {
    games.push(g);
    const box = path.join(out, `bridge${g.n}`);
    const log = path.join(out, `player${g.n}.log`);
    const p = start({ exe, wrap, extra: g.auto ? [...extra, '-studioAutoplay'] : extra, box, log, seed: g.seed });
    try {
      const ping = pingUntil(box, { pingWaitSec: startSeconds });
      if (!ping.ok) throw new Error(p.child.failed || ping.error);
      run(box);
    } catch (e) { g.errors.push(e.message); }
    for (let i = 0; i < 50 && p.child.exitCode === null; i += 1) await wait(100);
    if (p.child.exitCode === null) killHolderTree({ pid: p.child.pid, identity: p.identity });
    delete g.first;
    const text = fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '';
    if (!text) g.errors.push('the player wrote no log');
    g.log = [...new Set(text.split(/\r?\n/).filter((l) => BROKEN.test(l)))].slice(0, 5);
  };
  const fresh = (n, seed) => ({ n, seed, ticks: 0, presses: 0, answered: 0, frames: [], moved: 0, errors: [], log: [] });
  const fine = () => games.every((g) => !g.errors.length);
  while (games.length < GAMES_MAX && ticks() < seconds * kit.ticks && fine()) {
    const n = games.length + 1;
    const g = { ...fresh(n, 1336 + n), loaded: games.some((x) => x.loaded) ? undefined : null, paused: n > 1 ? undefined : null };
    await one(g, (box) => play(g, box, out, seconds * kit.ticks - ticks(), kit));
  }
  if (fine()) {
    const g = { ...fresh(games.length + 1, 1), auto: true, won: false };
    await one(g, (box) => watch(g, box, out));
  }
  const problems = judge({ games, seconds, ticks: kit.ticks });
  const report = { exe: path.basename(exe), seconds, playedSeconds: ticks() / kit.ticks, games, problems };
  fs.writeFileSync(path.join(out, 'report.json'), `${JSON.stringify(report, null, 1)}\n`);
  return report;
}

if (isMain(import.meta.url)) {
  const cut = process.argv.indexOf('--', 2);
  const own = process.argv.slice(2, cut < 0 ? undefined : cut);
  const text = { type: 'string' };
  const { values: v } = parseArgs({ args: own, options: { exe: text, out: text, kit: text, seconds: text, wrap: text } });
  const kit = v.kit ? JSON.parse(fs.readFileSync(v.kit, 'utf8')).play : null;
  if (!v.exe || !v.out || !kit) {
    console.error('Usage: node scripts/built-player-smoke.mjs --exe <player> --out <folder> --kit <kit.json> [--seconds 60]');
    process.exit(2);
  }
  const r = await smoke({ exe: path.resolve(v.exe), out: path.resolve(v.out), kit, seconds: Number(v.seconds || 60),
    wrap: (v.wrap || '').split(' ').filter(Boolean), extra: cut < 0 ? [] : process.argv.slice(cut + 1) });
  for (const g of r.games) {
    const did = g.auto ? `the policy ${g.won ? 'won' : 'did not win'}` : `${g.presses} presses, ${g.answered} answered`;
    console.log(`[built-player] game ${g.n}, seed ${g.seed}: ${g.ticks} ticks, ${did}, `
      + `${g.frames.length} frames, the frames ${(g.moved * 100).toFixed(2)}% different`);
  }
  for (const p of r.problems) console.error(`[built-player] FAIL ${p}`);
  if (!r.problems.length) console.log(`[built-player] PASS ${r.playedSeconds.toFixed(0)} s of play in ${r.games.length} game(s)`);
  process.exitCode = r.problems.length ? 1 : 0;
}
