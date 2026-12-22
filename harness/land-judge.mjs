/**
 * harness/land-judge.mjs — the built-in judge for the pictures an after-land step made (3.20).
 * engines.<x>.afterLand[].judge: { tool, rubric, reference, views, min, maxViews }. Each view's picture, with the
 * reference picture of that view and the last landing's, goes to the review tool (harness/review-ask.mjs askTool: Vertex
 * with the pictures inline, a CLI with their paths) with the studio's rubric; the answer must be one JSON object
 * { score 0-10, regressions: [names], note }. It is written as the results file harness/land-results.mjs reads: a score
 * per view (its regressions as artefacts), a failed assert per named regression and per view under `min`. A tool failure,
 * a budget stop or an answer that is not that JSON is "not judged": no score. It reports; it never blocks a landing.
 * A landing's judge asks at the design tier (T4); T5 is a release candidate's (release: true).
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeJson } from './fsafe.mjs';
import { cut, isObj, num, strList } from './helpers.mjs';
import { scrub } from './secrets.mjs';
import { readStyleLock } from './storyboard.mjs';

export const MAX_VIEWS_DEFAULT = 12;
const TOOLS = new Set(['vertex', 'claude', 'codex', 'agy']);
const EXTS = ['.png', '.jpg', '.jpeg', '.webp'];
const stem = (f) => path.basename(f, path.extname(f));

/** The judge settings, cleaned, or null when `v` is not the object form (with a tool and a rubric). */
export function judgeSpec(v) {
  if (!isObj(v) || typeof v.tool !== 'string' || !v.tool.trim() || typeof v.rubric !== 'string' || !v.rubric.trim()) return null;
  const min = num(v.min, null);
  const max = Math.floor(num(v.maxViews, MAX_VIEWS_DEFAULT));
  return { tool: v.tool.trim(), rubric: v.rubric.trim(), reference: Array.isArray(v.reference) ? strList(v.reference) : typeof v.reference === 'string' ? v.reference.trim() : '',
    views: strList(v.views), min: min !== null && min >= 0 && min <= 10 ? min : null, maxViews: max >= 1 ? max : MAX_VIEWS_DEFAULT };
}

/** The answer's JSON object { score, regressions, note }, or null when it is not one (a fence around it is allowed). */
export function parseVerdict(text) {
  const t = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  let j;
  try { j = JSON.parse(t); } catch { return null; }
  if (!isObj(j) || typeof j.score !== 'number' || !Number.isFinite(j.score) || j.score < 0 || j.score > 10) return null;
  if (j.regressions !== undefined && !Array.isArray(j.regressions)) return null;
  const regressions = [...new Set((j.regressions || []).filter((r) => typeof r === 'string' && r.trim()).map((r) => cut(scrub(r).text, 60)))].slice(0, 8);
  return { score: j.score, regressions, note: typeof j.note === 'string' ? cut(scrub(j.note).text, 200) : '' };
}

/** "<tool>:<model>", a bare tool or a model id (its tool from harness/model-tool.mjs): { tool, model } or { why }. */
async function toolOf(spec, env, root) {
  const [head, ...rest] = spec.tool.split(':');
  if (TOOLS.has(head.toLowerCase())) return { tool: head.toLowerCase(), model: rest.join(':') || (head.toLowerCase() === 'vertex' ? (await import('./vertex.mjs')).vertexModel(null, env) : null) };
  const t = (await import('./model-tool.mjs')).toolForModel(spec.tool, { env, root });
  return TOOLS.has(t.tool) ? { tool: t.tool, model: spec.tool } : { why: t.tool ? `${t.tool} cannot be asked to look at pictures (vertex, claude, codex, agy)` : t.why };
}

/** The picture of a view in dir (<view>.png, .jpg, .jpeg or .webp), or null. */
const pictureIn = (dir, view) => (dir ? EXTS.map((e) => path.join(dir, `${view}${e}`)).find((f) => fs.existsSync(f)) || null : null);

function referenceOf(root, spec, view, styleLock = null) {
  if (Array.isArray(spec.reference)) { const f = spec.reference.find((r) => stem(r) === view); return f && fs.existsSync(path.resolve(root, f)) ? path.resolve(root, f) : null; }
  const direct = spec.reference ? pictureIn(path.resolve(root, spec.reference), view) : null;
  if (direct) return direct;
  const sl = styleLock || (root ? readStyleLock(root) : null);
  const hit = sl?.frames?.find((f) => f.shotId === view || stem(f.file || '') === view);
  return hit?.file && fs.existsSync(path.resolve(root, hit.file)) ? path.resolve(root, hit.file) : null;
}

function messagesFor({ rubric, view, now, ref, last }) {
  const sys = `You judge pictures of a game, taken after a change landed. The studio's rubric:\n${rubric}\n\nAnswer with ONE JSON object and nothing else: {"score": <0 to 10, 10 = nothing wrong>, "regressions": [<a few words naming each problem you see in the picture now; [] when none>], "note": "<one sentence>"}.`;
  const parts = [{ type: 'text', text: `View: ${view}. The picture now:` }, { type: 'image', path: now }];
  if (ref) parts.push({ type: 'text', text: 'The reference picture of this view (how it is meant to look):' }, { type: 'image', path: ref });
  if (last) parts.push({ type: 'text', text: 'The same view after the last landing:' }, { type: 'image', path: last });
  return [{ role: 'system', content: sys }, { role: 'user', content: parts }];
}

/**
 * Judge the step's pictures in `out` (the last landing's in `prev`) and write `resFile` when at least one view was judged.
 * { judged, calls, notJudged: [{ view, why }] }. Never throws. deps (tests): { ask(args) -> { ok, text } }.
 */
export async function judgePictures({
  root, engine, step, out, prev = null, resFile, globFiles, release = false, env = process.env, deps = {},
}) {
  const spec = step.judge;
  const notJudged = [];
  let calls = 0;
  try {
    fs.rmSync(resFile, { force: true }); // a file from an earlier run of this train is never read as this one's
    const found = [...new Set(step.files.flatMap((g) => globFiles(out, g)).map((f) => f.abs).filter((f) => EXTS.includes(path.extname(f).toLowerCase())).map(stem))];
    const all = spec.views.length ? spec.views : found;
    const views = all.slice(0, spec.maxViews);
    for (const v of all.slice(spec.maxViews)) notJudged.push({ view: v, why: `over maxViews (${spec.maxViews})` });
    let rubric = '';
    try { rubric = fs.readFileSync(path.resolve(root, spec.rubric), 'utf8').slice(0, 8000).trim(); } catch { /* said below */ }
    const who = rubric ? await toolOf(spec, env, root) : { why: `the rubric file ${spec.rubric} could not be read` };
    if (who.why) return { judged: 0, calls, notJudged: [...views.map((view) => ({ view, why: who.why })), ...notJudged] };
    const { budgetStopFor } = await import('./budget.mjs');
    const ask = deps.ask || (await import('./review-ask.mjs')).askTool;
    const styleLock = readStyleLock(root);
    const data = { scores: {}, asserts: [], ...(styleLock.lookRubricId ? { lookRubricId: styleLock.lookRubricId } : {}) };
    for (const view of views) {
      const now = pictureIn(out, view);
      if (!now) { notJudged.push({ view, why: 'no picture of it was made' }); continue; }
      const stop = budgetStopFor({ tool: who.tool, model: who.model || '' }, Date.now(), env);
      if (stop.stopped) { notJudged.push({ view, why: `budget: ${cut(stop.why, 120)}` }); continue; }
      calls += 1;
      const ref = referenceOf(root, spec, view, styleLock);
      const r = await ask({ tool: who.tool, model: who.model, messages: messagesFor({ rubric, view, now, ref, last: pictureIn(prev, view) }), task: `afterland:${engine}:${step.name}`, root, vertexRoot: root, tier: 'T4', judge: release === true });
      const v = r?.ok ? parseVerdict(r.text) : null;
      if (!v) { notJudged.push({ view, why: r?.ok ? 'the answer was not the JSON asked for' : `the tool failed: ${cut(scrub(String(r?.why || 'no answer')).text, 160)}` }); continue; }
      data.scores[view] = { score: v.score, artefacts: v.regressions };
      for (const reg of v.regressions) data.asserts.push({ name: `${view}: ${reg}`, pass: false, why: v.note });
      if (spec.min !== null) data.asserts.push({ name: `${view} scores at least ${spec.min}`, pass: v.score >= spec.min, why: v.score >= spec.min ? '' : `it scored ${v.score}` });
    }
    const judged = Object.keys(data.scores).length;
    if (judged) writeJson(resFile, data);
    return { judged, calls, notJudged };
  } catch (e) {
    return { judged: 0, calls, notJudged: [{ view: '*', why: cut(scrub(String(e?.message || e)).text, 160) }] };
  }
}
