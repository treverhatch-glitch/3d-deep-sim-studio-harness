#!/usr/bin/env node
/**
 * qa/verify-built-player.mjs — scripts/built-player-smoke.mjs against a stand-in player: a program that answers the bridge as
 * a build does, with one fault planted at a time. So this proves that the smoke test can refuse. That a real build passes it is
 * the job built-player of .github/workflows/unity-versions.yml.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { smoke } from '../scripts/built-player-smoke.mjs';

const HERE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const T = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'verify-player-')));
let passed = 0;
let total = 0;
const ok = (name, good, seen = '') => {
  total += 1;
  if (good) passed += 1;
  console.log(good ? `PASS ${name}` : `FAIL ${name} -> ${JSON.stringify(seen).slice(0, 1200)}`);
};

const player = path.join(T, 'player.mjs');
fs.writeFileSync(
  player,
  `import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from ${JSON.stringify(pathToFileURL(path.join(HERE, 'harness', 'png.mjs')).href)};
const arg = (k) => process.argv[process.argv.indexOf(k) + 1];
const fault = process.env.PLAYER_FAULT || '';
const box = arg('-studioBridge');
fs.writeFileSync(arg('-logFile'), fault === 'exception' ? 'NullReferenceException: Object reference not set\\n' : 'Initialize engine version\\n');
if (fault === 'dead') process.exit(1);
let s = { tick: 0, units: 1 }; let kept = null; let paused = false; const auto = process.argv.includes('-studioAutoplay');
const [w, h] = [160, 90];
const draw = () => { const rgba = new Uint8Array(w * h * 4); for (let i = 0; i < w * h; i++) { const x = i % w; const y = (i / w) | 0;
  const c = fault === 'blank' ? [20, 20, 20] : fault === 'pink' && x < 40 ? [255, 0, 255] : fault !== 'frozen' && Math.abs(x - (s.tick / 4) % w) < 6 ? [240, 200, 40] : [x, y * 2, 90];
  rgba.set([...c, 255], i * 4); } return encodePng({ width: w, height: h, rgba }); };
const answers = {
  ping: () => ({}), ui: () => ({ buttons: fault === 'no-button' ? [] : [{ name: paused ? 'Go on' : 'Pause', at: '20,20', enabled: true }] }),
  dump: (c) => { fs.writeFileSync(c.file, JSON.stringify({ tick: s.tick, entities: [{ id: 'hero', pos: [s.units, 0, 0] }], milestones: { won: auto && s.tick >= 300 && fault !== 'cannot-be-won' } })); return { file: c.file }; },
  shot: (c) => { fs.writeFileSync(c.file, draw()); return { file: c.file }; },
  click: () => { if (fault !== 'no-pause') paused = !paused; return {}; }, key: () => { if (fault !== 'deaf') s.units += 1; return {}; },
  wait: (c) => { if (fault !== 'stopped' && !paused) s.tick = Math.min(300, s.tick + Math.ceil(c.seconds * 20)); return {}; },
  save: () => { kept = { ...s }; return {}; }, load: () => { s = fault === 'bad-load' ? { tick: 0, units: 1 } : { ...kept }; return {}; },
  quit: () => { setTimeout(() => process.exit(0), 50); return {}; } };
for (const d of ['in', 'out']) fs.mkdirSync(path.join(box, d), { recursive: true });
setInterval(() => { for (const f of fs.readdirSync(path.join(box, 'in')).filter((n) => n.endsWith('.json'))) {
  const c = JSON.parse(fs.readFileSync(path.join(box, 'in', f), 'utf8')); fs.rmSync(path.join(box, 'in', f));
  const out = path.join(box, 'out', f); fs.writeFileSync(out + '.tmp', JSON.stringify({ ok: true, ...answers[c.cmd](c) })); fs.renameSync(out + '.tmp', out); } }, 5);
setTimeout(() => process.exit(3), 60000);
`,
);

const run = async (fault, seconds = 60) => {
  process.env.PLAYER_FAULT = fault;
  return smoke({
    exe: player,
    wrap: [process.execPath],
    out: path.join(T, fault || 'good'),
    seconds,
    startSeconds: 4,
    kit: { ticks: 20, keys: ['d', 'space'] },
  });
};
try {
  const good = await run('');
  ok(
    'a player that plays passes: a minute of its own time over several games, frames kept, a pause, a save that came back, a win',
    !good.problems.length &&
      good.playedSeconds >= 60 &&
      good.games.length >= 3 &&
      good.games[0].loaded === true &&
      good.games.at(-1).won &&
      fs.existsSync(path.join(T, 'good', 'game1-00.png')) &&
      fs.existsSync(path.join(T, 'good', 'report.json')),
    good.problems,
  );
  for (const [fault, words] of [
    ['dead', /did not answer a ping|wrote no log/],
    ['blank', /is blank/],
    ['pink', /pink of a missing shader/],
    ['frozen', /the same picture/],
    ['deaf', /never moved/],
    ['no-button', /pause button/],
    ['no-pause', /pause button/],
    ['cannot-be-won', /did not win the build/],
    ['stopped', /only 0\.0 s/],
    ['bad-load', /came back as tick 0/],
    ['exception', /NullReferenceException/],
  ]) {
    const r = await run(fault);
    ok(
      `${fault}: refused, and why`,
      r.problems.some((p) => words.test(p)),
      r.problems,
    );
  }
} catch (e) {
  ok('the suite ran to its end', false, e.stack);
} finally {
  fs.rmSync(T, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log(`BUILT-PLAYER verify summary: ${passed}/${total} PASS`);
process.exitCode = passed === total ? 0 : 1;
