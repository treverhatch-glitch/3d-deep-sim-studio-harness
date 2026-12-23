/**
 * qa/units/walk-bridge.mjs — unit 380c's preset and bridge checks (qa/units/walk.mjs runs them).
 * c7 presets: the starter presets pass; out-of-range values, a colour that does not parse and a level naming a missing
 * preset fail; an unused preset and a palette far from the game's style warn. c8 the stand-in bridge answers `nav` and
 * `preset`; a playthrough start with `nav` in caps runs the walk check and records what fails as a finding; a player's
 * own commands cannot include `nav` (the harness sends it), while `preset` goes out with the preset's data.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export async function bridgeChecks(kit) {
  presetChecks(kit);
  await playthroughChecks(kit);
}

function presetChecks({ dir, report, world, write, worldCfg }) {
  const list = world('presets', 'list');
  const clean = world('presets', 'check');
  const names = (list.j.moods || []).concat(list.j.cameras || []);
  report(
    '3.80 (c7): the starter presets (noon, dusk, overcast; orbit, top, follow) are listed and pass the check',
    ['noon', 'dusk', 'overcast', 'orbit', 'top', 'follow'].every((n) => names.includes(n)) &&
      clean.status === 0 &&
      !(clean.j.errors || []).length,
    list.text + clean.text,
  );
  const moods = path.join(dir, 'studio', 'world', 'moods');
  write(path.join(moods, 'hot.json'), {
    sun: { color: '#ffeecc', intensity: 500, pitch: 45, yaw: 0 },
    fog: { color: 'nope', density: 0.01 },
  });
  write(path.join(moods, 'neon.json'), { sun: { color: '#ffffff', intensity: 1, pitch: 50, yaw: 30 }, palette: ['#ff00ff', '#00ff00'] });
  write(path.join(dir, 'studio', 'art', 'style.json'), { palette: ['#203040', '#304050'] });
  worldCfg({
    levels: [
      { name: 'yard', paths: ['game/yard'], mood: 'neon', camera: 'nowhere' },
      { name: 'hall', paths: ['game/hall'], mood: 'hot', camera: 'orbit' },
    ],
  });
  const bad = world('presets', 'check');
  const errs = (bad.j.errors || []).join('\n');
  const warns = (bad.j.warnings || []).join('\n');
  report(
    '3.80 (c7): an out-of-range value, a colour that does not parse and a level naming a missing preset fail the check',
    bad.status === 1 && /hot.*sun\.intensity/.test(errs) && /hot.*fog\.color/.test(errs) && /yard.*nowhere/.test(errs),
    bad.text,
  );
  report(
    "3.80 (c7): an unused preset and a mood palette far from the game's style palette are warnings",
    /unused.*dusk|dusk.*unused/i.test(warns) && /neon.*palette/i.test(warns) && !/neon/.test(errs),
    warns,
  );
  const show = world('presets', 'show', 'noon');
  report('3.80 (c7): presets show prints a preset', show.status === 0 && Boolean(show.j.preset?.sun), show.text);
  for (const f of ['hot.json', 'neon.json']) fs.rmSync(path.join(moods, f), { force: true });
  fs.rmSync(path.join(dir, 'studio', 'art'), { recursive: true, force: true });
  worldCfg(null);
}

async function playthroughChecks(kit) {
  const { dir, T, report, write, env, worldCfg, roomsMesh, navOf } = kit;
  const scene = {
    caps: ['ping', 'ui', 'shot', 'dump', 'press', 'wait', 'nav', 'preset', 'quit'],
    counters: { money: 100 },
    buttons: [{ name: 'build', rect: [4, 30, 16, 10], image: 'ok' }],
    entities: [],
    nav: navOf({ mesh: roomsMesh({ door: false }) }),
  };
  write(path.join(T, 'scenes', 'walk.json'), scene);
  write(path.join(dir, 'studio', 'playthrough.json'), {
    box: '.studio/pt-box',
    project: '.',
    seed: 7,
    startModes: ['walk'],
    launch: `node qa/fixtures/playthrough-bridge.mjs --box {box} --seed {seed} --start {start} --scene ${JSON.stringify(path.join(T, 'scenes')).slice(1, -1)}/{start}.json`,
    answerWaitSec: 20,
    pingWaitSec: 40,
    saveEvery: 0,
  });
  worldCfg({ levels: [{ name: 'yard', paths: ['game/yard'] }] });
  const pt = (...a) => {
    const r = spawnSync(process.execPath, ['harness/playthrough.mjs', ...a, '--json'], {
      cwd: dir,
      encoding: 'utf8',
      env: env('blue-w'),
      timeout: 240000,
      windowsHide: true,
    });
    let j = {};
    try {
      j = JSON.parse(String(r.stdout).trim().split('\n').pop());
    } catch {
      j = { code: r.status, lines: [String(r.stdout) + String(r.stderr)] };
    }
    return { ...j, text: (j.lines || []).join('\n') };
  };
  const boxLog = (id) => {
    try {
      return fs
        .readFileSync(path.join(dir, '.studio', 'pt-box', id, 'log.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const findings = (id) => {
    const d = path.join(dir, '.studio', 'playthroughs', String(id), 'findings');
    return fs.existsSync(d) ? fs.readdirSync(d).map((f) => JSON.parse(fs.readFileSync(path.join(d, f, 'finding.json'), 'utf8'))) : [];
  };
  const s = pt('start', '--persona', 'blue', '--start', 'walk', '--by', 'blue-w');
  const id = s.id;
  try {
    const walkF = id ? findings(id).find((f) => f.check === 'walkable') : null;
    report(
      '3.80 (c8): a playthrough start with nav in caps asks the bridge for the walk map, runs the walk check and records the failure as a finding',
      s.code === 0 &&
        /walk/i.test(s.text) &&
        /FAIL/.test(s.text) &&
        walkF?.object === 'desk' &&
        boxLog(id).filter((l) => l.cmd === 'nav').length === 1,
      s.text + JSON.stringify(walkF),
    );
    const nav = pt('do', id, 'nav');
    const pre = pt('do', id, 'preset', '--mood', 'dusk', '--camera', 'top');
    const miss = pt('do', id, 'preset', '--mood', 'nowhere');
    const log = boxLog(id);
    const sent = log.find((l) => l.cmd === 'preset')?.args || {};
    report(
      "3.80 (c8): a blue player's own nav is refused and not sent (the harness sends it); preset goes out with the preset's data and the stand-in answers it",
      nav.code === 2 &&
        /harness/.test(nav.text) &&
        log.filter((l) => l.cmd === 'nav').length === 1 &&
        pre.code === 0 &&
        Boolean(sent.moodData?.sun) &&
        sent.cameraData?.kind === 'top' &&
        miss.code === 2 &&
        /nowhere/.test(miss.text),
      [nav.text, pre.text, miss.text, JSON.stringify(sent)].join('\n'),
    );
    const { refusal } = await import(pathToFileURL(path.join(dir, 'harness', 'playthrough-wire.mjs')).href);
    report(
      "3.80 (c8): nav is the harness's own for every persona; preset is a player's command in blue and red",
      refusal('nav', {}, { caps: ['nav'], persona: 'red' }) !== '' && refusal('preset', {}, { caps: ['preset'], persona: 'blue' }) === '',
      '',
    );
    pt('end', id);
  } finally {
    if (id) {
      try {
        fs.writeFileSync(path.join(dir, '.studio', 'pt-box', id, 'stop'), '');
      } catch {
        /* ended */
      }
    }
    worldCfg(null);
    fs.rmSync(path.join(dir, 'studio', 'playthrough.json'), { force: true });
  }
}
