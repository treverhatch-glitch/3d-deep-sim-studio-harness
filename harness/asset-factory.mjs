#!/usr/bin/env node
/**
 * harness/asset-factory.mjs — the line that makes a 3D asset right (`npm run asset -- spec|make|look`).
 *   spec <name> --size WxHxL [--category c] [--style s]    the starter spec, studio/art/specs/<name>.asset-spec.json
 *   make <name> --from <mesh | script.py> [--tags a,b] [--fit] [--ref a.png,b.png] [--new "<why>"] [--licence l]
 *        [--pack p] [--title t] [--task T-1] [--provider blender-script] --by <agent> [--json]
 *   look <name> [--judge]   previews, the normaliser's report, the newest bundle, the target and the numbers against it
 *                    (harness/asset-look.mjs; --judge: a model's second look). `target`: harness/asset-target.mjs.
 * make: spec -> vault search (a hit over the line stops it unless --new) -> provider (a .py is run headless first) ->
 * the normaliser (tools/blender/sanitize_glb.py, under the heavy lock) -> the ledger row (pending) -> the gate ->
 * the picture checks -> a round in the Asset studio and its review. The first failure prints its fix line and writes
 * a failure bundle. The Blender program and maxRounds are in studio/asset-review.json ("blender", "maxRounds").
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT, emitEvent } from './event.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { flagValueOf, positionalOf, quoteArg as q, relPosix } from './helpers.mjs';
import { findInVault, vaultConfig } from './vault.mjs';

const NORMALISER = 'tools/blender/sanitize_glb.py';
const SPECS = 'studio/art/specs';
const RECORDS = 'studio/art/factory';
const OPEN_MS = 24 * 3600000;
const sideOf = (s) => (Number(s) > 0 ? Number(s) : null);

/** Where a mesh comes from when --from is not a mesh file. One entry now; a paid mesh service is a new row. */
export const PROVIDERS = {
  'blender-script': { about: 'a Blender Python script the agent wrote (free); it gets -- --out <file.glb>', ext: /\.py$/i },
};

export const specPath = (root, name) => path.join(root, SPECS, `${name}.asset-spec.json`);
const recordPath = (root, name) => path.join(root, RECORDS, `${name}.json`);

/** The factory's settings in studio/asset-review.json: the Blender program and the rounds an agent makes. */
export function factoryConfig(root = REPO_ROOT) {
  const j = readJson(path.join(root, 'studio', 'asset-review.json')) || {};
  const blender = typeof j.blender === 'string' && j.blender.trim() ? j.blender.trim() : 'blender';
  return { blender, maxRounds: Number(j.maxRounds) > 0 ? Number(j.maxRounds) : 5 };
}

/** The starter spec for `asset spec`: the size, the game's budgets, a bottom-centre pivot, Y up, +Z forward. */
export function starterSpec(name, size, { category = 'prop', style = 'default', root = REPO_ROOT } = {}) {
  const a = readJson(path.join(root, 'studio', 'game.json'))?.assets || {};
  const tb = a.triangleBudget && typeof a.triangleBudget === 'object' ? a.triangleBudget : { lod0: 2500, lod1: 1200, lod2: 500 };
  const [w, h, l] = String(size || '').split(/x/i).map(sideOf);
  return {
    id: name, category, style, dimsMeters: { width: w, height: h, length: l, tolerancePct: 5 },
    pivot: 'bottom_center_y0', forwardAxis: '+Z', upAxis: '+Y',
    budgets: { lod0MaxTris: tb.lod0 ?? 2500, lod1MaxTris: tb.lod1 ?? 1200, lod2MaxTris: tb.lod2 ?? 500,
      maxTexSize: Number(a.textureMaxPx) || 2048, maxMaterials: 4 },
    sockets: {}, collider: 'convex_hull_UCX',
  };
}

/** A Blender command line for a script: Blender gets -b --factory-startup -P; a Python with bpy (or a stand-in) the script. */
async function blenderLine(prog, script, args, env) {
  const bj = await import('./blender-job.mjs');
  const tail = `${q(script)} -- ${args.map((a) => q(String(a))).join(' ')}`;
  if (!bj.isBlenderCommand(prog)) return `${prog} ${tail}`;
  return bj.withBlenderThreads(`${prog} -b --factory-startup -P ${tail}`, bj.blenderThreads({ env }).n);
}

/** Run commands under the machine's heavy lock: { ok, busy, code, tail }. */
async function runHeavy(root, label, cmd, env) {
  const { acquireHeavy, heavyRoot } = await import('./heavy.mjs');
  const { blenderKind } = await import('./blender-job.mjs');
  let lk;
  try {
    lk = acquireHeavy(await heavyRoot(), label, { env, kind: blenderKind(cmd, 'blender-preview') });
  } catch (err) {
    if (err.code !== 'HEAVY_BUSY') throw err;
    return { ok: false, busy: true, tail: `the machine:heavy lock stayed busy: ${err.message}` };
  }
  try {
    const opts = { cwd: root, shell: true, encoding: 'utf8', env: { ...env, STUDIO_HEAVY_HELD: '1' }, timeout: 20 * 60000 };
    const r = spawnSync(cmd, { ...opts, maxBuffer: 64 * 1024 * 1024, windowsHide: true });
    const lines = `${r.stdout || ''}${r.stderr || ''}`.trimEnd().split('\n');
    const tail = lines.filter((l) => !/^\d\d:\d\d.*\| INFO/.test(l)).slice(-10).join('\n');
    return { ok: r.status === 0, code: r.status ?? r.signal, tail };
  } finally { lk.release(); }
}

/** One open round of this asset by another agent (its design waits, or it tried within a day) refuses a second maker. */
function ownerRefusal(rec, by, designs) {
  const last = rec.rounds[rec.rounds.length - 1];
  if (!last || last.by === by || last.search?.decision === 'stopped') return null;
  const d = last.design ? designs.find((x) => x.id === last.design) : null;
  const open = d ? d.status === 'proposed' : Date.now() - Date.parse(last.at) < OPEN_MS;
  const waits = d ? ` (design ${d.id} waits for the dev)` : '';
  return open ? `${rec.name}'s round is open by ${last.by}${waits}: one asset id has one maker at a time` : null;
}

/** The vault search before anything is made: { query, hits, line, decision, why }. */
function searchFirst(root, name, tags, why) {
  const cfg = vaultConfig(root);
  const query = [name.replace(/[-_]+/g, ' '), ...tags].join(' ').trim();
  const hits = findInVault(query, { root });
  const hit = hits[0] && hits[0].score >= cfg.hitLine ? hits[0] : null;
  const decision = hit ? (why ? 'new' : 'stopped') : 'none';
  const short = hits.map((h) => ({ id: h.id, name: h.name, score: h.score }));
  return { query, hits: short, line: cfg.hitLine, decision, ...(why ? { why } : {}), hit };
}

/** The pending ledger row for a made file (the manifest is created when missing); approval replaces it. */
async function ledgerRow(rel, { by, licence, source, provider, geo, san, generated = null }) {
  const { readManifest, writeManifest, entryFor } = await import('./assets.mjs');
  const m = readManifest();
  const old = m.assets.find((a) => a.file === rel);
  const id = old?.id || `A-${String(m.assets.reduce((x, a) => Math.max(x, Number(String(a.id).slice(2)) || 0), 0) + 1).padStart(3, '0')}`;
  const row = { ...entryFor(rel, { id, owner: 'this studio', licence, origin: source || `made by ${by}`, by, madeBy: by }), pending: true };
  Object.assign(row, {
    provenance: { provider: provider || 'mesh file', tool: NORMALISER, blender: san?.blender || null },
    triangles: geo?.lods?.[0] ?? null, sizeM: geo?.dims ? { w: geo.dims.width, d: geo.dims.length, h: geo.dims.height } : null,
    statement: `${by} made this file with the asset factory${provider ? ` (${provider})` : ''}; it waits for the dev's approval.`,
  });
  if (generated) row.generated = generated;
  m.assets = old ? m.assets.map((a) => (a.file === rel ? row : a)) : [...m.assets, row];
  writeManifest(m);
  return row;
}

/** Args and checks before anything runs: { refuse } | { ...context }. */
function prepare(root, o) {
  const name = String(o.name || '').trim();
  const no = (refuse) => ({ refuse });
  if (!/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(name)) return no('Name the asset in letters, digits, - and _ (asset -- make <name>).');
  if (!o.by) return no('Say who makes it: --by <agent>.');
  const from = o.from ? path.resolve(root, o.from) : '';
  if (!from || !fs.existsSync(from)) return no(`No file at ${o.from || '(none)'}: --from <mesh, or a Blender script .py>`);
  let provider = o.provider || (/\.py$/i.test(from) ? 'blender-script' : null);
  const P = provider ? PROVIDERS[provider] : null;
  if (provider && !P) return no(`Unknown provider "${provider}". The providers are: ${Object.keys(PROVIDERS).join(', ')}.`);
  if (P && !P.ext.test(from)) return no(`The ${provider} provider takes ${P.about}; not ${o.from}.`);
  if (!P && !/\.(glb|gltf|fbx|obj)$/i.test(from)) return no(`${o.from} is not a mesh (.glb .gltf .fbx .obj) or a script (.py).`);
  const licence = o.licence || (provider ? 'own work (made in this studio)' : '');
  if (!licence) return no('A mesh from outside needs its licence: --licence "<CC0 | own work | ...>" --source "<where from>".');
  const pack = String(o.pack || 'props').replace(/[^a-z0-9/_-]/gi, '-');
  return { name, from, provider, licence, tags: (o.tags || []).filter(Boolean), pack };
}

export async function make(o, { root = REPO_ROOT, env = process.env } = {}) {
  const c = prepare(root, o);
  if (c.refuse) return { ok: false, refused: true, step: 'args', why: c.refuse };
  const { name } = c;
  const spec = readJson(specPath(root, name));
  if (!spec) {
    const why = `${name} has no spec (${SPECS}/${name}.asset-spec.json): the spec owns the geometry`;
    const fix = `npm run asset -- spec ${name} --size WxHxL (metres), check its budgets and sockets, then make it again`;
    return { ok: false, step: 'spec', why, fix };
  }
  const { readDesigns } = await import('./art.mjs');
  const rec = readJson(recordPath(root, name)) || { name, rounds: [] };
  const busy = ownerRefusal(rec, o.by, readDesigns());
  if (busy) return { ok: false, refused: true, step: 'owner', why: busy };
  const fcfg = factoryConfig(root);
  const decided = readDesigns().filter((d) => d.title === (o.title || name) && d.decidedAt);
  const lastDecision = Math.max(0, ...decided.map((d) => Date.parse(d.decidedAt)));
  const since = rec.rounds.filter((r) => Date.parse(r.at) > lastDecision && r.search?.decision !== 'stopped').length;
  if (since >= fcfg.maxRounds) {
    const why = `${since} rounds of ${name} since the dev last answered (maxRounds ${fcfg.maxRounds})`;
    const fix = 'propose the best round you have, or hand the task back with a note (npm run task -- pause <ID> --note "...")';
    return { ok: false, step: 'rounds', why, fix };
  }
  const search = searchFirst(root, name, c.tags, o.why);
  const round = { try: rec.rounds.length + 1, at: new Date().toISOString(), by: o.by, from: relPosix(root, c.from), provider: c.provider };
  Object.assign(round, { search: { ...search, hit: undefined }, steps: [] });
  rec.rounds.push(round);
  const save = (res) => {
    round.result = res.ok ? 'proposed' : `${res.step}: ${String(res.why).slice(0, 300)}`;
    if (res.design) round.design = res.design;
    if (res.bundle) round.bundle = res.bundle;
    writeJson(recordPath(root, name), rec);
    return res;
  };
  if (search.decision === 'stopped') {
    const h = search.hit;
    const why = `the vault has ${h.id} ${h.name} (score ${h.score}, the line is ${search.line})`;
    const use = `npm run vault -- use ${h.id} --as assets/approved/${c.pack}/${name}.glb --by ${o.by}`;
    return save({ ok: false, step: 'vault', why, fix: `${use}; if it does not fit, make again with --new "<why the hit does not fit>"` });
  }
  return save(await line(root, env, { ...c, spec, o, fcfg, round, search: round.search }));
}

/** The steps after the search: provider, normaliser, ledger row, gate, pictures, round, review. */
async function line(root, env, { name, from, provider, licence, pack, spec, o, fcfg, round, search }) {
  const step = (s, ok, why = '') => round.steps.push({ step: s, ok, ...(why ? { why: String(why).slice(0, 400) } : {}) });
  const { keepRefs, writeBundle } = await import('./asset-bundle.mjs');
  if (o.refs?.length) keepRefs(root, spec.id || name, o.refs);
  const rel = `assets/staging/${pack}/${name}.glb`;
  const out = path.join(root, rel);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const work = path.join(root, '.studio', 'asset-factory', name);
  const fail = async (s, why, fix, failures = []) => {
    const list = failures.length ? failures : [{ check: s, why }];
    const modelAbs = fs.existsSync(out) ? out : null;
    return { ok: false, step: s, why, fix, bundle: await writeBundle(root, name, { spec, modelAbs, step: s, failures: list }) };
  };
  let src = from;
  if (provider) {
    fs.mkdirSync(work, { recursive: true });
    src = path.join(work, 'raw.glb');
    const r = await runHeavy(root, `asset provider ${name}`, await blenderLine(fcfg.blender, from, ['--out', src], env), env);
    step('provider', r.ok, r.tail);
    const how = `blender -b --factory-startup -P ${relPosix(root, from)} -- --out <file.glb>`;
    const ran = r.busy ? 'never started' : `exited ${r.code}`;
    if (!r.ok) return fail('provider', `the ${provider} run ${ran}:\n${r.tail}`, `run it yourself (${how}); fix what its last lines name`);
  }
  const specFile = path.join(path.dirname(out), `${name}.asset-spec.json`);
  writeJson(specFile, spec);
  const args = ['--in', src, '--spec', specFile, '--out', out, ...(o.fit ? ['--fit'] : [])];
  const n = await runHeavy(root, `asset normalise ${name}`, await blenderLine(fcfg.blender, path.join(root, NORMALISER), args, env), env);
  step('normalise', n.ok, n.tail);
  const nFix = `read ${name}.sanitize.json and its kill switch lines: fix the source (units, NaN, sockets) or the spec, or use --fit`;
  if (!n.ok) return fail('normalise', `the normaliser ${n.busy ? 'never started' : `exited ${n.code}`}:\n${n.tail}`, nFix);
  const { geometryReport } = await import('./asset-shape.mjs');
  let geo = null;
  try { geo = geometryReport(fs.readFileSync(out), '.glb', { spec }); } catch { /* the gate says why */ }
  await ledgerRow(rel, { by: o.by, licence, source: o.source, provider, geo, generated: o.generated,
    san: readJson(out.replace(/\.glb$/, '.sanitize.json')) });
  return checkAndPropose(root, env, { name, rel, out, spec, o, step, fail, search });
}

async function checkAndPropose(root, env, { name, rel, out, spec, o, step, fail, search }) {
  const { runAssetGate, assetGateText } = await import('./asset-gate.mjs');
  const res = await runAssetGate({ root, files: [rel], roundTrip: false, env, task: o.task || null });
  const pics = res.failures.filter((f) => /^preview/.test(f.check));
  const geom = res.failures.filter((f) => !/^preview/.test(f.check));
  step('gate', !geom.length, geom.map((f) => `${f.check}: ${f.why}`).join('; '));
  if (geom.length) return fail('gate', assetGateText({ ...res, failures: geom, notes: [] }), geom[0].fix, geom);
  step('pictures', !pics.length, pics.map((f) => `${f.check}: ${f.why}`).join('; '));
  if (pics.length) return fail('pictures', assetGateText({ ...res, failures: pics, notes: [] }), pics[0].fix, pics);
  const { propose, readDesigns } = await import('./art.mjs');
  const prev = readDesigns().filter((d) => d.file === rel && d.status !== 'replaced').pop();
  const front = out.replace(/\.glb$/, '.preview-front.png');
  const thumb = fs.existsSync(front) ? relPosix(root, front) : null;
  const pack = path.dirname(rel).split('/').slice(2).join('/');
  const roundOf = prev ? prev.id : null;
  const p = propose({ file: rel, title: o.title || name, kind: 'asset', task: o.task || null, pack, thumb, roundOf, by: o.by, search,
    generated: o.generated || null });
  step('propose', p.ok, p.message || '');
  if (!p.ok) return fail('propose', p.message, 'read the message above; the files are made and checked');
  const review = await fileReview(root, { res, o, spec, name, out });
  const msg = `${name} made by the asset factory: design ${p.design.id}, round ${p.design.round}${review ? `, review ${review}` : ''}`;
  emitEvent({ type: 'asset.made', agent: o.by, to: 'art-director', msg });
  return { ok: true, step: 'done', design: p.design.id, round: p.design.round, file: rel, review };
}

/** The review request and task (asset-review.mjs), with the reference pictures and the compare sheet added. */
async function fileReview(root, { res, o, spec, name, out }) {
  const ar = await import('./asset-review.mjs');
  const { addTask } = await import('./task.mjs');
  const { referencesFor, compareSheet, previewsOf } = await import('./asset-bundle.mjs');
  const task = o.task || `asset-make:${name}`;
  ar.reviewsAtDone({ task, res, agent: o.by, addTask, root, quiet: true }); // make is not a task done: no task.not_done on a pseudo-task
  const item = res.review?.items?.[0];
  if (!item) return null;
  const refs = referencesFor(spec, root);
  const sheet = compareSheet([...previewsOf(out), ...refs], path.join(root, ar.REVIEWS_DIR_REL, `${item.asset}.preview-compare.png`));
  const md = ar.requestFile(root, item.asset);
  if (fs.existsSync(md)) {
    const nums = (await import('./asset-look.mjs')).numberLines(root, previewsOf(out), refs);
    const extra = ['', '## The target (look at both)', ''];
    extra.push(`- compare sheet: ${sheet ? relPosix(root, sheet) : 'none'} (previews, then the references; ${nums.caption})`);
    for (const r of refs) extra.push(`- reference: ${r}`);
    if (!refs.length) extra.push('- no reference pictures were given (make --ref <png>, or an approved asset -- target)');
    fs.appendFileSync(md, `${[...extra, ...nums.lines].join('\n')}\n`);
  }
  return ar.readRecord(root, item.asset)?.reviewTask || item.asset;
}

function cli(argv) {
  const flag = flagValueOf(argv);
  const [cmd, name] = positionalOf(argv);
  const list = (k) => String(flag(k) || '').split(',').map((s) => s.trim()).filter(Boolean);
  const o = { name, from: flag('from'), tags: list('tags'), refs: list('ref'), why: flag('new'), fit: argv.includes('--fit') };
  Object.assign(o, { licence: flag('licence') || flag('license'), source: flag('source'), pack: flag('pack'), title: flag('title') });
  Object.assign(o, { task: flag('task'), provider: flag('provider'), by: flag('by') || process.env.STUDIO_LOCK_OWNER || '' });
  return { cmd, name, flag, o };
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const { cmd, name, flag, o } = cli(argv);
  if (cmd === 'spec') {
    const f = specPath(REPO_ROOT, name || '');
    if (!name || !flag('size')) {
      console.error('npm run asset -- spec <name> --size WxHxL (metres; 0 for a side you leave open)');
      process.exit(2);
    }
    if (fs.existsSync(f)) { console.error(`[asset-spec] ${relPosix(REPO_ROOT, f)} exists: edit it`); process.exit(2); }
    writeJson(f, starterSpec(name, flag('size'), { category: flag('category') || 'prop', style: flag('style') || 'default' }));
    console.log(`[asset-spec] wrote ${relPosix(REPO_ROOT, f)}: check its budgets, add sockets, then asset -- make ${name} --from <file>`);
  } else if (cmd === 'look') {
    const { lookText } = await import('./asset-bundle.mjs');
    const rec = readJson(recordPath(REPO_ROOT, name || '')) || { rounds: [] };
    let made = null;
    try {
      const all = fs.readdirSync(path.join(REPO_ROOT, 'assets', 'staging'), { recursive: true }).map(String);
      made = all.find((f) => f.endsWith(`${name}.glb`));
    } catch { /* none */ }
    console.log(lookText(REPO_ROOT, name, made ? `assets/staging/${made.replace(/\\/g, '/')}` : null));
    console.log(`rounds: ${rec.rounds.length} (max ${factoryConfig().maxRounds} before the dev answers)`);
    const lk = await import('./asset-look.mjs');
    const { referencesFor, previewsOf } = await import('./asset-bundle.mjs');
    const spec = readJson(specPath(REPO_ROOT, name || '')) || { id: name };
    const prev = made ? previewsOf(path.join(REPO_ROOT, 'assets', 'staging', made)) : [];
    const nums = made ? lk.numberLines(REPO_ROOT, prev, referencesFor(spec, REPO_ROOT)) : null;
    console.log([...lk.targetLines(REPO_ROOT, name || ''), ...(nums?.lines || []).filter(Boolean)].join('\n'));
    if (argv.includes('--judge')) {
      const j = await lk.judgeLook(name || '', { root: REPO_ROOT });
      console.log(j.lines.join('\n'));
      process.exit(j.code);
    }
  } else {
    const r = await make(o);
    const review = `review ${r.review || 'not filed'}. Look: npm run asset -- look ${name}`;
    if (r.ok) console.log(`[asset-make] ${name}: design ${r.design} round ${r.round} is in the Asset studio (${r.file}); ${review}`);
    else {
      console.log(`[asset-make] FAIL ${r.step}: ${r.why}`);
      if (r.fix) console.log(`[asset-make] Fix: ${r.fix}`);
      if (r.bundle) console.log(`[asset-make] numbers for the next round: ${r.bundle}/geometry-report.json (asset -- look ${name})`);
    }
    const j = { ok: r.ok, step: r.step, fix: r.fix || null, design: r.design || null, bundle: r.bundle || null, review: r.review || null };
    if (argv.includes('--json')) console.log(JSON.stringify(j));
    process.exit(r.ok ? 0 : r.refused ? 2 : 1);
  }
}
