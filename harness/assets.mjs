#!/usr/bin/env node
/**
 * harness/assets.mjs — the game dev's own files (models, music, sound, maps, art) and whether each may go in the game.
 *
 * npm run asset -- add <file> --use game --owner "<who>" --licence "<own work | licence>" [--source "<where>"] --by <p>
 * npm run asset -- add <file or url> --use reference --game "…" --feature "…" [--by <name>]
 * npm run asset -- add <file> --use game --generated "<tool>:<model>" --prompt <file> --terms "<terms>" --by <p>
 * npm run asset -- update <file> | import-manifest <pack>/MANIFEST.json | list | review <asset> --pass|--fail "why"
 * npm run asset -- plan | stamp | reuse | find | catalog | verify | retire     the asset catalog (harness/asset-catalog.mjs)
 * --use game: the person states they own it or hold a licence; recorded in studio/assets/manifest.json with a checksum
 * (not checked). --use reference: never shipped. The `assets` gate (scripts/check-assets.mjs) fails on an unrecorded
 * or changed file in assets/, or game code pointing at the reference library.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { addRef } from './refs.mjs';
import { failExit as fail, flagValueOf, positionalOf, relPosix, sha256File, isoDay } from './helpers.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { importProjects, intakeStamp, validateAssetIntake, writeImportSettings } from './asset-intake.mjs';

export const MANIFEST = path.join(REPO_ROOT, 'studio', 'assets', 'manifest.json');
const AGENTISH = /^(producer|director|builder|rnd|planner|reviewer|watch|agent|claude|codex|cursor|grok|gemini)(-|$)/i;

export const readManifest = () => readJson(MANIFEST, { assets: [] });
export const writeManifest = (m) => writeJson(MANIFEST, m);

// Files already where the game loads them are recorded where they are; anything else is copied into
// assets/<pack>/ (namespaced, so two packs can both have a button_panel.glb).
const IN_PLACE = /^(assets|public|web)\/|^engine\/[^/]+\/Assets\/Art\//;
const relOf = (abs) => relPosix(REPO_ROOT, abs);
/** The asset catalog's own commands (harness/asset-catalog.mjs). */
const CATALOG = ['plan', 'stamp', 'reuse', 'find', 'catalog', 'verify', 'retire'];

/**
 * One ledger entry. Fields kept apart, because a CC0 author doesn't own the copy the game uses: author, source,
 * licence, creditRequired + credit (the line to show), declaredBy (who vouched), rightsHolder (who holds the right to
 * ship it), madeBy (the agent that made or fetched it), generated ({ tool, model, prompt, terms } for AI-made art).
 */
const inferKind = (file) => {
  const ext = path.extname(file).toLowerCase();
  if (['.obj', '.glb', '.gltf', '.fbx'].includes(ext)) return 'model';
  if (['.png', '.jpg', '.jpeg', '.webp', '.tga', '.psd'].includes(ext)) return 'texture';
  if (ext === '.json' && file.includes('palette')) return 'palette';
  return null;
};

export function entryFor(
  rel,
  { id, owner, licence, origin, by, author = '', credit = '', madeBy = '', generated = null, design = null, pack = null, kind = null },
) {
  const holder = owner || by;
  const intake = intakeStamp(path.join(REPO_ROOT, rel), { root: REPO_ROOT, relPath: rel });
  return {
    id,
    file: rel,
    kind: kind || inferKind(rel),
    pack:
      pack ||
      rel
        .split('/')
        .slice(1, -1)
        .join('/')
        .replace(/^(approved|staging)\//, '') ||
      null,
    sha256: sha256File(path.join(REPO_ROOT, rel)),
    use: 'game',
    owner: holder,
    rightsHolder: holder,
    author: author || null,
    licence: generated ? `generated (${generated.tool}${generated.model ? `, ${generated.model}` : ''})` : licence,
    creditRequired: Boolean(credit) || /\bCC[- ]?BY\b/i.test(licence || ''),
    credit: credit || null,
    source: origin,
    madeBy: madeBy || null,
    generated,
    design,
    declaredBy: by,
    declaredAt: new Date().toISOString(),
    ...(intake ? { intake } : {}),
    statement: generated
      ? `${by} stated that ${holder} may use this ${generated.tool}-generated file in this game${generated.terms ? ` under ${generated.terms}` : ''}.`
      : `${by} stated that ${holder} owns this file or holds a licence (${licence}) to use it in this game.`,
  };
}

export async function addAsset({
  source,
  use,
  owner = '',
  licence = '',
  origin = '',
  by = '',
  game = '',
  feature = '',
  author = '',
  credit = '',
  madeBy = '',
  generated = null,
  pack = 'own',
}) {
  if (use === 'reference') {
    const r = await addRef({
      source,
      game: game || 'our own',
      feature: feature || path.basename(String(source || '')),
      by: by || 'game-dev',
    });
    return r.ok ? { ok: true, reference: r.ref.id, note: r.note } : r;
  }
  if (use !== 'game') return { ok: false, message: '--use game (it goes in the game) or --use reference (to design from, never shipped).' };
  if (!by || AGENTISH.test(by))
    return {
      ok: false,
      message:
        'A person declares a game asset: --by <your name>. (An agent proposes it with npm run asset -- art propose; the dev approves it.)',
    };
  if (!generated && (!owner || !licence))
    return {
      ok: false,
      message:
        'Say who holds the right to ship it and on what terms: --owner "<who>" --licence "<own work | CC0 | CC-BY 4.0 | …>" (or --generated "<tool>:<model>" --prompt <file> --terms "<plan or terms>" for AI-made art).',
    };
  const file = path.resolve(String(source || ''));
  if (!source || !fs.existsSync(file) || !fs.statSync(file).isFile())
    return { ok: false, message: `No file at ${source}. (Download it first; game assets are kept as files.)` };
  let rel = relOf(file);
  if (rel.startsWith('..') || !IN_PLACE.test(rel) || /^assets\/staging\//.test(rel)) {
    const safePack =
      String(pack || 'own')
        .replace(/[^a-z0-9/_-]/gi, '-')
        .replace(/^\/+|\/+$/g, '') || 'own';
    rel = `assets/${safePack}/${path.basename(file)}`;
    const dest = path.join(REPO_ROOT, rel);
    if (fs.existsSync(dest) && path.resolve(dest) !== file && sha256File(dest) !== sha256File(file))
      return { ok: false, message: `${rel} already exists with different content; use --pack <name> or rename the file.` };
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (path.resolve(dest) !== file) fs.copyFileSync(file, dest);
  }
  const m = readManifest();
  const existing = m.assets.find((a) => a.file === rel);
  const id = existing?.id || `A-${String(m.assets.reduce((x, a) => Math.max(x, Number(a.id.slice(2))), 0) + 1).padStart(3, '0')}`;
  const entry = entryFor(rel, { id, owner, licence, origin, by, author, credit, madeBy, generated });
  m.assets = existing ? m.assets.map((a) => (a.file === rel ? entry : a)) : [...m.assets, entry];
  writeManifest(m);
  emitEvent({
    type: 'asset.added',
    agent: by,
    to: 'producer',
    msg: `${id} ${rel} declared for the game by ${by} (${entry.rightsHolder}, ${entry.licence})${madeBy ? `, made by ${madeBy}` : ''}`,
  });
  return { ok: true, asset: entry };
}

/** Re-record a file after it was re-exported: new checksum, same record, by a person. */
export function updateAsset(file, by) {
  if (!by || AGENTISH.test(by)) return { ok: false, message: 'A person re-records an asset: --by <your name>.' };
  const rel = relOf(path.resolve(REPO_ROOT, String(file || '')));
  const m = readManifest();
  const a = m.assets.find((x) => x.file === rel);
  if (!a) return { ok: false, message: `${rel} has no record yet: npm run asset -- add ${rel} …` };
  if (!fs.existsSync(path.join(REPO_ROOT, rel))) return { ok: false, message: `${rel} is gone.` };
  const was = a.sha256;
  const intake = intakeStamp(path.join(REPO_ROOT, rel), { root: REPO_ROOT, relPath: rel });
  Object.assign(
    a,
    { sha256: sha256File(path.join(REPO_ROOT, rel)), updatedBy: by, updatedAt: new Date().toISOString() },
    intake ? { intake } : {},
  );
  writeManifest(m);
  emitEvent({ type: 'asset.updated', agent: by, msg: `${a.id} ${rel} re-recorded by ${by}${was === a.sha256 ? ' (unchanged)' : ''}` });
  return { ok: true, asset: a };
}

/**
 * Record a whole pack from its MANIFEST.json: { files: [{ file, author, source, licence, credit, generated }] },
 * paths relative to the manifest. Files stay where they are when they are already in assets/ or public/.
 */
export async function importManifest(manifestFile, { by, owner = '', pack = '' }) {
  const mf = path.resolve(String(manifestFile || ''));
  let j;
  try {
    j = JSON.parse(fs.readFileSync(mf, 'utf8'));
  } catch (err) {
    return { ok: false, message: `Can't read ${manifestFile}: ${err.message}` };
  }
  const files = Array.isArray(j) ? j : j.files || j.assets || [];
  const done = [];
  const failed = [];
  for (const f of files) {
    const src = path.resolve(path.dirname(mf), f.file || f.path || '');
    const r = await addAsset({
      source: src,
      use: 'game',
      owner: owner || f.rightsHolder || f.owner || by,
      licence: f.licence || f.license || '',
      origin: f.source || f.source_url || f.url || '',
      by,
      author: f.author || '',
      credit: f.credit || '',
      madeBy: f.madeBy || f.made_by || j.madeBy || '',
      generated: f.generated || null,
      pack: pack || j.pack || path.basename(path.dirname(mf)),
    });
    if (r.ok) done.push(r.asset.id);
    else failed.push(`${f.file || f.path}: ${r.message}`);
  }
  return { ok: failed.length === 0, done, failed, message: failed.join('\n') };
}

/** A design approved in the Asset studio (npm run asset -- art approve): recorded like a declaration, with who made it. */
export function recordApproved({
  file,
  by,
  licence,
  source = '',
  design,
  maker,
  author = '',
  generated = null,
  provisional = false,
  stagedAs = null,
}) {
  const abs = path.join(REPO_ROOT, file);
  if (!fs.existsSync(abs)) return { ok: false, message: `${file} is gone; propose it again.` };
  const m = readManifest();
  // The factory's pending row for the staged file becomes this row.
  if (stagedAs) m.assets = m.assets.filter((a) => !(a.file === stagedAs && a.pending && a.file !== file));
  const existing = m.assets.find((a) => a.file === file);
  const id = existing?.id || `A-${String(m.assets.reduce((x, a) => Math.max(x, Number(a.id.slice(2))), 0) + 1).padStart(3, '0')}`;
  const entry = {
    ...entryFor(file, {
      id,
      owner: 'this studio',
      licence: licence || 'own work (made in this studio)',
      origin: source || `made by ${maker}`,
      by,
      author,
      madeBy: maker,
      generated,
      design,
    }),
    ...(provisional ? { provisional: true } : {}),
  };
  entry.statement = `${by} approved design ${design} for the game${provisional ? ' provisionally, while the game dev was away' : ''}; ${maker} made or sourced it (${entry.licence}${source ? `, from ${source}` : ''}).`;
  m.assets = existing ? m.assets.map((a) => (a.file === file ? entry : a)) : [...m.assets, entry];
  writeManifest(m);
  emitEvent({
    type: 'asset.added',
    agent: by,
    to: 'producer',
    msg: `${entry.id} ${file} approved for the game by ${by}${provisional ? ' (provisional)' : ''} (design ${design}, ${entry.licence})`,
  });
  return { ok: true, asset: entry };
}

if (isMain(import.meta.url)) {
  const argv = process.argv.slice(2);
  const flag = flagValueOf(argv);
  const pos = positionalOf(argv);
  const [cmd = 'list', a1] = pos;
  const sayIntake = ({ file, intake }) => {
    if (!intake || intake.status === 'passed') return;
    console.error(`[assets] ${file}: intake ${intake.status} (${intake.rules.join(', ')}); npm run asset -- intake ${file} says why`);
  };
  const gen = flag('generated')
    ? {
        tool: flag('generated').split(':')[0],
        model: flag('generated').split(':').slice(1).join(':') || null,
        prompt: flag('prompt') || null,
        terms: flag('terms') || null,
        at: isoDay(),
      }
    : null;
  if (cmd === 'add') {
    const r = await addAsset({
      source: a1,
      use: flag('use'),
      owner: flag('owner') || '',
      licence: flag('licence') || flag('license') || '',
      origin: flag('source') || '',
      by: flag('by') || '',
      game: flag('game') || '',
      feature: flag('feature') || '',
      author: flag('author') || '',
      credit: flag('credit') || '',
      madeBy: flag('made-by') || '',
      generated: gen,
      pack: flag('pack') || 'own',
    });
    if (!r.ok) fail(r.message);
    if (r.asset) sayIntake(r.asset);
    console.log(
      r.asset
        ? `${r.asset.id} ${r.asset.file} recorded for the game. ${r.asset.statement}`
        : `Kept as reference ${r.reference} (never shipped). ${r.note}`,
    );
  } else if (cmd === 'update') {
    const r = updateAsset(a1, flag('by'));
    if (!r.ok) fail(r.message);
    sayIntake(r.asset);
    console.log(`${r.asset.id} ${r.asset.file} re-recorded.`);
  } else if (cmd === 'import-manifest') {
    const r = await importManifest(a1, { by: flag('by') || '', owner: flag('owner') || '', pack: flag('pack') || '' });
    console.log(`Recorded ${r.done.length} file(s)${r.done.length ? `: ${r.done.join(', ')}` : ''}.`);
    if (!r.ok) fail(r.message);
  } else if (cmd === 'intake') {
    const abs = path.resolve(REPO_ROOT, String(a1 || ''));
    const r = validateAssetIntake(abs, { root: REPO_ROOT });
    console.log(JSON.stringify(r, null, 2));
    if (!r.ok) fail(`intake failed for ${r.file}: ${r.violations.map((v) => `${v.rule}: ${v.detail}`).join('; ')}`);
  } else if (cmd === 'import-settings') {
    const dirs = a1 ? [path.resolve(REPO_ROOT, a1)] : importProjects(REPO_ROOT);
    const wrote = dirs.map((unityDir) => relOf(writeImportSettings({ root: REPO_ROOT, unityDir })));
    console.log(wrote.join('\n') || 'No Unity project under engine/.');
  } else if (['review', 'reviews', 'make', 'look', 'spec', 'target', 'generate', 'prefab', ...CATALOG].includes(cmd)) {
    // The review, the factory and the target in their own process (they import task.mjs).
    const { spawnSync } = await import('node:child_process');
    const own = {
      review: './asset-review.mjs',
      reviews: './asset-review.mjs',
      target: './asset-target.mjs',
      generate: './engines/unity/prefab-refinery.mjs',
      prefab: './engines/unity/prefab-refinery.mjs',
    };
    const mod = CATALOG.includes(cmd) ? './asset-catalog.mjs' : own[cmd] || './asset-factory.mjs';
    const r = spawnSync(process.execPath, [fileURLToPath(new URL(mod, import.meta.url)), ...argv], { windowsHide: true, stdio: 'inherit' });
    process.exit(r.status ?? 1);
  } else {
    const m = readManifest();
    console.log(
      m.assets.length
        ? m.assets
            .map(
              (a) =>
                `${a.id} ${a.file} (${a.licence}${a.creditRequired ? `, credit: ${a.credit || 'required'}` : ''}; rights: ${a.rightsHolder || a.owner}${a.author ? `; author ${a.author}` : ''}${a.madeBy ? `; made by ${a.madeBy}` : ''}; declared by ${a.declaredBy} ${a.declaredAt.slice(0, 10)})`,
            )
            .join('\n')
        : 'No game assets recorded yet.',
    );
  }
}
