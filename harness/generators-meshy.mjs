/**
 * harness/generators-meshy.mjs — the Meshy adapter of harness/generators-paid.mjs: one-call text-to-3D and retexture.
 * A plan is the request (endpoint and body). The task id of an accepted request is written to
 * .studio/generator-tasks/<hash of provider + request>.json before the first read, so a run that is killed reads that
 * task again instead of paying for a new one. The record goes when the GLB is down or the task has ended without one.
 * The fields sent are held to qa/fixtures/generators/.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readJson, writeJson } from './fsafe.mjs';
import { starterSpec } from './asset-factory.mjs';

const MESHY = 'https://api.meshy.ai/openapi/v2';
const PROMPT_MAX = 800;
const POLL_MS = 5000;
const GIVE_UP_MS = 15 * 60000;
const REQUEST_MS = 5 * 60000;
/** Meshy removes a task's files after about three days: a record older than that has nothing left to fetch. */
const KEPT_MS = 3 * 24 * 3600000;
const ENDED = ['FAILED', 'CANCELED', 'EXPIRED'];
const TASK_ID = /^[\w-]+$/;

export const no = (why) => ({ ok: false, why });
export const timed = (init = {}) => ({ ...init, signal: AbortSignal.timeout(REQUEST_MS) });
const retryMs = (res) => {
  const s = Number(res?.headers?.get('retry-after'));
  return s > 0 ? s * 1000 : POLL_MS;
};

/** A refused request in words: the status, the service's message and, for 429, when to try again. */
export async function refused(service, res) {
  let text = '';
  try { text = await res.text(); } catch { /* the status says enough */ }
  const wait = res.status === 429 ? ` (too many requests; try again in ${Math.round(retryMs(res) / 1000)} s)` : '';
  return no(`${service} answered ${res.status}${wait}: ${text}`);
}

/** The prompt, then as many whole lines of the brief as fit in `max` characters. */
function fitted(prompt, brief, max) {
  let out = prompt;
  for (const line of brief.split('\n').filter(Boolean)) {
    if (out.length + 1 + line.length > max) break;
    out += `\n${line}`;
  }
  return out;
}

/** The plan with the record an earlier run left for the same request, if its files can still be there. */
function withRecord(ctx, plan) {
  const hash = crypto.createHash('sha256').update(JSON.stringify(['meshy', plan.endpoint, plan.body])).digest('hex');
  const file = path.join(ctx.root, '.studio', 'generator-tasks', `${hash}.json`);
  const record = readJson(file);
  const now = typeof ctx.now === 'function' ? ctx.now() : ctx.now ?? Date.now();
  const live = TASK_ID.test(String(record?.id || '')) && now - record.at < KEPT_MS;
  return { ...plan, file, record: live ? record : null, at: now };
}

const tooLong = (prompt) => (prompt.length > PROMPT_MAX ? `the prompt is ${prompt.length} characters; Meshy takes ${PROMPT_MAX}` : '');

/** The text-to-3D request. conf.texture false asks for the mesh alone, with no texture field at all. */
export function textTo3dPlan(ctx, { conf, models }) {
  if (tooLong(ctx.prompt)) return { why: tooLong(ctx.prompt) };
  const prompt = fitted(ctx.prompt, ctx.brief, PROMPT_MAX);
  const textured = conf.texture !== false;
  const triangles = starterSpec(ctx.name, '', { root: ctx.root }).budgets.lod0MaxTris;
  const body = { prompt, ai_model: models.ai, should_texture: textured,
    ...(textured ? { texture_model: models.texture, enable_pbr: true } : {}),
    should_remesh: true, target_polycount: Math.max(100, Math.min(300000, triangles)), target_formats: ['glb'] };
  return withRecord(ctx, { endpoint: 'text-to-3d', body, prompt, model: models.ai });
}

/** New textures on the mesh of an earlier Meshy task (ctx.sourceTaskId), described by the prompt. */
export function retexturePlan(ctx, { models }) {
  if (!TASK_ID.test(String(ctx.sourceTaskId || ''))) return { why: 'say which Meshy task to retexture: sourceTaskId' };
  if (tooLong(ctx.prompt)) return { why: tooLong(ctx.prompt) };
  const body = { input_task_id: ctx.sourceTaskId, texture_prompt: ctx.prompt, texture_model: models.texture, enable_pbr: true,
    target_formats: ['glb'] };
  return withRecord(ctx, { endpoint: 'retexture', body, prompt: ctx.prompt, model: models.texture });
}

/** The time one request may take, over its retries and reads together. */
function patience(ctx) {
  const sleep = ctx.sleep || ((ms) => new Promise((done) => { setTimeout(done, ms); }));
  const clock = typeof ctx.now === 'function' ? ctx.now : Date.now;
  const from = clock();
  let waited = 0;
  return {
    left: () => Math.max(0, Math.min(GIVE_UP_MS - waited, GIVE_UP_MS - (clock() - from))),
    async wait(ms) {
      const span = Math.min(ms, GIVE_UP_MS - waited);
      await sleep(span);
      waited += span;
    },
  };
}

/** Sends the request, waiting out a 429, and writes the task id down before anything else: { id, first } | { why }. */
async function create(ctx, run, plan, time) {
  const headers = { 'content-type': 'application/json', Authorization: `Bearer ${run.key}` };
  const send = () => ctx.fetchImpl(`${MESHY}/${plan.endpoint}`, timed({ method: 'POST', headers, body: JSON.stringify(plan.body) }));
  let res = await send();
  while (res.status === 429 && retryMs(res) <= time.left()) {
    await time.wait(retryMs(res));
    res = await send();
  }
  if (!res.ok) return { why: (await refused('Meshy', res)).why };
  let answer = null;
  try { answer = await res.json(); } catch { /* accepted all the same: it is charged below */ }
  const id = String(answer?.id || answer?.result || '');
  const good = TASK_ID.test(id);
  if (good) writeJson(plan.file, { provider: 'meshy', endpoint: plan.endpoint, id, at: plan.at, charged: false });
  await run.charge();
  if (!good) return { why: 'Meshy accepted the request but gave no task id' };
  writeJson(plan.file, { ...readJson(plan.file), charged: true });
  return { id, first: retryMs(res) };
}

/** Poll until the task ends: { task } | { why, over }. A 429, a server error or a dropped line is waited out. */
async function follow(ctx, run, id, first, time) {
  let wait = first;
  let last = 'it was still running';
  while (time.left() > 0) {
    await time.wait(wait);
    wait = POLL_MS;
    let res;
    let task;
    try {
      res = await ctx.fetchImpl(`${MESHY}/tasks/${id}`, timed({ headers: { Authorization: `Bearer ${run.key}` } }));
      task = res.ok ? await res.json() : null;
    } catch (err) {
      last = `the last request failed: ${err?.message || err}`;
      continue;
    }
    wait = retryMs(res);
    if (res.status === 429 || res.status >= 500) { last = `the last answer was ${res.status}`; continue; }
    if (!res.ok) return { why: `${(await refused('Meshy', res)).why} (task ${id})`, gone: res.status === 404 };
    if (task.status === 'SUCCEEDED') return { task };
    if (ENDED.includes(task.status)) {
      return { why: `Meshy task ${id} ${task.status}: ${task.task_error?.message || 'no reason given'}`, over: true };
    }
    last = `it was ${task.status}`;
  }
  return { why: `gave up on Meshy task ${id} after 15 min: ${last}; the same request again reads this task and pays nothing` };
}

/** The signed URL's GLB, fetched with no key. `useless`: the task's address itself is bad, so reading it again cannot help. */
async function download(ctx, url) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return { ...no('Meshy gave no https address for the GLB'), useless: true };
  const res = await ctx.fetchImpl(url, timed());
  if (res.url && !/^https:/i.test(res.url)) return no('the GLB download left https');
  if (!res.ok) return no(`the GLB download answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.toString('latin1', 0, 4) !== 'glTF') return no('the downloaded file is not a GLB');
  return { ok: true, bytes, ext: '.glb' };
}

/** Runs a plan: resumes its record or sends it, then reads the task and fetches the GLB at once. */
export async function meshy(ctx, run, plan) {
  const time = patience(ctx);
  const resumed = plan.record;
  if (resumed && !resumed.charged) await run.charge();
  const task = resumed ? { id: resumed.id, first: 0 } : await create(ctx, run, plan, time);
  if (task.why) return no(task.why);
  const forget = () => fs.rmSync(plan.file, { force: true });
  const done = await follow(ctx, run, task.id, task.first, time);
  if (done.why) {
    if (done.over || (done.gone && resumed)) forget();
    return no(done.why);
  }
  const made = await download(ctx, done.task.output?.model_urls?.glb);
  if (made.ok || made.useless) forget();
  return made.ok ? { ...made, prompt: plan.prompt, taskId: task.id } : no(`${made.why} (task ${task.id})`);
}
