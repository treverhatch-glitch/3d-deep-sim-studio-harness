/**
 * harness/visual-rubric.mjs — six fields, 0 to 5, for the frames of a visual tour (.studio/visual-report.json).
 *   measureFrame(png)   what the pixels say: magenta, black, blown out, colours, detail per tile
 *   frameProblems       the hard fails: an error-shader or black frame, or a tour whose frames are all the same picture
 *   gradeTour           the report; a field nothing measured has score null and says why: it is never a pass
 *   fileFixTasks        one board task per failing field or smoke check, with the preset, picture, score and figures
 * It costs nothing and asks no model. The judge of the final build is harness/land-judge.mjs; its answer is only quoted
 * here. Settings: studio/game.json visual.rubric { minScore (3.5), tonedMagentaMaxPct (0.1) }.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from './event.mjs';
import { writeJson } from './fsafe.mjs';
import { slash } from './helpers.mjs';
import { decodePng } from './png.mjs';

export const FIELDS = Object.freeze(['silhouetteReadability', 'paletteLightingFidelity', 'uiHudLegibility', 'framingCameraBounds',
  'artifactAbsence', 'motionStateCoherence']);
export const RUBRIC_DEFAULTS = Object.freeze({ minScore: 3.5, tonedMagentaMaxPct: 0.1 });
export const REPORT_REL = path.join('.studio', 'visual-report.json');
const COLS = 16;
const ROWS = 9;
const UI_PRESET = /(^|[-_])(ui|hud|menus?)([-_]|$)/i;
const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const r3 = (n) => Math.round(n * 1000) / 1000;
const clamp5 = (n) => Math.round(Math.max(0, Math.min(5, n)) * 100) / 100;

/** The rubric's settings; a value the config check refuses falls back to its default. */
export function rubricConfig(cfg = {}) {
  const o = isObj(cfg) ? cfg : {};
  const pick = (k, max) => (typeof o[k] === 'number' && o[k] >= 0 && o[k] <= max ? o[k] : RUBRIC_DEFAULTS[k]);
  return { minScore: pick('minScore', 5), tonedMagentaMaxPct: pick('tonedMagentaMaxPct', 100) };
}

/**
 * The facts of one PNG. magentaPct: the pure error-shader colour; tonedPct: the same hue after tone mapping (strong red
 * and blue, little green). hist: 64 colour shares; tiles: 16 x 9 cells of { mean, std } of brightness.
 */
export function measureFrame(buf) {
  const { width, height, rgba } = decodePng(buf);
  const n = width * height;
  const count = { pure: 0, toned: 0, dark: 0, blown: 0 };
  const hist = new Array(64).fill(0);
  const fine = new Map();
  const cells = Array.from({ length: COLS * ROWS }, () => ({ n: 0, sum: 0, sq: 0 }));
  for (let i = 0; i < n; i += 1) {
    const [r, g, b] = [rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]];
    if (r >= 250 && g <= 5 && b >= 250) count.pure += 1;
    if (Math.min(r, b) >= 200 && g <= 0.35 * Math.min(r, b) && Math.abs(r - b) <= 40) count.toned += 1;
    if (r <= 8 && g <= 8 && b <= 8) count.dark += 1;
    if (r >= 250 && g >= 250 && b >= 250) count.blown += 1;
    hist[((r >> 6) << 4) | ((g >> 6) << 2) | (b >> 6)] += 1;
    const bin = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
    fine.set(bin, (fine.get(bin) || 0) + 1);
    const c = cells[Math.floor((Math.floor(i / width) * ROWS) / height) * COLS + Math.floor(((i % width) * COLS) / width)];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    c.n += 1; c.sum += luma; c.sq += luma * luma;
  }
  const spread = (c) => Math.sqrt(Math.max(0, c.sq / c.n - (c.sum / c.n) ** 2));
  const all = cells.reduce((a, c) => ({ n: a.n + c.n, sum: a.sum + c.sum, sq: a.sq + c.sq }), { n: 0, sum: 0, sq: 0 });
  const pct = (x) => r3((x / n) * 100);
  return {
    width, height, magentaPct: count.pure ? Math.max(0.001, pct(count.pure)) : 0, tonedPct: pct(count.toned), darkPct: pct(count.dark),
    blownPct: pct(count.blown), colours: fine.size, largestPct: pct(Math.max(...fine.values())), hist: hist.map((x) => r3(x / n)),
    mean: r3(all.sum / all.n), std: r3(spread(all)), tiles: cells.filter((c) => c.n).map((c) => ({ mean: c.sum / c.n, std: spread(c) })),
    hash: crypto.createHash('sha1').update(rgba).digest('hex'),
  };
}

/** The mean change of brightness per tile between two frames; a different size counts as a change. */
const change = (a, b) => (a.tiles.length !== b.tiles.length ? 255
  : r3(a.tiles.reduce((s, t, i) => s + Math.abs(t.mean - b.tiles[i].mean), 0) / a.tiles.length));

/** A 2D camera stands still, so the same picture twice says nothing there; in 3D every preset is another view or light. */
const allSame = (frames) => frames.length > 1 && new Set(frames.map((f) => f.facts.hash)).size === 1;

/** The hard fails: [{ preset, field, why }]. frames: [{ preset, file, framesAdvanced, facts }]. */
export function frameProblems(frames, { dimension = '3d', rubric = {} } = {}) {
  const { tonedMagentaMaxPct } = rubricConfig(rubric);
  const out = [];
  for (const { preset, facts: f, framesAdvanced } of frames) {
    const bad = (field, why) => out.push({ preset, field, why: `preset ${preset}: ${why}` });
    if (f.magentaPct > 0) bad('artifactAbsence', `error-shader magenta on ${f.magentaPct}% of the frame (none is allowed)`);
    else if (f.tonedPct > tonedMagentaMaxPct) {
      bad('artifactAbsence', `tone-mapped magenta on ${f.tonedPct}% of the frame (at most ${tonedMagentaMaxPct}%)`);
    }
    if (f.darkPct >= 99) bad('artifactAbsence', `a black frame (${f.darkPct}% black)`);
    if (framesAdvanced !== undefined && !(framesAdvanced > 0)) bad('motionStateCoherence', 'no frame was advanced before the picture');
  }
  if (dimension === '3d' && allSame(frames)) {
    const why = `a frozen render: all ${frames.length} presets show the same picture`;
    out.push({ preset: frames[0].preset, field: 'motionStateCoherence', why });
  }
  return out;
}

// ---------- the six fields: each gives { score 0-5 or null, why, metrics } ----------

function silhouette({ facts: f }) {
  const contrast = r3(f.std / (f.mean + 8));
  const metrics = { contrast, std: f.std, mean: f.mean };
  return { score: clamp5((contrast / 0.1) * 5), why: `relative contrast ${contrast} (0.1 is full marks)`, metrics };
}

function palette({ preset, facts: f }, { style, dimension }) {
  const metrics = { blownPct: f.blownPct, colours: f.colours };
  if (f.blownPct > 35) return { score: 0, why: `blown out: ${f.blownPct}% of the frame is white`, metrics };
  if (dimension === '3d' && f.colours < 8) return { score: 1, why: `flat, unlit colours: ${f.colours} in the whole frame`, metrics };
  if (!style.length) return { score: 5, why: 'exposure is sound; not compared: no locked style frame could be read', metrics };
  const alike = (s) => r3(s.facts.hist.reduce((sum, x, i) => sum + Math.min(x, f.hist[i]), 0));
  const best = style.map((s) => ({ id: s.id, like: alike(s) })).sort((a, b) => (b.id === preset) - (a.id === preset) || b.like - a.like)[0];
  const why = `${Math.round(best.like * 100)}% of the colours of style frame ${best.id} (40% is full marks)`;
  return { score: clamp5((best.like / 0.4) * 5), why, metrics: { ...metrics, styleFrame: best.id, histogramOverlap: best.like } };
}

const meet = (a, b) => Math.max(0, Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]))
  * Math.max(0, Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]));

/** From the player's own list of what is on the screen (the smoke run's `ui` answer), else not measured. */
function hud({ preset }, { ui }) {
  if (!UI_PRESET.test(preset)) return { score: null, why: 'not a UI preset', metrics: {} };
  const rects = (ui?.buttons || []).filter((b) => Array.isArray(b?.rect) && b.rect.length === 4 && b.rect.every(Number.isFinite));
  if (!rects.length || !(ui.screen?.w > 0)) return { score: null, why: 'not measured: no player listed its buttons', metrics: {} };
  const out = rects.filter(({ rect: [x, y, w, h] }) => x < 0 || y < 0 || x + w > ui.screen.w || y + h > ui.screen.h).map((b) => b.name);
  const pairs = rects.flatMap((a, i) => rects.slice(i + 1).filter((b) => meet(a.rect, b.rect) > 0.25 * Math.min(a.rect[2] * a.rect[3],
    b.rect[2] * b.rect[3])).map((b) => `${a.name} and ${b.name}`));
  const why = [...out.map((n) => `${n} leaves the screen`), ...pairs.map((p) => `${p} overlap`)];
  const fine = `${rects.length} button(s), none overlaps or leaves the screen`;
  return { score: clamp5(5 - 2 * why.length), why: why.slice(0, 5).join('; ') || fine,
    metrics: { buttons: rects.length, offScreen: out.length, overlaps: pairs.length } };
}

function framing({ facts: f }, { dimension }) {
  const mid = f.tiles.filter((_, i) => i % COLS >= COLS / 4 && i % COLS < (COLS * 3) / 4 && i >= 2 * COLS && i < 7 * COLS);
  const detailPct = r3((mid.filter((t) => t.std > 3).length / Math.max(1, mid.length)) * 100);
  const metrics = { centreDetailPct: detailPct, largestColourPct: f.largestPct };
  if (dimension === '3d' && f.largestPct > 90) {
    return { score: 1, why: `one colour fills ${f.largestPct}% of the frame: an empty view`, metrics };
  }
  const why = `${detailPct}% of the middle of the frame shows detail (15% is full marks)`;
  return { score: clamp5((detailPct / 15) * 5), why, metrics };
}

const artifacts = ({ facts: f }) => ({ score: 5, why: 'no error-shader or black pixel area (clipping and z-fighting need the judge)',
  metrics: { magentaPct: f.magentaPct, tonedPct: f.tonedPct, darkPct: f.darkPct } });

function motion(frame, { frames }) {
  const others = frames.filter((x) => x !== frame);
  if (!others.length) return { score: null, why: 'not measured: one frame shows no change', metrics: {} };
  const delta = Math.max(...others.map((x) => change(frame.facts, x.facts)));
  const metrics = { framesAdvanced: frame.framesAdvanced ?? null, largestChange: delta };
  return delta > 0 ? { score: 5, why: `the picture changes over the tour (up to ${delta} per tile)`, metrics }
    : { score: 3.5, why: 'no change between the frames of this camera', metrics };
}

const GRADERS = { silhouetteReadability: silhouette, paletteLightingFidelity: palette, uiHudLegibility: hud, framingCameraBounds: framing,
  artifactAbsence: artifacts, motionStateCoherence: motion };

/** The worst measured preset of each field: { score, preset, why, metrics, ok }. */
function worst(presets, field, minScore) {
  const rows = presets.map((p) => ({ preset: p.preset, file: p.file, ...p.scores[field] }));
  const low = rows.filter((x) => x.score !== null).sort((a, b) => a.score - b.score)[0];
  if (low) return { ...low, ok: low.score >= minScore };
  const why = rows.find((x) => /^not measured/.test(x.why))?.why || 'not measured: the tour has no preset for it';
  return { score: null, ok: null, preset: null, file: null, why, metrics: {} };
}

/** The report of a tour. meta: { engine, commit, train, judge }; style: [{ id, facts }]; ui: the player's `ui` answer. */
export function gradeTour({ frames, dimension = '3d', style = [], ui = null, rubric = {}, meta = {} }) {
  const { minScore } = rubricConfig(rubric);
  const hardFails = frameProblems(frames, { dimension, rubric });
  const presets = frames.map((f) => ({ preset: f.preset, file: f.file, scores: Object.fromEntries(FIELDS.map((k) => {
    const hard = hardFails.find((h) => h.field === k && h.preset === f.preset);
    const s = GRADERS[k](f, { frames, dimension, style, ui });
    return [k, hard ? { ...s, score: 0, why: hard.why } : s];
  })) }));
  const fields = Object.fromEntries(FIELDS.map((k) => [k, worst(presets, k, minScore)]));
  const failed = FIELDS.filter((k) => fields[k].ok === false);
  return { schemaVersion: 1, engine: '', commit: '', train: '', judge: null, ...meta, at: new Date().toISOString(), dimension, minScore,
    ok: frames.length > 0 && !hardFails.length && !failed.length, hardFails, failed, fields, presets };
}

/** What is wrong with a report's shape: [text]. */
export function reportProblems(r) {
  if (!isObj(r) || r.schemaVersion !== 1) return ['not a visual report (schemaVersion 1)'];
  const out = [];
  if (typeof r.ok !== 'boolean') out.push('ok is not true or false');
  if (!Array.isArray(r.hardFails) || !Array.isArray(r.presets)) out.push('hardFails and presets are lists');
  const good = (s) => isObj(s) && typeof s.why === 'string' && s.why && (s.score === null || (s.score >= 0 && s.score <= 5));
  const six = (o, at) => {
    if (Object.keys(o || {}).sort().join() !== [...FIELDS].sort().join()) out.push(`${at} does not hold the six fields`);
    else for (const k of FIELDS) if (!good(o[k])) out.push(`${at}.${k} needs a score from 0 to 5 (or null) and a why`);
  };
  six(r.fields, 'fields');
  for (const p of Array.isArray(r.presets) ? r.presets : []) six(p?.scores, `preset ${p?.preset}`);
  return out;
}

/** The PNG files that can be read, measured: [{ id, facts }]; the others are named in `skipped`. */
export function measureStyle(root, frames = []) {
  const skipped = [];
  const style = frames.flatMap((f) => {
    const id = f.shotId || path.basename(String(f.file || ''), path.extname(String(f.file || '')));
    try { return [{ id, facts: measureFrame(fs.readFileSync(path.resolve(root, f.file))) }]; } catch (err) {
      skipped.push(`${f.file}: ${err.message}`);
      return [];
    }
  });
  return { style, skipped };
}

export function writeReport(root, report) {
  const bad = reportProblems(report);
  if (bad.length) throw new Error(`the visual report is malformed: ${bad.slice(0, 3).join('; ')}`);
  const file = path.join(root, REPORT_REL);
  writeJson(file, report);
  return file;
}

// ---------- fix tasks ----------

/** The fixes a run asks for: [{ title, why, visualFix }]; a title names no train, so the board sees a repeat as the same task. */
export function fixesOf({ report = null, smoke = null, train = '' }) {
  const shots = (report?.failed || []).map((k) => ({ field: k, ...report.fields[k] })).map((f) => ({
    title: `Bug: visual QA: ${f.field} fails on preset ${f.preset}`, why: f.why,
    visualFix: { train, preset: f.preset, field: f.field, score: f.score, minScore: report.minScore, shot: slash(f.file || ''),
      metrics: f.metrics },
  }));
  const red = smoke?.kind === 'refused' ? [] : (smoke?.checks || []).filter((c) => c.ok === false);
  return [...shots, ...red.map((c) => ({ title: `Bug: player smoke: the ${c.id} check fails`, why: c.why,
    visualFix: { train, preset: null, field: `smoke.${c.id}`, score: null, shot: '', log: slash(smoke.logPath || ''),
      metrics: smoke.metrics || {} } }))];
}

/**
 * Files the fixes on the board of `root`: { filed: [{ id, title, duplicate }], notFiled: [text] }. The board is the one of
 * the checkout that runs this, so for any other root nothing is filed and that is said.
 */
export async function fileFixTasks({ root, engine, fixes, deps = {} }) {
  const out = { filed: [], notFiled: [] };
  if (!fixes.length) return out;
  if (!deps.addTask && path.resolve(root) !== path.resolve(REPO_ROOT)) {
    return { ...out, notFiled: [`${slash(root)} is not this checkout's board`] };
  }
  for (const f of fixes) {
    try {
      const addTask = deps.addTask || (await import('./task.mjs')).addTask;
      const t = addTask({ title: f.title, role: 'engine-porter', priority: 'P1', agent: 'visual-qa',
        meta: { type: 'bug', promoted: true, origin: 'harness', track: `engine:${engine}`, why: f.why, visualFix: f.visualFix } });
      if (t?.id && !t.error) out.filed.push({ id: t.id, title: f.title, duplicate: Boolean(t.duplicate) });
      else out.notFiled.push(`${f.title}: ${t?.message || t?.error || 'no board here'}`);
    } catch (err) { out.notFiled.push(`${f.title}: ${err.message}`); }
  }
  return out;
}
