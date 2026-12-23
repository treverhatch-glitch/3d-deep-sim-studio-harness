/**
 * qa/units/joined.mjs — the three 3.60 parts joined. e1 one list of the wire's commands, read by the harness, the stand-in
 * bridge and the Unity template's text check; e2 coordinates from the top-left corner; e3 the state digest and a null coordinate;
 * e4 burst ticks and stallSeconds; e5 a run from a kept save; e6 the template check's save expectations; e7 to e13 the playthrough checks nobody
 * tested; e14 to e16 the asset factory's follow-ups (qa/units/joined-assets.mjs). The stand-in bridge
 * (qa/fixtures/playthrough-bridge.mjs) is never proof that a real game runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { pinnedMachine } from './kit.mjs';
import { SCENES, CONFIG } from './joined-scenes.mjs';
import { scenarios } from './joined-runs.mjs';
import { assetChecks } from './joined-assets.mjs';

export default async function unit({ dir, run, report, tmpRoot }) {
  const T = path.join(tmpRoot, `s360e-${process.pid}`);
  const write = (f, v) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  };
  const events = path.join(dir, '.studio', 'events-360e.jsonl');
  const setScene = (name, extra = {}) => write(path.join(T, 'scenes', `${name}.json`), { ...SCENES[name], ...extra });
  for (const n of Object.keys(SCENES)) setScene(n);
  const setConfig = (extra = {}) => write(path.join(dir, 'studio', 'playthrough.json'), { ...CONFIG(T), ...extra });
  setConfig();
  write(path.join(dir, 'studio', 'game.json'), { game: 'quiet', heavy: { player: { max: 20 } } }); // several scenes stay open at once here
  const env = (who) => {
    const e = {
      ...process.env,
      ...pinnedMachine(),
      STUDIO_HEAVY_SLOTS: '0',
      STUDIO_LOCK_OWNER: who,
      STUDIO_AGENT: who,
      AGENT_EVENTS_FILE: events,
    };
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
  const runDir = (id) => path.join(dir, '.studio', 'playthroughs', String(id));
  const jsonl = (f) => {
    try {
      return fs
        .readFileSync(f, 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const steps = (id) => jsonl(path.join(runDir(id), 'steps.jsonl'));
  const findings = (id) => {
    const d = path.join(runDir(id), 'findings');
    return fs.existsSync(d)
      ? fs
          .readdirSync(d)
          .sort()
          .map((f) => JSON.parse(fs.readFileSync(path.join(d, f, 'finding.json'), 'utf8')))
      : [];
  };
  const boxLog = (id) => jsonl(path.join(dir, '.studio', 'pt-box', id, 'log.jsonl'));
  const evs = () => jsonl(events);
  const started = [];
  const start = (who, mode, persona = 'red', ...a) => {
    const r = pt(who, 'start', '--persona', persona, '--start', mode, '--by', who, ...a);
    if (r.id) started.push(r.id);
    return r;
  };
  const imp = (rel) => import(pathToFileURL(path.join(dir, rel)).href);
  const kit = { dir, T, report, write, setScene, setConfig, pt, start, runDir, steps, findings, boxLog, evs, imp, env };
  try {
    await joined(kit).catch((e) => report('3.60 (e): the join part ran to its end', false, String(e?.stack || e).slice(0, 1500)));
    await scenarios(kit).catch((e) => report('3.60 (e): the scenario part ran to its end', false, String(e?.stack || e).slice(0, 1500)));
    await assetChecks({ dir, run, report, T }).catch((e) =>
      report('3.60 (e): the asset part ran to its end', false, String(e?.stack || e).slice(0, 1500)),
    );
  } finally {
    for (const id of started) {
      try {
        fs.writeFileSync(path.join(dir, '.studio', 'pt-box', id, 'stop'), '');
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

/** A stand-in bridge started by hand on its own box: { box, ask(cmd, args), stop() }. */
function standIn(kit, name, { wire = null, scene }) {
  const box = path.join(kit.T, `box-${name}`);
  const sceneFile = path.join(kit.T, `scene-${name}.json`);
  kit.write(sceneFile, scene);
  const child = spawn(
    process.execPath,
    [path.join(kit.dir, 'qa', 'fixtures', 'playthrough-bridge.mjs'), '--box', box, '--scene', sceneFile, ...(wire ? ['--wire', wire] : [])],
    { stdio: 'ignore', windowsHide: true },
  );
  return {
    ask: async (cmd, args = {}) => {
      const { send } = await kit.imp('harness/playthrough-wire.mjs');
      return send(box, cmd, args, { waitSec: 15 });
    },
    stop: () => {
      try {
        fs.mkdirSync(box, { recursive: true });
        fs.writeFileSync(path.join(box, 'stop'), '');
      } catch {
        /* gone */
      }
      child.kill();
    },
  };
}

async function joined(kit) {
  const { dir, T, report, pt, start, steps, boxLog, runDir, imp, setScene, write } = kit;
  const wireMod = await imp('harness/playthrough-wire.mjs');
  const listMod = await imp('harness/playthrough-wire-list.mjs');
  const check = await imp('scripts/unity-bridge-check.mjs');
  const checks = await imp('harness/playthrough-checks.mjs');
  const rec = await imp('harness/playthrough-record.mjs');
  const film = await imp('harness/playthrough-film.mjs');
  const tpl = path.join(dir, 'engine', '_unity');

  // e1: one list, three readers.
  const planted = path.join(T, 'wire-planted.json');
  const base = JSON.parse(fs.readFileSync(listMod.WIRE_FILE, 'utf8'));
  write(planted, { ...base, commands: [...base.commands, { name: 'zoom', unity: true, red: true }] });
  const wp = listMod.loadWire(planted);
  const mine = wireMod.refusal('zoom', {}, { caps: ['zoom'], persona: 'blue', wire: wp });
  const mineRed = wireMod.refusal('zoom', {}, { caps: ['zoom'], persona: 'red', wire: wp });
  const unlisted = wireMod.refusal('zoom', {}, { caps: ['zoom'], persona: 'red' });
  const text = check.bridgeProblems(tpl, { names: [], wire: wp });
  const sameDefault =
    JSON.stringify(wireMod.WIRE) === JSON.stringify(listMod.loadWire()) && check.bridgeProblems(tpl, { names: [] }).length === 0;
  const scene = { ...SCENES.calm, mode: 'blue', caps: ['ping', 'zoom'] };
  const withIt = standIn(kit, 'planted', { wire: planted, scene });
  const without = standIn(kit, 'plain', { scene });
  let a1 = {};
  let a2 = {};
  try {
    await withIt.ask('ping');
    a1 = await withIt.ask('zoom');
    a2 = await without.ask('zoom');
  } finally {
    withIt.stop();
    without.stop();
  }
  report(
    '3.60 (e1): a command planted in the one list shows in the harness (refused for blue, allowed for red), the Unity text check and the stand-in bridge',
    /red run/.test(mine) &&
      mineRed === '' &&
      /not a command of the wire/.test(unlisted) &&
      text.some((p) => /zoom/.test(p)) &&
      sameDefault &&
      /blue mode/.test(a1.error || '') &&
      /unknown zoom/.test(a2.error || ''),
    JSON.stringify({ mine, mineRed, unlisted, text, sameDefault, a1, a2 }),
  );

  // e2: the origin is the top-left corner everywhere.
  const cfg = (await imp('harness/playthrough-wire.mjs')).playthroughConfig(dir);
  const fits = checks.uiChecks(cfg, {
    screen: { w: 128, h: 72 },
    buttons: [
      { name: 'low', rect: [4, 60, 16, 12] },
      { name: 'top', rect: [4, 0, 16, 10] },
    ],
  }).out;
  const sb = standIn(kit, 'bottom', { scene: SCENES.bottom });
  let ui = {};
  try {
    ui = await sb.ask('ui');
  } finally {
    sb.stop();
  }
  const lowAt = (ui.buttons?.find((b) => b.name === 'low') || {}).at || '';
  const [cx, cy] = lowAt.split(',').map(Number);
  const s2 = start('e-2', 'bottom');
  pt('e-2', 'do', s2.id, 'ui');
  const cut = kit
    .findings(s2.id)
    .filter((f) => f.check === 'ui-cut')
    .map((f) => f.object);
  pt('e-2', 'do', s2.id, 'click', '--x', String(cx), '--y', String(cy));
  const after = JSON.parse(fs.readFileSync(path.join(runDir(s2.id), 'state', '2.json'), 'utf8'));
  report(
    '3.60 (e2): a ui rect that touches the bottom edge is inside by top-left coordinates, one past it is cut, and a click at `at` presses it',
    fits.length === 0 && cut.length === 1 && cut[0] === 'cutoff' && lowAt === '12,66' && after.counters.buildings === 1,
    JSON.stringify({ fits, cut, lowAt, after: after.counters }),
  );
  pt('e-2', 'end', s2.id);

  // e3: the digest leaves out the view fields; a null coordinate is a physics finding.
  const dumpA = {
    tick: 5,
    clock: 0.5,
    seed: 1,
    fps: 60,
    counters: { money: 9 },
    entities: [{ id: 'a', pos: [1, 2, 3], screenRect: [1, 2, 3, 4], moved: 0.5 }],
  };
  const dumpB = { ...dumpA, clock: 9.5, fps: 12, entities: [{ id: 'a', pos: [1, 2, 3], screenRect: null, moved: null }] };
  const dumpC = { ...dumpA, entities: [{ id: 'a', pos: [1, 2.5, 3], screenRect: [1, 2, 3, 4], moved: 0.5 }] };
  const nan = checks.physicsChecks(cfg, { tick: 1, entities: [{ id: 'a', pos: [1, null, 3] }] }, {}).out;
  report(
    '3.60 (e3): two dumps that differ only in screenRect, moved, clock and fps have one digest, a moved entity another, and a null coordinate is a not-finite finding',
    rec.stateDigest(dumpA) === rec.stateDigest(dumpB) &&
      rec.stateDigest(dumpA) !== rec.stateDigest(dumpC) &&
      nan.length === 1 &&
      nan[0].check === 'not-finite' &&
      nan[0].sev === 'P0',
    JSON.stringify({ nan }),
  );

  // e4: burst ticks are recorded and printed on the sheet; stallSeconds is passed on.
  const s4 = start('e-4', 'calm', 'blue');
  const b1 = pt('e-4', 'do', s4.id, 'burst', '--frames', '4', '--everyTicks', '5', '--stallSeconds', '3');
  const w4 = pt('e-4', 'watch', s4.id, '--burst');
  const bs = steps(s4.id).find((x) => x.cmd === 'burst');
  const plain = path.join(T, 'unlabelled.png');
  film.sheet2x2(
    (bs?.burst || []).map((f) => path.join(runDir(s4.id), f)),
    plain,
  );
  const side = (() => {
    try {
      return JSON.parse(fs.readFileSync(w4.lines[0].replace(/\.png$/, '.json'), 'utf8'));
    } catch {
      return null;
    }
  })();
  setScene('stall');
  const s4b = start('e-4', 'stall', 'blue');
  pt('e-4', 'do', s4b.id, 'burst', '--frames', '3', '--everyTicks', '5');
  const w2 = pt('e-4', 'do', s4b.id, 'wait', '--ticks', '10', '--stallSeconds', '3');
  const frozen = steps(s4b.id).find((x) => x.cmd === 'burst');
  report(
    '3.60 (e4): a burst step records the ticks the game answered (the real ones when the clock is stuck), watch --burst prints them on the sheet, and stallSeconds reaches the game',
    b1.code === 0 &&
      JSON.stringify(bs?.burstTicks) === '[0,5,10,15]' &&
      JSON.stringify(side?.ticks) === '[0,5,10,15]' &&
      !fs.readFileSync(w4.lines[0]).equals(fs.readFileSync(plain)) &&
      JSON.stringify(frozen?.burstTicks) === '[0,0,0]' &&
      w2.code === 1 &&
      /did not move for 3 s/.test(w2.text) &&
      boxLog(s4.id).some((l) => l.cmd === 'burst' && l.args.stallSeconds === 3),
    JSON.stringify({ bs: bs?.burstTicks, side, frozen: frozen?.burstTicks, w2: w2.text }),
  );
  pt('e-4', 'end', s4.id);
  pt('e-4', 'end', s4b.id);

  // e5: a run from a kept save: {save} in the launch command, the game says it loaded; a game that did not is stopped.
  const s5 = start('e-5', 'calm');
  pt('e-5', 'do', s5.id, 'press', '--name', 'go');
  pt('e-5', 'end', s5.id);
  const man = JSON.parse(fs.readFileSync(path.join(runDir(s5.id), 'manifest.json'), 'utf8'));
  const saved = path.join(runDir(s5.id), man.saves.at(-1)?.file || 'none');
  const s5b = start('e-5', 'calm', 'red', '--from-save', saved);
  pt('e-5', 'do', s5b.id, 'ui');
  const kept = JSON.parse(fs.readFileSync(path.join(runDir(s5b.id), 'state', '1.json'), 'utf8'));
  const s5c = start('e-5', 'refused', 'red', '--from-save', saved);
  report(
    "3.60 (e5): start --from-save passes the file as {save}, the game's ping says it loaded, and a game that did not load it is refused by name",
    Boolean(s5b.id) &&
      kept.counters.buildings === 1 &&
      boxLog(s5b.id)[0]?.cmd === 'ping' &&
      s5c.code === 1 &&
      !s5c.id &&
      /did not load the save/.test(s5c.text),
    JSON.stringify({ kept: kept.counters, s5c: s5c.text }),
  );
  pt('e-5', 'end', s5b.id);

  // e6: the template check expects the save flag, the hook, the ping field and the test.
  let n = 0;
  const plant = (rel, from, to) => {
    const copy = path.join(T, `p${(n += 1)}`);
    fs.cpSync(tpl, copy, { recursive: true });
    const f = path.join(copy, rel);
    const before = fs.readFileSync(f, 'utf8');
    fs.writeFileSync(f, before.replace(from, to));
    return { copy, changed: fs.readFileSync(f, 'utf8') !== before };
  };
  const caught = (p, re) => p.changed && check.bridgeProblems(p.copy, { names: [] }).some((x) => re.test(x));
  const core = 'Assets/Game/StudioBridge.cs';
  const plants = {
    flag: caught(plant(core, '"-studioBridgeSave"', '"-studioBridgeSaved"'), /-studioBridgeSave/),
    ping: caught(plant(core, 'Field("saveLoaded"', 'Field("loaded"'), /saveLoaded/),
    hook: caught(plant('Assets/Game/StudioBridgeHooks.cs', 'string LoadFile(string file)', 'string LoadIt(string file)'), /LoadFile/),
    test: caught(
      plant('Assets/Tests/PlayMode/StudioBridgeTests.cs', 'public IEnumerator StartsFromASaveFile(', 'public IEnumerator Other('),
      /StartsFromASaveFile/,
    ),
  };
  report(
    '3.60 (e6): the template check expects -studioBridgeSave, IStudioSaveHooks.LoadFile, saveLoaded in ping and the StartsFromASaveFile test; a plant of each is caught',
    Object.values(plants).every(Boolean),
    JSON.stringify(plants),
  );
}
