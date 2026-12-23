/**
 * harness/generators-paid.mjs — the paid providers of harness/generators.mjs: meshy (mesh), elevenlabs (sound, music)
 * and vertex (sprite, texture). Each runs only when named and set up in studio/vault.json "generators":
 *   "<id>": { "key": "<name of the line in the studio's .env>", "terms": "<the plan's terms>", "usdPerCall", "maxPerDay" }
 * Models (MODELS is the default): meshy "model", "textureModel" ("texture": false for a bare mesh), elevenlabs
 * "musicModel", "soundModel", vertex "model". vertex reads its own .env lines, so it takes no "key". Before a new
 * request: maxPerDay (today, UTC) and the spend budgets. The moment the service accepts a request it is one line in
 * .studio/vertex-usage.jsonl, whatever becomes of it.
 */
import fs from 'node:fs';
import path from 'node:path';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { scrub } from './secrets.mjs';
import { mainEnv, readUsage, usageFile, VERTEX_KEY_ENV } from './vertex.mjs';
import { writeWav } from './audio-wav.mjs';
import { meshy, no, refused, retexturePlan, textTo3dPlan, timed } from './generators-meshy.mjs';
import { TARGET_PROVIDERS } from './asset-target-providers.mjs';
import { targetConfig } from './asset-target.mjs';
import { cutFor, spendPass } from './spend-budget.mjs';

const MAX_PER_DAY = 24;
const ELEVEN = 'https://api.elevenlabs.io/v1';

export const MODELS = Object.freeze({
  meshy: Object.freeze({ ai: 'latest', texture: 'meshy-7' }),
  elevenlabs: Object.freeze({ music: 'music_v2_5', sound: 'eleven_text_to_sound_v3' }),
});
const SETTING = Object.freeze({ meshy: { ai: 'model', texture: 'textureModel' },
  elevenlabs: { music: 'musicModel', sound: 'soundModel' } });
/** Ids their service has given an end date. */
const RETIRED = Object.freeze({ 'meshy-6': '28 January 2027', music_v1: '31 January 2027',
  eleven_text_to_sound_v2: '1 March 2027' });

/** The models to send: studio/vault.json over MODELS, or why one of them is refused. */
function modelsOf(id, conf) {
  const models = {};
  for (const [use, field] of Object.entries(SETTING[id])) {
    const model = String(conf[field] || MODELS[id][use]);
    if (Object.hasOwn(RETIRED, model)) {
      return { why: `${model} is retired on ${RETIRED[model]}: set "${field}" in studio/vault.json generators.${id} `
        + `to ${MODELS[id][use]}, or remove it` };
    }
    models[use] = model;
  }
  return { models };
}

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
  if (needsKey && !(Number.isFinite(conf.usdPerCall) && conf.usdPerCall >= 0)) {
    return { why: `set "usdPerCall" (what one request costs on your plan, in dollars: the spend budgets count it) in ${where}` };
  }
  if (!String(by || '').trim()) return { why: `say who is spending: by (${id} is paid)` };
  const key = needsKey ? String(mainEnv(root)[name] || '').trim() : '';
  if (needsKey && !key) return { why: `set ${name}=<your ${id} key> in the studio's .env (${where} names that line)` };
  return { conf, key };
}

const countFile = (root) => path.join(root, '.studio', 'generators-today.json');
const counted = (root, fn) => withFileLock('generators-today', fn, { dir: path.join(root, '.studio', 'locks') });

/**
 * Takes a place in the day's count for one request: '' or why there is none (the count, or a spend budget). Requests that are
 * on their way are in the count, so several at once cannot pass it together.
 */
function takePlace(root, id, conf, at) {
  const cap = Number.isInteger(conf.maxPerDay) && conf.maxPerDay >= 0 ? conf.maxPerDay : MAX_PER_DAY;
  const day = new Date(at).toISOString().slice(0, 10);
  const names = id === 'vertex' ? ['vertex', VERTEX_KEY_ENV] : [id, conf.key];
  try { spendPass({ names }); } catch { /* it measures the budgets; what is cut is asked next */ }
  const cut = cutFor(names);
  if (cut) return cut;
  return counted(root, () => {
    const spent = readUsage({ root }).filter((u) => u.provider === id && String(u.ts || '').slice(0, 10) === day).length;
    const kept = readJson(countFile(root), {}) || {};
    const today = Math.max(spent, kept.day === day ? kept.counts?.[id] || 0 : 0);
    if (today < cap) {
      writeJson(countFile(root), { day, counts: { ...(kept.day === day ? kept.counts : {}), [id]: today + 1 } });
      return '';
    }
    return `${id}: ${today} paid request(s) today and maxPerDay is ${cap} (studio/vault.json generators.${id}.maxPerDay; days are UTC)`;
  });
}

/** Gives the place back: the service did not accept the request. */
function givePlace(root, id, at) {
  const day = new Date(at).toISOString().slice(0, 10);
  counted(root, () => {
    const kept = readJson(countFile(root), {}) || {};
    if (kept.day === day && kept.counts?.[id] > 0) writeJson(countFile(root),
      { day, counts: { ...kept.counts, [id]: kept.counts[id] - 1 } });
  });
}

async function spend(ctx, id, { model, conf }, at) {
  let usd = id === 'vertex' ? null : conf.usdPerCall;
  if (id === 'vertex') {
    try {
      const { readPrices, priceFor } = await import('./autonomy.mjs');
      const row = priceFor(readPrices(ctx.root), model, 'vertex-image');
      if (Number.isFinite(Number(row?.perImage))) usd = Number(row.perImage);
    } catch { /* no price: the line says null */ }
  }
  const images = ['sprite', 'texture'].includes(ctx.kind) ? 1 : 0;
  const line = { ts: new Date(at).toISOString(), session: 'generators', task: null, tool: id, provider: id,
    ...(conf.key ? { key: conf.key } : {}), model, kind: ctx.kind,
    images, asset: ctx.name, by: ctx.by, in: 0, out: 0, total: 0, usd };
  const file = usageFile(ctx.root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
}

/**
 * The make() of a paid provider: set up, planned, inside the limits, then the call, which awaits run.charge() once it was
 * accepted. A plan with a record is a request already paid for, so no limit is asked about it.
 */
function paid(id, call, planOf = () => ({})) {
  return async (ctx) => {
    const set = configOf(ctx.root, id, ctx.by);
    if (set.why) return no(set.why);
    const picked = SETTING[id] ? modelsOf(id, set.conf) : {};
    const plan = picked.why ? picked : planOf(ctx, { ...set, ...picked });
    if (plan.why) return no(plan.why);
    const start = typeof ctx.now === 'function' ? ctx.now() : ctx.now ?? Date.now();
    const over = plan.record ? '' : takePlace(ctx.root, id, set.conf, start);
    if (over) return no(over);
    const run = { ...set, charged: Boolean(plan.record?.charged), model: plan.model || null };
    run.charge = async () => { if (!run.charged) { run.charged = true; await spend(ctx, id, run, start); } };
    try {
      const made = await call(ctx, run, plan);
      return made.ok ? { model: run.model, terms: String(set.conf.terms).trim(), ...made } : no(clean(made.why, set.key));
    } catch (err) {
      return no(clean(`the request to ${id} failed: ${err?.message || err}`, set.key));
    } finally {
      if (!run.charged && !plan.record) givePlace(ctx.root, id, start);
    }
  };
}

function elevenPlan(ctx, { models }) {
  const music = ctx.kind === 'music';
  const within = (v, lo, hi, or) => Math.max(lo, Math.min(hi, Number(v) > 0 ? Number(v) : or));
  const model = music ? models.music : models.sound;
  const body = music
    ? { prompt: ctx.sent, music_length_ms: Math.round(within(ctx.seconds, 3, 600, 30) * 1000), model_id: model,
      force_instrumental: true }
    : { text: ctx.sent, duration_seconds: within(ctx.seconds, 0.5, 30, 1), loop: /_loop$/i.test(ctx.name), model_id: model };
  return { endpoint: music ? 'music' : 'sound-generation', body, model };
}

async function elevenlabs(ctx, run, plan) {
  const url = `${ELEVEN}/${plan.endpoint}?output_format=pcm_24000`;
  const headers = { 'content-type': 'application/json', 'xi-api-key': run.key };
  const res = await ctx.fetchImpl(url, timed({ method: 'POST', headers, body: JSON.stringify(plan.body) }));
  if (!res.ok) return refused('ElevenLabs', res);
  await run.charge();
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
    if (res.ok) await run.charge();
    return res;
  };
  const made = await TARGET_PROVIDERS.vertex.make({ prompt: ctx.sent, cfg, root: ctx.root, fetchImpl });
  return made.ok ? { ok: true, bytes: made.png, ext: made.ext } : no(made.why);
}

export const PAID = {
  meshy: { kinds: ['mesh'], paid: true, about: 'Meshy text-to-3D (a textured GLB)', make: paid('meshy', meshy, textTo3dPlan) },
  elevenlabs: { kinds: ['sound', 'music'], paid: true, about: 'ElevenLabs sound effects and instrumental music',
    make: paid('elevenlabs', elevenlabs, elevenPlan) },
  vertex: { kinds: ['sprite', 'texture'], paid: true, about: 'an image model on the studio\'s Vertex account',
    make: paid('vertex', vertex) },
};

const retexture = paid('meshy', meshy, retexturePlan);

/** New textures for an earlier Meshy task (its taskId is in that result): the GLB, on the same limits and spend record. */
export async function retextureMeshy({ root, name, prompt, sourceTaskId, by, fetchImpl = globalThis.fetch, now, sleep } = {}) {
  if (!root || !String(prompt || '').trim()) return no('say which studio (root) and what the textures should be (prompt)');
  return retexture({ root, kind: 'mesh', name, prompt, sourceTaskId, by, fetchImpl, now, sleep });
}
