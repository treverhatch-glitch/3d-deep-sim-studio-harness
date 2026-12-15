/**
 * qa/selftest-w5-builds.mjs: build folders of failed or crashed builds go first (harness/build-cleanup.mjs, build-marks.mjs).
 * Stand-in folders under tmpRoot; a playtest hold is a land-builds record plus engines.<x>.playtest in a scratch game.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const J = (x) => JSON.stringify(x);

export async function selftest({ dir, report, tmpRoot }) {
  const imp = (f) => import(pathToFileURL(path.join(dir, 'harness', f)).href);
  const bcm = await imp('build-cleanup.mjs');
  const marks = await imp('build-marks.mjs');
  const clean = await imp('engine-clean.mjs');
  const pj = await imp('janitor-pressure.mjs');

  let n = 0;
  const T0 = Date.parse('2026-12-01T00:00:00Z') / 1000;
  /** A scratch studio: { root, builds }. cfg adds keys to engines.unity.builds; extra to engines.unity. */
  const scene = ({ cfg = {}, extra = {}, folders }) => {
    n += 1;
    const root = path.join(tmpRoot, `s${n}`);
    const builds = path.join(tmpRoot, `b${n}`);
    fs.mkdirSync(path.join(root, 'studio'), { recursive: true });
    fs.mkdirSync(builds, { recursive: true });
    fs.writeFileSync(path.join(root, 'studio', 'game.json'), J({ engines: { unity: { builds: { dir: builds, keep: 3, ...cfg }, ...extra } } }));
    folders.forEach(([name, mark], i) => {
      const p = path.join(builds, name);
      fs.mkdirSync(p);
      fs.writeFileSync(path.join(p, 'Game.bin'), 'x');
      if (mark) marks.markBuild(p, { outcome: mark, commit: `c${i}` });
      fs.utimesSync(p, T0 + i * 100, T0 + i * 100);
    });
    return { root, builds, left: () => fs.readdirSync(builds).filter((x) => x.startsWith('gate-')).sort() };
  };
  const set = [['gate-1', 'pass'], ['gate-2', null], ['gate-3', 'fail'], ['gate-4', 'pass']];

  // A failed verdict: the crashed (unmarked, older than a marked one) and failed folders go first.
  let s = scene({ folders: set });
  let r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'fail', buildDir: path.join(s.builds, 'gate-4'), keepForPlaytest: false });
  report('W5-1: on a fail verdict the crashed and failed folders are deleted, and with no playtest no passing folder stays',
    s.left().length === 0 && r.removed.length === 4, J({ left: s.left(), r }));

  s = scene({ folders: set });
  s.hold = path.join(s.builds, 'gate-1');
  r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'fail', buildDir: path.join(s.builds, 'gate-4'), keepForPlaytest: 'gate-1' });
  report('W5-1: when a playtest holds a build exactly that one folder stays', J(s.left()) === J(['gate-1']), J(s.left()));

  s = scene({ folders: set });
  r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'pass', buildDir: path.join(s.builds, 'gate-4'), keepForPlaytest: false });
  report('W5-1: on a pass verdict with no playtest nothing is kept', s.left().length === 0, J(s.left()));

  s = scene({ folders: set });
  r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'pass', buildDir: path.join(s.builds, 'gate-4'), keepForPlaytest: true });
  report('W5-1: keepForPlaytest true keeps exactly the newest passing folder', J(s.left()) === J(['gate-4']), J(s.left()));

  // The playtest helper: a land build in the builds folder that the playtest has not promoted yet is held.
  s = scene({ folders: set, extra: { playtest: { dir: path.join(tmpRoot, 'pt1') } } });
  fs.mkdirSync(path.join(s.root, '.studio', 'engine'), { recursive: true });
  const out = path.join(s.builds, 'gate-2', 'Game.bin');
  fs.writeFileSync(path.join(s.root, '.studio', 'engine', 'unity-land-builds.json'), J([{ at: '2026-12-01T00:00:00Z', commit: 'abc1234', output: out, tasks: [] }]));
  const held = bcm.keepForPlaytest({ root: s.root, engine: 'unity' });
  r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'fail', buildDir: path.join(s.builds, 'gate-4') });
  fs.writeFileSync(path.join(s.root, '.studio', 'engine', 'unity-playtest.json'), J({ last: { commit: 'abc1234', folder: 'x' } }));
  const done = bcm.keepForPlaytest({ root: s.root, engine: 'unity' });
  report('W5-1: the playtest helper names the land build a playtest still waits for, and afterVerdict keeps only that folder',
    held === 'gate-2' && J(s.left()) === J(['gate-2']) && done === null, J({ held, done, left: s.left() }));

  s = scene({ cfg: { cleanup: false }, folders: set });
  const k = [bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'fail', buildDir: path.join(s.builds, 'gate-4'), keepForPlaytest: false }),
    bcm.afterTrainEnd({ root: s.root, engine: 'unity', outcome: 'red' }), bcm.underPressure({ root: s.root, engine: 'unity' })];
  report('W5-1: with builds.cleanup false the three calls remove nothing and mark nothing',
    s.left().length === 4 && k.every((x) => x.skipped) && marks.outcomeOf(path.join(s.builds, 'gate-4')) === 'pass', J({ left: s.left(), k }));

  // Safety: an outside folder, a link out of the builds folder, an unmarked newer folder (maybe still building).
  s = scene({ folders: [['gate-1', 'fail'], ['gate-2', 'pass'], ['gate-3', null]] });
  const outside = path.join(tmpRoot, `outside${n}`);
  fs.mkdirSync(path.join(outside, 'gate-9'), { recursive: true });
  fs.writeFileSync(path.join(outside, 'gate-9', 'keep.txt'), 'k');
  let linked = true;
  try { fs.symlinkSync(path.join(outside, 'gate-9'), path.join(s.builds, 'gate-0'), 'junction'); } catch { linked = false; }
  r = bcm.afterVerdict({ root: s.root, engine: 'unity', outcome: 'pass', buildDir: outside, keepForPlaytest: false });
  report('W5-1: a build dir outside the builds folder is not marked, a link out of the builds folder is never followed, and a newer unmarked folder stays',
    fs.existsSync(path.join(outside, 'gate-9', 'keep.txt')) && !fs.existsSync(path.join(outside, marks.MARK_FILE)) && linked
      && fs.existsSync(path.join(s.builds, 'gate-3')) && !fs.existsSync(path.join(s.builds, 'gate-1')) && !fs.existsSync(path.join(s.builds, 'gate-2')),
    J({ linked, left: s.left() }));

  // Pressure: failed folders before passing ones; the plan lists them in the same order.
  s = scene({ folders: [['gate-1', 'pass'], ['gate-2', 'fail'], ['gate-3', 'pass'], ['gate-4', 'crash']] });
  const items = bcm.pressureItems(s.root).map((i) => path.basename(i.path));
  const plan = await pj.pressurePlan({ root: s.root, freeGb: 1, floorGb: 1000, cfg: { caches: [] }, deps: { lanes: () => [] } });
  const planned = plan.items.filter((i) => i.kind === 'build').map((i) => path.basename(i.path));
  report('W5-1: underPressure plans failed and crashed folders before passing ones, and the janitor pressure plan uses that order',
    J(items) === J(['gate-2', 'gate-4', 'gate-1', 'gate-3']) && J(planned.slice(0, 2)) === J(['gate-2', 'gate-4']), J({ items, planned }));
  r = bcm.underPressure({ root: s.root, engine: 'unity' });
  report('W5-1: underPressure removes the failed folders and then the passing ones, writing one disk_janitor stats row',
    s.left().length === 0 && r.removed.slice(0, 2).join() === 'gate-2,gate-4' && fs.readFileSync(path.join(s.root, '.studio', 'stats', 'spool-disk_janitor.jsonl'), 'utf8').trim().split('\n').length === 1,
    J({ r, left: s.left() }));

  s = scene({ folders: [['gate-1', 'pass'], ['gate-2', 'fail'], ['gate-3', null], ['gate-4', 'pass']] });
  const ok = bcm.afterTrainEnd({ root: s.root, engine: 'unity', outcome: 'red' });
  const afterRed = s.left();
  s = scene({ folders: [['gate-1', 'pass'], ['gate-2', 'fail'], ['gate-3', 'crash']] });
  bcm.afterTrainEnd({ root: s.root, engine: 'unity', outcome: 'green' });
  report('W5-1: afterTrainEnd on red removes failed and crashed folders only, and on a green end removes nothing',
    J(afterRed) === J(['gate-1', 'gate-4']) && s.left().length === 3 && ok.removed.length === 2, J({ afterRed, ok }));

  // pruneBuilds: the default order is unchanged by the new options.
  s = scene({ folders: [['gate-1', 'fail'], ['gate-2', 'pass'], ['gate-3', 'pass'], ['gate-4', 'pass']] });
  const d = clean.pruneBuilds({ dir: s.builds, keep: 2, root: s.root });
  report('W5-1: pruneBuilds without order keeps the newest N by name as before', J(d.kept) === J(['gate-4', 'gate-3']) && d.removed.length === 2, J(d));
}
