/**
 * harness/asset-look.mjs — the second look: an asset's previews against its target (harness/asset-target.mjs).
 *   lookNumbers   code, no model, always on: per matching view, the palette distance (the dominant colours of the
 *                 preview against the reference's, background ignored) and the silhouette's width-to-height ratio.
 *                 Over studio/vault.json target.paletteMax or target.aspectTolerancePct it is a WARNING line, never a
 *                 gate failure: pictures own the look, and a picture is not a measurement.
 *   judgeLook     `npm run asset -- look <name> --judge`: off until target.judge.models names a model. It sends the
 *                 compare sheet (previews, then the approved target) through the harness's own model route
 *                 (harness/ask-model.mjs, as the playthrough judge does: the agent never holds a key) and asks
 *                 for a fixed JSON answer. It never approves. Two or more "off" file an art round with the sentences;
 *                 an answer of another shape is recorded as "no answer" and changes nothing.
 */
import { askModel } from './ask-model.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { decodePng } from './png.mjs';
import { readJson, writeJson } from './fsafe.mjs';
import { relPosix } from './helpers.mjs';
import { approvedTargets, readTarget, targetConfig } from './asset-target.mjs';

const ASPECTS = ['silhouette', 'palette', 'proportions', 'materials'];
const ASK =
  'The picture is a contact sheet: the first tiles are previews of a 3D game asset, the last tiles are its approved ' +
  'target pictures. Compare the asset with the target. Answer with JSON only, exactly this shape: ' +
  '{"silhouette":{"verdict":"match","why":"<one sentence>"},"palette":{...},"proportions":{...},"materials":{...}}, ' +
  'each verdict "match" or "off". You judge the look only; you approve nothing.';

/** A view name from a file name: preview-front|34|top, or a target picture's front|side|three-quarter|top. */
function viewOf(file) {
  const b = path.basename(String(file));
  const p = b.match(/\.preview-(front|34|top)\./);
  if (p) return p[1] === '34' ? 'three-quarter' : p[1];
  const t = b.match(/^(front|side|three-quarter|top)-r\d+/);
  return t ? t[1] : null;
}

/** The foreground of a picture: { aspect, colours: [{ rgb, w }] } (background: the corners' colour), or null. */
function measure(file) {
  let im;
  try {
    im = decodePng(fs.readFileSync(file));
  } catch {
    return null;
  }
  const { width: W, height: H, rgba } = im;
  const px = (x, y) => {
    const i = (y * W + x) * 4;
    return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
  };
  const corners = [px(0, 0), px(W - 1, 0), px(0, H - 1), px(W - 1, H - 1)].map((c) => c.slice(0, 3).join(','));
  const count = (c) => corners.filter((x) => x === c).length;
  const bg = [...corners]
    .sort((a, b) => count(b) - count(a))[0]
    .split(',')
    .map(Number);
  const buckets = new Map();
  let n = 0;
  let x0 = W;
  let y0 = H;
  let x1 = -1;
  let y1 = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const [r, g, b, a] = px(x, y);
      if (a < 128 || Math.hypot(r - bg[0], g - bg[1], b - bg[2]) < 40) continue;
      n += 1;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
      const k = `${r >> 5},${g >> 5},${b >> 5}`;
      const s = buckets.get(k) || { n: 0, r: 0, g: 0, b: 0 };
      s.n += 1;
      s.r += r;
      s.g += g;
      s.b += b;
      buckets.set(k, s);
    }
  }
  if (!n) return null;
  const top = [...buckets.values()].sort((a, b) => b.n - a.n).slice(0, 3);
  const sum = top.reduce((t, s) => t + s.n, 0);
  return { aspect: (x1 - x0 + 1) / (y1 - y0 + 1), colours: top.map((s) => ({ rgb: [s.r / s.n, s.g / s.n, s.b / s.n], w: s.n / sum })) };
}

/** How far palette a is from palette b: each colour's distance to the nearest of the other, weighted, both ways (0..441). */
export function paletteDistance(a, b) {
  const one = (x, y) => x.reduce((t, c) => t + c.w * Math.min(...y.map((d) => Math.hypot(...c.rgb.map((v, k) => v - d.rgb[k])))), 0);
  return Math.round(((one(a, b) + one(b, a)) / 2) * 10) / 10;
}

/** The numbers for previews against references: { pairs, warnings, limits }. A warning never fails anything. */
export function lookNumbers(previews, refs, limits = {}) {
  const lim = { paletteMax: Number(limits.paletteMax) || 60, aspectTolerancePct: Number(limits.aspectTolerancePct) || 25 };
  const pv = previews.map((f) => ({ f, view: viewOf(f) }));
  const pairs = [];
  const warnings = [];
  for (const ref of refs) {
    const view = viewOf(ref);
    const p = view ? pv.find((x) => x.view === view) : pv.find((x) => x.view === 'front') || pv[0];
    if (!p) continue;
    const a = measure(p.f);
    const b = measure(ref);
    if (!a || !b) continue;
    const palette = paletteDistance(a.colours, b.colours);
    const pct = Math.round((Math.abs(a.aspect - b.aspect) / b.aspect) * 1000) / 10;
    const pair = {
      preview: path.basename(p.f),
      ref: path.basename(ref),
      view: view || 'front',
      palette,
      aspect: { preview: Math.round(a.aspect * 100) / 100, ref: Math.round(b.aspect * 100) / 100, pct },
    };
    pairs.push(pair);
    const on = `(${pair.preview} against ${pair.ref})`;
    if (palette > lim.paletteMax) warnings.push(`WARNING: palette distance ${palette} is over target.paletteMax ${lim.paletteMax} ${on}`);
    if (pct > lim.aspectTolerancePct) {
      const ratio = `${pair.aspect.preview} against ${pair.aspect.ref}`;
      warnings.push(`WARNING: width-to-height ${ratio} is ${pct} % off, over target.aspectTolerancePct ${lim.aspectTolerancePct} ${on}`);
    }
  }
  return { pairs, warnings, limits: lim };
}

/** The numbers as lines (the review file, `asset look`) and a one-line caption for the compare sheet. */
export function numberLines(root, previews, refs) {
  const n = lookNumbers(previews, refs, targetConfig(root));
  if (!n.pairs.length) return { caption: 'no numbers (no reference with a matching view)', lines: [] };
  const lines = ['', '## The numbers (code, no model: a warning, never a failure)', ''];
  for (const p of n.pairs) {
    lines.push(
      `- ${p.view}: palette distance ${p.palette} (limit ${n.limits.paletteMax}), width-to-height ${p.aspect.preview} ` +
        `against ${p.aspect.ref} (${p.aspect.pct} %, limit ${n.limits.aspectTolerancePct} %) [${p.preview} / ${p.ref}]`,
    );
  }
  for (const w of n.warnings) lines.push(`- ${w}`);
  const worst = Math.max(...n.pairs.map((p) => p.palette));
  const caption = `palette distance up to ${worst}, ${n.warnings.length} warning(s)`;
  return { caption, lines };
}

/** What `asset look` adds about the target: approved, waiting, or a stand-in. */
export function targetLines(root, name) {
  const led = readTarget(root, name);
  if (!led.pictures.length) return [`target: none yet (npm run asset -- target ${name} --by <you>)`];
  const L = [];
  const ok = approvedTargets(root, name);
  if (ok.length) L.push(`target: ${ok.length} approved picture(s), the second look compares with them`);
  const waiting = [...new Set(led.pictures.filter((p) => p.approved === null && p.design).map((p) => p.design))];
  for (const d of waiting)
    L.push(`target waiting for approval: design ${d} (npm run asset -- art approve ${d} --by <person>); not used yet`);
  const stand = [...new Set(led.pictures.filter((p) => p.provider === 'stand-in').map((p) => p.round))];
  const why = 'stand-in pictures, never the target (name an image model in studio/vault.json)';
  if (stand.length) L.push(`target round(s) ${stand.join(', ')}: ${why}`);
  return L;
}

/** The model this factory made for a name (relative), or null. */
export function madeModel(root, name) {
  for (const top of ['staging', 'approved']) {
    let all = [];
    try {
      all = fs.readdirSync(path.join(root, 'assets', top), { recursive: true }).map(String);
    } catch {
      continue;
    }
    const f = all.find((x) => x.replace(/\\/g, '/').endsWith(`/${name}.glb`) || x === `${name}.glb`);
    if (f) return `assets/${top}/${f.replace(/\\/g, '/')}`;
  }
  return null;
}

/** The judge's answer in the fixed shape, or null. */
export function judgeAnswer(text) {
  const s = String(text || '');
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let j;
  try {
    j = JSON.parse(s.slice(a, b + 1));
  } catch {
    return null;
  }
  if (!j || typeof j !== 'object' || Object.keys(j).sort().join() !== [...ASPECTS].sort().join()) return null;
  for (const k of ASPECTS) {
    const v = j[k];
    if (!v || !['match', 'off'].includes(v.verdict) || typeof v.why !== 'string' || !v.why.trim()) return null;
  }
  return Object.fromEntries(ASPECTS.map((k) => [k, { verdict: j[k].verdict, why: j[k].why.trim().slice(0, 300) }]));
}

/** `asset look <name> --judge`: { code, lines }. deps.ask(tool, model, messages) for a test; else the harness's route. */
export async function judgeLook(name, { root, ask = null } = {}) {
  const cfg = targetConfig(root);
  const offLine = '[asset-look] The judge is off: no model in studio/vault.json target.judge.models.';
  if (!cfg.judge.models.length) return { code: 0, lines: [offLine] };
  const targets = approvedTargets(root, name);
  const rel = madeModel(root, name);
  const { previewsOf, compareSheet } = await import('./asset-bundle.mjs');
  const previews = rel ? previewsOf(path.join(root, rel)) : [];
  if (!targets.length || !previews.length) {
    const what = !targets.length ? `no approved target (npm run asset -- target ${name})` : 'no previews (make it first)';
    return { code: 0, lines: [`[asset-look] Nothing for the judge to compare: ${what}.`] };
  }
  const sheet = compareSheet([...previews, ...targets], path.join(root, '.studio', 'asset-reviews', `${name}.target-compare.png`));
  const model = cfg.judge.models[0];
  const r = await (ask || askModel)({ prompt: ASK, model, images: [sheet], what: `a look at ${name} beside its target` });
  const answer = r?.ok ? judgeAnswer(r.text) : null;
  const rec = { model, at: new Date().toISOString(), sheet: relPosix(root, sheet), answer };
  if (!answer) rec.noAnswer = r?.ok ? 'not the fixed shape' : r?.why || 'no reply';
  const said = answer ? ASPECTS.map((k) => `${k} ${answer[k].verdict}`).join(', ') : '';
  const lines = [
    answer
      ? `[asset-look] Judge ${model}: ${said}. The judge never approves.`
      : `[asset-look] Judge ${model}: no answer (${rec.noAnswer}); nothing changes.`,
  ];
  const offs = answer ? ASPECTS.filter((k) => answer[k].verdict === 'off') : [];
  if (offs.length >= 2)
    rec.task = await fileRound(
      root,
      name,
      offs.map((k) => `${k}: ${answer[k].why}`),
      lines,
    );
  await keepJudgement(root, name, rec, { rel, offs: offs.map((k) => ({ check: `look:${k}`, why: answer[k].why })) });
  return { code: 0, lines };
}

/** Two or more "off": an art round on the asset's design with the sentences (the design stays as it is: a person decides). */
async function fileRound(root, name, sentences, lines) {
  const { findDesign, numberOf } = await import('./art.mjs');
  const last = (readJson(path.join(root, 'studio', 'art', 'factory', `${name}.json`))?.rounds || []).filter((x) => x.design).pop();
  const d = last ? findDesign(last.design) : null;
  const what = d ? `round ${(d.round || 1) + 1} of #${numberOf(d)} ${d.title}` : name;
  const { addTask } = await import('./task.mjs');
  const title = `Art: ${what}: second look: ${sentences.join(' ')}`.slice(0, 400);
  const t = addTask({
    title,
    role: 'art',
    priority: 'P1',
    agent: 'second-look',
    meta: { design: d?.id || null, from: 'asset-look --judge', sentences },
  });
  lines.push(`[asset-look] ${sentences.length} "off": ${t?.id || 'a task'} asks art for ${what} with the judge's sentences.`);
  return t?.id || null;
}

/** The judgement in the review file, the newest failure bundle (a new one when two or more are off) and beside the sheet. */
async function keepJudgement(root, name, rec, { rel, offs }) {
  const ar = await import('./asset-review.mjs');
  const b = await import('./asset-bundle.mjs');
  writeJson(path.join(root, ar.REVIEWS_DIR_REL, `${name}.target-judge.json`), rec);
  const item = ar.findAsset(root, name);
  const md = item ? ar.requestFile(root, item.asset) : null;
  if (md && fs.existsSync(md)) {
    const L = ['', `## The second look (model ${rec.model}, ${rec.at.slice(0, 16)}; it never approves)`, ''];
    if (rec.answer) for (const k of ASPECTS) L.push(`- ${k}: ${rec.answer[k].verdict}: ${rec.answer[k].why}`);
    else L.push(`- no answer (${rec.noAnswer}): nothing changed`);
    fs.appendFileSync(md, `${L.join('\n')}\n`);
  }
  let bundle = b.latestBundle(root, name);
  if (offs.length >= 2) {
    // Read by its path: asset-factory.mjs, the command that runs this, can't be imported while it waits for it.
    const spec = readJson(path.join(root, 'studio', 'art', 'specs', `${name}.asset-spec.json`));
    bundle = await b.writeBundle(root, name, { spec, modelAbs: rel ? path.join(root, rel) : null, step: 'second look', failures: offs });
  }
  if (bundle) writeJson(path.join(root, bundle, 'target-judge.json'), rec);
}
