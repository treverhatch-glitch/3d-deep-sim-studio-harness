/**
 * harness/split-plan.mjs — the plan of a split: read and judged before any part exists (`npm run task -- split <ID>
 * --plan <file.json>`; harness/task-checklist.mjs makes the parts). Nothing here writes. The plan file:
 *   { "interface": "<what the parts agree on: names, shapes, files>",
 *     "parts": [{ "title", "scope": ["<glob>"], "after": [<part no.>], "done": "<what is seen or tested>",
 *                 "wiring": ["<shared file>: <what must change>"] }],
 *     "integrator": { "scope": ["<glob>"] } }
 * A part's lane is its scope: folders and files, a glob read as the folder it starts in. runPlanCheck is the one call
 * between "the plan holds together" and "the parts are made": harness/plan-check.mjs reads the plan against the code there.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { normRel } from './helpers.mjs';
import { matchAny } from './merge-lane.mjs';
import { planCheck } from './plan-check.mjs';
import { globsOverlap } from './plan-waves.mjs';

const PLAN_LIMITS = Object.freeze({ fileKb: 64, interface: 3000, title: 120, done: 500, wiring: 160 });
const PLAN_KEYS = ['interface', 'parts', 'integrator'];
const PART_KEYS = ['title', 'scope', 'after', 'done', 'wiring'];
const GLOB = /[*?[\]{}]/;
/** Folders of the studio itself: a split of a task with no lane of its own (the whole game) never reaches them. */
const OWN_FOLDERS = /^(harness|hub|qa|scripts|tools|studio|studio-proposals|\.[^/]*)(\/|$)/i;

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const line = (v) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const said = (v) => String(JSON.stringify(v)).slice(0, 60);

/** One scope entry as the lane it stands for: { lane } or { why } (what is wrong with it). */
function scopeLane(entry) {
  const raw = typeof entry === 'string' ? normRel(entry) : '';
  if (!raw) return { why: `${said(entry)} is not a path` };
  if (/^(\/|~|[a-z]:)/i.test(raw) || raw.split('/').includes('..') || /[\u0000-\u001f]/.test(raw)) {
    return { why: `"${raw}" is not a path inside the project` };
  }
  const segs = path.posix.normalize(raw).split('/');
  const at = segs.findIndex((s) => GLOB.test(s.split('#')[0]));
  const lane = (at < 0 ? segs : segs.slice(0, at)).join('/');
  if (!lane || ['.', 'all', 'none'].includes(lane)) return { why: `"${raw}" is the whole project: name folders or files` };
  if (lane.includes(',')) return { why: `"${raw}" holds a comma: one path an entry` };
  return { lane };
}

/** Is `lane` (a folder or file) inside one of these lane entries? A region (file#symbol) holds only itself. */
function laneInside(lane, entries) {
  return entries.some((e) => {
    if (e === lane) return true;
    if (e.includes('#')) return false;
    const base = e.replace(/\/\*\*(\/\*)?$/, '');
    if (GLOB.test(base)) return matchAny(lane.split('#')[0], [base]);
    const p = lane.split('#')[0];
    return p === base || p.startsWith(`${base}/`);
  });
}

function readScope(list, who, problems) {
  if (!Array.isArray(list) || !list.length) {
    problems.push(`${who} has no scope (the folders and files it may change)`);
    return { scope: [], lanes: [] };
  }
  const lanes = [];
  for (const g of list) {
    const r = scopeLane(g);
    if (r.why) problems.push(`${who}: scope ${r.why}`); else lanes.push(r.lane);
  }
  return { scope: list.map((g) => normRel(g)).filter(Boolean), lanes: [...new Set(lanes)] };
}

const odd = (obj, keys, who) => Object.keys(obj).filter((k) => !keys.includes(k) && !k.startsWith('_'))
  .map((k) => `${who}: "${k}" is not a key (${keys.join(', ')})`);
const tooLong = (text, max, who) => (text.length > max ? [`${who} is ${text.length} characters, over ${max}`] : []);

/** "<shared file>: <what must change>" as { file, text } or { why }. */
function readWiring(entry) {
  const text = line(entry);
  const m = text.match(/^([^:]+):\s*(\S.*)$/);
  const at = m ? scopeLane(m[1]) : null;
  if (!m || at.why || GLOB.test(m[1])) return { why: `wiring ${said(entry)} does not say "<shared file>: <what must change>"` };
  const long = tooLong(text, PLAN_LIMITS.wiring, `wiring "${text.slice(0, 40)}…"`);
  return long.length ? { why: long[0] } : { file: at.lane, text };
}

function readPart(raw, no, count, problems) {
  const who = `part ${no}`;
  const p = isObj(raw) ? raw : {};
  if (!isObj(raw)) problems.push(`${who} is not an object`);
  problems.push(...odd(p, PART_KEYS, who));
  const title = line(p.title);
  const done = line(p.done);
  if (!title) problems.push(`${who} has no title`);
  if (!done) problems.push(`${who} has no done (what is seen or tested when it is finished)`);
  problems.push(...tooLong(title, PLAN_LIMITS.title, `${who}: its title`), ...tooLong(done, PLAN_LIMITS.done, `${who}: its done`));
  const after = [];
  for (const a of p.after === undefined ? [] : [].concat(p.after)) {
    if (!Number.isInteger(a) || a < 1 || a > count) problems.push(`${who}: after ${said(a)} is not a part number (1 to ${count})`);
    else after.push(a);
  }
  const wiring = [];
  if (p.wiring !== undefined && !Array.isArray(p.wiring)) problems.push(`${who}: wiring is not a list`);
  for (const w of Array.isArray(p.wiring) ? p.wiring : []) {
    const r = readWiring(w);
    if (r.why) problems.push(`${who}: ${r.why}`); else wiring.push(r);
  }
  return { no, title, done, after: [...new Set(after)], wiring, ...readScope(p.scope, who, problems) };
}

/** The plan as the harness uses it, and everything wrong with its shape: { plan, problems }. */
function parsePlan(raw) {
  if (!isObj(raw)) return { plan: null, problems: ['the plan is not a JSON object { interface, parts, integrator }'] };
  const problems = odd(raw, PLAN_KEYS, 'the plan');
  const text = typeof raw.interface === 'string' ? raw.interface.trim() : '';
  if (!text) problems.push('the plan has no interface (what the parts agree on: names, shapes, files)');
  problems.push(...tooLong(text, PLAN_LIMITS.interface, 'the interface'));
  const list = Array.isArray(raw.parts) ? raw.parts : [];
  if (!list.length) problems.push('the plan has no parts');
  const parts = list.map((p, i) => readPart(p, i + 1, list.length, problems));
  let integrator = null;
  if (raw.integrator !== undefined && raw.integrator !== null) {
    const it = isObj(raw.integrator) ? raw.integrator : {};
    problems.push(...odd(it, ['scope'], 'the integrator'));
    integrator = readScope(it.scope, 'the integrator', problems);
  }
  return { plan: { interface: text, parts, integrator }, problems };
}

/** The plan in a file: { plan, problems }; a file that cannot be read or is not JSON is a problem too. */
export function readPlanFile(file) {
  try {
    const { fileKb } = PLAN_LIMITS;
    if (fs.statSync(file).size > fileKb * 1024) return { plan: null, problems: [`${file} is over ${fileKb} KB`] };
    return parsePlan(JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')));
  } catch (err) {
    return { plan: null, problems: [`${file} could not be read as a plan: ${err.message}`] };
  }
}

/** For each part number, every part it waits for, through the others too: Map(no -> Set(no)). */
function waitsOf(parts) {
  const direct = new Map(parts.map((p) => [p.no, p.after]));
  const all = new Map();
  for (const p of parts) {
    const seen = new Set();
    const todo = [...p.after];
    while (todo.length) {
      const n = todo.pop();
      if (!seen.has(n)) { seen.add(n); todo.push(...(direct.get(n) || [])); }
    }
    all.set(p.no, seen);
  }
  return all;
}

/** The first two lanes that can name one file, read without case (the studio also runs where paths have none), or null. */
function meet(A, B) {
  const same = (a, b) => globsOverlap(a.toLowerCase(), b.toLowerCase());
  for (const a of A) for (const b of B) if (same(a, b)) return a === b ? a : `${a} and ${b}`;
  return null;
}

/**
 * What stops this plan, all at once ([] = it holds). lane: the parent's entries ([] = the whole game); engine: the task
 * works in an engine's own repository, where the studio's folder names mean nothing.
 */
export function judgePlan(plan, { lane = [], engine = false, maxParts, requireIntegrator }) {
  const out = [];
  const { parts, integrator } = plan;
  if (parts.length > maxParts) out.push(`${parts.length} parts, over split.maxParts (${maxParts})`);
  if (requireIntegrator && !integrator) out.push('the plan has no integrator: name its scope (split.requireIntegrator)');
  const whole = !lane.length || lane.some((e) => ['all', '.', 'none'].includes(e));
  const outside = (l) => (whole ? !engine && OWN_FOLDERS.test(l) : !laneInside(l, lane));
  const named = whole ? 'the game (the parent has no lane; a studio folder needs one)' : `the parent's lane (${lane.join(', ')})`;
  const holders = [...parts.map((p) => [`part ${p.no}`, p.lanes]), ['the integrator', integrator?.lanes || []]];
  for (const [who, lanes] of holders) for (const l of lanes.filter(outside)) out.push(`${who}: ${l} is outside ${named}`);
  const waits = waitsOf(parts);
  const loop = parts.filter((p) => waits.get(p.no).has(p.no)).map((p) => p.no);
  if (loop.length > 1) out.push(`parts ${loop.join(', ')} wait for each other (after)`);
  else if (loop.length) out.push(`part ${loop[0]} waits for itself (after)`);
  for (const a of parts) {
    for (const b of parts.slice(a.no)) {
      const hit = waits.get(a.no).has(b.no) || waits.get(b.no).has(a.no) ? null : meet(a.lanes, b.lanes);
      const fix = 'give it to one, put one after the other, or leave it to the integrator';
      if (hit) out.push(`parts ${a.no} and ${b.no} can run together and both hold ${hit}: ${fix}`);
    }
    for (const w of a.wiring.filter((x) => !laneInside(x.file, integrator?.lanes || []))) {
      const why = integrator ? 'the integrator\'s scope does not cover' : 'needs an integrator';
      out.push(`part ${a.no}: wiring names ${w.file}, which ${why}`);
    }
  }
  return out;
}

/** The part numbers in the order the parts are made: a part comes after everything it waits for. */
export function partOrder(parts) {
  const waits = waitsOf(parts);
  return [...parts].sort((a, b) => waits.get(a.no).size - waits.get(b.no).size || a.no - b.no).map((p) => p.no);
}

/** One plan, one name: the same plan gives the same hash whatever its spacing or key order. */
export function planHash(plan) {
  const parts = plan.parts.map((p) => [p.title, p.scope, p.after, p.done, p.wiring.map((w) => w.text)]);
  const text = JSON.stringify([plan.interface, parts, plan.integrator?.scope || null]);
  return crypto.createHash('sha256').update(text).digest('hex').slice(0, 16);
}

/**
 * The plan's content, checked once the mechanical refusals passed and before a part exists. input: { id, task, lane,
 * engine, plan, hash, by }. A check answers { go, status, why?, blockers?: [text], integratorItems?: [text], partNotes?:
 * { <part no.>: [text] } }; go false makes no part. One that throws or answers something else never stops a split.
 */
export async function runPlanCheck(input, check = planCheck) {
  let r;
  try { r = await check(input); } catch (err) { r = { go: true, status: 'not checked', why: `the check failed: ${err.message}` }; }
  const read = typeof r?.go === 'boolean' && line(r.status);
  if (!read) r = { go: true, status: 'not checked', why: 'the check gave no answer that can be read' };
  const texts = (v) => (Array.isArray(v) ? v.map(line).filter(Boolean) : []);
  const notes = Object.entries(isObj(r.partNotes) ? r.partNotes : {}).map(([k, v]) => [k, texts(v)]);
  return { go: r.go, status: line(r.status), why: line(r.why).slice(0, 300), hash: input.hash,
    blockers: texts(r.blockers), integratorItems: texts(r.integratorItems), partNotes: Object.fromEntries(notes) };
}

/** The check as the parent task keeps it (its hold's planCheck). */
export const planCheckRecord = (c, { by, at }) => ({ status: c.status, ...(c.why ? { why: c.why } : {}), hash: c.hash, by, at,
  ...(c.blockers.length ? { blockers: c.blockers.slice(0, 12) } : {}) });

/** The integrator's checklist: every part's wiring by part, then `more`, then the proof of the whole. */
export const integratorItems = (plan, { more = [], proof }) => [
  ...plan.parts.flatMap((p) => p.wiring.map((w) => `From part ${p.no}: ${w.text}`)), ...more, proof];
