/**
 * qa/units/perf.mjs — the speed probe, `npm run playthrough -- perf`, against the stand-in bridge's scripted
 * `perf` series (qa/fixtures/playthrough-bridge-perf.mjs) launched through the heavy lock. d1 a steady run passes, a p95
 * over the default budget warns and fails once the studio sets its own; d2 a straight-line leak fails with no config, a
 * sawtooth does not; d3 hitches counted, time-stamped and marked on the chart; d4 a held machine refuses (holder named),
 * --wait waits, --force runs not quiet and is never a baseline; d5 a 20% slower run than the last quiet pass on this
 * machine is a regression naming both builds, another machine's record is not compared; d6 a run with no display is
 * said and its frame times are not judged; d7 a recorded playthrough's inputs are sent again, --speed 4 is refused;
 * d8 a number the game does not give is null and "not given"; d9 a game that dies mid-run fails as hung or crashed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../../harness/png.mjs';
import { pinnedMachine } from './kit.mjs';

const CAPS = ['ping', 'ui', 'shot', 'dump', 'press', 'click', 'wait', 'speed', 'perf', 'quit'];
const scene = (perf, extra = {}) => ({
  caps: CAPS,
  counters: { money: 100, buildings: 0 },
  entities: [],
  perf,
  ...extra,
  buttons: [{ name: 'build', rect: [4, 30, 16, 10], image: 'ok', on: { counters: { money: -20, buildings: 1 } } }],
});
const SCENES = {
  steady: scene({}),
  slowp95: scene({ p95: 40 }),
  leak: scene({ memPerMin: 40 }),
  saw: scene({ sawtooth: { upPerMin: 40, every: 3 } }),
  hitchy: scene({
    hitches: [
      { window: 3, atSec: 34.5, ms: 120 },
      { window: 7, atSec: 71.2, ms: 60 },
    ],
  }),
  forced: scene({}),
  batch: scene({ rendered: false, p95: 80 }),
  missing: scene({ missing: ['gpuMb', 'draw', 'gcAllocKbPerFrame'] }),
  cmp: scene({ slow: 1.2 }, { build: 'b2' }),
  crash: scene({ crashAfter: 3 }),
  new: scene({}),
};
const CONFIG = (T, perf = {}) => ({
  box: '.studio/pf-box',
  project: '.',
  seed: 7,
  startModes: Object.keys(SCENES),
  answerWaitSec: 20,
  pingWaitSec: 40,
  launch: `node qa/fixtures/playthrough-bridge.mjs --box {box} --seed {seed} --start {start} --scene ${JSON.stringify(path.join(T, 'scenes')).slice(1, -1)}/{start}.json`,
  perf: { windowSec: 0.05, readWaitSec: 4, ...perf },
});
const MIN = ['--minutes', '0.02']; // 24 windows of the scene's 10 s clock: 4 minutes of game time

export default async function unit({ dir, report, tmpRoot }) {
  const T = path.join(tmpRoot, `s380d-${process.pid}`);
  const write = (f, v) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  };
  for (const [n, s] of Object.entries(SCENES)) write(path.join(T, 'scenes', `${n}.json`), s);
  const config = (perf) => write(path.join(dir, 'studio', 'playthrough.json'), CONFIG(T, perf));
  config();
  const env = (who) => {
    const e = { ...process.env, ...pinnedMachine(), STUDIO_HEAVY_SLOTS: '0', STUDIO_LOCK_OWNER: who, STUDIO_AGENT: who };
    for (const k of Object.keys(e)) if (/^GIT_/.test(k) || k === 'STUDIO_MAIN_ROOT') delete e[k];
    return e;
  };
  const pt = (who, ...a) => {
    const r = spawnSync(process.execPath, ['harness/playthrough.mjs', ...a, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: env(who),
      timeout: 240000,
      windowsHide: true,
    });
    let j = {};
    try {
      j = JSON.parse(String(r.stdout).trim().split('\n').pop());
    } catch {
      j = { code: r.status, lines: [String(r.stdout) + String(r.stderr)] };
    }
    return { ...j, status: r.status, text: (j.lines || []).join('\n') };
  };
  const perf = (start, ...a) => pt('perf-a', 'perf', '--start', start, ...MIN, ...a, '--by', 'perf-a');
  const recDir = (id) => path.join(dir, '.studio', 'perf', String(id));
  const man = (id) => {
    try {
      return JSON.parse(fs.readFileSync(path.join(recDir(id), 'manifest.json'), 'utf8'));
    } catch {
      return {};
    }
  };
  const windows = (id) => {
    try {
      return fs
        .readFileSync(path.join(recDir(id), 'windows.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const findings = (id) => {
    const d = path.join(recDir(id), 'findings');
    return fs.existsSync(d)
      ? fs
          .readdirSync(d)
          .sort()
          .map((f) => JSON.parse(fs.readFileSync(path.join(d, f, 'finding.json'), 'utf8')))
      : [];
  };
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const kids = [];
  const kit = { dir, report, T, pt, perf, recDir, man, windows, findings, imp, config, write, kids };
  try {
    await partA(kit);
    await partB(kit);
  } catch (e) {
    report('3.80 (d): the unit ran to its end', false, String(e?.stack || e).slice(0, 1500));
  } finally {
    for (const k of kids) {
      try {
        k.kill();
      } catch {
        /* ended */
      }
    }
    try {
      fs.rmSync(T, { recursive: true, force: true });
    } catch {
      /* temp */
    }
  }
}

async function partA({ dir, report, perf, man, windows, findings, imp, config }) {
  // d1: steady passes; p95 over the default warns; with the studio's own budget it fails and files work.
  const a = perf('steady');
  report('3.80 (d1): a steady series passes', a.code === 0 && man(a.id).verdict === 'pass' && windows(a.id).length >= 20, a.text);
  const b = perf('slowp95');
  report(
    '3.80 (d1): a p95 over the default budget is a warning, not a failure',
    b.code === 0 && man(b.id).verdict === 'warn' && /p95/.test(b.text) && /warning/i.test(b.text) && findings(b.id).length === 0,
    b.text,
  );
  config({ frameMsP95: 33.3 });
  const c = perf('slowp95');
  const next = fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  report(
    "3.80 (d1): with the studio's own frameMsP95 the same series fails, files a finding and a board task",
    c.code === 1 &&
      man(c.id).verdict === 'fail' &&
      findings(c.id).some((f) => f.check === 'budget:frameMsP95' && f.task) &&
      /playthrough perf:/.test(next),
    c.text,
  );
  config();

  // d2: a straight-line leak fails with no budget set; a sawtooth does not.
  const l = perf('leak');
  report(
    '3.80 (d2): memory rising 40 MB a minute fails with no config and names the growth',
    l.code === 1 && man(l.id).verdict === 'fail' && /400 MB per 10 min/.test(l.text) && findings(l.id).some((f) => f.check === 'leak'),
    l.text,
  );
  const s = perf('saw');
  report(
    '3.80 (d2): a sawtooth (rises and is collected) is not a leak',
    s.code === 0 && man(s.id).verdict !== 'fail' && !/leak/i.test(s.text),
    s.text,
  );

  // d3: hitches counted and time-stamped; the chart marks them.
  const h = perf('hitchy');
  const m = man(h.id);
  const { markX, COLORS } = await imp('harness/playthrough-perf-chart.mjs').catch(() => ({ markX: () => 0, COLORS: {} }));
  let png = null;
  try {
    png = decodePng(fs.readFileSync(path.join(dir, '.studio', 'perf', h.id, 'chart.png')));
  } catch {
    /* below */
  }
  const colourIn = (x, c) =>
    Boolean(png && c) &&
    Array.from({ length: png.height }, (_, y) => (y * png.width + x) * 4).some(
      (i) => png.rgba[i] === c[0] && png.rgba[i + 1] === c[1] && png.rgba[i + 2] === c[2],
    );
  const span = m.summary?.seconds || 0;
  report(
    '3.80 (d3): hitches are counted and time-stamped; the chart is written and marks them',
    m.summary?.hitches?.over50 === 2 &&
      m.summary?.hitches?.over100 === 1 &&
      JSON.stringify(m.hitches || []).includes('34.5') &&
      JSON.stringify(m.hitches || []).includes('71.2') &&
      Boolean(png) &&
      colourIn(markX(34.5, span), COLORS.hitch100) &&
      colourIn(markX(71.2, span), COLORS.hitch50) &&
      !colourIn(markX(150, span), COLORS.hitch100),
    `${h.text}\n${JSON.stringify(m.hitches)} span ${span}`,
  );

  // d8: a number the game does not give is null in the record and "not given" in the output.
  const g = perf('missing');
  const w = windows(g.id)[0] || {};
  const shown = (() => {
    const r = spawnSync(process.execPath, ['harness/playthrough.mjs', 'perf', 'show', g.id], {
      cwd: dir,
      encoding: 'utf8',
      windowsHide: true,
    });
    return `${r.stdout}${r.stderr}`;
  })();
  report(
    '3.80 (d8): a missing number is null in the record and "not given" in the output, never 0',
    g.code === 0 &&
      w.memory?.gpuMb === null &&
      w.draw === null &&
      w.gcAllocKbPerFrame === null &&
      /gpu[^\n]*not given/i.test(shown) &&
      /draw[^\n]*not given/i.test(shown) &&
      !/gpu[^\n]* 0 MB/i.test(shown),
    `${JSON.stringify(w)}\n${shown}`,
  );

  // d9: a game that dies mid-run fails as hung or crashed.
  const x = perf('crash');
  report(
    '3.80 (d9): a game that stops answering fails the run as hung or crashed',
    x.code === 1 && man(x.id).verdict === 'fail' && /hung or crashed/.test(x.text),
    x.text,
  );
}

async function partB({ dir, report, pt, perf, man, findings, imp, write, kids }) {
  // d4: the machine is held by a train stand-in.
  const lock = path.join(dir, '.studio', 'locks', 'heavy', '1-stand-in.json');
  const holder = (ms) => {
    const k = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${ms})`], { stdio: 'ignore', windowsHide: true });
    kids.push(k);
    write(lock, { pid: k.pid, kind: 'gates', state: 'in', label: 'merge train verify (stand-in)', owner: 'train', at: Date.now() });
    return k;
  };
  const k1 = holder(120000);
  const refused = perf('forced');
  const forced = perf('forced', '--force');
  k1.kill();
  fs.rmSync(lock, { force: true });
  holder(3000);
  const waited = perf('steady', '--wait');
  fs.rmSync(lock, { force: true });
  const after = perf('forced');
  report(
    '3.80 (d4): a held machine refuses with the holder named',
    refused.code === 1 && !refused.id && /merge train verify \(stand-in\)/.test(refused.text),
    refused.text,
  );
  report(
    '3.80 (d4): --wait waits for the machine, then runs',
    waited.code === 0 && Boolean(waited.id) && /waited/i.test(waited.text),
    waited.text,
  );
  report(
    '3.80 (d4): --force runs, the record says not quiet, and it is never a baseline',
    forced.code === 0 &&
      man(forced.id).quiet === false &&
      man(forced.id).forced === true &&
      man(after.id).baseline === null &&
      !String(after.text).includes(String(forced.id)),
    `${forced.text}\n${after.text}`,
  );

  // d5: a 20% slower run than the last quiet pass on this machine; another machine's record is not compared.
  const { machineId } = await imp('harness/playthrough-perf.mjs').catch(() => ({ machineId: () => 'm-none' }));
  const seed = (id, machine, build, p95, mean, started) =>
    write(path.join(dir, '.studio', 'perf', id, 'manifest.json'), {
      id,
      machine,
      build,
      key: 'idle|cmp',
      quiet: true,
      passed: true,
      forced: false,
      rendered: true,
      speed: 1,
      started,
      startupSec: null,
      verdict: 'pass',
      summary: {
        frameMs: { mean, p50: mean, p95, p99: 22, max: 30 },
        hitches: { over50: 0, over100: 0, perMin: 0 },
        peak: { totalMb: 800 },
      },
    });
  seed('pf-20261201-000000-aaa', machineId(), 'b1', 18, 16, '2026-12-01T00:00:00.000Z');
  seed('pf-20261202-000000-bbb', 'm-another-machine', 'bX', 10, 9, '2026-12-02T00:00:00.000Z');
  const r = perf('cmp');
  const reg = findings(r.id).filter((f) => String(f.check).startsWith('regress:'));
  report(
    '3.80 (d5): 20% slower than the last quiet pass on this machine is a regression finding naming both builds',
    reg.length > 0 &&
      reg.every((f) => /b1/.test(f.title + f.detail) && /b2/.test(f.title + f.detail)) &&
      man(r.id).baseline === 'pf-20261201-000000-aaa',
    r.text,
  );
  report(
    '3.80 (d5): a record from another machine is not compared',
    reg.length > 0 && !/bX/.test(r.text) && !reg.some((f) => /bX/.test(f.title + f.detail)),
    r.text,
  );
  const cmp = pt('perf-a', 'perf', 'compare', 'pf-20261201-000000-aaa', r.id);
  report('3.80 (d5): perf compare shows both runs side by side', cmp.code === 0 && /18/.test(cmp.text) && /21\.6/.test(cmp.text), cmp.text);

  // d6: a run with no display.
  write(path.join(dir, 'studio', 'playthrough.json'), {
    ...JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'playthrough.json'), 'utf8')),
    perf: { windowSec: 0.05, readWaitSec: 4, frameMsP95: 33.3 },
  });
  const b = perf('batch');
  report(
    '3.80 (d6): rendered: false is said and the frame-time budgets are not judged',
    b.code === 0 &&
      man(b.id).rendered === false &&
      man(b.id).verdict !== 'fail' &&
      /rendered: false/.test(b.text) &&
      /not judged/.test(b.text),
    b.text,
  );

  // d7: a recorded playthrough's inputs, sent again; a sped-up run is refused.
  const s = pt('blue-a', 'start', '--persona', 'blue', '--start', 'new', '--by', 'blue-a');
  pt('blue-a', 'do', s.id, 'press', '--name', 'build');
  pt('blue-a', 'do', s.id, 'wait', '--ticks', '5');
  pt('blue-a', 'do', s.id, 'press', '--name', 'build');
  pt('blue-a', 'end', s.id);
  const rp = pt('perf-a', 'perf', '--scenario', 'replay', s.id, ...MIN, '--by', 'perf-a');
  let log = [];
  try {
    log = fs
      .readFileSync(path.join(dir, '.studio', 'pf-box', rp.id, 'log.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
  } catch {
    /* below */
  }
  const inputs = log.filter((e) => ['press', 'wait'].includes(e.cmd)).map((e) => `${e.cmd}:${e.args.name || e.args.ticks}`);
  report(
    '3.80 (d7): the scenario from a recorded playthrough sends the same inputs',
    rp.code === 0 && JSON.stringify(inputs) === JSON.stringify(['press:build', 'wait:5', 'press:build']),
    `${rp.text}\n${JSON.stringify(inputs)}`,
  );
  const fast = perf('steady', '--speed', '4');
  report('3.80 (d7): --speed 4 without --force is refused', fast.code === 2 && !fast.id && /speed/i.test(fast.text), fast.text);
}
