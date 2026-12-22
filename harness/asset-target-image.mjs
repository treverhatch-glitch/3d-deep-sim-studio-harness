/**
 * harness/asset-target-image.mjs — the image service's two request shapes, and pictures the harness can read.
 * `predict` (Imagen) or `generateContent` (a Gemini image model), by target.api; unset: generateContent for a "gemini*"
 * model. Location "global" gives the host with no region prefix. A JPEG or WebP answer is converted to PNG (ffmpeg, else
 * the Blender of studio/asset-review.json), else kept with `needsPng`. Google's documentation, read 10 December 2026:
 *   https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/image-generation  (generateContent, global)
 *   https://docs.cloud.google.com/vertex-ai/generative-ai/docs/image/generate-images  (predict, outputOptions.mimeType)
 * The page sends responseModalities ["TEXT", "IMAGE"]; the studio's proven run sent ["IMAGE"] and got a picture: it stays.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { decodePng } from './png.mjs';
import { readJson, withFileLock, writeJson } from './fsafe.mjs';
import { vaultConfig } from './vault.mjs';
import { sha256File } from './helpers.mjs';

export const apiOf = (cfg) => (cfg.api === 'predict' || cfg.api === 'generateContent' ? cfg.api
  : /^gemini/i.test(String(cfg.model || '')) ? 'generateContent' : 'predict');

export const originFor = (location) => (location === 'global' ? 'https://aiplatform.googleapis.com'
  : `https://${location}-aiplatform.googleapis.com`);

/** { url, body } for one picture (origin from serviceOf, project from the .env). */
export function requestFor({ cfg, origin, project, prompt, png = true }) {
  const api = apiOf(cfg);
  const url = `${origin}/v1/projects/${encodeURIComponent(project)}/locations/${encodeURIComponent(cfg.location)}`
    + `/publishers/google/models/${encodeURIComponent(cfg.model)}:${api}`;
  if (api === 'predict') {
    const out = png ? { outputOptions: { mimeType: 'image/png' } } : {};
    const parameters = { sampleCount: 1, ...out, ...(cfg.size ? { sampleImageSize: cfg.size } : {}) };
    return { api, url, body: { instances: [{ prompt }], parameters } };
  }
  const opt = png ? { imageOutputOptions: { mimeType: 'image/png' } } : {};
  const imageConfig = { ...opt, ...(cfg.size ? { imageSize: cfg.size } : {}) };
  const withConfig = Object.keys(imageConfig).length ? { imageConfig } : {}; // none: exactly the request a studio's patch proved
  const generationConfig = { responseModalities: ['IMAGE'], candidateCount: 1, ...withConfig };
  return { api, url, body: { contents: [{ role: 'user', parts: [{ text: prompt }] }], generationConfig } };
}

/** { data (base64), mimeType } from an answer, or null. */
export function answerOf(json, api) {
  if (api === 'predict') {
    const p = json?.predictions?.[0];
    return p?.bytesBase64Encoded ? { data: p.bytesBase64Encoded, mimeType: p.mimeType || '' } : null;
  }
  const part = (json?.candidates?.[0]?.content?.parts || []).find((x) => x?.inlineData?.data);
  return part ? { data: part.inlineData.data, mimeType: part.inlineData.mimeType || '' } : null;
}

/** The one sentence a 404 gets: which api and location were used, and what may fix it. */
export function notFoundHint(api, location) {
  const other = api === 'predict' ? 'generateContent' : 'predict';
  const fix = location === 'global' ? `a region such as "us-central1" in target.location` : '"global" in target.location';
  return `It used api "${api}" at location "${location}"; the other api ("${other}") or ${fix} may be the fix (studio/vault.json target).`;
}

/** The picture's real kind from its first bytes. */
function kindOf(b) {
  if (b.length > 8 && b.subarray(1, 4).toString('latin1') === 'PNG') return { ext: '.png', png: true };
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8) return { ext: '.jpg', png: false };
  if (b.length > 12 && b.toString('latin1', 8, 12) === 'WEBP') return { ext: '.webp', png: false };
  return { ext: '.png', png: true };
}

const stateFile = (root) => path.join(vaultConfig(root).folder, 'target-state.json');

/** Whether to send the PNG option for a model: target.png "ask" always, "never" never, unset: until a 400 refused it. */
export function asksPng(cfg, root) {
  if (cfg.png === 'never') return false;
  if (cfg.png === 'ask') return true;
  return readJson(stateFile(root))?.models?.[cfg.model]?.png !== false;
}

/** Remember (in the vault, beside the ledgers) that a model's service refused the PNG option. */
export function rememberNoPng(cfg, root) {
  const f = stateFile(root);
  withFileLock('target-state', () => {
    const st = readJson(f) || {};
    st.models = { ...(st.models || {}), [cfg.model]: { png: false, at: new Date().toISOString() } };
    fs.mkdirSync(path.dirname(f), { recursive: true });
    writeJson(f, st);
  }, { dir: path.join(root, '.studio', 'locks') });
}

const WIN_EXTS = ['.exe', '.cmd', '.bat'];
/** On Windows, the file a bare converter name runs: PATH is searched for .exe, .cmd, .bat (a scoop or choco shim is a .cmd). */
function winProgram(cmd, env = process.env) {
  if (path.extname(cmd) || /[\\/]/.test(cmd)) return cmd;
  for (const d of String(env.PATH || env.Path || '').split(path.delimiter).filter(Boolean)) {
    for (const e of WIN_EXTS) if (fs.existsSync(path.join(d, cmd + e))) return path.join(d, cmd + e);
  }
  return cmd;
}

/**
 * Run a converter without a shell, except a .cmd/.bat on Windows: that goes through ComSpec /d /s /c with every part
 * double-quoted ("" inside); a part with a % or a line break is refused (cmd would expand or split it).
 */
function runConverter(cmd, args, opts) {
  const base = { shell: false, stdio: 'ignore', timeout: 120000, ...opts };
  const prog = process.platform === 'win32' ? winProgram(cmd) : cmd;
  const batch = process.platform === 'win32' && /\.(cmd|bat)$/i.test(prog);
  if (!batch) return spawnSync(prog, args, { ...base, windowsHide: true });
  const parts = [prog, ...args];
  if (parts.some((x) => /[%\r\n]/.test(x))) return { status: null, error: new Error('converter argument not safe for cmd.exe') };
  const line = `"${parts.map((x) => `"${x.replace(/"/g, '""')}"`).join(' ')}"`;
  return spawnSync(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', line],
    { ...base, windowsHide: true, windowsVerbatimArguments: true });
}

const readable = (f) => {
  try { decodePng(fs.readFileSync(f)); return true; } catch { return false; }
};

/** Blender's three lines: load the image, save it as PNG. */
function viaBlender(from, to, root) {
  const py = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'png-')), 'to-png.py');
  fs.writeFileSync(py, ['import bpy, sys', 'a = sys.argv[sys.argv.index("--") + 1:]',
    'i = bpy.data.images.load(a[0]); i.file_format = "PNG"; i.filepath_raw = a[1]; i.save()'].join('\n'));
  const cmd = String(readJson(path.join(root, 'studio', 'asset-review.json'))?.blender || 'blender').trim();
  const r = runConverter(cmd, ['-b', '--factory-startup', '-P', py, '--', from, to]);
  fs.rmSync(path.dirname(py), { recursive: true, force: true });
  return r.status === 0;
}

/** PNG at `to` from the picture at `from`, with the first converter that works: 'ffmpeg' | 'blender' | null. */
export function convertToPng(from, to, root) {
  const f = runConverter('ffmpeg', ['-y', '-loglevel', 'error', '-i', from, to]);
  if (f.status === 0 && readable(to)) return 'ffmpeg';
  if (viaBlender(from, to, root) && readable(to)) return 'blender';
  fs.rmSync(to, { force: true });
  return null;
}

export const needsPngSentence = (name) => 'the picture is a JPEG and no converter was found (ffmpeg or Blender): '
  + `install one, then \`npm run asset -- target ${name} --refile\``;

/**
 * Write one picture into `dir` as <stem>.<ext>; a JPEG or WebP is converted. Returns the ledger's file facts:
 * { file, original?, sha256 (of the original), pngSha256?, needsPng? } (file names relative to `dir`).
 */
export function settlePicture({ dir, stem, bytes, root }) {
  const kind = kindOf(bytes);
  const orig = path.join(dir, `${stem}${kind.ext}`);
  fs.writeFileSync(orig, bytes);
  if (kind.png) return { file: path.basename(orig), sha256: sha256File(orig) };
  const png = path.join(dir, `${stem}.png`);
  const how = convertToPng(orig, png, root);
  const facts = { file: path.basename(orig), sha256: sha256File(orig) };
  if (!how) return { ...facts, needsPng: true };
  return { ...facts, file: path.basename(png), original: path.basename(orig), pngSha256: sha256File(png), convertedBy: how };
}
