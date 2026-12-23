/**
 * harness/playthrough-record.mjs — the record of one playthrough, written by the harness alone:
 * .studio/playthroughs/<id>/ manifest.json, steps.jsonl (each step hashed onto the one before:
 * hash = sha256(previous hash + the step's canonical JSON), so one changed byte breaks the chain at that step), shots/,
 * state/ (the dumps, the checks' own track, kept saves: a blue player may not read it, .claude/hooks/guard-paths.mjs),
 * notes.jsonl and findings/<fid>/ (finding.json, then the bundle: harness/playthrough-film.mjs bundle()).
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { STUDIO_STATE_DIR } from './event.mjs';
import { readJson, writeJson, appendLine } from './fsafe.mjs';
import { canonicalJson } from './hash.mjs';
import { readJsonl, sha256File, stampId } from './helpers.mjs';

export const runsDir = () => path.join(STUDIO_STATE_DIR, 'playthroughs');
export const runDir = (id) => path.join(runsDir(), String(id));
export const stepsFile = (id) => path.join(runDir(id), 'steps.jsonl');
export const manifestFile = (id) => path.join(runDir(id), 'manifest.json');
export const stateDir = (id) => path.join(runDir(id), 'state');
export const shotFile = (id, n) => path.join(runDir(id), 'shots', `${n}.png`);
export const dumpFile = (id, n) => path.join(stateDir(id), `${n}.json`);
export const findingDir = (id, fid) => path.join(runDir(id), 'findings', fid);
export const ID_RE = /^pt-[0-9]{8}-[0-9]{6}-[a-z0-9]{3,8}$/;

export const readManifest = (id) => (ID_RE.test(String(id || '')) ? readJson(manifestFile(id), null) : null);
export const writeManifest = (m) => writeJson(manifestFile(m.id), m);
export const readSteps = (id) => readJsonl(stepsFile(id)).filter(Boolean);
export const readDump = (id, n) => readJson(dumpFile(id, n), null);
export const newId = () => `pt-${stampId()}-${crypto.randomBytes(3).toString('hex')}`;
export const digest = (v) => (v === null || v === undefined ? null : crypto.createHash('sha256').update(canonicalJson(v)).digest('hex'));
const chainHash = (prev, step) =>
  crypto
    .createHash('sha256')
    .update(`${prev || ''}${canonicalJson(step)}`)
    .digest('hex');

const VIEW_TOP = ['fps', 'clock'];
const VIEW_ENTITY = ['screenRect', 'moved'];
const without = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

/** A dump without what differs between two faithful runs (fps, clock, and each entity's screenRect and moved): what is compared. */
export const stateView = (dump) =>
  dump && typeof dump === 'object'
    ? {
        ...without(dump, VIEW_TOP),
        ...(Array.isArray(dump.entities)
          ? { entities: dump.entities.map((e) => (e && typeof e === 'object' ? without(e, VIEW_ENTITY) : e)) }
          : {}),
      }
    : dump;

/** A dump's digest: the same for two faithful runs (stateView). */
export const stateDigest = (dump) => (dump ? digest(stateView(dump)) : null);

/** Open a record: the manifest only. */
export function openRecord(m) {
  fs.mkdirSync(path.join(runDir(m.id), 'shots'), { recursive: true });
  fs.mkdirSync(stateDir(m.id), { recursive: true });
  writeManifest(m);
  return m;
}

/** Append one step, hashed onto the last: the step as written (with n and hash). */
export function appendStep(id, step) {
  const all = readSteps(id);
  const prev = all.at(-1);
  const body = { n: (prev?.n || 0) + 1, at: new Date().toISOString(), ...step };
  if (body.shot && fs.existsSync(path.join(runDir(id), body.shot))) body.shotSha = sha256File(path.join(runDir(id), body.shot));
  const out = { ...body, hash: chainHash(prev?.hash, body) };
  appendLine(stepsFile(id), JSON.stringify(out));
  return out;
}

/** Walk the chain: { ok, steps, hash, broken: n | null, why }. A step that does not parse breaks it too. */
export function verifyChain(id) {
  let lines = [];
  try {
    lines = fs.readFileSync(stepsFile(id), 'utf8').split(/\r?\n/).filter(Boolean);
  } catch {
    /* no steps */
  }
  let prev = null;
  for (let i = 0; i < lines.length; i++) {
    let s;
    try {
      s = JSON.parse(lines[i]);
    } catch {
      return { ok: false, steps: lines.length, hash: prev, broken: i + 1, why: `step ${i + 1} is not JSON` };
    }
    const { hash, ...body } = s;
    if (body.n !== i + 1 || hash !== chainHash(prev, body))
      return { ok: false, steps: lines.length, hash: prev, broken: i + 1, why: `the chain is broken at step ${i + 1}` };
    if (
      body.shot &&
      body.shotSha &&
      fs.existsSync(path.join(runDir(id), body.shot)) &&
      sha256File(path.join(runDir(id), body.shot)) !== body.shotSha
    ) {
      return { ok: false, steps: lines.length, hash: prev, broken: i + 1, why: `the shot of step ${i + 1} changed after it was recorded` };
    }
    prev = hash;
  }
  return { ok: true, steps: lines.length, hash: prev, broken: null, why: '' };
}

/** Every finding of a run, oldest first. */
export function readFindings(id) {
  const dir = path.join(runDir(id), 'findings');
  let names = [];
  try {
    names = fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
  return names.map((f) => readJson(path.join(dir, f, 'finding.json'), null)).filter(Boolean);
}

/** Save one finding (new or changed). */
export function writeFinding(id, f) {
  writeJson(path.join(findingDir(id, f.fid), 'finding.json'), f);
  return f;
}

export function nextFid(id) {
  const n = readFindings(id).length + 1;
  return `f${String(n).padStart(3, '0')}`;
}

export const addNote = (id, step, text) =>
  appendLine(path.join(runDir(id), 'notes.jsonl'), JSON.stringify({ at: new Date().toISOString(), step, text }));
/** Every run, newest first: [manifest]. */
export function listRuns() {
  let names = [];
  try {
    names = fs.readdirSync(runsDir()).filter((n) => ID_RE.test(n));
  } catch {
    return [];
  }
  return names
    .map(readManifest)
    .filter(Boolean)
    .sort((a, b) => String(b.started).localeCompare(String(a.started)));
}

/** `show`: the manifest, the chain's verdict and one line per step and finding. */
export function showText(id) {
  const m = readManifest(id);
  if (!m) return { code: 1, text: `No playthrough ${id}.` };
  const v = verifyChain(id);
  const lines = [
    `${m.id}: ${m.persona} run by ${m.by}, build ${m.build || '?'}, seed ${m.seed}, start ${m.start},` +
      ` ${m.ended ? `ended ${m.ended}` : 'open'}`,
  ];
  lines.push(
    v.ok
      ? `Chain OK over ${v.steps} steps; hash` + ` ${v.hash || 'none'}${m.hash && m.hash !== v.hash ? ' (DIFFERS from the manifest)' : ''}`
      : `CHAIN BROKEN: ${v.why}.`,
  );
  for (const s of readSteps(id))
    lines.push(
      `  ${s.n}. tick ${s.tick ?? '?'}` +
        ` ${s.cmd}${s.args && Object.keys(s.args).length ? ` ${JSON.stringify(s.args)}` : ''}${s.expect ? ` (expected: ${s.expect})` : ''}${s.ok === false ? ` FAILED: ${s.error}` : ''}`,
    );
  for (const f of readFindings(id))
    lines.push(`  ${f.fid} [${f.sev}] ${f.kind} at step ${f.step}:` + ` ${f.title}${f.by === 'harness' ? ' (harness)' : ''}`);
  const bad = !v.ok || (m.hash && m.hash !== v.hash);
  return { code: bad ? 1 : 0, text: lines.join('\n') };
}
