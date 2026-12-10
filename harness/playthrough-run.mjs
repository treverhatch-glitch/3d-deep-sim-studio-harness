/**
 * harness/playthrough-run.mjs — one playthrough from start to end: `start` launches the game under the heavy lock and
 * opens the record; `do` sends one command and then the harness itself takes a shot, a `ui` and a dump, runs the
 * checks (harness/playthrough-checks.mjs), answers popups for red and soak runs (autoDismiss), keeps a save every
 * saveEvery steps and appends the hashed step; `note` and `finding` add the player's words; `end` saves, quits and
 * files the work (harness/playthrough-work.mjs). Every finding is stamped with its step, tick, game clock and wall time.
 */
import fs from 'node:fs';
import path from 'node:path';
import { emitEvent, REPO_ROOT } from './event.mjs';
import { readJson, writeJson, withFileLock } from './fsafe.mjs';
import { send, refusal, launch, pingUntil, stopJob, gateFolderRefusal, playthroughConfig, CONFIG_REL } from './playthrough-wire.mjs';
import { runChecks } from './playthrough-checks.mjs';
import * as R from './playthrough-record.mjs';
import { nameGlobRe } from './helpers.mjs';
import { walkAtStart } from './world-done.mjs';
import { presetArgs } from './world-presets.mjs';

const AUTO = ['shot', 'ui', 'dump'];
const trackFile = (id) => path.join(R.stateDir(id), 'track.json');

/** Open a game session: launch under the heavy lock, then ping. { box, job, ping } or { error }. */
export function openSession(cfg, { box, seed, start, save = '', label, by }) {
  const l = launch(cfg, { box, seed, start, save, label });
  if (l.error) return { error: l.error };
  const ping = pingUntil(box, cfg);
  if (!ping.ok) { stopJob(l.job, by); return { error: ping.error }; }
  if (save && ping.saveLoaded !== true) { stopJob(l.job, by); return { error: `The game did not load the save ${save}${ping.saveError
    ? `: ${ping.saveError}` : ' (its ping does not say saveLoaded)'}.` }; }
  return { box, job: l.job, ping };
}

/** Close a session: quit (when the bridge has it), then let the heavy job end. */
export function closeSession(s, caps, by) {
  if (caps.includes('quit')) send(s.box, 'quit', {}, { waitSec: 10 });
  stopJob(s.job, by);
}

/** The harness's own look after a step: shot, ui and dump into the given files. { shotPath, ui, dump }. */
export function observe(box, caps, { shotPath, dumpPath, waitSec }) {
  const o = { shotPath: null, ui: null, dump: null };
  if (caps.includes('shot') && send(box, 'shot', { file: shotPath, ui: true }, { waitSec }).ok
    && fs.existsSync(shotPath)) o.shotPath = shotPath;
  if (caps.includes('ui')) { const u = send(box, 'ui', {}, { waitSec }); if (u.ok) { const { ok: _ok, ...rest } = u; o.ui = rest; } }
  if (caps.includes('dump') && send(box, 'dump', { file: dumpPath }, { waitSec }).ok) o.dump = readJson(dumpPath, null);
  return o;
}

/** `start`: { code, lines, id? }. */
export function startRun({ persona, seed, start, fromSave = '', soak = false, by }) {
  const cfg = playthroughConfig();
  if (!cfg.exists) return { code: 1, lines: [`No ${CONFIG_REL}: the playthrough lane needs the game's settings (docs/PLAYTHROUGH.md).`] };
  if (!['blue', 'red'].includes(persona)) return { code: 2, lines: ['--persona blue|red'] };
  if (!by) return { code: 2, lines: ['--by <agent>: the player\'s unique name'] };
  const gate = gateFolderRefusal(cfg);
  if (gate) return { code: 1, lines: [gate] };
  const mode = start || cfg.startModes[0] || 'new';
  if (cfg.startModes.length
    && !cfg.startModes.includes(mode)) return { code: 2, lines: [`--start ${mode} is not one of ${cfg.startModes.join(', ')}`] };
  const id = R.newId();
  const box = path.resolve(REPO_ROOT, cfg.box, id);
  const s = openSession(cfg, { box, seed: Number(seed ?? cfg.seed), start: mode, save: fromSave ? path.resolve(fromSave) : '',
    label: `playthrough ${id}`, by });
  if (s.error) return { code: 1, lines: [s.error] };
  const m = R.openRecord({ id, persona, by, soak: Boolean(soak), build: s.ping.build ?? null, game: s.ping.game ?? null,
    mode: s.ping.mode ?? null,
    caps: s.ping.caps || [], seed: Number(seed ?? cfg.seed), start: mode, fromSave: fromSave
      || null, box, job: s.job, started: new Date().toISOString(),
    ended: null, hash: null, saves: [] });
  writeJson(trackFile(id), {});
  emitEvent({ type: 'playthrough.started', agent: by,
    msg: `Playthrough ${id} (${persona}) started: build ${m.build}, seed ${m.seed}, start ${mode}`, meta: { id, persona, build: m.build,
      seed: m.seed } });
  const walk = walkAtStart(m, { send, addFinding, runDir: R.stateDir(id), waitSec: cfg.answerWaitSec });
  return { code: 0, id,
    lines: [`Playthrough ${id} started (${persona}, build ${m.build}, seed ${m.seed}, start ${mode}). Caps: ${m.caps.join(', ')}.`,
      ...walk] };
}

/** Record a finding (harness or player) with its stamps; returns it. */
export function addFinding(m, f, step) {
  const fid = R.nextFid(m.id);
  const rec = { fid, run: m.id, ...f, step: step?.n ?? null, tick: step?.tick ?? null, clock: step?.clock ?? null,
    at: new Date().toISOString(), persona: m.persona, seed: m.seed, build: m.build };
  R.writeFinding(m.id, rec);
  emitEvent({ type: 'playthrough.finding', agent: f.by === 'harness' ? 'playthrough' : m.by,
    ...(rec.sev === 'P0' ? { to: 'producer' } : {}), status: rec.sev === 'P0' ? 'warn' : 'ok',
    msg: `Playthrough ${m.id} step ${rec.step}: [${rec.sev}] ${rec.kind}: ${rec.title}`.slice(0, 400), meta: { id: m.id, fid,
      kind: rec.kind, sev: rec.sev, step: rec.step, by: f.by } });
  return rec;
}

/** One step: send, observe, check, append. Used by `do` and by the runner's own popup answers. */
function oneStep(m, cfg, track, { cmd, args, expect, by }) {
  const n = R.readSteps(m.id).length + 1;
  const prevStep = R.readSteps(m.id).at(-1);
  const prev = prevStep ? { shotPath: prevStep.shot ? path.join(R.runDir(m.id), prevStep.shot) : null, dump: R.readDump(m.id,
    prevStep.n) } : null;
  const shotPath = R.shotFile(m.id, n); const dumpPath = R.dumpFile(m.id, n);
  const burstDir = path.join(R.runDir(m.id), 'bursts', String(n));
  const a = send(m.box, cmd, cmd === 'dump' ? { file: dumpPath } : cmd === 'shot' ? { file: shotPath,
    ui: true } : cmd === 'burst' ? { frames: 4, everyTicks: 5, ui: true, ...args, dir: burstDir } : args,
    { waitSec: cfg.answerWaitSec });
  const o = observe(m.box, m.caps.filter((c) => !(AUTO.includes(c) && c === cmd)), { shotPath, dumpPath, waitSec: cfg.answerWaitSec });
  if (cmd === 'shot' && a.ok) o.shotPath = shotPath;
  if (cmd === 'ui' && a.ok) { const { ok: _ok, ...rest } = a; o.ui = rest; }
  if (cmd === 'dump' && a.ok) o.dump = readJson(dumpPath, null);
  const tick = o.dump?.tick ?? a.tick ?? null; const clock = o.dump?.clock ?? null;
  const cur = { n, step: { cmd, args, expect }, ...o };
  const { findings, skipped } = runChecks(cfg, prev, cur, track);
  const step = R.appendStep(m.id, { tick, clock, cmd, args, expect: expect
    || null, by, ok: a.ok !== false, ...(a.ok === false ? { error: a.error } : {}),
    answer: R.digest(a), shot: o.shotPath ? `shots/${n}.png` : null, ...(cmd === 'burst' && a.ok ? { burst: (a.files
      || []).map((f) => path.relative(R.runDir(m.id), f).split(path.sep).join('/')),
        ...(Array.isArray(a.ticks) ? { burstTicks: a.ticks } : {}) } : {}), ui: R.digest(o.ui),
        state: R.stateDigest(o.dump), skipped });
  const made = findings.map((f) => addFinding(m, { ...f, by: 'harness' }, step));
  return { step, answer: a, made, dump: o.dump };
}

/** Keep a save every saveEvery steps (when the bridge has `save`): the file is copied into the record. */
function keepSave(m, cfg, n, slot = `pt-${n}`) {
  if (!m.caps.includes('save')) return null;
  const a = send(m.box, 'save', { slot }, { waitSec: cfg.answerWaitSec });
  if (!a.ok || !a.file || !fs.existsSync(a.file)) return null;
  const rel = `state/saves/${n}-${path.basename(a.file)}`;
  fs.mkdirSync(path.join(R.runDir(m.id), 'state', 'saves'), { recursive: true });
  fs.copyFileSync(a.file, path.join(R.runDir(m.id), rel));
  m.saves = [...(m.saves || []), { step: n, file: rel }];
  R.writeManifest(m);
  return rel;
}

/** `do <id> <cmd>`: { code, lines }. */
export function doStep(id, cmd, args, { expect = '' } = {}) {
  const m = R.readManifest(id);
  if (!m) return { code: 1, lines: [`No playthrough ${id}.`] };
  if (m.ended) return { code: 1, lines: [`${id} has ended.`] };
  const why = refusal(cmd, args, m);
  if (why) return { code: 2, lines: [`Not sent: ${why}`] };
  const filled = cmd === 'preset' ? presetArgs(args) : { args };
  if (filled.error) return { code: 2, lines: [`Not sent: ${filled.error}`] };
  args = filled.args;
  return withFileLock(`playthrough-${id}`, () => {
    const cfg = playthroughConfig();
    const track = readJson(trackFile(id), {});
    const r = oneStep(m, cfg, track, { cmd, args, expect, by: m.by });
    const lines = [`step ${r.step.n}: ${cmd} ${r.answer.ok === false ? `FAILED: ${r.answer.error}` : 'ok'}; tick ${r.step.tick ?? '?'}`];
    if (m.persona === 'red' && cmd === 'state' && r.answer.ok) lines.push(JSON.stringify(r.answer.state));
    const rule = (m.persona === 'red' || m.soak) && r.dump?.pausedBy ? cfg.autoDismiss.find((x) => x?.when && x.press
      && nameGlobRe(x.when).test(r.dump.pausedBy)) : null;
    if (rule && !refusal('press', {}, m)) {
      const r2 = oneStep(m, cfg, track, { cmd: 'press', args: { name: rule.press }, expect: '', by: 'harness' });
      lines.push(`step ${r2.step.n}: the runner pressed ${rule.press} on popup ${r.dump.pausedBy}`);
      r.made.push(...r2.made);
    }
    if (cfg.saveEvery > 0 && r.step.n % cfg.saveEvery === 0) keepSave(m, cfg, r.step.n);
    writeJson(trackFile(id), track);
    for (const f of r.made) lines.push(`  harness finding ${f.fid} [${f.sev}] ${f.kind}: ${f.title}`);
    return { code: r.answer.ok === false ? 1 : 0, lines };
  }, { timeoutMs: 180000, dir: R.runDir(id) });
}

/** `finding <id> ...` from the player: { code, lines }. */
export function playerFinding(id, { kind, sev, title, step, next, uiRepro, by }) {
  const m = R.readManifest(id);
  if (!m) return { code: 1, lines: [`No playthrough ${id}.`] };
  const KINDS = ['visual', 'physics', 'ui', 'blocker', 'missing', 'confusion', 'exploit', 'fun'];
  if (!KINDS.includes(kind) || !/^P[012]$/.test(String(sev)) || !String(title
    || '').trim()) return { code: 2, lines: [`finding needs --kind ${KINDS.join('|')} --sev P0|P1|P2 --title "..."`] };
  const steps = R.readSteps(id);
  const s = steps.find((x) => x.n === Number(step)) || steps.at(-1) || null;
  const via = s && ['act', 'eval'].includes(s.cmd) ? s.cmd : null;
  const repro = uiRepro ? steps.find((x) => x.n === Number(uiRepro)) : null;
  if (uiRepro && (!repro
    || !['press', 'click', 'key', 'drag', 'scroll'].includes(repro.cmd))) return { code: 2,
      lines: [`--ui-repro ${uiRepro} must name a UI step (press, click, key, drag or scroll) of this run`] };
  let nx = next || (m.persona === 'red' ? 'fix' : 'investigate');
  if (kind === 'fun' || (via && !repro)) nx = 'investigate';
  const f = addFinding(m, { kind, sev, title: kind === 'fun' ? `${title} (a person must look)` : title, by: by
    || m.by, next: nx, ...(via ? { via, uiRepro: Boolean(repro), ...(repro ? { uiReproStep: repro.n } : {}) } : {}) }, s);
  return { code: 0,
    lines: [`${f.fid} recorded at step ${f.step} (tick ${f.tick ?? '?'}): [${f.sev}] ${f.kind}: ${f.title}; next: ${f.next}`] };
}

/** `end <id>`: save, quit, then the caller files the work. { code, lines, m }. */
export function endRun(id) {
  const m = R.readManifest(id);
  if (!m) return { code: 1, lines: [`No playthrough ${id}.`] };
  if (m.ended) return { code: 1, lines: [`${id} ended already (${m.ended}).`] };
  const cfg = playthroughConfig();
  const lines = [];
  const saved = keepSave(m, cfg, R.readSteps(id).length, 'end');
  if (saved) lines.push(`Saved before quitting: ${saved}`);
  closeSession({ box: m.box, job: m.job }, m.caps, m.by);
  const v = R.verifyChain(id);
  const track = readJson(trackFile(id), {});
  Object.assign(m, { ended: new Date().toISOString(), hash: v.hash, chainOk: v.ok, milestones: track.milestones
    || {}, popups: track.popups || [] });
  R.writeManifest(m);
  return { code: 0, lines, m, cfg };
}
