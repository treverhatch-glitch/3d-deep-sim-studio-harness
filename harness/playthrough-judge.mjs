/**
 * harness/playthrough-judge.mjs — `judge <id>`: a model looks at a run. Off until studio/playthrough.json judge.models
 * names one; the models rotate by run. The clip (clip.mp4, ffmpeg when installed) is kept for people. The harness's
 * model route (review-ask.mjs askTool: Vertex's chat endpoint or a tool's CLI) carries pictures, not video, and has no
 * file upload, so the judge gets up to judge.frames step shots inline; the agent never holds a key. Each remark's time
 * is mapped to the nearest step and its dump (judge.json). docs/REAL-RUNS.md has the row for a real video model.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from './fsafe.mjs';
import { playthroughConfig, CONFIG_REL } from './playthrough-wire.mjs';
import { makeClip, remarkStep } from './playthrough-film.mjs';
import * as R from './playthrough-record.mjs';

const ASK = 'You are judging a recorded game playthrough. The pictures are frames in order, half a second apart. List what looks '
  + 'broken, confusing or dull: one line each, "AT <seconds>: <what you see>". End with a line "FUN: <one sentence>".';

/** The model for this run: judge.models rotated by the run's place among the runs. */
export const judgeModel = (models, id, runs = R.listRuns()) => (models.length ? models[Math.max(0,
  runs.findIndex((m) => m.id === id)) % models.length] : null);

/** `judge <id>`: { code, lines }. deps.ask(tool, model, messages) for a test; else the harness's own route. */
export async function judgeRun(id, deps = {}) {
  const m = R.readManifest(id);
  if (!m) return { code: 1, lines: [`No playthrough ${id}.`] };
  const cfg = playthroughConfig();
  const models = Array.isArray(cfg.judge.models) ? cfg.judge.models.filter(Boolean) : [];
  if (!models.length) return { code: 0, lines: [`The judge is off: no model in ${CONFIG_REL} judge.models.`] };
  const model = judgeModel(models, id);
  const steps = R.readSteps(id).filter((s) => s.shot);
  if (!steps.length) return { code: 1, lines: ['No shots to judge.'] };
  const clip = makeClip(steps.map((s) => path.join(R.runDir(id), s.shot)), path.join(R.runDir(id), 'clip.mp4'));
  const over = clip && fs.statSync(clip).size > cfg.judge.inlineMaxMb * 1024 * 1024;
  const every = Math.max(1, Math.ceil(steps.length / Math.max(1, cfg.judge.frames)));
  const picked = steps.filter((_, i) => i % every === 0);
  const content = [{ type: 'text', text: ASK }, ...picked.map((s) => ({ type: 'image', path: path.join(R.runDir(id), s.shot) }))];
  const ask = deps.ask
    || (async (tool, mdl, messages) => (await import('./review-ask.mjs')).askTool({ tool, model: mdl, messages, task: id }));
  const r = await ask(cfg.judge.tool, model, [{ role: 'user', content }]);
  if (!r?.ok) return { code: 1, lines: [`The judge (${model}) did not answer: ${r?.why || 'no reason given'}`] };
  const remarks = [...String(r.text).matchAll(/^\s*AT\s+([\d.]+)\s*s?\s*:\s*(.+)$/gim)].map((x) => {
    const s = remarkStep(Number(x[1]), picked);
    return { sec: Number(x[1]), text: x[2].trim(), step: s?.n ?? null, tick: s?.tick ?? null, dump: s ? path.relative(R.runDir(id),
      R.dumpFile(id, s.n)) : null };
  });
  const fun = (String(r.text).match(/^\s*FUN:\s*(.+)$/im) || [])[1] || null;
  writeJson(path.join(R.runDir(id), 'judge.json'), { model, at: new Date().toISOString(), clip: clip ? 'clip.mp4' : null,
    clipInline: false, remarks, fun, frames: picked.map((s) => s.n) });
  const lines = [`Judge ${model}: ${remarks.length} remark(s); a person must look before any becomes work.`];
  for (const x of remarks) lines.push(`  ${x.sec}s -> step ${x.step} (tick ${x.tick}): ${x.text}`);
  if (fun) lines.push(`  fun: ${fun}`);
  if (clip) lines.push(`Clip for people:` +
    ` ${path.relative(process.cwd(), clip)}${over ? ' (over the inline limit; the route has no file upload, so frames were sent)' : ''}`);
  return { code: 0, lines };
}
