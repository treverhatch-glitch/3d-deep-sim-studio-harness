/**
 * harness/image-gen-adapter.mjs: storyboard frames over the studio's one image path. A real provider is an entry of
 * harness/asset-target-providers.mjs (the model, key, daily cap and spend line are asset-target's own); "mock" makes a
 * small picture from the prompt's hash, offline. Each frame carries provider, model, promptHash, seed and outputHash.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readPaid, spendStop } from './money.mjs';
import { paidToday, targetConfig } from './asset-target.mjs';
import { TARGET_PROVIDERS, spendLine } from './asset-target-providers.mjs';
import { settlePicture } from './asset-target-image.mjs';
import { encodePng } from './png.mjs';
import { stageRefusal } from './direction.mjs';

const ASSET = 'storyboard';
/** The lowercase hex SHA-256 of a string or Buffer. */
export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

/** The mock provider's 16x16 picture: the same prompt and seed always give the same bytes. */
function mockPng({ prompt, seed }) {
  const c = Buffer.from(sha256(`${seed}:${sha256(prompt)}`).slice(0, 6), 'hex');
  const rgba = Buffer.alloc(16 * 16 * 4, 255);
  for (let i = 0; i < 256; i += 1) for (let k = 0; k < 3; k += 1) rgba[i * 4 + k] = (c[k] + (i % 16) * (5 + k * 4) + (i >> 4) * 7) & 255;
  return encodePng({ width: 16, height: 16, rgba });
}

/** Paid storyboard frames made today (UTC), from their spend lines (a round made again overwrites its manifest). */
function paidFramesToday(root, now) {
  const since = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T00:00:00Z`);
  return readPaid({ root, since }).filter((l) => l.kind === 'image' && l.asset === ASSET).length;
}

/** Why a paid picture may not be made now (the day's cap, the spend budget), or ''. */
function paidRefusal(root, cfg, now) {
  const n = paidToday(root, now) + paidFramesToday(root, now);
  if (n + 1 > cfg.maxPerDay) {
    return `${n} paid pictures today: one more would pass maxPerDay ${cfg.maxPerDay} (studio/vault.json target.maxPerDay)`;
  }
  return stageRefusal('image', root) || spendStop(['vertex', 'VERTEX_API_KEY'], { now });
}

/** A frame maker for one provider: { provider, generateFrame }; generateFrame gives { ok: true, ...facts } | { ok: false, why }. */
export function createImageAdapter({
  provider = 'mock', root = process.cwd(), by = '', fetchImpl = globalThis.fetch, now = Date.now,
} = {}) {
  const paid = Object.keys(TARGET_PROVIDERS).filter((k) => TARGET_PROVIDERS[k].paid);
  const make = async ({ prompt, seed }) => {
    if (provider === 'mock') return { ok: true, png: mockPng({ prompt, seed }), model: 'mock-hash' };
    if (!paid.includes(provider)) return { ok: false, why: `no image provider "${provider}": use mock, ${paid.join(', ')}` };
    if (!by) return { ok: false, why: 'a paid picture needs --by <who>' };
    const cfg = targetConfig(root);
    const no = paidRefusal(root, cfg, now());
    if (no) return { ok: false, why: no };
    const r = await TARGET_PROVIDERS[provider].make({ prompt, cfg, root, fetchImpl });
    if (r.ok) await spendLine(root, { provider, model: r.model, asset: ASSET, by });
    return r;
  };
  return {
    provider,
    async generateFrame({ shotId, prompt, seed = 1, outFile }) {
      const r = await make({ prompt: String(prompt || ''), seed: Number(seed) });
      if (!r.ok) return { ok: false, why: r.why };
      fs.mkdirSync(path.dirname(outFile), { recursive: true });
      const f = settlePicture({ dir: path.dirname(outFile), stem: path.basename(outFile, '.png'), bytes: r.png, root });
      if (f.needsPng) return { ok: false, why: 'the picture is not a PNG and no converter was found (ffmpeg or Blender)' };
      return { ok: true, shotId, provider, model: r.model, promptHash: sha256(String(prompt || '')), seed: Number(seed),
        outputHash: sha256(fs.readFileSync(outFile)), approvalStatus: 'pending', at: new Date(now()).toISOString() };
    },
  };
}
