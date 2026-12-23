#!/usr/bin/env node
/**
 * harness/asset-target.mjs — the visual target: reference pictures for an asset, approved once.
 *   npm run asset -- target <name> [--views front,side,three-quarter] [--provider stand-in|vertex] [--note "..."] --by <who>
 *   npm run asset -- target <name> --refile [--round <n>] --by <who>   (file a paid round again, no request)
 * The prompt is built by code from the spec (studio/art/specs/<name>.asset-spec.json: category, metre sizes, sockets)
 * and the game's approved style (the newest approved `style` design, and studio/art/style.json: palette, materials,
 * words to avoid); --note adds one sentence. The pictures go to the vault's refs/<name>/target/ (outside the repo),
 * with prompt.txt beside them and the ledger refs/<name>/target.json. A paid set is filed as a `concept` design
 * (harness/art.mjs propose) for the Director or the owner; whether a picture is approved is read from that design each
 * time the ledger is read, so it cannot drift. A stand-in picture is never filed and never the target.
 * Settings: studio/vault.json "target" (docs/ART-DEPARTMENT.md, "The visual target").
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagValueOf, positionalOf, relPosix, sha256File } from './helpers.mjs';
import { readDesigns } from './art.mjs';
import { TARGET_PROVIDERS, spendLine } from './asset-target-providers.mjs';
import { needsPngSentence, settlePicture } from './asset-target-image.mjs';
import { briefFor, briefLines, dnaHash, readStyleDna } from './style-dna.mjs';

export const TARGET_DEFAULTS = { provider: null, model: null, location: 'us-central1', views: ['front', 'side', 'three-quarter'],
  size: null, maxPerDay: 24, paletteMax: 60, aspectTolerancePct: 25, judge: { models: [], tool: 'vertex' } };
const VIEW_WORDS = { front: 'seen straight from the front', side: 'seen straight from the side',
  'three-quarter': 'seen from a three-quarter angle', top: 'seen from straight above' };
const SHEETS = 'studio/art/targets';
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
const num = (v, d) => (Number(v) > 0 ? Number(v) : d);

/** The folder outside the repo that keeps the pictures: studio/vault.json "folder", ~ expanded. */
export function artFolder(root = REPO_ROOT) {
  const own = readJson(path.join(root, 'studio', 'vault.json'))?.folder || '~/hatchcraft-vault';
  return path.resolve(root, String(own).replace(/^~(?=$|[\\/])/, os.homedir()));
}

/** studio/vault.json "target" over the defaults. */
export function targetConfig(root = REPO_ROOT) {
  const t = readJson(path.join(root, 'studio', 'vault.json'))?.target || {};
  const views = Array.isArray(t.views) && t.views.length ? t.views.map(String) : TARGET_DEFAULTS.views;
  const judge = { ...TARGET_DEFAULTS.judge, ...(t.judge && typeof t.judge === 'object' ? t.judge : {}) };
  judge.models = Array.isArray(judge.models) ? judge.models.filter(Boolean).map(String) : [];
  return { provider: t.provider ? String(t.provider) : null, model: t.model ? String(t.model) : null,
    location: String(t.location || TARGET_DEFAULTS.location),
    api: /^(predict|generateContent)$/.test(t.api) ? t.api : null,
    png: /^(ask|never)$/.test(t.png) ? t.png : null,
    views, size: t.size ? String(t.size) : null,
    maxPerDay: num(t.maxPerDay, TARGET_DEFAULTS.maxPerDay), paletteMax: num(t.paletteMax, TARGET_DEFAULTS.paletteMax),
    aspectTolerancePct: num(t.aspectTolerancePct, TARGET_DEFAULTS.aspectTolerancePct), judge };
}

/** The vault's refs/<id>/ folder (hand-kept pictures; the target in target/ under it). */
export const refsDirOf = (root, id) => path.join(artFolder(root), 'refs', String(id).replace(/[^\w.-]/g, '-'));
const ledgerFile = (root, id) => path.join(refsDirOf(root, id), 'target.json');

/** approved true | false | null for one picture, from its design (a stand-in: always false). */
function approvalOf(p, designs) {
  if (p.provider === 'stand-in' || !p.design) return false;
  const d = designs.find((x) => x.id === p.design);
  if (!d) return null;
  return d.status === 'approved' ? true : d.status === 'proposed' ? null : false;
}

/** The ledger with each picture's approval read from its design now (written back when it changed). */
export function readTarget(root, id) {
  const f = ledgerFile(root, id);
  const led = readJson(f) || { name: id, pictures: [] };
  let designs = [];
  try { designs = readDesigns(); } catch { /* none yet */ }
  let changed = false;
  for (const p of led.pictures) {
    const a = approvalOf(p, designs);
    if (p.approved !== a) { p.approved = a; changed = true; }
  }
  if (changed && fs.existsSync(f)) writeJson(f, led);
  return led;
}

/** The approved target pictures (paid, design approved, file unchanged), absolute paths. */
export function approvedTargets(root, id) {
  const dir = refsDirOf(root, id);
  return readTarget(root, id).pictures.filter((p) => p.approved === true && p.provider !== 'stand-in')
    .map((p) => ({ ...p, abs: path.join(dir, p.file) }))
    .filter((p) => fs.existsSync(p.abs) && sha256File(p.abs) === (p.pngSha256 || p.sha256)).map((p) => p.abs);
}

/** The game's approved style: the newest approved style design and studio/art/style.json. */
export function styleOf(root = REPO_ROOT) {
  let design = null;
  try { design = readDesigns().filter((d) => d.kind === 'style' && d.status === 'approved').pop() || null; } catch { /* none */ }
  const s = readJson(path.join(root, 'studio', 'art', 'style.json')) || {};
  const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const palette = list(s.palette);
  const words = (x) => (typeof x === 'object' && x ? [x.name, x.hex].filter(Boolean).join(' ') : String(x));
  return { design: design ? { id: design.id, title: design.title } : null, palette: palette.map(words),
    colours: palette.map((x) => (typeof x === 'object' && x ? x.hex : x)), materials: list(s.materials).map(String),
    avoid: list(s.avoid).map(String) };
}

/** The prompt for one view, from the spec and the style (a style DNA's brief takes the place of style.json's palette,
 *  materials and words to avoid); the note adds one sentence. */
export function buildPrompt(name, spec, style, view, note = '', brief = null) {
  const d = spec.dimsMeters || {};
  const m = (v) => (Number(v) > 0 ? `${Number(v)} m` : 'open');
  const L = [`A reference picture for a 3D game asset named "${name}", a ${spec.category || 'prop'}.`,
    `Real size: ${m(d.width)} wide, ${m(d.height)} tall, ${m(d.length)} long. Keep these proportions.`,
    `View: the whole object ${VIEW_WORDS[view] || view}, centred, on a plain light background, even light, no text, no people.`];
  const sockets = Object.entries(spec.sockets || {}).map(([n, p]) => `${n} at x ${p?.[0] ?? 0} m, y ${p?.[1] ?? 0} m, z ${p?.[2] ?? 0} m`);
  if (sockets.length) L.push(`It has these named points (bottom centre is 0,0,0; +Y up; +Z forward): ${sockets.join('; ')}.`);
  if (style.design) L.push(`It follows the game's approved style sheet "${style.design.title}".`);
  if (brief) L.push(...briefLines(brief, style.avoid));
  else {
    if (style.palette.length) L.push(`Palette: ${style.palette.join(', ')}.`);
    if (style.materials.length) L.push(`Materials: ${style.materials.join(', ')}.`);
    if (style.avoid.length) L.push(`Avoid: ${style.avoid.join(', ')}.`);
  }
  const one = String(note || '').replace(/\s+/g, ' ').trim().split(/(?<=[.!?])\s/)[0];
  if (one) L.push(`Note: ${one.slice(0, 240)}`);
  return L.join('\n');
}

/** Paid pictures in every target ledger with today's date (UTC). */
export function paidToday(root, now = Date.now()) {
  const day = new Date(now).toISOString().slice(0, 10);
  const base = path.join(artFolder(root), 'refs');
  let n = 0;
  let names = [];
  try { names = fs.readdirSync(base); } catch { return 0; }
  for (const a of names) {
    for (const p of readJson(path.join(base, a, 'target.json'))?.pictures || []) {
      if (p.provider !== 'stand-in' && String(p.at || '').slice(0, 10) === day) n += 1;
    }
  }
  return n;
}

/** The provider to use: { id, note } (vertex with no model named falls back to the stand-in, saying so). */
function pickProvider(o, cfg) {
  const id = o.provider || cfg.provider || (cfg.model ? 'vertex' : 'stand-in');
  if (!TARGET_PROVIDERS[id]) return { refuse: `Unknown provider "${id}". The providers are: ${Object.keys(TARGET_PROVIDERS).join(', ')}.` };
  if (id === 'vertex' && !cfg.model) return { id: 'stand-in', note: 'No image model: name one in studio/vault.json target.model.' };
  if (id === 'stand-in') return { id, note: 'No image model: the stand-in ran (name one in studio/vault.json target.model).' };
  return { id };
}

/** Checks before any picture: { refuse, code } | { spec, views, provider, note }. */
async function prepare(root, o, cfg, now) {
  const name = String(o.name || '').trim();
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(name)) return { refuse: 'Name the asset: npm run asset -- target <name> --by <who>.', code: 2 };
  if (!o.by) return { refuse: 'Say who asks for it: --by <who>.', code: 2 };
  const { specPath } = await import('./asset-factory.mjs');
  const spec = readJson(specPath(root, name));
  const first = `npm run asset -- spec ${name} --size WxHxL first`;
  if (!spec) return { refuse: `${name} has no spec: ${first} (the target is built from it).`, code: 2 };
  const views = (o.views?.length ? o.views : cfg.views).filter(Boolean);
  const pick = pickProvider(o, cfg);
  if (pick.refuse) return { refuse: pick.refuse, code: 2 };
  if (TARGET_PROVIDERS[pick.id].paid) {
    const made = paidToday(root, now);
    if (made + views.length > cfg.maxPerDay) {
      const left = Math.max(0, Math.round((Date.parse(`${new Date(now).toISOString().slice(0, 10)}T24:00:00Z`) - now) / 60000));
      const why = `${made} paid target pictures today and ${views.length} more would pass maxPerDay ${cfg.maxPerDay}`;
      const ends = `The day ends at 00:00 UTC, in ${Math.floor(left / 60)} h ${left % 60} min.`;
      return { refuse: `${why} (studio/vault.json target.maxPerDay). ${ends}`, code: 1 };
    }
    const { cutFor } = await import('./spend-budget.mjs');
    const cut = cutFor(['vertex', 'VERTEX_API_KEY']);
    if (cut) return { refuse: cut, code: 1 };
  }
  return { name, spec, views, provider: pick.id, note: pick.note };
}

/** Make the pictures: { ok, code, lines, pictures, design }. deps: { now, fetchImpl }. */
export async function makeTarget(o, { root = REPO_ROOT, now = Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const cfg = targetConfig(root);
  const c = await prepare(root, o, cfg, now);
  if (c.refuse) return { ok: false, code: c.code, lines: [`[asset-target] ${c.refuse}`], pictures: [] };
  const { name, spec, views } = c;
  let provider = c.provider;
  const lines = c.note ? [`[asset-target] ${c.note}`] : [];
  const style = styleOf(root);
  const look = readStyleDna(root);
  if (!look.ok) return { ok: false, code: 2, lines: look.problems.map((p) => `[asset-target] ${p}`), pictures: [] };
  const brief = look.dna ? briefFor(look.dna, 'mesh') : null;
  const given = brief ? { negative: brief.negative, palette: brief.palette,
    references: brief.references.map((f) => path.resolve(root, f)) } : {};
  const dir = path.join(refsDirOf(root, name), 'target');
  const led = readTarget(root, name);
  const round = 1 + Math.max(0, ...led.pictures.map((p) => Number(p.round) || 0));
  const made = [];
  const prompts = [];
  for (const view of views) {
    const prompt = buildPrompt(name, spec, style, view, o.note, brief);
    let r = await TARGET_PROVIDERS[provider].make({ prompt, view, spec, style, cfg, root, fetchImpl, ...given });
    if (!r.ok && (r.noModel || r.unset) && !made.length) {
      lines.push(`[asset-target] ${r.why}: the stand-in runs instead.`);
      provider = 'stand-in';
      r = await TARGET_PROVIDERS[provider].make({ prompt, view, spec, style, cfg, ...given });
    }
    if (!r.ok) {
      lines.push(`[asset-target] FAIL ${view}: ${r.why}`, '[asset-target] Nothing was written to the ledger for this round.');
      return { ok: false, code: 1, lines, pictures: [] };
    }
    made.push({ view, prompt, ...r });
    prompts.push(`## ${view}\n${prompt}\n`);
  }
  if (made.some((m) => m.pngRefused)) lines.push('[asset-target] the service refused the PNG option; asked again without it');
  fs.mkdirSync(dir, { recursive: true });
  const tag = provider === 'stand-in' ? '.stand-in' : '';
  const text = prompts.join('\n');
  fs.writeFileSync(path.join(dir, 'prompt.txt'), text);
  fs.writeFileSync(path.join(dir, `prompt-r${round}.txt`), text);
  const at = new Date(now).toISOString();
  const pictures = made.map((m) => {
    const f = settlePicture({ dir, stem: `${m.view}-r${round}${tag}`, bytes: m.png, root });
    const row = { ...f, file: `target/${f.file}`, ...(f.original ? { original: `target/${f.original}` } : {}),
      view: m.view, provider, model: m.model, ...(m.pngAsked === undefined ? {} : { pngAsked: m.pngAsked }) };
    return { ...row, promptSha256: sha(m.prompt), prompt: `target/prompt-r${round}.txt`, at, by: o.by, round,
      approved: provider === 'stand-in' ? false : null, design: null, ...(look.dna ? { dnaHash: dnaHash(look.dna) } : {}) };
  });
  if (TARGET_PROVIDERS[provider].paid) {
    for (const p of pictures) await spendLine(root, { provider, model: p.model, asset: name, by: o.by });
  }
  const filed = pictures.some((p) => p.needsPng)
    ? { design: null, lines: [`[asset-target] ${needsPngSentence(name)}; the round is paid and kept in the vault.`] }
    : await fileConcept(root, { name, provider, pictures, dir, round, tag, by: o.by, model: made[0]?.model });
  for (const p of pictures) p.design = filed.design;
  led.pictures.push(...pictures);
  writeJson(ledgerFile(root, name), led);
  const by = `${provider}${made[0]?.model ? ` (${made[0].model})` : ''}`;
  lines.push(`[asset-target] ${name}: ${pictures.length} picture(s) by ${by} in the vault's `
    + `refs/${name}/target/ (round ${round}; prompt in prompt.txt).`, ...filed.lines);
  return { ok: true, code: 0, lines, pictures, design: filed.design };
}

/** The contact sheet, and (paid only) the concept design the Director or the owner approves. */
export async function fileConcept(root, { name, provider, pictures, dir, round, tag, by, model }) {
  const { compareSheet } = await import('./asset-bundle.mjs');
  const files = pictures.map((p) => path.join(dir, path.basename(p.file)));
  if (provider === 'stand-in') {
    // A stand-in is never filed, so its sheet stays in the vault beside its pictures, not in the project.
    const at = compareSheet(files, path.join(dir, `sheet-r${round}${tag}.png`));
    const said = at ? `refs/${name}/target/${path.basename(at)}` : 'none';
    const why = 'stand-in: not filed for approval, never the target';
    return { design: null, lines: [`[asset-target] contact sheet ${said} in the vault (${why}).`] };
  }
  const sheet = compareSheet(files, path.join(root, SHEETS, `${name}-r${round}.png`));
  const where = sheet ? relPosix(root, sheet) : 'none';
  const { propose } = await import('./art.mjs');
  const prompt = `vault:refs/${name}/target/prompt-r${round}.txt`;
  const generated = { tool: provider, model, prompt, terms: null, at: new Date().toISOString().slice(0, 10) };
  const p = sheet ? propose({ file: where, title: `${name} target`, kind: 'concept', generated, by }) : { ok: false, message: 'no sheet' };
  if (!p.ok) return { design: null, lines: [`[asset-target] not filed for approval: ${p.message}`] };
  const msg = `${name}: target round ${round} waits for approval (${p.design.id})`;
  emitEvent({ type: 'asset.target', agent: by, to: 'art-director', msg });
  return { design: p.design.id, lines: [`[asset-target] contact sheet ${where} is design ${p.design.id} (concept) in the Asset studio: `
    + 'once a person approves it, these pictures are the target the second look compares with.'] };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = flagValueOf(argv);
  const [, name] = positionalOf(argv);
  const views = String(flag('views') || '').split(',').map((s) => s.trim()).filter(Boolean);
  const by = flag('by') || process.env.STUDIO_LOCK_OWNER || '';
  // Not awaited at the top level: harness/asset-bundle.mjs imports this module, and a pending top-level await would hold it.
  const act = argv.includes('--refile')
    ? import('./asset-target-refile.mjs').then((m) => m.refileTarget({ name, round: flag('round'), by }))
    : makeTarget({ name, views, provider: flag('provider'), note: flag('note'), by });
  act.then((r) => {
    console.log(r.lines.join('\n'));
    process.exit(r.code);
  });
}
