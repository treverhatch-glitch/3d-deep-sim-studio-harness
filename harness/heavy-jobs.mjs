/**
 * harness/heavy-jobs.mjs — what the one door adds for a studio's own job kinds (heavy-kinds.mjs): the holds that
 * come after the budget (disk, the engine train goes first), sampling a run's peak memory, and the `jobs` listing.
 * heavy.mjs does the admitting; nothing here starts or stops a job.
 */
import fs from 'node:fs';
import path from 'node:path';
import { heavyDir, floorFree, trainBusy } from './heavy.mjs';
import { claimOf, JOB_KINDS } from './heavy-budget.mjs';
import { studioKinds, recordPeak } from './heavy-kinds.mjs';
import { engineNames, engineFloor } from './engine-tracks.mjs';
import { diskBudget } from './machine.mjs';
import { machineCfg, readRun, summarize } from './run-cost.mjs';
import { startSampler } from './run-sampler.mjs';
import { pidAlive } from './proc-identity.mjs';
import { readJson } from './fsafe.mjs';

const r1 = (x) => Math.round(x * 10) / 10;

/** A hold that comes after the budget fits, for one studio job: { area, why } or null. */
export function studioHold(root, studio, { env = process.env, holders = [], freemem = undefined, profile = null } = {}) {
  if (studio.diskGb > 0) {
    const d = diskBudget({ root, env, profile });
    if (Number.isFinite(d.freeGb) && d.freeGb < studio.diskGb + (d.minGb || 0)) return { area: 'disk', why: `waiting for disk: needs ${studio.diskGb} GB over the ${d.minGb} GB disk floor (STUDIO_DISK_MIN_FREE_GB), ${d.freeGb} GB free` };
  }
  if (!(studio.ramGb > 0)) return null;
  // The train goes first (2.99, heavy.mjs trainFirst): while an engine's train runs or lanes wait for it, a job that
  // would leave less free memory than that engine's land run needs waits. A land run already running has its memory.
  let free = null;
  for (const engine of engineNames(root)) {
    const b = trainBusy(root, engine);
    if (!b.running && !b.n) continue;
    if (holders.some((h) => claimOf(h).engine === engine)) continue;
    const land = engineFloor(engine, { root, env }).gb;
    if (!(land > 0)) continue;
    if (free === null) free = floorFree(0.1, { env, freemem, profile }).freeGb;
    if (Number.isFinite(free) && free - studio.ramGb < land) return { area: 'train', why: `the ${engine} train goes first: ${b.running ? `train ${b.t?.id || ''} runs` : `${b.n} lane(s) wait for it`} and its land run needs ${land} GB free; this job (${studio.ramGb} GB) would leave ${r1(free - studio.ramGb)} GB` };
  }
  return null;
}

/** Sample a run through the door: { file, stop(code) } (stop keeps the peak per kind), or null (machine.sample false). */
export function sampleJob(root, kind, label, rootPid) {
  try {
    const cfg = machineCfg(root);
    if (!cfg.sample) return null;
    const file = path.join(root, '.studio', 'heavy-jobs', `${process.pid}-${Date.now()}.csv`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const s = startSampler({ file, meta: { kind, label, engine: 'studio' }, rootPid, everyMs: cfg.everyMs });
    return {
      file,
      stop(code) {
        s.stop({ code });
        const run = readRun(file);
        if (run?.rows.length) recordPeak(root, kind, summarize(run).peakGb, code);
        try { fs.rmSync(file, { force: true }); } catch { /* swept next time */ }
      },
    };
  } catch { return null; }
}

/** The notice for `run --kind <kind>` with no need given (not a harness kind, not a studio kind), or ''. The job still runs. */
export function unknownKind(root, kind, given) {
  if (JOB_KINDS[kind] || studioKinds(root)[kind] || given) return '';
  const own = Object.keys(JOB_KINDS).join(', ');
  const mine = Object.keys(studioKinds(root)).join(', ');
  return `[heavy] kind "${kind}" is not known and no need was given: it runs as a plain heavy job. Harness kinds: ${own}. Studio kinds (studio/game.json machine.kinds): ${mine || 'none'}. Add the kind there to give it a need, or pass --ram-gb <N>.`;
}

const nowGb = (sample) => { const run = sample ? readRun(sample) : null; const last = run?.rows[run.rows.length - 1]; return last ? r1(last.treeGb) : null; };

/** Every job that went through the door: running (holders) and waiting (queue files). */
export function jobsList(root, holders) {
  const need = (c) => ({ ramGb: Number(c.ramGb) || 0, src: c.ramSrc || 'set' });
  const out = holders.filter((h) => h.pid).map((h) => { const c = claimOf(h); return { state: 'running', kind: c.kind, label: h.label || null, pid: h.pid, since: Number(h.at) || null, need: need(c), nowGb: nowGb(h.job?.sample), waitsFor: null }; });
  let names = [];
  try { names = fs.readdirSync(heavyDir(root)); } catch { /* none */ }
  for (const nm of names.filter((x) => /^machine-heavy-queue-\d+\.wait$/.test(x))) {
    const w = readJson(path.join(heavyDir(root), nm));
    if (!w?.pid || !pidAlive(w.pid, w.identity)) continue;
    out.push({ state: 'waiting', kind: w.kind || null, label: w.label || null, pid: w.pid, since: Number(w.at) || null, need: w.need || null, nowGb: null, waitsFor: w.why || 'the machine:heavy lock' });
  }
  return out;
}

export function jobsText(jobs, now = Date.now()) {
  if (!jobs.length) return 'no job is running or waiting at the door';
  return jobs.map((j) => {
    const mins = j.since ? Math.max(0, Math.round((now - j.since) / 60000)) : '?';
    const need = j.need ? `needs ${j.need.ramGb} GB (${j.need.src})` : 'need unknown';
    return `${j.state} ${j.kind || '?'} "${j.label || ''}" pid ${j.pid}, since ${j.since ? new Date(j.since).toISOString().slice(11, 19) : '?'} UTC (${mins} min), ${need}${j.nowGb !== null ? `, now ${j.nowGb} GB` : ''}${j.waitsFor ? `; waits for: ${j.waitsFor}` : ''}`;
  }).join('\n');
}
