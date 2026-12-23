#!/usr/bin/env node
/**
 * qa/fixtures/playthrough-bridge.mjs — a stand-in game bridge for the playthrough unit (qa/units/playthrough.mjs). It
 * answers the file mailbox wire (docs/PLAYTHROUGH.md) from a scripted scene, with no engine: a few buttons, counters,
 * entities that move per tick and a frame drawn with harness/png.mjs. Deterministic: the same scene, seed and inputs
 * give the same answers. It logs every command it received to <box>/log.jsonl, so a test can see what was sent.
 *   node qa/fixtures/playthrough-bridge.mjs --box <dir> --scene <file> [--seed n] [--start mode] [--save <file>] [--wire <file>]
 * The wire's command list (harness/playthrough-wire.json, or --wire) says which commands exist and which are red only.
 * It ends on `quit`, on a file <box>/stop, or after 5 idle minutes. `nav` and `preset` are answered in worldAnswer().
 */
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from '../../harness/png.mjs';
import { loadWire } from '../../harness/playthrough-wire-list.mjs';
import { perfAnswer } from './playthrough-bridge-perf.mjs';

const arg = (k) => { const i = process.argv.indexOf(k); const v = process.argv[i + 1]; return i >= 0 && v && !v.startsWith('--') ? v
  : ''; };
const box = path.resolve(arg('--box'));
const scene = JSON.parse(fs.readFileSync(arg('--scene'), 'utf8'));
const wire = arg('--wire') ? loadWire(arg('--wire')) : loadWire();
const W0 = scene.screen?.w || 128; const H0 = scene.screen?.h || 72;
const IN = path.join(box, 'in'); const OUT = path.join(box, 'out');
fs.mkdirSync(IN, { recursive: true }); fs.mkdirSync(OUT, { recursive: true });
const clone = (x) => JSON.parse(JSON.stringify(x));

function fresh() {
  return {
    tick: 0, seed: Number(arg('--seed') || 1), start: arg('--start') || 'new', actions: 0, speed: 1, w: W0, h: H0,
    counters: { ...(scene.counters || { money: 100 }) }, entities: clone(scene.entities || []), magenta: false,
    pausedBy: null, popupDone: false,
  };
}
const dropLost = (s) => { for (const k of scene.saveLoses || []) { const [a, b] = k.split('.'); if (b) delete s[a]?.[b];
  else delete s[k]; } return s; };
let S = fresh();
if (arg('--save')) S = dropLost(JSON.parse(fs.readFileSync(arg('--save'), 'utf8')));
const fromSave = Boolean(arg('--save'));

const reached = (s) => Object.fromEntries(Object.entries(scene.milestones || {})
  .map(([n, m]) => [n, Number(s.counters?.[m.counter] || 0) >= m.atLeast]));
const screenRect = (e) => (e.noRender ? null : [Math.round(e.pos[0] * 4), Math.round(S.h - 8 - e.pos[1] * 4), 6, 6]);

function step(ticks) {
  if (S.pausedBy) return;
  const drift = scene.drift && S.actions >= scene.drift.fromAction ? 0.5 : 0;
  for (const e of S.entities) {
    const v = e.state === 'moving' && !e.stuck ? (e.vel || [0, 0, 0]) : [0, 0, 0];
    e.pos = e.pos.map((p, i) => Math.round((p + (v[i] * ticks) / 10 + (i === 0 ? drift : 0)) * 1000) / 1000);
  }
  S.tick += scene.stall ? 0 : ticks;
}

function act(name) {
  const b = (scene.buttons || []).find((x) => x.name === name || x.text === name);
  if (!b) return { ok: false, error: `no button ${name}` };
  if (S.pausedBy && b.name !== scene.popup?.button) return { ok: true, blocked: S.pausedBy };
  if (S.pausedBy) { S.pausedBy = null; S.popupDone = true; return { ok: true }; }
  S.actions += 1;
  for (const [k, d] of Object.entries(b.on?.counters || {})) S.counters[k] = Number(S.counters[k] || 0) + d;
  if (b.on?.spawn) S.entities.push(clone(b.on.spawn));
  if (b.on?.magenta) S.magenta = true;
  if (scene.popup && !S.popupDone && S.actions >= scene.popup.afterAction) S.pausedBy = scene.popup.name;
  return { ok: true };
}

function draw(file) {
  const { w, h } = S;
  const rgba = new Uint8Array(w * h * 4);
  const put = (x, y, c) => { if (x < 0 || y < 0 || x >= w || y >= h) return; const i = (y * w + x) * 4; rgba[i] = c[0];
    rgba[i + 1] = c[1]; rgba[i + 2] = c[2]; rgba[i + 3] = 255; };
  const box2 = (r, c) => { for (let y = r[1]; y < r[1] + r[3]; y++) for (let x = r[0]; x < r[0] + r[2]; x++) put(x, y, c); };
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) put(x, y, (x >> 3) % 2 === (y >> 3) % 2 ? [40, 60, 80] : [50, 74, 96]);
  for (const b of scene.buttons || []) if (!b.hidden) box2(b.rect, [200, 200, 190]);
  box2([2, h - 4, Math.max(0, Math.min(w - 4, Math.round(Number(S.counters.money || 0) / 4))), 3], [230, 200, 40]);
  for (let i = 0; i < Number(S.counters.buildings || 0); i++) box2([4 + i * 10, 4, 8, 8], [120, 220, 120]);
  for (const e of S.entities) { const r = screenRect(e); if (r) box2(r, [240, 120, 60]); }
  if (S.magenta) box2([20, 16, Math.round(w * 0.6), Math.round(h * 0.6)], [255, 0, 255]);
  if (S.pausedBy) box2([30, 20, 60, 30], [250, 250, 250]);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, encodePng({ width: w, height: h, rgba }));
  return { file, w, h };
}

function dump() {
  return {
    tick: S.tick, clock: S.tick / 10, seed: S.seed, fps: scene.fps ?? 60, money: S.counters.money, counters: { ...S.counters },
    pausedBy: S.pausedBy, milestones: reached(S), overlaps: scene.overlaps || [],
    entities: S.entities.map((e) => ({ id: e.id, kind: e.kind, state: e.state, pos: e.pos, vel: e.vel, screenRect: screenRect(e) })),
  };
}

const ui = () => ({
  screen: { w: S.w, h: S.h },
  buttons: (scene.buttons || []).filter((b) => !b.hidden)
    .map((b) => ({ name: b.name, text: b.text || b.name,
      at: `${Math.round(b.rect[0] + b.rect[2] / 2)},${Math.round(b.rect[1] + b.rect[3] / 2)}`, rect: b.rect, enabled: true,
        image: b.image ?? null })),
  labels: [`money ${S.counters.money}`, ...(S.pausedBy ? [S.pausedBy] : [])],
  panels: S.pausedBy ? [{ name: S.pausedBy, rect: [30, 20, 60, 30] }] : [],
});

const savePath = (slot) => path.join(box, 'saves', `${slot || 'auto'}.json`);
function answer(c) {
  const caps = scene.caps || [];
  if (!wire.commands.includes(c.cmd)) return { ok: false, error: `unknown ${c.cmd}` };
  if (scene.mode === 'blue' && wire.redOnly.includes(c.cmd)) return { ok: false, error: 'blue mode' };
  if (!caps.includes(c.cmd)) return { ok: false, error: `not in caps: ${c.cmd}` };
  switch (c.cmd) {
    case 'ping': return { ok: true, proto: 1, game: scene.game || 'stand-in', build: scene.build || 'b1', mode: scene.mode || 'blue',
      tick: S.tick, clock: S.tick / 10, speed: S.speed, paused: Boolean(S.pausedBy), caps,
        ...(fromSave ? { save: arg('--save'), saveLoaded: !scene.saveRefused } : {}) };
    case 'ui': return { ok: true, ...ui() };
    case 'shot': return { ok: true, ...draw(c.file) };
    case 'dump': fs.mkdirSync(path.dirname(c.file), { recursive: true }); fs.writeFileSync(c.file, JSON.stringify(dump()));
      return { ok: true, file: c.file };
    case 'press': case 'act': return act(c.name || c.text || c.action);
    case 'click': { const b = (scene.buttons || []).find((x) => c.x >= x.rect[0] && c.x < x.rect[0] + x.rect[2] && c.y >= x.rect[1]
      && c.y < x.rect[1] + x.rect[3]); return b ? act(b.name) : { ok: true }; }
    case 'key': case 'scroll': case 'drag': return { ok: true };
    case 'wait': {
      step(Number(c.ticks ?? Math.round(Number(c.seconds || 0) * 10)));
      return scene.stall && c.stallSeconds ? { ok: false, error: `the clock did not move for ${c.stallSeconds} s`, tick: S.tick }
        : { ok: true, tick: S.tick };
    }
    case 'speed': S.speed = Number(c.x) || 1; return { ok: true, speed: S.speed };
    case 'resize': S.w = Number(c.w); S.h = Number(c.h); return { ok: true };
    case 'save': fs.mkdirSync(path.join(box, 'saves'), { recursive: true }); fs.writeFileSync(savePath(c.slot), JSON.stringify(S));
      return { ok: true, file: savePath(c.slot) };
    case 'load': S = dropLost(JSON.parse(fs.readFileSync(savePath(c.slot), 'utf8'))); return { ok: true, tick: S.tick };
    case 'burst': {
      const files = []; const ticks = [];
      for (let i = 0; i < Number(c.frames || 4); i++) { if (i) step(Number(c.everyTicks || 5));
        files.push(draw(path.join(c.dir, `frame-${i}.png`)).file); ticks.push(S.tick); }
      return { ok: true, dir: c.dir, everyTicks: Number(c.everyTicks || 5), files, ticks };
    }
    case 'state': return { ok: true, state: dump() };
    case 'nav': case 'preset': return worldAnswer(c);
    case 'perf': return perfAnswer(scene, c);
    case 'tune': return tuneAnswer(c);
    case 'quit': return { ok: true };
    default: return { ok: true, idle: true }; // on the wire's list, with no behaviour here
  }
}

// The world's commands (docs/WORLD.md): nav writes the scene's walk map (scene.nav) where the harness asks; preset keeps
// the mood and camera it was given and says what it applied (a stand-in has no post-processing to apply).
function worldAnswer(c) {
  if (c.cmd === 'nav') {
    if (!scene.nav) return { ok: false, error: 'this scene has no walk map' };
    fs.mkdirSync(path.dirname(c.file), { recursive: true });
    fs.writeFileSync(c.file, JSON.stringify(scene.nav));
    return { ok: true, file: c.file, ...(scene.level ? { level: scene.level } : {}) };
  }
  const applied = []; const skipped = [];
  if (c.moodData) { S.mood = c.mood; applied.push('sun', 'ambient', 'fog'); if (c.moodData.post) skipped.push('post'); }
  if (c.cameraData) { S.camera = c.camera; applied.push('camera'); }
  return applied.length ? { ok: true, applied, skipped } : { ok: false, error: 'preset needs moodData or cameraData' };
}

// The sliders (docs/TUNING.md): scene.knobs move inside their range, and what cannot be done is said by name.
function tuneAnswer(c) {
  const refused = [];
  for (const [id, v] of Object.entries(c.set || {})) {
    const k = (scene.knobs || []).find((x) => x.id === id);
    if (!k) refused.push(`no knob ${id}`);
    else if (v < k.min || v > k.max) refused.push(`${id} goes from ${k.min} to ${k.max}, not ${v}`);
    else k.value = v;
  }
  return { ok: true, knobs: scene.knobs || [], refused };
}

let idle = Date.now();
function loop() {
  if (fs.existsSync(path.join(box, 'stop')) || Date.now() - idle > 300000) process.exit(0);
  for (const f of fs.readdirSync(IN).filter((x) => x.endsWith('.json')).sort()) {
    const p = path.join(IN, f);
    let c;
    try { c = JSON.parse(fs.readFileSync(p, 'utf8')); } catch { continue; }
    fs.rmSync(p, { force: true });
    fs.appendFileSync(path.join(box, 'log.jsonl'), `${JSON.stringify({ cmd: c.cmd, name: c.name || null, args: c })}\n`);
    let a;
    try { a = answer(c); } catch (e) { a = { ok: false, error: String(e.message || e) }; }
    const tmp = path.join(OUT, `${f}.tmp`);
    fs.writeFileSync(tmp, JSON.stringify(a));
    fs.renameSync(tmp, path.join(OUT, f));
    idle = Date.now();
    if (c.cmd === 'quit') process.exit(0);
  }
  setTimeout(loop, 15);
}
loop();
