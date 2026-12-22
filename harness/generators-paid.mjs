/**
 * harness/generators-paid.mjs — the paid providers of harness/generators.mjs: meshy (mesh), elevenlabs (sound, music)
 * and vertex (sprite, texture). Each runs only when named and set up in studio/vault.json "generators":
 *   "<id>": { "key": "<name of the line in the studio's .env>", "terms": "<the plan's terms>", "model", "maxPerDay" }
 * vertex reads its own .env lines (harness/asset-target-providers.mjs), so it takes no "key". Before a request: maxPerDay
 * (today, UTC) and the spend budgets. A request the service accepted is one line in .studio/vertex-usage.jsonl.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson } from './fsafe.mjs';
import { scrub } from './secrets.mjs';
import { mainEnv, readUsage, usageFile, VERTEX_KEY_ENV } from './vertex.mjs';
import { writeWav } from './audio-wav.mjs';
import { starterSpec } from './asset-factory.mjs';
import { TARGET_PROVIDERS } from './asset-target-providers.mjs';
import { targetConfig } from './asset-target.mjs';
import { cutFor } from './spend-budget.mjs';

const MAX_PER_DAY = 24;
const MESHY = 'https://api.meshy.ai/openapi/v2';
const MESHY_PROMPT = 800;
const ELEVEN = 'https://api.elevenlabs.io/v1';
const POLL_MS = 5000;
const GIVE_UP_MS = 15 * 60000;
const REQUEST_MS = 5 * 60000;

/** A message fit to show: no key, no address (a signed URL is a credential), nothing secrets.mjs knows. */
function clean(text, key = '') {
  let t = String(text ?? '');
  if (key) t = t.split(key).join('<hidden>');
  return scrub(t.replace(/https?:\/\/[^\s"'<>]+/g, '<url>')).text.replace(/\s+/g, ' ').trim().slice(0, 300);
}

/** What to set, or { conf, key }. */
function configOf(root, id, by) {
  const conf = readJson(path.join(root, 'studio', 'vault.json'))?.generators?.[id];
  const where = `studio/vault.json "generators": { "${id}": … }`;
  const needsKey = id !== 'vertex';
  const sample = `${needsKey ? '"key": "<name of the line in the studio\'s .env>", ' : ''}"terms": "<the plan's terms>"`;
  if (!conf || typeof conf !== 'object') {
    return { why: `${id} is not set up: add to studio/vault.json "generators": { "${id}": { ${sample} } }` };
  }
  const name = String(conf.key || '');
  if (needsKey && !/^[A-Z][A-Z0-9_]*$/.test(name)) {
    return { why: `set "key" in ${where} to the NAME of the line in the studio's .env (capitals, digits and _), never the key itself` };
  }
  if (!String(conf.terms || '').trim()) return { why: `set "terms" (the plan's terms for what it makes) in ${where}` };
  if (!String(by || '').trim()) return { why: `say who is spending: by (${id} is paid)` };
  const key = needsKey ? String(mainEnv(root)[name] || '').trim() : '';
  if (needsKey && !key) return { why: `set ${name}=<your ${id} key> in the studio's .env (${where} names that line)` };
  return { conf, key };
}

/** Why no request may be made now (the day's count or a spend budget), or ''. */
function overLimit(root, id, conf, at) {
  const cap = Number.isInteger(conf.maxPerDay) && conf.maxPerDay >= 0 ? conf.maxPerDay : MAX_PER_DAY;
  const day = new Date(at).toISOString().slice(0, 10);
  const today = readUsage({ root }).filter((u) => u.provider === id && String(u.ts || '').slice(0, 10) === day).length;
  if (today >= cap) {
    return `${id}: ${today} paid request(s) today and maxPerDay is ${cap} (studio/vault.json generators.${id}.maxPerDay; days are UTC)`;
  }
  return cutFor(id === 'vertex' ? ['vertex', VERTEX_KEY_ENV] : [id, conf.key]);
}

async function spend(ctx, id, model, at) {
  let usd = null;
  if (id === 'vertex') {
    try {
      const { readPrices, priceFor } = await import('./autonomy.mjs');
      const row = priceFor(readPrices(ctx.root), model, 'vertex-image');
      if (Number.isFinite(Number(row?.perImage))) usd = Number(row.perImage);
    } catch { /* no price: the line says null */ }
  }
  const images = ['sprite', 'texture'].includes(ctx.kind) ? 1 : 0;
  const line = { ts: new Date(at).toISOString(), session: 'generators', task: null, tool: id, provider: id, model, kind: ctx.kind,
    images, asset: ctx.name, by: ctx.by, in: 0, out: 0, total: 0, usd };
  const file = usageFile(ctx.root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/** The make() of a paid provider: set up, inside the limits, the call, the spend line. call sets run.charged. */
function paid(id, call) {
  return async (ctx) => {
    const set = configOf(ctx.root, id, ctx.by);
    if (set.why) return { ok: false, why: set.why };
    const start = typeof ctx.now === 'function' ? ctx.now() : ctx.now ?? Date.now();
    const over = overLimit(ctx.root, id, set.conf, start);
    if (over) return { ok: false, why: over };
    const run = { ...set, charged: false, model: null };
    try {
      const made = await call(ctx, run);
      return made.ok ? { model: run.model, terms: String(set.conf.terms).trim(), ...made } : { ok: false, why: clean(made.why, set.key) };
    } catch (err) {
      return { ok: false, why: clean(`the request to ${id} failed: ${err?.message || err}`, set.key) };
    } finally {
      if (run.charged) await spend(ctx, id, run.model, start);
    }
  };
}

const no = (why) => ({ ok: false, why });
const timed = (init = {}) => ({ ...init, signal: AbortSignal.timeout(REQUEST_MS) });
const retryMs = (res) => {
  const s = Number(res?.headers?.get('retry-after'));
  return s > 0 ? s * 1000 : POLL_MS;
};

/** A refused request in words: the status, the service's message and, for 429, when to try again. */
async function refused(service, res) {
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

/** Poll until the task ends: { task } | { why }. A 429, a server error or a dropped line is waited out. */
async function meshyTask(ctx, run, id, first) {
  const sleep = ctx.sleep || ((ms) => new Promise((done) => { setTimeout(done, ms); }));
  const clock = typeof ctx.now === 'function' ? ctx.now : Date.now;
  const from = clock();
  let waited = 0;
  let wait = first;
  let last = 'it was still running';
  while (waited < GIVE_UP_MS && clock() - from < GIVE_UP_MS) {
    await sleep(wait);
    waited += wait;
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
    if (!res.ok) return { why: `${(await refused('Meshy', res)).why} (task ${id})` };
    if (task.status === 'SUCCEEDED') return { task };
    if (['FAILED', 'CANCELED', 'EXPIRED'].includes(task.status)) {
      return { why: `Meshy task ${id} ${task.status}: ${task.task_error?.message || 'no reason given'}` };
    }
    last = `it was ${task.status}`;
  }
  return { why: `gave up on Meshy task ${id} after 15 min: ${last}` };
}

/** The signed URL's GLB, fetched with no key. */
async function download(ctx, url) {
  if (typeof url !== 'string' || !/^https:\/\//i.test(url)) return no('Meshy gave no https address for the GLB');
  const res = await ctx.fetchImpl(url, timed());
  if (res.url && !/^https:/i.test(res.url)) return no('the GLB download left https');
  if (!res.ok) return no(`the GLB download answered ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.toString('latin1', 0, 4) !== 'glTF') return no('the downloaded file is not a GLB');
  return { ok: true, bytes, ext: '.glb' };
}

async function meshy(ctx, run) {
  if (ctx.prompt.length > MESHY_PROMPT) return no(`the prompt is ${ctx.prompt.length} characters; Meshy takes ${MESHY_PROMPT}`);
  run.model = String(run.conf.model || 'latest');
  const prompt = fitted(ctx.prompt, ctx.brief, MESHY_PROMPT);
  const body = { prompt, ai_model: run.model, should_texture: true, texture_model: 'meshy-7', enable_pbr: true, should_remesh: true,
    target_polycount: starterSpec(ctx.name, '', { root: ctx.root }).budgets.lod0MaxTris, target_formats: ['glb'] };
  const headers = { 'content-type': 'application/json', Authorization: `Bearer ${run.key}` };
  const res = await ctx.fetchImpl(`${MESHY}/text-to-3d`, timed({ method: 'POST', headers, body: JSON.stringify(body) }));
  if (!res.ok) return refused('Meshy', res);
  run.charged = true;
  const id = String((await res.json())?.id || '');
  if (!/^[\w-]+$/.test(id)) return no('Meshy accepted the request but gave no task id');
  const done = await meshyTask(ctx, run, id, retryMs(res));
  if (done.why) return no(done.why);
  const made = await download(ctx, done.task.output?.model_urls?.glb);
  return made.ok ? { ...made, prompt } : no(`${made.why} (task ${id})`);
}

async function elevenlabs(ctx, run) {
  const music = ctx.kind === 'music';
  const within = (v, lo, hi, or) => Math.max(lo, Math.min(hi, Number(v) > 0 ? Number(v) : or));
  run.model = music ? 'music_v1' : 'eleven_text_to_sound_v2';
  const body = music
    ? { prompt: ctx.sent, music_length_ms: Math.round(within(ctx.seconds, 3, 600, 30) * 1000), model_id: run.model,
      force_instrumental: true }
    : { text: ctx.sent, duration_seconds: within(ctx.seconds, 0.5, 30, 1), loop: /_loop$/i.test(ctx.name), model_id: run.model };
  const url = `${ELEVEN}/${music ? 'music' : 'sound-generation'}?output_format=pcm_24000`;
  const headers = { 'content-type': 'application/json', 'xi-api-key': run.key };
  const res = await ctx.fetchImpl(url, timed({ method: 'POST', headers, body: JSON.stringify(body) }));
  if (!res.ok) return refused('ElevenLabs', res);
  run.charged = true;
  const pcm = Buffer.from(await res.arrayBuffer());
  if (!pcm.length || pcm.length % 2) return no(`ElevenLabs answered ${pcm.length} bytes, which is not 16-bit audio`);
  const data = Float32Array.from({ length: pcm.length / 2 }, (_, i) => pcm.readInt16LE(i * 2) / 32768);
  return { ok: true, bytes: writeWav({ sampleRate: 24000, data: [data] }, { bits: 16 }), ext: '.wav' };
}

async function vertex(ctx, run) {
  const target = targetConfig(ctx.root);
  const cfg = { ...target, model: run.conf.model ? String(run.conf.model) : target.model };
  run.model = cfg.model;
  const fetchImpl = async (url, init) => {
    const res = await ctx.fetchImpl(url, init);
    if (res.ok) run.charged = true;
    return res;
  };
  const made = await TARGET_PROVIDERS.vertex.make({ prompt: ctx.sent, cfg, root: ctx.root, fetchImpl });
  return made.ok ? { ok: true, bytes: made.png, ext: made.ext } : no(made.why);
}

export const PAID = {
  meshy: { kinds: ['mesh'], paid: true, about: 'Meshy text-to-3D (a textured GLB)', make: paid('meshy', meshy) },
  elevenlabs: { kinds: ['sound', 'music'], paid: true, about: 'ElevenLabs sound effects and instrumental music',
    make: paid('elevenlabs', elevenlabs) },
  vertex: { kinds: ['sprite', 'texture'], paid: true, about: 'an image model on the studio\'s Vertex account',
    make: paid('vertex', vertex) },
};
