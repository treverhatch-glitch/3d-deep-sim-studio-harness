/**
 * harness/image-gen-adapter.mjs — NGS-3 (PR-06, INV-3.2): provider-agnostic image generation adapter for preproduction
 * storyboards. Supports `gemini-nano-banana-3` (default model ID), configured fallback providers, and a deterministic
 * offline `mock` provider for tests (zero paid or network calls). Every generated frame carries provider, model,
 * promptHash, seed, outputHash, and approvalStatus.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export const DEFAULT_MODEL = 'gemini-nano-banana-3';
export const DEFAULT_PROVIDER = 'gemini';

/** Compute lowercase hex SHA-256 of a string or Buffer. */
export function sha256(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}

/** Build a valid deterministic 16x16 RGBA PNG from a SHA-256 digest (pure Node, no deps, no network). */
export function deterministicPng(seedHex) {
  const w = 16;
  const h = 16;
  const bytes = Buffer.from(seedHex.slice(0, 16), 'hex');
  const raw = Buffer.alloc(h * (1 + w * 4));
  for (let y = 0; y < h; y += 1) {
    const row = y * (1 + w * 4);
    raw[row] = 0;
    for (let x = 0; x < w; x += 1) {
      const off = row + 1 + x * 4;
      raw[off] = (bytes[0] + x * 9 + y * 5) & 255;
      raw[off + 1] = (bytes[1] + x * 5 + y * 11) & 255;
      raw[off + 2] = (bytes[2] + (x ^ y) * 13) & 255;
      raw[off + 3] = 255;
    }
  }
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    crcTable[n] = c >>> 0;
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    let c = 0xffffffff;
    for (const b of body) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** Built-in deterministic mock provider (used in tests and offline dry runs; makes zero network calls). */
export function mockImageProvider({ model = DEFAULT_MODEL } = {}) {
  return {
    provider: 'mock',
    model,
    async generate({ prompt, seed = 1, outFile }) {
      const promptHash = sha256(String(prompt || ''));
      const digest = sha256(`${model}:${seed}:${promptHash}`);
      const buf = deterministicPng(digest);
      if (outFile) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, buf);
      }
      return { bytes: buf, mimeType: 'image/png' };
    },
  };
}

/**
 * Create a provider-agnostic image generator.
 * `provider`: 'mock' | 'gemini' | custom object `{ provider, model, generate({ prompt, seed, outFile }) }`.
 * Live remote providers require an explicit `transport` function so unattended tests never incur network/API spend.
 */
export function createImageAdapter({
  provider = 'mock', model = DEFAULT_MODEL, fallback = null, transport = null,
} = {}) {
  const impl = (provider && typeof provider === 'object' && typeof provider.generate === 'function')
    ? provider
    : provider === 'mock'
      ? mockImageProvider({ model })
      : {
        provider: String(provider || DEFAULT_PROVIDER),
        model,
        async generate(req) {
          if (typeof transport === 'function') return transport({ ...req, provider, model });
          throw new Error(`image-gen provider "${provider}" (${model}) has no live transport configured`);
        },
      };
  return {
    provider: impl.provider || String(provider),
    model: impl.model || model,
    async generateFrame({ shotId, prompt, seed = 1, outFile }) {
      const promptHash = sha256(String(prompt || ''));
      let used = impl;
      let res;
      try {
        res = await impl.generate({ shotId, prompt, seed, outFile });
      } catch (err) {
        if (!fallback) throw err;
        used = typeof fallback === 'function' ? fallback() : fallback;
        res = await used.generate({ shotId, prompt, seed, outFile });
      }
      const bytes = res?.bytes || (outFile && fs.existsSync(outFile) ? fs.readFileSync(outFile) : Buffer.alloc(0));
      if (outFile && bytes.length && !fs.existsSync(outFile)) {
        fs.mkdirSync(path.dirname(outFile), { recursive: true });
        fs.writeFileSync(outFile, bytes);
      }
      return {
        shotId,
        provider: used.provider || impl.provider,
        model: used.model || impl.model || model,
        promptHash,
        seed: Number(seed),
        outputHash: sha256(bytes),
        approvalStatus: 'pending',
        at: new Date().toISOString(),
      };
    },
  };
}
