/**
 * harness/asset-target-providers.mjs — where `npm run asset -- target` pictures come from: one table, the seam shape of
 * the mesh providers (harness/asset-factory.mjs). make(args) -> { ok, png, ext, model } | { ok: false, why }.
 *   stand-in  a flat silhouette box per view (harness/png.mjs) from the spec's proportions and the style's palette, with
 *             a striped border. Free, never counted, never approved as a target.
 *   vertex    an image model on the studio's Vertex account, one `:predict` request per picture. The request shape:
 *             https://docs.cloud.google.com/vertex-ai/generative-ai/docs/image/set-output-resolution ; the key in the
 *             x-goog-api-key header: https://docs.cloud.google.com/docs/authentication/api-keys-use . Key and project
 *             come from the main checkout's .env as harness/vertex.mjs reads them; errors are scrubbed of both.
 * Each paid picture is one line in .studio/vertex-usage.jsonl, the spend record `npm run budget` reads.
 */
import fs from 'node:fs';
import path from 'node:path';
import { encodePng } from './png.mjs';
import { scrub } from './secrets.mjs';

const SIZE = 256;

/** "#b03a2e" or { hex } -> [r, g, b], or null. */
export function rgbOf(c) {
  const m = String(c?.hex ?? c ?? '').trim().match(/^#?([0-9a-f]{6})$/i);
  return m ? [0, 2, 4].map((k) => parseInt(m[1].slice(k, k + 2), 16)) : null;
}

/** The box a view sees, in metres: [across, up]. */
function sidesFor(spec, view) {
  const d = spec?.dimsMeters || {};
  const w = Number(d.width) || 1; const h = Number(d.height) || 1; const l = Number(d.length) || 1;
  if (view === 'side') return [l, h];
  if (view === 'three-quarter') return [Math.SQRT1_2 * (w + l), h];
  if (view === 'top') return [w, l];
  return [w, h];
}

/** The stand-in picture: a light ground, the silhouette box in the style's first colour, a striped border. */
function standInPng({ spec, view, style }) {
  const colour = (style?.colours || []).map(rgbOf).find(Boolean) || [128, 128, 128];
  const [a, u] = sidesFor(spec, view);
  const scale = (SIZE * 0.8) / Math.max(a, u);
  const bw = Math.max(2, Math.round(a * scale)); const bh = Math.max(2, Math.round(u * scale));
  const x0 = Math.round((SIZE - bw) / 2); const y0 = Math.round((SIZE - bh) / 2);
  const rgba = Buffer.alloc(SIZE * SIZE * 4, 240);
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const i = (y * SIZE + x) * 4;
      const edge = x < 6 || y < 6 || x >= SIZE - 6 || y >= SIZE - 6;
      const inBox = x >= x0 && x < x0 + bw && y >= y0 && y < y0 + bh;
      if (edge && ((x + y) >> 3) % 2 === 0) [rgba[i], rgba[i + 1], rgba[i + 2]] = [250, 200, 0];
      else if (inBox) [rgba[i], rgba[i + 1], rgba[i + 2]] = colour;
      rgba[i + 3] = 255;
    }
  }
  return encodePng({ width: SIZE, height: SIZE, rgba });
}

/** Key, project and anything secrets.mjs knows of taken out of a message. */
function cleanOf(text, secrets) {
  let t = String(text ?? '');
  for (const s of secrets) if (s && s.length >= 4) t = t.split(s).join('<hidden>');
  return scrub(t).text.replace(/\s+/g, ' ').trim().slice(0, 200);
}

/** The service's address: https://<location>-aiplatform.googleapis.com, or the .env's STUDIO_VERTEX_BASE_URL origin. */
async function serviceOf(vals, location) {
  const vx = await import('./vertex.mjs');
  if (String(vals.STUDIO_VERTEX_BASE_URL || '').trim()) {
    const up = vx.vertexUpstream(vals);
    return up.base ? { origin: new URL(up.base).origin } : { why: up.why };
  }
  return { origin: `https://${location}-aiplatform.googleapis.com` };
}

async function vertexPng({ prompt, cfg, root, fetchImpl = globalThis.fetch }) {
  if (!cfg.model) return { ok: false, why: 'name an image model in studio/vault.json target.model', noModel: true };
  const vx = await import('./vertex.mjs');
  const vals = vx.mainEnv(root || vx.studioRoot());
  const key = String(vals[vx.VERTEX_KEY_ENV] || '').trim();
  const project = String(vals[vx.VERTEX_PROJECT_ENV] || '').trim();
  if (!key || !project) {
    return { ok: false, unset: true, why: `${vx.VERTEX_KEY_ENV} and ${vx.VERTEX_PROJECT_ENV} must be set in the studio's .env` };
  }
  const svc = await serviceOf(vals, cfg.location);
  if (!svc.origin) return { ok: false, why: svc.why };
  const loc = encodeURIComponent(cfg.location);
  const url = `${svc.origin}/v1/projects/${encodeURIComponent(project)}/locations/${loc}/publishers/google/models/`
    + `${encodeURIComponent(cfg.model)}:predict`;
  const parameters = { sampleCount: 1, ...(cfg.size ? { sampleImageSize: cfg.size } : {}) };
  const secrets = [key, project];
  let res; let text = '';
  try {
    const headers = { 'content-type': 'application/json; charset=utf-8', 'x-goog-api-key': key };
    res = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify({ instances: [{ prompt }], parameters }) });
    text = await res.text();
  } catch (e) { return { ok: false, why: `the request to Vertex failed: ${cleanOf(e?.message || e, secrets)}` }; }
  if (!res.ok) {
    let msg = text;
    try { msg = JSON.parse(text)?.error?.message || text; } catch { /* the text as it is */ }
    return { ok: false, why: `Vertex answered ${res.status}: ${cleanOf(msg, secrets)}` };
  }
  let p = null;
  try { p = JSON.parse(text)?.predictions?.[0]; } catch { /* below */ }
  if (!p?.bytesBase64Encoded) return { ok: false, why: 'Vertex answered with no picture (predictions[0].bytesBase64Encoded)' };
  const ext = /jpe?g/i.test(p.mimeType || '') ? '.jpg' : '.png';
  return { ok: true, png: Buffer.from(p.bytesBase64Encoded, 'base64'), ext, model: cfg.model };
}

export const TARGET_PROVIDERS = {
  'stand-in': { paid: false, about: 'a flat silhouette box per view (no image model; never the target)',
    make: async (a) => ({ ok: true, png: standInPng(a), ext: '.png', model: null }) },
  vertex: { paid: true, about: 'an image model on the studio\'s Vertex account (studio/vault.json target.model)', make: vertexPng },
};

/** One spend line per paid picture, in the Vertex usage log (the record `npm run budget` reads). */
export async function spendLine(root, { provider, model, asset, by }) {
  const vx = await import('./vertex.mjs');
  let usd = null;
  try {
    const { readPrices, priceFor } = await import('./autonomy.mjs');
    const row = priceFor(readPrices(root), model, 'vertex-image');
    if (Number.isFinite(Number(row?.perImage))) usd = Number(row.perImage);
  } catch { /* no price: the line says null */ }
  const line = { ts: new Date().toISOString(), session: 'asset-target', task: null, tool: 'vertex', provider, model, kind: 'image' };
  Object.assign(line, { images: 1, asset, by, in: 0, out: 0, total: 0, usd });
  const f = vx.usageFile(root);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.appendFileSync(f, `${JSON.stringify(line)}\n`);
}
