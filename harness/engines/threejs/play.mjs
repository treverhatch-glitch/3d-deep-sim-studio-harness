/**
 * harness/engines/threejs/play.mjs — builds a Three.js game and looks at it in a browser: the checks every game gets and its own tests
 * (tests/play), pictures, and the smoke run of a build. The work in the browser is play-run.mjs, a process of its own.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from '../../fsafe.mjs';
import { acquireHeavy } from '../../heavy.mjs';
import { mainRoot } from '../../main-root.mjs';
import { browserBin, NO_BROWSER } from './browser.mjs';
import { runTool } from './deps.mjs';
import { readText, version } from './layout.mjs';

const RUN = fileURLToPath(new URL('./play-run.mjs', import.meta.url));
const LIMIT_MIN = 20;
/** Draw calls and triangles a frame may take. A game that needs more says so in engines.threejs.budgets (studio/game.json), by proposal. */
export const BUDGETS = Object.freeze({ draws: 350, triangles: 1500000 });
export const TARGETS = Object.freeze({ web: 'dist/index.html', page: 'dist/play.html' });
export const INFO = 'studio-build.json';
const settings = (root) => readJson(path.join(root, 'studio', 'game.json'), {})?.engines?.threejs || {};

/** At the machine's door: a browser that draws with the processor takes all of it. */
function atDoor(label, { heavyRoot, env = process.env, log }, work) {
  let place;
  try {
    place = acquireHeavy(heavyRoot || mainRoot(), label, { kind: 'browser', env, log });
  } catch (e) {
    if (e.code !== 'HEAVY_BUSY') throw e;
    return { ok: false, busy: true, problems: [`${label} did not start: ${e.message}`] };
  }
  try {
    return work();
  } finally {
    place.release();
  }
}

/**
 * target "web": dist/, a page and its files. "page": dist/play.html as well, one file that opens with a double click. "studio": the
 * build the tests open, with the studio's door in it. { ok, out, output, problems }
 */
export function build(dir, target = 'web', { out = null, env = process.env, log = () => {} } = {}) {
  const how = { web: [], page: ['--mode', 'page'], studio: ['--mode', 'studio'], store: [] }[target || 'web'];
  if (!how) return { ok: false, problems: [`unknown build target "${target}" (${Object.keys(TARGETS).join(', ')})`] };
  const dest = path.resolve(dir, out || 'dist');
  const r = runTool(dir, 'vite', ['build', ...how, '--outDir', dest, '--logLevel', 'error'], { env, log });
  const made = path.join(dest, target === 'page' ? 'play.html' : 'index.html');
  if (r.why || r.status !== 0 || !fs.existsSync(made)) {
    const said = `${r.stderr || ''}${r.stdout || ''}`
      .split('\n')
      .filter((l) => l.trim())
      .slice(0, 4)
      .join(' | ');
    return { ok: false, target, problems: [`the build failed: ${r.why || said || `exit ${r.status}`}`] };
  }
  if (target !== 'studio') writeJson(path.join(dest, INFO), { engine: 'threejs', three: version(dir), target, development: false });
  return { ok: true, target, out: dest, output: made, problems: [] };
}

/** What the browser saw: { ok, ran, results, stats, pictures, problems }. */
function look(o, { env = process.env } = {}) {
  if (!browserBin(env)) return { ok: false, ran: false, results: [], problems: [NO_BROWSER] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-look-'));
  const [out, said] = ['out.json', 'err.txt'].map((f) => path.join(dir, f));
  const err = fs.openSync(said, 'w');
  let got = null;
  try {
    const r = spawnSync(process.execPath, ['--no-warnings', RUN, JSON.stringify({ budgets: BUDGETS, ...o, out })], {
      stdio: ['ignore', 'ignore', err],
      windowsHide: true,
      timeout: LIMIT_MIN * 60000,
      env,
    });
    got = readJson(out, null);
    if (!got) {
      const why =
        readText(dir, 'err.txt')
          .split('\n')
          .filter((l) => /Error/.test(l))
          .slice(0, 2)
          .join(' | ') || 'no output';
      return {
        ok: false,
        ran: false,
        results: [],
        problems: [`the browser run ended with ${r.error?.code || `exit ${r.status}`}: ${why}`],
      };
    }
  } finally {
    fs.closeSync(err);
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 2, retryDelay: 100 });
  }
  const bad = got.results.filter((x) => !x.ok);
  return { ...got, ran: true, ok: !bad.length, problems: bad.map((x) => `${x.name}: ${x.why}`) };
}

/** The game's build with the studio's door, played: the checks of every game, then tests/play. */
export function playTests(dir, { heavyRoot, env = process.env, log = () => {}, shots = '' } = {}) {
  return atDoor('threejs play tests', { heavyRoot, env, log }, () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-play-'));
    try {
      const b = build(dir, 'studio', { out: dist, env, log });
      if (!b.ok) return { ok: false, results: null, problems: b.problems };
      const r = look(
        { dist, project: dir, own: true, tests: true, shots, budgets: { ...BUDGETS, ...settings(heavyRoot || mainRoot()).budgets } },
        { env },
      );
      const skipped = r.results.filter((x) => x.skipped).length;
      const failed = r.results.filter((x) => !x.ok);
      if (r.stats) log(`[threejs] a frame: ${r.stats.draws} draw calls, ${r.stats.triangles} triangles`);
      const results = r.ran
        ? {
            total: r.results.length,
            skipped,
            passed: r.results.length - failed.length - skipped,
            failed: failed.length,
            failures: failed.map((x) => ({ name: x.name })),
          }
        : null;
      return { ok: r.ok, results, stats: r.stats, problems: r.problems };
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });
}

/** Pictures of a whole game, from the title on: { ok, shots, dir, problems }. */
export function capture({
  root = mainRoot(),
  project,
  outDir,
  every = [20, 400, 1500, 2500, 3500, 3000],
  env = process.env,
  log = () => {},
}) {
  return atDoor('threejs pictures', { heavyRoot: root, env, log }, () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-shots-'));
    try {
      const b = build(project, 'studio', { out: dist, env, log });
      if (!b.ok) return { ok: false, shots: [], problems: b.problems };
      fs.mkdirSync(outDir, { recursive: true });
      const r = look({ dist, project, shots: outDir, pictures: every }, { env });
      return { ok: r.ok && r.pictures.length > 0, shots: r.pictures || [], dir: outDir, problems: r.problems };
    } finally {
      fs.rmSync(dist, { recursive: true, force: true });
    }
  });
}

/** A build for players: it has no door of the studio and says which build it is. { ok, problems } */
export function smoke({ player, ship = false }) {
  const dir = fs.statSync(player).isDirectory() ? player : path.dirname(player);
  const info = readJson(path.join(dir, INFO), null);
  const code = fs
    .readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => /\.(?:js|html)$/.test(f))
    .map((f) => readText(dir, f))
    .join('\n');
  const problems = [
    ...(info?.engine === 'threejs' ? [] : [`${INFO} is missing: the build is not finished`]),
    ...(ship && /window\.studio\s*=/.test(code) ? ["the studio's door (src/kit/bridge.ts) is in a build for players"] : []),
  ];
  return { ok: !problems.length, problems };
}
