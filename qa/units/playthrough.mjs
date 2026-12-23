/**
 * qa/units/playthrough.mjs — the playthrough lane, harness side, against the stand-in bridge
 * (qa/fixtures/playthrough-bridge.mjs) launched through the heavy lock. a1 the hashed record; a2 blue refusals and the
 * blue path deny; a3 the sabotage scene (visual, UI/input, state) found with bundles, nothing on the clean scene;
 * a4 replay; a5 findings into tasks; a6 no playtest on the gate folder; a7 caps; a8 a missed milestone;
 * a9 popups (red auto-dismiss, blue stall); a10 control runs and the act rule; a11 save before quit; a12 the judge.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { decodePng } from '../../harness/png.mjs';
import { pinnedMachine } from './kit.mjs';

const B = (rect, extra = {}) => ({ rect, image: 'ok', ...extra });
const SCENES = {
  new: {
    caps: ['ping', 'ui', 'shot', 'dump', 'press', 'click', 'wait', 'save', 'load', 'speed', 'burst', 'quit'],
    counters: { money: 100, buildings: 0 },
    buttons: [{ name: 'build', ...B([4, 30, 16, 10]), on: { counters: { money: -20, buildings: 1 } } }],
    entities: [{ id: 'cart', kind: 'cart', state: 'moving', pos: [2, 1, 0], vel: [1, 0, 0] }],
    milestones: { firstBuilding: { counter: 'buildings', atLeast: 1 } },
  },
  sabotage: {
    caps: ['ping', 'ui', 'shot', 'dump', 'press', 'click', 'wait', 'save', 'load', 'resize', 'quit'],
    counters: { money: 100, buildings: 0 },
    buttons: [
      { name: 'build', ...B([4, 30, 16, 10]), on: { counters: { money: -20, buildings: 1 } } },
      { name: 'paint', ...B([24, 30, 16, 10]), on: { magenta: true } },
      { name: 'help', ...B([44, 30, 16, 10]) },
      { name: 'upgrade', ...B([100, 4, 16, 10]), on: { counters: { money: -30 } } },
      { name: 'menuA', ...B([64, 50, 20, 10]) },
      { name: 'menuB', ...B([70, 52, 20, 10], { image: 'missing' }) },
    ],
    entities: [{ id: 'cart', kind: 'cart', state: 'moving', pos: [6, 1, 0], vel: [10, 0, 0] }],
    milestones: { firstBuilding: { counter: 'buildings', atLeast: 1 } },
    saveLoses: ['counters.buildings'],
  },
  popup: {
    caps: ['ping', 'ui', 'shot', 'dump', 'press', 'wait', 'act', 'state', 'eval', 'speed', 'quit'],
    counters: { money: 100, buildings: 0 },
    buttons: [
      { name: 'build', ...B([4, 30, 16, 10]), on: { counters: { money: -20, buildings: 1 } } },
      { name: 'ok', ...B([40, 40, 10, 6]) },
    ],
    entities: [],
    milestones: { firstBuilding: { counter: 'buildings', atLeast: 1 } },
    popup: { afterAction: 1, name: 'Welcome', button: 'ok' },
  },
};
const CONFIG = (T) => ({
  box: '.studio/pt-box',
  project: '.',
  seed: 7,
  startModes: ['new', 'sabotage', 'popup'],
  launch: `node qa/fixtures/playthrough-bridge.mjs --box {box} --seed {seed} --start {start} --save {save} --scene ${JSON.stringify(path.join(T, 'scenes')).slice(1, -1)}/{start}.json`,
  milestones: [{ name: 'firstBuilding', budget: { ticks: 30 } }],
  world: { floor: 0, min: [-1, -1, -5], max: [60, 40, 5], blocked: [{ name: 'wall', min: [10, 0, -1], max: [12, 5, 1] }] },
  speedCap: 20,
  stuckTicks: 50,
  fpsFloor: 20,
  pausedMaxSteps: 2,
  saveEvery: 2,
  answerWaitSec: 20,
  pingWaitSec: 40,
  effects: [
    { after: { press: 'build' }, expect: { counter: 'buildings', change: 'up' } },
    { after: { press: 'help' }, expect: { counter: 'score', change: 'up' } },
  ],
  autoDismiss: [{ when: 'Welcome*', press: 'ok' }],
});

export default async function unit({ dir, report, tmpRoot }) {
  const T = path.join(tmpRoot, `s360a-${process.pid}`);
  const write = (f, v) => {
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, typeof v === 'string' ? v : JSON.stringify(v, null, 2));
  };
  const setScene = (name, extra = {}) => write(path.join(T, 'scenes', `${name}.json`), { ...SCENES[name], ...extra });
  for (const n of Object.keys(SCENES)) setScene(n);
  write(path.join(dir, 'studio', 'playthrough.json'), CONFIG(T));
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
  const runDir = (id) => path.join(dir, '.studio', 'playthroughs', String(id));
  const steps = (id) => {
    try {
      return fs
        .readFileSync(path.join(runDir(id), 'steps.jsonl'), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l));
    } catch {
      return [];
    }
  };
  const findings = (id) => {
    const d = path.join(runDir(id), 'findings');
    return fs.existsSync(d)
      ? fs
          .readdirSync(d)
          .sort()
          .map((f) => JSON.parse(fs.readFileSync(path.join(d, f, 'finding.json'), 'utf8')))
      : [];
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
  const tasks = () => fs.readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8');
  const started = [];
  const start = (who, ...a) => {
    const r = pt(who, 'start', ...a, '--by', who);
    if (r.id) started.push(r.id);
    return r;
  };
  try {
    await body({ dir, report, T, pt, start, steps, findings, boxLog, tasks, runDir, setScene, write });
  } catch (e) {
    report('3.60 (a): the unit ran to its end', false, String(e?.stack || e).slice(0, 1500));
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

async function body({ dir, report, pt, start, steps, findings, boxLog, tasks, runDir, setScene, write }) {
  // a1: the record.
  const s1 = start('blue-a', '--persona', 'blue', '--start', 'new');
  const id1 = s1.id;
  report(
    '3.60 (a1): start launches the game through the heavy lock and opens a record',
    s1.code === 0 &&
      Boolean(id1) &&
      fs.existsSync(path.join(runDir(id1), 'manifest.json')) &&
      fs.readdirSync(path.join(dir, '.studio', 'locks', 'heavy')).length > 0,
    s1.text,
  );
  const d1 = pt('blue-a', 'do', id1, 'press', '--name', 'build', '--expect', 'a hut appears; press build again later');
  const d2 = pt('blue-a', 'do', id1, 'wait', '--ticks', '10');
  const d3 = pt('blue-a', 'do', id1, 'press', '--name', 'build');
  const st = id1 ? steps(id1) : [];
  report(
    '3.60 (a1): every do adds a hashed step with shot (and its sha256), ui and state digests',
    [d1, d2, d3].every((d) => d.code === 0) &&
      st.length === 3 &&
      st.every(
        (s, i) =>
          s.n === i + 1 &&
          /^[0-9a-f]{64}$/.test(s.hash) &&
          s.shot &&
          /^[0-9a-f]{64}$/.test(s.shotSha) &&
          s.ui &&
          s.state &&
          s.tick !== undefined &&
          s.at,
      ) &&
      st.every((s) => fs.existsSync(path.join(runDir(id1), s.shot)) && fs.existsSync(path.join(runDir(id1), 'state', `${s.n}.json`))),
    JSON.stringify(st).slice(0, 900) + d1.text,
  );
  const e1 = pt('blue-a', 'end', id1);
  let man = {};
  try {
    man = JSON.parse(fs.readFileSync(path.join(runDir(id1), 'manifest.json'), 'utf8'));
  } catch {
    /* no record */
  }
  const show = pt('blue-a', 'show', id1);
  report(
    "3.60 (a1): end records the run hash (the last step's) and show says the chain holds; blue new game reports milestone times",
    e1.code === 0 &&
      man.hash === st[2]?.hash &&
      show.code === 0 &&
      /Chain OK over 3 steps/.test(show.text) &&
      /milestone firstBuilding: reached at step 1/.test(e1.text),
    e1.text + show.text,
  );
  const sf = path.join(runDir(id1), 'steps.jsonl');
  const orig = fs.existsSync(sf) ? fs.readFileSync(sf, 'utf8') : '';
  if (orig) fs.writeFileSync(sf, orig.replace(/"cmd":"wait"/, '"cmd":"wairt"'));
  const broken = pt('blue-a', 'show', id1);
  if (orig) fs.writeFileSync(sf, orig);
  report(
    '3.60 (a1): one changed byte in step 2 breaks the chain and show names step 2',
    broken.code === 1 && /broken at step 2/.test(broken.text),
    broken.text,
  );

  // a2 and a7: blue refuses state, act, eval and a speed over 3; a command not in caps is not sent.
  const s2 = start('blue-b', '--persona', 'blue', '--start', 'popup');
  const id2 = s2.id;
  const refusals = ['state', 'act', 'eval'].map((c) => pt('blue-b', 'do', id2, c, '--action', 'build'));
  const fast = pt('blue-b', 'do', id2, 'speed', '--x', '5');
  const ok3 = pt('blue-b', 'do', id2, 'speed', '--x', '3');
  const sentCmds = boxLog(id2).map((l) => l.cmd);
  report(
    '3.60 (a2): a blue run refuses state, act and eval, and a speed over 3, and sends none of them',
    refusals.every((r) => r.code === 2 && /blue run/.test(r.text)) &&
      fast.code === 2 &&
      ok3.code === 0 &&
      !sentCmds.some((c) => ['state', 'act', 'eval'].includes(c)) &&
      sentCmds.filter((c) => c === 'speed').length === 1,
    JSON.stringify(sentCmds) + refusals.map((r) => r.text).join('|'),
  );
  const { decide } = await import(pathToFileURL(path.join(dir, '.claude', 'hooks', 'guard-paths.mjs')).href);
  const stateRead = path.join(runDir(id2), 'state', '1.json');
  const hookEnv = (who) => ({ STUDIO_LOCK_OWNER: who, STUDIO_AGENT: who });
  const blueDeny = decide('Read', { file_path: stateRead }, hookEnv('blue-b'), dir);
  const bashDeny = decide('Bash', { command: `cat .studio/playthroughs/${id2}/state/1.json` }, hookEnv('blue-b'), dir);
  const other = decide('Read', { file_path: stateRead }, hookEnv('red-z'), dir);
  const shotOk = decide('Read', { file_path: path.join(runDir(id2), 'shots', '1.png') }, hookEnv('blue-b'), dir);
  report(
    '3.60 (a2): the blue path deny refuses a read of a state dump for the blue player only',
    blueDeny?.hookSpecificOutput?.permissionDecision === 'deny' &&
      bashDeny?.hookSpecificOutput?.permissionDecision === 'deny' &&
      other === null &&
      shotOk === null,
    JSON.stringify({ blueDeny, other, shotOk }),
  );

  // a9 (blue): a popup the player leaves open is a stall finding; the runner does not answer it for a blue player.
  for (let i = 0; i < 4; i++) pt('blue-b', 'do', id2, i ? 'wait' : 'press', ...(i ? ['--ticks', '2'] : ['--name', 'build']));
  const pop = findings(id2).find((f) => f.check === 'popup');
  const noAuto = !steps(id2).some((s) => s.by === 'harness');
  const e2 = pt('blue-b', 'end', id2);
  report(
    '3.60 (a9): a popup held past the limit is a stall finding; a blue player answers popups itself and the report lists them',
    pop?.kind === 'blocker' && pop.object === 'Welcome' && noAuto && /Popups the player met and answered: Welcome/.test(e2.text),
    JSON.stringify(findings(id2)) + e2.text,
  );
  const s7 = start('blue-c', '--persona', 'blue', '--start', 'new');
  const scroll = pt('blue-c', 'do', s7.id, 'scroll', '--dy', '3');
  report(
    '3.60 (a7): a command missing from caps is not sent, and the message says so',
    scroll.code === 2 && /does not list "scroll"/.test(scroll.text) && !boxLog(s7.id).some((l) => l.cmd === 'scroll'),
    scroll.text,
  );
  // a8: a milestone missed inside its budget.
  pt('blue-c', 'do', s7.id, 'wait', '--ticks', '40');
  const miss = findings(s7.id).find((f) => f.check === 'milestone');
  report(
    '3.60 (a8): a milestone not reached inside its budget is a blocker finding naming the milestone',
    miss?.kind === 'blocker' && miss.object === 'firstBuilding' && /firstBuilding/.test(miss.title) && miss.step === 1,
    JSON.stringify(findings(s7.id)),
  );
  const bu = pt('blue-c', 'do', s7.id, 'burst', '--frames', '4', '--everyTicks', '5');
  const wb = pt('blue-c', 'watch', s7.id, '--burst');
  const bstep = steps(s7.id).find((x) => x.cmd === 'burst');
  report(
    '3.60 (a12): a burst is a recorded step whose frames (taken at tick steps) make the 2x2 sheet of watch --burst',
    bu.code === 0 &&
      bstep?.burst?.length === 4 &&
      wb.code === 0 &&
      wb.lines.slice(1).every((p) => /bursts[\\/]2[\\/]frame-\d\.png$/.test(p)) &&
      decodePng(fs.readFileSync(wb.lines[0])).width === 258,
    JSON.stringify({ bu, wb, bstep }),
  );
  pt('blue-c', 'end', s7.id);

  const crashed = (part) => (e) => report(`3.60 (a): the ${part} part ran to its end`, false, String(e?.stack || e).slice(0, 1500));
  await sabotage({ dir, report, pt, start, steps, findings, boxLog, tasks, runDir, setScene, write }).catch(crashed('sabotage'));
  await redRun({ report, pt, start, findings, tasks, dir }).catch(crashed('red run'));
}

async function sabotage({ dir, report, pt, start, steps, findings, boxLog, tasks, runDir, setScene }) {
  // a3 clean: the clean scene raises nothing.
  const c = start('red-c', '--persona', 'red', '--start', 'new');
  for (const a of [
    ['press', '--name', 'build'],
    ['wait', '--ticks', '5'],
    ['press', '--name', 'build'],
    ['wait', '--ticks', '5'],
  ])
    pt('red-c', 'do', c.id, ...a);
  report(
    '3.60 (a3): the clean scene raises no finding',
    findings(c.id).length === 0 && steps(c.id).length === 4,
    JSON.stringify(findings(c.id)),
  );
  pt('red-c', 'end', c.id);
  // a4: replay of the clean run matches; a drifting stand-in is named at its first differing step.
  const rp = pt('red-c', 'replay', c.id);
  setScene('new', { drift: { fromAction: 2 } });
  const rd = pt('red-c', 'replay', c.id);
  setScene('new');
  report(
    '3.60 (a4): replay passes on a faithful stand-in and names the first differing step on one that drifts',
    rp.code === 0 && /matches over 4 steps/.test(rp.text) && rd.code === 1 && /first at step 4/.test(rd.text),
    rp.text + rd.text,
  );

  // a3: the sabotage scene.
  fs.appendFileSync(path.join(dir, 'studio', 'NEXT.md'), '');
  const next = fs
    .readFileSync(path.join(dir, 'studio', 'NEXT.md'), 'utf8')
    .replace(
      '## BACKLOG\n',
      '## BACKLOG\n- [ ] **T-090** [P2] (`builder`) — Bug: playthrough ui: menuA overlaps menuB (bundle elsewhere)\n',
    );
  fs.writeFileSync(path.join(dir, 'studio', 'NEXT.md'), next);
  const s = start('red-s', '--persona', 'red', '--start', 'sabotage');
  for (const a of [
    ['press', '--name', 'build'],
    ['press', '--name', 'paint'],
    ['press', '--name', 'help'],
    ['press', '--name', 'upgrade'],
    ['wait', '--ticks', '5'],
  ])
    pt('red-s', 'do', s.id, ...a);
  const par = pt('red-s', 'parity', s.id, '--ticks', '10');
  const fs1 = findings(s.id);
  const has = (check, object, step) => fs1.find((f) => f.check === check && f.object === object && (step === undefined || f.step === step));
  const want = {
    magenta: has('frame-magenta', 'frame', 2),
    blocked: has('in-blocked', 'cart@wall', 5),
    noChange: has('no-change', 'help', 3),
    overlap: has('ui-overlap', 'menuA+menuB', 1),
    picture: has('ui-image-missing', 'menuB', 1),
    paid: has('paid-no-effect', 'press upgrade', 4),
    rule: has('effect', 'help:score', 3),
    parity: fs1.find((f) => f.check === 'parity' && /counters\.buildings/.test(f.object)),
  };
  console.log(
    `[360a] sabotage findings:\n${fs1.map((f) => `  ${f.fid} step ${f.step} [${f.sev}] ${f.kind}/${f.check} ${f.object}: ${f.title}`).join('\n')}`,
  );
  report(
    '3.60 (a3): the sabotage scene: magenta frame, entity in a blocked box, click with no change, overlapping controls, missing picture, paid action with no effect, a rule missed, a field lost across save and load: each with its step and object',
    Object.values(want).every(Boolean) && par.code === 1,
    JSON.stringify(Object.fromEntries(Object.entries(want).map(([k, v]) => [k, Boolean(v)]))) + par.text,
  );
  const ctlProven = pt('red-s', 'control', s.id, '--finding', want.paid?.fid || 'f0', '--drop', '4');
  const ctlNot = pt('red-s', 'control', s.id, '--finding', want.paid?.fid || 'f0', '--drop', '3');
  report(
    '3.60 (a10): control from the repro save proves the paid-no-effect finding without step 4 and not without step 3',
    ctlProven.code === 0 && /Proven/.test(ctlProven.text) && ctlNot.code === 1 && /Not proven/.test(ctlNot.text),
    ctlProven.text + ctlNot.text,
  );
  const e = pt('red-s', 'end', s.id);
  const log = boxLog(s.id).map((l) => l.cmd);
  report('3.60 (a11): end saves before it sends quit', log.at(-1) === 'quit' && log.at(-2) === 'save', JSON.stringify(log.slice(-4)));
  const bundleOk = (f) => {
    try {
      return bundleOk0(f);
    } catch {
      return false;
    }
  };
  const bundleOk0 = (f) => {
    const d = path.join(runDir(s.id), 'findings', f.fid);
    const b = JSON.parse(fs.readFileSync(path.join(d, 'bundle.json'), 'utf8'));
    const sheet = decodePng(fs.readFileSync(path.join(d, 'filmstrip-2x2.png')));
    return (
      b.severity === f.sev &&
      b.seed === 7 &&
      b.inputs.length >= 1 &&
      fs.existsSync(path.join(d, 'state-after.json')) &&
      sheet.width > 200 &&
      (spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status !== 0 ||
        (b.files.clip === 'clip.mp4' && fs.existsSync(path.join(d, 'clip.mp4'))))
    );
  };
  report(
    '3.60 (a3): each sabotage finding has a bundle (bundle.json, states with the difference, a 2x2 filmstrip, clip.mp4 when ffmpeg is there; the repro save when one is older)',
    Object.values(want).every((f) => f && bundleOk(f)) &&
      fs.existsSync(path.join(runDir(s.id), 'findings', want.paid?.fid || 'x', 'repro-save.json')),
    e.text,
  );
  const som = path.join(runDir(s.id), 'findings', want.blocked?.fid || 'x', 'som-debug.png');
  const shot = path.join(runDir(s.id), 'shots', '5.png');
  report(
    '3.60 (a3): a physics finding gets som-debug.png: numbered boxes from screenRect on a copy of the shot',
    fs.existsSync(som) && fs.existsSync(shot) && !fs.readFileSync(som).equals(fs.readFileSync(shot)),
    som,
  );
  const board = tasks();
  const filed = findings(s.id);
  report(
    '3.60 (a5): end files one task per new finding with its bundle path, none for the one that matches an open task',
    filed.every((f) => f.task) &&
      filed.find((f) => f.check === 'ui-overlap')?.task === 'T-090' &&
      filed.filter((f) => f.task !== 'T-090').every((f) => board.includes(`**${f.task}**`) && board.includes(`findings/${f.fid})`)) &&
      (board.match(/menuA overlaps menuB/g) || []).length === 1,
    board.slice(-2500),
  );
}

async function redRun({ report, pt, start, findings, tasks, dir }) {
  const r = start('red-r', '--persona', 'red', '--start', 'popup');
  const auto = pt('red-r', 'do', r.id, 'act', '--action', 'build');
  pt('red-r', 'do', r.id, 'wait', '--ticks', '2');
  pt('red-r', 'finding', r.id, '--kind', 'physics', '--sev', 'P1', '--title', 'the hut floats above the ground', '--step', '1');
  pt('red-r', 'do', r.id, 'press', '--name', 'build');
  const n = pt(
    'red-r',
    'finding',
    r.id,
    '--kind',
    'visual',
    '--sev',
    'P2',
    '--title',
    'the hut roof flickers',
    '--step',
    '1',
    '--ui-repro',
    '4',
  );
  const fsR = findings(r.id);
  report(
    "3.60 (a9): a red run's runner answers a popup from autoDismiss",
    /the runner pressed ok on popup Welcome/.test(auto.text),
    auto.text,
  );
  report(
    '3.60 (a10): a red finding found through act is investigate until it has a UI repro',
    fsR[0]?.next === 'investigate' &&
      fsR[0]?.via === 'act' &&
      fsR[0]?.uiRepro === false &&
      fsR[1]?.next === 'fix' &&
      fsR[1]?.uiRepro === true,
    JSON.stringify(fsR) + n.text,
  );
  pt('red-r', 'end', r.id);
  const board = tasks();
  report(
    '3.60 (a5): an investigate finding goes to a playtester task, a fix one to a builder',
    /\(`playtester`\) — Playtest: reproduce playthrough physics: the hut floats/.test(board) &&
      /\(`builder`\) — Bug: playthrough visual: the hut roof flickers/.test(board),
    board.slice(-1500),
  );
  const sc = pt('red-r', 'scorecard');
  report(
    '3.60 (a5): scorecard rates the milestone from the newest run that decided it',
    /^(PLAYABLE|ROUGH|BROKEN)\s+firstBuilding/m.test(sc.text),
    sc.text,
  );
  const w = pt('red-r', 'watch', r.id, '--finding', fsR[0]?.fid || 'f0');
  report(
    '3.60 (a12): watch builds a 2x2 sheet around a finding',
    w.code === 0 && fs.existsSync(w.lines?.[0] || '') && decodePng(fs.readFileSync(w.lines[0])).width === 258,
    w.text,
  );
  const j = pt('red-r', 'judge', r.id);
  let remarkStep = () => null;
  let judgeModel = () => null;
  try {
    ({ remarkStep } = await import(pathToFileURL(path.join(dir, 'harness', 'playthrough-film.mjs')).href));
    ({ judgeModel } = await import(pathToFileURL(path.join(dir, 'harness', 'playthrough-judge.mjs')).href));
  } catch {
    /* not built */
  }
  report(
    "3.60 (a12): the judge is off until the config names a model; a remark's time maps to the nearest step; models rotate by run",
    j.code === 0 &&
      /judge is off/.test(j.text) &&
      remarkStep(1.2, [{ n: 1 }, { n: 2 }, { n: 3 }, { n: 4 }])?.n === 3 &&
      judgeModel(['m1', 'm2'], 'b', [{ id: 'a' }, { id: 'b' }]) === 'm2',
    j.text,
  );
  const cfg0 = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'playthrough.json'), 'utf8'));
  fs.writeFileSync(
    path.join(dir, 'studio', 'playthrough.json'),
    JSON.stringify({ ...cfg0, judge: { models: ['judge-a'], tool: 'vertex', frames: 8 } }),
  );
  let jr = { code: -1, lines: [] };
  let asked = null;
  try {
    const { judgeRun } = await import(pathToFileURL(path.join(dir, 'harness', 'playthrough-judge.mjs')).href);
    jr = await judgeRun(r.id, {
      ask: async ({ model, images }) => {
        asked = { model, images: images.length };
        return { ok: true, text: 'AT 0.5: the hut floats\nFUN: short and clear' };
      },
    });
  } catch (e) {
    jr = { code: -1, lines: [String(e?.stack || e)] };
  }
  fs.writeFileSync(path.join(dir, 'studio', 'playthrough.json'), JSON.stringify(cfg0));
  const jj = (() => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, '.studio', 'playthroughs', r.id, 'judge.json'), 'utf8'));
    } catch {
      return null;
    }
  })();
  const ffmpeg = spawnSync('ffmpeg', ['-version'], { windowsHide: true }).status === 0;
  report(
    '3.60 (a12): judge sends the step shots through the model route seam, maps a remark to its step and dump, and makes the clip when ffmpeg is there',
    jr.code === 0 &&
      asked?.model === 'judge-a' &&
      asked.images >= 2 &&
      jj?.remarks?.[0]?.step === 2 &&
      /state[\\/]2\.json/.test(jj.remarks[0].dump || '') &&
      jj.fun === 'short and clear' &&
      (!ffmpeg || fs.existsSync(path.join(dir, '.studio', 'playthroughs', r.id, 'clip.mp4'))),
    JSON.stringify({ jr, asked, jj, ffmpeg }),
  );
  // a6: never on the engine train's gate folder.
  fs.mkdirSync(path.join(dir, 'gate-copy'), { recursive: true });
  const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'playthrough.json'), 'utf8'));
  const game = fs.existsSync(path.join(dir, 'studio', 'game.json'))
    ? JSON.parse(fs.readFileSync(path.join(dir, 'studio', 'game.json'), 'utf8'))
    : {};
  fs.writeFileSync(
    path.join(dir, 'studio', 'game.json'),
    JSON.stringify({ ...game, engines: { ...(game.engines || {}), unity: { ...(game.engines?.unity || {}), gateWorktree: 'gate-copy' } } }),
  );
  fs.writeFileSync(path.join(dir, 'studio', 'playthrough.json'), JSON.stringify({ ...cfg, project: 'gate-copy' }));
  const g = start('red-g', '--persona', 'red', '--start', 'new');
  report("3.60 (a6): start refuses the engine train's gate folder", g.code === 1 && /gate folder/.test(g.text) && !g.id, g.text);
}
