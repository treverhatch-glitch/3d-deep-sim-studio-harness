#!/usr/bin/env node
/**
 * harness/land-results.mjs — what an after-land step measured, kept and compared (3.10).
 * A step may write a results file: { scores: { view: { score, parts, artefacts } }, asserts: [{ name, pass, why }],
 * metrics: { name: { value, unit } } }. This module reads it, keeps every run in
 * .studio/engine/<x>-after-land/<step>/history.jsonl (the last historyKeep lines), finds drops against the run before
 * and against budgets, and prints the history: npm run engine -- land-results [--engine x] [--step s] [--view v].
 * It runs no model and rolls nothing back: a drop is one alert after the landing.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { REPO_ROOT } from './event.mjs';

const LAST_SHOWN = 10;
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const num = (n) => String(Math.round(n * 100) / 100);
const change = (d) => (d > 0 ? `+${num(d)}` : num(d));
export const historyFile = (root, engine, step) => path.join(root, '.studio', 'engine', `${engine}-after-land`, step, 'history.jsonl');

/** The results file: { none: true } (not there), { ok: true, data } (cleaned) or { bad: "<why>" }. */
export function readResults(file) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8').replace(/^﻿/, ''); } catch { return { none: true }; }
  let j;
  try { j = JSON.parse(raw); } catch (e) { return { bad: `not valid JSON (${String(e.message).slice(0, 80)})` }; }
  if (!isObj(j)) return { bad: 'the top level is not an object' };
  const data = { scores: {}, asserts: [], metrics: {} };
  if (j.scores !== undefined) {
    if (!isObj(j.scores)) return { bad: '"scores" is not an object' };
    for (const [view, s] of Object.entries(j.scores)) {
      if (!isObj(s) || !isNum(s.score) || s.score < 0 || s.score > 100) return { bad: `score of "${view}" is not a number from 0 to 100` };
      const parts = {};
      for (const [k, v] of Object.entries(isObj(s.parts) ? s.parts : {})) if (isNum(v)) parts[k] = v;
      data.scores[view] = { score: s.score, parts, artefacts: Array.isArray(s.artefacts) ? s.artefacts.map(String) : [] };
    }
  }
  if (j.asserts !== undefined) {
    if (!Array.isArray(j.asserts)) return { bad: '"asserts" is not a list' };
    for (const a of j.asserts) {
      if (!isObj(a) || typeof a.name !== 'string' || typeof a.pass !== 'boolean') return { bad: 'an assert needs a "name" and a true or false "pass"' };
      data.asserts.push({ name: a.name, pass: a.pass, why: typeof a.why === 'string' ? a.why : '' });
    }
  }
  if (j.metrics !== undefined) {
    if (!isObj(j.metrics)) return { bad: '"metrics" is not an object' };
    for (const [name, m] of Object.entries(j.metrics)) {
      if (!isObj(m) || !isNum(m.value)) return { bad: `metric "${name}" needs a number "value"` };
      data.metrics[name] = { value: m.value, unit: typeof m.unit === 'string' ? m.unit : '' };
    }
  }
  return { ok: true, data };
}

/** Every run kept for a step, oldest first. A line that does not parse is skipped. */
export function readHistory(root, engine, step) {
  let text = '';
  try { text = fs.readFileSync(historyFile(root, engine, step), 'utf8'); } catch { return []; }
  return text.split(/\r?\n/).flatMap((l) => { try { const j = l.trim() ? JSON.parse(l) : null; return isObj(j) ? [j] : []; } catch { return []; } });
}

/** Append one run, keep the last `keep` lines. */
export function appendHistory(root, engine, step, entry, keep = 200) {
  const f = historyFile(root, engine, step);
  const lines = [...readHistory(root, engine, step), entry].slice(-Math.max(1, keep)).map((e) => JSON.stringify(e));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, `${lines.join('\n')}\n`);
}

/**
 * What dropped: a list of plain sentences, empty when nothing did. prev is the run before (or null).
 * alert: { scoreDrop, newArtefacts, assertFail }; budgets: { metric: { max } | { maxRise } }.
 */
export function findDrops({ prev, cur, alert = {}, budgets = {} }) {
  const out = [];
  for (const [view, s] of Object.entries(cur.scores || {})) {
    const p = prev?.scores?.[view];
    if (alert.scoreDrop > 0 && p && p.score - s.score > alert.scoreDrop) out.push(`${view} score fell from ${num(p.score)} to ${num(s.score)} (${change(s.score - p.score)}; the limit is ${alert.scoreDrop})`);
    if (alert.newArtefacts && prev) {
      const fresh = (s.artefacts || []).filter((a) => !(p?.artefacts || []).includes(a));
      if (fresh.length) out.push(`${view} shows ${fresh.length > 1 ? 'new artefacts' : 'a new artefact'}: ${fresh.slice(0, 5).join(', ')}`);
    }
  }
  if (alert.assertFail) for (const a of (cur.asserts || []).filter((x) => !x.pass).slice(0, 8)) out.push(`assert failed: ${a.name}${a.why ? ` (${a.why})` : ''}`);
  for (const [name, b] of Object.entries(budgets || {})) {
    const m = cur.metrics?.[name];
    if (!m || !isObj(b)) continue;
    const u = m.unit ? ` ${m.unit}` : '';
    if (isNum(b.max) && m.value > b.max) out.push(`${name} is ${num(m.value)}${u}, over its budget of ${num(b.max)}${u}`);
    const was = prev?.metrics?.[name];
    if (isNum(b.maxRise) && was && m.value - was.value > b.maxRise) out.push(`${name} rose from ${num(was.value)} to ${num(m.value)}${u} (${change(m.value - was.value)}; the limit is +${num(b.maxRise)})`);
  }
  return out;
}

/** A few words for one run against the one before: "showcase 78 (-4), 12 of 12 asserts, frame 14.2 ms". '' when empty. */
export function resultLine(cur, prev) {
  const bits = [];
  const views = Object.entries(cur.scores || {});
  for (const [v, s] of views.slice(0, 2)) bits.push(`${v} ${num(s.score)}${prev?.scores?.[v] ? ` (${change(s.score - prev.scores[v].score)})` : ''}`);
  if (views.length > 2) bits.push(`${views.length - 2} more view(s)`);
  if (cur.asserts?.length) bits.push(`${cur.asserts.filter((a) => a.pass).length} of ${cur.asserts.length} asserts`);
  for (const [n, m] of Object.entries(cur.metrics || {}).slice(0, 2)) bits.push(`${n} ${num(m.value)}${m.unit ? ` ${m.unit}` : ''}`);
  return bits.join(', ');
}

/** The lines for a post's text: scores, failed asserts, metrics, each against the run before. */
export function postLines(cur, prev) {
  const out = [];
  const views = Object.entries(cur.scores || {});
  if (views.length) out.push(`Scores: ${views.slice(0, 12).map(([v, s]) => `${v} ${num(s.score)}${prev?.scores?.[v] ? ` (${change(s.score - prev.scores[v].score)})` : ''}`).join(' | ')}`);
  if (cur.asserts?.length) {
    const bad = cur.asserts.filter((a) => !a.pass);
    out.push(`Asserts: ${cur.asserts.length - bad.length} of ${cur.asserts.length} passed${bad.length ? `. Failed: ${bad.slice(0, 6).map((a) => `${a.name}${a.why ? ` (${a.why})` : ''}`).join('; ')}` : ''}`);
  }
  const ms = Object.entries(cur.metrics || {});
  if (ms.length) out.push(`Metrics: ${ms.slice(0, 12).map(([n, m]) => `${n} ${num(m.value)}${m.unit ? ` ${m.unit}` : ''}${prev?.metrics?.[n] ? ` (${change(m.value - prev.metrics[n].value)})` : ''}`).join(' | ')}`);
  return out;
}

/** The table for one step's history: the last runs, each with its change from the run before. */
export function historyTable(runs, { view = '' } = {}) {
  const shown = runs.slice(-LAST_SHOWN);
  const first = runs.length - shown.length;
  const views = [...new Set(shown.flatMap((r) => Object.keys(r.scores || {})))].filter((v) => !view || v === view);
  const metrics = view ? [] : [...new Set(shown.flatMap((r) => Object.keys(r.metrics || {})))];
  const unit = (n) => shown.map((r) => r.metrics?.[n]?.unit).find(Boolean);
  const head = ['train', 'when', ...views, ...(view ? [] : ['asserts']), ...metrics.map((n) => `${n}${unit(n) ? ` (${unit(n)})` : ''}`)];
  const cell = (v, was) => (v === undefined ? '-' : `${num(v)}${was !== undefined ? ` (${change(v - was)})` : ''}`);
  const rows = shown.map((r, i) => {
    const p = runs[first + i - 1];
    return [String(r.train || '?'), String(r.at || '').slice(0, 16).replace('T', ' '),
      ...views.map((v) => cell(r.scores?.[v]?.score, p?.scores?.[v]?.score)),
      ...(view ? [] : [r.asserts?.length ? `${r.asserts.filter((a) => a.pass).length}/${r.asserts.length}` : '-']),
      ...metrics.map((n) => cell(r.metrics?.[n]?.value, p?.metrics?.[n]?.value))];
  });
  const w = head.map((h, c) => Math.max(h.length, ...rows.map((r) => r[c].length)));
  const line = (r) => r.map((x, c) => x.padEnd(w[c])).join('  ').trimEnd();
  return [line(head), ...rows.map(line)].join('\n');
}

/** The table text for every step with a history under root (filters: engine, step, view). */
export function landResultsText(root, { engine = '', step = '', view = '' } = {}) {
  const base = path.join(root, '.studio', 'engine');
  let engines = [];
  try { engines = fs.readdirSync(base).filter((d) => d.endsWith('-after-land')).map((d) => d.slice(0, -'-after-land'.length)).filter((e) => !engine || e === engine); } catch { /* none */ }
  const blocks = [];
  for (const e of engines.sort()) {
    let steps = [];
    try { steps = fs.readdirSync(path.join(base, `${e}-after-land`), { withFileTypes: true }).filter((d) => d.isDirectory() && (!step || d.name === step)).map((d) => d.name); } catch { /* none */ }
    for (const s of steps.sort()) { const runs = readHistory(root, e, s); if (runs.length) blocks.push(`${e} / ${s}\n${historyTable(runs, { view })}`); }
  }
  return blocks.length ? blocks.join('\n\n') : 'No after-land results yet. A step writes them when it has "results" or "judge" set (docs/ENGINE-TRACKS.md).';
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  const get = (k) => (argv.includes(`--${k}`) ? String(argv[argv.indexOf(`--${k}`) + 1] || '') : '');
  console.log(landResultsText(get('root') ? path.resolve(get('root')) : REPO_ROOT, { engine: get('engine'), step: get('step'), view: get('view') }));
}
