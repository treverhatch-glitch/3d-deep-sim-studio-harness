/**
 * harness/playthrough-replay.mjs — the deterministic re-runs of a playthrough: `replay` (a new session, the same
 * build, seed and start, the same inputs; the first step whose digest differs is named), `control` (from the finding's
 * repro save, the inputs with and without the dropped steps: proven when the signal is gone without them and there with
 * them), `parity` (save, run some ticks, load, run them again: the fields that differ) and `sweep` (the UI checks at
 * 16:9, 21:9 and 16:10). Each session goes through the heavy lock like `start` (harness/playthrough-run.mjs openSession).
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { REPO_ROOT } from './event.mjs';
import { send, refusal, playthroughConfig } from './playthrough-wire.mjs';
import { runChecks, uiChecks } from './playthrough-checks.mjs';
import { openSession, closeSession, observe, addFinding } from './playthrough-run.mjs';
import { bundle, flatDiff } from './playthrough-film.mjs';
import * as R from './playthrough-record.mjs';

const AUTO = ['shot', 'ui', 'dump', 'ping'];
export const inputsOf = (steps) => steps.filter((s) => !AUTO.includes(s.cmd));

/** Play steps into a session, observing as `do` does. [{ n, ui, dump, findings, digest }]. */
function playInto(s, m, cfg, steps, dir) {
  const track = {};
  const p0 = path.join(dir, 'state', '0.json');
  let prev = { ...observe(s.box, m.caps, { shotPath: path.join(dir, 'shots', '0.png'), dumpPath: p0, waitSec: cfg.answerWaitSec }) };
  const out = [];
  for (const st of steps) {
    const n = st.n;
    const shotPath = path.join(dir, 'shots', `${n}.png`); const dumpPath = path.join(dir, 'state', `${n}.json`);
    const extra = st.cmd === 'dump' ? { file: dumpPath } : st.cmd === 'shot' ? { file: shotPath,
      ui: true } : st.cmd === 'burst' ? { dir: path.join(dir, 'bursts', String(n)) } : {};
    const a = send(s.box, st.cmd, { ...(st.args || {}), ...extra }, { waitSec: cfg.answerWaitSec });
    const o = observe(s.box, m.caps, { shotPath, dumpPath, waitSec: cfg.answerWaitSec });
    const cur = { n, step: { cmd: st.cmd, args: st.args, expect: st.expect }, ...o };
    const { findings } = runChecks(cfg, prev, cur, track);
    out.push({ n, ok: a.ok !== false, ui: R.digest(o.ui), state: R.stateDigest(o.dump), dump: o.dump, findings });
    prev = cur;
  }
  return out;
}

const sessionDir = (id, what) => { const d = path.join(R.runDir(id), what, String(Date.now())); fs.mkdirSync(path.join(d, 'shots'),
  { recursive: true }); fs.mkdirSync(path.join(d, 'state'), { recursive: true }); return d; };
const box = (cfg, id, what) => path.resolve(REPO_ROOT, cfg.box, `${id}-${what}`);

/** `replay <id> [--to n]`: { code, lines }. */
export function replayRun(id, { to = null } = {}) {
  const m = R.readManifest(id);
  if (!m) return { code: 1, lines: [`No playthrough ${id}.`] };
  const cfg = playthroughConfig();
  const steps = R.readSteps(id).filter((s) => s.by !== 'harness' || s.cmd === 'press').filter((s) => !to || s.n <= Number(to));
  const s = openSession(cfg, { box: box(cfg, id, 'replay'), seed: m.seed, start: m.start,
    save: m.fromSave ? path.resolve(m.fromSave) : '', label: `playthrough replay ${id}`, by: m.by });
  if (s.error) return { code: 1, lines: [s.error] };
  if (String(s.ping.build) !== String(m.build)) { closeSession(s, m.caps, m.by); return { code: 1,
    lines: [`The build is ${s.ping.build}, the run was ${m.build}: a replay needs the same build.`] };
  }
  const dir = sessionDir(id, 'replays');
  const got = playInto(s, m, cfg, steps, dir);
  closeSession(s, m.caps, m.by);
  for (let i = 0; i < steps.length; i++) {
    const want = steps[i].state ?? steps[i].ui; const have = steps[i].state ? got[i]?.state : got[i]?.ui;
    if (want !== have) return { code: 1,
      lines: [`Replay of ${id} DIFFERS first at step ${steps[i].n} (${steps[i].cmd}): the ${steps[i].state ? 'state' : 'ui'}` +
        ` digest is not the recorded one. Fresh shots: ${path.relative(REPO_ROOT, dir)}`] };
  }
  return { code: 0,
    lines: [`Replay of ${id} matches over ${steps.length} steps (state digests where there was a dump, else the ui). Fresh shots:` +
      ` ${path.relative(REPO_ROOT, dir)}`] };
}

const signal = (f, played, n) => {
  const at = played.find((p) => p.n === n);
  if (!at) return false;
  return f.check ? played.some((p) => p.n <= n && p.findings.some((x) => x.check === f.check
    && x.object === f.object)) : at.state !== null && at.state === f.stateAt;
};

/** `control <id> --finding f --drop a,b`: { code, lines }. */
export function controlRun(id, { finding, drop = [] }) {
  const m = R.readManifest(id);
  const f = m && R.readFindings(id).find((x) => x.fid === finding);
  if (!f) return { code: 1, lines: [`No finding ${finding} in ${id}.`] };
  const save = [...(m.saves || [])].filter((x) => x.step < f.step).pop();
  const from = save ? save.step : 0;
  const cfg = playthroughConfig();
  const steps = inputsOf(R.readSteps(id)).filter((x) => x.n > from && x.n <= f.step);
  const recorded = R.readSteps(id).find((x) => x.n === f.step);
  const fx = { ...f, stateAt: recorded?.state ?? null };
  const play = (list, what) => {
    const s = openSession(cfg, { box: box(cfg, id, what), seed: m.seed, start: m.start, save: save ? path.join(R.runDir(id),
      save.file) : '', label: `playthrough ${what} ${id}`, by: m.by });
    if (s.error) return { error: s.error };
    const got = playInto(s, m, cfg, list, sessionDir(id, what));
    closeSession(s, m.caps, m.by);
    return { got };
  };
  const withIt = play(steps, 'control-with');
  const without = play(steps.filter((x) => !drop.includes(x.n)), 'control-without');
  if (withIt.error || without.error) return { code: 1, lines: [withIt.error || without.error] };
  const present = signal(fx, withIt.got, f.step); const gone = !signal(fx, without.got, f.step);
  const control = { from: save ? save.file : 'the start', drop, present, gone, proven: present && gone, at: new Date().toISOString() };
  const nf = { ...f, control, proven: control.proven };
  R.writeFinding(id, nf);
  bundle(m, nf, { control });
  return { code: control.proven ? 0 : 1,
    lines: [`Control of ${finding}: with the steps the signal is ${present ? 'there' : 'NOT there'}; without` +
      ` step${drop.length > 1 ? 's' : ''} ${drop.join(', ')} it is ${gone ? 'gone' : 'STILL there'}.` +
        ` ${control.proven ? 'Proven.' : 'Not proven.'}`] };
}

/** `parity <id> [--ticks n]` on the open session: { code, lines }. */
export function parityRun(id, { ticks = 100 } = {}) {
  const m = R.readManifest(id);
  if (!m || m.ended) return { code: 1, lines: [`${m ? `${id} has ended` : `No playthrough ${id}`}: parity runs on an open session.`] };
  for (const c of ['save', 'load', 'wait', 'dump']) { const why = refusal(c, {}, { caps: m.caps, persona: 'red' });
    if (why) return { code: 2, lines: [`Parity needs ${c}: ${why}`] }; }
  const cfg = playthroughConfig();
  const dir = path.join(R.stateDir(id), 'parity'); fs.mkdirSync(dir, { recursive: true });
  const w = cfg.answerWaitSec;
  const slot = `parity-${Date.now()}`;
  if (!send(m.box, 'save', { slot }, { waitSec: w }).ok) return { code: 1, lines: ['The save failed.'] };
  send(m.box, 'wait', { ticks }, { waitSec: w }); send(m.box, 'dump', { file: path.join(dir, 'a.json') }, { waitSec: w });
  if (!send(m.box, 'load', { slot }, { waitSec: w }).ok) return { code: 1, lines: ['The load failed.'] };
  send(m.box, 'wait', { ticks }, { waitSec: w }); send(m.box, 'dump', { file: path.join(dir, 'b.json') }, { waitSec: w });
  send(m.box, 'load', { slot }, { waitSec: w });
  const view = (f) => R.stateView(readJson(path.join(dir, f), {}));
  const diff = flatDiff(view('a.json'), view('b.json'));
  if (!diff.length) return { code: 0, lines: [`Save and load parity holds over ${ticks} ticks.`] };
  const last = R.readSteps(id).at(-1);
  const fields = diff.map((d) => d.path);
  const f = addFinding(m, { kind: 'blocker', check: 'parity', object: fields.join(','), title: 'save and load lose state',
    detail: `fields that differ: ${fields.join(', ')}`, sev: cfg.sev?.parity || 'P1', next: 'fix', by: 'harness', diff }, last);
  return { code: 1, lines: [`Save and load DIFFER after ${ticks} ticks in: ${fields.join(', ')}. Finding ${f.fid}.`] };
}

/** `sweep <id>`: the UI checks at three aspect ratios (needs resize). { code, lines }. */
export function sweepRun(id) {
  const m = R.readManifest(id);
  if (!m || m.ended) return { code: 1, lines: [`${m ? `${id} has ended` : `No playthrough ${id}`}: sweep runs on an open session.`] };
  const why = refusal('resize', {}, m);
  if (why) return { code: 2, lines: [`Sweep needs resize: ${why}`] };
  const cfg = playthroughConfig();
  const lines = [];
  const last = R.readSteps(id).at(-1);
  const home = send(m.box, 'ui', {}, { waitSec: cfg.answerWaitSec }).screen;
  for (const [name, w, h] of [['16:9', 1920, 1080], ['21:9', 2560, 1080], ['16:10', 1920, 1200]]) {
    send(m.box, 'resize', { w, h }, { waitSec: cfg.answerWaitSec });
    const u = send(m.box, 'ui', {}, { waitSec: cfg.answerWaitSec });
    const found = uiChecks(cfg, u.ok ? u : null).out;
    for (const f of found) addFinding(m, { ...f, title: `${f.title} at ${name}`, by: 'harness' }, last);
    lines.push(`${name}: ${found.length ? found.map((f) => f.title).join('; ') : 'no UI finding'}`);
  }
  if (home?.w && home?.h) send(m.box, 'resize', { w: home.w, h: home.h }, { waitSec: cfg.answerWaitSec }); // the player's own size again
  return { code: 0, lines };
}
