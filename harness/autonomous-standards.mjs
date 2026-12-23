#!/usr/bin/env node
/**
 * harness/autonomous-standards.mjs: the standing checklist of everything the harness does by itself, bound to the event
 * that fires it, so the next game inherits every standard behaviour. The registry is harness/autonomous-standards.json.
 * An entry is "autonomous" only when its behaviour is wired to its event in harness code and a selftest unit proves it;
 * a "P0_gap" entry names what is missing and the exact next step. Nothing here is game-specific.
 *   node harness/autonomous-standards.mjs check            (validate the registry; exit 1 with the problems)
 *   node harness/autonomous-standards.mjs render [--write]  (print docs/AUTONOMOUS-STANDARDS.md; --write saves it)
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from './is-main.mjs';

const FILE = fileURLToPath(import.meta.url);
const DEFAULT_ROOT = path.resolve(path.dirname(FILE), '..');
const REGISTRY_REL = path.join('harness', 'autonomous-standards.json');
const DOC_REL = path.join('docs', 'AUTONOMOUS-STANDARDS.md');
const STATUSES = ['autonomous', 'P0_gap'];
const ID_RE = /^AS-\d{2,}$/;
const ISO_UTC_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;
const EVIDENCE_RE = /^selftest:([A-Za-z0-9-]+)$/;
const CODE_RE = /^harness\/((?:[A-Za-z0-9_-]+\/)?[A-Za-z0-9_.-]+\.mjs)#([A-Za-z_$][\w$]*)$/;
const REQUIRED = ['id', 'name', 'triggerEvent', 'codeLocation', 'contractVersion', 'status', 'lastVerifiedAt', 'evidence'];

/** Reads the registry JSON of a tree (default: this tree). Throws when the file is missing or not JSON. */
export function readRegistry(root = DEFAULT_ROOT) {
  return JSON.parse(fs.readFileSync(path.join(root, REGISTRY_REL), 'utf8'));
}

const isPosInt = (v) => Number.isInteger(v) && v > 0;
const nonEmpty = (v) => typeof v === 'string' && v.trim().length > 0;

/** Does the file text export the name (function, async function, const, let, var, class, or an export list)? */
function exportsName(text, name) {
  const decl = new RegExp(`export\\s+(async\\s+)?(function|const|let|var|class)\\s+${name}\\b`);
  if (decl.test(text)) return true;
  for (const m of text.matchAll(/export\s*\{([^}]*)\}/g)) {
    if (m[1].split(',').some((part) => part.trim().split(/\s+as\s+/).pop() === name)) return true;
  }
  return false;
}

/** The GitHub-style slug of a heading, for an anchor such as README.md#asset-import. */
const slug = (heading) => heading.trim().toLowerCase().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-');

function checkCodeLocation(root, loc, entryLabel, problems) {
  const m = CODE_RE.exec(loc);
  if (!m) return false;
  const file = path.join(root, 'harness', m[1]);
  if (!fs.existsSync(file)) {
    problems.push(`${entryLabel}: codeLocation ${loc} names a file that does not exist`);
    return true;
  }
  if (!exportsName(fs.readFileSync(file, 'utf8'), m[2])) {
    problems.push(`${entryLabel}: codeLocation ${loc} names an export that ${m[1]} does not export`);
  }
  return true;
}

function checkOtherLocation(root, loc, entryLabel, problems) {
  const [rel, anchor] = loc.split('#');
  const file = path.join(root, rel || '');
  if (!rel || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    problems.push(`${entryLabel}: codeLocation ${loc} names a file that does not exist`);
    return;
  }
  if (anchor) {
    const heads = fs.readFileSync(file, 'utf8').split(/\r?\n/)
      .filter((l) => /^#+\s/.test(l))
      .map((l) => slug(l.replace(/^#+\s/, '')));
    if (!heads.includes(anchor)) problems.push(`${entryLabel}: codeLocation ${loc} has no heading for #${anchor}`);
  }
}

function checkEvidence(root, evidence, entryLabel, problems) {
  const m = EVIDENCE_RE.exec(evidence);
  if (!m) {
    problems.push(`${entryLabel}: evidence must be "selftest:<unit>", got ${JSON.stringify(evidence)}`);
    return;
  }
  const file = path.join(root, 'qa', `selftest-${m[1]}.mjs`);
  if (!fs.existsSync(file)) problems.push(`${entryLabel}: evidence ${evidence} has no qa/selftest-${m[1]}.mjs`);
}

/**
 * Validates a registry object against the tree at root. Returns { ok, problems: [text] }.
 * Checks versions, ids (unique, AS-nn with 2+ digits, ascending), required fields and their types, the two statuses, a gap text on
 * every P0_gap, the codeLocation and evidence of each entry against the files, and lastVerifiedAt (null or a valid UTC
 * time not in the future).
 */
export function validateRegistry(reg, { root = DEFAULT_ROOT, now = Date.now() } = {}) {
  const problems = [];
  if (!reg || typeof reg !== 'object') return { ok: false, problems: ['the registry is not an object'] };
  if (!isPosInt(reg.registryVersion)) problems.push('registryVersion must be a positive integer');
  if (!isPosInt(reg.contractVersion)) problems.push('contractVersion must be a positive integer');
  if (!Array.isArray(reg.standards)) return { ok: false, problems: [...problems, 'standards must be an array'] };

  const seen = new Set();
  let last = 0;
  reg.standards.forEach((e, i) => {
    const label = typeof e?.id === 'string' ? e.id : `entry ${i + 1}`;
    if (!e || typeof e !== 'object') { problems.push(`${label}: not an object`); return; }
    for (const k of REQUIRED) if (!(k in e)) problems.push(`${label}: missing field ${k}`);
    if (typeof e.id !== 'string' || !ID_RE.test(e.id)) {
      problems.push(`${label}: id must match AS-nn (2+ digits)`);
    } else {
      if (seen.has(e.id)) problems.push(`${label}: duplicate id`);
      // Ascending, gaps allowed: a retired standard's number is never given to another one.
      const n = Number(e.id.slice(3));
      if (n <= last) problems.push(`${label}: id is out of order (it follows AS-${String(last).padStart(2, '0')})`);
      last = Math.max(last, n);
      seen.add(e.id);
    }
    if (!nonEmpty(e.name)) problems.push(`${label}: name must be text`);
    if (!nonEmpty(e.triggerEvent)) problems.push(`${label}: triggerEvent must be text`);
    if (!isPosInt(e.contractVersion)) problems.push(`${label}: contractVersion must be a positive integer`);
    if (!STATUSES.includes(e.status)) {
      problems.push(`${label}: status must be autonomous or P0_gap, got ${JSON.stringify(e.status)}`);
    }
    if (!nonEmpty(e.codeLocation)) {
      problems.push(`${label}: codeLocation must be text`);
    } else if (CODE_RE.test(e.codeLocation)) {
      checkCodeLocation(root, e.codeLocation, label, problems);
    } else if (e.status === 'P0_gap') {
      // A gap may point at the part that exists, such as a template section (templates/<dir>/README.md#<anchor>).
      checkOtherLocation(root, e.codeLocation, label, problems);
    } else {
      problems.push(`${label}: codeLocation must be harness/<file>.mjs#<name>`);
    }
    if (e.status === 'autonomous') {
      if (e.evidence == null) problems.push(`${label}: an autonomous entry needs evidence`);
      else checkEvidence(root, e.evidence, label, problems);
    } else if (e.status === 'P0_gap') {
      if (!nonEmpty(e.gap)) problems.push(`${label}: a P0_gap entry needs gap text`);
      if (e.evidence != null) checkEvidence(root, e.evidence, label, problems);
    }
    if (e.lastVerifiedAt !== null) {
      const t = typeof e.lastVerifiedAt === 'string' && ISO_UTC_RE.test(e.lastVerifiedAt) ? Date.parse(e.lastVerifiedAt) : NaN;
      if (!Number.isFinite(t)) problems.push(`${label}: lastVerifiedAt must be null or an ISO-8601 UTC time`);
      else if (t > now) problems.push(`${label}: lastVerifiedAt is in the future`);
    }
  });
  return { ok: problems.length === 0, problems };
}

const cell = (v) => (v == null || v === '' ? '-' : String(v).replace(/\|/g, '\\|'));

/** The markdown of docs/AUTONOMOUS-STANDARDS.md, from the registry object. Deterministic: same registry, same text. */
export function renderRegistry(reg) {
  const lines = [
    '# Autonomous standards',
    '',
    'The standing checklist of everything the harness does by itself, bound to the event that fires it, so the next game ' +
      'inherits every standard behaviour.',
    'To add an entry, add the entry in the same change as the behaviour and its test; bump registryVersion.',
    '',
    '| ID | Name | Trigger event | Code location | Status | Evidence |',
    '| --- | --- | --- | --- | --- | --- |',
  ];
  for (const e of reg.standards || []) {
    const row = [e.id, e.name, e.triggerEvent, e.codeLocation, e.status, e.evidence].map(cell);
    lines.push(`| ${row.join(' | ')} |`);
  }
  const gaps = (reg.standards || []).filter((e) => e.status === 'P0_gap');
  lines.push('', '## Gaps', '');
  if (!gaps.length) lines.push('None.');
  for (const e of gaps) lines.push(`- ${e.id} ${e.name}: ${e.gap}`);
  return `${lines.join('\n')}\n`;
}

/**
 * Pure. eventTypes: the event types seen in the last real runs. An autonomous entry is "fired" when some seen type equals
 * its triggerEvent or starts with it, else "silent". A P0_gap entry is a gap. Ids come back in registry order.
 */
export function auditRegistry({ reg, eventTypes = [] } = {}) {
  const types = (eventTypes || []).map(String);
  const fired = [];
  const silent = [];
  const gaps = [];
  for (const e of (reg && reg.standards) || []) {
    if (e.status === 'P0_gap') gaps.push(e.id);
    else if (e.status === 'autonomous') {
      const hit = types.some((t) => t === e.triggerEvent || t.startsWith(e.triggerEvent));
      (hit ? fired : silent).push(e.id);
    }
  }
  return { fired, silent, gaps };
}

// ---- the CLI ----

async function main(argv) {
  const cmd = argv[0];
  const root = DEFAULT_ROOT;
  if (cmd === 'check') {
    const reg = readRegistry(root);
    const r = validateRegistry(reg, { root });
    if (!r.ok) {
      for (const p of r.problems) console.error(`problem: ${p}`);
      return 1;
    }
    console.log(`autonomous-standards: ok, ${reg.standards.length} entries`);
    return 0;
  }
  if (cmd === 'render') {
    const md = renderRegistry(readRegistry(root));
    if (argv.includes('--write')) {
      fs.mkdirSync(path.dirname(path.join(root, DOC_REL)), { recursive: true });
      fs.writeFileSync(path.join(root, DOC_REL), md);
      console.log(`wrote ${DOC_REL}`);
    } else {
      process.stdout.write(md);
    }
    return 0;
  }
  console.error('usage: node harness/autonomous-standards.mjs check | render [--write]');
  return 64;
}

if (isMain(import.meta.url)) {
  main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
}
