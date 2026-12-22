/**
 * harness/gate-extra.mjs — small helpers the Unity land gate (harness/unity-gate.mjs) calls: the stalled-run
 * verdict, the land script's contract echo and the quarantine acknowledgement. Moved out of runUnityGate whole.
 */
import fs from 'node:fs';
import { emitEvent } from './event.mjs';
import { recordEcho } from './land-contract.mjs'; import { quarantineHonours } from './pipelines/train-verify/contract.mjs';

export const isStalled = (hung) => Boolean(hung) && (hung.rule === 'stalled' || hung.rule === 'no-progress');

// The log stopped (play.watch.progress): the run is the machine's, not a test's. Not run, never red;
// the train starts it once more. Returns the infra note and the verdict.
export function stalledOutcome({ hung, engine, L, task, landMeta, env, words }) {
  const infra = { kind: 'hung', text: hung.why || `${hung.rule} for ${hung.minutes} min` };
  const why = `not run (hung): ${infra.text} (engines.${engine}.play.watch.progress); the land command was ended: ${words}`;
  const m = { status: 'not-run', why };
  const lastLine = String(hung.lastLine || '').slice(0, 200);
  const meta = { engine, test: null, rule: hung.rule, minutes: hung.minutes, lastLine, train: landMeta?.train ?? null };
  const agent = env.STUDIO_LOCK_OWNER || 'gates';
  const one = task && !String(task).includes(',') ? task : undefined;
  const ev = { type: 'engine.land.hung', agent, task: one, track: `engine:${engine}`, status: 'warn' };
  try { emitEvent({ ...ev, msg: `${L} land: ${m.why}`.slice(0, 400), meta }); } catch {}
  return { infra, m };
}

// The land script's contract echo (land-contract.mjs), kept for the features that turn on by it.
export function echoOf(hroot, engine, text) { try { recordEcho(hroot, engine, text); } catch { /* a record only */ } }

// A run told STUDIO_QUARANTINE says it left those tests out: "honoured", or "quarantine": true in its report.
export function quarantineOf(env, text, stageFile) {
  const on = Boolean(env.STUDIO_QUARANTINE);
  const rep = () => {
    try { return JSON.parse(fs.readFileSync(stageFile, 'utf8').replace(/^\uFEFF/, ''))?.quarantine === true; } catch { return false; }
  };
  const quarantineStages = on ? quarantineHonours(text) : null;
  const every = quarantineStages ? Object.values(quarantineStages).every(Boolean) : /^\[quarantine\]\s+honoured\b/m.test(text) || rep();
  const quarantineAck = on && every;
  const said = /^\[quarantine\]\s+not honoured:?[ \t]*(.*)$/m.exec(text)?.[1] || '';
  const quarantineWhy = on && !quarantineAck ? said.trim().slice(0, 300) : '';
  return { quarantineAck, quarantineWhy, quarantineStages };
}
