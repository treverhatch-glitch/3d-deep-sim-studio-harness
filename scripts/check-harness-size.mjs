#!/usr/bin/env node
/**
 * scripts/check-harness-size.mjs — the harness under its own size checks (3.5.0): a ratchet on harness/ and scripts/.
 *
 *   node scripts/check-harness-size.mjs [--init | --prune] [--root <dir>] [--baseline <file>]
 *
 * "total" is all of the code in harness/, in lines and in characters: longer lines hide nothing. Both
 * have a ceiling (CEILING), so a feature has room and the whole does not grow back; raise it only with the owner.
 * docs/harness-size-baseline.json holds today's numbers for what is already over a limit: a file's lines (over 400),
 * each function's lines (over 80) and the count of lines over 140 characters. It fails when a number goes up, or when
 * a file or function not in the baseline goes over a limit. A line that is one string or template literal, and an
 * import line, do not count as long. --init writes the baseline when there is none; --prune lowers entries to
 * today's numbers and drops what is now under every limit. It never raises a number and never adds an entry.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMain } from '../harness/is-main.mjs';
import { indexFile, codeFiles, NO_PARSER } from '../harness/codeindex.mjs';
import { overLimits } from './check-function-size.mjs';

const LIMITS = { fn: 80, lines: 400, kb: Infinity };
const WIDE = 140;
const ROOTS = ['harness', 'scripts'];
const SKIP = new Set(['node_modules', '.git', '.studio', '.lanes', 'dist', 'build', 'export', '__pycache__']);
const ONE_STRING = /^['"`].*['"`][,;)]*$/;
const NOTE = 'Split it, or move the new code to its own module.';

/** What one file's text is over: { lines?, long?, functions? } (only what is over a limit). */
export function measureFile(file, text) {
  const t = text.replace(/\r\n/g, '\n');
  const out = {};
  const wide = t.split('\n').filter((l) => l.length > WIDE && !/^\s*import\s/.test(l) && !ONE_STRING.test(l.trim())).length;
  if (wide) out.long = wide;
  const lines = t.split('\n').length;
  if (lines > LIMITS.lines) out.lines = lines;
  if (lines > LIMITS.fn) {
    const seen = new Map();
    for (const x of overLimits(file, t, LIMITS)) {
      if (x.kind !== 'function') continue;
      const base = x.key || x.name;
      const n = (seen.get(base) || 0) + 1;
      seen.set(base, n);
      (out.functions ||= {})[n > 1 ? `${base} #${n}` : base] = x.size;
    }
  }
  return out;
}

const measureAll = (root) =>
  Object.fromEntries(
    codeFiles(root, ROOTS, SKIP)
      .sort()
      .map((f) => [f, measureFile(f, fs.readFileSync(path.join(root, f), 'utf8'))])
      .filter(([, m]) => Object.keys(m).length),
  );

/** All of the harness's own code: { files, lines, chars }. */
export function totalOf(root) {
  const texts = codeFiles(root, ['harness'], SKIP).map((f) => fs.readFileSync(path.join(root, f), 'utf8').replace(/\r\n/g, '\n'));
  return {
    files: texts.length,
    lines: texts.reduce((n, t) => n + t.split('\n').length - 1, 0),
    chars: texts.reduce((n, t) => n + t.length, 0),
  };
}

/** The failures of `now` against `base`: [{ file, what, before, after }]. */
function failures(now, base) {
  const out = [];
  for (const [file, m] of Object.entries(now)) {
    const b = base[file] || {};
    const was = b.lines ?? LIMITS.lines;
    if (m.lines > was) out.push({ file, what: b.lines ? 'lines' : `lines (the limit is ${LIMITS.lines})`, before: was, after: m.lines });
    if ((m.long || 0) > (b.long || 0)) {
      out.push({ file, what: `lines over ${WIDE} characters`, before: b.long || 0, after: m.long });
    }
    for (const [fn, n] of Object.entries(m.functions || {})) {
      const was = b.functions?.[fn] ?? LIMITS.fn;
      if (n > was) out.push({ file, what: `function ${fn}`, before: was, after: n });
    }
  }
  return out;
}

/** The baseline with every number lowered to today's; an entry or function now under its limit goes. Never raises. */
function pruned(now, base) {
  const out = {};
  for (const [file, b] of Object.entries(base)) {
    const m = now[file] || {};
    const e = {};
    if (b.lines && m.lines) e.lines = Math.min(b.lines, m.lines);
    if (b.long && m.long) e.long = Math.min(b.long, m.long);
    const fns = Object.entries(b.functions || {})
      .filter(([k]) => m.functions?.[k])
      .map(([k, v]) => [k, Math.min(v, m.functions[k])]);
    if (fns.length) e.functions = Object.fromEntries(fns);
    if (Object.keys(e).length) out[file] = e;
  }
  return out;
}

/** All of harness/. Version 5.0.0 has 49,800 lines and 2.46 million characters; 4.1.0 had 147,455 and 9.67 million. */
const CEILING = { lines: 60000, chars: 3000000 };

function main() {
  const args = process.argv.slice(2);
  const val = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : null);
  const root = path.resolve(val('--root') || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const file = path.resolve(val('--baseline') || path.join(root, 'docs', 'harness-size-baseline.json'));
  const rel = path.relative(root, file).split(path.sep).join('/');
  // One line per file, so the baseline reads and diffs well.
  const total = totalOf(root);
  const save = (files, cap) => {
    const rows = Object.entries(files).map(([k, v]) => `    ${JSON.stringify(k)}: ${JSON.stringify(v)}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `{\n  "total": ${JSON.stringify(cap)},\n  "files": {\n${rows.join(',\n')}\n  }\n}\n`);
  };
  const exists = fs.existsSync(file);
  let now;
  try {
    now = measureAll(root);
  } catch (err) {
    if (err.code !== 'NO_PARSER') throw err;
    console.error(`[harness-size] FAIL — ${NO_PARSER}`);
    process.exit(2);
  }
  if (args.includes('--init')) {
    if (exists) {
      console.error(`[harness-size] ${rel} exists; --prune lowers it. Nothing written.`);
      process.exit(1);
    }
    save(now, CEILING);
    console.log(`[harness-size] wrote ${rel}: ${Object.keys(now).length} file(s) over a limit.`);
    return;
  }
  if (!exists) {
    console.error(`[harness-size] FAIL — no baseline at ${rel}: node scripts/check-harness-size.mjs --init`);
    process.exit(1);
  }
  const kept = JSON.parse(fs.readFileSync(file, 'utf8'));
  const base = kept.files || {};
  if (args.includes('--prune')) {
    const next = pruned(now, base);
    save(next, kept.total || CEILING);
    console.log(`[harness-size] pruned ${rel}: ${Object.keys(base).length} -> ${Object.keys(next).length} file(s).`);
    return;
  }
  const bad = failures(now, base);
  for (const k of ['lines', 'chars'])
    if (total[k] > (kept.total?.[k] ?? Infinity)) bad.push({ file: 'harness/', what: `all ${k}`, before: kept.total[k], after: total[k] });
  if (!bad.length) {
    console.log(
      `[harness-size] PASS — nothing in harness/ or scripts/ grew past the baseline (${Object.keys(base).length} listed); harness/ has ${total.lines} lines in ${total.files} modules`,
    );
    return;
  }
  for (const f of bad) console.error(`${f.file}: ${f.what} went from ${f.before} to ${f.after}. ${NOTE}`);
  console.error(`[harness-size] ${bad.length} over the baseline. After a real cut, node scripts/check-harness-size.mjs --prune lowers it.`);
  process.exit(1);
}

if (isMain(import.meta.url)) main();
